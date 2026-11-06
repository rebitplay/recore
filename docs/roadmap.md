# Roadmap

Every wave ships behind a per-system flag with RetroArch as the fallback.

**Feature freeze (2026-11-06):** no new features ship in rebit-client until every system
runs on Recore. Bug fixes still ship; moving a system to Recore is migration work, not a
feature.

## Order by usage

Waves follow production use (last 30 days, 2026-11-06), after a small foundation wave:

| System (emulator core) | Share of play hours | Rooms (30 days) |
| --- | ---: | ---: |
| GBA (mgba) | ~88% | 12,169 link cable, 875 link rollback, 116 stream |
| NDS (melonds) | 5.4% | 159 local wireless, 47 Download Play |
| GBA (gpsp, user choice) | 1.8% | 15 |
| SNES (snes9x) | 1.4% | 178 (lockstep, rollback, stream) |
| PS1 (pcsx_rearmed) | 1.2% | 63 |
| Genesis (genesis_plus_gx) | 0.8% | 116 |
| GB / GBC (sameboy) | 0.7% | 101 link cable (mgba) |
| NES (fceumm) | 0.5% | 98 |
| N64 (mupen64plus) | 0.4% | 65 |
| DOS, C64, CPC, ZX, Atari, SMS/GG, Amiga, Lynx | ~0% | 0 |

Re-pull these numbers before changing the order.

## Wave 0: foundation

