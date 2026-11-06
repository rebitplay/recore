# Architecture

Status: draft for review. Names, struct layouts and numbers are proposals; the wave 0
spike confirms or changes them.

Scope: WASM and web APIs only. The same code runs in desktop browsers and in the Android
and iOS app WebViews. There are no native emulation runtimes.

## 1. Overview

```
┌──────────────────────────── rebit-client (main thread) ─────────────────────────────┐
│ React UI · controls-manager (keyboard, gamepad, touch) · saves/cloud · RA UI        │
│ Mode controllers: single player · lockstep · rollback · spectator · replay · stream │
└───────────────┬────────────────────────────────────────────────▲────────────────────┘
                │ Console API (@rebitplay/recore host package)   │ events
┌───────────────▼────────────────────────────────────────────────┴────────────────────┐
│ Recore host (TypeScript)                                                            │
│  main thread: Console proxy · input writer · AudioWorklet · capture bridge          │
│  Worker:      loader · run loop · WebGL2 renderer (OffscreenCanvas) · files         │
│               state codec (RASTATE/RZIP) · RA HTTP bridge · audio resampler         │
└───────────────┬─────────────────────────────────────────────────────────────────────┘
                │ recore_* ABI (WASM exports + shared structs in WASM memory)
┌───────────────▼─────────────────────────────────────────────────────────────────────┐
│ Recore native (C, compiled into each artifact)                                      │
│  lifecycle · environment · video · audio · input · state · options · disk · VFS     │
│  rcheevos (rc_client) · cheats · extensions (mic, multi-console)                    │
└───────────────┬─────────────────────────────────────────────────────────────────────┘
                │ libretro API (retro_* functions + callbacks), static link
┌───────────────▼─────────────────────────────────────────────────────────────────────┐
│ Emulator core: fceumm, snes9x, genesis_plus_gx, mgba, pcsx_rearmed, melonds, …      │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Each layer has one job:

| Layer | Owns | Does not own |
| --- | --- | --- |
| Emulator core | Emulation | Anything platform-specific |
| Native layer | The libretro frontend contract; exposing data to the host | Drawing, audio output, timing, UI, networking |
| Host (Worker) | Running frames, rendering, files, states, RA transport | Device input events, UI, netplay transport |
| Host (main thread) | Collecting input, audio output, bridging to the page | Emulation |
| rebit-client | UI, controls and remapping, saves and cloud, netplay engines | Emulator internals |

## 2. Libretro

Recore is a **libretro frontend**. It implements the frontend side of
`libretro.h` and links exactly one emulator core statically into each artifact.

- `native/include/libretro.h` is a frozen copy (`RETRO_API_VERSION 1`), updated on purpose.
- The emulator core is built as a static archive (`platform=emscripten STATIC_LINKING=1`)
  and linked with the native layer. No dynamic loading.
- An environment call Recore does not support returns `false`, as libretro expects.
  Every environment call any supported emulator core uses is listed in
  [§4.2](#42-environment-coverage) with its status.

See [ADR 0001](decisions/0001-keep-libretro.md).

## 3. Repository layout

```
native/
  include/   libretro.h, recore.h (public ABI), recore_structs.h (shared memory layouts)
  src/
    recore_core.c       lifecycle: init, load, unload, reset, run_frame
    recore_env.c        environment callback dispatch
    recore_video.c      frame capture, pixel format, dupe frames, geometry
    recore_audio.c      audio ring
    recore_input.c      port inputs, keyboard queue and key state
    recore_state.c      serialize, unserialize, hashing, rollback slots
    recore_options.c    core options v0/v1/v2, values, update flag
    recore_disk.c       disk control (+EXT)
    recore_vfs.c        VFS interface over the Emscripten file system
    recore_ra.c         rc_client, HTTP queue, events, progress serialization
    recore_cheats.c     retro_cheat_set / retro_cheat_reset
    recore_msg.c        log, messages, LED, rumble, shutdown
    ext/                recore_ext_mic.c, recore_ext_multi.c, emulator-core specific glue
host/            (lives in rebit-client/src/console/runtime/recore/, see ADR 0006)
  src/
    console.ts      public Console API (main thread)
    loader/         manifest, integrity, compile cache
    worker/         worker entry, run loop, pacing
    render/         WebGL2 renderer, pixel formats, layouts, shaders
    audio/          AudioWorklet, resampler, rate control
    input/          input block writer, keyboard queue
    files/          content, BIOS, m3u, save files
    state/          RASTATE and RZIP codec
    ra/             RetroAchievements HTTP bridge and events
    capture/        frames and PCM for stream rooms and screenshots
