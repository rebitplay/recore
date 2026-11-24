/* Vectrex on vecx, with the generated test cartridge (tests/fixtures/vectrex-test-rom.mjs).
 * The system ROM is built into the core, so nothing is needed from outside the repo.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { vectrexTestRom, VECTREX_TEST_BUTTONS, VECTREX_TEST_COUNTER } from '../fixtures/vectrex-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/vecx.json'), 'utf8'));
const artifact = path.join(root, `build/out/vecx_recore_${recipe.build}.js`);
const skip = !existsSync(artifact);
const SYSTEM_RAM = 2; // the 1 KiB at $C800
const JOYPAD = { B: 0, Y: 1, A: 8, X: 9 };
// the BIOS's title screen and music, before the cartridge runs
const BOOT_FRAMES = 750;
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const ram = (core, address) => core.memory(SYSTEM_RAM)[address - 0xc800];

async function boot(t) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/test.vec'), false, 'cartridges load from memory');
    core.loadContent('/content/test.vec', vectrexTestRom());
    return core;
}

function lit(core) {
    const frame = core.frame();
    let count = 0;
    for (let y = 0; y < frame.height; y += 1) for (let x = 0; x < frame.width; x += 1) if (core.pixel(frame, x, y).slice(0, 3).reduce((a, b) => a + b) > 48) count += 1;
    return count;
}

test('vecx info, AV and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'VecX');
    assert.equal(info.validExtensions, 'bin|vec');
    assert.equal(info.raConsoleId, 46);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.fps], [330, 410, 50]);
    assert.equal(core.memory(SYSTEM_RAM).length, 1024);
    assert.equal(core.memory(0).length, 0, 'no battery save on the Vectrex');
});

test('vecx runs the cartridge after the BIOS: vectors, sound, one frame a frame', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    const counter = ram(core, VECTREX_TEST_COUNTER);
    frames(core, 10);
    assert.equal(ram(core, VECTREX_TEST_COUNTER), (counter + 10) & 0xff, 'the cartridge counts one per frame');
    assert.ok(lit(core) > 100, 'the square is drawn');
    let peak = 0;
    for (let i = 0; i < 30; i++) {
        core.runFrame();
        peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 500, `audio peak ${peak}`);
});

test('vecx: buttons 1-4 on A B X Y reach the cartridge', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    const idle = ram(core, VECTREX_TEST_BUTTONS);
    const seen = new Set([idle]);
    for (const button of [JOYPAD.A, JOYPAD.B, JOYPAD.X, JOYPAD.Y]) {
        frames(core, 3, 1 << button);
        const pressed = ram(core, VECTREX_TEST_BUTTONS);
        assert.ok(!seen.has(pressed), `button ${button} changes the state (${pressed.toString(2)})`);
        seen.add(pressed);
        frames(core, 3);
        assert.equal(ram(core, VECTREX_TEST_BUTTONS), idle, 'released');
    }
});

test('vecx states restore and continue identically', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 30, 1 << JOYPAD.A);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t);
    fresh.loadState(state);
    frames(core, 60, 1 << JOYPAD.B);
    frames(fresh, 60, 1 << JOYPAD.B);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
    assert.equal(fresh.stateHash(), core.stateHash(), 'deterministic after a shared state');
});

test('vecx: a state is exactly what the core writes, so a copy followed by other bytes loads', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    const size = core.call('recore_state_size');
    // fill a bigger buffer with a sentinel: the core must write exactly `size` bytes
    const pointer = core.call('recore_alloc', size + 64);
    core.module.HEAPU8.fill(0xa5, pointer, pointer + size + 64);
    const written = core.call('recore_state_save', pointer, size);
    assert.equal(written, size);
    assert.ok(core.module.HEAPU8.subarray(pointer + size, pointer + size + 64).every((byte) => byte === 0xa5), 'nothing written past the state');
    // load it from a copy with 0xFF after it (as a client's freshly allocated buffer may have)
    const state = core.module.HEAPU8.slice(pointer, pointer + size);
    core.call('recore_free', pointer);
    const copy = core.call('recore_alloc', size + 64);
    core.module.HEAPU8.fill(0xff, copy, copy + size + 64);
    core.module.HEAPU8.set(state, copy);
    assert.equal(core.call('recore_state_load', copy, size), 0);
    core.call('recore_free', copy);
    frames(core, 10);
    assert.equal(core.call('recore_state_size'), size);
});
