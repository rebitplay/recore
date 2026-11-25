/* Mega Duck on sameduck, with the generated cartridge (tests/fixtures/megaduck-test-rom.mjs). No boot ROM or BIOS. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DUCK_TEST, megaDuckTestRom } from '../fixtures/megaduck-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/sameduck.json'), 'utf8'));
const artifact = path.join(root, `build/out/sameduck_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const skip = !existsSync(artifact);
const SYSTEM_RAM = 2;
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const ram = (core) => core.memory(SYSTEM_RAM);
const counter = (core) => ram(core)[DUCK_TEST.counter] | (ram(core)[DUCK_TEST.counter + 1] << 8);

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    // sameduck reads the cartridge by path
    assert.equal(core.needsFile('/content/test.bin'), true);
    core.writeFile('/content/test.bin', megaDuckTestRom());
    core.loadPath('/content/test.bin');
    frames(core, 10);
    return core;
}

test('sameduck info, AV and memory', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(core.info().libraryName, 'SameDuck');
    assert.match(core.info().validExtensions, /\bbin\b/);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [160, 144]);
    assert.ok(Math.abs(av.fps - 59.73) < 0.01);
    assert.equal(ram(core).length, 8192, 'SYSTEM_RAM is the 8 KiB work RAM at $C000');
    assert.equal(core.memory(0).length, 0, 'no battery save: states only');
});

test('sameduck runs the cartridge: the Duck LCD layout, a counter and a square wave', { skip }, async (t) => {
    const core = await boot(t);
    const frame = core.frame();
    for (const [x, y] of [[0, 0], [80, 72], [159, 143]]) assert.deepEqual(core.pixel(frame, x, y), [0, 0, 0], `tile 0 is black at ${x},${y}`);
    const before = counter(core);
    frames(core, 1);
    assert.notEqual(counter(core), before);
    // SameBoy's output ramps up after the channel starts
    frames(core, 60);
    core.call('recore_audio_clear');
    frames(core, 1);
    assert.ok(core.audioPeak(65536) > 1000, 'channel 1 plays');
});

test('sameduck maps the RetroPad to the joypad', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(ram(core)[DUCK_TEST.input], 0xff, 'released (active low)');
    // RetroPad id -> bit: A 0, B 1, Select 2, Start 3, Right 4, Left 5, Up 6, Down 7
    for (const [button, bit] of [[8, 0], [0, 1], [2, 2], [3, 3], [7, 4], [6, 5], [4, 6], [5, 7]]) {
        frames(core, 2, 1 << button);
        assert.equal(ram(core)[DUCK_TEST.input], 0xff ^ (1 << bit), `button ${button}`);
        frames(core, 2);
    }
});

test('sameduck states restore RAM; identical inputs from a shared state stay identical', { skip }, async (t) => {
    const core = await boot(t);
    const state = core.saveState();
    const before = ram(core);
    frames(core, 20, 1);
    core.loadState(state);
    assert.deepEqual(ram(core), before);
    const other = await boot(t);
    other.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = i % 7 < 3 ? 1 : 1 << 8;
        frames(core, 1, buttons);
        frames(other, 1, buttons);
    }
    assert.equal(core.stateHash(), other.stateHash());
});
