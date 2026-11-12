/*
 * Native tests of the link-mgba extension against the real mGBA core (the mgba recipe's source,
 * built natively by tools/native-core.mjs), with the user's cartridges from
 * $REBIT_FIXTURES/mgba/<game id> (never committed). Run with tools/test-native.sh.
 */
#include <dirent.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define XXH_INLINE_ALL
#include "xxhash.h"

#include "recore.h"

static int g_failures;
static int g_checks;

#define CHECK(condition)                                                                   \
    do {                                                                                   \
        g_checks += 1;                                                                     \
        if (!(condition)) {                                                                \
            g_failures += 1;                                                               \
            fprintf(stderr, "%s:%d: check failed: %s\n", __FILE__, __LINE__, #condition); \
        }                                                                                  \
    } while (0)

#define HEADER_SIZE 96u

typedef struct game {
    uint8_t *rom;
    uint32_t rom_size;
    uint8_t *sram;
    uint32_t sram_size;
} game;

static uint8_t *read_file(const char *path, uint32_t *size) {
    FILE *file = fopen(path, "rb");
    if (!file) {
        return NULL;
    }
    fseek(file, 0, SEEK_END);
    long length = ftell(file);
    fseek(file, 0, SEEK_SET);
    uint8_t *data = length > 0 ? malloc((size_t)length) : NULL;
    if (data && fread(data, 1, (size_t)length, file) != (size_t)length) {
        free(data);
        data = NULL;
    }
    fclose(file);
    *size = data ? (uint32_t)length : 0u;
    return data;
}

static bool ends_with(const char *name, const char *suffix) {
    size_t a = strlen(name);
    size_t b = strlen(suffix);
    return a >= b && strcmp(name + a - b, suffix) == 0;
}

/* The cartridge (*.gba, or *.gb / *.gbc under sameboy/) and first battery save (sram-*.bin) of a
 * fixture game. */
static const char *g_fixtures;

static bool load_fixture(const char *core, const char *id, game *out) {
    memset(out, 0, sizeof(*out));
    const char *fixtures = g_fixtures;
    if (!fixtures) {
        return false;
    }
    char dir[1024];
    snprintf(dir, sizeof(dir), "%s/%s/%s", fixtures, core, id);
    DIR *listing = opendir(dir);
    if (!listing) {
        return false;
    }
    char path[1536];
    for (struct dirent *entry = readdir(listing); entry; entry = readdir(listing)) {
        if (!out->rom && (ends_with(entry->d_name, ".gba") || ends_with(entry->d_name, ".gb") || ends_with(entry->d_name, ".gbc"))) {
            snprintf(path, sizeof(path), "%s/%s", dir, entry->d_name);
            out->rom = read_file(path, &out->rom_size);
        } else if (!out->sram && strncmp(entry->d_name, "sram-", 5) == 0) {
            snprintf(path, sizeof(path), "%s/%s", dir, entry->d_name);
            out->sram = read_file(path, &out->sram_size);
        }
    }
    closedir(listing);
    return out->rom != NULL;
}

static bool load_game(const char *id, game *out) {
    return load_fixture("mgba", id, out);
}

/* A Recore-owned copy of the cartridge, as the host makes with recore_alloc. */
static void *rom_copy(const game *g) {
    void *rom = recore_alloc(g->rom_size);
    memcpy(rom, g->rom, g->rom_size);
    return rom;
}

/* Opens a session where every seat plays `g` from one shared ROM buffer. */
static bool open_session(const game *g, uint32_t players, uint32_t local_seat, bool with_sram) {
    if (recore_ext_link_open(players, local_seat) != RECORE_OK) {
        return false;
    }
    recore_ext_link_set_rtc_epoch(1767225600000ull);
    void *rom = rom_copy(g);
    for (uint32_t seat = 0; seat < players; seat += 1) {
        int result = recore_ext_link_load(seat, rom, g->rom_size, with_sram ? g->sram : NULL, with_sram ? g->sram_size : 0u);
        if (result != RECORE_OK) {
            return false;
        }
    }
    return true;
}

static uint32_t keys_for(uint32_t seat, uint32_t frame) {
    uint32_t f = frame + seat * 37u;
    uint32_t keys = 0;
    if (f % 90u < 6u) keys |= 1u << 0;
    if (f % 311u < 5u) keys |= 1u << 3;
    uint32_t direction = (f / 47u) % 6u;
    if (direction == 1u) keys |= 1u << 4;
    if (direction == 2u) keys |= 1u << 6;
    return keys;
}

static bool play(uint32_t players, uint32_t frames, uint32_t flags) {
    for (uint32_t i = 0; i < frames; i += 1) {
        uint32_t frame = recore_ext_link_logical_frame();
        for (uint32_t seat = 0; seat < players; seat += 1) {
            if (recore_ext_link_input(seat, frame, keys_for(seat, frame)) != RECORE_OK) {
                return false;
            }
        }
        if (recore_ext_link_run(flags) != RECORE_OK) {
            return false;
        }
    }
    return true;
}

/* Everything but the magic, ABI version and stored hashes (as tests/wasm/mgba-link.mjs). */
static uint64_t snapshot_identity(const uint8_t *data, uint32_t size) {
    XXH3_state_t state;
    XXH3_64bits_reset(&state);
    XXH3_64bits_update(&state, data + 8, 80);
    XXH3_64bits_update(&state, data + HEADER_SIZE, size - HEADER_SIZE);
    return XXH3_64bits_digest(&state);
}

static uint8_t *snapshot(uint32_t *size) {
    *size = recore_ext_link_state_size();
    uint8_t *data = malloc(*size);
    if (data && recore_ext_link_state_save(data, *size) != *size) {
        free(data);
        data = NULL;
    }
    return data;
}

static uint64_t current_identity(void) {
    uint32_t size = 0;
    uint8_t *data = snapshot(&size);
    uint64_t identity = data ? snapshot_identity(data, size) : 0;
    free(data);
    return identity;
}

static void test_lifecycle(const game *kirby) {
    CHECK(recore_ext_link_open(1, 0) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_open(2, 2) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_run(RECORE_LINK_RUN_VIDEO) == RECORE_E_STATE);
    uint32_t sizes[5] = {0};
    for (uint32_t players = 2; players <= 4; players += 1) {
        CHECK(open_session(kirby, players, players - 1u, true));
        CHECK(recore_ext_link_logical_frame() == 0u);
        CHECK(recore_ext_link_open(players, 0) == RECORE_E_STATE);
        sizes[players] = recore_ext_link_state_size();
        CHECK(sizes[players] > 0u);
        CHECK(play(players, 60, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_AUDIO));
        CHECK(recore_ext_link_logical_frame() == 60u);
        recore_frame_info *frame = recore_ext_link_frame(players - 1u);
        CHECK(frame && frame->width == 240u && frame->height == 160u && frame->pitch == 480u && frame->pixel_format == 2u);
        CHECK(frame && frame->serial == 60u && frame->data != 0u);
        CHECK(recore_ext_link_frame(0)->serial == 0u); /* only the local seat is rasterized */
        CHECK(recore_ext_link_frame(players) == NULL);
        CHECK(recore_audio_available() > 0u);
        CHECK(recore_ext_link_close() == RECORE_OK);
        CHECK(recore_ext_link_close() == RECORE_E_STATE);
    }
    CHECK(sizes[2] < sizes[3] && sizes[3] < sizes[4]);
}

static void test_input_and_flags(const game *red) {
    CHECK(open_session(red, 2, 0, true));
    CHECK(recore_ext_link_input(0, 1, 0) == RECORE_E_ARGUMENT); /* not the next frame */
    CHECK(recore_ext_link_input(2, 0, 0) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_input(0, 0, 0x400) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_close() == RECORE_OK);

    uint64_t identities[8];
    for (uint32_t combo = 0; combo < 8u; combo += 1) {
        uint32_t flags = ((combo & 1u) ? RECORE_LINK_RUN_VIDEO : 0u) | ((combo & 2u) ? RECORE_LINK_RUN_AUDIO : 0u) |
            ((combo & 4u) ? RECORE_LINK_RUN_REPLAY : 0u);
        recore_audio_clear();
        CHECK(open_session(red, 2, 1, true));
        CHECK(play(2, 120, flags));
        identities[combo] = current_identity();
        CHECK((recore_audio_available() > 0u) == ((flags & RECORE_LINK_RUN_AUDIO) != 0u));
        CHECK(recore_ext_link_frame(1)->serial == ((flags & RECORE_LINK_RUN_VIDEO) ? 120u : 0u));
        CHECK(recore_ext_link_close() == RECORE_OK);
    }
    for (uint32_t combo = 1; combo < 8u; combo += 1) {
        CHECK(identities[combo] == identities[0]);
    }
}

static void test_states_and_slots(const game *red) {
    CHECK(open_session(red, 2, 0, true));
    CHECK(play(2, 200, RECORE_LINK_RUN_VIDEO));
    uint32_t frame = recore_ext_link_logical_frame();
    uint32_t size = 0;
    uint8_t *saved = snapshot(&size);
    CHECK(saved != NULL);
    if (!saved) {
        recore_ext_link_close();
        return;
    }
    uint32_t canonical;
    memcpy(&canonical, saved + 88, sizeof(canonical));
    CHECK(recore_ext_link_state_hash(0) == canonical);
    CHECK(recore_ext_link_state_save(saved, size - 1u) == 0u); /* too small */
    CHECK(play(2, 60, RECORE_LINK_RUN_VIDEO));
    uint64_t after = current_identity();
    CHECK(recore_ext_link_state_load(saved, size, frame) == RECORE_OK);
    CHECK(recore_ext_link_logical_frame() == frame);
    CHECK(play(2, 60, RECORE_LINK_RUN_VIDEO));
    CHECK(current_identity() == after);

    /* mutated, truncated, wrong frame: rejected, nothing loaded */
    uint64_t before = current_identity();
    saved[HEADER_SIZE + 1000u] ^= 1u;
    CHECK(recore_ext_link_state_load(saved, size, frame) == RECORE_E_CORE);
    CHECK(recore_ext_link_last_error() == RECORE_LINK_ERROR_SNAPSHOT);
    CHECK(recore_ext_link_last_error_detail() == RECORE_LINK_DETAIL_HASH);
    saved[HEADER_SIZE + 1000u] ^= 1u;
    CHECK(recore_ext_link_state_load(saved, size - 1u, frame) == RECORE_E_CORE);
    CHECK(recore_ext_link_last_error_detail() == RECORE_LINK_DETAIL_SIZE);
    CHECK(recore_ext_link_state_load(saved, size, frame + 1u) == RECORE_E_CORE);
    CHECK(recore_ext_link_last_error_detail() == RECORE_LINK_DETAIL_FRAME);
    CHECK(recore_ext_link_state_load(NULL, size, frame) == RECORE_E_ARGUMENT);
    CHECK(current_identity() == before);

    /* the ring */
    CHECK(recore_ext_link_slot_save(0) == RECORE_E_STATE);
    CHECK(recore_ext_link_slots_configure(2) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_slots_configure(35) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_slots_configure(8) == RECORE_OK);
    CHECK(recore_ext_link_slots_configure(8) == RECORE_E_STATE);
    CHECK(recore_ext_link_slot_frame(0) == RECORE_LINK_FRAME_NONE);
    CHECK(recore_ext_link_slot_hash(0, 0) == 0u);
    CHECK(recore_ext_link_slot_load(0) == RECORE_E_STATE);
    CHECK(recore_ext_link_slot_save(8) == RECORE_E_ARGUMENT);
    uint32_t start = recore_ext_link_logical_frame();
    CHECK(recore_ext_link_slot_save(3) == RECORE_OK);
    CHECK(recore_ext_link_slot_frame(3) == start);
    uint64_t slot_hash = recore_ext_link_slot_hash(3, 0);
    CHECK(slot_hash != 0u && slot_hash == recore_ext_link_state_hash(0));
    CHECK(recore_ext_link_slot_hash(3, 5) != slot_hash);
    const uint8_t *slot = recore_ext_link_slot_data(3);
    CHECK(slot && snapshot_identity(slot, recore_ext_link_state_size()) == current_identity());
    CHECK(play(2, 8, RECORE_LINK_RUN_VIDEO));
    uint64_t straight = current_identity();
    CHECK(recore_ext_link_slot_load(3) == RECORE_OK);
    CHECK(recore_ext_link_logical_frame() == start);
    CHECK(play(2, 8, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_REPLAY));
    CHECK(current_identity() == straight);
    CHECK(recore_ext_link_slots_configure(0) == RECORE_OK);
    CHECK(recore_ext_link_slot_frame(3) == RECORE_LINK_FRAME_NONE);
    free(saved);
    CHECK(recore_ext_link_close() == RECORE_OK);
}

/*
 * A self-made cartridge that plays a rising channel 1 sweep that overflows (frequency 0x7f0, shift 1,
 * time 1), as game sound effects do. mGBA then leaves the sweep step below zero for as long as the
 * sweep stays enabled; rollback slots taken after that must still load (production rooms crashed on
 * "Loading whole-link state frame ... failed: invalid snapshot").
 */
static game sweep_overflow_rom(void) {
    static const uint32_t code[] = {
        0xE3A00404u, /* mov r0, #0x04000000 */
        0xE3A01080u, /* mov r1, #0x80 */
        0xE1C018B4u, /* strh r1, [r0, #0x84]  SOUNDCNT_X: sound on */
        0xE3A01CFFu, /* mov r1, #0xff00 */
        0xE3811077u, /* orr r1, r1, #0x77 */
        0xE1C018B0u, /* strh r1, [r0, #0x80]  SOUNDCNT_L: every PSG channel, full volume */
        0xE3A01011u, /* mov r1, #0x11 */
        0xE1C016B0u, /* strh r1, [r0, #0x60]  SOUND1CNT_L: sweep up, shift 1, time 1 */
        0xE3A01A0Fu, /* mov r1, #0xf000 */
        0xE1C016B2u, /* strh r1, [r0, #0x62]  SOUND1CNT_H: volume 15 */
        0xE3A01C87u, /* mov r1, #0x8700 */
        0xE38110F0u, /* orr r1, r1, #0xf0 */
        0xE1C016B4u, /* strh r1, [r0, #0x64]  SOUND1CNT_X: frequency 0x7f0, restart */
        0xEAFFFFFEu, /* b . */
    };
    game g;
    memset(&g, 0, sizeof(g));
    g.rom_size = 0x1000u;
    g.rom = calloc(1, g.rom_size);
    const uint32_t branch = 0xEA00002Eu; /* b 0x080000c0 */
    memcpy(g.rom, &branch, sizeof(branch));
    memcpy(g.rom + 0xA0, "SWEEPTEST   ", 12);
    memcpy(g.rom + 0xAC, "ZSWE01", 6);
    g.rom[0xB2] = 0x96u;
    uint8_t check = 0;
    for (int i = 0xA0; i < 0xBD; i += 1) check = (uint8_t)(check - g.rom[i]);
    g.rom[0xBD] = (uint8_t)(check - 0x19u);
    memcpy(g.rom + 0xC0, code, sizeof(code));
    memcpy(g.rom + 0x800, "SRAM_V113", 9);
    return g;
}

static void test_sweep_overflow_slots(void) {
    game rom = sweep_overflow_rom();
    CHECK(open_session(&rom, 2, 0, false));
    /* the sweep runs at 128 Hz: two seconds take the step far below zero */
    CHECK(play(2, 120, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_AUDIO));
    CHECK(recore_ext_link_slots_configure(8) == RECORE_OK);
    uint32_t start = recore_ext_link_logical_frame();
    CHECK(recore_ext_link_slot_save(0) == RECORE_OK);
    CHECK(play(2, 6, RECORE_LINK_RUN_VIDEO));
    uint64_t straight = current_identity();
    CHECK(recore_ext_link_slot_load(0) == RECORE_OK);
    CHECK(recore_ext_link_last_error() == 0u);
    CHECK(recore_ext_link_last_error_detail() == RECORE_LINK_DETAIL_NONE);
    CHECK(recore_ext_link_logical_frame() == start);
    CHECK(play(2, 6, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_REPLAY));
    CHECK(current_identity() == straight);
    /* the same bytes through the import path a joining or recovering player takes */
    uint32_t size = 0;
    uint8_t *saved = snapshot(&size);
    uint32_t frame = recore_ext_link_logical_frame();
    CHECK(saved != NULL);
    CHECK(saved && recore_ext_link_state_load(saved, size, frame) == RECORE_OK);
    free(saved);
    CHECK(recore_ext_link_close() == RECORE_OK);
    free(rom.rom);
}

static void test_saves(const game *red) {
    if (!red->sram) {
        return;
    }
    CHECK(recore_ext_link_open(2, 0) == RECORE_OK);
    void *rom = rom_copy(red);
    CHECK(recore_ext_link_load(0, rom, red->rom_size, red->sram, red->sram_size) == RECORE_OK);
    CHECK(recore_ext_link_load(1, rom, red->rom_size, NULL, 0) == RECORE_OK);
    CHECK(play(2, 30, RECORE_LINK_RUN_VIDEO));
    CHECK(recore_ext_link_save_size(0) == red->sram_size);
    const uint8_t *save = recore_ext_link_save_data(0);
    CHECK(save && memcmp(save, red->sram, red->sram_size) == 0);
    const uint8_t *other = recore_ext_link_save_data(1);
    CHECK(!other || recore_ext_link_save_size(1) != red->sram_size || memcmp(other, red->sram, red->sram_size) != 0);
    CHECK(recore_ext_link_save_size(2) == 0u && recore_ext_link_save_data(2) == NULL);
    CHECK(recore_ext_link_close() == RECORE_OK);
}

/* Classic lockstep: a seat leaves and the others keep playing; snapshots and the ring after it. */
static bool play_seats(uint32_t mask, uint32_t frames) {
    for (uint32_t i = 0; i < frames; i += 1) {
        uint32_t frame = recore_ext_link_logical_frame();
        for (uint32_t seat = 0; seat < 4u; seat += 1) {
            if ((mask & (1u << seat)) && recore_ext_link_input(seat, frame, keys_for(seat, frame)) != RECORE_OK) {
                return false;
            }
        }
        if (recore_ext_link_run(RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_AUDIO) != RECORE_OK) {
            return false;
        }
    }
    return true;
}

static void test_detach(const game *red) {
    CHECK(open_session(red, 3, 0, true));
    CHECK(recore_ext_link_slots_configure(8) == RECORE_OK);
    CHECK(play_seats(0x7u, 120));
    CHECK(recore_ext_link_slot_save(0) == RECORE_OK);
    CHECK(recore_ext_link_attached() == 0x7u);
    CHECK(recore_ext_link_read_memory(0, 0x080000B2u, 1) == 0x96u);
    CHECK(recore_ext_link_read_memory(1, 0x080000B2u, 2) != 0u);
    CHECK(recore_ext_link_read_memory(0, 0x080000B2u, 3) == 0u);
    uint32_t size_before = recore_ext_link_state_size();

    CHECK(recore_ext_link_detach(9) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_detach(1) == RECORE_OK);
    CHECK(recore_ext_link_attached() == 0x5u);
    CHECK(recore_ext_link_detach(1) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_input(1, recore_ext_link_logical_frame(), 0) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_seat_hash(1, 0) == 0u);
    CHECK(recore_ext_link_frame(1)->data == 0u);
    CHECK(recore_ext_link_slot_load(0) != RECORE_OK); /* the ring was released */
    CHECK(recore_ext_link_state_size() > 0u && recore_ext_link_state_size() < size_before);

    CHECK(play_seats(0x5u, 120));
    uint32_t size = recore_ext_link_state_size();
    uint8_t *snapshot = malloc(size);
    uint32_t frame = recore_ext_link_logical_frame();
    CHECK(snapshot && recore_ext_link_state_save(snapshot, size) == size);
    uint64_t hash = recore_ext_link_state_hash(0);
    CHECK(play_seats(0x5u, 60));
    uint64_t later = recore_ext_link_state_hash(0);
    CHECK(recore_ext_link_state_load(snapshot, size, frame) == RECORE_OK);
    CHECK(recore_ext_link_state_hash(0) == hash);
    CHECK(play_seats(0x5u, 60));
    CHECK(recore_ext_link_state_hash(0) == later);
    CHECK(recore_ext_link_slots_configure(8) == RECORE_OK);
    CHECK(recore_ext_link_slot_save(1) == RECORE_OK);
    CHECK(recore_ext_link_slot_load(1) == RECORE_OK);
    CHECK(recore_ext_link_seat_hash(0, 0) != 0u && recore_ext_link_seat_hash(0, 0) == recore_ext_link_seat_hash(0, 0));
    CHECK(recore_ext_link_save_size(1) == 0u);

    CHECK(recore_ext_link_detach(2) == RECORE_OK);
    CHECK(recore_ext_link_detach(0) == RECORE_E_STATE); /* the last seat stays */
    CHECK(play_seats(0x1u, 30));
    CHECK(recore_ext_link_reset() == RECORE_OK);
    CHECK(play_seats(0x1u, 30));
    free(snapshot);
    CHECK(recore_ext_link_close() == RECORE_OK);
    CHECK(recore_ext_link_detach(0) == RECORE_E_STATE);
    CHECK(recore_ext_link_reset() == RECORE_E_STATE);
    CHECK(recore_ext_link_attached() == 0u);
}

static void test_single_player_exclusion(const game *red) {
    /* (one successful single-player load per recore_init: mGBA's libretro frontend frees its
       audio buffers in retro_deinit, not retro_unload_game, so a second load would leak 8 KiB
       under LeakSanitizer whatever the extension does) */
    CHECK(recore_init() == RECORE_OK);
    CHECK(open_session(red, 2, 0, false));
    CHECK(recore_load_game("/content/firered.gba", rom_copy(red), red->rom_size) == RECORE_E_STATE);
    CHECK(recore_load_no_game() == RECORE_E_STATE);
    CHECK(play(2, 10, RECORE_LINK_RUN_VIDEO));
    CHECK(recore_ext_link_close() == RECORE_OK);
    /* single player in the same instance after the session, and no session while it is loaded */
    CHECK(recore_load_game("/content/firered.gba", rom_copy(red), red->rom_size) == RECORE_OK);
    CHECK(recore_ext_link_open(2, 0) == RECORE_E_STATE);
    for (int i = 0; i < 10; i += 1) {
        CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    }
    CHECK(recore_frame()->width == 240u);
    recore_unload();
    /* deinit closes an open session too */
    CHECK(open_session(red, 2, 0, false));
    recore_deinit();
    CHECK(recore_ext_link_logical_frame() == RECORE_LINK_FRAME_NONE);
    CHECK(recore_ext_link_close() == RECORE_E_STATE);
}


/* ---- Game Boy / Game Boy Color rooms ---- */

/* A generated link-cable cartridge (no commercial content): MBC1+RAM+BATTERY, 32 KiB ROM, 8 KiB
 * RAM. It sends 256 bytes over the serial port, `i ^ key` for transfer i, and stores each byte it
 * receives at cartridge RAM $A000 + i. The master clocks every transfer (SC $81) after a short
 * delay; the slave arms each one on the external clock (SC $80). */
static void gb_link_rom(uint8_t *rom, bool master) {
    static const uint8_t logo[48] = {
        0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b, 0x03, 0x73, 0x00, 0x83, 0x00, 0x0c, 0x00, 0x0d,
        0x00, 0x08, 0x11, 0x1f, 0x88, 0x89, 0x00, 0x0e, 0xdc, 0xcc, 0x6e, 0xe6, 0xdd, 0xdd, 0xd9, 0x99,
        0xbb, 0xbb, 0x67, 0x63, 0x6e, 0x0e, 0xec, 0xcc, 0xdd, 0xdc, 0x99, 0x9f, 0xbb, 0xb9, 0x33, 0x3e,
    };
    const uint8_t code[] = {
        0xf3,                                   /* 150 di */
        0x31, 0xfe, 0xff,                       /* 151 ld sp,$fffe */
        0x3e, 0x0a, 0xea, 0x00, 0x00,           /* 154 ld a,$0a; ld ($0000),a: cartridge RAM on */
        0x21, 0x00, 0xa0,                       /* 159 ld hl,$a000 */
        0x0e, 0x00,                             /* 15c ld c,0 */
        0x79,                                   /* 15e loop: ld a,c */
        0xee, master ? 0x5a : 0xa5,             /* 15f xor key */
        0xe0, 0x01,                             /* 161 ldh (SB),a */
        0x06, master ? 0x40 : 0x01,             /* 163 ld b,delay */
        0x05, 0x20, 0xfd,                       /* 165 dec b; jr nz,-3 */
        0x3e, master ? 0x81 : 0x80,             /* 168 ld a,SC */
        0xe0, 0x02,                             /* 16a ldh (SC),a */
        0xf0, 0x02, 0xcb, 0x7f, 0x20, 0xfa,     /* 16c wait: ldh a,(SC); bit 7,a; jr nz,wait */
        0xf0, 0x01,                             /* 172 ldh a,(SB) */
        0x22,                                   /* 174 ld (hl+),a */
        0x0c,                                   /* 175 inc c */
        0x20, 0xe6,                             /* 176 jr nz,loop */
        0x18, 0xfe,                             /* 178 jr $ */
    };
    memset(rom, 0, 32768);
    rom[0x100] = 0x00;
    rom[0x101] = 0xc3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    memcpy(rom + 0x104, logo, sizeof(logo));
    memcpy(rom + 0x134, master ? "LINK MASTER" : "LINK SLAVE", master ? 11 : 10);
    rom[0x147] = 0x03;
    rom[0x148] = 0x00;
    rom[0x149] = 0x02;
    uint8_t checksum = 0;
    for (int i = 0x134; i <= 0x14c; i += 1) {
        checksum = (uint8_t)(checksum - rom[i] - 1u);
    }
    rom[0x14d] = checksum;
    memcpy(rom + 0x150, code, sizeof(code));
}

static bool open_pair(const game *a, const game *b, uint32_t local_seat, bool with_sram) {
    if (recore_ext_link_open(2, local_seat) != RECORE_OK) {
        return false;
    }
    recore_ext_link_set_rtc_epoch(1767225600000ull);
    const game *seats[2] = {a, b};
    void *shared = a == b ? rom_copy(a) : NULL;
    for (uint32_t seat = 0; seat < 2u; seat += 1) {
        const game *g = seats[seat];
        void *rom = shared ? shared : rom_copy(g);
        if (recore_ext_link_load(seat, rom, g->rom_size, with_sram ? g->sram : NULL, with_sram ? g->sram_size : 0u) != RECORE_OK) {
            return false;
        }
    }
    return true;
}

static void seat_hashes(uint32_t out[2]) {
    out[0] = recore_ext_link_seat_hash(0, 0x6d474241u);
    out[1] = recore_ext_link_seat_hash(1, 0x6d474241u);
}

static void test_gb_link_transfers(void) {
    game master = {0};
    game slave = {0};
    master.rom_size = slave.rom_size = 32768u;
    master.rom = malloc(32768u);
    slave.rom = malloc(32768u);
    gb_link_rom(master.rom, true);
    gb_link_rom(slave.rom, false);
    CHECK(open_pair(&master, &slave, 0, false));
    recore_frame_info *frame = recore_ext_link_frame(0);
    CHECK(frame && frame->width == 160u && frame->height == 144u && frame->pitch == 320u && frame->pixel_format == 2u);
    CHECK(play(2, 120, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_AUDIO));
    CHECK(recore_ext_link_logical_frame() == 120u);
    CHECK(frame && frame->serial == 120u);
    uint32_t received = 0;
    for (uint32_t i = 0; i < 256u; i += 1) {
        const uint32_t at_master = recore_ext_link_read_memory(0, 0xa000u + i, 1);
        const uint32_t at_slave = recore_ext_link_read_memory(1, 0xa000u + i, 1);
        received += at_master == (i ^ 0xa5u) && at_slave == (i ^ 0x5au) ? 1u : 0u;
    }
    CHECK(received == 256u);
    if (received != 256u) {
        fprintf(stderr, "GB link: %u of 256 transfers arrived intact (first bytes %02x %02x / %02x %02x)\n", received,
                recore_ext_link_read_memory(0, 0xa000u, 1), recore_ext_link_read_memory(0, 0xa001u, 1),
                recore_ext_link_read_memory(1, 0xa000u, 1), recore_ext_link_read_memory(1, 0xa001u, 1));
    }
    /* the battery save carries the received bytes */
    CHECK(recore_ext_link_save_size(1) == 8192u);
    const uint8_t *save = recore_ext_link_save_data(1);
    CHECK(save && save[0] == 0x5au && save[255] == (255u ^ 0x5au));
    CHECK(recore_ext_link_close() == RECORE_OK);
    free(master.rom);
    free(slave.rom);
}

static void test_gb_rooms(const game *gold, const game *zelda, const game *red) {
    /* two consoles only, and one platform in a room */
    CHECK(recore_ext_link_open(3, 0) == RECORE_OK);
    CHECK(recore_ext_link_load(0, rom_copy(gold), gold->rom_size, NULL, 0) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_close() == RECORE_OK);
    CHECK(recore_ext_link_open(2, 0) == RECORE_OK);
    CHECK(recore_ext_link_load(0, rom_copy(gold), gold->rom_size, NULL, 0) == RECORE_OK);
    CHECK(recore_ext_link_load(1, rom_copy(red), red->rom_size, NULL, 0) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_link_logical_frame() == RECORE_LINK_FRAME_NONE);
    CHECK(recore_ext_link_close() == RECORE_OK);

    /* Pokemon Gold with its battery save on both seats */
    CHECK(open_pair(gold, gold, 1, true));
    recore_frame_info *frame = recore_ext_link_frame(1);
    CHECK(frame && frame->width == 160u && frame->height == 144u && frame->pitch == 320u && frame->data != 0u);
    CHECK(recore_av()->base_width == 160u && recore_av()->base_height == 144u);
    CHECK(recore_av()->fps > 59.7 && recore_av()->fps < 59.8);
    CHECK(recore_av()->sample_rate == 131072.0);
    /* no whole-link snapshots in GB rooms */
    CHECK(recore_ext_link_state_size() == 0u);
    CHECK(recore_ext_link_slots_configure(8) == RECORE_E_UNSUPPORTED);
    uint8_t header[96] = {0};
    CHECK(recore_ext_link_state_load(header, sizeof(header), 0) == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_state_hash(0) == 0u);
    /* the save is the battery RAM plus the cartridge clock (MBC3 RTC); at load it is the given one */
    const uint32_t save_size = recore_ext_link_save_size(0);
    CHECK(save_size >= 32768u && save_size <= 32768u + 64u);
    const uint8_t *save = recore_ext_link_save_data(0);
    CHECK(save && gold->sram && gold->sram_size >= 32768u && memcmp(save, gold->sram, 32768u) == 0);
    recore_audio_clear();
    CHECK(play(2, 600, RECORE_LINK_RUN_VIDEO | RECORE_LINK_RUN_AUDIO));
    CHECK(recore_ext_link_logical_frame() == 600u);
    CHECK(frame && frame->serial == 600u);
    CHECK(recore_ext_link_frame(0)->serial == 0u); /* only the local seat is rasterized */
    CHECK(recore_audio_available() > 0u);
    /* mGBA appends the clock's state once the game latches it */
    const uint32_t played_size = recore_ext_link_save_size(0);
    CHECK(played_size >= save_size && played_size <= 32768u + 64u && recore_ext_link_save_data(0) != NULL);
    printf("native link-mgba: Pokemon Gold save %u bytes at load, %u after 600 frames\n", save_size, played_size);
    uint32_t hashes[2];
    seat_hashes(hashes);
    CHECK(hashes[0] != 0u && hashes[1] != 0u);
    CHECK(recore_ext_link_close() == RECORE_OK);

    /* the same inputs give the same consoles, whatever is rasterized or heard */
    uint32_t expected[2] = {0};
    for (uint32_t combo = 0; combo < 4u; combo += 1) {
        const uint32_t flags = ((combo & 1u) ? RECORE_LINK_RUN_VIDEO : 0u) | ((combo & 2u) ? RECORE_LINK_RUN_AUDIO : 0u);
        CHECK(open_pair(gold, gold, combo & 1u, true));
        CHECK(play(2, 600, flags));
        uint32_t got[2];
        seat_hashes(got);
        if (combo == 0u) {
            expected[0] = got[0];
            expected[1] = got[1];
        }
        CHECK(got[0] == expected[0] && got[1] == expected[1]);
        CHECK(recore_ext_link_close() == RECORE_OK);
    }
    CHECK(expected[0] == hashes[0] && expected[1] == hashes[1]);

    /* a DMG game; a seat leaves and the other keeps playing; the room resets */
    CHECK(open_pair(zelda, zelda, 0, false));
    CHECK(play(2, 300, RECORE_LINK_RUN_VIDEO));
    CHECK(recore_ext_link_read_memory(0, 0x0134u, 1) == (uint32_t)zelda->rom[0x134]);
    CHECK(recore_ext_link_detach(1) == RECORE_OK);
    CHECK(recore_ext_link_attached() == 0x1u);
    CHECK(play_seats(0x1u, 120));
    CHECK(recore_ext_link_logical_frame() == 420u);
    CHECK(recore_ext_link_detach(0) == RECORE_E_STATE);
    CHECK(recore_ext_link_reset() == RECORE_OK);
    CHECK(play_seats(0x1u, 60));
    CHECK(recore_ext_link_close() == RECORE_OK);
}

/* The fixtures directory: argv[1] (the WASM build, whose environment is its own), or $REBIT_FIXTURES. */
int main(int argc, char **argv) {
    g_fixtures = argc > 1 ? argv[1] : getenv("REBIT_FIXTURES");
    CHECK((recore_capabilities() & RECORE_CAP_EXT_LINK_MGBA) != 0u);
    CHECK((recore_capabilities() & RECORE_CAP_EXT_MULTI) != 0u);
    CHECK(strcmp(recore_ext_link_version(), RECORE_LINK_VERSION) == 0);
    test_sweep_overflow_slots();
    game red;
    game kirby;
    if (!load_game("246", &red) || !load_game("474", &kirby)) {
        printf("native link-mgba: skipped (no FireRed 246 / Kirby 474 under $REBIT_FIXTURES/mgba)\n");
        return 0;
    }
    test_lifecycle(&kirby);
    test_input_and_flags(&red);
    test_states_and_slots(&red);
    test_saves(&red);
    test_detach(&red);
    test_single_player_exclusion(&red);
    test_gb_link_transfers();
    game gold;
    game zelda;
    if (load_fixture("sameboy", "1615", &gold) && load_fixture("sameboy", "55", &zelda)) {
        test_gb_rooms(&gold, &zelda, &red);
    } else {
        printf("native link-mgba: GB rooms skipped (no Pokemon Gold 1615 / Zelda 55 under $REBIT_FIXTURES/sameboy)\n");
    }
    free(gold.rom);
    free(gold.sram);
    free(zelda.rom);
    free(zelda.sram);
    free(red.rom);
    free(red.sram);
    free(kirby.rom);
    free(kirby.sram);
    if (g_failures) {
        fprintf(stderr, "%d of %d checks failed\n", g_failures, g_checks);
        return 1;
    }
    printf("native link-mgba: %d checks passed\n", g_checks);
    return 0;
}
