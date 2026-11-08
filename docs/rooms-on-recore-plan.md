# Every room mode on Recore

Status: plan (2026-11-07). The GBA link part is detailed in
[gba-link-plan.md](gba-link-plan.md); this document covers every room mode, the shared
foundation, the order, and the release gate.

**Rule set by the user: nothing reaches production until it works 100%.** "100%" is defined in §6
as a concrete gate. The Laravel server switch (§5) exists only as a safety net after that gate;
it is not a way to test on players.

## 1. What still runs outside Recore

Single player runs on Recore for every system (live since OTA v2.1.179). Rooms start from and
return to Recore single player, but the room itself still loads a separate Rebit core:

| Room mode | Core today | Client code | Rooms (30 days) |
| --- | --- | --- | ---: |
| GBA link, lockstep (default) | `mgba_dual_libretro_6` | `use-gba-link-cable.ts` (8.1k lines) | ~12,200 |
| GBA link, rollback | `gba-link-rollback-13` | `use-gba-link-rollback.ts` (5k), `lib/gba-link-rollback/*` | ~900 |
| GB/GBC link | `mgba_gb_link_libretro` | the GB branch of `use-gba-link-cable.ts` | ~100 |
| NDS Local Wireless (cooperative-v1, cross-ROM cooperative-5) | `melonds_dual` | `use-nds-local-wireless.ts`, `lib/nds-local-wireless/*` | ~160 |
| NDS rollback (`rollback-v1`, needs SharedArrayBuffer) | `melonds_dual` deterministic build | `lib/nds-rollback/*` (worker, engine) | few |
| NES/SNES/Genesis/SMS/GG/C64 lockstep | `fceumm_lockstep`, `snes9x_lockstep`, `genesis_plus_gx_lockstep_9`, `vice_x64_lockstep` (`retro-lockstep-8`) | `use-retro-lockstep.ts` (4.2k), `lib/retro-lockstep/*` | ~400 with rollback |
| Same systems, rollback | same lockstep cores | `use-retro-rollback.ts` (4.2k), `lib/retro-rollback/*` | (above) |
| Spectators, replays | each mode's core | `lib/spectator/*`, `lib/replay/*`, `lib/link-cable/replay-*` | — |
| Stream rooms (host streams video) | already Recore on the host | `use-netplay.ts` | ~400 |

Re-pull the room numbers (read-only production stats) before each project starts.

So today there are **three rollback engines** (GBA, retro, NDS), **three lockstep paths**, and
**seven room cores**, each with its own frame loop, audio, canvas and diagnostics.

## 2. Target

- **One artifact per emulator core for every mode** (decision 0004): `mgba_recore_N`,
  `melonds_recore_N`, `fceumm_recore_N`, `snes9x_recore_N`, `genesis_plus_gx_recore_N`,
  `vice_x64_recore_N`. The determinism patches move into them; the determinism proof is
  recorded in each manifest (`proofs`).
- **Linked consoles** (mGBA SIO, melonDS LocalMP) use the `multi` extension plus a per-core
  link extension (`link-mgba`, `wireless-melonds`): N consoles in one WASM memory, deterministic,
  whole-link snapshots in an in-memory ring.
- **Independent consoles** (NES/SNES/Genesis/C64 netplay) are one console per artifact instance
  with `recore_slot_*` rollback slots (already in the ABI) and `recore_state_hash`.
- **One room engine** in TypeScript, used by every mode: input history, prediction, rollback,
  confirmed hashes, input delay, stalls, epochs and recovery points. Lockstep is the same
  engine with prediction off. Per-system adapters provide only input encoding (buttons, touch,
  keyboard, analog), the number of consoles, and how a snapshot is taken (whole link or one
  console).
- **One host path**: the Recore runner's room mode (pacing, display grid, shaders, audio with
  rollback replacement, stats overlay) in both profiles, Worker and main. The default per mode
  is decided by measurement.
- **Transports and server contracts stay**: P2P star, TURN, Edge, Signal waiting room, seat
  recovery, Laravel capabilities. They change only where an identity or a wire format changes.
- **Spectators and replays on Recore**: a spectator is a Recore instance fed confirmed inputs
  (or snapshots), and a replay is an input log played on the same artifact. Old recordings keep a
  frozen replay-only loader for their old cores.

## 3. Foundation (before the per-mode projects)

