/*
 * Recore public ABI: the functions the TypeScript host calls through WASM exports.
 *
 * Identity: RECORE_ABI_VERSION. Bump it on any breaking change to these exports or to the
 * structs in recore_structs.h. "recore-abi-1" is frozen: add exports and append struct fields
 * only (docs/abi.md, "Compatibility rules").
 *
 * Conventions: 0 = OK / false, non-zero = OK / true for int returns unless noted; pointers are
 * WASM addresses; 64-bit values use BigInt on the JavaScript side (WASM_BIGINT).
 */
#ifndef RECORE_H
#define RECORE_H

#include <stddef.h>
#include <stdint.h>

#include "recore_structs.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define RECORE_API EMSCRIPTEN_KEEPALIVE
#else
#define RECORE_API
#endif

#define RECORE_ABI_VERSION "recore-abi-1"

/* Capability bits returned by recore_capabilities */
#define RECORE_CAP_SERIALIZE (1ull << 0)
/* bit 1 reserved: determinism is a proof result in the manifest, not a binary property */
#define RECORE_CAP_ACHIEVEMENTS (1ull << 2)
#define RECORE_CAP_DISK_CONTROL (1ull << 3)
#define RECORE_CAP_KEYBOARD (1ull << 4)
#define RECORE_CAP_HW_RENDER (1ull << 5)
#define RECORE_CAP_THREADS (1ull << 6)
#define RECORE_CAP_NEED_FULLPATH (1ull << 7)
#define RECORE_CAP_NO_GAME (1ull << 8)
#define RECORE_CAP_RUMBLE (1ull << 9)
/* Extension bits (32+), in the order docs/abi.md lists them; names also in recore_info_json */
#define RECORE_CAP_EXT_MULTI (1ull << 32)
#define RECORE_CAP_EXT_MIC (1ull << 33)
#define RECORE_CAP_EXT_LINK_MGBA (1ull << 34)
#define RECORE_CAP_EXT_VICE_TRAILER (1ull << 35)
#define RECORE_CAP_EXT_GEN3_LINK (1ull << 36)
#define RECORE_CAP_EXT_ARM9 (1ull << 37)

/* Flags for recore_run_frame */
#define RECORE_RUN_VIDEO (1u << 0)
#define RECORE_RUN_AUDIO (1u << 1)
#define RECORE_RUN_ACHIEVEMENTS (1u << 2)
#define RECORE_RUN_FAST_FORWARD (1u << 3)
#define RECORE_RUN_ALL (RECORE_RUN_VIDEO | RECORE_RUN_AUDIO | RECORE_RUN_ACHIEVEMENTS)

/* Error codes (negative returns) */
#define RECORE_OK 0
#define RECORE_E_STATE -1        /* wrong lifecycle state (not initialized, not loaded…) */
#define RECORE_E_ARGUMENT -2
#define RECORE_E_MEMORY -3
#define RECORE_E_CORE -4         /* the emulator core rejected the request */
#define RECORE_E_UNSUPPORTED -5

/* ---- Lifecycle ---- */
RECORE_API const char *recore_abi_version(void);
RECORE_API uint64_t recore_capabilities(void);
/* JSON: system info, AV info, controllers, input descriptors, extensions, RA console. */
RECORE_API const char *recore_info_json(void);
RECORE_API int recore_init(void);
RECORE_API void *recore_alloc(uint32_t size);
RECORE_API void recore_free(void *pointer);
/*
 * Loads content. `path` is where the file lives in the file system (always given, so cores can
 * read the name and extension). `data` may be NULL for need_fullpath cores; otherwise it must come
 * from recore_alloc and is owned by Recore from here on (freed on unload).
 */
RECORE_API int recore_load_game(const char *path, void *data, uint32_t size);
/*
 * 1 if the emulator core reads this content from the file system (need_fullpath, after the
 * core's per-extension overrides), so the host must write the file at `path` before loading.
 * Valid after recore_init.
 */
