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

/* The cartridge (*.gba) and first battery save (sram-*.bin) of a fixture game. */
static const char *g_fixtures;

static bool load_game(const char *id, game *out) {
    memset(out, 0, sizeof(*out));
    const char *fixtures = g_fixtures;
    if (!fixtures) {
        return false;
    }
    char dir[1024];
    snprintf(dir, sizeof(dir), "%s/mgba/%s", fixtures, id);
    DIR *listing = opendir(dir);
    if (!listing) {
        return false;
    }
    char path[1536];
    for (struct dirent *entry = readdir(listing); entry; entry = readdir(listing)) {
        if (!out->rom && ends_with(entry->d_name, ".gba")) {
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
    saved[HEADER_SIZE + 1000u] ^= 1u;
    CHECK(recore_ext_link_state_load(saved, size - 1u, frame) == RECORE_E_CORE);
    CHECK(recore_ext_link_state_load(saved, size, frame + 1u) == RECORE_E_CORE);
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

/* The fixtures directory: argv[1] (the WASM build, whose environment is its own), or $REBIT_FIXTURES. */
int main(int argc, char **argv) {
    g_fixtures = argc > 1 ? argv[1] : getenv("REBIT_FIXTURES");
    CHECK((recore_capabilities() & RECORE_CAP_EXT_LINK_MGBA) != 0u);
    CHECK((recore_capabilities() & RECORE_CAP_EXT_MULTI) != 0u);
    CHECK(strcmp(recore_ext_link_version(), RECORE_LINK_VERSION) == 0);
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
