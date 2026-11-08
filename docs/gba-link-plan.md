# GBA link cable on Recore

Status: plan, approved for implementation by the user on 2026-11-07. GBA only; GB/GBC link
(`mgba_gb_link`) stays as it is until this ships.

Goal: every GBA link room (lockstep and rollback, 2 to 4 players) runs on Recore's mGBA artifact,
with one link engine, one mGBA source shared with single player, and Recore's pacing, display,
audio and diagnostics. Players must notice nothing except that it plays at least as well. No
player may lose progress: **Export in-game save works in every link mode** and gives the same
bytes that single player loads.

This is the hard way on purpose: the link layer moves into Recore itself instead of hosting the
old modules beside it.

## 1. What runs today

| | Lockstep ("classic") | Rollback |
| --- | --- | --- |
| Rooms per 30 days | about 12,200 (default mode) | about 900 (opt-in in the room menu) |
| Room type, protocol | `gba_link_cable` | `gba_link_rollback`, `gba-link-rollback-v1`, Edge `gba-rollback-v2` |
| Core | `mgba_dual_libretro_6` (`createMGBAModule`, `mgba_demo_*`, `mgba_remote_*`), branch `rebit-gba-lockstep` of `rebitplay/mgba_dual` | `gba-link-rollback-13` (`createMGBALinkRollbackModule`), runtime ABI `rebit-gba-link-snapshot-2`, snapshot ABI 2, branch `rebit-gba-rollback` |
| Client | `use-gba-link-cable.ts` (8,100 lines) | `use-gba-link-rollback.ts` (5,000 lines) plus `lib/gba-link-rollback/*` (engine, frame loop, transports, recovery points, replay capture) |
| Sync | every device runs every GBA and applies the host's ordered input ticks; guests acknowledge | every device runs every GBA, predicts remote input, rolls back up to 8 frames |
| Frontend | own main-thread rAF loop, audio, canvas grid | own main-thread rAF loop, AudioWorklet sink, canvas grid |

Both modes are already "run all emulators, sync input only". `use-gba-link-session.ts` picks the
mode; Laravel's `config/services.php` `gba_link_rollback` block is the server-side rollout and
kill switch (build, SHA-256, ABIs, player counts, transports, browser minimums).

Source lineage (verified): Recore's single-player mGBA is `rebitplay/mgba` `c758314`. The rollback
base `1b09700` is `c758314` plus 13 Rebit link commits (SIO lockstep, wrap-safe cycles, GB link
scheduling). `gba-link-rollback-13` adds 29 commits on top: the nine `mgba-siolink` fidelity fixes
(see `mgba_link_rollback/rebit/emscripten/PATCH_AUDIT.md`), audio/PSG/VBlank/serialize/DMA
fixes, the 2,848-line whole-link wrapper `mgba_link_rollback.c`, and the RetroAchievements bridge.
So one mGBA tree can serve every mode.

## 2. Target architecture

```
Room hooks (Signal, Edge, P2P star, waiting room, recovery, replays, spectators): unchanged contracts
        │ packets (MessagePort when the core runs in the Worker)
Link engine (one, TypeScript): lockstep = prediction off; rollback = prediction on
        │ runs in the same thread as the core, never across a thread boundary
Recore host runner: pacing, display (N screens, local large), shaders, audio, stats
        │ recore-abi-1 + extension `link-mgba` (with `multi`)
Recore mGBA artifact (one, single player and link): c758314 + Rebit link patch series
```

### 2.1 Native: one mGBA, extension `link-mgba`

- **Source.** A new branch `recore-link` in `rebitplay/mgba_dual` (the repository that holds both
  link lines, `rebit-gba-lockstep` and `rebit-gba-rollback`, on top of `c758314`): `c758314` plus
  the link and rollback commits as a reviewed, ordered series, keeping the
  `PATCH_AUDIT.md` provenance and MPL source publication. The single-player artifact is built
  from the same tree (decision 0004), so it becomes `mgba_recore_2`.
- **Single player must not change.** Every existing mGBA state and SRAM loads on `mgba_recore_2`
  (the user's FireRed fixture states, plus states made on `mgba_recore_1`), frame hashes over a
  long single-player trace match `mgba_recore_1` wherever the link patches don't touch the
  emulated behaviour, and single-player perf is equal or better. If a link patch changes
  single-player emulation, it's documented and it passes the state and SRAM round trip.
- **Extension `link-mgba` (+ `multi`)**, additive to `recore-abi-1`, listed in `recore_info_json`
  `extensions`, capability bits 32+. It drives N mGBA `mCore` instances in one WASM memory, linked
  through the deterministic SIO driver, with no libretro single-core path involved. Exports,
  names final in `abi.md`:
  - `recore_ext_link_open(players, local_seat)`, `recore_ext_link_load(seat, rom, sram)`,
    `recore_ext_link_close()`;
  - `recore_ext_link_input(seat, frame, held)`;
  - `recore_ext_link_run(flags)` (flags: present the local video, produce the local audio, replay);
  - `recore_ext_link_frame(seat)` (framebuffer, native format, local seat rasterized always; others
    on request for spectators and the screen grid);
  - whole-link states and the in-memory ring: `recore_ext_link_state_size/save/load/hash`,
    `recore_ext_link_slots_configure/slot_save/slot_load/slot_hash` (no JS copies on the hot path);
  - saves: `recore_ext_link_save_data(seat)`, `recore_ext_link_save_size(seat)` (live battery
    bytes of one seat), carried inside whole-link snapshots as in snapshot ABI 2;
  - RTC from the frame counter, never the wall clock; RetroAchievements for the local seat.
  The wrapper keeps every proven behaviour of `mgba_link_rollback.c` build 13: canonical
  snapshots, lazy private-slot hashing, only the visible player rasterized, only its audio
  produced, link-mode barrier coalescing, the PSG/VBlank/DMA/FIFO state, cartridge save bytes in
  the snapshot.
- **New identity.** `recore-gba-link-1`: core build `mgba_recore_3` (build 2 plus the extension), runtime ABI
  `recore-abi-1+link-mgba-1`, snapshot ABI 3. The protocol name stays `gba-link-rollback-v1` only
  if the wire format is unchanged; any change to packets or state transfer gets `-v2`.

### 2.2 Host: the runner hosts the link session

- The runner gets a link mode: instead of one `recore_run_frame` per tick, it asks the engine to
  advance, and the engine calls `recore_ext_link_*`. Rollback restore and replay happen in the
  runner's thread.
- Both profiles (Worker and main) must work. Network objects stay where they are today: WebRTC
  data channels on the page; packets go to the Worker over a dedicated MessagePort with
  transferable buffers. The Edge WebSocket may move into the Worker if the gate shows it helps.
- **Default profile for link is decided by measurement** (§5): Worker only if it's at least as good
  as main for input-to-wire latency, rollback cost and presented frames, on desktop and on the
  user's phone. Otherwise link runs on main.
- Display: Recore draws the screen grid (local seat large, as `linkCableScreenGrid` does today)
  through its WebGL2 path and shaders. Audio: the local seat only, through Recore's audio path;
  rollback replacement audio as `GbaLinkRollbackAudioSink` does (invalidate from frame, replace).
- `rebitRecoreStats` and the `?recore_stats=1` overlay show link numbers too: frames, rollbacks,
  rollback depth, replay ms p95, stalls, waiting-for seats.

### 2.3 Lockstep first, rollback later (user, 2026-11-08)

Lockstep (`gba_link_cable`, the default) carries about 93% of GBA link rooms. Rollback is a beta.
So:

- **Release 1: lockstep on Recore.**
  - The classic protocol, transports (WebRTC star, Edge Link 2), Signal and the room flow stay as
    they are. Only the core under `use-gba-link-cable.ts` changes, from `mgba_dual_libretro_6` to
    Recore `link-mgba`: every seat runs all consoles and applies the host's ordered ticks, as today.
  - The classic peer `hello` gains the core identity. A new client:
    - hosts on Recore only when the Laravel switch allows it;
    - follows the host's identity when it joins, so it loads the old core for old hosts;
    - shows the existing mismatch failure when the identities differ.
  - The replay `core_build` gets a new value next to `mgba-multiplayer-4/5/6` (Laravel
    `NetplayRoomSession`, client `replay-recorder.ts`); old replays keep their loader.
  - The host draws and plays through the Recore runner (display grid, audio, stats).
- **Rollback beta** keeps running on `gba-link-rollback-13` in release 1, unchanged.
- **Release 2: one engine.**
  - Once lockstep is stable on Recore, rollback moves to the same artifact.
  - Then lockstep and rollback merge into one engine, with lockstep as prediction off.
  - Only then does `gba_link_cable` move to the rollback protocol.
- Feature parity for every release: waiting room and **Start from**, Signal seat recovery, epoch
  restart, spectators, replays, RetroAchievements, RTC epoch, room speed, telemetry, fault
  handling (Appendix A). Nothing on it may be lost.

### 2.4 Saves (non-negotiable)

- **Export in-game save** stays in the in-game drawer's Quick actions, in every link mode and
  player count. It exports the local seat's battery bytes from a **confirmed** frame (never a
  predicted frame that a rollback could undo), and in lockstep from the current frame (every frame
  there is confirmed).