recipes/<emulator-core>.json   build recipe per emulator core
tools/          build, manifest, publish, proofs
tests/          native, wasm, determinism, state-compat, bench
```

## 4. Native layer

### 4.1 Responsibilities

- Call `retro_set_*`, `retro_init`, `retro_load_game`, `retro_run`, `retro_unload_game`,
  `retro_deinit` in the right order.
- Answer environment calls.
- Keep the latest video frame, audio samples and outputs (rumble, LED, messages) for the
  host to read after each frame.
- Read input from shared structs the host fills in before each frame.
- Serialize, unserialize and hash state; keep rollback slots inside WASM memory.
- Run rcheevos `rc_client` against the emulator core's memory maps.

All native state is global, so **one console per WASM instance**. Several consoles use
several instances of the same compiled module, or the multi-console extension (§10).

### 4.2 Environment coverage

From the audit of the 16 checked-out emulator cores (see [systems.md](systems.md)).
"Wave" is when it lands.

| Environment call(s) | Behaviour | Needed by | Wave |
| --- | --- | --- | --- |
| `SET_PIXEL_FORMAT` | Accept 0RGB1555, RGB565, XRGB8888; record for the host | all | 0 |
| `GET_CAN_DUPE` | `true`; NULL frame = dupe | all | 0 |
| `GET_LOG_INTERFACE` | Log ring, levels, read by host | all | 0 |
| `GET_SYSTEM_DIRECTORY`, `GET_SAVE_DIRECTORY`, `GET_CORE_ASSETS_DIRECTORY`, `GET_CONTENT_DIRECTORY` | Fixed paths `/system`, `/saves`, `/assets`, `/content` | all | 0 |
| `GET_VARIABLE`, `GET_VARIABLE_UPDATE`, `SET_VARIABLES`, `SET_CORE_OPTIONS` (v0, v1, v2, `_INTL`, `_DISPLAY`, `_UPDATE_DISPLAY_CALLBACK`), `GET_CORE_OPTIONS_VERSION`, `SET_VARIABLE` | Full option table; values from host; definitions exported as JSON | all | 0 |
| `SET_SYSTEM_AV_INFO`, `SET_GEOMETRY` | Update AV info, set "changed" flags for the host | gpgx, handy, fuse, pcsx, puae, vice, melondsds | 0 |
| `GET_INPUT_BITMASKS` | `true`; joypad mask returned in one call | most | 0 |
| `SET_INPUT_DESCRIPTORS`, `SET_CONTROLLER_INFO` | Stored and exported to the host (labels, device types) | most | 0 |
| `GET_AUDIO_VIDEO_ENABLE` | Host output flags (skip video/audio during rollback replay and fast-forward) | gpgx, snes9x, prosystem | 0 |
| `GET_FASTFORWARDING`, `SET_FASTFORWARDING_OVERRIDE`, `GET_THROTTLE_STATE` | Report host speed state | puae, vice, melondsds | 1 |
| `SET_MEMORY_MAPS`, `SET_SERIALIZATION_QUIRKS`, `SET_SUPPORT_ACHIEVEMENTS` | Stored; used by rcheevos and state handling | most | 0 |
| `GET_GAME_INFO_EXT`, `SET_CONTENT_INFO_OVERRIDE` | In-memory content where allowed, real path otherwise | most | 0 |
| `SET_SUPPORT_NO_GAME` | Allowed (DOS shell, BIOS boot) | dosbox_pure | 4 |
| `SET_MESSAGE`, `SET_MESSAGE_EXT`, `GET_MESSAGE_INTERFACE_VERSION` | Message queue to host (toasts or debug) | 7 | 0 |
| `GET_LANGUAGE`, `GET_USERNAME` | From host | 6 | 0 |
| `SET_PERFORMANCE_LEVEL`, `GET_PERF_INTERFACE` | Stored; perf counters backed by `performance.now()` | puae, vice, mupen64plus | 1 |
| `SET_KEYBOARD_CALLBACK` | Called for each queued keyboard event at frame start | cap32, puae, vice | 3 |
| `SET_DISK_CONTROL_INTERFACE`, `SET_DISK_CONTROL_EXT_INTERFACE`, `GET_DISK_CONTROL_INTERFACE_VERSION` | Exposed through `recore_disk_*` | gpgx, cap32, fuse, pcsx, puae, vice | 3 |
| `GET_VFS_INTERFACE` | v3 over the Emscripten file system | 12; dosbox_pure requires v3 | 3 |
| `GET_RUMBLE_INTERFACE` | Strength per port and motor → host → `Gamepad.vibrationActuator` | pcsx, mupen64plus, melondsds | 4 |
| `GET_LED_INTERFACE` | LED states → host | gpgx, puae, vice | 3 |
| `SET_ROTATION` | Rotation → renderer | melondsds | 5 |
| `SHUTDOWN` | Shutdown request → host | cap32, vice, melondsds | 3 |
| `SET_SUBSYSTEM_INFO` | Accepted, not used | some | 0 |
| `SET_AUDIO_BUFFER_STATUS_CALLBACK`, `SET_MINIMUM_AUDIO_LATENCY` | Report host audio buffer occupancy | gpgx, handy, pcsx | 2 |
| `SET_FRAME_TIME_CALLBACK` | Called with the emulated frame time (deterministic) | melondsds | 5 |
| `GET_MICROPHONE_INTERFACE` | Extension `mic` | melondsds | 5 |
| `GET_SENSOR_INTERFACE` | Not supported (returns false) | melondsds | – |
| `SET_HW_RENDER`, `GET_PREFERRED_HW_RENDER`, `SET_HW_SHARED_CONTEXT` | The host's WebGL2 context, ES 2 and 3.0 (§6.4); `GET_HW_RENDER_INTERFACE` returns false (GL has none) | mupen64plus (required), melonds, melondsds, dosbox_pure (optional) | 5 |
| `GET_CURRENT_SOFTWARE_FRAMEBUFFER` | Not supported at first (emulator core falls back) | pcsx | – |
| `GET_MIDI_INTERFACE` | Not supported | dosbox_pure | – |
| `GET_CAMERA_INTERFACE`, `GET_LOCATION_INTERFACE` | Not supported | none | – |

### 4.3 Content loading

- `need_fullpath == false`: content bytes stay in WASM memory and pass as
  `retro_game_info.data`, with `GET_GAME_INFO_EXT` describing them. No file-system copy.
- `need_fullpath == true`: the host writes files to `/content/` and passes the path.
- Multi-file content (CUE/BIN, M3U, disk sets, DOS ZIP) is always written as files.
- BIOS and firmware go to `/system/`, and save files to `/saves/`.
- Paths are stable per game (`/content/<rom-base>.<ext>`), so SRAM file names match
  RetroArch's.

### 4.4 Determinism support

- `recore_run_frame` runs exactly one `retro_run`, with input fixed for the whole frame.
- Keyboard events and option changes are applied only at frame boundaries, in queue order.
- Output flags (video, audio, achievements) never change emulation; they only skip work.
- Time-dependent calls (`GET_PERF_INTERFACE`, frame time) return emulated time, not wall
  time, when the session is deterministic.
- Per-emulator-core fixes that make state complete (for example
  `fceumm-rollback-audio-state.patch`) live in `recipes/` and are part of the artifact
  identity.

## 5. Host and threading

### 5.1 Profiles

| Profile | Requires | Used for |
| --- | --- | --- |
| `worker` (default) | Worker, OffscreenCanvas with WebGL2 | Everything, single-threaded |
| `worker-mt` | `worker` + cross-origin isolation + SharedArrayBuffer | dosbox_pure only (the one threaded emulator core today) |
| `main` | Nothing extra | Fallback for browsers without WebGL2 on OffscreenCanvas (older iOS) |

The same host code runs in every profile; only where the run loop lives changes.

**`worker-mt` (wave 6, dosbox_pure).** A recipe with `"profile": "mt"` builds every object with
`-pthread` (shared memory needs atomics in all of them) and links with `PTHREAD_POOL_SIZE` from
`threads.poolSize`; the native layer gets `RECORE_THREADS` and reports `RECORE_CAP_THREADS`. The
Recore Worker is the Emscripten main thread: it calls `retro_run`, which in DOSBox Pure waits on
semaphores for the DOS thread (a pthread Worker nested in the Recore Worker). A Worker that blocks
cannot start new Workers, so the pool is started with the module (two for DOSBox Pure: the DOS
thread, and the one a reset starts before the previous DOS thread's Worker is back in the pool).
File system calls from pthreads are proxied to the Recore Worker, which serves them while it waits
(Emscripten waits in 1 ms slices on the main runtime thread). The host imports the artifact from a
Blob, so it passes the script to the pthread Workers itself (`mainScriptUrlOrBlob`; the build
rewrites Emscripten's `new URL(…, import.meta.url)` for it, as production's DOSBox build does).
With shared memory another thread can grow the heap, so the host's `HEAPU8` view is checked
against the memory's size before use. The host refuses a threaded artifact before downloading it
when the page has no SharedArrayBuffer (not cross-origin isolated), as production's threaded
RetroArch build cannot start there either. The event queue is locked in threaded builds (DOSBox's
DOS thread logs).

**Single-threaded by default.** Every emulator core except dosbox_pure is built and run
without threads (the published melonDS, pcsx_rearmed and mupen64plus builds are already
single-threaded). Nothing may require SharedArrayBuffer or cross-origin isolation: the web
site is isolated (COOP + COEP `credentialless`), but the app WebViews may not be, and
phones must not depend on it. Shared memory is only an optimization (§5.3).

### 5.2 Worker model

- One dedicated Worker per session. It owns the WASM instance or instances, the run loop,
  the renderer and file setup.
- The page's canvas is transferred with `transferControlToOffscreen()`.
- The main thread keeps the `AudioContext` and AudioWorklet, the Gamepad API and keyboard
  listeners (not available in Workers), and the React UI.
- Messages are typed commands with request IDs. The per-frame hot path (input, audio,
  frame events) uses one batched message each way per frame, or shared memory where
  SharedArrayBuffer happens to be available (§5.3).

### 5.3 Data paths

The message path is the baseline that every device must run well; shared memory is an
optional speed-up where the page happens to be cross-origin isolated.

| Data | Baseline (messages) | Optional (SharedArrayBuffer) |
| --- | --- | --- |
| Input | `postMessage` on change; Worker keeps the latest and applies it at frame start | Main thread writes a shared input block |
| Audio | Worker posts PCM chunks to the AudioWorklet through a `MessagePort` | Shared ring read by the AudioWorklet |
| Video | Rendered in the Worker to the OffscreenCanvas | Same |
| Frame events (RA, rumble, messages) | `postMessage` batch per frame | Event ring |

Latency budget for the baseline: input reaches the Worker before the next frame starts
(one message, well under a frame), and the audio chunk size keeps total latency inside the
40–60 ms target.

## 6. Video

### 6.1 Software frames

`recore_frame_info` gives the framebuffer pointer, width, height, pitch and pixel format. The
renderer uploads directly from WASM memory with `UNPACK_ROW_LENGTH` for pitch. Nothing is
converted in C.

| Pixel format | Upload | Shader |
| --- | --- | --- |
| RGB565 | `RGB` / `UNSIGNED_SHORT_5_6_5` | none |
| XRGB8888 | `RGBA8` (little-endian bytes B, G, R, X) | swizzle `.bgr`, alpha = 1 |
| 0RGB1555 | `R16UI` | unpack 5-5-5 bits |

- Dupe frames: no upload; the previous texture is reused.
- Geometry changes resize the texture lazily; display size follows the aspect ratio from
  AV info (or the user's choice).
- Context loss: recreate the GL objects and upload the last frame again.

### 6.2 Presentation

- A WebGL2 quad with integer or smooth scaling, plus the user's shader (§6.3).
- Layouts: one screen, or multiple regions from one frame (NDS top/bottom, swap, gap),
  described as data rather than emulator core options where the emulator core allows.
- Rotation from `SET_ROTATION`.
- Screenshots and thumbnails read from the last frame in WASM memory or from the canvas.
  No `preserveDrawingBuffer` needed.

### 6.3 Shaders

- Rebit ships a curated list of presets (about 30 today, under
  `/shaders/libretro-glsl/`).
- The host includes a `.glslp` loader for multi-pass GLSL presets: passes, scale types,
  filtering, frame count, original/source textures. Presets that need more are dropped
  from the list rather than supported.
- Changing a shader no longer relaunches the game.

### 6.4 Hardware rendering (waves 3 and 5)

Built with the N64 port (wave 5) and generic, so melonDS's OpenGL renderer plugs into the same
path. Implemented in `native/src/recore_hw.c`, `native/js/recore_hw.js` and the host's
`renderer.ts` / `runner.ts`; tested natively (`tests/native/test_hw.c` against a stub GL core
and a recording fake GL, also as WASM with sanitizers) and in the browser with the test-only GL
core `gltest_recore_1` (`tests/fixtures/gltest`, rebit-client `e2e/recore-hw-host.spec.ts`, both
host profiles).

- **One context, two users.** The host creates the WebGL2 context it presents from (the
  Worker's OffscreenCanvas, or the page canvas in the `main` profile), sets
  `Module.recoreWebGL` to it and calls `recore_hw_attach()` before `recore_load_game`. The JS
  library registers that context with Emscripten's GL layer (`GL.registerContext`, extensions on)
  and makes it current, so the emulator core's GL calls run on the very context the host draws
  with. No pixels cross the CPU for presentation.
- **Environment.** `SET_HW_RENDER` accepts `OPENGLES2`, `OPENGLES3` and `OPENGLES_VERSION` up to
  3.0 (WebGL2 runs ES 2 and ES 3.0 code), and refuses desktop OpenGL, ES 3.1+ and Vulkan, as
  RetroArch's GLES build does, so a core can fall back. `get_proc_address` is
  `emscripten_webgl_get_proc_address`; `GET_PREFERRED_HW_RENDER` answers `OPENGLES3`;
  `SET_HW_SHARED_CONTEXT` is accepted (the guarantee below holds anyway). A request while the
  context already runs (melonDS asks again on its first frame) only replaces the callbacks, as
  RetroArch does: no `context_destroy`, no new target, no `context_reset`.
- **Render target.** Recore owns a framebuffer object: RGBA8 color texture, plus
  `DEPTH_COMPONENT16` (depth) or `DEPTH24_STENCIL8` (stencil) as RetroArch allocates them, sized to
  the max geometry and grown in place (same name, no context reset) when `SET_SYSTEM_AV_INFO`
  announces more. `get_current_framebuffer` returns it. A `RETRO_HW_FRAME_BUFFER_VALID` frame is
  reported with `hw_rendered = 1` and `data = 0`; `recore_hw()` gives the target's names, size and
  origin.
- **Lifecycle.** `context_reset` comes after `retro_load_game`, before the first frame;
  `context_destroy` before `retro_unload_game` (RetroArch's order). On WebGL context loss the host
  calls `recore_hw_context_lost()` (`context_destroy`) and stops running frames; on restore,
  `recore_hw_context_restored()` re-registers the context (extensions and Emscripten's helper
  buffers died with it), recreates the target and calls `context_reset`. Whether a core recovers
  from a second `context_reset` is the core's behaviour (see wave 5 notes in roadmap.md).
- **State discipline.** Libretro GL cores assume their GL state survives from frame to frame.
  While a core shares the context, the host's renderer and shader chain save every piece of state
  they touch (framebuffer bindings, viewport, program, vertex array and array buffer, the first 16
  texture units and samplers, unpack state and buffer, renderbuffer, clear color, color mask,
  blend/depth/scissor/cull/stencil/polygon-offset/coverage/discard) and restore it afterwards; the
  host's quad lives in its own vertex array, never in the default one a GLES2 core uses. Recore's
  own GL work (target creation, growth, readback) restores what it changes. Emscripten's cached
  bindings therefore stay true. The test core sets most of its state once at `context_reset`
  and draws a known picture every frame, so any disturbance shows.
- **Presentation.** The renderer samples the target's color texture (`Module.recoreGlTexture`)
  over the picture's rectangle, flipped for bottom-left origin, through the same letterbox and
  `.glslp` shader chain as software frames.
- **Readback.** Thumbnails, screenshots and stream capture (`videoFrame`) use
  `recore_hw_capture()`: `glReadPixels` of the target into WASM memory, converted to XRGB8888 top
  row first, so the existing software paths take it unchanged.
- **What melonDS needs.** Build its GLES3 renderer (`HAVE_OPENGLES3`, glsm) with
  `"hwRender": true` in the recipe; nothing else in the native layer or host changes. Its
  layouts arrive as geometry (`SET_GEOMETRY` / `SET_SYSTEM_AV_INFO`), already handled.
- Artifacts without hardware rendering are built without GL: the `recore_hw_*` exports exist and
  return `RECORE_E_UNSUPPORTED`, and `SET_HW_RENDER` is refused.
- Hardware rendering is not guaranteed deterministic in video, but emulation state can be;
  netplay for these cores is judged by state hash, not video.

## 7. Audio

1. The emulator core writes int16 stereo into a native ring (`audio_sample` and
   `audio_sample_batch`). The ring holds at least two video frames of audio at the core's
   rate, so cores with very high output rates (SameBoy outputs at half the Game Boy clock,
   about 2.1 MHz) lose nothing between reads.
2. After each frame, the Worker reads new frames and resamples them from the emulator
   core rate (AV info) to the device rate.
3. **Dynamic rate control:** the resampling ratio is adjusted by up to ±0.5% based on how
   full the output ring is. This absorbs the difference between emulated speed and the
   display (for example NES 60.0988 Hz on a 60 Hz screen) without crackles or drift.
4. The AudioWorklet plays from the ring; target latency is 40–60 ms, adjustable.
5. Volume and mute are a `GainNode`. Fast-forward drops or pitch-shifts audio (a
   setting); slow motion stretches it.
6. Underruns and overruns are counted for telemetry.

Netplay modes can mute audio during rollback replays (output flags), so only the final,
confirmed frames are heard.

## 8. Timing and frame pacing

The Worker's run loop is driven by `requestAnimationFrame` (available on OffscreenCanvas in
Workers; in the `main` profile, the page's own).

- **Sync to display** when the display rate is within 1% of the emulator core rate (or a
  whole multiple, such as 120 Hz): run exactly 1 frame (or 1 every N vsyncs) per vsync.
  Audio rate control absorbs the small difference. Smoothest result; this is the default.
- **Accumulator** otherwise (for example 50 Hz PAL on a 60 Hz screen): add the elapsed
  time, run `floor(acc / frame_time)` frames, keep the remainder, cap the catch-up at
  4 frames.
- **Fast-forward** runs N frames per tick with video only on the last (`GET_AUDIO_VIDEO_ENABLE`).
- **Slow motion** skips ticks.
- **Pause** stops the loop; the last frame is still shown.
- **Background tabs:** single player pauses; netplay modes keep stepping on their own
  clock (today `use-retro-rollback.ts` uses a Worker timer for this).

Mode controllers can take over the clock: `console.step(n, flags)` runs n frames on
demand, and the host stops its own loop. Lockstep, rollback and replays use this.

## 9. Input

### 9.1 Input block

The host writes one `recore_port_input` per port into WASM memory before each frame (layout
in [abi.md](abi.md)): device type, 16-button mask, six analog axes (left stick, right
stick, L2, R2), pointer, mouse, lightgun. Eight ports.

- The native layer answers `input_state` from that block. Nothing crosses from WASM to JS
  during the frame.
- Keyboard: events `(down, keycode, character, modifiers)` go into a queue applied at
  frame start; the native layer also keeps a key-state bitmap for `RETRO_DEVICE_KEYBOARD`
  polling, and calls the keyboard callback if the emulator core set one.
- Device type per port comes from the host (joypad, analog, mouse, multitap through
  `retro_set_controller_port_device`).

### 9.2 From Rebit controls to the input block

`controls-manager` in rebit-client stays the source of truth (keyboard, gamepad and touch
mapping, profiles, layouts). The change is the last step: instead of synthetic keyboard
events, it calls `console.setPort(port, state)` with buttons and real analog values.

**Not all input goes through `controls-manager` today.** The launch config also gives
RetroArch its own gamepad binds, so RetroArch reads the Gamepad API directly for some of
it: `input_player1_*_btn` / `*_axis`, `input_playerN_analog_dpad_mode`, and gamepad
hotkeys (`input_gamepad_fast_forward_btn`, `input_gamepad_quick_save_btn`,
`input_gamepad_quick_load_btn`, `input_gamepad_slow_motion_btn`). In wave 0, list
every bind RetroArch handles itself and move each one into `controls-manager`, or those
controls stop working on Recore.

New things this enables:

- Real analog sticks and triggers, with a configurable deadzone.
- Several local players: one gamepad per port.
- Mouse with Pointer Lock for Amiga, DOS, C64 and CPC.
- NDS touch as absolute pointer coordinates per layout region.
- Rumble back to the gamepad.

### 9.3 Microphone

The main thread captures the microphone (`getUserMedia` + an AudioWorklet), resamples to
the rate the emulator core asks for, and sends PCM chunks to the Worker (message path, or
a shared ring when available). The Worker pushes them through the `mic` extension
(`recore_ext_mic_push`, `recore_ext_mic_set_active`) at frame start. This replaces the
`_rebit_mic_*` patches in the RetroArch fork.

### 9.4 Netplay input

For netplay, a port's input is encoded as a compact frame record (buttons, plus analog
and pointer if the system uses them). Mode controllers send records over their transport
and write them into the block. Today's 12-bit masks become a subset of this record.

## 10. Consoles, instances and extensions

### 10.1 Console index

Every per-console API takes a console index. Standard libretro artifacts have exactly
one console (index 0). Artifacts built with the **multi-console extension** report N
(today's examples: mGBA link with 2–4 consoles in one core coordinator, melonDS dual with 2).

- Independent consoles (two separate games side by side) use separate WASM instances of
  the same compiled module. Compile once, then call `WebAssembly.instantiate` per console.
- Linked consoles that the emulator core connects internally (mGBA SIO lockstep
  coordinator, melonDS LocalMP) use the multi-console extension in one instance.

See [ADR 0004](decisions/0004-one-artifact-every-mode.md).

### 10.2 Extensions

An artifact lists its extensions in `recore_capabilities()` and its manifest:

| Extension | Purpose | Replaces |
| --- | --- | --- |
| `multi` | N consoles in one instance: per-console input, video, audio, saves, states | `mgba_demo_*`, `md_*` APIs |
| `mic` | Push PCM, set active | `_rebit_mic_*` (RetroArch fork + melonDS) |
| `link-mgba` | Link-cable specifics: RTC epoch, SIO mode | parts of `mgba_dual`, `mgba_link_rollback` |
| `wireless-melonds` | Radio packet inject/emit for remote Download Play | Download Play replica runtime |
| `vice-trailer` | Extra VICE state trailer for deterministic C64 netplay | `RL_VICE_X64` code in `retro_lockstep.c` |

## 11. States, saves and files

### 11.1 Save states

- Native exports raw `retro_serialize` data. Containers are handled in TypeScript.
- **Writes** RetroArch's `RASTATE` v1: `MEM ` block, `ACHV` block when RetroAchievements is
  active, `END `. Uncompressed by default; the cloud layer compresses.
- **Reads** RZIP (`#RZIPv`), plain `RASTATE`, and raw data (the current
  `rebit-client/src/console/lib/retro-lockstep/rastate.ts` handles the first two).
