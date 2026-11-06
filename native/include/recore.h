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
#define RECORE_CAP_EXT_MIC (1ull << 33)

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
