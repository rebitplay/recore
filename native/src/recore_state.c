/*
 * States: raw libretro serialization, 64-bit hashing and rollback slots kept in WASM memory.
 * Containers (RetroArch's RASTATE, RZIP) are handled by the host.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define XXH_INLINE_ALL
#include "xxhash.h"

#include "recore_internal.h"

typedef struct recore_slot {
    uint64_t frame;
    bool valid;
} recore_slot;

static uint8_t *g_scratch;
static size_t g_scratch_capacity;
static uint8_t *g_slot_states;
static recore_slot g_slots[RECORE_MAX_SLOTS];
static uint32_t g_slot_count;
static size_t g_slot_size;

uint64_t recore_hash(uint64_t seed, const void *data, size_t size) {
    return XXH3_64bits_withSeed(data, size, seed);
}

#ifdef RECORE_HASH_FCEUMM_NORMALIZED
/*
 * fceumm stores audio filter accumulators in its state ("RWDA", "FAC1".."FAC3", "MRIX", "WAVE").
 * They only shape audio output, and output flags (muted rollback replays) change them without
 * changing emulation, so they are hashed as zeros to keep peers' hashes equal.
 */
static bool recore_fceumm_output_only(const uint8_t *tag) {
    return memcmp(tag, "RWDA", 4u) == 0 || memcmp(tag, "FAC1", 4u) == 0 || memcmp(tag, "FAC2", 4u) == 0 ||
        memcmp(tag, "FAC3", 4u) == 0 || memcmp(tag, "MRIX", 4u) == 0 || memcmp(tag, "WAVE", 4u) == 0;
}

static uint32_t recore_read_u32(const uint8_t *data) {
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8u) | ((uint32_t)data[2] << 16u) | ((uint32_t)data[3] << 24u);
}

uint64_t recore_hash_state(uint64_t seed, const uint8_t *state, size_t size) {
    if (size < 16u || memcmp(state, "FCS", 3u) != 0) {
        return recore_hash(seed, state, size);
    }
    XXH3_state_t hasher;
    XXH3_64bits_reset_withSeed(&hasher, seed);
    static const uint8_t zeros[256] = {0};
    XXH3_64bits_update(&hasher, state, 16u);
    size_t chunk = 16u;
    while (chunk + 5u <= size) {
        size_t data_start = chunk + 5u;
        size_t chunk_end = data_start + recore_read_u32(state + chunk + 1u);
        if (chunk_end > size) {
            break;
        }
        XXH3_64bits_update(&hasher, state + chunk, 5u);
        size_t entry = data_start;
        while (entry + 8u <= chunk_end) {
            size_t entry_size = recore_read_u32(state + entry + 4u);
            size_t entry_end = entry + 8u + entry_size;
            if (entry_end > chunk_end) {
                break;
            }
            XXH3_64bits_update(&hasher, state + entry, 8u);
            if (recore_fceumm_output_only(state + entry)) {
                for (size_t left = entry_size; left > 0;) {
                    size_t part = left < sizeof(zeros) ? left : sizeof(zeros);
                    XXH3_64bits_update(&hasher, zeros, part);
                    left -= part;
                }
            } else {
                XXH3_64bits_update(&hasher, state + entry + 8u, entry_size);
            }
            entry = entry_end;
        }
        if (entry < chunk_end) {
            XXH3_64bits_update(&hasher, state + entry, chunk_end - entry);
        }
        chunk = chunk_end;
    }
    if (chunk < size) {
        XXH3_64bits_update(&hasher, state + chunk, size - chunk);
    }
    return XXH3_64bits_digest(&hasher);
}
#elif defined(RECORE_HASH_MUPEN64PLUS_NORMALIZED)
/*
 * mupen64plus ends its state with a 1024-byte event queue buffer and a 4-byte zero. The buffer is
 * an uninitialized stack array of which only the (type, count) pairs up to the 0xFFFFFFFF
 * terminator are written, so the rest is stack garbage that changes from save to save (RetroArch
 * saves the same bytes). The garbage is hashed as zeros; the state bytes are left as the core
 * wrote them.
 */
