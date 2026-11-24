/* Atari Jaguar on Virtual Jaguar. The pad test uses the generated cartridge
 * (tests/fixtures/jaguar-test-cart.mjs); video and audio use JagNICCC2000, the public-domain
 * 42Bastian/JaguarDemos build the core's own repository carries (test/roms/jagniccc.j64 at the
 * pinned commit). The cartridge boot is the core's built-in HLE, so no BIOS file is needed.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { JAGUAR_TEST_COUNTER, JAGUAR_TEST_PAD, jaguarTestCart } from '../fixtures/jaguar-test-cart.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/virtualjaguar.json'), 'utf8'));
const artifact = path.join(root, `build/out/virtualjaguar_recore_${recipe.build}.js`);
const demo = path.join(root, recipe.source.checkout, 'test/roms/jagniccc.j64');
const skip = !existsSync(artifact);
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const word = (core, address) => new DataView(core.memory(SYSTEM_RAM).buffer).getUint16(address);
const rows = (core) => [0, 1, 2, 3].map((row) => [word(core, JAGUAR_TEST_PAD + row * 4), word(core, JAGUAR_TEST_PAD + row * 4 + 2)]);
const counter = (core) => new DataView(core.memory(SYSTEM_RAM).buffer).getUint32(JAGUAR_TEST_COUNTER);

async function boot(t, content = jaguarTestCart(), save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/test.j64'), false, 'cartridges load from memory');
    core.loadContent('/content/test.j64', content);
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

test('virtualjaguar info, AV, memory and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'Virtual Jaguar');
    assert.match(info.validExtensions, /j64/);
    assert.equal(info.raConsoleId, 17);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [320, 240]);
    assert.ok(Math.abs(av.fps - 60) < 0.5, `NTSC (${av.fps})`);
    assert.equal(core.memory(SYSTEM_RAM).length, 0x200000, 'SYSTEM_RAM is the 2 MiB main RAM');
    assert.equal(core.memory(SAVE_RAM).length, 128, 'SAVE_RAM is the 128-byte cartridge EEPROM');
});

test('virtualjaguar runs the cartridge and maps the pad', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 10);
    const idle = rows(core);
    assert.ok(counter(core) > 1000, `the 68000 runs the cartridge (${counter(core)} loops)`);
    // Released: every row reads all-ones in the pad bits.
    for (const [stick, buttons] of idle) {
        assert.equal(stick & 0x0f00, 0x0f00);
        assert.equal(buttons & 0x3, 0x3);
    }
    // RetroPad id -> [row, register (0 JOYSTICK, 1 JOYBUTS), bit pulled low]
    const map = {
        4: [0, 0, 8], 5: [0, 0, 9], 6: [0, 0, 10], 7: [0, 0, 11], // Up Down Left Right
        8: [0, 1, 1], // A -> A
        0: [1, 1, 1], // B -> B
        1: [2, 1, 1], // Y -> C
        2: [0, 1, 0], // Select -> Pause
        3: [3, 1, 1], // Start -> Option
        9: [2, 0, 8], // X -> keypad 0
        10: [1, 0, 11], 11: [2, 0, 11], 12: [3, 0, 11], // L R L2 -> keypad 1 2 3
        13: [1, 0, 10], 14: [2, 0, 10], 15: [3, 0, 10], // R2 L3 R3 -> keypad 4 5 6
    };
    for (const [id, [row, register, bit]] of Object.entries(map)) {
        frames(core, 2, 1 << Number(id));
        const pressed = rows(core);
        for (let r = 0; r < 4; r++) {
            for (let reg = 0; reg < 2; reg++) {
                const expected = r === row && reg === register ? idle[r][reg] & ~(1 << bit) : idle[r][reg];
                assert.equal(pressed[r][reg], expected, `button ${id}: row ${r} reg ${reg}`);
            }
        }
    }
    frames(core, 2);
    assert.deepEqual(rows(core), idle);
});

test('virtualjaguar keeps a restored EEPROM across frames and fresh boots', { skip }, async (t) => {
    const save = new Uint8Array(128).map((_, i) => (i * 37 + 5) & 0xff);
    const core = await boot(t, jaguarTestCart(), save);
    frames(core, 30);
    assert.deepEqual(core.memory(SAVE_RAM), save, 'the core unpacks the save into its EEPROM and packs it back');
    const state = core.saveState();
    // A fresh boot with another save, loading the state before its first frame (a resume).
    const fresh = await boot(t, jaguarTestCart(), new Uint8Array(128).fill(0x11));
    fresh.loadState(state);
    assert.deepEqual(fresh.memory(SAVE_RAM), save, 'SAVE_RAM follows the state at once');
    frames(fresh, 2);
    assert.deepEqual(fresh.memory(SAVE_RAM), save, 'the first frame does not unpack the stale save over it');
    // And after running: a later state load replaces the EEPROM again.
    fresh.loadState(core.saveState());
    assert.deepEqual(fresh.memory(SAVE_RAM), save);
});

test('virtualjaguar states restore RAM and identical inputs stay identical', { skip }, async (t) => {
    const a = await boot(t), b = await boot(t);
    frames(a, 20);
    const state = a.saveState();
    const earlier = counter(a);
    frames(a, 30);
    assert.notEqual(counter(a), earlier);
    a.loadState(state);
    assert.equal(counter(a), earlier);
    b.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = i % 13 < 4 ? 1 << 8 : 0;
        frames(a, 1, buttons);
        frames(b, 1, buttons);
    }
    assert.equal(a.stateHash(), b.stateHash());
});

test('virtualjaguar plays JagNICCC2000 with picture and sound', { skip: skip || !existsSync(demo) }, async (t) => {
    const core = await boot(t, new Uint8Array(readFileSync(demo)));
    let peak = 0;
    for (let i = 0; i < 400; i++) {
        core.call('recore_audio_clear');
        core.runFrame();
        if (i >= 300) peak = Math.max(peak, core.audioPeak());
    }
    assert.ok(peak > 8000, `the DSP plays the soundtrack (peak ${peak})`);
    const frame = core.frame();
    let lit = 0;
    const colours = new Set();
    for (let y = 0; y < frame.height; y += 2) {
        for (let x = 0; x < frame.width; x += 2) {
            const [r, g, b] = core.pixel(frame, x, y);
            if (r + g + b > 60) lit++;
            colours.add((r << 16) | (g << 8) | b);
        }
    }
    assert.ok(lit > 5000, `the object processor and blitter draw the scene (${lit} lit samples)`);
    assert.ok(colours.size > 4, `in colour (${colours.size} colours)`);
});
