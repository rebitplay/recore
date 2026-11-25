/* Arduboy on arduous (simavr). The gameplay test uses Breakout-V by boochow (MIT, github.com/boochow/breakout-v),
 * kept outside the repo: REBIT_FIXTURES=/tmp/rt-fixtures with arduboy/breakout-v.hex. No BIOS.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/arduous.json'), 'utf8'));
const artifact = path.join(root, `build/out/arduous_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const game = path.join(process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures', 'arduboy/breakout-v.hex');
const skip = !existsSync(artifact) || !existsSync(game);
const PAD = { UP: 4, DOWN: 5, A: 8 };
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
// Breakout-V is played sideways: its paddle is the lit run in column 4, between the walls on rows 0 and 62
function paddleRows(core) {
    const frame = core.frame();
    const rows = [];
    for (let y = 1; y < 62; y++) if (core.pixel(frame, 4, y)[0] > 128) rows.push(y);
    return rows;
}

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/breakout-v.hex'), false, 'the .hex loads from memory');
    core.loadContent('/content/breakout-v.hex', readFileSync(game));
    frames(core, 180);
    return core;
}

test('arduous info, AV and memory', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(core.info().libraryName, 'arduous');
    assert.equal(core.info().validExtensions, 'hex');
    assert.equal(core.info().raConsoleId, 71);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps], [128, 64, 60]);
    assert.equal(core.memory(2).length, 2816, 'SYSTEM_RAM is the ATmega32U4 data space');
    assert.equal(core.memory(0).length, 1024, 'SAVE_RAM is the 1 KiB EEPROM');
});

test('arduous plays Breakout-V: the paddle follows Up/Down, the ball beeps', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 5, 1 << PAD.A);
    frames(core, 30);
    const start = paddleRows(core);
    assert.ok(start.length > 0, 'the paddle is drawn');
    frames(core, 40, 1 << PAD.UP);
    const up = paddleRows(core);
    frames(core, 80, 1 << PAD.DOWN);
    const down = paddleRows(core);
    assert.ok(up[0] < down[0], `Up and Down move the paddle (${up[0]} vs ${down[0]})`);
    let peak = 0;
    for (let i = 0; i < 600 && peak < 1000; i++) {
        core.call('recore_audio_clear');
        frames(core, 1, i % 60 < 30 ? 1 << PAD.UP : 1 << PAD.DOWN);
        peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 1000, `the game beeps (${peak})`);
});

test('arduous states restore RAM and the game plays on; fresh boots with the same inputs stay identical', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 5, 1 << PAD.A);
    frames(core, 20);
    const state = core.saveState();
    const ram = core.memory(2);
    frames(core, 40, 1 << PAD.UP);
    core.loadState(state);
    assert.deepEqual(core.memory(2), ram);
    // simavr's pending cycle timers are not in arduous's states, so a loaded state resumes close to,
    // but not bit-exactly like, the console that saved it (a known arduous gap; Arduboy rooms stream)
    frames(core, 40, 1 << PAD.UP);
    const up = paddleRows(core);
    frames(core, 80, 1 << PAD.DOWN);
    assert.ok(up[0] < paddleRows(core)[0], 'the loaded game still plays');

    const [one, two] = [await boot(t), await boot(t)];
    for (let i = 0; i < 300; i++) {
        const buttons = (i === 10 ? 1 << PAD.A : 0) | (i % 50 < 25 ? 1 << PAD.UP : 1 << PAD.DOWN);
        frames(one, 1, buttons);
        frames(two, 1, buttons);
    }
    assert.equal(one.stateHash(), two.stateHash());
});
