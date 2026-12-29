#!/usr/bin/env bash
# SP DMA of the mupen64plus recipe's patched source, on local arrays (tests/native/test_n64_sp_dma.c).
#   tools/test-n64-sp-dma.sh [source folder]   (default: the recipe's commit with its patches)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
source="${1:-}"
if [ -z "$source" ]; then
    source="$out/source"
    node --input-type=module -e '
        const [root, source] = process.argv.slice(1);
        const { recipeCheckout, exportRecipeSource } = await import(`${root}/tools/recipe-source.mjs`);
        const { readFileSync } = await import("node:fs");
        const recipe = JSON.parse(readFileSync(`${root}/recipes/mupen64plus.json`, "utf8"));
        exportRecipeSource(recipe, root, recipeCheckout(recipe, root), source);
    ' "$root" "$source" >/dev/null
fi
cc="${CC:-cc}"
# only the DMA code is run: unused functions are dropped, so the rest of the core is not linked
flags=(-O1 -g -w -ffunction-sections -fdata-sections -Wl,--gc-sections)
if echo 'int main(void){return 0;}' | "$cc" -x c - -fsanitize=address -o "$out/probe" 2>/dev/null; then
    flags+=(-fsanitize=address)
fi
status=0
core="$source/mupen64plus-core/src"
"$cc" "${flags[@]}" -I"$core" -I"$core/api" -I"$source/libretro-common/include" -I"$source/custom" "$root/tests/native/test_n64_sp_dma.c" -o "$out/core"
"$out/core" || status=1
cxd4="$source/mupen64plus-rsp-cxd4"
"$cc" "${flags[@]}" -DTEST_CXD4 -I"$cxd4" "$root/tests/native/test_n64_sp_dma.c" "$cxd4/su.c" -o "$out/cxd4"
"$out/cxd4" || status=1
# the same as WASM with AddressSanitizer, which also sees a read whose value is thrown away
if command -v emcc >/dev/null && command -v node >/dev/null; then
    wasm=(-O2 -g -w -ffunction-sections -fdata-sections -Wl,--gc-sections -fsanitize=address -sINITIAL_MEMORY=268435456 -sENVIRONMENT=node -sEXIT_RUNTIME=1)
    echo "WASM + AddressSanitizer:"
    emcc "${wasm[@]}" -DM64P_PLUGIN_API -I"$core" -I"$core/api" -I"$source/libretro-common/include" -I"$source/custom" "$root/tests/native/test_n64_sp_dma.c" -o "$out/core.js" &
    # ASan keeps su.c's other instructions, so its vector unit is linked too
    emcc "${wasm[@]}" -DTEST_CXD4 -I"$cxd4" "$root/tests/native/test_n64_sp_dma.c" "$cxd4/su.c" "$cxd4"/vu/*.c -o "$out/cxd4.js" || status=1
    wait $! || status=1
    node "$out/core.js" &
    node "$out/cxd4.js" || status=1
    wait $! || status=1
else
    echo "WASM + AddressSanitizer: skipped (emcc not on PATH)"
fi
exit $status
