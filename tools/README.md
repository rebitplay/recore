# Tools

- `build.mjs recipes/<emulator-core>.json`: builds `<emulator-core>_recore_<build>.{js,wasm,manifest.json}`
  into `build/out/`. Needs Emscripten 3.1.74 on the PATH (`source ~/Code/emsdk/emsdk_env.sh`).
  Native sources a recipe lists in `nativeCoreSources` (the `link-mgba` extension) are compiled
  with the emulator core's own make flags (`recipe-source.mjs`).
- `test-native.sh`: native tests of the C layer against a stub core (gcc), then the same tests as
  WASM with ASan, UBSan and LeakSanitizer when `emcc` is on the PATH. With
  `REBIT_FIXTURES=/tmp/rt-fixtures` it also tests the `link-mgba` extension against the real mGBA
  core: natively (the mgba recipe's source built by `native-core.mjs`) and, after `build.mjs
  recipes/mgba.json`, as WASM with the sanitizers.
- `test-n64-sp-dma.sh [source folder]`: the mupen64plus recipe's SP DMA (CPU registers and LLE RSP)
  on local arrays against the hardware's 4 KB wrap and the end of RDRAM (gcc or clang, no cartridge); with emcc on PATH
  also as WASM with AddressSanitizer.
- `native-core.mjs recipes/<emulator-core>.json <dir> [cc]`: the recipe's emulator core built
  natively with its `nativeTest` make arguments, for `test-native.sh`.
- Headless artifact tests: `node --test 'tests/wasm/*.test.mjs'` (after building). The link test
  `tests/wasm/mgba-link.test.mjs` needs `REBIT_FIXTURES` and, for its equivalence check, build-cores'
  `gba-link-rollback-13` next to this checkout (or `REBIT_GBA_LINK_ROLLBACK_13`).
- `make-pc98-font.mjs <NP2kai checkout> <8x16rk.bdf> <jiskan16.bdf> <font.bmp>`: the PC-98 character
  ROM image np2kai reads as `/system/np2kai/font.bmp`, from the X.Org `font-sony-misc` and
  `font-jis-misc` bitmap fonts and the emulator's own tables for the NEC-specific characters.
