#!/usr/bin/env node
/*
 * Builds a recipe's emulator core natively (gcc or clang, the recipe's `nativeTest` make
 * arguments) for tools/test-native.sh: node tools/native-core.mjs recipes/<core>.json <out-dir> [cc]
 *
 * The source is the recipe's exact commit with its patches, as in build.mjs. Writes
 * <out-dir>/core.a and <out-dir>/core-flags.txt (the flags for `nativeCoreSources`, one per line),
 * and prints the directory. A stamp of commit, patches, make arguments and compiler skips the
 * rebuild when nothing changed.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { coreHeaderFlags, exportRecipeSource, recipeCheckout, sha256 } from './recipe-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [recipePath, outArgument, ccArgument] = process.argv.slice(2);
if (!recipePath || !outArgument) {
    console.error('usage: node tools/native-core.mjs recipes/<emulator-core>.json <out-dir> [cc]');
    process.exit(2);
}
const recipe = JSON.parse(readFileSync(recipePath, 'utf8'));
if (!recipe.nativeTest) {
    console.error(`native-core: ${recipePath} has no nativeTest`);
    process.exit(2);
}
const out = path.resolve(outArgument);
const cc = ccArgument || process.env.CC || 'cc';
const ccVersion = execFileSync(cc, ['--version'], { encoding: 'utf8' }).split('\n')[0];
const makeArguments = ['-f', recipe.make.makefile, ...recipe.nativeTest.makeArguments, `CC=${cc}`];
const stamp = JSON.stringify({
    commit: recipe.source.commit,
    patches: (recipe.patches ?? []).map((patch) => sha256(path.resolve(root, patch.file))),
    makeArguments,
    ccVersion,
});
const stampFile = path.join(out, 'stamp.json');
if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp && existsSync(path.join(out, 'core.a'))) {
    console.log(out);
    process.exit(0);
}

const checkout = recipeCheckout(recipe, root);
rmSync(out, { force: true, recursive: true });
const sourceDir = path.join(out, 'source');
exportRecipeSource(recipe, root, checkout, sourceDir);
const makeDir = path.join(sourceDir, recipe.make.directory ?? '.');
const env = { ...process.env, CFLAGS: '-O2' };
if (recipe.make.gitFromCheckout) {
    env.GIT_DIR = execFileSync('git', ['-C', checkout, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim();
}
const jobs = String(os.availableParallelism?.() ?? os.cpus().length);
execFileSync('make', [`-j${jobs}`, ...makeArguments], { cwd: makeDir, env, stdio: ['ignore', 'ignore', 'inherit'] });
copyFileSync(path.join(makeDir, recipe.nativeTest.archive), path.join(out, 'core.a'));
const flags = coreHeaderFlags({ command: 'make', args: makeArguments, cwd: makeDir, env });
writeFileSync(path.join(out, 'core-flags.txt'), `${[...flags, ...(recipe.nativeTest.libs ?? []).map((lib) => `#lib ${lib}`)].join('\n')}\n`);
writeFileSync(stampFile, stamp);
console.log(out);
