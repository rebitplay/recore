# 0002: Thin native layer, rich TypeScript host

Status: accepted (2026-11-06)

## Context

RetroArch puts drivers, menus, config and timing in C, compiled into every emulator core.
That is where most of its 3 MB per artifact comes from, and every change needs a rebuild
of every emulator core.

## Decision

The native layer only runs the emulator core and exposes data. Video, audio output,
timing, files, state containers, RA transport and capture live in TypeScript, shared by
all artifacts.

## Consequences

- Artifacts shrink to emulator core + a small layer.
- Host fixes ship without rebuilding emulator cores.
- The hot path must avoid JS/WASM crossings: shared structs, one `run_frame` call per frame.
