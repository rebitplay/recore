/*
 * Video: keep the latest frame in the emulator core's own pixel format.
 *
 * The frame is copied row by row into a tight buffer (pitch = width * bytes per pixel), because
 * libretro only guarantees the core's pointer during the callback. Nothing is converted: the host
 * uploads RGB565, XRGB8888 or 0RGB1555 straight into a texture and converts in the shader.
 */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

static uint32_t recore_bytes_per_pixel(enum retro_pixel_format format) {
    return format == RETRO_PIXEL_FORMAT_XRGB8888 ? 4u : 2u;
}

static bool recore_frame_reserve(size_t bytes) {
    if (bytes <= R.frame_capacity) {
        return true;
    }
    uint8_t *next = (uint8_t *)realloc(R.frame_buffer, bytes);
    if (!next) {
        return false;
    }
    R.frame_buffer = next;
    R.frame_capacity = bytes;
    return true;
}

void RETRO_CALLCONV recore_video_refresh(const void *data, unsigned width, unsigned height, size_t pitch) {
    if (!data || width == 0 || height == 0) {
        /* NULL is a dupe: the previous frame stays on screen */
        return;
    }
    if (data == RETRO_HW_FRAME_BUFFER_VALID) {
        /* the picture is in the hardware render target (recore_hw.c); nothing is copied */
        R.frame.data = 0u;
        R.frame.pitch = 0u;
        R.frame.hw_rendered = 1u;
        R.frame.width = width;
        R.frame.height = height;
        R.frame.serial += 1u;
        return;
    }
    if ((R.run_flags & RECORE_RUN_VIDEO) == 0u) {
        return;
    }

    uint32_t bpp = recore_bytes_per_pixel(R.pixel_format);
    size_t row = (size_t)width * bpp;
    if (pitch < row || !recore_frame_reserve(row * height)) {
        return;
    }

    const uint8_t *source = (const uint8_t *)data;
    if (pitch == row) {
        memcpy(R.frame_buffer, source, row * height);
    } else {
        for (unsigned y = 0; y < height; y += 1u) {
            memcpy(R.frame_buffer + (size_t)y * row, source + (size_t)y * pitch, row);
        }
    }

    R.frame.data = (uint32_t)(uintptr_t)R.frame_buffer;
    R.frame.width = width;
    R.frame.height = height;
    R.frame.pitch = (uint32_t)row;
    R.frame.pixel_format = (uint32_t)R.pixel_format;
    R.frame.hw_rendered = 0u;
    R.frame.serial += 1u;
}

void recore_av_set_geometry(const struct retro_game_geometry *geometry) {
    if (!geometry) {
        return;
    }
    R.av.base_width = geometry->base_width;
    R.av.base_height = geometry->base_height;
    if (geometry->max_width) {
        R.av.max_width = geometry->max_width;
    }
    if (geometry->max_height) {
        R.av.max_height = geometry->max_height;
    }
    R.av.aspect = geometry->aspect_ratio > 0.0f ? geometry->aspect_ratio : 0.0f;
    recore_hw_fit(R.av.max_width, R.av.max_height);
}

void recore_av_from_core(const struct retro_system_av_info *info, uint32_t changed) {
    if (!info) {
        return;
    }
    double fps = R.av.fps;
    double rate = R.av.sample_rate;
    recore_av_set_geometry(&info->geometry);
    R.av.max_width = info->geometry.max_width ? info->geometry.max_width : info->geometry.base_width;
    R.av.max_height = info->geometry.max_height ? info->geometry.max_height : info->geometry.base_height;
    R.av.fps = info->timing.fps > 0.0 ? info->timing.fps : 60.0;
    R.av.sample_rate = info->timing.sample_rate > 0.0 ? info->timing.sample_rate : 48000.0;
    recore_hw_fit(R.av.max_width, R.av.max_height);
    if (fps != R.av.fps || rate != R.av.sample_rate) {
        changed |= RECORE_AV_CHANGED_TIMING;
    }
    R.av.changed |= changed;
    if (changed) {
        recore_event_push(RECORE_EVENT_AV_CHANGED, (int32_t)changed, 0, 0, NULL);
    }
}

void recore_video_reset(void) {
    memset(&R.frame, 0, sizeof(R.frame));
    R.frame.struct_size = (uint32_t)sizeof(R.frame);
    memset(&R.av, 0, sizeof(R.av));
    R.av.struct_size = (uint32_t)sizeof(R.av);
    R.pixel_format = RETRO_PIXEL_FORMAT_0RGB1555;
    R.frame.pixel_format = (uint32_t)R.pixel_format;
}

void recore_video_free(void) {
    free(R.frame_buffer);
    R.frame_buffer = NULL;
    R.frame_capacity = 0;
    recore_video_reset();
}

RECORE_API recore_frame_info *recore_frame(void) {
    return &R.frame;
}

RECORE_API recore_av_info *recore_av(void) {
    return &R.av;
}
