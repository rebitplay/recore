# 0004: One artifact per emulator core for every mode

Status: accepted (2026-11-06)

## Context

Netplay systems ship two builds of the same emulator core (RetroArch and
`retro_lockstep`) and convert states between them. Link cable and NDS ship further
special builds.

## Decision

Each emulator core has one Recore artifact used for single player, netplay, spectator,
replays and stream rooms. Independent consoles are separate instances of one compiled
module. Consoles linked inside the emulator core (mGBA SIO, melonDS LocalMP) use the
`multi` extension of that same artifact.

## Consequences

- No state handoff between runtimes; joining netplay from single player is a state
  transfer, not a runtime switch.
- The artifact must pass the determinism proof to be used for netplay. The result is
  recorded in the artifact's manifest (`proofs`), not reported by the binary.
- Determinism patches apply to single player too, and are part of the artifact identity.