#define RECORE_M64P_QUEUE 1024u
uint64_t recore_hash_state(uint64_t seed, const uint8_t *state, size_t size) {
    if (size < 8u + RECORE_M64P_QUEUE + 4u || memcmp(state, "M64+SAVE", 8u) != 0) {
        return recore_hash(seed, state, size);
    }
    size_t queue = size - 4u - RECORE_M64P_QUEUE;
    size_t used = 0;
    while (used + 4u <= RECORE_M64P_QUEUE) {
        const uint8_t *entry = state + queue + used;
        if (entry[0] == 0xffu && entry[1] == 0xffu && entry[2] == 0xffu && entry[3] == 0xffu) {
            used += 4u;
            break;
        }
        used += 8u;
    }
    if (used > RECORE_M64P_QUEUE) {
        used = RECORE_M64P_QUEUE;
    }
    static const uint8_t zeros[256] = {0};
    XXH3_state_t hasher;
    memset(&hasher, 0, sizeof(hasher)); /* keeps gcc's maybe-uninitialized analysis quiet */
    XXH3_64bits_reset_withSeed(&hasher, seed);
    XXH3_64bits_update(&hasher, state, queue + used);
    for (size_t left = RECORE_M64P_QUEUE - used; left > 0;) {
        size_t part = left < sizeof(zeros) ? left : sizeof(zeros);
        XXH3_64bits_update(&hasher, zeros, part);
        left -= part;
    }
    XXH3_64bits_update(&hasher, state + size - 4u, 4u);
    return XXH3_64bits_digest(&hasher);
}
#else
uint64_t recore_hash_state(uint64_t seed, const uint8_t *state, size_t size) {
    return recore_hash(seed, state, size);
}
#endif

static bool recore_scratch_reserve(size_t size) {
    if (size <= g_scratch_capacity) {
        return true;
    }
    uint8_t *next = (uint8_t *)realloc(g_scratch, size);
    if (!next) {
        return false;
    }
    g_scratch = next;
    g_scratch_capacity = size;
    return true;
}

static void recore_slots_free(void) {
    free(g_slot_states);
    g_slot_states = NULL;
    memset(g_slots, 0, sizeof(g_slots));
    g_slot_count = 0;
    g_slot_size = 0;
}

void recore_state_reset(void) {
    memset(g_slots, 0, sizeof(g_slots));
}

void recore_state_free(void) {
    free(g_scratch);
    g_scratch = NULL;
    g_scratch_capacity = 0;
    recore_slots_free();
}

/* The savestate context of recore_state_size/save/load/hash: normal, or rollback netplay for a room's runtime,
 * whose states (the join state, spectators, the hash peers compare) then match its rollback slots. A core
 * may keep more there (FBNeo: the EEPROM's contents) or leave output-only data out (FBNeo: the YM2610's
 * carried samples). Only cores that read RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT see a difference. */
static int g_state_context = RETRO_SAVESTATE_CONTEXT_NORMAL;

RECORE_API void recore_set_state_context(uint32_t rollback) {
    g_state_context = rollback ? RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY : RETRO_SAVESTATE_CONTEXT_NORMAL;
}

RECORE_API uint32_t recore_state_size(void) {
    if (!R.loaded) {
        return 0u;
    }
    R.savestate_context = g_state_context;
    size_t size = retro_serialize_size();
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    return (uint32_t)size;
}

RECORE_API uint32_t recore_state_save(void *out, uint32_t size) {
    if (!R.loaded || !out) {
        return 0;
    }
    R.savestate_context = g_state_context;
    size_t needed = retro_serialize_size();
    bool saved = false;
    if (needed != 0 && size >= needed) {
        /* some cores (mgba) write less than they ask for; zeroing keeps states and hashes stable, as
         * RetroArch's content_export_state does with calloc */
        memset(out, 0, needed);
        saved = retro_serialize(out, needed);
    }
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    return saved ? (uint32_t)needed : 0u;
}

RECORE_API int recore_state_load(const void *in, uint32_t size) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (!in || size == 0) {
        return RECORE_E_ARGUMENT;
    }
    R.savestate_context = g_state_context;
    bool loaded = retro_unserialize(in, size);
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    if (!loaded) {
        return RECORE_E_CORE;
    }
    recore_audio_reset();
    recore_state_reset();
    return RECORE_OK;
}