- **ACHV compatibility:** RetroArch's `ACHV` block is
  `rc_client_serialize_progress` output (`RetroArch/cheevos/cheevos.c`), which `recore_ra`
  exports and restores too. Achievement progress therefore survives both directions.
- `RPLY` blocks are skipped.
- Thumbnails are separate files, as today.
- **Patched emulator cores and the fallback.** Determinism patches go into the single
  artifact ([ADR 0004](decisions/0004-one-artifact-every-mode.md)), and some add state
  data: `build-cores/patches/fceumm-rollback-audio-state.patch` adds the `FAC3`, `MRIX`
  and `WAVE` chunks, and `build-cores.sh` applies it only to the lockstep build today.
  While RetroArch is the fallback, each patched emulator core must either get the same
  patches in its RetroArch build, or prove both ways that its state loader skips chunks it
  does not know. The gate checks this per system. fceumm: proved both ways (rebit-client
  `e2e/recore-compat.spec.ts`).

See [ADR 0005](decisions/0005-retroarch-state-format.md).

### 11.2 Rollback slots and rewind

- Slots live in WASM memory (`recore_slot_save`, `recore_slot_load`, `recore_slot_hash`), so a
  rollback does no JavaScript copy. Maximum 64 slots, as in `retro_lockstep.c`.
