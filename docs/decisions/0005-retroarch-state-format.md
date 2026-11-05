# 0005: Keep RetroArch's state format

Status: accepted (2026-11-06)

## Context

Users have local and cloud save states made by RetroArch: RZIP-compressed (mostly before
build-cores RetroArch commit `6702fb91eb`, 2026-08-26) and plain `RASTATE` after.

## Decision

Recore reads RZIP, plain `RASTATE` v1 and raw emulator core data, and writes plain
`RASTATE` v1 with `MEM ` and, when RA is active, `ACHV` (`rc_client` progress, the same
data RetroArch writes). `RPLY` is skipped. The container is handled in TypeScript.

## Consequences

- Old states keep loading; new states load in the RetroArch fallback.
- The real compatibility risk is the emulator core version, so Recore artifacts use the
  same emulator core commits as the RetroArch builds they replace, and every upgrade
  runs the state corpus test.
