#!/usr/bin/env node
/*
 * Builds one Recore artifact from a recipe: node tools/build.mjs recipes/<emulator-core>.json
 *
 * 1. Checks the emulator core checkout is clean and at the recipe's exact commit.
 * 2. Exports that commit into a fresh build directory and applies the recipe's patches
 *    (verified by SHA-256), so the checkout itself is never modified.
 * 3. Builds the emulator core as a static archive, plus its libretro-common objects.
 * 4. Builds rcheevos (when the recipe enables achievements) and the Recore native layer.
 * 5. Links <emulator-core>_recore_<build>.{js,wasm} and writes the manifest next to them.
 *
 * Needs Emscripten on the PATH (source emsdk_env.sh first).
 *
 * RECORE_DEV_CHECKOUT=1 (experiments only, never published): skips 1 and 2 and builds the recipe's
 * checkout in place, at whatever commit and changes it has, incrementally, as <name>_dev.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { coreHeaderFlags, exportRecipeSource, recipeCheckout, sha256 } from './recipe-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const recipePath = process.argv[2];
if (!recipePath) {
    console.error('usage: node tools/build.mjs recipes/<emulator-core>.json');
    process.exit(2);
}

const recipe = JSON.parse(readFileSync(recipePath, 'utf8'));
const resolveFromRoot = (relative) => path.resolve(root, relative);
const devCheckout = process.env.RECORE_DEV_CHECKOUT === '1';
const name = `${recipe.emulatorCore}_recore_${recipe.build}${devCheckout ? '_dev' : ''}`;
const buildDir = path.join(root, 'build', name);
const outDir = path.join(root, 'build', 'out');
const jobs = String(os.availableParallelism?.() ?? os.cpus().length);

function run(command, args, options = {}) {
    return execFileSync(command, args, { stdio: options.capture ? 'pipe' : 'inherit', encoding: 'utf8', ...options });
}

function fail(message) {
    console.error(`build: ${message}`);
    process.exit(1);
}

try {
    run('emcc', ['--version'], { capture: true });
} catch {
    fail('emcc not found; run `source /path/to/emsdk/emsdk_env.sh` first');
}
const toolchain = run('emcc', ['--version'], { capture: true }).split('\n')[0].trim();

const nativeInclude = path.join(root, 'native', 'include');
const cflags = (recipe.cflags ?? ['-O2']).join(' ');
// The worker-mt profile (docs/architecture.md §5.1): shared memory and pthreads. Every object in a
// shared-memory module must be built with atomics, so everything Recore compiles gets -pthread.
const threaded = recipe.profile === 'mt';
if (threaded && !(recipe.threads?.poolSize > 0)) {
    fail('a threaded (mt) recipe needs threads.poolSize');
}
const threadFlags = threaded ? ['-pthread'] : [];
const patches = [];
let coreArchive = null;
let coreArchives = [];
let sourceDir = null;
let coreFlags = [];
rmSync(buildDir, { force: true, recursive: true });
mkdirSync(buildDir, { recursive: true });
const objects = [];
const objectDir = path.join(buildDir, 'objects');
mkdirSync(objectDir, { recursive: true });
function compile(source, flags, prefix) {
    const object = path.join(objectDir, `${prefix}_${objects.length}_${path.basename(source, '.c')}.o`);
    run('emcc', [...flags, ...threadFlags, '-c', source, '-o', object]);
    objects.push(object);
}

const local = recipe.source.local ? resolveFromRoot(recipe.source.local) : null;
if (local) {
    // a test core kept in this repository (never published), compiled straight from its sources
    for (const source of recipe.source.files) {
        compile(path.join(local, source), [...cflags.split(' ').filter(Boolean), `-I${nativeInclude}`], 'core');
    }
} else {
    // 1. the checkout must be clean and at the exact commit
    let checkout;
    if (devCheckout) {
        checkout = path.resolve(root, recipe.source.checkout);
        sourceDir = checkout;
    } else {
        try {
            checkout = recipeCheckout(recipe, root);
        } catch (error) {
            fail(error.message);
        }

        // 2. fresh export at that commit, then patches
        sourceDir = path.join(buildDir, 'source');
        try {
            patches.push(...exportRecipeSource(recipe, root, checkout, sourceDir));
        } catch (error) {
            fail(error.message);
        }
    }

    // 3. the emulator core as a static archive
    const makeDir = path.join(sourceDir, recipe.make?.directory ?? '.');
    // Makefiles that stamp `git describe` into the build (pcsx_rearmed writes it into every state
    // header) read it from the checkout, which is at the recipe's commit, as the production build
    // does; without this, git would describe whatever repository the build directory sits in.
    // __DATE__ and __TIME__ (pcsx_rearmed logs its build time) come from the emulator core commit, so
    // rebuilding the same commits gives the same bytes
    const sourceDateEpoch = run('git', ['-C', checkout, 'log', '-1', '--format=%ct', devCheckout ? 'HEAD' : recipe.source.commit], {
        capture: true,
    }).trim();
    const makeEnv = { ...process.env, CFLAGS: cflags, CXXFLAGS: cflags, SOURCE_DATE_EPOCH: sourceDateEpoch };
    if (recipe.make?.gitFromCheckout) {
        makeEnv.GIT_DIR = run('git', ['-C', checkout, 'rev-parse', '--absolute-git-dir'], { capture: true }).trim();
    }
    if (recipe.cmake) {
        // CMake-only emulator cores (Flycast): configured with the Emscripten toolchain, built for one
        // target, then linked from every static archive the recipe lists (the target's own archive and
        // the bundled libraries it links privately, which CMake does not merge into it)
        // (a dev build keeps its CMake tree between runs, so it rebuilds incrementally)
        const cmakeDir = devCheckout ? path.join(root, 'build', `${name}-cmake`) : path.join(buildDir, 'cmake');
        run('emcmake', ['cmake', '-S', sourceDir, '-B', cmakeDir, '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_C_FLAGS=${cflags}`, `-DCMAKE_CXX_FLAGS=${cflags}`, ...recipe.cmake.arguments], {
            env: makeEnv,
        });
        run('cmake', ['--build', cmakeDir, '--target', recipe.cmake.target, `-j${jobs}`], { env: makeEnv });
        coreArchives = recipe.cmake.archives.map((archive) => {
            const built = path.join(cmakeDir, archive);
            if (!existsSync(built)) {
                fail(`the emulator core build did not produce ${archive}`);
            }
            return built;
        });
    } else {
        run('emmake', ['make', `-j${jobs}`, '-f', recipe.make.makefile, ...recipe.make.arguments, 'AR=emar', 'RANLIB=emranlib'], {
            cwd: makeDir,
            env: makeEnv,
        });
        const builtArchive = path.join(makeDir, recipe.make.archive);
        if (!existsSync(builtArchive)) {
            fail(`the emulator core build did not produce ${recipe.make.archive}`);
        }
        // libretro makefiles name the emscripten archive .bc; em++ would read that as bitcode
        coreArchive = path.join(buildDir, `${recipe.emulatorCore}_core.a`);
        copyFileSync(builtArchive, coreArchive);
        coreArchives = [coreArchive];
    }

    // native sources that drive the emulator core directly (the link-mgba extension) include its
    // headers, so they are compiled with the core's own defines: its structs must match its objects
    if (recipe.nativeCoreSources?.length) {
        coreFlags = coreHeaderFlags({
            command: 'emmake',
            args: ['make', '-f', recipe.make.makefile, ...recipe.make.arguments, 'AR=emar', 'RANLIB=emranlib'],
            cwd: makeDir,
            env: makeEnv,
        });
        writeFileSync(path.join(buildDir, 'core-flags.json'), `${JSON.stringify(coreFlags, null, 2)}\n`);
    }
}

if (recipe.libretroCommon) {
    const commonDir = path.join(sourceDir, recipe.libretroCommon.directory);
    for (const source of recipe.libretroCommon.sources) {
        compile(path.join(commonDir, source), [...cflags.split(' '), '-D__LIBRETRO__', `-I${path.join(commonDir, 'include')}`], 'common');
    }
}

// Sources a static libretro build leaves to the frontend besides libretro-common (VICE's 7-Zip,
// which RetroArch links in production), compiled from the emulator core's own tree. `$SOURCE` in
// their flags is the exported source directory.
for (const extra of recipe.extraSources ?? []) {
    const extraDir = path.join(sourceDir, extra.directory);
    for (const source of extra.sources) {
        compile(path.join(extraDir, source), [...cflags.split(' ').filter(Boolean), ...(extra.flags ?? []).map((flag) => flag.replaceAll('$SOURCE', sourceDir))], 'extra');
    }
}

// 4. rcheevos and the native layer
const nativeFlags = [
    '-std=c11',
    '-O2',
    '-DNDEBUG',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-Wno-unused-parameter',
    `-I${nativeInclude}`,
    `-I${path.join(root, 'native', 'vendor', 'xxhash')}`,
    `-DRECORE_EMULATOR_CORE="${recipe.emulatorCore}"`,
    `-DRECORE_RA_CONSOLE_ID=${recipe.raConsoleId ?? 0}`,
    `-DRECORE_EXTENSIONS="${(recipe.extensions ?? []).join(',')}"`,
    ...(threaded ? ['-DRECORE_THREADS'] : []),
    ...(recipe.defines ?? []).map((define) => `-D${define}`),
    ...(recipe.hwRender ? ['-DRECORE_HW_RENDER'] : []),
    ...(recipe.raExtensionConsoles ? [`-DRECORE_RA_EXTENSION_CONSOLES="${recipe.raExtensionConsoles}"`] : []),
    ...(recipe.raContentConsoles ? [`-DRECORE_RA_CONTENT_CONSOLES="${recipe.raContentConsoles}"`] : []),
];
let rcheevos = null;
if (recipe.achievements) {
    const rcheevosDir = resolveFromRoot('../build-cores/vendor/rcheevos');
    const rcFlags = [
        '-O2',
        '-DNDEBUG',
        '-DRC_CLIENT_SUPPORTS_HASH',
        '-DRC_HASH_NO_DISC',
        ...(recipe.rcheevosZip ? [] : ['-DRC_HASH_NO_ZIP']),
        '-DRC_HASH_NO_ENCRYPTED',
        '-DRC_NO_THREADS',
        '-Dmd5_init=rc_md5_init',
        '-Dmd5_append=rc_md5_append',
        '-Dmd5_finish=rc_md5_finish',
        `-I${path.join(rcheevosDir, 'include')}`,
        `-I${path.join(rcheevosDir, 'src')}`,
        `-I${nativeInclude}`,
    ];
    const rcSources = [
        'rc_client.c', 'rc_compat.c', 'rc_libretro.c', 'rc_util.c', 'rc_version.c',
        'rapi/rc_api_common.c', 'rapi/rc_api_info.c', 'rapi/rc_api_runtime.c', 'rapi/rc_api_user.c',
        'rcheevos/alloc.c', 'rcheevos/condition.c', 'rcheevos/condset.c', 'rcheevos/consoleinfo.c',
        'rcheevos/format.c', 'rcheevos/lboard.c', 'rcheevos/memref.c', 'rcheevos/operand.c',
        'rcheevos/rc_validate.c', 'rcheevos/richpresence.c', 'rcheevos/runtime.c',
        'rcheevos/runtime_progress.c', 'rcheevos/trigger.c', 'rcheevos/value.c',
        'rhash/hash.c', 'rhash/hash_rom.c', 'rhash/md5.c',
        // MS-DOS games are identified by the files inside their ZIP
        ...(recipe.rcheevosZip ? ['rhash/hash_zip.c'] : []),
    ];
    for (const source of rcSources) {
        compile(path.join(rcheevosDir, 'src', source), rcFlags, 'rcheevos');
    }
    nativeFlags.push(
        '-DRECORE_ENABLE_RCHEEVOS',
        '-DRC_CLIENT_SUPPORTS_HASH',
        '-DRC_HASH_NO_DISC',
        ...(recipe.rcheevosZip ? [] : ['-DRC_HASH_NO_ZIP']),
        '-DRC_HASH_NO_ENCRYPTED',
        '-DRC_NO_THREADS',
        `-I${path.join(rcheevosDir, 'include')}`,
        `-I${path.join(rcheevosDir, 'src')}`,
    );
    rcheevos = {
        source: 'build-cores/vendor/rcheevos',
        buildCoresCommit: run('git', ['-C', rcheevosDir, 'rev-parse', 'HEAD'], { capture: true }).trim(),
    };
}
const nativeCoreSources = recipe.nativeCoreSources ?? [];
for (const source of nativeCoreSources) {
    if (!existsSync(path.join(root, 'native', 'src', source))) {
        fail(`nativeCoreSources names ${source}, which is not in native/src`);
    }
}
if (nativeCoreSources.length && !coreFlags.length) {
    fail('nativeCoreSources needs an emulator core built from a checkout');
}
for (const source of readdirSync(path.join(root, 'native', 'src')).filter((file) => file.endsWith('.c')).sort()) {
    const flags = nativeCoreSources.includes(source) ? [...nativeFlags, ...coreFlags] : nativeFlags;
    compile(path.join(root, 'native', 'src', source), flags, 'recore');
}

// 5. link
const header = readFileSync(path.join(nativeInclude, 'recore.h'), 'utf8');
const exports = [...header.matchAll(/RECORE_API\s+[^;(]*?\b(recore_[a-z0-9_]+)\s*\(/g)].map((match) => `_${match[1]}`);
if (exports.length < 40) {
    fail(`only found ${exports.length} exports in recore.h`);
}
mkdirSync(outDir, { recursive: true });
const linkFlags = [
    // the final link optimizes (and, for -flto cores, generates) the whole module: per recipe, measured
    ...(recipe.linkOptimization ?? ['-O2']),
    '-sMODULARIZE=1',
    '-sEXPORT_ES6=1',
    '-sEXPORT_NAME=createRecoreModule',
    '-sENVIRONMENT=web,worker,node',
    '-sALLOW_MEMORY_GROWTH=1',
    '-sINITIAL_MEMORY=33554432',
    '-sSTACK_SIZE=2097152',
    '-sWASM_BIGINT=1',
    '-sFORCE_FILESYSTEM=1',
    '-sUSE_ZLIB=1',
    '-sEXIT_RUNTIME=0',
    // a crashed thread calls __emscripten_thread_crashed; unexported, that call's own ReferenceError hid the crash
    `-sEXPORTED_FUNCTIONS=${JSON.stringify(['_malloc', '_free', ...(threaded ? ['__emscripten_thread_crashed'] : []), ...exports])}`,
    `-sEXPORTED_RUNTIME_METHODS=${JSON.stringify(['FS', 'HEAPU8', 'UTF8ToString', 'stringToUTF8', 'lengthBytesUTF8'])}`,
    // hardware rendering: the emulator core's GL calls run on the host's WebGL2 context (§6.4)
    ...(recipe.hwRender
        ? [
              '-sMIN_WEBGL_VERSION=2',
              '-sMAX_WEBGL_VERSION=2',
              '-sGL_ENABLE_GET_PROC_ADDRESS=1',
              `--js-library=${path.join(root, 'native', 'js', 'recore_hw.js')}`,
          ]
        : []),
    // worker-mt: shared memory, and a pool of Workers started with the module, because the Worker that
    // runs the module (the Emscripten main thread) cannot start new ones while it waits in retro_run
    ...(threaded ? ['-pthread', `-sPTHREAD_POOL_SIZE=${recipe.threads.poolSize}`] : []),
    // per-recipe additions (later -s settings override earlier ones)
    ...(recipe.link ?? []),
];
const jsOut = path.join(outDir, `${name}.js`);
run('em++', [...linkFlags, ...objects, ...coreArchives, '-lm', '-o', jsOut]);
const wasmOut = path.join(outDir, `${name}.wasm`);
if (threaded) {
    // The host imports the artifact's script from a Blob, where import.meta.url cannot locate the
    // script for the pthread Workers, so it names the script itself (Emscripten's mainScriptUrlOrBlob,
    // as production's DOSBox Pure build gets through patch_dosbox_pure_thread_worker). Node keeps the
    // import.meta.url default.
    const generated = readFileSync(jsOut, 'utf8');
    const pthreadWorker = `new Worker(new URL("${name}.js",import.meta.url),workerOptions)`;
    if (generated.split(pthreadWorker).length !== 2) {
        fail(`expected one pthread Worker construction (${pthreadWorker}) in ${name}.js`);
    }
    writeFileSync(
        jsOut,
        generated.replace(
            pthreadWorker,
            `new Worker(Module["mainScriptUrlOrBlob"]||new URL("${name}.js",import.meta.url),workerOptions)`,
        ),
    );
}

let recoreCommit = 'unknown';
let recoreDirty = true;
try {
    recoreCommit = run('git', ['-C', root, 'rev-parse', 'HEAD'], { capture: true }).trim();
    recoreDirty = run('git', ['-C', root, 'status', '--porcelain', '--', 'native', 'tools', 'recipes'], { capture: true }).trim() !== '';
} catch {}

const manifest = {
    schema: 1,
    abi: header.match(/#define RECORE_ABI_VERSION "([^"]+)"/)[1],
    emulatorCore: recipe.emulatorCore,
    build: recipe.build,
    artifact: name,
    system: recipe.system,
    source: local
        ? { local: recipe.source.local, commit: recoreCommit, files: recipe.source.files }
        : devCheckout
          ? { repository: recipe.source.repository, dev: true, commit: run('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { capture: true }).trim() }
          : { repository: recipe.source.repository, commit: recipe.source.commit, patches },
    recore: { commit: recoreCommit, dirty: recoreDirty },
    rcheevos,
    toolchain,
    profile: recipe.profile ?? 'st',
    ...(threaded ? { threads: { poolSize: recipe.threads.poolSize } } : {}),
    hwRender: recipe.hwRender === true,
    flags: {
        cflags: recipe.cflags ?? ['-O2'],
        defines: recipe.defines ?? [],
        link: linkFlags.filter((flag) => !flag.startsWith('-sEXPORTED_')).map((flag) => flag.replace(root, '.')),
        ...(nativeCoreSources.length ? { nativeCoreSources, nativeCore: coreFlags.map((flag) => flag.replace(buildDir, '.')) } : {}),
    },
    raConsoleId: recipe.raConsoleId ?? 0,
    ...(recipe.raContentConsoles ? { raContentConsoles: recipe.raContentConsoles } : {}),
    extensions: recipe.extensions ?? [],
    exports: exports.length,
    artifacts: {
        js: { filename: path.basename(jsOut), bytes: statSync(jsOut).size, sha256: sha256(jsOut) },
        wasm: { filename: path.basename(wasmOut), bytes: statSync(wasmOut).size, sha256: sha256(wasmOut) },
    },
    proofs: [],
};
writeFileSync(path.join(outDir, `${name}.manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${name}: js ${manifest.artifacts.js.bytes} bytes, wasm ${manifest.artifacts.wasm.bytes} bytes`);
if (recoreDirty) {
    console.log('note: native/, tools/ or recipes/ have uncommitted changes; commit before publishing');
}