- Rewind reuses the slot ring with a larger count; delta compression comes later. (The
  launch config binds `input_rewind` today; check whether rewind is reachable for users
  before calling it new.)

### 11.3 Hashing

- `recore_state_hash` over the serialized state, 64-bit, seeded. Proposed: XXH3-64, faster
  than the current FNV-1a 32-bit and fewer collisions.
- Netplay protocols record which hash they use, so old replays keep verifying.

### 11.4 In-game saves

- `SAVE_RAM` through `retro_get_memory_data` / `retro_get_memory_size`: raw bytes,
  `.srm` (`.sav` for melonDS).
- File-based saves (DOS `*.pure.zip`, Amiga `saves/PUAE/**`, NDS firmware): the host packs
  `/saves/` into Rebit's existing zip formats; a flush extension hook runs first (PUAE
  today: `_rebit_puae_flush_save_files`).
- Autosave detects change by hashing SRAM after frames, not on a fixed timer.

### 11.5 Files

- Emscripten MEMFS backs `/content`, `/system`, `/saves`, `/assets`. The VFS interface in
  §4.2 is implemented on top of it, so emulator cores using VFS or plain `fopen` see the
  same files.
- Artifacts whose emulator core never touches files link a minimal file system.

### 11.6 Network (NDS WFC)

