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

# Threaded artifacts (worker-mt, RECORE_THREADS): an emulator core thread logs while the host drains
# events. With ThreadSanitizer when the toolchain has its runtime.
tsan=()
if [ "${RECORE_SANITIZE:-1}" = "1" ] && echo 'int main(void){return 0;}' | "$cc" -x c - -fsanitize=thread -o "$out/probe" 2>/dev/null; then
    tsan=(-fsanitize=thread)
fi
"$cc" -std=c11 -D_POSIX_C_SOURCE=200809L -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter -pthread -DRECORE_THREADS \
    "${tsan[@]}" "${mic[@]}" \
    -I"$root/native/include" -I"$root/native/src" -I"$root/native/vendor/xxhash" "${ra_defines[@]}" \
    "$root"/native/src/*.c "$root/tests/native/stub_core.c" "$root/tests/native/test_threads.c" \
    -o "$out/test_threads"
"$out/test_threads"

# The link-mgba extension against the real mGBA core: the mgba recipe's source built natively
# (tools/native-core.mjs, cached in $out/mgba-native), with the user's cartridges from
# $REBIT_FIXTURES/mgba (never committed). Skipped without them or without the recipe's checkout.
link_flags_for() {
    # the extension's source gets the core's defines and headers; the other sources do not
    if [ "$(basename "$1")" = "recore_ext_link_mgba.c" ]; then
        printf '%s\n' "${core_flags[@]}"
    fi
}
link_test=0
if [ -n "${REBIT_FIXTURES:-}" ] && [ -d "$REBIT_FIXTURES/mgba" ]; then
    if node "$root/tools/native-core.mjs" "$root/recipes/mgba.json" "$out/mgba-native" "$cc" >/dev/null; then
        link_test=1
    else
        echo "native link-mgba: skipped (the mgba recipe's checkout is not available)"
    fi
else
    echo "native link-mgba: skipped (REBIT_FIXTURES not set)"
fi
if [ "$link_test" = "1" ]; then
    core_flags=()
    core_libs=()
    while IFS= read -r line; do
        case "$line" in
            "#lib "*) core_libs+=("${line#\#lib }") ;;
            ?*) core_flags+=("$line") ;;
        esac
    done < "$out/mgba-native/core-flags.txt"
    mkdir -p "$out/link-objects"
    link_objects=()
    for source in "$root"/native/src/*.c "$root/tests/native/test_link.c"; do
        object="$out/link-objects/$(basename "$source" .c).o"
        mapfile -t extra < <(link_flags_for "$source")
        "$cc" -std=c11 -D_POSIX_C_SOURCE=200809L -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter \
            "${sanitize[@]}" -DRECORE_EXT_LINK_MGBA -DRECORE_EXTENSIONS='"multi,link-mgba"' -DRECORE_EMULATOR_CORE='"mgba"' \
            -I"$root/native/include" -I"$root/native/vendor/xxhash" "${extra[@]}" -c "$source" -o "$object"
        link_objects+=("$object")
    done
    "$cc" "${sanitize[@]}" "${link_objects[@]}" "$out/mgba-native/core.a" "${core_libs[@]}" -o "$out/test_link"
    "$out/test_link"
fi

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
    # link-mgba as WASM against the artifact build's own mGBA objects (build/mgba_recore_<build>,
    # left by tools/build.mjs), reading the cartridges through NODERAWFS
    mgba_build="$root/build/mgba_recore_$(node -p "JSON.parse(require('fs').readFileSync('$root/recipes/mgba.json','utf8')).build")"
    if [ "$link_test" = "1" ] && [ -f "$mgba_build/mgba_core.a" ] && [ -f "$mgba_build/core-flags.json" ]; then
        mapfile -t wasm_core_flags < <(node -e "for (const flag of JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))) console.log(flag)" "$mgba_build/core-flags.json")
        mkdir -p "$out/link-wasm-objects"
        wasm_link_objects=()
        for source in "$root"/native/src/*.c "$root/tests/native/test_link.c"; do
            object="$out/link-wasm-objects/$(basename "$source" .c).o"
            extra=()
            if [ "$(basename "$source")" = "recore_ext_link_mgba.c" ]; then
                extra=("${wasm_core_flags[@]}")
            fi
            emcc -std=c11 -O1 -g -Wall -Wextra -Werror -Wno-unused-parameter -fsanitize=address,undefined \
                -DRECORE_EXT_LINK_MGBA -DRECORE_EXTENSIONS='"multi,link-mgba"' -DRECORE_EMULATOR_CORE='"mgba"' \
                -I"$root/native/include" -I"$root/native/vendor/xxhash" "${extra[@]}" -c "$source" -o "$object"
            wasm_link_objects+=("$object")
        done
        emcc -O1 -g -fsanitize=address,undefined -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB -sEXIT_RUNTIME=1 -sNODERAWFS=1 -sUSE_ZLIB=1 \
            "${wasm_link_objects[@]}" "$mgba_build/mgba_core.a" -o "$out/test_link.js"
        node "$out/test_link.js" "$REBIT_FIXTURES" | sed 's/^native link-mgba:/wasm link-mgba + sanitizers:/'
    elif [ "$link_test" = "1" ]; then
        echo "wasm link-mgba + sanitizers: skipped (build the mgba artifact first: node tools/build.mjs recipes/mgba.json)"
    fi
else
    echo "wasm + sanitizers: skipped (emcc not on PATH)"
fi
