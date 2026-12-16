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
| `void recore_set_state_context(uint32_t rollback)` | 1: the state calls above use the rollback netplay savestate context, as slots always do (room runtimes: the join state, spectators and the hash peers compare then match the slots; FBNeo keeps its EEPROM there and leaves the YM2610's output-only carried samples out). Optional: older artifacts lack it |
| `int recore_slots_configure(uint32_t count)` | ≤ 64 slots of `recore_slot_size()` bytes |
| `int recore_slot_save(uint32_t slot)` / `int recore_slot_load(uint32_t slot)` | `RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY` |
| `uint64_t recore_slot_hash(uint32_t slot, uint64_t seed)` | State and frame number |
| `void *recore_slot_data(uint32_t slot)` / `uint64_t recore_slot_frame(uint32_t slot)` / `uint32_t recore_slot_size(void)` | |
| `void recore_set_frame(uint64_t frame)` | Sets `recore_frame()->frame` (rollback bookkeeping) |

## Memory

| Export | Notes |
| --- | --- |
| `void *recore_memory_data(uint32_t id)` / `uint32_t recore_memory_size(uint32_t id)` | `RETRO_MEMORY_*` (SAVE_RAM, RTC, SYSTEM_RAM, VIDEO_RAM) |
| `uint32_t recore_memory_map_count(void)` / `const recore_memory_region *recore_memory_map_entry(uint32_t index)` | The emulated system's address space as the core declared it (`RETRO_ENVIRONMENT_SET_MEMORY_MAPS`): each region is `{start, length, pointer}` (three `uint32_t`), `pointer` being where the byte at `start` is in the module's memory. The entry is valid until the next call; `NULL` past the end; count 0 when the core declared none. Hosts read and write the running game by its own addresses with it (The World). Hosts check for the export (added with mgba build 9) |
| `int recore_ext_world_rom_writable(void)` | mgba only (extension `world-rom`, build 10): gives the core its own writable copy of the cartridge and points the memory map's ROM entries at it, so what the host writes there (The World's field scripts and link battle code patches) is what the game reads. 0 on success. Call before `recore_memory_map_entry`; only World rooms call it. Hosts check for the export |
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
| 32+ | Extensions: `multi`, `mic`, `link-mgba`, `wireless-melonds`, `vice-trailer`, `gen3-link`, `arm9` (names in `recore_info_json`) |
| 32 | `EXT_MULTI`: several consoles in one instance (mgba, through `link-mgba` below) |
| 33 | `EXT_MIC`: the `mic` extension below (melonds) |
| 34 | `EXT_LINK_MGBA`: the `link-mgba` extension below (mgba) |
| 36 | `EXT_GEN3_LINK`: the `gen3-link` extension below (mgba) |
| 37 | `EXT_ARM9`: the `arm9` extension below (melondsjit, build 13) |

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

## Game calls extension `arm9`

In artifacts whose recipe names the emulator core's entry points (`RECORE_ARM9_IDLE`, `RECORE_ARM9_CALL`,
`RECORE_ARM9_WRITTEN`; melonDS 1.x: `rebit/recore/arm9_call.cpp`), `recore_info_json` lists `"arm9"` in
`extensions`. The host calls the running game's own ARM9 functions between frames (The World on DS,
`docs/the-world-ds-plan.md` in the workspace). No game knowledge: the host picks the function, its arguments and
its stack. The same artifacts declare the DS's 4 MB of main RAM (`0x02000000`) as the memory map.

| Export | Notes |
| --- | --- |
| `int recore_ext_arm9_idle(void)` | 1 while the ARM9 waits for an interrupt at the end of the last frame (the game finished its frame and idles), 0 otherwise or without a game |
| `int recore_ext_arm9_call(uint32_t func, const uint32_t *args, uint32_t count, uint32_t stack_top, uint32_t *result)` | Runs `func` (bit 0: Thumb) with up to 16 arguments (r0-r3, the rest on the stack) to its return. Only while idle: the ARM9's registers are saved, interrupts masked, the function runs on the interpreter (the divider and square root finish at once) until it returns to a sentinel (`0x02000000`, ARM: never run), then every register is restored, so to the game nothing ran and no time passed; only memory keeps what the function wrote. `stack_top` is free memory the host chose (main RAM or DTCM; the idling thread's own stack is tiny). `RECORE_OK` with r0 in `*result`; `RECORE_ARM9_NOT_IDLE` (1, ask again after a frame), `RECORE_ARM9_HALTED` (2, it waited for an interrupt), `RECORE_ARM9_TIMEOUT` (3, no return within 4,000,000 instructions): registers restored, memory as written, `*result` = where the CPU stopped. Nothing that needs emulated time works here (cartridge reads, DMA, other threads): the host runs such work inside the game's own frame instead |
| `int recore_ext_arm9_code_written(uint32_t address, uint32_t length)` | The host wrote code into main RAM: the core drops what it compiled there (JIT), so the CPU runs the new instructions |