1. **Spike first** (throwaway code, before anything is fixed): answer the open questions
   in [architecture.md §22](architecture.md#22-open-questions). In particular Worker rAF
   and WebGL2 on OffscreenCanvas in iOS Safari and the app WebViews, audio on the message
   path (no SharedArrayBuffer) on a mid-range Android phone and an iPhone, the Emscripten
   version, and the SIMD gain.
2. **Native:** move `build-cores/src/retro_lockstep/retro_lockstep.c` here, rename `rl_` to
   `recore_`, split into the files in [architecture.md §3](architecture.md#3-repository-layout).
   Add 16 buttons, 8 ports, analog, options, `SET_SYSTEM_AV_INFO`, native pixel format,
   capabilities, event queue.
3. **Build:** recipes, pinned toolchain image, manifest, verification. First artifact:
   `fceumm_recore_1`.
4. **Host:** Worker run loop, WebGL2 renderer, AudioWorklet with rate control, frame
   pacing, input on the message path (shared memory optional), RASTATE codec, loader with
   integrity.
5. **Inventory:** every RetroArch config key and gamepad bind rebit-client relies on
   today (see the gate), with the Recore owner for each.

The ABI was `recore-abi-0` (unstable, changed freely) through wave 0.

Exit: fceumm plays in rebit-client behind a flag on desktop, Android and iOS.

### Wave 0 status (2026-11-06)

Done and verified in rebit-client E2E (headless Chromium, both host profiles):

- [x] Native layer, recipes, build tool, manifest; `fceumm_recore_1` (997 KB WASM, 350 KB gzip, against
  4.1 MB / 1.29 MB for the RetroArch fceumm). Builds are byte-reproducible from a clean commit.
- [x] Host: Worker profile with main-thread fallback, WebGL2 renderer, AudioWorklet with rate control,
  pacing, input, RASTATE codec, verified loader, compile once per session.
- [x] Spike: Worker rAF works in Chromium and Firefox; WebGL2 on OffscreenCanvas works in Chromium
  (headless needs SwiftShader flags). WebKit could not run on this workstation (missing system
  libraries); iOS relies on the probe and the `main` fallback until checked on a device.
- [x] Inventory: [inventory.md](inventory.md).

NES gate on Recore:

- [x] Boots .nes (fceumm's own in-memory override); same core commit as RetroArch
- [x] Keyboard and gamepad through the console's controls
- [x] In-game saves round-trip with RetroArch, both directions
- [x] States: RetroArch RASTATE, RZIP and raw load in Recore; Recore states load in RetroArch and in
      `fceumm_lockstep` (room handoff), and room states come back. The fceumm audio-state patch is
      compatible both ways.
- [x] RetroAchievements softcore through the RA proxy by token (unlock checked against a mocked set)
- [x] Cheats, fast-forward, slow motion, pause, quick save, quick load
- [x] All 35 shader presets; thumbnails and screenshots from the frame
- [x] Stream-room video and audio
- [x] Download size and warm relaunch on par or better (relaunch ~0.5 s, RetroArch 0.4–0.5 s)
- [ ] Firefox and Safari desktop, iOS WebView and a physical Android phone (not runnable here)
- [ ] Production: artifact on R2 `cores/recore/`, and the staff flag in a deployed client

## Wave 1: GBA single player (mgba)

GBA on mgba is about 88% of all play time, so it comes right after the foundation.

- Audit mgba's environment calls; single player with SRAM, states (old RZIP and RASTATE
  user states), cheats, fast-forward, shaders, autosave, cloud saves, RA.
- gpsp (1.8% of play time, all user-picked) is not migrated; those users move to mgba
  (decide before the gate whether gpsp is kept on RetroArch until wave 6 or dropped).
- **Freeze `recore-abi-1`** at the end of wave 1, once NES and GBA run on it.

### Wave 1 status (2026-11-06)

Done and verified (headless wasm tests, rebit-client E2E in headless Chromium, both host profiles):

- [x] `mgba_recore_1` from `rebitplay/mgba` c758314 (the commit production's mgba is built from):
      1.09 MB WASM against 3.39 MB for RetroArch's mgba. About 0.95 ms per frame on a desktop for a
      large ROM hack (Pokémon Quetzal); states save in about 0.5 ms.
- [x] Environment audit: mgba asks for `GET_TARGET_SAMPLE_RATE`, which Recore answers with the audio
      device rate, so mgba skips its own resampler. No rumble, sensors or BIOS in production
      (RetroArch gets none from the client either), so mgba runs its built-in BIOS on both.
- [x] Generated GBA test cartridge (SRAM tag, mode 3 picture, square wave, A button, a work RAM byte
      for cheats) and `tests/wasm/mgba.test.mjs`.
- [x] /play E2E runs every scenario for NES and GBA: picture, keyboard, gamepad, cheats (CodeBreaker),
      states, quick save/load, speed, shader preset, RetroAchievements (rcheevos GBA map), stream
      capture. Host E2E: both profiles, 3:2 letterbox, sound level, all 35 shader presets,
      240x160 thumbnails, fast-forward.
- [x] Compatibility with production RetroArch mgba, both ways: SRAM, states (production writes RZIP
      around RASTATE; RZIP, RASTATE and raw all load), cheats.
- [x] Real games from a staff library on the NetBird preview, read-only (uploads blocked): Quetzal,
      Unbound, Emerald, FireRed, Minish Cap, Mario Kart, Kirby, Goodboy Galaxy, Castlevania, Fire
      Emblem, FF6, Golden Sun, Sonic Battle. All boot at about 60 fps with sound, and every production
      state loads and runs, including one from mgba 1.21.0.
- [x] `recore-abi-1` frozen: [abi.md](abi.md) now matches `recore.h` exactly; disk control, save
      flush and the mic extension are listed as additive exports for later waves.
- [x] gpsp (1.8% of play time, user-picked) stays on RetroArch until wave 6.

mGBA behaviour kept as-is (same on RetroArch): states carry the save data, and after a state load
mGBA keeps in-game saves in a temporary copy, so the battery SRAM the console persists and exports
does not change until the game is restarted. When the console resumes from a cloud state it
passes no SRAM, so that battery is blank. Changing this means patching the core (the save data
would follow the state); that is a product decision, not part of the port.

Open (same as wave 0): Firefox/Safari desktop, iOS WebView and a physical Android phone; artifacts on
R2 and the staff flag in a deployed client.

## Wave 2: GBA link cable and link rollback

About 13,000 rooms a month (`gba_link_cable` on `mgba_dual`, `gba_link_rollback`).

- The `multi` and `link-mgba` extensions on the same mgba artifact (2–4 consoles in one
  instance), replacing `mgba_dual`, `mgba_gb_link` and `mgba_link_rollback`.
- New link identity across all four repositories together (Laravel, Signal, client,
  manifest), following the GBA rollback release contract.
- GB and GBC link cable come along, since they already run on mgba.

### Wave 2 status (2026-11-06)

Decided in [waves-2-5-plan.md](waves-2-5-plan.md): the GBA room runtimes (`mgba_dual`, `mgba_gb_link`,
`gba-link-rollback-13`) already run on Rebit's own WASM modules without RetroArch, so they keep
their identities. Wave 2 makes every room start from and return to a Recore single-player game.

- [x] Hand-off API on Recore (`start`, `suspendForExternalRuntime`, `resumeFromExternalRuntime`,
      `captureStateBeforeExternalRuntimeTakeover`) replayed in E2E exactly as the link cable, link
      rollback and lockstep/rollback hooks call it, for NES and GBA.
- [x] Fixed: a room that took over while the game was still launching left it frozen afterwards.
- [x] Fixed: reloading with an in-game save (exit + prepare on the same canvas) left the page
      canvas hidden after Recore.
- [x] A real two-browser rollback room (local Signal, host, guest, spectator, reconnect, epoch
      recovery, leave) from Recore single player: passes, and the host is back on Recore, running.
      The same spec passes on RetroArch (two stale selectors fixed).
- [ ] GBA link rooms from `/play` on a real device pair (the room code is unchanged; manual check).

## Wave 3: NDS (melonds)

5.4% of play time; local wireless, Download Play and rollback rooms.

- Starts with the hardware-rendering context-sharing spike
  ([architecture.md §6.4](architecture.md#64-hardware-rendering-waves-3-and-5)) for melonDS's
  WebGL2 renderer (the software renderer is the fallback).
- Touch and layouts, `mic`, WFC networking, BIOS and personalized firmware.
- `multi` + `wireless-melonds` replace the dual builds (cooperative, Download Play
  replica, rollback). NDS rollback runs without SharedArrayBuffer, so it works on phones
  too (today it needs cross-origin isolation).

## Wave 4: SNES, PS1, Genesis/SMS/GG, NES netplay, GB/GBC

0.5–1.4% of play time each, plus all retro lockstep and rollback rooms.

- Before it starts: the snes9x and Genesis Plus GX licence review
  ([architecture.md §21](architecture.md#21-licensing)).
- Lockstep, rollback, spectator and replays move from `retro-lockstep-8` to Recore
  artifacts (new netplay identity, all four repositories together).
- PS1: multi-disc, BIOS, analog, rumble.
- GB/GBC single player: run them on mgba instead of sameboy (0.7% of play time), so one
  emulator core covers GB, GBC and GBA. Decide at the gate.

## Wave 5: N64

0.4% of play time. mupen64plus needs GL hardware rendering and libco under Emscripten.

Status (2026-11-06, branch `wave/mupen64plus`): hardware rendering is built here, generically
(architecture §6.4), and melonDS's GL renderer reuses it. `mupen64plus_recore_1` builds from
production's `rebitplay/mupen64plus-libretro` 6b77e9b with production's flags (GLideN64 on
OpenGL ES 2, HLE RSP, pure interpreter, `GIT_VERSION " 6b77e9b9"`, `--allow-multiple-definition`
for the core's duplicate globals). libco is not involved: the fork returns from `retro_run` at
each VI under Emscripten. Notes for the gate:

- Production RetroArch gives GLideN64 a WebGL1 context; Recore gives it WebGL2 (the host's).
  GLideN64's GLES2 path then sees no `GL_OES_standard_derivatives` / `GL_EXT_shader_texture_lod`
  extension strings (core features in WebGL2; Chromium lists them only on WebGL1) and turns its
  texture LOD emulation off (`enableLOD`, on by default). Rendering only; emulation and states are
  unaffected.
- mupen64plus refuses states until its first frame has run; Recore loads launch states after one
  frame, as RetroArch's run loop does.
- mupen64plus states end with its 1024-byte event queue buffer, an uninitialized stack array:
  bytes past the terminator are garbage that changes per save (production too).
  `recore_state_hash` hashes them as zeros (`RECORE_HASH_MUPEN64PLUS_NORMALIZED`); with that,
  runs from the same state are byte-identical.
- After a WebGL context loss mupen64plus gets `context_destroy` and `context_reset`, but its
  `context_reset` initializes GLideN64 only on the first call (`first_context_reset` in
  `libretro/libretro.c`), so by its code the picture should not come back after a real loss (not
  yet seen with a game); RetroArch's web build has no context-loss handling at all. The test core
  proves the frontend side.

### Waves 3–5 status (2026-11-06)

All built from the exact sources production runs, merged on recore `bc4b6a1`, pinned in
rebit-client's `recore` branch, and verified in a serialized E2E sweep (22 spec files, all passing)
plus real games from a staff library through the NetBird preview:

| System | Artifact (WASM) | Production states | Notes |
| --- | --- | --- | --- |
| NDS | `melonds_recore_1` (1.79 MB; RetroArch 4.59 MB) | 15/15, software and GL | WFC build (offline when the option is off), touch, `mic` extension, layouts, OpenGL renderer on WebGL2 for the Android WebView |
| SNES | `snes9x_recore_1` (2.50 MB; 4.84 MB) | 10/10 | multitap for 3–4 player stream rooms |
| Genesis / SMS / GG | `genesis_plus_gx_recore_1` (3.13 MB; 5.43 MB) | 8/8 | converts states made before 2026-10-13, which production RetroArch can no longer load |
| GB / GBC | `sameboy_recore_1` (0.39 MB; 2.17 MB) | 6/6 | stays on SameBoy; cheats do nothing (core), RTC not persisted (as production) |
| PS1 | `pcsx_rearmed_recore_1` (0.88 MB) | 9/9 | CHD, BIN, CUE, multi-disc via `recore_disk_*`; disc switching works (broken on production RetroArch) |
| N64 | `mupen64plus_recore_1` (1.80 MB) | 6/6 | hardware rendering on the host's WebGL2 context (`recore_hw_*`) |

Not verified: physical phones, iOS WebView, Firefox and Safari; NDS rooms end to end with two
browsers; a real Kaeru WFC session.

## Wave 6: rare systems

Near zero use in the last 90 days: MS-DOS, C64, Amstrad CPC, ZX Spectrum, Atari
2600/5200/7800/Lynx, Amiga. Keyboard, mouse with Pointer Lock, disk control, VFS, save
zips, LED, `vice-trailer` for C64 lockstep. First try a single-threaded dosbox_pure
build; `worker-mt` only if that is not good enough. A system with no users may be
retired instead of migrated; decide per system.

### Wave 6 status: Atari, Amstrad CPC, ZX Spectrum (2026-11-06)

Built from the exact commits production's RetroArch builds report in their manifests on f.rebit.cc
(`rebit-atari-20260826`, `cap32-a354ada169a8`, `fuse-610e7e1331ce`), with the same library versions:

| System | Artifact | Production source | Notes |
| --- | --- | --- | --- |
| Atari 2600 | `stella2014_recore_1` | `rebitplay/stella2014-libretro` 4a7da82 | Combat boots |
| Atari 5200 | `a5200_recore_1` | `rebitplay/a5200` 45227ac | no BIOS, as production: the built-in Altirra 5200 OS |
| Atari 7800 | `prosystem_recore_1` | `rebitplay/prosystem-libretro` 8a88014 | no BIOS, as production |
| Atari Lynx | `handy_recore_1` | `rebitplay/libretro-handy` bc55d46 | no BIOS, as production: Handy's boot replacement; rotated carts report their geometry |
| Amstrad CPC | `cap32_recore_1` | `rebitplay/libretro-cap32` e2d3b94 | `need_fullpath` disks, autorun, M3U disk sets, keyboard callback |
| ZX Spectrum | `fuse_recore_1` | `rebitplay/fuse-libretro` f527427 | auto-load tapes, M3U sets, polled keyboard; no rcheevos (production forces RetroAchievements off) |

None of these emulator cores exposes `SAVE_RAM`, so production keeps no in-game saves for them
(Handy writes Lynx EEPROMs to a `.eeprom` file that RetroArch never uploads); players keep states.
Production states load on Recore and Recore states load on production RetroArch (rebit-client
`e2e/recore-atari-computers-compat`); the three production Fuse states (RZIP) load and run.

Keyboard as RetroArch's web input passes it: keys pressed on the canvas reach the emulator core,
both as polled key state and through the keyboard callback; outside the console's keyboard mode
(game focus) the press of a key bound to the RetroPad is only polled
(`recore_key_event_ex` + `RECORE_KEY_STATE_ONLY`). Caprice32 listens to the callback only, Fuse
polls only.

Performance against production RetroArch (Chromium, real GPU, medians of 3 interleaved runs). Recore:
the emulator core's frame and the whole Worker tick; RetroArch: its whole main-loop callback.

| System | Content | Recore fps | Core avg / p95 ms | Tick ms | RetroArch callback avg / p95 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Atari 2600 | Combat (real, no state) | 60 | 0.34 / 0.4 | 0.46 | 0.54 / 0.6 |
| ZX Spectrum | Wow (real, production state) | 50 | 0.20 / 0.3 | 0.27 | 0.40 / 0.5 |
| Atari 5200 | generated | 60 | 0.13 / 0.2 | 0.25 | 0.33 / 0.4 |
| Atari 7800 | generated | 60 | 0.20 / 0.3 | 0.32 | 0.40 / 0.5 |
| Atari Lynx | generated | 60 | 0.40 / 0.5 | 0.52 | 0.62 / 0.7 |
| Amstrad CPC | generated (autorun disk) | 50 | 0.69 / 0.8 | 0.70 | 0.75 / 0.9 |

### Wave 6 status: C64 and Amiga (2026-11-07, branch `wave6/vice-puae`)

| System | Artifact (WASM) | Source | Notes |
| --- | --- | --- | --- |
| C64 | `vice_x64_recore_1` (3.03 MB; RetroArch 5.24 MB) | `rebitplay/vice-libretro` 7946cfa (raw-video-2) | .prg/.d64/.t64/M3U, keyboard, joystick port switch (VICE's own hotkey), disk control; 9/9 production states load (RZIP); room hand-off to `vice_x64_lockstep` and back |
| Amiga | `puae_recore_1` (18.4 MB; RetroArch 20.8 MB) | `libretro/libretro-uae` 6536174 + the reviewed x86_mouse fix (`puae_libretro_1`) | AROS or the player's Kickstart, ADF/M3U disk sets, mouse, keyboard, floppy write redirection and WHDLoad Files mode in `/saves`, `recore_saves_flush` |

Performance against production RetroArch (Chromium, real GPU, medians of 3 interleaved runs, 8 s
each; Recore runs in the Worker): C64 Scorpius from a production state 50.1 fps, core 0.73 ms avg /
0.8 ms p95, tick 0.72 ms, draw 0.05 ms, against RetroArch's 50.3 callbacks/s at 0.95 ms / 1.0 ms
(max 3 ms against 0.9 ms). Amiga (generated floppy, AROS boot) 50.0 fps, core 3.28 ms / 3.8 ms,
tick 2.88 ms, draw 0.09 ms, against 3.71 ms / 4.2 ms.

Quirks, as on production RetroArch:

- VICE paces itself with the frontend clock (`GET_PERF_INTERFACE` wall time), and its CIA
  time-of-day tick counter is not in its snapshot: replays from a state give the same RAM and
  picture only with the same clock. Saving a state runs the CPU to an instruction boundary (VICE
  serializes at a CPU trap). C64 games have no exportable in-game save.
- VICE's and PUAE's bundled libretro-common is used (no `GET_VFS_INTERFACE` in Recore); PUAE's copy
  prints every file open to stdout (dropped by the host).
- PUAE on AROS boots floppies only with a valid DOS boot block and file system; WHDLoad installs
  need the player's Kickstart. With a WHDLoad hard drive mounted, PUAE's `retro_deinit` never
  returns; the host terminates the Worker after half a second.
**MS-DOS (dosbox_pure): on Recore.** `dosbox_pure_recore_1` is production's exact core
(rebitplay/dosbox-pure dac2dda, its Makefile's own flags, wasm exceptions, threads), in the
`worker-mt` profile (architecture.md §5.1): DOSBox Pure runs DOS on a thread of its own, as on
production, so a single-threaded build was not pursued. Saves and states are Rebit's DOS bundles
(`rebit-dos.json`, `emulator.state`, `saves/<game>.pure.zip`), unchanged, and load both ways with
production RetroArch; every production state in the staff fixtures loads. Doom on the GPU, three
interleaved runs, medians (frames seen through the canvas's own stream): standing 59.5 fps
presented vs RetroArch's 54.0, walking (35 drawn fps) 59.4 vs 51.4; retro_run 2.7–3.1 ms average,
10.7 ms p95 (the wait for the DOS thread), DOSBox's own speed 100%. Like production it needs a
cross-origin isolated page (the web app; the app WebViews are not).

## Wave 7: retire RetroArch

When every system has passed the gate (or been retired): remove Nostalgist, the
RetroArch fork builds, the `retro_lockstep` runtime and the separate mGBA and melonDS
runtimes. (The unused Android native NDS plugin, `NdsLocalWirelessPlugin`, can go any
time; it is not part of this plan.) PSP and 3DS have no production use; they are retired
or stay on a frozen RetroArch build, decided then.

## Client track (runs from wave 0)

`rebit-client` gets one runtime-neutral console interface, so the UI stops caring which
runtime runs a game:

1. Widen `ConsoleRuntimeAdapter` (`src/console/lib/console-runtime-adapter.ts`) into the
   full console API (start, pause, reset, states, SRAM, volume, speed, cheats, input,
   screenshots, events), and move the call sites that reach into RetroArch (`fs()`,
   `module()`, `cmd*()`, config writes) onto it. Pure refactor, no behaviour change.
2. Add the `recore` kind; the play page picks the runtime per system behind the flag,
   with automatic fallback to Nostalgist on load errors.
3. Move RetroArch-only logic out of `use-emulator.ts` as each system migrates (config
   file, shader file renames, multitap remap, core symlinks, gamepad binds).

## Gate per system

A system switches only when all pass on the Recore artifact:

- [ ] Boots every supported content format; BIOS handling matches today
- [ ] Every input device the system uses works (keyboard, gamepad, touch, mouse)
- [ ] In-game saves round-trip with the RetroArch build, both directions
- [ ] Real user states load: RZIP, plain RASTATE, raw (before and after 2026-08-26)
- [ ] States made by Recore load in the RetroArch build (while the fallback exists),
      including emulator cores with determinism patches that add state data
- [ ] Every gamepad bind and hotkey RetroArch handled itself works through
      `controls-manager` (fast-forward, slow motion, quick save/load buttons, analog
      d-pad mode)
- [ ] Feature parity with today's RetroArch config: crop overscan, smooth or sharp
      scaling, VRR and hard sync behaviour, auto-load state, state thumbnails, shader
      next/previous/toggle, game focus and mouse grab, rewind if users can reach it
- [ ] RetroAchievements unlock in softcore and encore (where RA supports the system)
- [ ] Cheats, fast-forward (with the free/Pro limit), slow motion, pause, volume
- [ ] Shaders, screenshots, thumbnails, autosave, cloud saves
- [ ] Stream-room capture
- [ ] Every netplay mode the system supports, including determinism across browsers
- [ ] Desktop Chrome, Firefox, Safari; Android WebView; iOS WebView, all without
      SharedArrayBuffer (except dosbox_pure if it stays threaded)
- [ ] Download size, time to first frame and frame time no worse than RetroArch

## Rollout per system

1. Internal flag, staff only.
2. Opt-in setting ("New emulator"), with a one-click switch back.
3. Default for new sessions; RetroArch remains as automatic fallback on load error.
4. Remove the fallback after a release with no regression reports.