RECORE_API int recore_needs_file(const char *path);
RECORE_API int recore_load_no_game(void);
RECORE_API void recore_reset(void);
RECORE_API int recore_run_frame(uint32_t flags);
RECORE_API void recore_unload(void);
RECORE_API void recore_deinit(void);
RECORE_API int recore_is_loaded(void);

/* ---- Video, AV and input ---- */
RECORE_API recore_frame_info *recore_frame(void);
RECORE_API recore_av_info *recore_av(void);
RECORE_API recore_port_input *recore_input_block(void);
RECORE_API int recore_controller_set(uint32_t port, uint32_t device);
RECORE_API int recore_key_event(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers);
/*
 * recore_key_event with flags. RECORE_KEY_STATE_ONLY: the key is held or released for
 * RETRO_DEVICE_KEYBOARD polling, but the emulator core's keyboard callback is not called (what
 * RetroArch does with the press of a key bound to the RetroPad or a hotkey outside game focus).
 */
#define RECORE_KEY_STATE_ONLY 1u
RECORE_API int recore_key_event_ex(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers, uint32_t flags);
RECORE_API void recore_set_target_refresh_rate(double hz);
/* The audio device's rate, answered to GET_TARGET_SAMPLE_RATE (default 48000). Set before loading. */
RECORE_API void recore_set_target_sample_rate(uint32_t rate);
RECORE_API void recore_set_fast_forward_ratio(float ratio);

/*
 * ---- Hardware rendering (RECORE_CAP_HW_RENDER; other artifacts return RECORE_E_UNSUPPORTED) ----
 *
 * The host shares its WebGL2 context with the emulator core: it sets `Module.recoreWebGL` to its
 * WebGL2RenderingContext and calls recore_hw_attach before recore_load_game. Recore registers the
 * context with Emscripten's GL layer, answers SET_HW_RENDER, allocates the render target after
 * load and calls the core's context_reset. Artifacts also add `Module.recoreGlTexture(name)`, which
 * returns the WebGLTexture for a GL name (recore_hw()->texture).
 */
RECORE_API recore_hw_info *recore_hw(void);
RECORE_API int recore_hw_attach(void);
/* The WebGL context was lost: calls the core's context_destroy; GL names become invalid. */
RECORE_API int recore_hw_context_lost(void);
/* The WebGL context was restored: re-attaches it, recreates the render target, calls context_reset. */
RECORE_API int recore_hw_context_restored(void);
/*
 * Reads the latest hardware-rendered frame back into memory as XRGB8888, top row first, and
 * returns a frame description of that copy (for screenshots, thumbnails and stream capture), or
 * NULL when there is no hardware frame. Valid until the next call.
 */
RECORE_API recore_frame_info *recore_hw_capture(void);

/* ---- Audio ---- */
RECORE_API uint32_t recore_audio_available(void);
/* Moves up to max_frames stereo frames into the buffer at recore_audio_buffer(); returns the count. */
RECORE_API uint32_t recore_audio_read(uint32_t max_frames);
RECORE_API int16_t *recore_audio_buffer(void);
RECORE_API void recore_audio_clear(void);
RECORE_API void recore_audio_status(uint32_t active, uint32_t occupancy_percent, uint32_t underrun_likely);

/* ---- States and rollback slots ---- */
RECORE_API uint32_t recore_state_size(void);
RECORE_API uint32_t recore_state_save(void *out, uint32_t size);
RECORE_API int recore_state_load(const void *in, uint32_t size);
RECORE_API uint64_t recore_state_hash(uint64_t seed);
/* 1: this runtime's states and state hash use the rollback netplay savestate context, as its slots do (rooms). */
RECORE_API void recore_set_state_context(uint32_t rollback);
RECORE_API int recore_slots_configure(uint32_t count);
RECORE_API int recore_slot_save(uint32_t slot);
RECORE_API int recore_slot_load(uint32_t slot);
RECORE_API uint64_t recore_slot_hash(uint32_t slot, uint64_t seed);
RECORE_API void *recore_slot_data(uint32_t slot);
RECORE_API uint64_t recore_slot_frame(uint32_t slot);
RECORE_API uint32_t recore_slot_size(void);
RECORE_API void recore_set_frame(uint64_t frame);

