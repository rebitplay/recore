# 0003: Run emulation in a Worker

Status: proposed; the wave 0 spike confirms iOS support.

## Context

Today emulation runs on the main thread with React, so UI work, garbage collection and
network handling cause dropped frames, especially on phones.

## Decision

Emulation, rendering (OffscreenCanvas + WebGL2) and file setup run in a dedicated Worker.
The main thread keeps input listeners, the Gamepad API, the AudioWorklet and the UI.
A `main` profile runs the same host code on the main thread for browsers without
WebGL2 on OffscreenCanvas.

## Consequences

- Smoother frame pacing independent of the page.
- Input and audio cross threads by messages, which must work on every device;
  SharedArrayBuffer is an optional speed-up, never required (phones may not be
  cross-origin isolated).
- Netplay engines talk to the console through an async API.
