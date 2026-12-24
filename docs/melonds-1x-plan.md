# Plan: an optimized melonDS 1.x core for Recore

Started 2026-11-09. Follows [melonds-1x-handover.md](melonds-1x-handover.md) (goal, repos, baseline,
rules). This file is the working plan; each phase ends with a measured result written here.

## Decisions

- **Source.** `rebitplay/melonDS`, new branch `feat/recore-1x` from upstream `497aa6cd`, checked out
  as a new worktree `~/Code/rebitplay/melonds-recore-1x` (same repository as `melonds-cross-rom`).
  The 0.9.3 branch `perf/wasm-speed` and the room branch `feat/nds-stream-host` are only read.
- **Frontend.** A new small (see Scope: product features later) libretro frontend for 1.x in the fork, `src/libretro/` (Recore's ABI is
  libretro-shaped, so Recore itself needs no new native code). It takes over from the 0.9.3
  frontend only what single player uses: the four options the client sets (`melonds_screen_layout`,
  `melonds_touch_mode`, `melonds_opengl_renderer`, `melonds_wfc_online`) plus BIOS/firmware choice,
  screen layouts, touch, mic (`rebit_mic.h`), `.sav` saves through `Platform::WriteNDSSave`,
  RASTATE states (1.x `Savestate`), Reset via `retro_game_info`, hidden-frame skip. WFC: 1.x has
  its own `net/Net_Slirp` + libslirp; the Rebit proxy socket layer (`rebit_wfc_sock.c`) is moved
  onto it instead of carrying a second libslirp.
- **Build.** A `Makefile.recore` in the fork that builds the 1.x core (interpreter only, no JIT,
  no DSi-only parts we can drop safely, single thread, `profile: st`) into one archive. During
  development a separate recipe `recipes/melonds-1x.json` (emulatorCore `melonds`, next build
  number when it ships) so `melonds.json` keeps building `melonds_recore_3` for A/B.
- **Measure.** Every step: `tools/bench-melonds.mjs` on all 15 states, alternating A/B runs, no game
  slower, same state hash (Pokémon: picture hash). Hashes change once at the 0.9.3 → 1.x switch
  (different emulator); from then on the plain 1.x build is the reference hash. Browser check on the
  real GPU with `e2e/recore-nds-perf.spec.ts` before a phase is called done.

## Phases

1. **Plain 1.x on Recore (correctness first).** Branch, Makefile, frontend, recipe;
   `tests/wasm/melonds.test.mjs` passes against the 1.x artifact (extended where 1.x behaves
   differently). Benchmark plain 1.x vs `melonds_recore_3`: expected slower, this is the honest
   starting point for 1.x.
2. **Port the known wins, one commit each, each measured.** From `feat/nds-stream-host`: generated
   ARM dispatch, per-CPU (ARM9/ARM7) handler specialization, NDS-only RAM bus fast paths, ARM7
   shared-WRAM fast fetch. From 0.9.3: hidden-frame skip, lazy 3D, double divide, `-O3 -flto
   -msimd128` link. Target: 1.x at least as fast as `melonds_recore_3` on every game.
3. **WebGL2 renderer on 1.x.** 1.x's GL path is GLSL 140 and now also draws 2D in GL
   (`GPU2D_OpenGL`); port the classic (non-compute) renderer to GLSL ES 3.00 / WebGL2, checking
   features WebGL2 lacks (texture buffers, some integer formats, `glReadPixels` formats). Picture
   compared against software render; browser timing on the real GPU.
4. **ARM9 JIT prototype (time-boxed ~1 week of work, then a go/no-go with numbers).** Basic
   blocks of ARM9 code compiled at runtime to WASM functions (batched into one module per many
   blocks to bound `WebAssembly.Module` cost), called through the function table, guest registers
   in linear memory, memory accesses through the existing fast helpers, cycle counts per block,
   invalidation on code writes (1.x's JIT already tracks this for x64/A64; reuse its block
   bookkeeping and the interpreter as fallback). Gate: MKDS race CPU share down by a large margin,
   bit-identical state hashes vs the interpreter. Then ARM7 and Thumb.
5. **Software 3D rasterizer**, if WebGL is not available everywhere we care about (phones'
   WebViews): profile-driven work on `RenderPolygonScanline` / `RenderPixel`.
6. **Report to the user with numbers.** Release questions (below) answered before any upload.

## Scope (user, 2026-11-09)

- **An experiment.** The goal is to prove melonDS on WASM can be made much faster. Nothing goes into
  rebit-client; only if 1.x ends up much faster does the user decide on bringing it in.
- **0.9.3 save states are dropped**, no compatibility work.
- **No threads** (`profile: mt`): mobile cannot run it and threads are scarce there. Single thread only.