/* ---- Memory and saves ---- */
RECORE_API void *recore_memory_data(uint32_t id);
RECORE_API uint32_t recore_memory_size(uint32_t id);
/*
 * The memory map the core declared (RETRO_ENVIRONMENT_SET_MEMORY_MAPS): which of its buffers back
 * which addresses of the emulated system. Hosts that inspect or annotate a running game build views
 * over the module's memory from it. recore_memory_map_entry returns a recore_memory_region that is
 * valid until the next call, or NULL past the end; the count is 0 when the core declares no map.
 */
typedef struct recore_memory_region {
    uint32_t start;   /* first emulated address */
    uint32_t length;  /* bytes */
    uint32_t pointer; /* address in the module's memory of the byte at `start`; 0 when unmapped */
} recore_memory_region;
RECORE_API uint32_t recore_memory_map_count(void);
RECORE_API const recore_memory_region *recore_memory_map_entry(uint32_t index);
/*
 * Emulator cores that keep their saves as files in /saves (PUAE's redirected floppies and WHDLoad
 * saves) write them through buffered stdio. This flushes every open stream, so the files are
 * complete before the host reads or replaces them. Call it between frames.
 */
RECORE_API int recore_saves_flush(void);

/* ---- Disk control (cores that set SET_DISK_CONTROL_[EXT_]INTERFACE, RECORE_CAP_DISK_CONTROL) ---- */
/* Images in the core's list (an M3U playlist, a multi-disc PBP...); 0 without disk control. */
RECORE_API uint32_t recore_disk_count(void);
/* The inserted image; count means "no disk". */
RECORE_API uint32_t recore_disk_index(void);
/* 1 = tray open, 0 = closed, RECORE_E_UNSUPPORTED without disk control. */
RECORE_API int recore_disk_ejected(void);
RECORE_API int recore_disk_eject(uint32_t ejected);
/* Like RetroArch, only while the tray is open (RECORE_E_STATE otherwise); index <= count. */
RECORE_API int recore_disk_set_index(uint32_t index);
/* Appends an empty slot; fill it with recore_disk_replace. */
RECORE_API int recore_disk_add(void);
/* Points slot `index` at an image in the file system; NULL or "" removes the image. */
RECORE_API int recore_disk_replace(uint32_t index, const char *path);
/* The core's label for an image (cores with the ext interface), "" when it has none. */
RECORE_API const char *recore_disk_label(uint32_t index);

/* ---- Options ---- */
RECORE_API const char *recore_options_json(void);
RECORE_API int recore_option_set(const char *key, const char *value);
RECORE_API const char *recore_option_get(const char *key);
RECORE_API uint64_t recore_options_hash(void);

/* ---- Cheats ---- */
RECORE_API int recore_cheat_set(uint32_t index, uint32_t enabled, const char *code);
RECORE_API int recore_cheat_reset(void);

/* ---- Frontend values ---- */
RECORE_API void recore_set_username(const char *name);
RECORE_API void recore_set_language(uint32_t language);

/* ---- Output events ---- */
/* Returns the oldest queued event, or NULL. It stays valid until recore_event_pop. */
RECORE_API const recore_event *recore_event_next(void);
RECORE_API void recore_event_pop(void);

/* ---- Microphone extension `mic` (RECORE_CAP_EXT_MIC) ----
 * Mono S16 PCM at the rate recore_info_json reports as "micSampleRate". The emulator core reads
 * it while active; set_active(0) stops it and drops what is queued. Both return or do nothing
 * with RECORE_E_UNSUPPORTED in artifacts without a microphone. */
RECORE_API int recore_ext_mic_push(const int16_t *pcm, uint32_t frames);
RECORE_API int recore_ext_mic_set_active(uint32_t active);

