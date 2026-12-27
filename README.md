# Recore

Recore is Rebit's own **libretro frontend for the web**: one small runtime that runs
every Rebit emulator core in the browser for normal play, netplay, link cable, local
wireless, spectating and replays.

It replaces RetroArch + Nostalgist. Emulator cores stay standard **libretro cores**; only
the frontend changes.

Recore is **WASM and web technology only**: the same code runs in browsers and in the
Android and iOS app WebViews, single-threaded by default, with SharedArrayBuffer as an
optional optimization. Rebit owns everything except the emulator cores, so it can fix and
optimize every part itself.

> Status: **design**. This repository holds the vision and architecture first. No code
> yet. RetroArch keeps running production until each system passes the migration gate.

## Documents

| Document | What it covers |
| --- | --- |
| [Vision](docs/vision.md) | Why Recore exists, goals, non-goals, principles, end state |
| [Architecture](docs/architecture.md) | Layers, native C layer, TypeScript host, Worker model, video, audio, input, states, modes, build, versioning, testing |
| [ABI](docs/abi.md) | Draft of the `recore_*` exports and shared memory structs |
| [Systems](docs/systems.md) | Every system Rebit supports and what it needs from the frontend |
| [Roadmap](docs/roadmap.md) | Migration waves, gate per system, rollout and retirement of RetroArch |
| [Decisions](docs/decisions/) | Architecture decision records |

## Names

| Thing | Name |
| --- | --- |
| This project | **Recore** |
| fceumm, snes9x, melonDS… | **emulator core** |
| C exports | `recore_*` |
| Module factory | `createRecoreModule` |
| Artifacts | `https://f.rebit.cc/cores/recore/<emulator-core>_recore_<build>.{js,wasm,manifest.json}` |
| ABI identity | `recore-abi-<n>` |

## Planned layout

```
recore/
├── docs/                 vision, architecture, ABI, systems, roadmap, decisions
├── native/               C frontend (libretro host) compiled into each artifact
│   ├── include/          libretro.h (frozen copy), recore.h (public ABI)
│   └── src/              core, env, video, audio, input, state, options, disk, vfs, ra, ext/
├── host/                 TypeScript host package (Worker runtime, renderer, audio, input, codecs)
├── recipes/              one build recipe per emulator core (source, commit, patches, flags)
├── tools/                build, manifest, publish and proof scripts
└── tests/                native, headless WASM, determinism, state compatibility, benchmarks
```

## Related repositories

| Repository | Relationship |
| --- | --- |
| `rebit-client` | Main consumer. Today: RetroArch via `src/console/runtime/nostalgist/`, netplay via `src/console/lib/retro-lockstep/` |
| `build-cores` | Current RetroArch builds and `src/retro_lockstep/retro_lockstep.c`, the starting point of Recore |
| `rebit-crab` | The API: system → emulator core config, play config, netplay identities |
| `rebit-signal` | Room capabilities and netplay identities |
| `edge-link` | Lockstep and rollback transport |
