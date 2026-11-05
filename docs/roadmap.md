# Roadmap

Every wave ships behind a per-system flag with RetroArch as the fallback.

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

The ABI stays `recore-abi-0` (unstable, may change freely) through wave 0.

Exit: fceumm plays in rebit-client behind a flag on desktop, Android and iOS.

## Wave 1: NES, SNES, Genesis/SMS/GG

- Single player on Recore.
- Lockstep, rollback, spectator and replays move from `retro-lockstep-8` to Recore
  artifacts (new netplay identity, all four repositories together).
- One binary per emulator core from here on.
- Before it starts: the snes9x and Genesis Plus GX licence review
  ([architecture.md §21](architecture.md#21-licensing)).
- **Freeze `recore-abi-1`** at the end of wave 1, once NES and SNES run single player and
  netplay on it.

## Wave 2: GB/GBC, GBA, Atari

Audit sameboy, mgba, gpsp first. Analog for paddles. Audio buffer status.

## Wave 3: C64, ZX Spectrum, Amstrad CPC, Amiga

Keyboard, mouse with Pointer Lock, disk control, VFS, real paths, save zips, LED.
C64 lockstep moves with the `vice-trailer` extension.

## Wave 4: PS1, MS-DOS

Multi-disc, BIOS, rumble, no-game boot. First try a single-threaded dosbox_pure build;
`worker-mt` is added only if that is not good enough, and only where the page is
cross-origin isolated.

## Wave 5: NDS, N64, links

Starts with the hardware-rendering context-sharing spike
([architecture.md §6.4](architecture.md#64-hardware-rendering-wave-5)), mupen64plus first.
Then WebGL2 hardware rendering, `multi`, `link-mgba`, `wireless-melonds`, `mic`. GB/GBA
link cable, GBA link rollback and all NDS modes move to Recore. NDS rollback runs without
SharedArrayBuffer, so it works on phones too (today it needs cross-origin isolation). RA turned on for NDS and N64
where the emulator cores allow.

## Wave 6: retire RetroArch

When every system has passed the gate: remove Nostalgist, the RetroArch fork builds, the
`retro_lockstep` runtime and the separate mGBA and melonDS runtimes. (The unused Android
native NDS plugin, `NdsLocalWirelessPlugin`, can go any time; it is not part of this
plan.) PSP and 3DS either
move or stay on a frozen RetroArch build, decided then.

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