So product features (WFC, mic, screen layouts, touch modes) wait until a release is decided;
the frontend first does only what the benchmark and tests need: ROM, BIOS/firmware, video, audio,
input and touch, states, `.sav`, reset, the hidden-frame flag.

**Benchmark states.** The production fixtures are 0.9.3 states (savestate major 9; 1.x is 14), so
they cannot load. New 1.x states are made once from the fixtures' battery saves with scripted
input to the same scenes (MKDS race and menu, Tetris, Platinum, SoulSilver, KH 358/2), kept
outside the repository in `/tmp/rt-fixtures/melonds-1x/`. 0.9.3 vs 1.x is compared on matching
scenes (checked by screenshot), 1.x vs 1.x by alternating A/B on the same states.

## Log

- 2026-11-09: plan written.
- 2026-11-09: branch `feat/recore-1x` (upstream `497aa6cd`) as worktree `~/Code/rebitplay/melonds-recore-1x`.
  Fresh `melonds_recore_3` run today: total 143.7 ms (MKDS race 12.31 / 11.93), ~11% above the
  handover's 128.8 ms on the same machine with load ~1. Absolute numbers drift between sessions;
  only alternating A/B runs in one session are compared.
- 2026-11-09: **Phase 1 done.** `recipes/melonds1x.json` → `melonds1x_recore_1` (fork `618cf564`): passes
  `tests/wasm/melonds.test.mjs` (`MELONDS_ARTIFACT=…`; the 0.9.3 production-state tests are skipped
  for 1.x). Benchmark scenes: 15 states, made for both cores from the battery saves with the same
  scripted input (MKDS title menu and two Figure-8 race points, Tetris menu and two Marathon points,
  Platinum Pokémon Center, its menu and walking, SoulSilver Violet City x3, KH 358/2 cutscene and
  tutorial x2), in `/tmp/rt-fixtures/melonds-{1x,093}/`. `tools/bench-melonds.mjs` runs them
  (`BENCH_SCENES=1` for 0.9.3). State hashes are stable run to run on both (1.x's RTC is emulated,
  so Pokémon is deterministic too). 2 alternating rounds, min per scene:

  | | `melonds_recore_3` (0.9.3 + Rebit) | plain 1.x |
  | --- | --- | --- |
  | Total, 15 scenes | 144.6 ms | 169.5 ms (+17%) |
  | MKDS race 1 / 2 | 13.05 / 12.83 | 15.09 / 14.23 |
  | Platinum (3) | ~9.2 | ~11.4 (+23%) |
  | SoulSilver (3) | ~12.4 | ~15.1 (+21%) |

  Plain 1.x is the honest starting point: 17% slower than today's core. Next: phase 2.
- 2026-11-09: **JIT, first working version** (fork `src/ARMJIT_WASM`, melonDS's JIT front end with a
  WebAssembly back end: each block is a small module in the function table). Native: data
  processing, branches, loads/stores with DTCM/main RAM/WRAM fast paths, block transfers; the
  rest calls interpreter handlers. All 15 scenes are reached from boot with the same input and
  boot screens match the interpreter; JIT runs are deterministic. Same artifact, 2 alternating
  rounds: interpreter 171.1 ms → JIT 120.7 ms total (-29%); Pokémon -37..-42%, MKDS race -16..-18%,
  KH -17..-22%. For reference `melonds_recore_3` (0.9.3 + Rebit) was 144.6 ms on these scenes.
- 2026-11-09: **WebGL2 renderer.** melonDS 1.x's GL renderer (2D and 3D on the GPU) runs on WebGL2
  (fork: `rebit/recore/rebit_gl.h`, GLSL ES conversion in `src/OpenGLSupport.cpp`, shader fixes).
  JIT: block transfers inline (-1.6%). Browser numbers, Chromium on this machine's GPU
  (`tools/bench-melonds-browser.mjs`, 600 frames, same scenes; 0.9.3 from its own scene states):

  | Total, 15 scenes | software | WebGL2 |
  | --- | --- | --- |
  | `melonds_recore_3` (production, 0.9.3) | 134.0 ms | 108.4 ms |
  | 1.x + JIT | 107.8 ms | **54.5 ms** |

  MKDS race 8.1 → 6.0 ms (GL vs GL), Platinum 7.6 → 3.5, SoulSilver 10.5 → 4.5, KH 6.8–7.4 → 3.9–5.2.
  Pictures match the software renderer on all 15 scenes. Open: phones (OES_draw_buffers_indexed
  is needed for per-buffer colour masks; display-capture readbacks), a GL error on a texParameter
  with no texture bound (harmless), upscaling.
