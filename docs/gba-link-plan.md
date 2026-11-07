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

### 2.3 One engine for both modes

- `lib/gba-link-rollback/engine.ts` and `frame-loop.ts` become the single link engine over a
  Recore runtime that implements `GbaLinkRollbackRuntime`, then over a narrowed interface once
  the old runtime is gone.
- **Lockstep becomes the engine with prediction off** (max rollback 0, advance only with every
  seat's confirmed input, the same input-delay control). It replaces `mgba_dual` and the host-tick
  protocol. The room type `gba_link_cable` stays the product's "Classic" choice, with the same
  menus, waiting room and limits, but rides the rollback protocol and transports (P2P star,
  Edge). That's a Laravel and Signal change, part of the identity release.
- **Mode choice** stays the player's (lockstep default), plus a guard: rollback isn't offered at
  player counts or on devices where the measured replay cost doesn't fit the frame budget.
- Feature parity, both modes: waiting room and **Start from** checkpoints, Signal seat recovery,
  epoch restart, spectators (native snapshot transfer), replay recording and the replay viewer,
  RetroAchievements, RTC epoch, room speed, telemetry, fault handling. Phase 0 produces the
  complete parity list from both hooks; nothing on it may be lost.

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
written report. Agents are Codex (gpt-6-astra, reasoning max) in their own Herdr tab, worktrees
per repo, with the `flock` build and Chrome locks.

### Phase 0: baseline and harness (no product change)
1. Feature parity list from both hooks (every user-visible and protocol behaviour), committed as
   a checklist in this doc.
2. A link perf harness on the current cores: 2P/3P/4P, lockstep and rollback, two Chromium
   processes over loopback Signal/Edge (the existing `test:e2e:gba-rollback-recovery` setup),
   recording frame cost p95, 8-frame replay p95, presented frames per second, stalls,
   input-to-wire latency, memory. Real GPU, and CPU throttle 4× as a phone stand-in. Results are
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

### Phase 3: host and engine on Recore
1. Runner link mode, display grid, audio, stats; both profiles.
2. A Recore `GbaLinkRollbackRuntime` and the engine on it; lockstep = prediction off.
3. Determinism across environments: the same traces give identical confirmed hashes on Worker
   and main, Chromium, Firefox and WebKit (Playwright WebKit for the iOS WebView).

### Phase 4: rooms on Recore, behind the server switch
1. `use-gba-link-rollback` and the lockstep path drive the Recore engine for the new identity;
   the old paths remain for the old identity.
2. Laravel `gba_link_recore` rollout and Signal capability for `recore-gba-link-1` (GBA rollback
   release contract: Laravel `config/services.php` + `.env.example`, Signal
   `GbaLinkRollbackCapability` + `.env.example`, client rollout and artifact references, manifest
   — together, and Signal never on an older default).
3. Full E2E on loopback: 2P/3P/4P × lockstep/rollback × P2P/Edge, waiting room, Start from,
   recovery, spectator, replay record and playback (new and old replays), achievements, leave and
   back to single player, **save export gate**.
4. Preview on NetBird for the user: two devices, including the user's phone, both modes.

### Phase 5: release (each step needs the user's go)
1. Upload `mgba_recore_3` (or its successor) and push the four repositories in contract order; Signal restart and
   live env check before room tests (AGENTS.md).
2. OTA with both runtimes; the server switch is off (old identity).
3. Server switch: staff only → 10% → 50% → 100%, watching rollback telemetry and room abandon
   rates per step; any regression → switch off.
4. Removal of the old runtimes per §2.5, as its own release.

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
latency), on desktop with a real GPU, with 4× CPU throttle, and on the user's phone via the preview
stats overlay.

| Metric | 2P lock | 2P rb | 3P lock | 3P rb | 4P lock | 4P rb |
| --- | --- | --- | --- | --- | --- | --- |
| Baseline (Phase 0) | | | | | | |
| Recore (Phase 3/4) | | | | | | |

Correctness gates: §2.1 single-player gates, the Phase 2 native proofs, cross-runtime and
cross-browser confirmed-hash equality, the full Phase 4 E2E matrix, and the save export gate.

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