melonDS Wi-Fi Connection opens sockets. Under Emscripten these become WebSockets to
Rebit's WFC proxy (today `rebitWfcSocketProxy` in the module config). In the Worker the
same proxy is used: Emscripten's socket layer runs inside the Worker, which can open
WebSockets itself. Offline boots need the personalized firmware, as today.

## 12. RetroAchievements

- `rc_client` runs in the native layer (from `rl_ra_*`), using the emulator core's memory
  maps.
- **HTTP:** rc_client queues requests; the host sends them through Rebit's RA proxy and
  passes responses back.
- **Login:** token only, from `GET /api/v1/retro-achievements/session`. The RA password is
  never sent to the client.
- **Events:** unlock, leaderboard, rich presence, progress go into a native event queue,
  then to a typed `achievement` event on the Console, then to Rebit's toasts and
  auto-screenshot.
- **Modes:** softcore and encore. **Hardcore stays off** until RA approves Rebit's emulator
  identity. In netplay and replays, RA follows today's output-flag rules (no awards
  during rollback replays).
- One RA console ID per artifact (from the recipe); overrides per content extension
  (sms/gg/md) as `retro_lockstep.c` does today.

## 13. Modes on top of the host

| Mode | Uses | Clock |
| --- | --- | --- |
| Single player | One console; host run loop | Display |
| Retro lockstep | One console; `step`, input records, state hash | Edge server clock |
| Retro rollback | One console; slots, output flags, `step` | Local, with rollback |
| GB/GBA link cable | `multi` (2–4) + `link-mgba` | Edge or P2P |
| GBA link rollback | `multi` + slots | Local, with rollback |
| NDS local wireless | `multi` (2) + `wireless-melonds` | P2P |
| NDS rollback / deterministic | `multi` (2) + slots | Local, with rollback |
| Spectator | One instance per watched console; import checkpoint; `step` | Stream of inputs |
| Replays | Same as live mode, inputs from file | Replay |
| Stream rooms | One console; capture (§14) | Display |
| NDS cloud stream | No local emulation (server) | – |

