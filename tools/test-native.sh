#!/usr/bin/env bash
# Native tests of the Recore layer against a stub libretro core (gcc or clang, no Emscripten).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="${TMPDIR:-/tmp}/recore-native-tests"
# the stub core's microphone, for the `mic` extension
mic=(-DRECORE_MIC_PUSH=stub_mic_push -DRECORE_MIC_SET_ACTIVE=stub_mic_set_active -DRECORE_MIC_SAMPLE_RATE=44100)
mkdir -p "$out"
# RetroAchievements console rules exercised by test_ra_console_by_content
ra_defines=(-DRECORE_RA_CONSOLE_ID=4 '-DRECORE_RA_CONTENT_CONSOLES="0x3&0x80:6"' '-DRECORE_RA_EXTENSION_CONSOLES="color:7"')
cc="${CC:-cc}"
# sanitizers when the toolchain has their runtimes (set RECORE_SANITIZE=0 to skip)
sanitize=()
if [ "${RECORE_SANITIZE:-1}" = "1" ] && echo 'int main(void){return 0;}' | "$cc" -x c - -fsanitize=address,undefined -o "$out/probe" 2>/dev/null; then
    sanitize=(-fsanitize=address,undefined -fno-omit-frame-pointer)
fi
"$cc" -std=c11 -D_POSIX_C_SOURCE=200809L -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter \
    "${sanitize[@]}" "${mic[@]}" \
    -I"$root/native/include" -I"$root/native/vendor/xxhash" "${ra_defines[@]}" \
    "$root"/native/src/*.c "$root/tests/native/stub_core.c" "$root/tests/native/test_native.c" \
    -o "$out/test_native"
"$out/test_native"

# Hardware rendering: the same layer built with RECORE_HW_RENDER, against a stub GL core and a
# recording fake of the GL entry points it uses.
hw_sources=("$root"/native/src/*.c "$root/tests/native/stub_hw_core.c" "$root/tests/native/fake_gl.c" "$root/tests/native/test_hw.c")
"$cc" -std=c11 -D_POSIX_C_SOURCE=200809L -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter \
    -DRECORE_HW_RENDER -DRECORE_HW_TEST_PLATFORM -DRECORE_HASH_MUPEN64PLUS_NORMALIZED "${sanitize[@]}" \
    -I"$root/native/include" -I"$root/native/vendor/xxhash" "${hw_sources[@]}" -o "$out/test_hw"
"$out/test_hw"

# The same tests as WASM with AddressSanitizer, UndefinedBehaviorSanitizer and LeakSanitizer,
# when Emscripten is on the PATH (source emsdk_env.sh first).
if command -v emcc >/dev/null 2>&1; then
    emcc -std=c11 -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter -fsanitize=address,undefined \
        -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 "${mic[@]}" \
        -I"$root/native/include" -I"$root/native/vendor/xxhash" "${ra_defines[@]}" \
        "$root"/native/src/*.c "$root/tests/native/stub_core.c" "$root/tests/native/test_native.c" \
        -o "$out/test_native.js"
    node "$out/test_native.js" | sed 's/^native:/wasm + sanitizers:/'
    emcc -std=c11 -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter -fsanitize=address,undefined \
        -DRECORE_HW_RENDER -DRECORE_HW_TEST_PLATFORM -DRECORE_HASH_MUPEN64PLUS_NORMALIZED -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 \
        -I"$root/native/include" -I"$root/native/vendor/xxhash" "${hw_sources[@]}" -o "$out/test_hw.js"
    node "$out/test_hw.js" | sed 's/^native hw:/wasm hw + sanitizers:/'
else
    echo "wasm + sanitizers: skipped (emcc not on PATH)"
fi