/* ---- VICE frontend clock `vice-trailer` (RECORE_CAP_EXT_VICE_TRAILER; vice_x64 only) ----
 * VICE's libretro clock `retro_now` (microseconds, outside the machine snapshot), which C64 room peers
 * carry next to the snapshot (docs/abi.md, "VICE clock extension"). Other artifacts: 0 and
 * RECORE_E_UNSUPPORTED. */
RECORE_API int64_t recore_ext_vice_now(void);
RECORE_API int recore_ext_vice_set_now(int64_t now);

/* ---- Link cable extension `link-mgba` (with `multi`; RECORE_CAP_EXT_LINK_MGBA) ----
 * 2 to 4 GBAs linked by cable in this instance, through mGBA's SIO lockstep coordinator, or two Game
 * Boy / Game Boy Color consoles through mGBA's GB SIO lockstep (build 5), outside the libretro
 * single-player path (docs/abi.md, "Link extension `link-mgba`"). Single-threaded: call
 * between frames, from the thread that runs the module. Not while single-player content is loaded,
 * and recore_load_game / recore_load_no_game return RECORE_E_STATE while a link session is open.
 * Artifacts without the extension return RECORE_E_UNSUPPORTED (or 0 / NULL / RECORE_LINK_FRAME_NONE).
 */
#define RECORE_LINK_VERSION "link-mgba-2"
#define RECORE_LINK_SNAPSHOT_ABI 3u
#define RECORE_LINK_MIN_PLAYERS 2u
#define RECORE_LINK_MAX_PLAYERS 4u
#define RECORE_LINK_NO_SEAT 0xffffffffu  /* local_seat of a spectator: every seat rasterized, seat 0's audio */
#define RECORE_LINK_MIN_SLOTS 3u
#define RECORE_LINK_MAX_SLOTS 34u
#define RECORE_LINK_FRAME_NONE 0xffffffffu
#define RECORE_LINK_KEY_MASK 0x3ffu      /* GBA KEYINPUT bits, pressed = 1: A B Select Start Right Left Up Down R L */
/* Flags for recore_ext_link_run */
#define RECORE_LINK_RUN_VIDEO (1u << 0)  /* publish the rasterized seats' frames (serial, frame) */
#define RECORE_LINK_RUN_AUDIO (1u << 1)  /* produce the local seat's audio into recore_audio_* */
#define RECORE_LINK_RUN_ACHIEVEMENTS (1u << 2) /* evaluate RetroAchievements for the local seat (never on replay frames) */
#define RECORE_LINK_RUN_REPLAY (1u << 4) /* a rollback replay frame (not a new confirmed or predicted frame) */
/* recore_ext_link_last_error: why the last call failed (diagnostics; build 13's values) */
#define RECORE_LINK_ERROR_NONE 0u
#define RECORE_LINK_ERROR_NOT_LOADED 1u
#define RECORE_LINK_ERROR_SLOT_COUNT 2u
#define RECORE_LINK_ERROR_STATE_UNAVAILABLE 3u
#define RECORE_LINK_ERROR_ALLOCATION 4u
#define RECORE_LINK_ERROR_SLOT 5u
#define RECORE_LINK_ERROR_SERIALIZE 6u
#define RECORE_LINK_ERROR_DESERIALIZE 7u
#define RECORE_LINK_ERROR_SNAPSHOT 8u
/* recore_ext_link_last_error_detail: which check rejected a snapshot (RECORE_LINK_ERROR_SNAPSHOT; build 6) */
#define RECORE_LINK_DETAIL_NONE 0u
#define RECORE_LINK_DETAIL_GEOMETRY 1u /* the session cannot describe a snapshot (not loaded, sizes) */
#define RECORE_LINK_DETAIL_HEADER 2u   /* magic, ABI or layout sizes */
#define RECORE_LINK_DETAIL_SIZE 3u     /* total, core or driver state size */
#define RECORE_LINK_DETAIL_ROSTER 4u   /* player count or attached seats */
#define RECORE_LINK_DETAIL_FRAME 5u    /* not the expected logical frame */
#define RECORE_LINK_DETAIL_SAVEDATA 6u /* a seat's save capacity */
#define RECORE_LINK_DETAIL_HASH 7u     /* stored hashes do not match the bytes */
#define RECORE_LINK_DETAIL_PSG 8u      /* a seat's sound channel state is out of range */
#define RECORE_LINK_ERROR_FRAME 9u
#define RECORE_LINK_ERROR_NO_PROGRESS 10u
#define RECORE_LINK_ERROR_UNSUPPORTED 0xffffffffu