- 2026-11-09: **Opt-in core `melondsjit`** (user's call): the 1.x core ships next to `melonds` as a
  per-player choice, `melonds` stays the default. Recipe `recipes/melondsjit.json` →
  `melondsjit_recore_1` (fork `e016568f`: software fallback without OES_draw_buffers_indexed, no
  presentation on fast-forward frames). rebit-client `c8a2d194`/`4ecbde4f` (artifact pin, WFC toggle
  and hybrid layouts hidden on melondsjit, e2e `recore-nds-jit.spec.ts` passes with Platinum on
  /play), Laravel `8e7ed0f2` (DS core list: "melonDS JIT (beta)", listed for everyone, not announced). Battery saves are shared
  (sram rows have no core name), states stay per core. Not yet released: R2 upload of the
  artifact, client push/OTA and Laravel deploy each wait for the user's go.
- 2026-11-27: **`melondsjit_recore_6`, the DS default** (fork `af435524`, review after player reports
  that the JIT core was slow, worse after long play). Fixes: a deleted JIT block releases its module
  and table slot (they were kept until 24,576 installs, then the whole cache recompiled at once),
  retired restore candidates capped at 4,096; savestate 14.1 keeps a DS's 4 MB of main RAM (19.5 →
  6.9 MB, 14.0 states still load, older cores reject 14.1) and the frontend serializes once per save
  (it ran three times): the save freeze halves; a GL state cache in `rebit_gl.h` cuts WebGL calls a
  frame by 35% (MKDS about 3,500 → 2,300), pixel-identical on MKDS and KH; cycles and the TCM layout
  in JIT locals; **automatic sync** (`melonds_sync_cycles=auto`): melonDS syncs the ARM9 and ARM7
  every 64 system cycles (about 17,000 slices a frame in MKDS); while frames take over 13.5 ms for
  2 s it relaxes to 128/256/512, back after 10 s under 7 ms; fast devices stay exact (same state
  hash). MKDS at 512 finishes its race with the same times; Platinum and KH show the same screens.
  4x CPU throttling (a mid phone): MKDS 44.9 → 48.5 fps. Measured and dropped: block chaining with
  WebAssembly tail calls (3% slower in V8: cross-instance tail calls), the module count (14,000 tiny
  modules are about 53 MB, not the problem). Tools: `tests/local/melondsjit-bench.mjs` (null
  renderer, emulation only, under 1% spread), `tests/local/melondsjit-soak.mjs` (hours of play).
  Next: the 3D path (GXFIFO DMA fast path, direct command execution, SIMD matrices, trivial-accept
  clipping), about 18% of a slow phone's frame.
- 2026-11-27: **`melondsjit_recore_7`** (fork `bcde5934`): a fast path for geometry DMA from main RAM into
  the GXFIFO (same burst timings, read and FIFO write, without per-word region lookups and dispatch):
  MKDS emulation -4.7%, bit-identical; 4x throttle MKDS 48.0 → 49.2 fps. Measured flat and dropped:
  SIMD matrix/vertex maths (bit-exact with i64x2.extmul) and trivial-accept clipping. The client
  compresses save states in a Worker (rebit-client state-compress.ts): an autosave costs a mid phone
  0-9 game frames, not 20-32.
