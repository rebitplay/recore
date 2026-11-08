# Handover: an optimized melonDS 1.x WebAssembly core for Rebit, via Recore

Written 2026-11-09 by the previous session for the next one. The user decided to start fresh
from melonDS 1.x and do the hard part. Read this whole file before starting.

## Goal

Build the fastest correct melonDS for the web, as a Recore artifact (`melonds_recore_N`), on
**upstream melonDS 1.x** (our fork, `rebitplay/melonDS`), replacing today's single-player core,
which is libretro melonDS **0.9.3**. Later the same base also serves the NDS rooms (stream host),
so every optimization is written once.

"Hard part" means the big levers, not more micro-tweaks:

1. **ARM→WASM JIT** for the ARM9 (then ARM7 and Thumb): the CPU interpreter is 34–49% of every
   frame and is already tight (see "What was tried").
2. **Rendering**: software 3D is ~31% of a Mario Kart DS race frame; GPU (WebGL2) 3D or a much
   faster software rasterizer; the 2D renderer is ~14–15%.
3. **Keep every feature single player has today** (below), on 1.x.

Expect weeks, not days. Work in measured steps; ship nothing without the user's go.

## Where things are

| What | Where |
| --- | --- |
| Recore (frontend, ABI, build) | `~/Code/rebitplay/recore` (branch `main`). `README.md`, `docs/architecture.md`, `docs/abi.md`, `docs/systems.md`, `docs/vision.md` |
| melonDS recipe | `recore/recipes/melonds.json` (+ `melonds.mk`); built by `node tools/build.mjs recipes/melonds.json` (needs `source ~/Code/emsdk/emsdk_env.sh`, Emscripten 3.1.74) into `build/out/` |
| melonDS tests | `recore/tests/wasm/melonds.test.mjs` (`node --test`), fixtures in `recore/tests/fixtures/nds-test-rom.mjs` |
| Benchmark | `recore/tools/bench-melonds.mjs` — real games, frame cost, state hash and picture hash. `BENCH_GAMES=1043 BENCH_STATES=956067,956053` for a quick Mario Kart A/B; `BENCH_FF=4` for fast-forward |
| Today's single-player source | `rebitplay/melonDS` branch **`perf/wasm-speed`** (tip `75ff3a97`), checked out at `~/Code/rebitplay/build-cores/cores/recore-melonds`. It is libretro melonDS 0.9.3 (`src/libretro/*` frontend) plus Rebit work: `f0fd0ae8` generated ARM dispatch + WebGL renderer work, WFC online through the Rebit proxy (`fb6fb23c`), microphone (`472dc1bc`, `44e8bb04`), hidden-frame skip and lazy 3D (`e3fb1a7f`), exact double divide in 3D (`75ff3a97`) |
| melonDS 1.x room core (Rebit's optimized 1.x work) | `rebitplay/melonDS` branch **`feat/nds-stream-host`** (tip `a281d815`), at `~/Code/rebitplay/melonds-cross-rom` (a worktree). Base: upstream `906e9ebb`. Its standalone API is `rebit/emscripten/src/melonds_dual.cpp` (`md_*`), not libretro. Read `rebit/emscripten/README.md`, `COOPERATIVE.md`, `CPU_DISPATCH.md`, `DETERMINISM.md`, `RESEARCH_OPTIMIZATIONS.md`, and `../COOPERATIVE_SPEED_REPORT.md`, `../CPU_SPEED_REPORT.md` |
| Plain upstream 1.x | `~/Code/rebitplay/remelonds` (no Rebit commits). Upstream `master` is `497aa6cd` (3 commits past `906e9ebb`, incl. a `SqrtDone` overflow fix) |
| Client pin | `rebit-client/src/console/runtime/recore/artifacts.json` (`melonds` → `melonds_recore_3`); NDS specs `rebit-client/e2e/recore-nds*.spec.ts`, `recore-reset.spec.ts`; local perf spec `e2e/recore-nds-perf.spec.ts` (uncommitted, real GPU, `rebitRecoreStats()`) |
| NDS research history | `rebit-client/docs/nds-*.md` (wireless/CPU/render/instruction profiles, failed micro-experiments), `rebit-client/docs/nds-rooms-remake-plan.md` |
| Real games (never commit) | `/tmp/rt-fixtures/melonds/{1043 MKDS,1119 Tetris,14136 Platinum,180 SoulSilver,5341 KH 358/2}` with production states; BIOS/firmware `/tmp/rt-fixtures/bios/nds`. Also `rebit/public/test-roms/Mario-Kart-DS-USA.nds` |

melonDS DS (the `melondsds` libretro core) was removed on purpose; the user does not want it.
Upstream 1.x has no libretro frontend, so the 1.x single-player core needs one of our own:
port the 0.9.3 `src/libretro/*` frontend to the 1.x API, or a thin Recore-specific frontend
(Recore's ABI is libretro-shaped; see `docs/abi.md`). Your call, but keep it small.

## Features single player has today (must keep)

Touch (pointer → bottom screen), screen layouts (`melonds_screen_layout` etc.), microphone
(Recore extension `mic`: `rebit_mic_push`, `rebit_mic_set_active`, 44.1 kHz), Nintendo WFC online
through the Rebit proxy (`melonds_wfc_online`, personalized firmware identity — see the user's
memory about WFC), BIOS/firmware from `https://f.rebit.cc/bios/nds/*` when present, in-game saves
as raw `.sav` (`/saves/<rom>.sav`), save states (RASTATE), the WebGL2 3D renderer
(`melonds_opengl_renderer`, the Android app's default) and software rendering, fast-forward
(hidden frames skip drawing via `RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE`), Reset (Recore keeps
`retro_game_info` alive for the session — melonDS reloads the ROM through it).

**Save states from 0.9.3 will not load in 1.x.** Battery saves carry over. Plan this with the
user before release (for example keep the 0.9.3 artifact available for old states, or warn).

## Baseline (melonds_recore_3, this workstation i5-9400F, Node, software render)

Per-frame cost, 600 frames after 120 warm-up, from `tools/bench-melonds.mjs`:

| Game / state | ms | fps |
| --- | --- | --- |
| MKDS race 956067 / 956053 | 11.21 / 10.89 | 89 / 92 |
| MKDS menu 944946 | 1.92 | 520 |
| Tetris DS (3 states) | ~4.1 | ~245 |
| Pokémon Platinum 885737 / 885685 / 885671 | 10.26 / 8.11 / 8.16 | 97 / 123 / 123 |
| Pokémon SoulSilver (3 states) | ~12.1 | ~83 |
| Kingdom Hearts 358/2 (3 states) | 9.76 / 9.45 / 10.55 | ~100 |
| Total, 15 states, normal play | 128.8 ms | |
| Total, 15 states, 4× fast-forward | 93.5 ms | |

Profile of a MKDS race frame (named build: add `--profiling-funcs` to the recipe's
`linkOptimization` temporarily, run `node --cpu-prof`): CPU interpreter ~34%
(`DispatchARM` 19%, `ARMv5::Execute` 9%), software 3D ~31% (`RenderPolygonScanline` 18%,
`RenderPixel` 8.5%), 2D ~14%, 3D geometry ~6%, memory bus ~5%. Pokémon Platinum: CPU 49%,
2D 15%, 3D 15%. WebGL 3D in the browser took the MKDS race from ~11.5 to ~8.2 ms.

Pokémon reads the real-time clock, so its state hash differs run to run even on one build;
compare its picture hash. MKDS, Tetris and Kingdom Hearts are bit-identical run to run.

## What was tried (don't repeat blindly)

- Room-core micro-experiments (typed ALU, no-inline, hot LDR, ARM7 fetch, dispatch tables,
  SIMD attributes, late perspective): −6% to +1% each. Removing Asyncify from the CPU loop gave
  +33% on one console (room core). Recore's build has no Asyncify.
- On 0.9.3 today: inlining the depth test (template) and force-inlining `RenderPixel` /
  `ColorComposite`: no gain, reverted. Hidden-frame skip: −29% at 4× fast-forward. Double divide in
  the 3D interpolator: −3% normal play, bit-identical. `-O3 -flto -msimd128` final link: ~2%.

## Rules (from the user; follow them)

- Performance is strict: every change measured A/B (alternate runs) on the real-game set, no game
  slower, same state hash (or picture for Pokémon), and checked in the browser on the real GPU
  (`e2e/recore-nds-perf.spec.ts`). Phones matter most (Rebit's apps are WebViews).
- Commit each optimization that works on its own commit; revert what doesn't.
- No push, no R2 upload, no OTA tag without an explicit "go" from the user each time. Artifact
  names on `f.rebit.cc` are immutable (new build number every release). R2: rclone remote `r2`,
  `--s3-no-check-bucket`, verify 200/content type/CORS/bytes after upload.
- Recore pushes from `main`; rebit-client pushes from branch `gba-link` with `git push origin HEAD:main`;
  run `pnpm build`, `pnpm format:check`, lint, typecheck and tests before any client push or tag.
- Chromium only for browser tests; one Chromium at a time: `flock /tmp/rt-scratch/chrome.lock`.
  The workstation has 6 cores. Never commit ROMs, BIOS or fixtures. No PRs, no Co-Authored-By.
- Keep the user informed in plain words; ask before decisions that are theirs.

## Suggested order

1. Branch from upstream `497aa6cd` in `rebitplay/melonDS` (for example `feat/recore-1x`). Bring
   over the room core's CPU work from `feat/nds-stream-host` (dispatch, per-CPU specialization,
   ARM7 fast fetch, frame skip) as clean commits.
2. A Recore frontend for 1.x with the features above; a new recipe (`melonds` build N+1 or a new
   recipe name, as you see fit); pass `tests/wasm/melonds.test.mjs` (extend it for 1.x).
3. Benchmark against `melonds_recore_3` on the real-game set (Node and browser). Port the 0.9.3
   wins (hidden-frame skip, lazy 3D, double divide) where 1.x still needs them.
4. WebGL2 3D on 1.x; then the ARM9 JIT prototype (time-boxed, measured), then ARM7/Thumb.
5. Report to the user with numbers before any release.