RECORE_API const char *recore_ext_link_version(void);
/* Starts a session of `players` seats; this device plays `local_seat` (or RECORE_LINK_NO_SEAT). */
RECORE_API int recore_ext_link_open(uint32_t players, uint32_t local_seat);
/*
 * One seat's cartridge and battery save. `rom` comes from recore_alloc and Recore owns it from this
 * call on, also when it fails (the same pointer may be given for several seats); `sram` is copied.
 * When the last seat is given, every console is created and reset together (frame 0).
 */
RECORE_API int recore_ext_link_load(uint32_t seat, void *rom, uint32_t rom_size, const void *sram, uint32_t sram_size);
RECORE_API int recore_ext_link_close(void);
/* The RTC's clock at frame 0 (ms since 1970, UTC); it advances with the frame counter, never the wall clock. */
RECORE_API int recore_ext_link_set_rtc_epoch(uint64_t epoch_ms);
/* Seats rasterized besides the local one (spectator grids); bit n = seat n. */
RECORE_API int recore_ext_link_render_mask(uint32_t mask);
/* A seat's held keys for the next frame; `frame` must be recore_ext_link_logical_frame(). */
RECORE_API int recore_ext_link_input(uint32_t seat, uint32_t frame, uint32_t held);
/* Runs every console to the next logical frame. RECORE_LINK_RUN_* flags. */
RECORE_API int recore_ext_link_run(uint32_t flags);
/* Frames run since load (or the loaded snapshot's frame); RECORE_LINK_FRAME_NONE before the session starts. */
RECORE_API uint32_t recore_ext_link_logical_frame(void);
/* A seat's live framebuffer (RGB565, 240x160, tight rows), valid until close. */
RECORE_API recore_frame_info *recore_ext_link_frame(uint32_t seat);
/* Whole-link snapshots (snapshot ABI 3): every console, the SIO coordinator and the cartridges' save bytes. */
RECORE_API uint32_t recore_ext_link_state_size(void);
RECORE_API uint32_t recore_ext_link_state_save(void *out, uint32_t size);
/* Validates (geometry, hashes, `frame`) before loading; with a ring the snapshot becomes slot 0. */
RECORE_API int recore_ext_link_state_load(const void *in, uint32_t size, uint32_t frame);
/* The snapshot hash of the current state: 32-bit canonical hash (low 32 bits of `seed`), zero-extended. */
RECORE_API uint64_t recore_ext_link_state_hash(uint64_t seed);
/* The in-memory ring of RECORE_LINK_MIN_SLOTS..MAX_SLOTS snapshots (at most 64 MiB); 0 releases it. */
RECORE_API int recore_ext_link_slots_configure(uint32_t count);
RECORE_API int recore_ext_link_slot_save(uint32_t slot);
RECORE_API int recore_ext_link_slot_load(uint32_t slot);
/* Seed 0: the slot's canonical hash, computed on first use and kept. 0 for an empty slot. */
RECORE_API uint64_t recore_ext_link_slot_hash(uint32_t slot, uint64_t seed);
RECORE_API void *recore_ext_link_slot_data(uint32_t slot);
RECORE_API uint32_t recore_ext_link_slot_frame(uint32_t slot);
/* A seat's live battery save (Flash, EEPROM or SRAM bytes): size, and a copy valid until the next call or close. */
RECORE_API uint32_t recore_ext_link_save_size(uint32_t seat);
RECORE_API void *recore_ext_link_save_data(uint32_t seat);
RECORE_API uint32_t recore_ext_link_last_error(void);
RECORE_API uint32_t recore_ext_link_last_error_detail(void);
/* Diagnostics: SIO transfers completed since load, runLoop slices of the last frame. */
RECORE_API uint32_t recore_ext_link_sio_transfers(void);
RECORE_API uint32_t recore_ext_link_slices(void);
/* Classic lockstep (build 4): a seat leaves a running session and the others keep playing; at
 * least one seat stays. Later snapshots keep the seat's place zeroed (attachedMask); the ring is
 * released. */
