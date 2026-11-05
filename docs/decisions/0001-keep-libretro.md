# 0001: Keep libretro as the emulator core API

Status: accepted (2026-11-06)

## Context

Rebit runs about 20 emulator cores, all libretro. A custom emulator API would mean
porting and maintaining every emulator core.

## Decision

Recore is a libretro **frontend**. Emulator cores stay unmodified libretro cores, built
statically, apart from the small patches Rebit already carries (determinism, link, mic).
Rebit-specific features are optional extensions on top, never a replacement for
`retro_*`.

## Consequences

- Upstream emulator core updates stay cheap.
- Recore must implement every environment call Rebit's emulator cores use
  ([architecture.md §4.2](../architecture.md#42-environment-coverage)).
- Anything libretro cannot express (multi-console, radio) is an extension declared in
  the manifest.
