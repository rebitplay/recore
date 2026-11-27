/*
 * The emulator core source of a recipe, shared by build.mjs (the artifact) and native-core.mjs (the
 * native build that tools/test-native.sh tests the link-mgba extension against).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function sha256(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function git(args) {
    return execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
}

/** The recipe's checkout, which must be clean and at the recipe's exact commit. Throws otherwise. */
export function recipeCheckout(recipe, root) {
    const checkout = path.resolve(root, recipe.source.checkout);
    const head = git(['-C', checkout, 'rev-parse', 'HEAD']);
    if (head !== recipe.source.commit) {
        throw new Error(`${checkout} is at ${head}, the recipe needs ${recipe.source.commit}`);
    }
    const dirty = git(['-C', checkout, 'status', '--porcelain', '--untracked-files=no']);
    if (dirty) {
        throw new Error(`${checkout} has local changes; the artifact must come from the exact commit:\n${dirty}`);
    }
    return checkout;
}

/**
 * Exports the recipe's commit into sourceDir (fresh) and applies its patches, verified by SHA-256,
 * so the checkout itself is never modified. Returns the applied patches.
 */
export function exportRecipeSource(recipe, root, checkout, sourceDir) {
    mkdirSync(sourceDir, { recursive: true });
    execFileSync('bash', ['-c', `git -C "$0" archive --format=tar "$1" | tar -x -C "$2"`, checkout, recipe.source.commit, sourceDir], {
        stdio: 'inherit',
    });
    // Submodules at the commits the recipe's commit pins (git archive leaves them out), and theirs in
    // turn (Flycast's tinygettext has its own). Each must be checked out in the checkout
    // (`git submodule update --init`, recursively where needed) so its objects are there.
    if (recipe.source.submodules) {
        exportSubmodules(checkout, recipe.source.commit, sourceDir);
    }
    const patches = [];
    for (const patch of recipe.patches ?? []) {
        const file = path.resolve(root, patch.file);
        const actual = sha256(file);
        if (actual !== patch.sha256) {
            throw new Error(`${patch.file} has SHA-256 ${actual}, the recipe pins ${patch.sha256}`);
        }
        execFileSync('patch', ['-p1', '--forward', '--batch', '-d', sourceDir, '-i', file], { stdio: 'inherit' });
        patches.push({ file: path.basename(file), sha256: actual });
    }
    return patches;
}

function exportSubmodules(repo, commit, targetDir) {
    const tree = git(['-C', repo, 'ls-tree', '-r', commit]);
    for (const line of tree.split('\n')) {
        const match = /^160000 commit ([0-9a-f]{40})\t(.+)$/.exec(line);
        if (!match) continue;
        const [, subCommit, subPath] = match;
        // An uninitialized submodule is an empty folder that git resolves to the parent repository:
        // skip it (the recipe's build does not use it).
        const subCheckout = path.join(repo, subPath);
        let top = '';
        try {
            top = git(['-C', subCheckout, 'rev-parse', '--show-toplevel']);
        } catch {
            top = '';
        }
        if (path.resolve(top) !== path.resolve(subCheckout)) continue;
        const target = path.join(targetDir, subPath);
        mkdirSync(target, { recursive: true });
        execFileSync('bash', ['-c', `git -C "$0" archive --format=tar "$1" | tar -x -C "$2"`, subCheckout, subCommit, target], {
            stdio: 'inherit',
        });
        exportSubmodules(subCheckout, subCommit, target);
    }
}

/** Splits a make-printed flag line like a shell would (double quotes, backslash escapes). */
function splitWords(line) {
    const words = [];
    let word = '';
    let quoted = false;
    let any = false;
    for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (c === '\\' && i + 1 < line.length) {
            word += line[i + 1];
            i += 1;
            any = true;
        } else if (c === '"') {
            quoted = !quoted;
            any = true;
        } else if (!quoted && /\s/.test(c)) {
            if (any) words.push(word);
            word = '';
            any = false;
        } else {
            word += c;
            any = true;
        }
    }
    if (any) words.push(word);
    return words;
}

/**
 * The flags the emulator core's own makefile compiles its sources with, for native sources that
 * include the core's headers (recipe `nativeCoreSources`): its defines and language standard, and
 * its include directories as system directories (absolute; the core's header warnings are not
 * Recore's). Optimization, warnings and the version stamp are left to the caller.
 */
export function coreHeaderFlags({ command, args, cwd, env }) {
    const output = execFileSync(command, [...args, '-s', '--eval=recore-print-flags: ; @echo $(CFLAGS) $(INCLUDES)', 'recore-print-flags'], {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    // emmake echoes the command it runs before make's own output: the flags are the last line
    const line = output.trim().split('\n').pop();
    const flags = [];
    for (const word of splitWords(line)) {
        if (word.startsWith('-DGIT_VERSION=')) continue;
        if (word.startsWith('-D') || word.startsWith('-U') || word.startsWith('-std=')) {
            if (!flags.includes(word)) flags.push(word);
        } else if (word.startsWith('-I')) {
            flags.push('-isystem', path.resolve(cwd, word.slice(2)));
        }
    }
    if (!flags.some((flag) => flag.startsWith('-D'))) {
        throw new Error(`could not read the emulator core's flags from make (got: ${line})`);
    }
    return flags;
}