RECORE_API uint64_t recore_state_hash(uint64_t seed) {
    if (!R.loaded) {
        return 0;
    }
    R.savestate_context = g_state_context;
    size_t size = retro_serialize_size();
    bool saved = size != 0 && recore_scratch_reserve(size);
    if (saved) {
        memset(g_scratch, 0, size);
        saved = retro_serialize(g_scratch, size);
    }
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    return saved ? recore_hash_state(seed, g_scratch, size) : 0;
}

RECORE_API int recore_slots_configure(uint32_t count) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (count == 0 || count > RECORE_MAX_SLOTS) {
        return RECORE_E_ARGUMENT;
    }
    /* Slots are saved and loaded in the rollback context, which a core may size differently
     * (FBNeo adds the EEPROM's contents), so they are sized in it too. */
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY;
    size_t size = retro_serialize_size();
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    if (size == 0 || size > SIZE_MAX / count) {
        return RECORE_E_UNSUPPORTED;
    }
    uint8_t *states = (uint8_t *)malloc(size * count);
    if (!states) {
        return RECORE_E_MEMORY;
    }
    recore_slots_free();
    g_slot_states = states;
    g_slot_count = count;
    g_slot_size = size;
    return RECORE_OK;
}

static bool recore_slot_valid(uint32_t slot) {
    return g_slot_states && slot < g_slot_count && g_slots[slot].valid;
}

RECORE_API int recore_slot_save(uint32_t slot) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (!g_slot_states || slot >= g_slot_count) {
        return RECORE_E_ARGUMENT;
    }
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY;
    memset(g_slot_states + (size_t)slot * g_slot_size, 0, g_slot_size);
    bool saved = retro_serialize(g_slot_states + (size_t)slot * g_slot_size, g_slot_size);
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    g_slots[slot].valid = saved;
    g_slots[slot].frame = R.frame.frame;
    return saved ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API int recore_slot_load(uint32_t slot) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (!recore_slot_valid(slot)) {
        return RECORE_E_ARGUMENT;
    }
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY;
    bool loaded = retro_unserialize(g_slot_states + (size_t)slot * g_slot_size, g_slot_size);
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    if (!loaded) {
        return RECORE_E_CORE;
    }
    R.frame.frame = g_slots[slot].frame;
    recore_audio_reset();
    return RECORE_OK;
}

RECORE_API uint64_t recore_slot_hash(uint32_t slot, uint64_t seed) {
    if (!recore_slot_valid(slot)) {
        return 0;
    }
    uint64_t hash = recore_hash_state(seed, g_slot_states + (size_t)slot * g_slot_size, g_slot_size);
    return recore_hash(hash, &g_slots[slot].frame, sizeof(g_slots[slot].frame));
}

RECORE_API void *recore_slot_data(uint32_t slot) {
    return recore_slot_valid(slot) ? g_slot_states + (size_t)slot * g_slot_size : NULL;
}

RECORE_API uint64_t recore_slot_frame(uint32_t slot) {
    return recore_slot_valid(slot) ? g_slots[slot].frame : 0u;
}

RECORE_API uint32_t recore_slot_size(void) {
    return (uint32_t)g_slot_size;
}

RECORE_API void recore_set_frame(uint64_t frame) {
    R.frame.frame = frame;
}

RECORE_API void *recore_memory_data(uint32_t id) {
    return R.loaded ? retro_get_memory_data(id) : NULL;
}

RECORE_API uint32_t recore_memory_size(uint32_t id) {
    return R.loaded ? (uint32_t)retro_get_memory_size(id) : 0u;
}

RECORE_API uint32_t recore_memory_map_count(void) {
    return R.loaded ? (uint32_t)R.memory_map.num_descriptors : 0u;
}

RECORE_API const recore_memory_region *recore_memory_map_entry(uint32_t index) {
    static recore_memory_region region;
    if (!R.loaded || index >= R.memory_map.num_descriptors) {
        return NULL;
    }
    const struct retro_memory_descriptor *descriptor = &R.memory_map.descriptors[index];
    region.start = (uint32_t)descriptor->start;
    region.length = (uint32_t)descriptor->len;
    region.pointer = descriptor->ptr ? (uint32_t)((uintptr_t)descriptor->ptr + descriptor->offset) : 0u;
    return &region;
}

RECORE_API int recore_saves_flush(void) {
    return fflush(NULL) == 0 ? RECORE_OK : RECORE_E_CORE;
}