All three answer `RECORE_E_UNSUPPORTED` (or 0 for `idle`) in other artifacts and `RECORE_E_STATE` without a
game. Calls never enter states; the host takes out what it put into the game before a state is saved.

## Link extension `link-mgba`

2 to 4 GBAs linked by cable in one instance (with `multi`), or two Game Boy / Game Boy Color
consoles (build 5; see "Game Boy rooms" below). Built into artifacts whose recipe defines
`RECORE_EXT_LINK_MGBA` and names `recore_ext_link_mgba.c` in `nativeCoreSources` (that source is
compiled with the emulator core's own make flags, so mGBA's structs match the core's objects);
today `mgba_recore_8` (build 7 and later also carry `gen3-link`, below). `recore_info_json` lists `"multi"` and `"link-mgba"` in
`extensions` and adds `"link": {"version": "link-mgba-2", "snapshotAbi": 3, "minPlayers": 2,
"maxPlayers": 4}`; capability bits 32 and 34 are set. Identity: `recore-abi-1+link-mgba-2`,
snapshot ABI 3. Additive only: no existing export, struct or behaviour of `recore-abi-1` changes,
and artifacts without the extension have the same exports, which answer `RECORE_E_UNSUPPORTED`
(or 0, NULL, `RECORE_LINK_FRAME_NONE`), and free a ROM handed to them.

The consoles are N mGBA `mCore` instances connected through mGBA's deterministic SIO lockstep
coordinator, driven directly (the libretro single-player path is not involved). The runtime is
the proven `mgba_link_rollback.c` of `gba-link-rollback-13` (`rebitplay/mgba_dual`,
`rebit/emscripten/src`), ported to these entry points. It keeps build 13's frame loop (runLoop
slices, transfer-drain passes, link-mode barrier coalescing in the SIO driver, 8 attempts per
logical frame), its whole-link snapshots and lazily hashed ring, its PSG/VBlank/DMA/FIFO auxiliary
state, its local-seat-only raster and audio, and its frame-counter RTC. Measured against build
13: identical whole-link states, local-seat audio and SIO transfer counts on the same inputs
(`tests/wasm/mgba-link.test.mjs`).

### Session

