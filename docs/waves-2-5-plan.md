# Waves 2–5: execution plan (2026-11-06)

Waves 0 (NES) and 1 (GBA) are done ([roadmap.md](roadmap.md)). This plan runs waves 2–5 and
records the decisions taken while preparing them.

## What still depends on RetroArch

Only **single-player** games: `use-emulator.ts` launches `Nostalgist.prepare` (RetroArch). Every
room runtime already runs on Rebit's own standalone WASM modules, built from Rebit forks with
Rebit's own C frontends, without RetroArch:

| Mode | Runtime today |
| --- | --- |
| GBA link cable (2–4) | `mgba_dual_libretro_6` (`createMGBAModule`, `_rebit_mgba_dual_*`) |
| GB/GBC link cable | `mgba_gb_link_libretro` |
| GBA link rollback | `createMGBALinkRollbackModule` (`gba-link-rollback-13`) |
| Retro lockstep / rollback / spectator / replays | `retro_lockstep` modules (`rl_*`, `retro-lockstep-8`) |
| NDS cloud, local wireless, Download Play, cross-ROM | `melonds_dual` modules |

## Decision: room runtimes keep their identities

Waves 2 and 4 (netplay) do **not** swap the room runtimes for Recore artifacts in this pass.
Replacing them changes every room identity (Laravel, Signal, client, manifest together), needs a
production Signal restart, and splits old and new clients into rooms that cannot meet during the
OTA rollout. It gains nothing a player can see, because those runtimes are already Rebit-owned and
RetroArch-free, and it puts the most-used feature at risk (about 13,000 GBA link rooms a month).
Consolidating them onto Recore artifacts is a separate project with its own release contract.

What waves 2 and 4 deliver for netplay instead: every room mode works from a Recore single-player
session. Entering a room, carrying SRAM and states into it, saving inside it, and coming back to
single player on Recore all work, with the existing local two-browser proofs passing while the
Recore flag is on.

## Decision: GB/GBC stay on SameBoy

The roadmap left open whether GB/GBC single player moves to mgba. They stay on SameBoy, with a
Recore SameBoy artifact. Moving them to mgba would orphan every SameBoy state players have (for
example Pokémon Gold) for no gain.

## Work split

Each emulator core gets a Recore artifact built from the exact source production runs today, so
states stay compatible:

| Wave | Core | Production source |
| --- | --- | --- |
| 3 | melonds | `rebitplay/melonDS#rebit`, build `melonds_libretro_20261028` (+ WFC build) |
| 4 | snes9x | `rebitplay/snes9x` 5a40cd5 (`raw-video-2` manifest) |
| 4 | genesis_plus_gx | `rebitplay/Genesis-Plus-GX` 0fe7db7 (`raw-video-2` manifest) |
| 4 | pcsx_rearmed | `rebitplay/pcsx_rearmed` 8d91fbd (`raw-video-2` manifest) |
| 4 | sameboy | `rebitplay/SameBoy#libretro` (production build in `STANDARD_CORE_BUILD`) |
| 5 | mupen64plus | `rebitplay/mupen64plus-libretro` 6b77e9b |

Hardware rendering (melonDS's OpenGL renderer, which the Android app uses, and mupen64plus) is
built once, with the N64 work: `SET_HW_RENDER` in the native layer, plus a WebGL2 context shared
with the host in both host profiles. melonDS ships its software renderer first and gets GL on top.

Agents work in parallel, each in its own git worktree of `recore` (`recore-wt/<core>`) and of
`rebit-client` (`rebit-client-wt/<core>`, from the `recore` branch), with its own E2E port
(`PLAYWRIGHT_BASE_URL`). Real test material from a staff library lives outside the repos in
`/tmp/rt-fixtures` (ROMs, production states and SRAM, BIOS). No commercial content is committed:
committed tests use generated cartridges, and real-game checks are local scripts that skip
without the fixtures.

Integration, the gate per system ([roadmap.md](roadmap.md#gate-per-system)) and the final report
are done in wave order: 2, 3, 4, 5.

## Gate evidence per system

- Headless: boot, picture, sound, input, SRAM restore, states, determinism, slots.
- Production compatibility: real production states (RZIP) load on Recore; Recore states and SRAM
  load on the production RetroArch build.
- rebit-client E2E on `/play`: the console scenarios used for NES and GBA.
- Real games from `/tmp/rt-fixtures` in the browser, checked by eye.
- Netplay: the system's room modes start from a Recore session, with states and saves handed over
  both ways.

## Licences

snes9x and Genesis Plus GX have non-commercial licences. Rebit already ships both through
RetroArch, and Recore builds the same sources, so the move does not change the situation. It is
noted for the owner and does not block the port.