- The exported file loads in single player on Recore and contains the in-room progress (gate:
  save in-game inside a 2P room in FireRed, export, open single player, see the progress).
- Room start loads each seat's own battery save as today. A recovery restart or **Start from**
  restores save bytes with the snapshot (snapshot ABI 3 keeps ABI 2's save-in-snapshot rule).
- Never automatic: no SRAM uploads in link sessions (memory rule). Link states are never offered
  to single player; only battery saves cross over.

### 2.5 Old recordings and old clients

- **Replays.** Stored lockstep and rollback replays were made on the old cores and can't be
  reproduced bit-exactly on new scheduling. The replay viewer keeps a frozen, replay-only loader
  for the old pinned cores (no rooms, no hosting) and picks it by the replay's recorded core
  identity. New replays use Recore. Removing that loader is a later, separate decision.
- **OTA rollout.** A room is created with the host's identity and Signal rejects mismatched guests.
  So the new client ships with **both** runtimes for a transition window and keeps hosting on the
  old identity until the server says otherwise. Laravel gets `gba_link_recore` rollout settings
  (enabled, percentage or staff, browser minimums, player counts, kill switch). The client hosts
  on Recore only when the server allows it, and joins any room whose identity it supports.
  Turning it off in Laravel instantly sends new rooms back to the old cores, with no OTA needed.
- The old runtimes are removed only after: the new identity hosts 100% of new rooms for 14 days,
  telemetry (desync, stall, fault and abandon rates) is equal or better than the old cores, and
  the app OTA adoption covers practically all active players. That removal is its own release.

## 3. Phases

Each phase ends with its gate passing, my own verification (repo, tests, real sessions), and a
written report. From Phase 2b on, Claude does the work directly (no subagents for task-sized
work), with the `flock` build and Chrome locks.

### Phase 0: baseline and harness (no product change)
1. Feature parity list from both hooks (every user-visible and protocol behaviour), committed as
   a checklist in this doc.
2. A link perf harness on the current cores: 2P/3P/4P, lockstep and rollback, two Chromium
   processes over loopback Signal/Edge (the existing `test:e2e:gba-rollback-recovery` setup),
   recording frame cost p95, 8-frame replay p95, presented frames per second, stalls,
   input-to-wire latency, memory. Real GPU (CPU-throttle runs dropped for now, user 2026-11-07). Results are
   the baseline table in §5.
3. Golden input traces in `/tmp/rt-fixtures/mgba` (the user's library, never committed):
   Pokémon Quetzal Alpha 9 (8619; about 77% of GBA play) and 0.8.4 (5265), Emerald (268),
   FireRed (246), Unbound (3832) for Cable Club trades and battles; Mario Kart Super Circuit
   (464), Kirby & The Amazing Mirror (474, 4P), Bomberman Tournament (775), Sonic Battle (797),
   Mario Tennis Power Tour (773), Golden Sun (267), DBZ Supersonic Warriors (628), Shining Soul
   I/II (591, 778); plus a synthetic 2P/3P/4P SIO trace.
4. Save gate script: in-room in-game save → export → single player load, on the current cores (it
   must pass today too, so we know the test is right).

### Phase 1: one mGBA source (native)
1. Branch `recore-link` in `rebitplay/mgba_dual`, the series, recipe change, `mgba_recore_2`.
2. Native tests and the single-player gates of §2.1 (states, SRAM, hashes, perf vs
   `mgba_recore_1`), plus the existing Recore mGBA E2E (save follows state, cartridges, handoff).

### Phase 2: extension `link-mgba` (native)
1. The extension in Recore's native layer and `abi.md`, built into `mgba_recore_3` (Phase 2a, branch
   `gba-link-p2a`: single player identical to `mgba_recore_2`).
2. Port the build-cores proofs to Recore native/WASM tests: the 2P/3P/4P SIO word oracle,
   snapshot mutation and import rejection, scheduler mutation, restore/replay convergence (state,
   audio, framebuffer), DMA/FIFO and mid-transfer fixtures, zero hot-path allocation.
3. Cross-runtime check: the same golden traces on `gba-link-rollback-13` and on the extension,
   compared per confirmed frame. Any divergence is explained by a listed patch or fixed.

### Phase 3: lockstep on Recore (release 1)
1. A Recore link runtime for the classic hook: the `mgba_dual` calls that `use-gba-link-cable.ts`
   makes (load, keys, run frame, framebuffers, audio, states, hashes, detach, RTC epoch,
   spectator snapshots) mapped onto `recore_ext_link_*`. That covers seats, detach, the visible
   player and spectator snapshots.
2. The runner's link mode: present the screen grid, the local audio and the stats overlay. Both
   profiles, main by default until measured.
3. Determinism: the same ticks give identical state hashes across Worker and main, Chromium,
   Firefox and WebKit.
4. Identity in `hello`, the host-follows rule, the Laravel `gba_link_recore` switch, and the
   replay `core_build`.
5. Gate (§5, lockstep only): the full lockstep E2E on loopback (2P/3P/4P, WebRTC and Edge,
   waiting room, Start from, recovery, spectator, replays new and old, achievements, leave and back
   to single player), the save gate, perf against the Phase 0 lockstep baseline, and the user on
   two devices via the preview.

### Phase 4: rollback beta on Recore, then one engine (release 2)
1. `use-gba-link-rollback` on the Recore runtime (`recore-gba-link-1` capability: Laravel
   `config/services.php` + `.env.example`, Signal `GbaLinkRollbackCapability` + `.env.example`,
   client rollout, manifest, all together).
2. The single engine, with lockstep as prediction off; `gba_link_cable` moves onto it.
3. The full matrix again, for both modes.

### Phase 5: release (each step needs the user's go)
1. Upload `mgba_recore_3` (or its successor) and push the four repositories in contract order; Signal restart and
   live env check before room tests (AGENTS.md).
2. OTA with both runtimes; the server switch is off (old identity).
3. Server switch: staff only → 10% → 50% → 100%, watching rollback telemetry and room abandon
   rates per step; any regression → switch off.
4. Removal of the old runtimes per §2.5, as its own release.

## Status (2026-11-08)

Release 1 (lockstep on Recore) is implemented and verified locally; not shipped.

- **Native:** `mgba_recore_4` = `rebitplay/mgba_dual` `recore-link` (`d881a25f9`) +
  `link-mgba-2`:
  - seats leaving a running room (sparse snapshots with `attachedMask`);
  - bus reads, room reset, per-seat hashes;
  - RetroAchievements for the local seat;
  - a spectator's audio seat.

  Tests: native 205 link checks, also under ASan, UBSan and LeakSanitizer; WASM 19 of 19,
  including equivalence with `gba-link-rollback-13`. Fixed along the way: build 13's and
  `mgba_dual`'s NULL read on link teardown and detach, and the time-zone RTC desync.
- **Client** (branch `gba-link`):
  - `recore-link-module.ts` runs the classic `mgba_demo_*` calls on `link-mgba`;
  - the host picks the core and names it in its hello; guests follow;
  - clients that only know `mgba_dual` stop with a protocol mismatch (protocol 5);
  - snapshots, recovery points, spectators, replays (recorder and viewer) and RetroAchievements
    are all handled.
- **Server** (`rebit` branch `gba-link`): the `gba_link_recore` rollout (off; staff, then a
  stable share of users) and replays of `recore-gba-link-1` rooms (protocol 5, snapshot ABI 3
  origins).
- **Verified on Recore:**
  - save gate (FireRed in-game save, export, single-player load);
  - lockstep recovery proof for 2P and 4P, with the SIO fixture and with FireRed and its save:
    room flow, quick start, Signal outages, injected faults, room reset, 2× room speed;
  - final replays play back to every host checkpoint, 0 mismatches;
  - achievements proof (each peer awards only its own seat, identical state);
  - spectator joins stay byte-identical;
  - identical hashes in Chromium and Firefox.

  The same proofs still pass on `mgba_dual`.
- **Not verified here:**
  - WebKit (Playwright's build needs Ubuntu libraries; the iOS WebView is covered by the device
    test);
  - Edge Link 2 lockstep (no local Edge harness for classic rooms; on the preview it runs against
    the deployed Edge worker);
  - physical devices.

### Lockstep perf: Recore vs `mgba_dual` (2026-11-08, real GPU, same machine)

**One browser tab running the room's consoles** (Chromium; FireRed with its save; the same inputs;
3,000 frames after 600 warm-up; two rounds, identical):