The netplay engines stay in rebit-client at first and move onto the Console API. Generic
pieces (input delay, rollback engine, checkpoint transfer) can move into the host package
once two modes share them.

## 14. Capture for stream rooms

- **Video:** the Worker creates a `VideoFrame` from the OffscreenCanvas after presentation
  (with the user's shader) or from the raw frame (without), and transfers it to the main
  thread for the WebRTC track.
- **Audio:** the AudioWorklet output is tapped into a `MediaStreamAudioDestinationNode`.
- This replaces `_rebit_set_video_capture_enabled` / `rebitOnVideoFrame` and the
  `AudioNode.connect` monkey-patch in `lib/netplay/media.ts`.

## 15. Host API (sketch)

```ts
import { Recore } from '@rebitplay/recore';

const runtime = await Recore.load({ manifestUrl, profile: 'auto' });
const consoleHandle = await runtime.createConsole({
    canvas,                         // HTMLCanvasElement, transferred to the Worker
    content: [{ name: 'game.sfc', data }],
    bios: [{ name: 'scph5501.bin', data }],
    sram,                           // Uint8Array | null
    state,                          // optional RASTATE/RZIP/raw to load after boot
    options: { snes9x_region: 'auto' },
    username: 'player',
    language: 'en',
});

consoleHandle.setPort(0, { device: 'joypad', buttons, analog });
consoleHandle.keyboard({ down: true, keycode, character, modifiers });
consoleHandle.start();                  // host run loop
await consoleHandle.step(1, { video: true, audio: true }); // mode-driven clock

const state = await consoleHandle.saveState();   // RASTATE bytes
await consoleHandle.loadState(stateBytes);
const sram = await consoleHandle.exportSaveRam();
consoleHandle.on('achievement', (event) => {});
consoleHandle.on('rumble', (event) => {});
await consoleHandle.dispose();
```

`ConsoleRuntimeAdapter` in rebit-client gets a third kind, `recore`, next to
`nostalgist` and `retro-lockstep`, so the UI changes very little during the migration.

## 16. Build

### 16.1 Recipes

One JSON file per emulator core in `recipes/`:

- source repository, branch and **exact commit**; patches (ordered, with SHA-256);
- build system and arguments (make or CMake);
- static archive name; extra objects;
- RA console ID and extension overrides; default content extension;
- profile (`st` or `mt`), hardware rendering on or off, extensions;
- reviewed base commit for forks (as the GBA rollback build does today).

### 16.2 Toolchain

- A container image with a pinned Emscripten. No Nostalgist constraint, so the pin
  moves to a current release after a spike; the image digest goes into the manifest.
- Flags: `-O3 -flto`, `-msimd128`, `MODULARIZE`, `EXPORT_ES6`, `ENVIRONMENT=worker,web`,
  `ALLOW_MEMORY_GROWTH`, no `EXIT_RUNTIME`, `-fwasm-exceptions` where the emulator core
  needs exceptions or `longjmp`. Per-core overrides live in the recipe.
- SIMD is supported by every browser Rebit targets (Safari 16.4+); a non-SIMD build is
  made only if telemetry shows a need.

### 16.3 Artifacts and manifest

```
cores/recore/<emulator-core>_recore_<build>.js
cores/recore/<emulator-core>_recore_<build>.wasm
cores/recore/<emulator-core>_recore_<build>.manifest.json
```

The manifest has: ABI version; emulator core name; artifact build; source repository,
commit and patch chain; Recore commit; toolchain image digest and Emscripten version;
flags and profile; capabilities and extensions; RA console ID; JS/WASM sizes and SHA-256;
state size range; and the proofs that passed.

Publishing follows today's R2 rules: new file names only, never overwrite; check HTTP 200,
CORS, content type, size and SHA-256 after upload.

## 17. Versioning and identity

- **ABI version** `recore-abi-<n>`: bumped on any breaking change to `recore_*` exports or
  shared structs. The host refuses to run an artifact with a different ABI.
- **Artifact build** per emulator core: `<emulator-core>_recore_<build>`, immutable.
- **Netplay identity** = ABI version + emulator core + artifact SHA-256 + option set hash.
  Two peers can play only if all four match.
- **Catalog:** a reviewed `catalog.json` lists the current artifact per emulator core and
  its manifest hash. It is **served at runtime** (through Laravel's play config), never
  bundled into the client: app users get client updates through OTA later than the web
  does, and a bundled artifact reference would let web and app peers disagree on the
  netplay identity. Laravel, Signal and the client read the identity from the catalog
  instead of hand-copied constants. Until then, changing an identity follows the existing
  multi-repo rule (Laravel config, Signal capability, client references, reviewed manifest
  together).

## 18. Loading, integrity and caching

1. Fetch the manifest (pinned by hash from the catalog).
2. Fetch the WASM and JS, verify SHA-256 against the manifest (the WASM bytes are hashed
   before compiling; the JS is loaded with Subresource Integrity).
3. Compile once per session (`WebAssembly.compile`) and instantiate per console.
4. Cache the bytes in the Cache API by SHA-256; reuse across sessions.
5. Load errors are classified (network, integrity, compile, missing BIOS, emulator core
   rejected content) for the existing `emulator-load-error` reporting.

## 19. Testing

| Level | What | Where |
| --- | --- | --- |
| Native unit | Environment dispatch, options parsing, input, slots, hashing, with a stub emulator core | Native compiler, CI |
| Headless WASM | Load a test ROM, run N frames, hash frames and states | Node, CI, every artifact |
| Determinism | Same inputs → same state hashes, Chrome vs Firefox vs Safari, x86 vs ARM | Playwright, per artifact before publish |
| State compatibility | Corpus of real user states (RZIP, plain, raw; before and after 2026-08-26) per system → load in Recore and compare frame/memory hash with RetroArch | Per system, before the gate |
| SRAM compatibility | In-game saves round-trip with the RetroArch build | Per system |
| RA | Test sets with known unlocks (RA test mode) | Per system |
| Performance | Time to first frame, host time per frame, frame drops, audio underruns; desktop, Android WebView, iOS WebView | Bench device set |
| Product E2E | Existing rebit-client Playwright flows against public artifacts | Before rollout |

Test ROMs are homebrew or generated ROMs; no commercial content in the repository.

## 20. Security

- ROMs, states and saves are untrusted. The emulator core runs inside the WASM sandbox;
  the host checks sizes and formats before passing data in.
- Artifacts are verified by SHA-256 before running.
- No `eval`, no dynamic script URLs outside the catalog.
- RA credentials: token only, kept in memory, never in logs or telemetry.

## 21. Licensing

- Artifacts combine Recore with GPL emulator cores, so each artifact is distributed
  under the emulator core's terms, and the exact source (recipe, commit, patches) is
  published with it, as the current manifests already do.
- Recore's own code is written fresh. RetroArch (GPLv3) is a reference only.
- **Review before wave 4:** snes9x and Genesis Plus GX have non-commercial clauses
  (`cores/libretro-snes9x/LICENSE`, `cores/libretro-genesis_plus_gx/LICENSE.txt`). Rebit
  already ships both, and this does not change with Recore, but the paid Pro tier makes it
  worth a review before they migrate in wave 4.

## 22. Open questions

1. Worker `requestAnimationFrame` and WebGL2 on OffscreenCanvas in the iOS versions Rebit
   supports, in Safari and in the app WebViews. Decides how often the `main` profile is used.
2. ~~mupen64plus uses libco~~ Answered (wave 5): Rebit's fork runs the pure interpreter until
   each VI and returns from `retro_run` under Emscripten, so libco is never used: no fibers, no
   Asyncify, no cost.
3. ~~dosbox_pure: single-threaded or `worker-mt`~~ Answered (wave 6): `worker-mt`, built from
   production's exact source and flags (threaded, as production); see §5.1. DOS needs cross-origin
   isolation, as on production: the web app has it; the app WebViews do not, where neither
   production RetroArch nor Recore can start DOSBox Pure.
4. Audio latency and stutter on the message path (no SharedArrayBuffer) on a mid-range
   Android phone and an iPhone, since that is the path phones may use.
5. Exact shader preset list worth supporting with the `.glslp` loader.
6. Distribution of the host package: private npm (GitHub Packages) or a git dependency.
7. Whether the netplay engines move into the host package, and when.
8. RA hardcore: what RA requires to approve Rebit as an emulator.
9. Hash function change (FNV-1a 32 → XXH3-64): recorded replays keep verifying with
   FNV-1a, because each protocol records its hash; confirm no replay format assumes one.
10. ~~Hardware-rendering context sharing~~ Answered (wave 5, §6.4): one context, host-side state guard.
