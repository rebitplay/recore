/* Atari 8-bit computers on atari800, with the generated executable (tests/fixtures/atari8bit-test-xex.mjs).
 * The AltirraOS replacement OS is built into the core, so nothing is needed from outside the repo.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ATARI8_DISK_MARKER, ATARI8_TEST, atari8bitTestAtr, atari8bitTestXex } from '../fixtures/atari8bit-test-xex.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/atari800.json'), 'utf8'));
const artifact = path.join(root, `build/out/atari800_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const skip = !existsSync(artifact);
const SYSTEM_RAM = 2;
const JOYPAD = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, L2: 12, R2: 13 };
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const ram = (core, address) => core.memory(SYSTEM_RAM)[address];

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    // atari800 reads its content by path
    assert.equal(core.needsFile('/content/test.xex'), true);
    core.writeFile('/content/test.xex', atari8bitTestXex());
    core.loadPath('/content/test.xex');
    // the OS boots and the executable loads; then it counts frames
    for (let i = 0; i < 600 && ram(core, ATARI8_TEST.counter) < 5; i++) frames(core, 1);
    assert.ok(ram(core, ATARI8_TEST.counter) >= 5, 'the executable runs');
    return core;
}

test('atari800 info, AV and memory', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.match(info.libraryName, /Atari800/i);
    for (const extension of ['xex', 'atr', 'car', 'cas']) assert.match(info.validExtensions, new RegExp(`\\b${extension}\\b`));
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [336, 240, 44100]);
    assert.equal(core.memory(SYSTEM_RAM).length, 65536, 'SYSTEM_RAM is the whole 64 KiB address space');
    assert.equal(core.memory(0).length, 0, 'no battery save: states only');
});

test('atari800 runs the executable: a frame a frame, the red background and a tone', { skip }, async (t) => {
    const core = await boot(t);
    const counter = ram(core, ATARI8_TEST.counter);
    frames(core, 10);
    assert.equal(ram(core, ATARI8_TEST.counter), (counter + 10) & 0xff);
    const frame = core.frame();
    const [r, g, b] = core.pixel(frame, 8, 8);
    assert.ok(r > 100 && g < 80 && b < 80, `a red border (${r},${g},${b})`);
    core.call('recore_audio_clear');
    frames(core, 2);
    assert.ok(core.audioPeak() > 1000, 'POKEY plays the tone');
});

test('atari800 maps the RetroPad to the joystick, the console keys and Return / Esc', { skip }, async (t) => {
    const core = await boot(t);
    const read = () => [ATARI8_TEST.stick, ATARI8_TEST.trigger, ATARI8_TEST.consol].map((address) => ram(core, address));
    assert.deepEqual(read(), [15, 1, 7], 'released');
    for (const [button, expected] of [
        [JOYPAD.UP, [14, 1, 7]],
        [JOYPAD.DOWN, [13, 1, 7]],
        [JOYPAD.LEFT, [11, 1, 7]],
        [JOYPAD.RIGHT, [7, 1, 7]],
        [JOYPAD.B, [15, 0, 7]], // Fire
        [JOYPAD.START, [15, 1, 6]],
        [JOYPAD.SELECT, [15, 1, 5]],
        [JOYPAD.L, [15, 1, 3]], // Option
    ]) {
        frames(core, 3, 1 << button);
        assert.deepEqual(read(), expected, `button ${button}`);
        frames(core, 3);
    }
    // keys: Return (X), Esc (L2), Space (Y) as Atari key codes
    for (const [button, code] of [[JOYPAD.X, 12], [JOYPAD.L2, 28], [JOYPAD.Y, 33]]) {
        frames(core, 3, 1 << button);
        assert.equal(ram(core, ATARI8_TEST.key), code, `key for button ${button}`);
        frames(core, 3);
    }
});

test('atari800 states restore RAM; identical inputs from a shared state stay identical', { skip }, async (t) => {
    const core = await boot(t);
    const state = core.saveState();
    const before = core.memory(SYSTEM_RAM);
    frames(core, 30, 1 << JOYPAD.B);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), before);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), before);
    const other = await boot(t);
    other.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = (i % 9 < 4 ? 1 << JOYPAD.B : 0) | (i % 20 < 10 ? 1 << JOYPAD.LEFT : 1 << JOYPAD.RIGHT);
        frames(core, 1, buttons);
        frames(other, 1, buttons);
    }
    assert.equal(core.stateHash(), other.stateHash());
});

test('atari800 boots a disk image (.atr) from drive 1', { skip }, async (t) => {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    core.writeFile('/content/boot.atr', atari8bitTestAtr());
    core.loadPath('/content/boot.atr');
    for (let i = 0; i < 900 && ram(core, ATARI8_DISK_MARKER.address) !== ATARI8_DISK_MARKER.value; i++) frames(core, 1);
    assert.equal(ram(core, ATARI8_DISK_MARKER.address), ATARI8_DISK_MARKER.value, 'the boot sector ran');
});
