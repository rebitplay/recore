/* Audio: a ring of int16 stereo frames, read by the host after each frame. */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

static int16_t *g_ring;
static uint32_t g_capacity;
static uint32_t g_read;
static uint32_t g_size;
static int16_t g_out[RECORE_AUDIO_READ_MAX_FRAMES * 2u];

/* At least RECORE_AUDIO_RING_FRAMES, and always two video frames of audio at the core's rate, so
 * cores that output at a very high rate (SameBoy: half the CPU clock, about 35,000 frames per video
 * frame) lose nothing between two host reads. */
static uint32_t recore_audio_wanted_capacity(void) {
    double per_frame = R.av.fps > 0.0 && R.av.sample_rate > 0.0 ? R.av.sample_rate / R.av.fps : 0.0;
    if (per_frame > (double)RECORE_AUDIO_RING_MAX_FRAMES / 2.0) {
        return RECORE_AUDIO_RING_MAX_FRAMES;
    }
    uint32_t wanted = (uint32_t)(per_frame * 2.0) + 1u;
    return wanted > RECORE_AUDIO_RING_FRAMES ? wanted : RECORE_AUDIO_RING_FRAMES;
}

static bool recore_audio_ensure(void) {
    uint32_t wanted = recore_audio_wanted_capacity();
    if (g_ring && g_capacity >= wanted) {
        return true;
    }
    int16_t *ring = (int16_t *)calloc((size_t)wanted * 2u, sizeof(int16_t));
    if (!ring) {
        return g_ring != NULL;
    }
    /* keep what is queued, oldest first */
    for (uint32_t i = 0; i < g_size; i += 1u) {
        uint32_t from = (g_read + i) % g_capacity;
        ring[(size_t)i * 2u] = g_ring[(size_t)from * 2u];
        ring[(size_t)i * 2u + 1u] = g_ring[(size_t)from * 2u + 1u];
    }
    free(g_ring);
    g_ring = ring;
    g_capacity = wanted;
    g_read = 0;
    return true;
}

static void recore_audio_push(const int16_t *frames, size_t count) {
    if (!recore_audio_ensure()) {
        return;
    }
    if (count >= g_capacity) {
        /* keep only the newest ring's worth */
        frames += (count - g_capacity) * 2u;
        count = g_capacity;
    }
    uint32_t overflow = g_size + (uint32_t)count > g_capacity
        ? g_size + (uint32_t)count - g_capacity
        : 0u;
    if (overflow) {
        /* the host fell behind: drop the oldest frames rather than the newest */
        g_read = (g_read + overflow) % g_capacity;
        g_size -= overflow;
    }
    uint32_t write = (g_read + g_size) % g_capacity;
    size_t first = g_capacity - write;
    if (first > count) {
        first = count;
    }
    memcpy(g_ring + (size_t)write * 2u, frames, first * 2u * sizeof(int16_t));
    if (count > first) {
        memcpy(g_ring, frames + first * 2u, (count - first) * 2u * sizeof(int16_t));
    }
    g_size += (uint32_t)count;
}

void recore_audio_push_frames(const int16_t *frames, size_t count) {
    if (frames && count) {
        recore_audio_push(frames, count);
    }
}

void RETRO_CALLCONV recore_audio_sample(int16_t left, int16_t right) {
    if ((R.run_flags & RECORE_RUN_AUDIO) == 0u) {
        return;
    }
    int16_t frame[2] = {left, right};
    recore_audio_push(frame, 1u);
}

size_t RETRO_CALLCONV recore_audio_sample_batch(const int16_t *data, size_t frames) {
    if (data && frames && (R.run_flags & RECORE_RUN_AUDIO) != 0u) {
        recore_audio_push(data, frames);
    }
    return frames;
}

void recore_audio_reset(void) {
    g_read = 0;
    g_size = 0;
}

void recore_audio_free(void) {
    free(g_ring);
    g_ring = NULL;
    g_capacity = 0;
    recore_audio_reset();
}

RECORE_API uint32_t recore_audio_available(void) {
    return g_size;
}

RECORE_API uint32_t recore_audio_read(uint32_t max_frames) {
    if (max_frames > RECORE_AUDIO_READ_MAX_FRAMES) {
        max_frames = RECORE_AUDIO_READ_MAX_FRAMES;
    }
    if (max_frames > g_size) {
        max_frames = g_size;
    }
    if (max_frames == 0 || !g_ring) {
        return 0;
    }
    uint32_t first = g_capacity - g_read;
    if (first > max_frames) {
        first = max_frames;
    }
    memcpy(g_out, g_ring + (size_t)g_read * 2u, (size_t)first * 2u * sizeof(int16_t));
    if (max_frames > first) {
        memcpy(g_out + (size_t)first * 2u, g_ring, (size_t)(max_frames - first) * 2u * sizeof(int16_t));
    }
    g_read = (g_read + max_frames) % g_capacity;
    g_size -= max_frames;
    return max_frames;
}

RECORE_API int16_t *recore_audio_buffer(void) {
    return g_out;
}

RECORE_API void recore_audio_clear(void) {
    recore_audio_reset();
}

RECORE_API void recore_audio_status(uint32_t active, uint32_t occupancy_percent, uint32_t underrun_likely) {
    if (R.audio_status_callback) {
        R.audio_status_callback(active != 0u, occupancy_percent > 100u ? 100u : occupancy_percent, underrun_likely != 0u);
    }
}
