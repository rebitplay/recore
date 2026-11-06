# ABI

Identity: `recore-abi-1`, frozen at the end of wave 1 (NES and GBA run on it). All exports are C
functions prefixed `recore_`, declared in `native/include/recore.h` and called from the host
through WASM exports (no `cwrap` in the hot path). Structs live in WASM memory
(`native/include/recore_structs.h`); the host gets their addresses once and reads or writes them
directly.

Return codes: `0` = OK, negative = error: `RECORE_E_STATE` (-1, wrong lifecycle state),
`RECORE_E_ARGUMENT` (-2), `RECORE_E_MEMORY` (-3), `RECORE_E_CORE` (-4, the emulator core
refused), `RECORE_E_UNSUPPORTED` (-5). Pointers are 32-bit WASM addresses; 64-bit values are
BigInt on the JavaScript side (`WASM_BIGINT`).

**Compatibility rules.** Within `recore-abi-1`:

- new exports may be added, and hosts check for an export before calling it;
- fields may be appended to a struct (every shared struct starts with `uint32_t struct_size`, set
  by the native layer, and the host reads only the fields that fit);
- new event types, capability bits and run flags may be added; hosts ignore unknown ones.

Removing or changing an export, or removing or reordering struct fields, needs `recore-abi-2`.
The client pins the ABI next to each artifact (`artifacts.json`) and refuses a mismatch.

## Lifecycle

