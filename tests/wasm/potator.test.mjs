/* Watara Supervision on potator, with the generated cartridge (tests/fixtures/supervision-test-rom.mjs).
 * No BIOS. potator exposes no RAM region, so the cartridge draws its input onto the LCD and the test reads it back.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SUPERVISION_COUNTER_ROW, SUPERVISION_INPUT_ROW, supervisionTestRom } from '../fixtures/supervision-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/potator.json'), 'utf8'));
const artifact = path.join(root, `build/out/potator_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const skip = !existsSync(artifact);
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
// four 2-bit LCD pixels back into a byte (shade 0 is the lightest)
function lcdByte(core, row, start = 0) {
    const frame = core.frame();
    let value = 0;
    for (let k = 0; k < 4; k++) {
        const level = core.pixel(frame, start + k, row)[0];
        const shade = level > 200 ? 0 : level > 130 ? 1 : level > 60 ? 2 : 3;
        value |= shade << (2 * k);
    }
    return value;
}

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    const path = '/content/test.sv';
    if (core.needsFile(path)) {
        core.writeFile(path, supervisionTestRom());
        core.loadPath(path);
    } else core.loadContent(path, supervisionTestRom());
    frames(core, 10);
    return core;
}

test('potator info and AV', { skip }, async (t) => {
    const core = await boot(t);
    assert.match(core.info().validExtensions, /\bsv\b/);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps], [160, 160, 60]);
    assert.equal(core.memory(0).length, 0, 'no battery save: states only');
});

test('potator runs the cartridge: picture, a counter and a tone', { skip }, async (t) => {
    const core = await boot(t);
    const [r, g, b] = core.pixel(core.frame(), 2, 2);
    assert.ok(r + g + b < 30, 'the painted rows are black');
    const counter = () => lcdByte(core, SUPERVISION_COUNTER_ROW, 4) | (lcdByte(core, SUPERVISION_COUNTER_ROW, 8) << 8);
    const before = counter();
    frames(core, 1);
    assert.notEqual(counter(), before, 'the program runs');
    core.call('recore_audio_clear');
    frames(core, 2);
    assert.ok(core.audioPeak() > 1000, 'the tone plays');
});

test('potator maps the RetroPad to the controller port', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(lcdByte(core, SUPERVISION_INPUT_ROW), 0xff, 'released (active low)');
    // RetroPad id -> controller bit: Right 0, Left 1, Down 2, Up 3, B 4, A 5, Select 6, Start 7
    for (const [button, bit] of [[7, 0], [6, 1], [5, 2], [4, 3], [0, 4], [8, 5], [2, 6], [3, 7]]) {
        frames(core, 2, 1 << button);
        assert.equal(lcdByte(core, SUPERVISION_INPUT_ROW), 0xff ^ (1 << bit), `button ${button}`);
        frames(core, 2);
    }
});

test('potator states restore; identical inputs from a shared state stay identical', { skip }, async (t) => {
    const core = await boot(t);
    const state = core.saveState();
    const hash = core.stateHash();
    frames(core, 20, 1);
    core.loadState(state);
    assert.equal(core.stateHash(), hash);
    const other = await boot(t);
    other.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = i % 7 < 3 ? 1 : 1 << 8;
        frames(core, 1, buttons);
        frames(other, 1, buttons);
    }
    assert.equal(core.stateHash(), other.stateHash());
});
