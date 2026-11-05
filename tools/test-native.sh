#!/usr/bin/env bash
# Native tests of the Recore layer against a stub libretro core (gcc or clang, no Emscripten).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${TMPDIR:-/tmp}/recore-native-tests"
# the stub core's microphone, for the `mic` extension
mic=(-DRECORE_MIC_PUSH=stub_mic_push -DRECORE_MIC_SET_ACTIVE=stub_mic_set_active -DRECORE_MIC_SAMPLE_RATE=44100)
mkdir -p "$out"
cc="${CC:-cc}"
# sanitizers when the toolchain has their runtimes (set RECORE_SANITIZE=0 to skip)
sanitize=()
if [ "${RECORE_SANITIZE:-1}" = "1" ] && echo 'int main(void){return 0;}' | "$cc" -x c - -fsanitize=address,undefined -o "$out/probe" 2>/dev/null; then
    sanitize=(-fsanitize=address,undefined -fno-omit-frame-pointer)
fi
"$cc" -std=c11 -D_POSIX_C_SOURCE=200809L -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter \
    "${sanitize[@]}" "${mic[@]}" \
    -I"$root/native/include" -I"$root/native/vendor/xxhash" \
    "$root"/native/src/*.c "$root/tests/native/stub_core.c" "$root/tests/native/test_native.c" \
    -o "$out/test_native"
"$out/test_native"

# The same tests as WASM with AddressSanitizer, UndefinedBehaviorSanitizer and LeakSanitizer,
# when Emscripten is on the PATH (source emsdk_env.sh first).
if command -v emcc >/dev/null 2>&1; then
    emcc -std=c11 -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter -fsanitize=address,undefined \
        -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 "${mic[@]}" \
        -I"$root/native/include" -I"$root/native/vendor/xxhash" \
        "$root"/native/src/*.c "$root/tests/native/stub_core.c" "$root/tests/native/test_native.c" \
        -o "$out/test_native.js"
    node "$out/test_native.js" | sed 's/^native:/wasm + sanitizers:/'
else
    echo "wasm + sanitizers: skipped (emcc not on PATH)"
fi
