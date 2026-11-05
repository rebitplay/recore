# Vision

## In one sentence

One lean, fast libretro frontend built for Rebit, so every game on every system runs on the
same runtime whether you play alone, with friends, over a link cable or as a spectator.

Rebit stops depending on RetroArch's WASM build and owns everything around the emulator
cores, so it can fix and optimize every part itself. Recore is **WASM and web technology
only**: it runs in browsers and in the Android and iOS apps' WebViews.

## Why

Rebit uses a small part of RetroArch and pays for all of it.

- **Too many runtimes.** About seven today:
  - RetroArch + Nostalgist: normal play and stream rooms.
  - `retro_lockstep`: lockstep and rollback for NES, SNES, Genesis/SMS/GG, C64.
  - `mgba_dual` / `mgba_gb_link`: link cable.
  - `mgba_link_rollback`: GBA link rollback.
  - Four melonDS dual builds with slightly different APIs: parallel, cooperative,
    rollback/deterministic, Download Play.
- **Two binaries per netplay emulator core.** The same source is built into RetroArch and
  into `retro_lockstep`, and every netplay session converts states between them
  (`wrapRastateMemoryBlock` / `unwrapRastateMemoryBlock`).
- **Weight.** RetroArch adds about 3 MB per emulator core (uncompressed; the goal below
  is measured on the compressed download):

  | Emulator core | With RetroArch | Without (`retro_lockstep`) |
  | --- | --- | --- |
  | fceumm | 4,011,265 bytes | 947,115 bytes |
  | genesis_plus_gx | 5,413,514 bytes | 3,095,255 bytes |

- **Indirect input.** Rebit buttons become synthetic keyboard events that RetroArch maps
  back to buttons through keyboard binds. There is no real analog, mouse, rumble or
  separate local players.
- **Fork upkeep.** In-memory save states, raw video capture, render size and the
  microphone all needed RetroArch patches. melonDS is built on upstream RetroArch and
  lacks them.
- **Workarounds.** RetroAchievements unlocks are detected by patching `XMLHttpRequest`;
  the RA password is stored in settings and sent to the client; the Emscripten version is
  pinned to 3.1.74 because the loader (Nostalgist, now owned by Rebit in
  `rebit-client/src/console/runtime/nostalgist/`) patches Emscripten's generated JS by
  string replacement.
- **Identities copied by hand** across four repositories (`retro-lockstep-8`,
  `gba-link-rollback-13`, `mgba-multiplayer-6`, NDS identities three times).

## What Recore is

- A **libretro frontend**: it implements the frontend side of `libretro.h`
  (environment, video, audio, input callbacks) and links one emulator core statically.
- A **thin C layer** that runs the emulator core and exposes its data through a small,
  versioned ABI (`recore_*`).
- A **TypeScript host** that does everything else: video (WebGL2), audio (AudioWorklet),
  input, frame pacing, files, saves, states, achievements, capture.
- **The same artifact for every mode**: normal play, lockstep, rollback, spectator,
  replays, stream rooms, link cable, local wireless.

## What Recore is not

- Not a RetroArch port or fork. It learns from RetroArch; it does not copy it.
- Not a general frontend for other projects. It serves Rebit's systems and features.
- No native runtimes. Nothing is written in Kotlin, Java or Swift for emulation; the apps
  run the same WASM as the web. (The unused Android native NDS plugin is removed.)
- No menu, config files, hotkeys, playlists, updater, lobby, overlays or RetroArch netplay.
  Rebit's React UI and netplay own those.
- Not a new emulator API. Emulator cores remain libretro cores (see
  [ADR 0001](decisions/0001-keep-libretro.md)).

## Goals

Targets to confirm during the wave 0 spike.

| Goal | Target |
| --- | --- |
| Download size, software emulator cores | At least 50% smaller than the RetroArch artifact, compressed (as served) |
| Time to first frame (files cached) | Under 300 ms after WASM compile |
| Host overhead per frame | Under 1 ms on a mid-range Android phone |
| Smoothness | No dropped frames caused by the host at 60 Hz, 120 Hz and odd refresh rates |
| Audio | No underruns over 10 minutes; latency 40–60 ms |
| Runtimes | One per emulator core (multi-console extension for link cable and wireless) |
| Compatibility | Old user save states and in-game saves keep working |
| Netplay | Same binary as single player; deterministic hashes across Chrome, Firefox, Safari |

## Principles

1. **Thin C, rich host.** C runs the emulator core and exposes data. No drivers, menus,
   config files or hotkeys in C.
2. **One artifact per emulator core, every mode.** No second build for netplay, no state
   handoff between runtimes.
3. **Worker first.** Emulation runs off the main thread so React and the page never cause
   stutter.
4. **Zero-copy where possible.** Input, video and audio are read and written directly in
   WASM memory; no per-call crossing between JS and WASM in the hot path.
5. **Several consoles = several instances,** or the multi-console extension for emulator
   cores built for it. Link cable and wireless become transports between consoles.
6. **Declared capabilities.** The base ABI is the same for every emulator core; special
   features are extensions that an artifact reports.
7. **Stable formats.** States stay RetroArch-compatible (`RASTATE`); SRAM stays raw.
8. **Reproducible, verified artifacts.** Every artifact has a manifest with source
   commits, toolchain, flags, sizes and SHA-256; the client verifies before running it.
9. **Gradual migration.** System by system, behind a flag, with RetroArch as the fallback
   until the gate passes.
10. **Web only, single-threaded by default.** Everything is WASM and web APIs. Emulator
    cores run single-threaded; SharedArrayBuffer and cross-origin isolation are
    optimizations, never requirements. DOSBox Pure, the only threaded emulator core, is
    the one exception.

## End state

- `rebit-client` has one emulator runtime: Recore. Nostalgist, the RetroArch fork and
  the separate lockstep, link cable and NDS runtimes are retired.
- Each emulator core is one artifact under `cores/recore/`, described by one manifest.
- Laravel, Signal and the client read one identity (`recore-abi-<n>` plus the
  artifact hash) instead of hand-copied constants.
- New features (real analog, mouse, rumble, local multiplayer, rewind, RA hardcore once
  approved) are added once and work in every mode.
