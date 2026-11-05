# Tools

- `build.mjs recipes/<emulator-core>.json`: builds `<emulator-core>_recore_<build>.{js,wasm,manifest.json}`
  into `build/out/`. Needs Emscripten 3.1.74 on the PATH (`source ~/Code/emsdk/emsdk_env.sh`).
- `test-native.sh`: native tests of the C layer against a stub core (gcc), then the same tests as
  WASM with ASan, UBSan and LeakSanitizer when `emcc` is on the PATH.
- Headless artifact tests: `node --test 'tests/wasm/*.test.mjs'` (after building).
