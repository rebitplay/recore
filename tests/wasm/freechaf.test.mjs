/* Fairchild Channel F on FreeChaF. With no cartridge the BIOS runs its two built-in games, so the gameplay
 * test plays the BIOS's Hockey. The BIOS is kept outside the repo: REBIT_FIXTURES=/tmp/rt-fixtures with
 * chaf/sl31253.bin and chaf/sl31254.bin (MD5 ac9804d4c0e9d07e33472e3726ed15c3, da98f4bb3242ab80d76629021bb27585).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/freechaf.json'), 'utf8'));
const artifact = path.join(root, `build/out/freechaf_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const biosDir = path.join(process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures', 'chaf');
const BIOS = { 'sl31253.bin': 'ac9804d4c0e9d07e33472e3726ed15c3', 'sl31254.bin': 'da98f4bb3242ab80d76629021bb27585' };
const skip = !existsSync(artifact) || !Object.keys(BIOS).every((name) => existsSync(path.join(biosDir, name)));
// RetroPad: L R L2 R2 are the console's 1 TIME, 2 MODE, 3 HOLD, 4 START (Recore patch); Start is START too
const PAD = { UP: 4, DOWN: 5, START: 3, L: 10 };
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
function picture(core) {
    const frame = core.frame();
    let hash = 0;
    for (let y = 0; y < frame.height; y += 2) {
        for (let x = 0; x < frame.width; x += 2) {
            const [r, g, b] = core.pixel(frame, x, y);
            hash = (hash * 31 + r + g * 7 + b * 13) >>> 0;
        }
    }
    return hash;
}

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    for (const name of Object.keys(BIOS)) core.writeFile(`/system/${name}`, readFileSync(path.join(biosDir, name)));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/none.bin'), false);
    core.loadContent('/content/none.bin', new Uint8Array(2048)); // no cartridge: the built-in games
    frames(core, 200);
    return core;
}

// G? -> 1 (Hockey), then START through the speed, time and mode questions
function startHockey(core) {
    frames(core, 8, 1 << PAD.L);
    frames(core, 60);
    for (let i = 0; i < 5; i++) {
        frames(core, 8, 1 << PAD.START);
        frames(core, 90);
    }
}

test('freechaf: the BIOS files are the known dumps', { skip }, () => {
    for (const [name, md5] of Object.entries(BIOS)) {
        assert.equal(createHash('md5').update(readFileSync(path.join(biosDir, name))).digest('hex'), md5, name);
    }
});

test('freechaf info, AV and memory', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(core.info().libraryName, 'FreeChaF');
    assert.match(core.info().validExtensions, /\bchf\b/);
    assert.equal(core.info().raConsoleId, 57);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps], [306, 192, 60]);
    assert.equal(core.memory(2).length, 64, 'SYSTEM_RAM is the F8 scratchpad');
    assert.equal(core.memory(0).length, 0, 'no battery save: states only');
});

test('freechaf plays the BIOS Hockey: the console buttons, the controller and sound', { skip }, async (t) => {
    const core = await boot(t);
    const prompt = picture(core);
    startHockey(core);
    assert.notEqual(picture(core), prompt, 'the rink replaces the G? prompt');
    const before = picture(core);
    frames(core, 30, 1 << PAD.UP);
    const up = picture(core);
    assert.notEqual(up, before, 'Up moves the stick');
    frames(core, 30, 1 << PAD.DOWN);
    assert.notEqual(picture(core), up, 'Down moves it back');
    let peak = 0;
    for (let i = 0; i < 600 && peak < 1000; i++) {
        core.call('recore_audio_clear');
        frames(core, 1, i % 40 < 20 ? 1 << PAD.UP : 1 << PAD.DOWN);
        peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 1000, `the puck sounds (${peak})`);
});

test('freechaf states restore; identical inputs from a shared state stay identical', { skip }, async (t) => {
    const core = await boot(t);
    startHockey(core);
    const state = core.saveState();
    const hash = core.stateHash();
    frames(core, 30, 1 << PAD.UP);
    core.loadState(state);
    assert.equal(core.stateHash(), hash);
    const other = await boot(t);
    other.loadState(state);
    for (let i = 0; i < 180; i++) {
        const buttons = i % 40 < 20 ? 1 << PAD.UP : 1 << PAD.DOWN;
        frames(core, 1, buttons);
        frames(other, 1, buttons);
    }
    assert.equal(core.stateHash(), other.stateHash());
});