| | avg | p95 | p99 | max |
| --- | ---: | ---: | ---: | ---: |
| 2P `mgba_dual` | 3.59 ms | 5.25 | 5.63 | 6.65 |
| 2P Recore | **3.07** | **4.52** | **4.82** | **5.66** |
| 4P `mgba_dual` | 7.32 ms | 9.11 | 9.54 | 10.81 |
| 4P Recore | **6.04** | **7.59** | **8.05** | **9.40** |

The same holds in Node with no browser.

**Full loopback rooms** (every seat a browser context on this 6-core machine, medians of 3):
- 2P (FireRed, Quetzal, MKSC): Recore is equal or better on every metric. Frame cost avg is
  5–24% lower.
- 4P (FireRed, Quetzal, Kirby): presented fps, frame-gap p99, stalls, long tasks and memory are
  equal or better.
- The core frame-cost p95 of FireRed 4P is dominated by the contention of 16 consoles on 6 cores:
  `mgba_dual` alone measured 15–23 ms across runs, and Recore 19–24 ms.

Two fixes came out of this:
- `mgba_recore_4` builds with `NDEBUG` and `-O3` linking, as `mgba_dual`'s Release build (mGBA's
  debug asserts sat on the SIO path);
- the adapter looks exports up once and converts each new frame once, through a table.

## 4. Risks and how they're handled

| Risk | Handling |
| --- | --- |
| Desyncs in the most-used multiplayer feature | Phase 2 cross-runtime traces, Phase 3 cross-browser hashes, server switch with staged rollout and instant off |
| Old and new clients can't meet | Both runtimes during the transition; host identity follows the server switch |
| Single-player regressions from link patches | `mgba_recore_2` must pass state/SRAM round trips and perf vs `mgba_recore_1` before link work builds on it |
| Worker adds input latency | Measured; link may default to the main profile |
| Phones can't afford 4P rollback replay | Rollback offered only where measured cost fits; lockstep always available |
| Lost progress | Save export gate in every phase from 0 on; confirmed-frame export; no auto upload |
| Old replays stop playing | Frozen replay-only loader for the old cores |

## 5. Gates

Performance is strict: per player count and mode, the new path must be equal or better than the
Phase 0 baseline on every metric (frame cost p95, replay p95, presented fps, stalls, input-to-wire
latency), on desktop with a real GPU and on the user's phone via the preview
stats overlay.

### Phase 0 baseline (today's cores, measured 2026-11-07)

