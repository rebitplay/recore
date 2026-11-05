# 0006: The TypeScript host lives in rebit-client

Status: accepted (2026-11-06)

## Context

The architecture placed the TypeScript host in this repository as a package. rebit-client is
built by Cloudflare from its own repository only, so a private package or git dependency would
complicate every deploy, and the host changes together with the client's console code anyway.

## Decision

The host lives in `rebit-client/src/console/runtime/recore/`. This repository keeps the native
layer, recipes, build tools, headless tests and artifacts. The ABI (`native/include/recore.h`,
`recore_structs.h`) is the contract between them; the host checks `recore_abi_version()` and
refuses any other version.

## Consequences

- Host fixes ship with the client, without a package release.
- An ABI change needs a matching host change in rebit-client before the artifact is published.
- The headless Node tests here use a minimal harness (`tests/wasm/harness.mjs`), not the host.