Built once, used by every project; driven by GBA link because that's 93% of rooms.

### F1. Room engine
- Start from `lib/gba-link-rollback/engine.ts` (newest, has Edge authority, recovery points and
  replay capture) and fold in what `lib/retro-rollback/engine.ts` and `lib/nds-rollback/engine.ts`
  have and it lacks: list every feature of the three engines side by side (input coalescing,
  clock sync, startup sync, stability policy, confirmed audio, frame ring). Nothing may be lost.
- The interface towards the core is one `RoomRuntime` (frame, slot save/load/hash,
  export state, per-seat input, run frame with video/audio/replay flags, per-seat save data)
  implemented by a Recore adapter. Unit tests run the engine against a fake deterministic runtime
  and against real artifacts in Node.

### F2. Runner room mode
- Room mode in `runner.ts`: the engine drives frames, the runner presents and plays. Rollback
  and replay happen in the runner's thread. Packets reach a Worker through a dedicated
  MessagePort.
- Screen grid for linked consoles and spectators, the local console large, through the WebGL2
  display. Audio: local console only, with replacement after rollback.
- The stats overlay gains room numbers: rollbacks, depth, replay ms p95, stalls,
  waiting-for seats, input-to-wire latency.

### F3. Native extensions
- `multi`: N instances of the emulator core in one module (instance select, per-instance input,
  frame, audio, memory, saves).
- `link-mgba` (GBA and GB/GBC SIO) and `wireless-melonds` (LocalMP), each carrying the existing
  proven behaviour of the current room cores.
- Additive to `recore-abi-1`. Documented in `abi.md`, with native tests and sanitizers.

### F4. Test and measurement harness
- A loopback room harness for all modes, 2 to 4 seats (browser contexts or processes), real
  Signal and Edge on 127.0.0.1, which cleans up every process it starts.
- Golden input traces per game with confirmed-frame hashes, recorded on today's cores.
- A perf recorder (the same metrics for every mode) and the save-export gate for every mode
  that has battery saves.

## 4. Projects, in order

Each project gets its own detailed plan doc (like `gba-link-plan.md`), its own identity, and its
own release. A project starts only after the previous one is released and stable.

### P1. GBA link (lockstep and rollback): see `gba-link-plan.md`
Phases 0 to 5 there. It delivers F1 to F4 as the first users of them. New identity
`recore-gba-link-1`.

### P2. GB/GBC link
Status (2026-11-08): built in `mgba_recore_5` (`docs/abi.md`, "Game Boy rooms"); equivalent to
`mgba_gb_link` and faster; GB/GBC rooms on Recore speak link protocol 5.
- Same `link-mgba` extension, in GB mode (the mGBA tree already has GB link scheduling:
  `e9323fb74`, `4a3a8fcc8`, `1b0970009`).
- Single player stays on SameBoy (decision in `waves-2-5-plan.md`). Battery saves cross between
  SameBoy single player and mGBA link, as they do today. Gate: an in-room Pokémon Gold/Crystal
  save exports and loads in SameBoy single player.
- Games: Pokémon Red/Blue/Yellow/Gold/Silver/Crystal trade and battle, Tetris 2P, plus the
  most-played GB link games from production data.

### P3. NDS rooms
- `melonds_recore_N` with `multi` + `wireless-melonds`, replacing `melonds_dual` for cooperative-v1
  and cross-ROM cooperative-5 (per-seat cartridges, from the NDS cross-ROM work).
- NDS rollback without SharedArrayBuffer, so it works in phone WebViews: snapshots in WASM
  memory (no shared memory), deterministic profile flags in the artifact, measured replay cost.
  Rollback is offered only where it fits the frame budget; cooperative lockstep always works.
- Microphone in rooms (Recore `mic` extension), touch input in the engine adapter, both screens
  in the grid, WFC stays single player.
- Gate: Pokémon (HG/SS, Platinum, B/W) Union Room and trade, Mario Kart DS local race, the
  cross-ROM pairs from the cooperative-5 work, a 30-minute soak.
- NDS Download Play is deliberately gone; if it returns, it's a new design on this foundation.