Harness: `rebit-client` `scripts/gba-link-p0-perf.mjs` (branch `gba-link-p0`, `1f4d1661`), fixture
`e2e/fixtures/gba-link-perf.tsx`. Lockstep is `mgba_dual_libretro_6` (room `gba_link_cable`, classic
WebRTC star); rollback is `gba-link-rollback-13` (P2P at 2P, Edge at 4P, input delay 4, max 8
frames), the product defaults. Every seat is a browser context in one headless Chromium 149
(ANGLE Vulkan on the desktop RTX 2060 SUPER, NVK), loopback Signal and Edge, a seeded 30-90 ms
one-way delay on every link packet, and the same scripted input trace per seat from the local
frame 1500 on. Each value is the median of 3 runs of 60 s, taking the **worst seat** of each run
(lowest fps, highest cost/latency/stalls/memory). Frame cost is the time inside the core's run-frame
export per emulated frame; replay is one whole rollback (state load, replayed frames, state
saves). Stalls are gaps > 50 ms between emulated frames. Input-to-wire is the time from the
controls press to the first outgoing link packet carrying it (lockstep guests send on the press
itself, ~0.1 ms; the value shown is the host, which sends on its next tick). Raw data and the
run-to-run spread are in the Phase 0 report. 3P and CPU-throttle runs were not measured in
Phase 0 (dropped for time at the user's request); MKSC is 2P only and Kirby 4P only (`n/a` = not in the matrix).

| Game | Metric | 2P lock | 2P rb | 4P lock | 4P rb |
| --- | --- | --- | --- | --- | --- |
| FireRed | Presented fps | 59.7 | 59.5 | 55.5 | 55.2 |
| FireRed | Emulated fps | 59.7 | 59.7 | 58.4 | 58.6 |
| FireRed | Frame cost avg / p95 / max ms | 6.9 / 12.2 / 26.8 | 6.5 / 13.1 / 25.7 | 10.0 / 17.7 / 49.1 | 8.5 / 12.4 / 52.9 |
| FireRed | Rollbacks / max depth | – | 149 / 6 | – | 352 / 8 |
| FireRed | Replay p95 ms (episode / per frame) | – | 31.5 / 9.4 | – | 39.9 / 9.7 |
| FireRed | Stalls (count / ms) | 0 / 0 | 2 / 105 | 9 / 487 | 23 / 1391 |
| FireRed | Input-to-wire median / p95 ms | 13.7 / 24.7 | 13.6 / 24.7 | 14.9 / 20.7 | 14.5 / 35.5 |
| FireRed | Long tasks >50 ms (count / ms) | 0 / 0 | 0 / 0 | 34 / 1941 | 24 / 1363 |
| FireRed | JS heap max MiB | 18.8 | 21.9 | 21.3 | 24.3 |
| FireRed | WASM memory MiB | 154 | 154 | 266 | 266 |
| Quetzal A9 | Presented fps | 59.7 | 59.7 | 59.6 | 59.0 |
| Quetzal A9 | Emulated fps | 59.7 | 59.7 | 59.7 | 59.6 |
| Quetzal A9 | Frame cost avg / p95 / max ms | 3.9 / 5.9 / 17.8 | 3.7 / 5.5 / 16.5 | 6.3 / 11.5 / 24.9 | 5.1 / 9.1 / 27.1 |
| Quetzal A9 | Rollbacks / max depth | – | 113 / 3 | – | 384 / 7 |
| Quetzal A9 | Replay p95 ms (episode / per frame) | – | 19.9 / 10.9 | – | 30.4 / 12.5 |
| Quetzal A9 | Stalls (count / ms) | 1 / 69 | 1 / 57 | 1 / 78 | 12 / 744 |
| Quetzal A9 | Input-to-wire median / p95 ms | 14.4 / 22.4 | 14.0 / 17.8 | 15.1 / 20.8 | 14.2 / 28.4 |
| Quetzal A9 | Long tasks >50 ms (count / ms) | 0 / 0 | 0 / 0 | 1 / 76 | 2 / 170 |
| Quetzal A9 | JS heap max MiB | 18.9 | 20.4 | 21.4 | 23.2 |
| Quetzal A9 | WASM memory MiB | 221 | 221 | 459 | 459 |
| MKSC | Presented fps | 59.7 | 59.6 | n/a | n/a |
| MKSC | Emulated fps | 59.7 | 59.7 | n/a | n/a |
| MKSC | Frame cost avg / p95 / max ms | 5.3 / 10.3 / 21.7 | 4.0 / 9.6 / 22.4 | n/a | n/a |
| MKSC | Rollbacks / max depth | – | 150 / 5 | n/a | n/a |
| MKSC | Replay p95 ms (episode / per frame) | – | 25.0 / 7.7 | n/a | n/a |
| MKSC | Stalls (count / ms) | 1 / 69 | 1 / 55 | n/a | n/a |
| MKSC | Input-to-wire median / p95 ms | 13.1 / 22.4 | 13.8 / 20.3 | n/a | n/a |
| MKSC | Long tasks >50 ms (count / ms) | 0 / 0 | 0 / 0 | n/a | n/a |
| MKSC | JS heap max MiB | 18.2 | 21.1 | n/a | n/a |
| MKSC | WASM memory MiB | 128 | 128 | n/a | n/a |
| Kirby AM | Presented fps | n/a | n/a | 57.9 | 57.6 |
| Kirby AM | Emulated fps | n/a | n/a | 59.5 | 59.4 |
| Kirby AM | Frame cost avg / p95 / max ms | n/a | n/a | 9.8 / 19.1 / 42.5 | 7.6 / 17.6 / 39.9 |
| Kirby AM | Rollbacks / max depth | n/a | n/a | – | 364 / 7 |
| Kirby AM | Replay p95 ms (episode / per frame) | n/a | n/a | – | 34.4 / 11.8 |
| Kirby AM | Stalls (count / ms) | n/a | n/a | 2 / 116 | 18 / 1183 |
| Kirby AM | Input-to-wire median / p95 ms | n/a | n/a | 15.1 / 24.2 | 14.8 / 25.9 |
| Kirby AM | Long tasks >50 ms (count / ms) | n/a | n/a | 3 / 158 | 6 / 331 |
| Kirby AM | JS heap max MiB | n/a | n/a | 20.0 | 21.6 |
| Kirby AM | WASM memory MiB | n/a | n/a | 154 | 154 |

### Recore (Phase 3/4)

Measured with the same harness, matrix and network profile; every cell must be equal or better.

| Game | Metric | 2P lock | 2P rb | 4P lock | 4P rb |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Correctness gates: §2.1 single-player gates, the Phase 2 native proofs, cross-runtime and
cross-browser confirmed-hash equality, the full Phase 4 E2E matrix, and the save export gate.

## Appendix A: parity checklist

This is the Phase 0 inventory of the behavior that the Recore link runner must preserve.  The
references name the current implementation entry point (and the contract implementation where
the behavior is server-owned).  A test name means that the behavior is covered today; `none`
means that the behavior was found in the implementation but has no focused test at this point.
The lockstep column refers to `gba_link_cable`/`use-gba-link-cable.ts`; the rollback column
refers to `gba_link_rollback`/`use-gba-link-rollback.ts` and its `lib/gba-link-rollback` engine.

| Area / behavior | Classic lockstep (current behavior, entry point, test) | Rollback (current behavior, entry point, test) |
| --- | --- | --- |
| Room creation and identity | Drawer calls `startHost` with 2, 3, or 4 seats, room speed and screen privacy; the hook POSTs the classic Signal admission and records `gba_link_cable`, `mgba_dual`, protocol 4 and ROM hashes (`use-gba-link-cable.ts:startHost`, `handleSignalMessage`). Laravel `NetplayAdmissionController`, `NetplayRoomController`; component `link-cable-drawer.test.tsx` (host controls). | Drawer selects rollback, seat count and delay; `startHost` obtains the signed capability, then creates the `gba_link_rollback` room with `mgba_link_rollback`, runtime/snapshot ABI and protocol identity (`use-gba-link-rollback.ts:requestCapability,startHost`). Laravel `GbaLinkRollbackCapabilityController`, `GbaLinkRollbackRollout`; `rollout.test.ts` (runtime admission). |
| Joining and room-code entry | `joinRoom` validates room type/system/player count, joins through Signal and shows the assigned player role; router accepts `link_cable_room` (`use-gba-link-cable.ts:joinRoom,handleSignalMessage`, `src/router.tsx`). `use-gba-link-cable-admission.test.tsx` (join setup). | `joinRoom` performs the same identity/capability checks and selects the host-assigned seat (`use-gba-link-rollback.ts:joinRoom,acceptSignalRoom`). `gba-rollback-live-input.spec.ts` (multi-engine join fixture); Signal `GbaLinkRollbackCapabilityTest`. |
| Leave, close and teardown | Leave closes peer/Edge channels, stops the rAF/audio/core, clears room state and lets single-player resume; GBA prompts to export first (`cleanup`, `link-cable-drawer.tsx`). `runtime-teardown.test.ts`, `link-cable-drawer.test.tsx` (leave warning). | Leave sends `gba-rollback-leave`, destroys engine/core/audio and clears the rollback epoch (`cleanup`, `resetSessionRefs`). `frame-loop.test.ts` (failure/stop paths); full room leave E2E: none. |
| Seat counts and seat-to-console mapping | 2–4 players; Signal roster seat numbers are mapped to contiguous mGBA console indices and sparse seats are re-applied after reload (`createSeatConsoleMap`, `runtime-seat-lifecycle.ts`). `waiting-room.test.ts`, `runtime-seat-lifecycle.test.ts`. | 2–4 players with `activePlayerMask`; the engine validates player list and local seat (`types.ts:playersForCount,playerMask`, `engine.ts`). `gba-rollback-live-input.spec.ts`; 3P/4P product room coverage: none. |
| Waiting room and roster | Signal owns `waiting/loading/playing`, roster revision, prep state and open seats; guests see status and host sees readiness problems (`waiting-room.ts`, `session-waiting-room.tsx`, `WaitingRoomPanel`). `waiting-room.test.ts`, `session-waiting-room.test.tsx`, `waiting-room-panel.test.tsx`. | Same Signal lobby with explicit bundle/hello/transport readiness; rollback reports prep and uses the same panel (`use-gba-link-rollback.ts:reportWaitingPrep,applyWaitingRoom`). `recovery-point.test.ts` and `waiting-room-panel.test.tsx`; end-to-end rollback waiting room: none. |
| Start from beginning / checkpoint | Host chooses beginning or an eligible minute-spaced snapshot; point requires exact roster and verified per-seat ROM hashes, then state chunks are transferred and all seats start at the selected frame (`selectStartPoint`, `recovery-point.ts`, `snapshot-transfer.ts`). `recovery-point.test.ts`, `waiting-room-panel.test.tsx`. | Host chooses a checkpoint whose core build, WASM hash, snapshot ABI, configuration, RTC epoch, roster and ROM hashes match; a new rollback epoch starts from the confirmed snapshot (`selectStartPoint`, `rollback-recovery-point.ts`, `startRecoveryEpoch`). `gba-link-rollback/recovery-point.test.ts`. |
| Automatic start / quick start | Classic starts when all seats are present and prepared, or host can use Start/Quick start in the waiting panel; stale phases and starts are ignored (`waitingRoomStartBlock`, `waitingRoomGameStartMatches`, `startGame`, `setQuickStart`). `waiting-room.test.ts`, `waiting-room-panel.test.tsx`. | Host Start commits a timed start after state verification and clock sampling; quick start is persisted in the Signal lobby (`proposeStart`, `maybeCommitStart`, `startWaitingGame`). `frame-loop.test.ts`; timed start E2E: none. |
| Bundle transfer and validation | Host/guests exchange ROM and SRAM metadata/chunks, may reuse matching ROM, verify SHA-256/lookup hashes and load each seat's own SRAM (`bundle-meta`, `bundle-complete`, `finishIncomingBundle`, `maybeLoadCore`). `rom-hashes.test.ts`, `waiting-room.test.ts`. | Same per-seat ROM/SRAM transfer with immutable core identity/config hash and verified state (`buildLocalBundle`, `sendBundle`, `validateBundlesReady`, `handleControl`). `rollout.test.ts`; bundle mismatch room E2E: none. |
| Input synchronization | Every frame waits for the host's ordered `tick` containing all seat masks; guests acknowledge ticks. Local controls are sampled from `controls.getPressedButtons` and sent as `input` (`runOneFrame`, `tick`/`tick-ack` messages). `progress.test.ts`; real classic live input E2E: none. | Local input is sent redundantly in `GBRB` packets, remote input is predicted, and the engine replays from a saved slot when late input differs (`engine.ts`, `input-packet.ts`, `input-history.ts`). `gba-rollback-live-input.spec.ts` (four engines and correction). |
| Input delay and prediction | Classic has no prediction; its host tick/ack barrier is the effective delay (`runOneFrame`). Focused delay test: none. | Host chooses manual delay (drawer options), peers clock-sample and use the same delay; prediction horizon is bounded by eight frames (`rollbackRoomInputDelay`, `input-delay.ts`, `engine.ts`). `input-delay.test.ts`, `gba-rollback-live-input.spec.ts`. |
| Pause / resume | Host-only pause broadcasts `pause`; the core stops while the last frame remains visible (`togglePause`, `JsonMessage.kind = pause`). `link-cable-drawer.test.tsx` (controls); pause protocol: none. | Pause is a confirmed all-player barrier; `barrierPending` prevents crossing it and resume clears the barrier (`beginBarrier`, `applyBarrierCommit`, `resumeFromBarrier`, barrier protocol). Barrier unit coverage: none; save barrier E2E covers the mechanism indirectly. |
| Synchronized room restart | Host proposes a target frame, all players report frame/hash vectors, the room reloads every seat and resumes only after the completion barrier (`resetSession`, `reset-propose/reset-commit/reset-complete`). `room-reset-boundary.test.ts`, `waiting-room.test.ts`. | Reset is a `reset` confirmed barrier followed by `recreateCoreForRoomReset` and a fresh epoch (`startResetEpoch`, `applyBarrierComplete`). `room-speed.test.ts` (epoch speed reset); reset E2E: none. |
| Signal seat recovery | A dropped classic Signal socket retries the same room/seat for up to 85 seconds and resumes message routing without rebuilding the core (`LinkCableSignalRecovery`). `signal-recovery.test.ts`. | Signal disconnect marks the seat and Edge recovery can reconnect it while the engine remains stopped at the horizon (`handleSignalDisconnected`, `maybeStartRecoveryEpoch`). Signal rollback recovery focused test: none. |
| Transport recovery / epoch restart | Classic P2P has a 15-second disconnect grace; Edge Link 2 has watchdog, reconnect grace and replay-from-frame; failed reset/transport returns to waiting with a reason (`recoverStaleSocket`, `startEdgeWatchdog`, `returnToWaiting`). `progress.test.ts`, `runtime-fault.test.ts`; Edge recovery E2E: none. | Edge transport retries up to three times in a ten-second recovery window, then creates a `reconnect`/`transport-change` epoch; a second incident fails the room (`reconnectEdgeTransport`, `GbaLinkRollbackNewEpochMessage`). `frame-loop.test.ts`; recovery E2E: `test:e2e:gba-rollback-recovery` script (requires local services). |
| P2P star transport | Host is the star; each guest gets reliable and unordered input/data channels using the configured ICE/ TURN credentials (`createPeer`, `createPeerLink`, `GbaLinkRollbackP2pStarTransport`). Admission test `use-gba-link-cable-admission.test.tsx` (dynamic Cloudflare P2P config); classic full-room P2P test: none. | `p2p-star-transport.ts` separates unreliable input from reliable control/binary and reports buffered amount (`createP2pTransport`). `gba-rollback-live-input.spec.ts` uses in-page engines; real WebRTC P2P: none. |
| TURN / ICE fallback | Classic `peerConnectionConfig` may include Cloudflare TURN; ICE failures are surfaced as prep problems and retried through Signal (`createPeer`, `peerConnectionConfig`). `use-gba-link-cable-admission.test.tsx` (P2P config and Signal retry). | Rollout advertises direct/turn transports; the rollback P2P transport uses the same ICE configuration (`createP2pTransport`, `detectClassicTelemetryTransport`). Transport fallback E2E: none. |
| Edge and Edge Pro | Classic supports legacy Edge relay-v1 for existing rooms and Edge Link 2 (`edge-v2`) for new rooms, with region selection, binary framing, heartbeat, watchdog, reconnect and replay (`requestEdgeLinkSession`, `startEdgeSyncFromServer`). `replay-recorder.test.ts` (transport eligibility); Edge room E2E: none. | Rollout exposes `edge`; `GbaLinkRollbackEdgeTransport` uses signed `/gba-rollback/edge-token`, `gba-rollback-v2` authority packets and reconnect replay. Laravel `GbaLinkRollbackEdgeTokenController`; `edge-transport.ts` unit coverage: none. Edge is Pro-gated in `link-cable-drawer.tsx`. |
| Room speed | Host can select 1x/2x (Pro); speed is included in start options and applied to the frame accumulator/tick budget (`room-options.ts`, `runOneFrame`, `setRoomSpeed`). `session-stats.test.ts`; UI speed gate in `link-cable-drawer.test.tsx`. | Host speed plan is synchronized from room options and starts every new epoch at normal speed (`room-speed.ts`, `setRoomSpeed`, `roomFrameMs`). `room-speed.test.ts`. |
| RTC epoch / deterministic clock | Host creates a normalized 2000-01-01-based RTC epoch, sends it in `start`, and each seat passes it to mGBA; RTC is never wall-clock based (`createRtcEpochMs`, `JsonMessage.kind = start`). RTC-specific test: none. | Bootstrap/config carries `rtcEpochMs`; rollback runtime advances RTC from the frame timeline (`createRtcEpochMs`, `GbaLinkRollbackBootstrapMessage`). `recovery-point.test.ts` rejects RTC mismatch. |
| Saves at room start | Latest per-game SRAM is fetched, included in the local bundle and loaded into that seat's mGBA console (`fetchLatestSramSave`, `finishIncomingBundle`, `maybeLoadCore`). `waiting-room.test.ts` covers bundle readiness; save-start E2E: none. | Each seat's SRAM is part of its bundle and rollback snapshots retain save bytes; startup/recovery restores the seat's own save (`buildLocalBundle`, `runtime.exportState/importState`). `gba-rollback-shining-soul-save.spec.ts` (core-level save/reload). |
| Export in-game save | Quick actions calls `exportSave`; it reads the local seat's live SRAM and invokes `onExportSave`; leave/return dialogs warn that only an explicit export is kept (`exportSave`, drawer and `WaitingRoomReturnActions`). `link-cable-drawer.test.tsx`, `waiting-room-return-actions.test.tsx`; FireRed two-browser gate: **none today**. | Export first requests a `save` confirmed barrier, exports only after every seat reports the same confirmed hash, and uploads the requesting seat's SRAM (`performLocalSaveExport`, barrier protocol). `gba-rollback-shining-soul-save.spec.ts` covers save through rollback; FireRed export/load gate: **none today**. |
| Leave save semantics | GBA leave is confirmation-only and never auto-uploads SRAM; Link states are not exported by the drawer (`link-cable-drawer.tsx`, `cleanup`). `link-cable-drawer.test.tsx` verifies manual export. | Same manual-only rule; a save barrier may complete an explicit export but `cleanup` never uploads automatically (`performLocalSaveExport`, `cleanup`). Focused leave/save E2E: none. |
| Spectators and screen privacy | Host can allow/deny other players' screens; a host spectator source exports a full-link checkpoint plus subsequent input feed for the Watch UI (`getSpectatorSource`, `SpectatorInputFeed`, `allowOtherScreens`). `screen-grid.test.ts`; classic spectator room E2E: none. | Host spectator source exposes only confirmed inputs and a native rollback checkpoint; spectator epoch/boundary follows `confirmedFrame` (`getSpectatorSource`). `native-spectator-cores.spec.ts` (Classic and rollback 2/3/4P source). |
| Display screen grid | Local seat is large; 2P uses a two-column split and 3/4P use four quadrants; optional remote screens render into the same canvas (`linkCableScreenGrid`, `renderFrame`). `screen-grid.test.ts`. | Runtime renders local video and optional remote frames through the same grid contract (`core.render`, `showOtherScreens`). `native-spectator-cores.spec.ts`; UI grid E2E: none. |
| Audio | Classic reads only the local seat's mGBA audio ring, schedules 512-frame chunks and caps queue lead (`audioRead`, `AUDIO_*` constants). Focused audio test: none. | `GbaLinkRollbackAudio` replaces audio from the confirmed epoch, drops predicted samples after rollback and reports queue/underrun/overflow diagnostics (`audio.ts`, `runAnimationFrame`). Audio unit test: none. |
| Touch controls and gamepad | `getPressedControlsMask` maps controls-manager buttons (A/B/Start/Select/D-pad/L/R) to mGBA masks; touch and Gamepad API both feed controls-manager (`use-gba-link-cable.ts`, `controls-manager`). Input mapping test: none. | Same button mask path plus rollback test API (`installControls`, `getPressedControlsMask`); late input uses the same held/pressed values. Input mapping test: none. |
| Chat and player labels | `sendChatMessage` sends Signal room chat; role/peer names and avatars are shown in waiting seats (`sendChatMessage`, `WaitingRoomView`). Waiting-room component tests cover labels; chat protocol test: none. | Same Signal chat and roster labels (`sendChatMessage`, `applyWaitingRoom`). Chat protocol test: none. |
| RetroAchievements | Classic binds `mgba_remote_*` achievement bridge and starts/stops `NetplayAchievementsApi` for the local seat (`bindGbaAchievements`, `startNetplayAchievements`). `achievements.test.ts`; live unlock E2E: `test:e2e:gba-lockstep-achievements` script. | Rollback starts/stops the native RA bridge for the local seat and suppresses awards during replay (`startRetroAchievements`, `observePokemonBattle`). Rollback RA E2E: none. |
| Replays: recording and upload | Recorder stores authoritative key-mask changes, reset/unplug/detach boundaries, per-seat ROM/SRAM lookup hashes and final state hashes; stream chunks upload during play and a deferred final upload retries transient failures (`startReplayRecorder`, `streamReplay`, `finalizeReplay`, `replay-recorder.ts`). `replay-recorder.test.ts`, `replay-viewer-contract.test.ts`. | Capture records only confirmed frames behind the 12-frame safety boundary, then uses the same upload/viewer contract (`captureConfirmedReplayFrames`, `finalizeReplay`, `replay-capture.ts`). `replay-capture.test.ts`; rollback live replay E2E: none. |
| Replay viewer / fork | Viewer fetches room-scoped private manifests, verifies replay/ROM hashes and can seek/fork from a deterministic full-link checkpoint (`replay-viewer-contract.ts`, `replay-playback.ts`, `replay-fork.ts`). `replay-playback.test.ts`, `replay-fork.test.ts`, `replay-viewer-contract.test.ts`. | New rollback recordings use the same viewer identity; old recordings select the frozen old-core loader by `core_build` (`replay-mgba-core.ts`, `replay-playback.ts`). `replay-mgba-core.test.ts`; old/new rollback viewer E2E: none. |
| Hashing / desync / resync | Every 60 frames each seat exchanges state hashes; a mismatch sends `desync`, then chunked full-link state resync with hash verification before resume (`stateHash`, `rememberHash`, `resync-*`, `SnapshotReceiver`). `room-reset-boundary.test.ts`; induced desync E2E: none. | Engine computes confirmed state/input hashes, publishes quorum and requests missing input; disagreement fails closed (`collectHashes`, `maybePublishHashQuorum`, `requestMissingInputs`, rollback protocol). `gba-rollback-live-input.spec.ts` checks convergence; desync E2E: none. |
| Fault handling and browser lifecycle | Core stalls are bounded and reported once; hidden/offline pages checkpoint and stop the local loop while peers receive a fault/return-to-waiting decision (`progress.ts`, `runtime-fault.ts`, visibility handlers). `progress.test.ts`, `runtime-fault.test.ts`. | Hidden/offline suspends at the rollback horizon, frame-loop watchdog retries one startup frame, and errors enter failed/recovery states (`setLifecycleSuspension`, `runGbaLinkRollbackFrameSafely`). `frame-loop.test.ts`; browser lifecycle room E2E: none. |
| Telemetry and diagnostics | Session summary records frame cost, waits/stalls, transport, speed and end reason; classic Edge emits relay telemetry (`LinkSessionStats`, `edge-telemetry.ts`). `session-stats.test.ts`; Laravel `LinkCableEdgeTelemetryController`; live telemetry E2E: none. | Diagnostics expose normal/state-save/replay p95, rollback counts/depth, stalls, audio, SIO/scheduler, reconnects and epochs; host posts typed payloads to `GbaLinkRollbackTelemetryController` (`diagnostics.ts`, `telemetry.ts`, `emitTelemetry`). `telemetry.ts` unit coverage: none; Laravel `GbaLinkRollbackTelemetryController` feature tests. |
| Server admission and contract enforcement | Laravel validates GBA link room type, system, 2–4 seats, ROM metadata, TURN/Edge options and replay identity; Signal `ClassicNetplayAdmissionCapability` and `RoomLobbyHandler` own roster/phase broadcasts. `NetplayAdmissionCompatibilityTest`, `NetplayJoinOptionTest`; Signal `ClassicNetplayAdmissionCapabilityTest`, `RoomLobbyTest`. | Laravel capability endpoint signs the exact core/runtime/snapshot/protocol/player/delay tuple and Edge token endpoint signs relay authority; Signal `GbaLinkRollbackCapability` rejects identity mismatch before room creation. `GbaLinkRollbackCapabilityTest`, `GbaLinkRollbackCapabilityController` feature tests; Signal `GbaLinkRollbackCapabilityTest`. |
| Pro gating and transport availability | Drawer hides/locks Edge and multiplayer options unless the account's Pro capability allows them; classic P2P remains available (`link-cable-drawer.tsx`). `link-cable-drawer.test.tsx`. | 3P/4P rollback requires Edge when rollout says so; delay, Edge and room-speed controls are gated in the drawer (`rollbackRequiresEdge`, `canUseEdgeLink`, `canUseRoomSpeed`). `rollout.test.ts`; capability/Pro E2E: none. |

The checklist deliberately records gaps as `none`; those gaps are Phase 0 test work rather than
permission to remove the behavior.  In particular, no current browser test proves the complete
FireRed in-room save/export/single-player round trip for either mode, and no current run covers
the full 2P/3P/4P transport matrix.

## Appendix B: mGBA series

Phase 1 uses branch `recore-link` at `d881a25f90cd04b2ed5e0ce8db7854341d4dde01`, branched from `rebit-gba-rollback`. It is the rollback line's reviewed base `1b09700095fc2cfb3dd1346147b71aafedc1c50d` plus the 29 rollback commits; the Phase 1 recipe links only `Makefile.libretro`, so `rebit/emscripten/` remains unlinked until Phase 2. The source is built as one tree for single player and the future `link-mgba` extension.

The merge-base of `rebit-gba-rollback` and `rebit-gba-lockstep` is `1b09700095fc2cfb3dd1346147b71aafedc1c50d`. `git cherry rebit-gba-rollback rebit-gba-lockstep` reports four `+` commits (all four stable patch IDs are absent from the rollback tip):

| lockstep commit | stable patch ID | files/meaning | link-mgba decision |
| --- | --- | --- | --- |
| `1a894af5c848f5c4b61b66d012eb3e6e157274de` | `8c808ebf1bca892bc600a25ffe9e7274379bad75` | `rebit/emscripten` read-only memory export | No new dependency. Recore's native memory/RA layer supplies this without the old wrapper export. |
| `3537e90ff41e6a434857af79a9ed5c4e70924426` | `f348992851230695c0f99b0ae15c0b2762a60d46` | `src/gb/audio.c` GBA-only PSG interruption guard | No new GBA dependency; the same guard is already in rollback commit `231351046f`. |
| `3190358c20205ede109af1ba4945dd867ed8e127` | `efd5dd2b4bf3f01a15536068e84c376f8e41359c` | `rebit/emscripten` RetroAchievements bridge | No. Recore's native `recore_ra_*` bridge is the Phase 2 integration point. |
| `afd943a4c98c6f6935b3f606fc58b3ee7f2d6419` | `5962d6271f0bb5a2c3bf9fd1521e1f50872da8e8` | SIO driver serialization API, PSG/VBlank restore fixes, and the Classic spectator snapshot wrapper | Yes for the emulation behavior and caller-owned SIO serialization, but those source changes are already present in the rollback line (`231351046f`, `2a743a14ef`, `fb75ba136`); the spectator snapshot include is an old wrapper implementation and is not linked. |

All commits from `c758314` through `recore-link` are classified below. Paths under `src/` and `include/` are the emulation-side series for the single artifact; paths under `rebit/emscripten/` are wrapper/build/runtime code and are not linked by the Phase 1 recipe. The last column records whether an emulation edit can affect single-player timing, audio, serialization, GPIO/RTC, I/O or video.

| commit | subject | emulation paths (`src/`, `include/`) | wrapper paths (`rebit/emscripten/`) | single-player effect/risk |
| --- | --- | --- | --- | --- |
| `a418e3bc06` | Add mgba dual lockstep subsystem runtime and wrap-safe cycle handling | src/gba/sio/lockstep.c<br>src/platform/libretro/libretro.c | — | Timing/SIO plus the libretro dual frontend. Link-only branches are guarded; the ordinary single-player path is intended unchanged, with lifecycle/state gates covering the residual frontend risk. |
| `3aac8119c5` | Fix link scheduler transfer drain at trade save boundary | src/platform/libretro/libretro.c | — | Link scheduler assist in the libretro dual frontend. It is reached only when the link subsystem is active; no ordinary single-player emulation change expected. |
| `0748b49ec6` | wip | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/README.md<br>rebit/emscripten/src/mgba_demo.c<br>rebit/emscripten/src/mgba_remote.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `d2bdb60b9f` | wip | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_demo.c<br>rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `a40cd24f27` | Add visible-player load mode | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `5c17fd1557` | Make GBA link RTC deterministic | src/gba/cart/gpio.c | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c | GPIO/RTC: deterministic UTC is behind REBIT_DETERMINISTIC_RTC, which Phase 1 does not define. No GBA single-player change in this artifact; it is required by the future deterministic link wrapper. |
| `c84eee9a6f` | Fix queued GBA link transfer starts | include/mgba/internal/gba/sio/lockstep.h<br>src/gba/sio/lockstep.c | rebit/emscripten/src/mgba_dual.c | GBA SIO timing/queue state. Link-driver only; no ordinary single-player path. |
| `e9c5970575` | wip | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `e319e96eb0` | Add mGBA link cable detach export | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `c62575d527` | Handle sparse link cable player detach | — | rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `e9323fb746` | Add GB SIO lockstep support to the web link runtime | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `4a3a8fcc85` | Survive GB timing clock warps in the link runtime | — | rebit/emscripten/src/mgba_dual.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `1b09700095` | Complete real-game GB link scheduling | include/mgba/internal/gb/gb.h<br>src/gb/audio.c<br>src/gb/core.c<br>src/gb/gb.c<br>src/gb/sio/lockstep.c<br>src/gb/video.c | rebit/emscripten/src/mgba_dual.c | GB timing/audio/video interrupt scheduling and GB SIO. It can change GB/GBC single-player timing, audio, serialization-adjacent frame exits and video pacing; GBA single-player is unaffected by these GB paths. The GBA artifact still compiles the GB sources, so the GB compatibility gate is relevant. |
| `d392c356e6` | GBA SIO: park a lockstep player that catches the shared clock | src/gba/sio/lockstep.c | — | GBA SIO timing: parks a secondary at the shared clock. Link-driver only. |
| `c2b8d59cb6` | GBA SIO: clamp a non-positive lockstep reschedule as a backstop | src/gba/sio/lockstep.c | — | GBA SIO timing backstop. Link-driver only; superseded by the next commit. |
| `132a1602f8` | GBA SIO: drop the lockstep underflow clamp; parking makes it dead code | src/gba/sio/lockstep.c | — | GBA SIO timing: removes the now-dead clamp. Link-driver only. |
| `876195458e` | GBA: rebase negative CPU cycles when serializing | src/gba/serialize.c | — | Serialization: rebases a negative cooperative CPU offset into the saved timing fields. It changes bytes for rare mid-event states but preserves the timeline; single-player state-load compatibility is a required gate. |
| `1a7f4010a1` | GBA IO: do not fire SIO driver mode switches on deserialize | src/gba/io.c | — | I/O/state restore: prevents a link-driver mode callback during deserialize. No visible ordinary single-player change, but it changes state-load sequencing and is covered by the state gate. |
| `fe46a449e4` | GBA SIO: serialize the transfer-completion event exactly | include/mgba/internal/gba/serialize.h<br>src/gba/cart/gpio.c | — | GPIO/SIO serialization: records completion-event scheduling explicitly and restores signed offsets. It changes SIO state bytes/load behavior; ordinary single-player risk is limited to in-flight SIO states. |
| `0c024fa50a` | GBA IO: serialize SIOMLT_SEND | src/gba/io.c | — | I/O serialization: includes SIOMLT_SEND. It can change serialized bytes and restored link latches; no ordinary gameplay path unless a state is taken mid-transfer. |
| `21feb40a3a` | GBA SIO: deschedule the lockstep event before restoring it | src/gba/sio/lockstep.c | — | GBA SIO timing/state restore: deschedules before restoring the link event. Link-driver only. |
| `6a6628c3f3` | GBA SIO: discard stale lockstep transfer starts | src/gba/sio/lockstep.c | — | GBA SIO timing: rejects stale transfer starts. Link-driver only. |
| `231351046f` | Add isolated whole-link rollback runtime | include/mgba/internal/gba/sio/lockstep.h<br>src/gb/audio.c<br>src/gba/sio/lockstep.c | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_link_rollback.c | Adds caller-owned link-driver serialization and GBA-only early-exit handling for shared PSG code. The GBA SIO portion is link-only; the GB audio early-exit path can alter GB/GBC single-player frame pacing and is covered by the GB compatibility risk above. |
| `8b7791412c` | Fix rollback framebuffer attachment | — | rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `dddc91a1db` | Revert "Fix rollback framebuffer attachment" | — | rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `2a743a14ef` | GBA Video: preserve VBlank stall state on deserialize | src/gba/video.c | rebit/emscripten/src/mgba_link_rollback.c | Video serialization: preserves the VBlank stall mask and VCOUNT on load. It can alter post-state-load GBA video timing; judged a targeted rollback/state bug fix and gated by frame/state traces. |
| `fb75ba1362` | GBA Audio: restore exact PSG rollback state | src/gba/audio.c | — | Audio serialization: restores live PSG fields after register-derived reconstruction. It can alter post-state-load GBA audio trajectory; judged a targeted rollback/state bug fix and gated by audio hashes. |
| `efc7b3050b` | Build: bump GBA rollback core identity | — | rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `c68f51887d` | Test: harden rollback ring and SIO proof access | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `33289e3394` | Test: prove mid-transfer state and hot-path allocation | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_link_rollback.c<br>rebit/emscripten/src/rebit_alloc_probe.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `dbf248b2bc` | Docs: record rollback provenance and MPL obligations | — | rebit/emscripten/PATCH_AUDIT.md<br>rebit/emscripten/README.md | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `56bf4d1e34` | GBA Audio: preserve omitted PSG rollback state | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/README.md<br>rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `a0e76067a6` | Docs: audit build 6 PSG rollback fix | — | rebit/emscripten/PATCH_AUDIT.md | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `9244404413` | GBA: optimize four-player rollback replay | include/mgba/internal/gba/audio.h<br>src/gba/audio.c | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/README.md<br>rebit/emscripten/src/mgba_link_rollback.c | Audio output optimization: adds a wrapper-controlled output-buffer disable flag. The default is false, so Phase 1 single-player output is unchanged; only rollback replay output work is affected. |
| `59236d364e` | Docs: audit build 7 replay optimization | — | rebit/emscripten/PATCH_AUDIT.md<br>rebit/emscripten/README.md | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `8560297e62` | GBA Video: preserve visible rollback frames | — | rebit/emscripten/README.md<br>rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `e9e17d4f92` | Docs: audit build 8 replay rendering fix | — | rebit/emscripten/PATCH_AUDIT.md | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `f6987545d9` | GBA Video: skip non-visible normal frames | — | rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `07b1455fcd` | Docs: audit build 9 render optimization | — | rebit/emscripten/PATCH_AUDIT.md<br>rebit/emscripten/README.md | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `76f0fe088d` | Expose read-only emulator memory access | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_dual.c<br>rebit/emscripten/src/mgba_link_rollback.c | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
| `734331ffcb` | Fix rollback across GBA save writes | src/gba/sio/lockstep.c | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/README.md<br>rebit/emscripten/src/mgba_link_rollback.c | GBA SIO timing: avoids re-waiting an already-waiting coordinator during save writes. Link-driver only. |
| `d881a25f90` | Add RetroAchievements bridge to GBA rollback core | — | rebit/emscripten/CMakeLists.txt<br>rebit/emscripten/src/mgba_link_rollback.c<br>rebit/emscripten/src/mgba_ra_bridge.c<br>rebit/emscripten/src/mgba_ra_bridge.h | Wrapper/build/docs only; no emulation-code change and no single-player emulation effect. |