| Export | Notes |
| --- | --- |
| `const char *recore_ext_link_version(void)` | `"link-mgba-2"` (`-1` in build 3: no classic lockstep calls) |
| `int recore_ext_link_open(uint32_t players, uint32_t local_seat)` | 2..4 seats; `local_seat` is this device's seat, or `RECORE_LINK_NO_SEAT` (`0xffffffff`, a spectator: every seat rasterized, seat 0's audio). Resets the RTC epoch to 2000-01-01 |
| `int recore_ext_link_load(uint32_t seat, void *rom, uint32_t rom_size, const void *sram, uint32_t sram_size)` | One seat's cartridge and battery save: GBA, or GB/GBC in a 2-seat session; every seat of a session is the same platform (`RECORE_E_ARGUMENT` otherwise). When the last seat is given, every console is created, gets its save and is reset together, in seat order (frame 0). Before that a seat may be given again (replaces it) |
| `int recore_ext_link_close(void)` | Frees every console, the ring and the ROMs |
| `int recore_ext_link_set_rtc_epoch(uint64_t epoch_ms)` | The cartridge clock at frame 0, ms since 1970 UTC (≤ 0: 2000-01-01). It advances with each console's frame counter (mGBA's fake-epoch RTC) and is read as UTC on every device, never the wall clock. Carried in snapshots |
| `int recore_ext_link_render_mask(uint32_t mask)` | Seats rasterized besides the local one (spectator views, a screen grid); bit n = seat n. A seat switched on later may show a frame of renderer history from before; emulation is unaffected |
| `int recore_ext_link_input(uint32_t seat, uint32_t frame, uint32_t held)` | The seat's held keys for the next frame. `frame` must be `recore_ext_link_logical_frame()`. `held` is GBA `KEYINPUT` with pressed = 1: A, B, Select, Start, Right, Left, Up, Down, R, L (bits 0..9, `RECORE_LINK_KEY_MASK`); keys stay held until changed |
| `int recore_ext_link_run(uint32_t flags)` | Advances every console to the next logical frame. `RECORE_LINK_RUN_VIDEO` (1): publish the rasterized seats' frames (`serial`, `frame`). `RECORE_LINK_RUN_AUDIO` (2): the local seat's audio goes to `recore_audio_*`; without it no seat produces audio. `RECORE_LINK_RUN_ACHIEVEMENTS` (4): evaluate RetroAchievements for the local seat, never on a replay frame. `RECORE_LINK_RUN_REPLAY` (16): a rollback replay frame. The local seat is rasterized on every frame whatever the flags (build 8: renderer history must converge), and no flag changes emulation. `RECORE_E_CORE` if the consoles could not advance (`RECORE_LINK_ERROR_NO_PROGRESS`) |
| `uint32_t recore_ext_link_logical_frame(void)` | Frames run since load, or the loaded snapshot's frame; `RECORE_LINK_FRAME_NONE` before the session starts |
| `recore_frame_info *recore_ext_link_frame(uint32_t seat)` | The seat's framebuffer: RGB565 (`RETRO_PIXEL_FORMAT_RGB565`, the core's native format, as in single player), 240x160, tight rows; `data` is the live buffer, valid until close. `serial` counts published frames of that seat, `frame` is the logical frame of the last one |
| `uint32_t recore_ext_link_last_error(void)` | `RECORE_LINK_ERROR_*`: why the last state, slot or run call failed (build 13's values; `SNAPSHOT` 8 = a snapshot was rejected) |
| `uint32_t recore_ext_link_last_error_detail(void)` | `RECORE_LINK_DETAIL_*` (build 6): which check rejected the snapshot when the last error is `SNAPSHOT` (geometry, header, size, roster, frame, savedata, hash, sound); 0 otherwise. Hosts check for the export |
| `uint32_t recore_ext_link_sio_transfers(void)`, `uint32_t recore_ext_link_slices(void)` | Diagnostics: SIO transfers since load; runLoop slices of the last frame |
| `int recore_ext_link_detach(uint32_t seat)` | Classic lockstep (link-mgba-2): the seat leaves the running session and the others keep playing, as `mgba_dual` did. Its console is freed, its input, save and frame calls answer for a missing seat, the visible and audio seat move to an attached one if needed, and the ring is released (its geometry changed). At least one seat stays (`RECORE_E_STATE`) |
| `uint32_t recore_ext_link_attached(void)` | The seats still in the session, one bit per seat; 0 before the session starts |
| `uint32_t recore_ext_link_read_memory(uint32_t seat, uint32_t address, uint32_t width)` | One seat's bus read of width 1, 2 or 4 (RetroAchievements, link-battle detection); 0 for a missing seat or another width. Never changes emulation |
| `int recore_ext_link_reset(void)` | Every attached seat's console restarts with the room's RTC epoch (classic lockstep's room reset). The logical frame keeps counting; the ring is released and queued audio cleared |
| `uint32_t recore_ext_link_seat_hash(uint32_t seat, uint32_t seed)` | One seat's `GBASerializedState` hash, to find where a desync started. The whole-link hash is the authority for sync |
| `int recore_ext_link_audio_seat(uint32_t seat)`, `uint32_t recore_ext_link_audio_seat_get(void)` | Whose audio the session produces (a spectator picking a seat; the local seat, or seat 0 for a spectator, by default). Clears queued audio; never changes emulation |

While a session is started, `recore_av()` describes it (240x160, the GBA's 59.7275 fps and the
local seat's audio rate, `changed` set) and audio comes through `recore_audio_available/read/
buffer/clear` as in single player. Loading a snapshot or slot clears queued audio.

### Game Boy rooms

Build 5 runs two GB/GBC consoles when the seats' cartridges are Game Boy ROMs. The runtime is
`mgba_dual`'s GB link (`mgba_gb_link_libretro`, the GB/GBC room core before Recore), unchanged:
mGBA's node-based GB SIO lockstep, whose mLockstep callbacks this frontend implements with an
exact cycle ledger measured off each console's clock, the one-frame parity cap on the slave, the
starved-slave wake and the between-frame node heal (HALT fast-forward clock warps). The model is
resolved from the cartridge (CGB carts run as CGB, SGB-flagged carts as DMG, never SGB).

- Frames are 160x144 RGB565, tight rows (pitch 320); `recore_av()` reports 160x144, the GB's
  59.7275 fps and 131072 Hz audio. Only the audio seat's sound is kept.
- Saves are the battery RAM followed, once the game latches it, by mGBA's 48-byte cartridge clock
  footer (MBC3), as `mgba_gb_link` exported them.
- No whole-link snapshots or ring: `recore_ext_link_state_size` and `_state_hash` answer 0,
  `_state_load` and `_slots_configure` `RECORE_E_UNSUPPORTED` (GB rooms have no recovery points,
  spectators or replays). Detach, reset, seat hashes, memory reads and the audio seat work as for
  GBA. RetroAchievements use the GB or GBC console (rcheevos 4 / 6), with rcheevos' fixed banks:
  cartridge RAM bank 0 at `$A000`, work RAM bank 1 at `$D000`, banks 2-7 at `$10000`, cartridge
  RAM banks 1-15 at `$16000`.
- Measured against `mgba_gb_link` (`mgba-gb-link-3`, the production artifact): identical consoles
  (every seat's savestate), local-seat audio, picture and battery save on the same inputs over 3600
  frames for generated link cartridges, Pokémon Gold, Link's Awakening and Metal Gear Solid, and
  7-10% less time per frame (`tests/wasm/mgba-gb-link.test.mjs`).
- Build 11 departs from `mgba_gb_link` on purpose: the slave's pooled credit is capped at one video
  frame (`GB_LINK_MAX_SLAVE_CREDIT`) instead of 4096 units. With the old cap, when the two consoles'
  frames ran out of phase, a transfer reached the slave before it had shifted in the previous one
  and the byte was lost. Gen 2 Pokémon then held a different shared battle RNG list on each console
  (link battles desynced) and corrupted party data (trades hung). Cartridges that never use the
  cable still match `mgba_gb_link`; the paced-cartridge tests cover the cable.

### Whole-link snapshots and the ring

A snapshot is every console's `GBASerializedState`, SIO driver state and auxiliary state, the
coordinator, the RTC epoch, and each cartridge's save bytes (Flash, EEPROM or SRAM; snapshot ABI
2's rule: a rollback never combines an older save controller with newer save bytes). The layout is
build 13's ABI 2 with version 3 in the header: a 96-byte header (magic `RBGA`, version, sizes,
player count, frame, RTC epoch, per-seat frame counters and save capacities, canonical and
integrity hashes), then the coordinator, the cores, the drivers, the auxiliary states and the save
bytes. Snapshots of other versions, other geometry, another frame or with a wrong hash are
rejected before anything is loaded. After `recore_ext_link_detach` a seat that left keeps its
place in the layout, zeroed, with no save bytes; the header's `attachedMask` records the seats
present and must equal the session's (with every seat present the layout is unchanged).

| Export | Notes |
| --- | --- |
| `uint32_t recore_ext_link_state_size(void)` | Bytes of one snapshot (depends on players and their save chips; fixed for a session) |
| `uint32_t recore_ext_link_state_save(void *out, uint32_t size)` | Writes the snapshot of the current frame, hashes finalized; returns the bytes, 0 on failure |
| `int recore_ext_link_state_load(const void *in, uint32_t size, uint32_t frame)` | Validates (version, geometry, both hashes, PSG ranges, header frame = `frame`), then loads. With a ring, the snapshot also becomes slot 0 and the other slots are emptied (build 13's import). `RECORE_E_CORE` + `RECORE_LINK_ERROR_SNAPSHOT` when rejected |
| `uint64_t recore_ext_link_state_hash(uint64_t seed)` | Canonical hash of the current state |
| `int recore_ext_link_slots_configure(uint32_t count)` | A ring of 3..34 snapshots in WASM memory (at most 64 MiB). Fixed until released: configuring again is `RECORE_E_STATE`; 0 releases it |
| `int recore_ext_link_slot_save(uint32_t slot)` / `int recore_ext_link_slot_load(uint32_t slot)` | Save tags the slot with the logical frame. A private slot's hashes are computed only when it is observed (hash, data, export); a slot without them is validated structurally when loaded |
| `uint64_t recore_ext_link_slot_hash(uint32_t slot, uint64_t seed)` | Seed 0: the canonical hash, computed once and kept in the slot; other seeds recompute. 0 for an empty slot |
| `void *recore_ext_link_slot_data(uint32_t slot)` / `uint32_t recore_ext_link_slot_frame(uint32_t slot)` | The finalized snapshot in the ring (for sending), its frame or `RECORE_LINK_FRAME_NONE` |

Link hashes are build 13's canonical hash (xxHash32 lanes over the header identity and the whole
payload, seed = the low 32 bits of `seed`), zero-extended to 64 bits, because it is stored in each
snapshot and checked on import. It is not `recore_state_hash`'s XXH3-64.

### Battery saves

| Export | Notes |
| --- | --- |
| `uint32_t recore_ext_link_save_size(uint32_t seat)` | The seat's live battery bytes (0 before the game uses a save chip) |
| `void *recore_ext_link_save_data(uint32_t seat)` | A copy of them, valid until the next call or close. Single player loads it as SAVE_RAM. The host exports it from a confirmed frame (after restoring or reaching one), never from a predicted frame |

### Rules

- **Threading.** Single-threaded: every export is called between frames from the thread that runs
  the module, as the rest of the ABI. Nothing runs in the background.
- **Memory ownership.** `rom` comes from `recore_alloc` and is Recore's from the `load` call on,
  also when it fails; the same buffer may be given for several seats (freed once). `sram`, `in` and
  `out` stay the caller's. Returned pointers (`recore_frame_info`, slot data, save copies, audio)
  are Recore's. The ring is allocated by `slots_configure`; `run`, `input` and the slot calls do
  not allocate (`state_hash` keeps one scratch snapshot after its first call).
- **Single player and link in one instance.** Never at the same time: `recore_ext_link_open` is
  `RECORE_E_STATE` while content is loaded, and `recore_load_game` / `recore_load_no_game` are
  `RECORE_E_STATE` (the content buffer is freed) while a session is open. After
  `recore_ext_link_close` the instance loads single-player content again, and after
  `recore_unload` it can open a session. `recore_deinit` closes an open session. Link snapshots
  and single-player states are different formats; only battery saves cross over.
- **Errors.** `RECORE_E_STATE`: not open, not started, already open, single player loaded, no ring,
  empty slot, ring already configured. `RECORE_E_ARGUMENT`: player count, seat, frame, keys, mask,
  slot index or count, not a GBA cartridge, snapshot size against the ring. `RECORE_E_MEMORY`: an
  allocation failed. `RECORE_E_CORE`: mGBA refused (load, save chip), a snapshot was rejected or
  could not be written, or the consoles did not advance.
- **RetroAchievements** (link-mgba-2, artifacts with `RECORE_ENABLE_RCHEEVOS`): when the session starts, the `recore_ra_*` client identifies the local seat's cartridge (console 5) and reads that console's bus through rcheevos' GBA regions; frames run with `RECORE_LINK_RUN_ACHIEVEMENTS` are evaluated, a room reset resets the runtime, and close unloads it.

### From `gba-link-rollback-13`

| Build 13 (`createMGBALinkRollbackModule`) | `link-mgba` |
| --- | --- |
| `mgba_demo_load_game_multi(roms, srams, players, visible)` | `recore_ext_link_open(players, seat)` + `recore_ext_link_load` per seat |
| `mgba_demo_set_rtc_epoch(low, high)` | `recore_ext_link_set_rtc_epoch(ms)` |
| `mgba_demo_set_keys(player, keys)` | `recore_ext_link_input(seat, frame, keys)` |
| `mgba_link_rollback_set_output_flags`, `_set_replay`, `_run_frame` | `recore_ext_link_run(flags)` |
| `mgba_link_rollback_frame` | `recore_ext_link_logical_frame` |
| `mgba_demo_get_framebuffer`, `_get_width/height/stride` (32-bit colour) | `recore_ext_link_frame(seat)` (RGB565) |
| `mgba_demo_audio_read/buffer/clear(player)` | `recore_audio_*` (the local seat) |
| `mgba_link_rollback_configure/save_slot/load_slot/hash_slot/slot_data/slot_frame` | `recore_ext_link_slots_configure/slot_save/slot_load/slot_hash/slot_data/slot_frame` |
| `mgba_link_rollback_import_snapshot(data, size, frame)` | `recore_ext_link_state_load(data, size, frame)` |
| `mgba_link_rollback_state_size` | `recore_ext_link_state_size` |
| `mgba_demo_export_save(player)`, `_export_save_size` | `recore_ext_link_save_data(seat)`, `recore_ext_link_save_size(seat)` |
| `mgba_link_rollback_last_error`, `_sio_transfer_count`, `_slice_count` | `recore_ext_link_last_error`, `_sio_transfers`, `_slices` |
| `mgba_link_rollback_reset_ring` | `recore_ext_link_slots_configure(0)` |
| `mgba_demo_ra_*`, `mgba_link_rollback_ra_frame` | not yet |

Differences from build 13 at the entry points: GBA only (the GB branch is `mgba_gb_link`'s); the
ring is not needed to run (lockstep without rollback); the ROM is owned, not copied; snapshots are
version 3; pictures are RGB565 (build 13's 32-bit colour rounds blends and fades differently, by
at most one step of a 5-bit channel; build 13's source compiled for RGB565 gives identical
pictures); teardown no longer reads the coordinator after detaching it (build 13 dereferenced a
NULL pointer there, harmless only because WebAssembly can read address 0).

## Gen 3 Link extension `gen3-link`

`mgba_recore_7` and later (recipe define `RECORE_EXT_GEN3_LINK`; capability bit 36). One GBA per
device, linked by a latency-tolerant multiplayer cable attached to the libretro single-player instance
only while a Gen 3 Link room runs (`patches/mgba-gen3-link-core.patch` exposes that instance). The
protocol, the per-frame calls and the message layouts are in [gen3-link.md](gen3-link.md).

| Export | Notes |
| --- | --- |
| `const char *recore_ext_gen3_link_version(void)` | `"gen3-link-1"`; NULL in other artifacts |
| `int recore_ext_gen3_link_open(role, seat, players, delay, reply_lag, flags)` | Host (role 0) is seat 0; 2-4 players; D ≤ 60 < K < 256; `RECORE_GEN3_LINK_FLAG_GEN3`. `RECORE_E_STATE` before content is loaded |
| `int recore_ext_gen3_link_close(void)` | Restores the console's own serial port; a transfer in flight ends with no partner (0xFFFF), build 8. `recore_unload` closes it too |
| `int recore_ext_gen3_link_begin_frame(void)` | 1: run the frame; 0: wait (messages missing), ask again |
| `int recore_ext_gen3_link_end_frame(void)` | Closes the frame and prepares its message |
| `uint32_t recore_ext_gen3_link_outgoing(void *out, uint32_t capacity)` | The message, once (size, 0 if none or short) |
| `int recore_ext_gen3_link_incoming(const void *data, uint32_t size)` | A message from another device, in order; malformed ones are `RECORE_E_ARGUMENT` |
| `uint32_t recore_ext_gen3_link_frame(void)`, `recore_ext_gen3_link_stat(which)` | Frames run; transfers, fills, aborts, late replays, waits, gen 3 repairs |

States are not supported during a session (the cable's state lives in two devices).

## Frontend symbols

libretro-common leaves `retro_sleep` to the frontend under Emscripten. Recore defines it (weak, so a
core's own wins) as RetroArch's web build without Asyncify does: it waits on the spot
(`emscripten_thread_sleep`). PUAE calls it.

## VICE clock extension `vice-trailer`

`vice_x64_recore_2` and later (recipe define `RECORE_EXT_VICE_TRAILER`; capability bit 35). VICE's
libretro frontend keeps its own microsecond clock, `retro_now`, outside the machine snapshot; it
advances a frame's worth on each `retro_run` and times autostart. C64 room peers carry it next to the
snapshot, as retro_lockstep's 32-byte "RV64" trailer did (clock, frame counter, both held key masks).

| Export | Notes |
| --- | --- |
| `int64_t recore_ext_vice_now(void)` | The clock; 0 in other artifacts |
| `int recore_ext_vice_set_now(int64_t now)` | Sets it (after a snapshot load); `RECORE_E_STATE` before a game is loaded, `RECORE_E_UNSUPPORTED` elsewhere |

VICE's `retro_serialize_size` and `retro_serialize` each run the CPU to the next instruction
boundary, so a snapshot moves the machine a few cycles past the frame's end; the next frame still
ends on the same raster boundary on every peer.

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