RECORE_API int recore_ext_link_detach(uint32_t seat);
/* The seats still in the session, one bit per seat (0 before the session starts). */
RECORE_API uint32_t recore_ext_link_attached(void);
/* A seat's bus read, width 1, 2 or 4 (RetroAchievements, link-battle detection); 0 otherwise. */
RECORE_API uint32_t recore_ext_link_read_memory(uint32_t seat, uint32_t address, uint32_t width);
/* Restarts every seat's console with the room's RTC epoch; the logical frame keeps counting. */
RECORE_API int recore_ext_link_reset(void);
/* One seat's console state hash, to locate a desync; the whole-link hash is the authority. */
RECORE_API uint32_t recore_ext_link_seat_hash(uint32_t seat, uint32_t seed);
/* Whose audio the session produces (spectators pick a seat); the local seat (seat 0 for a spectator) by default. */
RECORE_API int recore_ext_link_audio_seat(uint32_t seat);
RECORE_API uint32_t recore_ext_link_audio_seat_get(void);

/* ---- The World `world-rom` (mGBA single player only) ----
 * Makes the cartridge writable for the host: the core's own copy of the ROM is made now (mGBA otherwise
 * makes it at the first write, after which the memory map still points at the original) and the ROM
 * entries of the memory map point at it, so a byte the host writes there is the byte the game reads.
 * Costs the core's ROM copy (up to 32 MiB); only The World asks for it. RECORE_E_STATE without a game,
 * RECORE_E_UNSUPPORTED in other artifacts. */
RECORE_API int recore_ext_world_rom_writable(void);

/* ---- Game calls `arm9` (RECORE_CAP_EXT_ARM9; melonDS 1.x) ----
 * The host calls the running game's own ARM9 functions between frames (The World on DS: it adds and
 * moves characters with the game's own code). No game knowledge: the host picks the function, its
 * arguments and the stack. The memory map (recore_memory_map_*) gives the DS's main RAM.
 *
 * recore_ext_arm9_call runs only while the ARM9 waits for an interrupt (the game has finished its frame
 * and idles; recore_ext_arm9_idle says so): it saves the ARM9's registers, masks interrupts, sets r0-r3
 * (the rest on the stack), runs `func` (bit 0 = Thumb) to its return on the interpreter, then restores
 * every register, so to the game nothing ran and no time passed; only memory keeps what the function
 * wrote. `stack_top` is free memory the host chose (main RAM or DTCM; the idling thread's own stack is
 * tiny): the call's stack grows down from it. r0 goes to *result (on failure: where the CPU stopped).
 * RECORE_ARM9_NOT_IDLE: the game was not idle (ask again after a frame); RECORE_ARM9_HALTED: the
 * function waited for an interrupt; RECORE_ARM9_TIMEOUT: it did not return within the core's budget. In
 * those two cases the registers are restored but what the function wrote stays.
 * recore_ext_arm9_code_written: the host wrote code into main RAM (a patched routine); the core drops
 * compiled code there so the CPU runs the new instructions. */
#define RECORE_ARM9_MAX_ARGS 16u
#define RECORE_ARM9_NOT_IDLE 1
#define RECORE_ARM9_HALTED 2
#define RECORE_ARM9_TIMEOUT 3
RECORE_API int recore_ext_arm9_idle(void);
RECORE_API int recore_ext_arm9_call(uint32_t func, const uint32_t *args, uint32_t count, uint32_t stack_top, uint32_t *result);
RECORE_API int recore_ext_arm9_code_written(uint32_t address, uint32_t length);

