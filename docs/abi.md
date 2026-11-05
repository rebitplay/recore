# ABI (draft)

Identity: `recore-abi-1`. All exports are C functions prefixed `recore_`, called from the
host through WASM exports (no `cwrap` in the hot path). Structs live in WASM memory; the
host gets their addresses once and reads or writes them directly.

Return codes: `0` = OK, negative = error (`RECORE_E_*`). Pointers are WASM addresses.

Every shared struct starts with `uint32_t struct_size`, set by the native layer. The host
reads only the fields that fit, so fields can be appended without an ABI bump; removing or
reordering fields still needs one.

## Lifecycle

| Export | Notes |
| --- | --- |
| `const char *recore_abi_version(void)` | `"recore-abi-1"` |
| `uint64_t recore_capabilities(void)` | Bitmask below |
| `const char *recore_info_json(void)` | `retro_system_info`, extensions, RA console ID, controller info, input descriptors |
| `int recore_init(void)` | `retro_set_*`, `retro_init` |
| `void *recore_alloc(uint32_t size)` / `void recore_free(void *p)` | For content, states, SRAM |
| `int recore_load_game(const char *path, const void *data, uint32_t size, const char *meta_json)` | `data` may be NULL for `need_fullpath` emulator cores |
| `int recore_load_no_game(void)` | `SET_SUPPORT_NO_GAME` only |
| `void recore_reset(void)` | |
| `int recore_run_frame(uint32_t flags)` | One `retro_run`. Flags: `VIDEO`, `AUDIO`, `ACHIEVEMENTS`, `FAST_FORWARD` |
| `void recore_unload(void)` / `void recore_deinit(void)` | |

## Shared structs

```c
typedef struct recore_port_input {   /* 44 bytes, one per port, 8 ports */
    uint32_t struct_size;
    uint32_t device;                 /* RETRO_DEVICE_* incl. subclass */
    uint32_t buttons;                /* bit n = RETRO_DEVICE_ID_JOYPAD_n (16 used) */
    int16_t  analog[6];              /* LX, LY, RX, RY, L2, R2 */
    int16_t  pointer_x, pointer_y;   /* -0x7fff..0x7fff */
    uint16_t pointer_pressed;
    int16_t  mouse_dx, mouse_dy;
    uint16_t mouse_buttons;
    int16_t  mouse_wheel;
    int16_t  lightgun_x, lightgun_y;
    uint16_t lightgun_buttons;
} recore_port_input;

typedef struct recore_frame_info {
    uint32_t struct_size;
    uint32_t data;                   /* framebuffer address, 0 = dupe */
    uint32_t width, height, pitch;
    uint32_t pixel_format;           /* RETRO_PIXEL_FORMAT_* */
    uint32_t hw_rendered;            /* 1 = present the FBO instead */
    uint64_t frame;                  /* frames run since load */
} recore_frame_info;

typedef struct recore_av_info {
    uint32_t struct_size;
    uint32_t reserved;
    double   fps, sample_rate;
    uint32_t base_width, base_height, max_width, max_height;
    float    aspect;
    uint32_t rotation;               /* SET_ROTATION, 0..3 */
    uint32_t changed;                /* bit 0 geometry, bit 1 timing; host clears */
} recore_av_info;
```

| Export | Returns |
| --- | --- |
| `recore_port_input *recore_input_block(void)` | 8 ports |
| `recore_frame_info *recore_frame(void)` | Latest frame |
| `recore_av_info *recore_av(void)` | Current AV info |
| `int recore_controller_set(uint32_t port, uint32_t device)` | `retro_set_controller_port_device` |
| `int recore_key_event(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers)` | Queued, applied at frame start |

## Audio

| Export | Notes |
| --- | --- |
| `uint32_t recore_audio_available(void)` | Stereo frames waiting |
| `uint32_t recore_audio_read(int16_t *out, uint32_t max_frames)` | Copies into a host buffer in WASM memory |
| `void recore_audio_clear(void)` | |
| `void recore_audio_status(uint32_t occupancy_percent, uint32_t underrun)` | For `SET_AUDIO_BUFFER_STATUS_CALLBACK` |

## States and rollback slots

| Export | Notes |
| --- | --- |
| `uint32_t recore_state_size(void)` | `retro_serialize_size` |
| `uint32_t recore_state_save(void *out, uint32_t size)` | Raw emulator core data |
| `int recore_state_load(const void *in, uint32_t size)` | Raw emulator core data |
| `uint64_t recore_state_hash(uint64_t seed)` | XXH3-64 (proposed) |
| `int recore_slots_configure(uint32_t count)` | ≤ 64 |
| `int recore_slot_save(uint32_t slot)` / `int recore_slot_load(uint32_t slot)` | |
| `uint64_t recore_slot_hash(uint32_t slot, uint64_t seed)` | |
| `uint32_t recore_slot_data(uint32_t slot)` / `uint64_t recore_slot_frame(uint32_t slot)` | |

## Memory and saves

| Export | Notes |
| --- | --- |
| `uint32_t recore_memory_data(uint32_t id)` / `uint32_t recore_memory_size(uint32_t id)` | `RETRO_MEMORY_*` (SAVE_RAM, RTC, SYSTEM_RAM, VIDEO_RAM) |
| `int recore_saves_flush(void)` | Emulator-core-specific flush before packing `/saves/` |

## Options

| Export | Notes |
| --- | --- |
| `const char *recore_options_json(void)` | Definitions (v0/v1/v2 normalized), categories, visibility |
| `int recore_option_set(const char *key, const char *value)` | Marks `GET_VARIABLE_UPDATE` |
| `uint64_t recore_options_hash(void)` | Part of the netplay identity |

## Disk control

`recore_disk_count`, `recore_disk_index`, `recore_disk_set_index`, `recore_disk_eject(bool)`,
`recore_disk_add`, `recore_disk_replace(index, path)`, `recore_disk_label(index)`.

## Cheats

`recore_cheat_set(index, enabled, code)`, `recore_cheat_reset()`.

## RetroAchievements

Carried over from `rl_ra_*`: `enable`, `encore`, `login_token`, `next_request`,
`request_url`, `request_post`, `request_content_type`, `http_response`, `next_event`,
`status`. Added: `recore_ra_progress_size`, `recore_ra_progress_save`,
`recore_ra_progress_load` (the `ACHV` block).

## Microphone extension (`mic`)

| Export | Notes |
| --- | --- |
| `int recore_ext_mic_push(const int16_t *pcm, uint32_t frames)` | Mono PCM at the rate the emulator core requested |
| `void recore_ext_mic_set_active(uint32_t active)` | Open or close the virtual microphone |

## Output events

`recore_event_next(void *out)` drains a queue of typed events: log, message, rumble
(port, motor, strength), LED (index, state), shutdown, RA event, AV changed. One read
loop per frame.

## Capabilities

| Bit | Name |
| --- | --- |
| 0 | `SERIALIZE` |
| 1 | Reserved. Determinism is a proof result recorded in the manifest, not something the binary can report |
| 2 | `ACHIEVEMENTS` |
| 3 | `DISK_CONTROL` |
| 4 | `KEYBOARD` |
| 5 | `HW_RENDER` |
| 6 | `THREADS` (dosbox_pure only; needs the `worker-mt` profile) |
| 7 | `NEED_FULLPATH` |
| 8 | `NO_GAME` |
| 9 | `RUMBLE` |
| 32+ | Extensions: `multi`, `mic`, `link-mgba`, `wireless-melonds`, `vice-trailer` (names in `recore_info_json`) |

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
