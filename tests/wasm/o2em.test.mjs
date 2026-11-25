/* Odyssey 2 / Videopac on O2EM, with the generated cartridge (tests/fixtures/odyssey2-test-rom.mjs).
 * The BIOS is kept outside the repo: REBIT_FIXTURES=/tmp/rt-fixtures with o2/o2rom.bin (MD5 562d5ebf9e030a40d6fabfc2f33139fd).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { O2_TEST, odyssey2TestRom } from '../fixtures/odyssey2-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/o2em.json'), 'utf8'));
const artifact = path.join(root, `build/out/o2em_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const bios = path.join(process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures', 'o2/o2rom.bin');
const skip = !existsSync(artifact) || !existsSync(bios);
const SYSTEM_RAM = 2;
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const ram = (core) => core.memory(SYSTEM_RAM);

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    // O2EM reads the BIOS from /system while it loads the game
    core.writeFile('/system/o2rom.bin', readFileSync(bios));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/test.bin'), false, 'cartridges load from memory');
    core.loadContent('/content/test.bin', odyssey2TestRom());
    frames(core, 60);
    return core;
}

test('o2em: the BIOS is the known G7000 dump', { skip }, () => {
    assert.equal(createHash('md5').update(readFileSync(bios)).digest('hex'), '562d5ebf9e030a40d6fabfc2f33139fd');
});

test('o2em info, AV and memory', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(core.info().libraryName, 'O2EM');
    assert.match(core.info().validExtensions, /\bbin\b/);
    assert.equal(core.info().raConsoleId, 23);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps], [340, 250, 60]);
    assert.equal(ram(core).length, 320, 'SYSTEM_RAM: 64 bytes of 8048 RAM, then 256 of external RAM');
    assert.equal(core.memory(0).length, 0, 'no battery save: states only');
});

test('o2em runs the cartridge: a picture, a counter and the VDC tone', { skip }, async (t) => {
    const core = await boot(t);
    const frame = core.frame();
    const [r, g, b] = core.pixel(frame, 170, 125);
    assert.ok(r + g + b > 100, `the BIOS background colour (${r},${g},${b})`);
    const before = ram(core)[O2_TEST.counter];
    frames(core, 1);
    assert.notEqual(ram(core)[O2_TEST.counter], before);
    let peak = 0;
    for (let i = 0; i < 5; i++) {
        core.call('recore_audio_clear');
        frames(core, 1);
        peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 1000, `the sound shift register plays (${peak})`);
});

test('o2em maps the RetroPad to joystick 1', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(ram(core)[O2_TEST.joystick], 0xff, 'released (active low)');
    // RetroPad id -> joystick bit: Up 0, Right 1, Down 2, Left 3, B (Action) 4
    for (const [button, bit] of [[4, 0], [7, 1], [5, 2], [6, 3], [0, 4]]) {
        frames(core, 2, 1 << button);
        assert.equal(ram(core)[O2_TEST.joystick], 0xff ^ (1 << bit), `button ${button}`);
        frames(core, 2);
    }
});

test('o2em states restore RAM; identical inputs from a shared state stay identical', { skip }, async (t) => {
    const core = await boot(t);
    const state = core.saveState();
    const before = ram(core);
    frames(core, 20, 1);
    core.loadState(state);
    assert.deepEqual(ram(core), before);
    const other = await boot(t);
    other.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = (i % 7 < 3 ? 1 : 0) | (i % 20 < 10 ? 1 << 6 : 1 << 7);
        frames(core, 1, buttons);
        frames(other, 1, buttons);
    }
    assert.equal(core.stateHash(), other.stateHash());
});
