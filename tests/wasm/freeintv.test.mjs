/* Intellivision on FreeIntv. The game is 4-Tris by Joe Zbiciak (GPL-2.0), which FreeIntv's own
 * repository ships in open-content/; the Executive ROM and GROM are not in the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/freeintv.test.mjs   (intv/exec.bin, intv/grom.bin)
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/freeintv.json'), 'utf8'));
const artifact = path.join(root, `build/out/freeintv_recore_${recipe.build}.js`);
const game = path.resolve(root, recipe.source.checkout, 'open-content/4-Tris/4-tris.bin');
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'intv', name);
const skip = !existsSync(artifact) || !existsSync(game) || !['exec.bin', 'grom.bin'].every((name) => fixture(name) && existsSync(fixture(name)));
const SYSTEM_RAM = 2;
const JOYPAD = { B: 0, Y: 1, SELECT: 2, START: 3, A: 8, X: 9, L: 10, R: 11, L2: 12, R2: 13, L3: 14 };
// FreeIntv's memory is 16-bit words kept as 32-bit ints; the right controller (player 1) is $1FE
const CONTROLLER = 0x1fe * 4;
const KEY = { 1: 0x81, 2: 0x41, 3: 0x21, 4: 0x82, 5: 0x42, 6: 0x22, 7: 0x84, 8: 0x44, 9: 0x24, 0: 0x48, C: 0x88, E: 0x28 };
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    // FreeIntv loads the BIOS while it initializes
    core.writeFile('/system/exec.bin', readFileSync(fixture('exec.bin')));
    core.writeFile('/system/grom.bin', readFileSync(fixture('grom.bin')));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/4-tris.bin'), true, 'FreeIntv reads the cartridge by path');
    core.writeFile('/content/4-tris.bin', readFileSync(game));
    core.loadPath('/content/4-tris.bin');
    return core;
}

test('freeintv info, AV and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'freeintv');
    assert.equal(info.validExtensions, 'int|bin|rom');
    assert.equal(info.raConsoleId, 45);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps, av.sampleRate], [352, 224, 60, 44100]);
    assert.equal(core.memory(0).length, 0, 'no battery save on the Intellivision');
});

test('freeintv boots 4-Tris through the BIOS, with sound, and B starts it', { skip }, async (t) => {
    const core = await boot(t);
    let peak = 0;
    for (let i = 0; i < 300; i++) {
        core.runFrame();
        peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 1000, `audio peak ${peak}`);
    const before = core.memory(SYSTEM_RAM);
    frames(core, 6, 1 << JOYPAD.B);
    frames(core, 120);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), before, 'the game started');
});

test('freeintv: every keypad key has its own button (Recore patch)', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 30);
    const base = core.call('recore_input_block');
    const analog = (rx, ry) => {
        const v = new DataView(core.module.HEAPU8.buffer);
        v.setInt16(base + 12, rx, true);
        v.setInt16(base + 14, ry, true);
    };
    const read = () => core.memory(SYSTEM_RAM)[CONTROLLER] ^ 0xff;
    const cases = [
        [JOYPAD.X, KEY[1]],
        [JOYPAD.L, KEY[2]],
        [JOYPAD.R, KEY[3]],
        [JOYPAD.L2, KEY[4]],
        [JOYPAD.R2, KEY[5]],
        [JOYPAD.L3, KEY[6]],
        [[-0x7fff, 0], KEY[7]],
        [[0x7fff, 0], KEY[8]],
        [[0, -0x7fff], KEY[9]],
        [[0, 0x7fff], KEY[0]],
        [JOYPAD.SELECT, KEY.C],
        [JOYPAD.START, KEY.E],
        [JOYPAD.Y, 0xa0],
        // FreeIntv: RetroPad A is the left side button, B the right
        [JOYPAD.A, 0x60],
        [JOYPAD.B, 0xc0],
    ];
    for (const [input, expected] of cases) {
        if (Array.isArray(input)) {
            analog(...input);
            frames(core, 2);
        } else frames(core, 2, 1 << input);
        assert.equal(read(), expected, `input ${input} gives ${expected.toString(16)}`);
        analog(0, 0);
        frames(core, 2);
        assert.equal(read(), 0, 'released');
    }
});

test('freeintv states restore and continue identically', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 300);
    frames(core, 6, 1 << JOYPAD.B);
    frames(core, 60);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 60, 1 << JOYPAD.A);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t);
    fresh.loadState(state);
    frames(core, 120, 1 << JOYPAD.Y);
    frames(fresh, 120, 1 << JOYPAD.Y);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
    assert.equal(fresh.stateHash(), core.stateHash(), 'deterministic after a shared state');
});
