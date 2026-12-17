/*
 * The World `world-rom`: a writable cartridge for the host (recore.h). The World runs field scripts of
 * its own and, for link battles, patches a few words of the game's code; both are written through the
 * memory map, which must therefore point at the ROM the emulated CPU reads.
 *
 * mGBA keeps the loaded ROM "pristine" (the file as mapped) until something writes to it, then copies it
 * into memory of its own and reads that from then on (_pristineCow). The memory map handed to the host
 * was built before that copy and keeps pointing at the original, so the host's writes would land where
 * the game no longer reads. Asking for a writable ROM makes the copy now, through the core's own patch
 * path, and points the map's ROM entries at it; nothing moves it afterwards (the copy is made once).
 */
#include "recore_internal.h"

#ifdef RECORE_EXT_WORLD_ROM

#include <mgba/core/core.h>
#include <mgba/internal/arm/arm.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/memory.h>
#include <mgba/internal/gb/gb.h>
#include <mgba/internal/gb/memory.h>
#include <mgba/internal/sm83/sm83.h>

#include <stdint.h>

struct mCore *recoreMgbaLibretroCore(void);

/*
 * Game Boy and Game Boy Color: the same copy (_pristineCow, through GBPatch8), which also points the bank pointers
 * the CPU reads at it. The map's ROM entries (bank 0, the fixed bank 1, and the whole cartridge Recore adds at
 * 0x200000) were made over the file as mapped: they are pointed at the copy.
 */
static int recoreWorldGbRomWritable(struct GB *gb) {
    if (!gb->memory.rom) {
        return RECORE_E_STATE;
    }
    void *before = gb->memory.rom;
    if (gb->isPristine) {
        int8_t old = 0;
        GBPatch8(gb->cpu, 0x0000, ((int8_t *)gb->memory.rom)[0], &old, 0);
    }
    for (size_t i = 0; i < R.memory_map.num_descriptors; i += 1) {
        struct retro_memory_descriptor *descriptor = &R.memory_descriptors[i];
        if (descriptor->ptr == before) {
            descriptor->ptr = gb->memory.rom;
        }
    }
    return RECORE_OK;
}

RECORE_API int recore_ext_world_rom_writable(void) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    struct mCore *core = recoreMgbaLibretroCore();
    if (!core) {
        return RECORE_E_UNSUPPORTED;
    }
    if (core->platform(core) == mPLATFORM_GB) {
        return recoreWorldGbRomWritable((struct GB *)core->board);
    }
    if (core->platform(core) != mPLATFORM_GBA) {
        return RECORE_E_UNSUPPORTED;
    }
    struct GBA *gba = (struct GBA *)core->board;
    if (!gba->memory.rom) {
        return RECORE_E_STATE;
    }
    if (gba->isPristine) {
        // writing the first byte back as it is makes the core's copy (GBAPatch8 copies before it writes)
        int8_t old = 0;
        GBAPatch8(gba->cpu, GBA_BASE_ROM0, ((int8_t *)gba->memory.rom)[0], &old);
    }
    for (size_t i = 0; i < R.memory_map.num_descriptors; i += 1) {
        struct retro_memory_descriptor *descriptor = &R.memory_descriptors[i];
        if (descriptor->start == GBA_BASE_ROM0 || descriptor->start == GBA_BASE_ROM1 || descriptor->start == GBA_BASE_ROM2) {
            descriptor->ptr = gba->memory.rom;
            descriptor->offset = 0;
        }
    }
    return RECORE_OK;
}

#else

RECORE_API int recore_ext_world_rom_writable(void) { return RECORE_E_UNSUPPORTED; }

#endif