- 2026-11-27: **`melondsjit_recore_8`** (fork `aed33806` + `8f9c4b24`): native multiplies (MUL/MLA and
  the long forms, Thumb MUL), MRS/MSR CPSR (the interpreter only for a mode switch), CLZ and the
  ignored CP15 cache operations (interpreter fallbacks a frame: MKDS 8,558 → 2,107, Platinum 8,888 →
  5,509); timers only count when one can overflow and the scheduler keeps its next event time
  (bit-identical states); the JIT's register branches skip the pipeline refill the JIT never reads
  (on the ARM7 two full bus reads; bit-identical); idle loops may load from RAM again, checked at
  runtime so hardware polling (the microphone's SPI loop) still runs (Platinum's ARM7 spent 70% of
  its dispatches waiting on its stack); a block is interpreted its first 4 runs before its
  WebAssembly module compiles (44% of Platinum's blocks run once; worst boot frame 84 → 59-76 ms,
  MKDS's compile burst after a state load 258 → 130 ms). Emulation (null renderer) against build 7:
  Platinum -11% at sync 64 and -17% at 256 (what a slow device runs), MKDS -6% and -9%; 4x CPU
  throttle in Chromium, MKDS 50.3 → 51.8 fps (auto sync already at 512 there, the geometry engine and
  rendering are the rest). 15-minute soaks flat (no compile growth, heap 12-19 MB). Measured flat: per-block dispatch (~7 ns), PU
  region updates (boot only). Next: flags in locals across instructions, the geometry engine (~17%
  of MKDS in the browser), an inline fast path for BX/POP pc.
- 2026-11-27: **`melondsjit_recore_9`** (fork `ce05f2ba`, build 8 never shipped): what interrupts cost.
  Platinum interpreted ~6,000 instructions a frame, nearly all in its IRQ path. Register branches
  (BX, POP {pc}, LDM pc) run inline without a call when the mode stays (bit-identical); ALU writes to
  the PC (SUBS pc, lr, #4; MOVS pc, lr) and LDR pc compile; the SDK's thread context save and load
  (LDM/STM with the S bit) go through one helper with the interpreter's mode switches; conditional
  register jumps compile with the registers flushed before the condition, a conditional LDM pc with
  the interpreter's runtime cycles (the front end's DataCycles can come from a run that skipped
  it: a general JIT inexactness for conditional loads, left as melonDS has it). Main RAM and
  screens identical to build 8 at every checkpoint. Platinum -10%, MKDS -2% on top of build 8.
  Left: MSR mode switches (UpdateMode either way), MRS/MSR SPSR, the MCR wait for interrupt.
- 2026-11-28: **`melondsjit_recore_10`** (fork `ecb1696a`): the Android app on the GPU. Chromium
  offers `OES_draw_buffers_indexed` only with its passthrough command decoder; Android's WebView runs
  the validating one, so every build so far rendered in software there (the app at about twice
  Chrome's frame cost on the same phone; confirmed on a Galaxy S24 in Telegram's WebView). Without
  the extension the renderer now uses **split targets**: what it masked apart inside one attachment
  with `glColorMaski` lives in attachments of their own, picked per pass with `glDrawBuffers` (3D:
  the fog flag in an R8 texture at attachment 2; 2D sprites: the OBJ window flag in a third layer;
  buffer 0's mask is the context's `glColorMask`). With the extension the calls are as before;
  `melonds_gl_targets=split` forces the new path for tests. The validating decoder also refuses a
  draw that samples a texture attached anywhere on the draw framebuffer, whatever the masks, which
  the split respects. The 3D final pass (edge marking, fog) sampled the depth and attribute textures
  of the framebuffer it drew into: WebGL refused it as a feedback loop in Chrome too, so **fog never
  drew on WebGL**; it draws into a colour-only framebuffer now (both paths). Under split targets the
  core asks for a GL error after frame 1 (before it is shown), 60, 600 and every 3600 and hands
  over to the software renderer until the next load if there is one. JIT blocks push the CPU's
  address as a constant and declare their memory's current size (V8 without a trap handler, as on
  Android, emitted two checks per access for a minimum of 0).
  Proof: frames identical to build 9 on the GPU with the extension, with it hidden and with the
  option, every frame on the GPU and no GL error with every call checked (MKDS race, Platinum and
  Kingdom Hearts boots); fog, edge marking, the clear bitmap, the OBJ window and sprite mosaic
  forced by a test build give identical frames on both paths; main RAM and screens identical to
  build 9 at every checkpoint, its states load. In an Android 16 emulator's WebView 133 (no
  extension, SwiftShader) build 9 draws 0 frames on the GPU, build 10 all of them, error-free, with
  desktop's frames. Emulation only, V8 with `--wasm-enforce-bounds-checks`: MKDS 5.25 → 4.70 ms,
  Platinum 3.54 → 3.11 ms, Kingdom Hearts 1.13 → 1.05 ms a frame (desktop V8 unchanged); split
  targets cost nothing measurable against indexed masks in Chromium (MKDS 5.04 and 5.10 ms a frame).
  Left: a display capture whose source B is another bank of the capture texture is a feedback loop
  for the validating decoder (the GL error check then falls back to software); no phone GPU driver
  has run split targets yet (the emulator's WebView is SwiftShader).

- 2026-12-12: **`melondsjit_recore_15`** (fork `725421e1`, measured against build 14). Keep at most 4,096 compiled exports
  (each with at most 2 KiB of copied module bytes) across JIT resets. Still regenerate guest blocks
  and check every byte and imported function before reuse. Cache the two render-mode uniform
  locations at link time and skip redundant mode writes within a scene chunk.
  Chromium WebGL2, `BENCH_GAMES=14136,180 BENCH_STATES=walk,city BENCH_THROTTLE=4 BENCH_RELOADS=3`
  with `tools/bench-melonds-browser.mjs <artifact.js> 300 gl`: median worst frame in the first
  120 frames after repeat loads (not including deserialization) fell from 118.7 to 79.7 ms in
  Platinum and 177.7 to 115.6 ms in SoulSilver. Steady means were flat (12.17 → 12.33 and
  15.05 → 14.80 ms). Cold worst frames in this run were worse (344 → 373 and 474 → 496 ms);
  repeat cold measurements and test on hardware before promoting. Final pictures matched at
  both 1× and 4×. `BENCH_RELOAD=1 OPTS=melonds_sync_cycles=64` on the local JIT bench checks
  main RAM across replays; whole-state hashes varied across successive SoulSilver reloads even
  on the baseline. The final state hashes after the same input sequence matched across builds
  on Platinum, SoulSilver, Mario Kart DS and Kingdom Hearts.

- 2026-12-12: **Local follow-up to build 15.** Rebuild ARM9 page timings once after all protection
  regions are applied, sharing work across four pages only if their cache bits match. Compute live
  flags in one backward pass on actual JIT compilation, reuse the type section, inline ITCM reads
  and fold memory bases into wasm offsets. Drop the unused polygon edge stream (edge marking uses
  a fullscreen shader). An ADPCM lookup table tested flat in both Pokémon games and was removed.
  WebGL2 Chromium, 4× CPU throttling, same settings as above but 420 frames, build 15 / dev / dev / 15:
  median deserialization across six reloads per game was 73.3 → 58.2 ms for Platinum and 71.2 →
  58.5 ms for SoulSilver (two dev SoulSilver loads still took 79–80 ms). Median worst post-load
  frame was 80.3 → 75.8 and 116.1 → 110.5 ms. Steady means 12.21 → 12.00 and 14.75 → 14.73 ms;
  SoulSilver P95 21.5 → 21.7 ms, no sustained improvement there. Not a phone measurement.
  Separately, `BENCH_INDEX_STATS=1` over 240 frames: 360 → 120 element-buffer calls for each game,
  uploads 1,978,320 → 825,840 bytes and 920,400 → 390,960 bytes. Nine split-target scene images
  matched. `BENCH_VERIFY=1 BENCH_RELOAD=1 OPTS=melonds_sync_cycles=64` on the JIT bench matched
  SHA-256 of final RAM, audio stream and final save against build 15 on all four workloads.

- 2026-12-12: **Sustained FPS follow-up, local.** Counting guest blocks in SoulSilver city showed
  roughly 5,000 executions per frame of the ARM9 cartridge polling loop. Keep the real cartridge
  and geometry handlers but reach them directly for these DS word accesses, after checking TCM.
  For profiled I/O the JIT omits RAM fast paths; the helper still decodes the runtime address.
  Simple conditions and single-register transfers emit fewer operations. The scheduler finds the
  next deadline during event dispatch, in the original order, with the normal rescan on cancellation.
  No change to frame skipping, sync intervals or clock rates. Compacting wasm locals and bypassing
  the geometry register handler didn't pay off and were dropped.

  Both 2D engines were binding their sprite texture on every scanline even with no upload. Bind only
  on the first dirty range, skip per-layer dirty checks on clean lines, and check exactly the 16
  extended palettes in a slot. `BENCH_GL_STATS=1 BENCH_SYNC=64` over 120 frames: 384 fewer binds
  **per frame** in all three scenes (Platinum 452 → 68, SoulSilver 431 → 47, Volt White 2 485 → 101,
  rounded). Measure throughput separately with counters off. The final images of 18 split-target
  scenes matched build 15. Headless two-player trades and battles passed on all three Pokémon games.

  Chromium WebGL2, `BENCH_THROTTLE=5`, default automatic sync, 120 warmup frames and 480 measured
  per scene, dev / build 15 / build 15 / dev. Uncapped throughput (1000 / mean frame ms):
  Platinum walk 67.3 → 72.9 fps, SoulSilver city 53.0 → 55.9, Volt White 2 field 40.9 → 43.2.
  Platinum frames over 16.67 ms fell from 67 to 21 out of 960. SoulSilver still exceeded that
  budget about half the time, Volt White 2 every frame. This is CPU throttling, not Android hardware.

  State compatibility: the geometry FIFO stores a 32-bit parameter and an 8-bit command in a
  64-bit union. Its three unused bytes used to contain stack data; initialize new entries to zero.
  Old saves still load. In local runs against build 15 on the three Pokémon games, MKDS and KH
  (360 frames at sync 64; 300 at 512), all software frames, PCM streams and main RAM checkpoints
  matched. Every differing state byte was verified to be unused FIFO padding, zero on the new build.

- 2026-12-12: **Idle slices and texture alpha, local follow-up to `0584c3a8`.** When both DS CPUs
  are halted, advance to the next event only if neither CPU can wake first. Keep normal slices for
  pending interrupts, DMA, busy geometry or earlier timer deadlines. The generated test cartridge
  counts ARM7 timer interrupts while ARM9 waits for VBlank, including across a state restore.

  For A3I5/A5I3 textures, cache whether the decoded alpha values can ever reach the opaque and
  translucent shader passes. Only skip a pass that discards every fragment, without moving polygons
  across one another. `BENCH_GL_STATS=1 BENCH_VIDEO_HASH=1 BENCH_SYNC=64` over 120 frames: SoulSilver
  city 9,355 → 5,395 indexed draws, Volt White 2 field 16,120 → 13,000, Platinum walk unchanged
  at 8,280. The frame sequence hashes and final pictures matched the checkpoint in all 18 scenes
  with both indexed masks and split targets (`BENCH_NO_DBI=1`). Do not measure FPS with readback on.

  Separate Chromium WebGL2 runs: two instances on one page, 240 warmup frames each, 12 pairs of
  120 frames reversing order each pair. Mean renderer main-thread CPU ms/frame (CDP ThreadTime,
  not wall time or displayed FPS), checkpoint → candidate:

  | Scene | Sync 64 | Sync 512 |
  | --- | ---: | ---: |
  | Platinum walk | 2.679 → 2.562 | 2.530 → 2.478 |
  | SoulSilver city | 3.394 → 3.329 | 3.095 → 3.023 |
  | Volt White 2 field | 4.238 → 4.253 | 4.011 → 3.978 |

  Volt White 2 is effectively flat despite the draw reduction. The 5× automatic-sync rerun was
  inconclusive: concurrent encoding and CPU-heavy jobs overlapped the timings. SoulSilver city
  ranged from 34.0 to 53.5 uncapped fps on this candidate versus 53.5 to 54.4 at the checkpoint.
  Recheck on an idle machine before release; the CPU savings above are not a sustained FPS claim.

  Dropped a JIT self-loop experiment and an extra state cache that duplicated the WebGL shim.
  At sync 64 and 512, the same five games matched build 15 for software video, audio and RAM over
  300 frames; only unused FIFO padding differed in the saves. Local two-player trade and battle
  simulations passed for all three Pokémon games.

- 2026-12-12: **Guarded JIT memory paths, dispatch and exact math, local vs `8efbdca8`.** In
  Chromium CPU samples at sync 512 the generated blocks accounted for about 27–33% of the three
  Pokémon scenes. `GPU3D::Run` took 4–5% and `SubmitPolygon` 2–4%. These are CPU self samples,
  not GPU time. `BENCH_PROFILE=1` saves a `.cpuprofile` per scene after warmup. For symbols add
  `--profiling-funcs` at link time in a local recipe; compile the WASM JIT with
  `-DREBIT_JIT_BLOCK_NAMES` to identify individual guest blocks. Keep profiling off for timings.

  Compiled blocks return their remaining cycles to the dispatcher, still flushing before helpers.
  Dispatch indexes the live DS code tables and resolves dynamic mappings separately. ARM9 loads,
  stores and block transfers emit a guard for the observed region, not a copy for every mapping.
  On a miss, page crossing or potential code write the core uses the original bus helpers.
  In paired CPU-only runs (512 cycles, 1,920 frames each), bytes passed to `WebAssembly.Module`
  fell 15% in Platinum, 18% in SoulSilver, 14% in Volt White 2 and 19% in MKDS. These are code
  bytes submitted for compilation, not process memory or the downloaded artifact size.

  Thread switches can restore the user bank from a single RAM page and transfer complete math
  register groups at one timestamp. Integer square root corrects the floating-point estimate with
  exact integer squares. Projection shares the high-resolution quotient only when the DS divider
  does not truncate W and the intermediates fit. No emulated delays or rendering settings changed.

  Chromium WebGL2, 5× CPU throttle, automatic sync, candidate / checkpoint / checkpoint / candidate,
  120 warmup + 480 measured frames each. Uncapped fps from mean frame time, not device FPS:

  | Scene | Checkpoint → candidate | Mean of run p95s (ms) | Frames over 16.67 ms / 960 |
  | --- | ---: | ---: | ---: |
  | Platinum walk | 73.05 → 77.97 | 15.70 → 14.60 | 12 → 3 |
  | SoulSilver city | 56.90 → 60.24 | 26.70 → 25.55 | 480 → 481 |
  | Volt White 2 field | 43.59 → 46.40 | 27.00 → 25.35 | 960 → 960 |

  Both WebGL paths matched the checkpoint across 18 scenes × 120 frames each at sync 64.
  Software video, PCM, sampled RAM and final raw states matched byte-for-byte on all three Pokémon
  games, MKDS and Kingdom Hearts over 300 frames at both 64 and 512. The generated cartridge checks
  math-register transfers, user-bank restore, page crossings and RAM-to-I/O changes at hot sites.
  All six local two-player World simulations (trade and battle on each Pokémon game) passed.

- 2026-12-12: **Build 17 vs build 16, slow-device simulation.** Isolate drawing from presentation
  before considering lower quality. In `tools/bench-melonds-browser.mjs` use `360 gl,gl-hidden,no-render`
  and then reverse the order, `BENCH_NO_DBI=1 BENCH_THROTTLE=5 BENCH_SYNC=512`. Mean ms/frame:

  | Scene | WebGL | No presentation | Null renderer |
  | --- | ---: | ---: | ---: |
  | Platinum walk | 12.18 | 12.32 | 10.21 |
  | SoulSilver city | 16.44 | 16.43 | 14.29 |
  | Volt White 2 field | 21.56 | 21.45 | 18.81 |

  Suppressing only the final blit makes little difference. Even the diagnostic null renderer,
  which cannot reproduce DS display capture, is over 16.67 ms in Volt White 2. Keep native
  resolution and all frames. Skip repeated VRAM mapping checks until a write or remap, upload only
  the affected texture rows and reuse unchanged palette data. In the Volt White 2 field with
  `BENCH_WALK=1 BENCH_SYNC=512 BENCH_GL_STATS=1`, palette uploads over 360 frames went from
  18,247,680 to 23,552 bytes. These are 2D palette bytes, not all graphics traffic.

  The JIT records local reads and writes, emits only needed register loads in its prologue, and
  avoids flushing zero cycles. The backward flag pass also computes the remaining register set:
  no need to rank eviction candidates when all 16 guest registers fit. The generated module bytes
  dropped by about 4–5% on the Pokémon scenes; the register pass alone emitted identical modules.

  With automatic sync, split targets and no instrumentation, candidate / build 16 / build 16 /
  candidate in Chromium at 5× CPU throttling, 120 warmup and 480 timed frames per run:

  | Scene | Uncapped fps | Mean of run p95s (ms) | Frames over 16.67 ms / 960 |
  | --- | ---: | ---: | ---: |
  | Platinum walk | 78.19 → 82.82 | 14.50 → 13.90 | 3 → 1 |
  | SoulSilver city | 59.92 → 62.48 | 25.65 → 24.65 | 482 → 480 |
  | Volt White 2 field | 45.86 → 48.11 | 25.70 → 24.50 | 960 → 958 |

  This exercises the Android-compatible WebGL path, not a phone GPU or Android WebView. Check real
  devices before making performance claims. At sync 64, 18 scenes × 120 frames matched on each
  WebGL path. At sync 512, another 7 scenes × 360 frames with directional input matched on split
  targets. All 6,840 frames matched build 16. Software video, PCM, RAM samples and final raw
  states matched over 360 frames in five games at both sync settings. Local World trades and
  battles passed on the three Pokémon games. One SoulSilver replay needed a B press before walking:
  the scripted A presses opened the meeting menu again after the battle on both build 16 and the
  candidate. Waiting for the text and dismissing the menu restored movement on both players.

- 2026-12-12: **Build 18 vs build 17: CPU, geometry and audio.** Profiled game-independent
  changes on six titles; there are no ROM checks, per-game code addresses or saved profiles in
  the core. `BENCH_PROFILE=1 BENCH_NO_DBI=1 BENCH_WALK=1 BENCH_SYNC=512` in Chromium, 840 frames
  per scene, with function and JIT block names. The generated ARM9 and ARM7 blocks together took
  about 19–35% of self samples; geometry ranged from 1% in Tetris DS to 26% in Kingdom Hearts.
  A second build keeping the CPU execution loops separate attributed 12–24% to those loops,
  including dispatch. Nothing here justifies changing the DS clocks or synchronization interval.

  The ARM9 now passes the length of the uninterrupted main RAM range as the generated block's
  existing i32 parameter (the CPU pointer was already embedded). Recompute it when either TCM
  mapping changes and reload it after a CP15 write inside a block. Higher mirrors fall back to the
  bus. Store invalidation and block-transfer page guards still apply. A generated cartridge moves
  DTCM over and away from hot scalar and block accesses, including after a state restore.
  Register jumps fetch the aligned word, then the next word except for a low-half Thumb target.
  Disabled audio channels bypass the sample format handlers; enabled channels still advance even
  when silent. The SIMD clip check tests all three coordinates against ±W at once. It only skips
  the six clipping passes for faces fully inside the volume, including the same color rounding.

  Rejected reusing whole polygons in the destination geometry bank. It helped a static Kingdom
  Hearts scene, but rarely matched while moving and added overhead to other games. Also rejected
  synchronous Wasm block grouping: 78–118 ms setup stalls even without CPU throttling. Moving
  all ARM9 register jumps to a shared helper cut generated bytes but slowed common gameplay.

  Verification against build 17: 11 applicable core tests, plus the DTCM and math tests with the
  interpreter. At sync 64 and 512, 360 frames per game with directional input matched for software
  video, PCM, RAM samples and raw final states in all six games. Against the verified build 17
  candidate, all 6,840 WebGL frames matched (18 scenes × 120 on each path, then 7 × 360 with
  movement on split targets). A separate local differential test compared 120,000 generated polygons
  with the original clipper, including 85,714 eligible for the fast path. Local two-player trades
  and battles passed in all three Pokémon games.

  Paired local Chromium test: two instances, 5× CPU throttle, split WebGL, automatic sync, 360
  warmup frames per instance, alternating up/down every 120 frames. Twelve pairs of 60 frames,
  reversing order each pair, finishing GL at chunk boundaries. A separate process was using a CPU
  core during this run. Treat these as directional **within-run** comparisons, not phone FPS or
  comparisons to the earlier stationary scenes. Auto sync settled at 512 on both versions except
  Tetris (64 on both) and Platinum (512 on build 17, 256 on the candidate).

  | Scene | Build 17 → candidate, uncapped fps | Change | Faster pairs |
  | --- | ---: | ---: | ---: |
  | Mario Kart DS race | 47.11 → 48.35 | +2.62% | 12/12 |
  | Tetris DS game | 143.16 → 147.97 | +3.35% | 12/12 |
  | Kingdom Hearts tutorial | 68.12 → 71.35 | +4.73% | 12/12 |
  | Platinum walk | 71.63 → 72.25 | +0.87% | 12/12 |
  | SoulSilver city | 48.10 → 48.26 | +0.33% | 9/12 |
  | Volt White 2 field | 42.43 → 43.47 | +2.46% | 12/12 |

  The geometric mean of the six throughput ratios was 1.024. Volt White 2 still exceeded 16.67 ms
  on all 720 measured frames. No physical Android device was attached.

- 2026-12-14: **Build 19: the Wasm JIT stays under the browser's module limit.** A player saw
  `WASM JIT: install failed with 13510 live blocks` and a black, frozen page in Firefox (Boundless
  Black 2). Firefox refuses a new WebAssembly module after 16,349 per process whatever its size
  (64 KB of code memory each, 1 GiB); Chromium took 60,000. The budget is shared with Firefox's
  own JavaScript JIT, so filling it can throw "out of memory" from plain page code and stop the
  frame loop. Build 18 held live blocks plus up to 4,096 cached exports and only reset at 24,576
  live blocks, so a long session hit the wall. Most cached exports are live blocks' own modules
  (3,092 live + 2,900 cached = 3,116 distinct), so the count is now exact (`refs`, per module).
  Cached exports give way first; Firefox starts at a limit of 12,000 (room for garbage, which
  counts until a GC, and its JIT); any refusal drops the cache, retries, and sets the limit to 75%
  of what was held. Keeping the cap just under the wall was worse (a full GC per new block: 7 fps
  vs 18 in the squeezed test). Firefox A/B on a player's Boundless 1.1.0 state with ~3,000 modules
  left: build 18 failed at 9,085 live + 4,096 cached (1.1 s stall, full reset); the candidate
  refused once, kept its blocks, settled at 4,755 and ran 24.6 vs 24.9 fps, worst stall 440 vs
  1,069 ms. Chromium and Node keep no limit.

- 2026-12-15: **Build 20: one copy of the ROM.** Recore keeps the content buffer for the session and
  melonDS's cartridge copied it, so a 512 MB ROM (Boundless) needed 1,088 MB of Wasm memory. An AYN
  Thor (Android WebView Chrome 109, 8 and 16 GB devices) refused that at load: Harbor #1130
  (`Aborted()` in `retro_load_game`) and #748 (`recore_alloc` of the ROM failed). Recore now hands
  the buffer over (`recore_core_take_content`, weak in the fork, so other builds keep copying), and
  the cartridge owns it: 612 MB after load with the same Boundless Black 2 ROM. melonDS still pads a
  ROM that is not a power of two, briefly holding both sizes. Content readers after load
  (RetroAchievements) see no data, which is fine while DS has no achievements.

- 2026-12-24: **Build 21: a game that runs off its own code no longer stops the core.** Two players hit
  `Assertion failed` in `ARMJIT::CompileBlock` nine times (Harbor #1687, a cheat; #2266, Platinum). Compiled
  blocks never ask the ARM9's protection unit, but the front end's interpreted passes did: an abort there
  switched the CPU to abort mode, lost its jump to the handler (the pass goes on with its own PC) and left the
  game derailed, and the next static branch failed `r15 == cpu->R[15]`. In JIT mode those passes now reach the
  bus as the blocks do; the interpreter still raises every abort. Code in memory that cannot be tracked
  (`translatedAddr >> 27`) and branches that land elsewhere (a prefetch abort) run as an interpreted pass and
  do not become a block. Generated garbage programs with the protection unit on (`ndsGarbageRom`,
  `GARBAGE_SEEDS=1-500` runs a range): build 20 stopped in 82 of 442, the candidate in 0 of 407. Against build
  20, video, sound, RAM samples and final states matched over 1,200-1,500 frames: Platinum from a boot and two
  states and Boundless Black 2, at sync 64 and 512, and Platinum on the interpreter; frame cost unchanged.