### P4. Retro lockstep and rollback (NES, SNES, Genesis/SMS/GG, C64)
- Fold the determinism patches of `fceumm_lockstep`, `snes9x_lockstep`,
  `genesis_plus_gx_lockstep_9` and `vice_x64_lockstep` into the single Recore artifacts, each
  bumped once, with the `abi.md` migration table (`rl_*` → `recore_*`, RASTATE in the host,
  `vice-trailer` extension). Single-player gates as in GBA Phase 1: every existing state and save
  loads, traces match, perf equal or better.
- `use-retro-lockstep` and `use-retro-rollback` run on the room engine.
- Keep the current features: multitap (SNES 3 to 4 players), Zapper and Super Scope where
  netplay supports them, C64 keyboard, RetroAchievements, confirmed audio.
- Gate: the existing product specs (`nes-rollback-product`, `genesis-rollback-product`,
  `rollback-*`) pass on Recore, plus golden traces per system across Chromium, Firefox and
  WebKit.

### P5. Spectators and replays
Done inside each project for its mode. P5 is the final pass:
- every replay format plays (new ones on Recore, old ones on the frozen loader);
- the admin replay viewer forks (`replay-fork`) on Recore;
- the CI `admin-replay-viewer` specs are fixed (they already fail on `main` and must pass before
  P1 ships).

### P6. Removal
Removing each old room core is its own release, only after §5 step 4. When everything is gone:
- one rollback engine, no `coreAssetUrl` room cores;
- the client keeps only the frozen replay loaders;
- `build-cores` keeps building them only for replays.

## 5. Release process (per project)

1. **Gate §6 passes in full.** I verify it myself (repo, tests, real sessions), and the user tests
   the preview on two devices, their phone included. No production change before that.
2. **Ship dark.** Upload the artifacts (each upload needs the user's go), then push the
   repositories in the release-contract order:
   - Laravel `config/services.php` and `.env.example`;
   - Signal capability and `.env.example`;
   - client and manifest.
   Restart Signal and check that its live env matches Laravel. Then release the OTA. The server
   switch stays off, so every room keeps using the old core and players see no change.
3. **Turn it on**, in stages: staff → 10% → 50% → 100% of new rooms. Each stage runs for at least
   24 hours with the telemetry checked: desync, stall, fault, abandon and room-length rates. Any
   regression means switch off; the client needs no OTA for that.
4. **Remove the old core** once the new identity has hosted 100% of new rooms for 14 days with
   telemetry equal or better and app OTA adoption covering active players. That's a separate
   release.

## 6. "100% working": the gate before production

All of these, for the project's modes, with results written down and re-run by me:

1. **Parity:** every item of the project's parity checklist works, each one tested or, where a
   test can't reach it, checked by hand with notes.
2. **Saves:**
   - Export in-game save works in every mode and player count, exports a confirmed frame, and
     the file loads in single player with the progress.
   - Nothing uploads automatically, and link states never reach single player.
3. **Determinism:**
   - golden traces give identical confirmed hashes on old and new (or each difference is
     explained by a listed fix);
   - identical hashes across Worker and main, and across Chromium, Firefox and WebKit;
   - 1-hour soaks with zero desyncs, for each player count.
4. **Rooms:** the full E2E matrix on loopback passes three times in a row with no flaky retries:
   - player counts × lockstep/rollback × P2P/Edge;
   - waiting room, Start from, Signal seat recovery, epoch restart, leave and back to single
     player;
   - spectator, replay record and playback (new and old), achievements.
5. **Compatibility:**
   - old client with old identity and new client with both runtimes meet in a room (the new
     client joins old rooms);
   - turning the server switch on and off mid-session doesn't break running rooms.
6. **Performance:**
   - every metric equal to or better than the Phase 0 baseline, per mode and player count;
   - measured on a desktop real GPU (no CPU-throttle runs for now, user 2026-11-07) and on the user's phone via the
     stats overlay.
7. **Real devices:** the user plays on the preview, at least 2P on two devices including a phone,
   in each mode, and confirms.
8. **Clean CI:** the client's `Verify client` workflow is green. Its long-failing specs are fixed
   before P1 ships.

## 7. How the work is run

- Claude agents (not Codex), each with a narrow task and a written brief. Browsers only through
  the Chrome lock, builds through the build lock, servers on loopback, and every agent stops what
  it starts.
- One browser-heavy agent at a time. Native and build work may run beside it.
- I verify each agent's result before it counts, and report to the user per phase.
- No push, upload, tag or production change without the user's go each time.