| Export | Notes |
| --- | --- |
| `const char *recore_abi_version(void)` | `"recore-abi-1"` |
| `uint64_t recore_capabilities(void)` | Bitmask below |
| `const char *recore_info_json(void)` | System info, AV info, controllers, input descriptors, extensions, RA console ID (`raConsoleId`, the artifact's default; `raGameConsoleId`, the loaded content's console after the recipe's content and extension rules, 0 before load) |
| `int recore_init(void)` | `retro_set_*`, `retro_init` |
| `void *recore_alloc(uint32_t size)` / `void recore_free(void *p)` | For content, states, SRAM and strings |
| `int recore_needs_file(const char *path)` | 1 if the emulator core reads this content from the file system (`need_fullpath` after its per-extension overrides); valid after `recore_init` |
| `int recore_load_game(const char *path, void *data, uint32_t size)` | `path` is always given; `data` may be NULL for `need_fullpath` content, otherwise it comes from `recore_alloc` and Recore owns it (freed on unload) |
| `int recore_load_no_game(void)` | `SET_SUPPORT_NO_GAME` emulator cores only |
| `int recore_is_loaded(void)` | |
| `void recore_reset(void)` | |
| `int recore_run_frame(uint32_t flags)` | One `retro_run`. Flags: `VIDEO` (1), `AUDIO` (2), `ACHIEVEMENTS` (4), `FAST_FORWARD` (8) |
| `void recore_unload(void)` / `void recore_deinit(void)` | |

## Video, AV and input

```c
typedef struct recore_port_input {      /* 44 bytes, one per port, 8 ports */
    uint32_t struct_size;
    uint32_t buttons;                   /* bit n = RETRO_DEVICE_ID_JOYPAD_n (16 used) */
    int16_t  analog[6];                 /* LX, LY, RX, RY (-0x8000..0x7fff), L2, R2 (0..0x7fff) */
    int16_t  pointer_x, pointer_y;      /* -0x7fff..0x7fff over the content area */
    uint16_t pointer_pressed;
    uint16_t mouse_buttons;             /* RECORE_MOUSE_* */
    int16_t  mouse_dx, mouse_dy;        /* since the previous frame */
    int16_t  mouse_wheel, mouse_hwheel;
    int16_t  lightgun_x, lightgun_y;
    uint16_t lightgun_buttons;          /* RECORE_LIGHTGUN_* */
    uint16_t reserved;
} recore_port_input;

typedef struct recore_frame_info {
    uint32_t struct_size;
    uint32_t data;                      /* copied frame, 0 before the first frame */
    uint32_t width, height, pitch;      /* pitch is tight: width * bytes per pixel */
    uint32_t pixel_format;              /* RETRO_PIXEL_FORMAT_*, never converted */
    uint32_t serial;                    /* increases with each new (non-dupe) frame */
    uint32_t hw_rendered;               /* 1 = the frame is in the hardware-render target */
    uint64_t frame;                     /* retro_run calls since load */
} recore_frame_info;

typedef struct recore_av_info {
    uint32_t struct_size;
    uint32_t changed;                   /* RECORE_AV_CHANGED_GEOMETRY | _TIMING | _ROTATION; host clears */
    double   fps, sample_rate;
    uint32_t base_width, base_height, max_width, max_height;
    float    aspect;                    /* 0 = width / height */
    uint32_t rotation;                  /* SET_ROTATION, counter-clockwise quarter turns */
} recore_av_info;
```

| Export | Notes |
| --- | --- |
| `recore_port_input *recore_input_block(void)` | 8 ports, written by the host before each frame |
| `recore_frame_info *recore_frame(void)` | Latest frame |
| `recore_av_info *recore_av(void)` | Current AV info |
| `int recore_controller_set(uint32_t port, uint32_t device)` | `retro_set_controller_port_device` |
| `int recore_key_event(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers)` | Queued, applied in order at frame start |
| `int recore_key_event_ex(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers, uint32_t flags)` | Same, with flags. `RECORE_KEY_STATE_ONLY` (1): the key state for `RETRO_DEVICE_KEYBOARD` polling changes, but the keyboard callback is not called, as RetroArch does with the press of a RetroPad-bound key outside game focus (wave 6) |
| `void recore_set_target_refresh_rate(double hz)` | Answers `GET_TARGET_REFRESH_RATE` |
| `void recore_set_target_sample_rate(uint32_t rate)` | Answers `GET_TARGET_SAMPLE_RATE` (default 48000); set before loading |
| `void recore_set_fast_forward_ratio(float ratio)` | The rate reported by `GET_THROTTLE_STATE` while fast-forwarding |

## Hardware rendering

Artifacts built with `RECORE_CAP_HW_RENDER` ([architecture.md §6.4](architecture.md#64-hardware-rendering-waves-3-and-5)).
Other artifacts have the same exports and return `RECORE_E_UNSUPPORTED` (capture returns NULL).

```c
typedef struct recore_hw_info {
    uint32_t struct_size;
    uint32_t state;                      /* NONE 0, REQUESTED 1, READY 2, LOST 3 */
    uint32_t context_type;               /* retro_hw_context_type asked for */
    uint32_t version_major, version_minor;
    uint32_t framebuffer, texture;       /* GL names of the render target and its RGBA8 color texture */
    uint32_t texture_width, texture_height;
    uint32_t bottom_left_origin, depth, stencil;
    uint32_t context_resets;
} recore_hw_info;
```

| Export | Notes |
| --- | --- |
| `recore_hw_info *recore_hw(void)` | Render target and state |
| `int recore_hw_attach(void)` | The host set `Module.recoreWebGL` to its WebGL2 context; registers it with Emscripten's GL. Before `recore_load_game` |
| `int recore_hw_context_lost(void)` | Calls `context_destroy`; GL names become invalid |
| `int recore_hw_context_restored(void)` | Re-attaches, recreates the target, calls `context_reset` |
| `recore_frame_info *recore_hw_capture(void)` | The latest hardware frame read back as XRGB8888, top row first (thumbnails, capture); NULL without one |

JS on the module: `recoreWebGL` (set by the host) and, after attach, `recoreGlTexture(name)` →
the `WebGLTexture` behind a GL name. A hardware frame has `recore_frame_info.hw_rendered = 1` and
`data = 0`; the picture is the frame's width x height at the origin of the color texture.

## Audio

| Export | Notes |
| --- | --- |
| `uint32_t recore_audio_available(void)` | Stereo frames waiting |
| `uint32_t recore_audio_read(uint32_t max_frames)` | Moves up to `max_frames` into `recore_audio_buffer()`; returns the count |
| `int16_t *recore_audio_buffer(void)` | Interleaved stereo S16 |
| `void recore_audio_clear(void)` | |
| `void recore_audio_status(uint32_t active, uint32_t occupancy_percent, uint32_t underrun_likely)` | For `SET_AUDIO_BUFFER_STATUS_CALLBACK` |

## States and rollback slots

States are raw emulator core data, zero-filled to `retro_serialize_size` before serializing (as
RetroArch does), so states and hashes are stable. RetroArch containers (RASTATE, RZIP) are
handled by the host.

| Export | Notes |
| --- | --- |
| `uint32_t recore_state_size(void)` | `retro_serialize_size` |
| `uint32_t recore_state_save(void *out, uint32_t size)` | Returns bytes written, 0 on failure |
| `int recore_state_load(const void *in, uint32_t size)` | Clears queued audio and the rollback slots |
| `uint64_t recore_state_hash(uint64_t seed)` | XXH3-64 of the current state (fceumm hashes its audio-filter blocks as zeros) |
| `int recore_slots_configure(uint32_t count)` | ≤ 64 slots of `recore_slot_size()` bytes |
| `int recore_slot_save(uint32_t slot)` / `int recore_slot_load(uint32_t slot)` | `RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY` |
| `uint64_t recore_slot_hash(uint32_t slot, uint64_t seed)` | State and frame number |
| `void *recore_slot_data(uint32_t slot)` / `uint64_t recore_slot_frame(uint32_t slot)` / `uint32_t recore_slot_size(void)` | |
| `void recore_set_frame(uint64_t frame)` | Sets `recore_frame()->frame` (rollback bookkeeping) |

## Memory

| Export | Notes |
| --- | --- |
| `void *recore_memory_data(uint32_t id)` / `uint32_t recore_memory_size(uint32_t id)` | `RETRO_MEMORY_*` (SAVE_RAM, RTC, SYSTEM_RAM, VIDEO_RAM) |
| `int recore_saves_flush(void)` | `fflush(NULL)`: buffered stdio writes of emulator cores that keep saves as files in `/saves` (PUAE's redirected floppies and WHDLoad saves) reach the file system before the host reads or replaces them. Between frames; hosts check for the export (added in wave 6) |

## Options and frontend values

| Export | Notes |
| --- | --- |
| `const char *recore_options_json(void)` | Definitions (v0/v1/v2 normalized), categories, visibility, values |
| `int recore_option_set(const char *key, const char *value)` | Marks `GET_VARIABLE_UPDATE` |
| `const char *recore_option_get(const char *key)` | Current value |
| `uint64_t recore_options_hash(void)` | Part of the netplay identity |
| `void recore_set_username(const char *name)` / `void recore_set_language(uint32_t language)` | `GET_USERNAME`, `GET_LANGUAGE` |

## Disk control

For emulator cores that register `SET_DISK_CONTROL_INTERFACE` or `SET_DISK_CONTROL_EXT_INTERFACE`
(`RECORE_CAP_DISK_CONTROL`; Recore answers `GET_DISK_CONTROL_INTERFACE_VERSION` with 1, as RetroArch
does). The rules are RetroArch's (`disk_control_interface.c`): the index changes only while the tray
is open, and index == count means "no disk". Hosts check for these exports before calling them.

| Export | Notes |
| --- | --- |
| `uint32_t recore_disk_count(void)` / `uint32_t recore_disk_index(void)` | 0 without disk control |
| `int recore_disk_ejected(void)` | 1 tray open, 0 closed, `RECORE_E_UNSUPPORTED` without disk control |
| `int recore_disk_eject(uint32_t ejected)` | `set_eject_state` |
| `int recore_disk_set_index(uint32_t index)` | `RECORE_E_STATE` with the tray closed, `RECORE_E_ARGUMENT` past count |
| `int recore_disk_add(void)` / `int recore_disk_replace(uint32_t index, const char *path)` | Append a slot; point it at a file (NULL or "" removes the image) |
| `const char *recore_disk_label(uint32_t index)` | The core's label (ext interface), "" without one |

## Cheats

`int recore_cheat_set(uint32_t index, uint32_t enabled, const char *code)` (the emulator core's own
code format) and `int recore_cheat_reset(void)`.

## Output events

`const recore_event *recore_event_next(void)` returns the oldest queued event (or NULL), valid
until `void recore_event_pop(void)`. One read loop per frame.

```c
typedef struct recore_event {
    uint32_t struct_size;
    uint32_t type;   /* LOG 1, MESSAGE 2, RUMBLE 3, LED 4, SHUTDOWN 5, AV_CHANGED 6, OPTIONS_CHANGED 7 */
    int32_t  a, b, c;
    char     text[256];
} recore_event;
```

## RetroAchievements

In artifacts built with rcheevos (`RECORE_CAP_ACHIEVEMENTS`). The host carries the HTTP requests
(through the RA proxy) and shows the events.

| Export | Notes |
| --- | --- |
| `recore_ra_set_enabled(int)`, `recore_ra_set_encore(int)` | |
| `recore_ra_login_token(const char *username, const char *token)` | Token login only, never a password |
| `recore_ra_next_request()` → id; `recore_ra_request_url/post/content_type(id)`; `recore_ra_http_response(id, body, size, status)` | Request pump |
| `recore_ra_event_type/achievement_id/points/title/description/badge_url()`, `recore_ra_event_pop()` | Unlock and progress events |
| `recore_ra_flags()` | Bit 0 enabled, 1 logged in, 2 login pending, 3 game loaded, 4 game load pending |
| `recore_ra_last_result()`, `recore_ra_status()` | Diagnostics |
| `recore_ra_progress_size/save/load` | The RASTATE `ACHV` block |

## Capabilities

| Bit | Name |
| --- | --- |
| 0 | `SERIALIZE` |
| 1 | Reserved. Determinism is a proof result recorded in the manifest, not something the binary can report |
| 2 | `ACHIEVEMENTS` |
| 3 | `DISK_CONTROL` |
| 4 | `KEYBOARD` |
| 5 | `HW_RENDER` (compile-time: the artifact links WebGL2 and the `recore_hw_*` exports work) |
| 6 | `THREADS` (built with `RECORE_THREADS`, profile `mt`: shared memory and pthreads; needs the `worker-mt` profile and a cross-origin isolated page; dosbox_pure) |
| 7 | `NEED_FULLPATH` |
| 8 | `NO_GAME` |
| 9 | `RUMBLE` |
| 32+ | Extensions: `multi`, `mic`, `link-mgba`, `wireless-melonds`, `vice-trailer` (names in `recore_info_json`) |
| 33 | `EXT_MIC`: the `mic` extension below (melonds) |

## Microphone extension `mic`

In artifacts whose recipe names the emulator core's microphone entry points (`RECORE_MIC_PUSH`,
`RECORE_MIC_SET_ACTIVE`, `RECORE_MIC_SAMPLE_RATE`); `recore_info_json` lists `"mic"` in
`extensions` and gives the rate as `micSampleRate` (0 without a microphone).

| Export | Notes |
| --- | --- |
| `int recore_ext_mic_push(const int16_t *pcm, uint32_t frames)` | Mono S16 PCM at `micSampleRate`; the emulator core keeps what it can (melonDS: 250 ms) and reads it while active |
| `int recore_ext_mic_set_active(uint32_t active)` | Starts or stops the microphone; stopping drops queued PCM |

Both return `RECORE_E_UNSUPPORTED` in artifacts without a microphone and `RECORE_E_STATE` before
`recore_init`. Microphone input is never part of states.

## Frontend symbols

libretro-common leaves `retro_sleep` to the frontend under Emscripten. Recore defines it (weak, so a
core's own wins) as RetroArch's web build without Asyncify does: it waits on the spot
(`emscripten_thread_sleep`). PUAE calls it.

## Migration from `retro_lockstep`

| Today (`RetroLockstepApi`) | Recore |
| --- | --- |
| `loadGame(rom, sram, ext)` | `recore_load_game` + write SAVE_RAM |
| `setKeys(port, mask)` | `recore_input_block()[port].buttons` |
| `keyboardEvent` | `recore_key_event` |
| `runFrame` | `recore_run_frame(flags)` |
| `framebuffer`, `width`, `height` (RGBA converted) | `recore_frame()` (native format) |
| `fps`, `audioSampleRate` | `recore_av()` |
| `audioAvailable`, `audioRead`, `audioClear` | same names |
| `stateSize`, `exportState`, `importState`, `importCoreState` | `recore_state_*`; RASTATE handled in the host |
| `exportExchangeState`, `importExchangeState` | `recore_state_*` + `vice-trailer` extension for VICE |
| `stateHash` (FNV-1a 32) | `recore_state_hash` (64-bit) |
| `rl_rollback_*` | `recore_slot_*` |
| `saveSize`, `exportSave` | `recore_memory_*(SAVE_RAM)` |
| `cheatSet`, `cheatReset` | `recore_cheat_*` |
| `retroAchievements.*` | `recore_ra_*` |