/* ---- Gen 3 Link cable `gen3-link` (RECORE_CAP_EXT_GEN3_LINK; mGBA single player only) ----
 * One GBA per device, a latency-tolerant multiplayer cable between them (native/src/
 * recore_ext_gen3_link.c describes the protocol). Per frame: recore_ext_gen3_link_begin_frame (0: wait
 * and ask again), recore_run_frame, recore_ext_gen3_link_end_frame, then send recore_ext_gen3_link_outgoing's
 * message (host: to every guest; guest: to the host) in order; deliver what arrives with
 * recore_ext_gen3_link_incoming. Closing restores the console's own serial port. */
#define RECORE_GEN3_LINK_VERSION "gen3-link-1"
#define RECORE_GEN3_LINK_FLAG_GEN3 (1u << 0) /* repair the gen 3 Pokemon block checksum on the wire */
#define RECORE_GEN3_LINK_STAT_TRANSFERS 0u
#define RECORE_GEN3_LINK_STAT_FILLS 1u
#define RECORE_GEN3_LINK_STAT_ABORTS 2u
#define RECORE_GEN3_LINK_STAT_LATE 3u
#define RECORE_GEN3_LINK_STAT_WAITS 4u
#define RECORE_GEN3_LINK_STAT_GEN3_FIXED 5u
RECORE_API const char *recore_ext_gen3_link_version(void);
/* role 0 host (seat 0) or 1 guest; delay D and reply lag K in frames (D < K < 256, D <= 60). */
RECORE_API int recore_ext_gen3_link_open(uint32_t role, uint32_t seat, uint32_t players, uint32_t delay, uint32_t reply_lag, uint32_t flags);
RECORE_API int recore_ext_gen3_link_close(void);
RECORE_API int recore_ext_gen3_link_begin_frame(void);
RECORE_API int recore_ext_gen3_link_end_frame(void);
/* Copies the message end_frame prepared and returns its size (0 when none or `capacity` is short). */
RECORE_API uint32_t recore_ext_gen3_link_outgoing(void *out, uint32_t capacity);
RECORE_API int recore_ext_gen3_link_incoming(const void *data, uint32_t size);
RECORE_API uint32_t recore_ext_gen3_link_frame(void);
RECORE_API uint32_t recore_ext_gen3_link_stat(uint32_t which);

/* ---- RetroAchievements (only in artifacts built with RECORE_ENABLE_RCHEEVOS) ---- */
RECORE_API int recore_ra_set_enabled(int enabled);
RECORE_API int recore_ra_set_encore(int enabled);
RECORE_API int recore_ra_login_token(const char *username, const char *token);
RECORE_API uint32_t recore_ra_next_request(void);
RECORE_API const char *recore_ra_request_url(uint32_t id);
RECORE_API const char *recore_ra_request_post(uint32_t id);
RECORE_API const char *recore_ra_request_content_type(uint32_t id);
RECORE_API int recore_ra_http_response(uint32_t id, const uint8_t *body, uint32_t size, int status);
RECORE_API uint32_t recore_ra_event_type(void);
RECORE_API uint32_t recore_ra_event_achievement_id(void);
RECORE_API uint32_t recore_ra_event_points(void);
RECORE_API const char *recore_ra_event_title(void);
RECORE_API const char *recore_ra_event_description(void);
RECORE_API const char *recore_ra_event_badge_url(void);
RECORE_API void recore_ra_event_pop(void);
/* Bit 0 enabled, 1 logged in, 2 login pending, 3 game loaded, 4 game load pending. */
RECORE_API uint32_t recore_ra_flags(void);
RECORE_API int recore_ra_last_result(void);
RECORE_API const char *recore_ra_status(void);
RECORE_API uint32_t recore_ra_progress_size(void);
RECORE_API int recore_ra_progress_save(void *out, uint32_t size);
RECORE_API int recore_ra_progress_load(const void *in, uint32_t size);

#endif
