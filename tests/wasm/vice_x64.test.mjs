/*
 * Headless test of vice_x64_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated C64 program from tests/fixtures/c64-test-content.mjs as .prg, .d64 and .t64,
 * with production's core options (rebit-client buildRetroarchCoreConfig). VICE's KERNAL and BASIC
 * are built into the core, as in production. Real games: tests/local/vice-real.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    C64_COLOR,
    C64_COUNTER,
    C64_KEY,
    C64_KEY_A,
    C64_KEY_NONE,
    C64_PORT1,
    C64_PORT2,
    c64TestD64,
    c64TestPrg,
    c64TestT64,
} from '../fixtures/c64-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/vice_x64_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const JOYPAD_UP = 4;
const RETROK_a = 97;
const RETROK_RCTRL = 305;
const RECORE_CAP_DISK_CONTROL = 1n << 3n;
const RECORE_CAP_KEYBOARD = 1n << 4n;

/** rebit-client's buildRetroarchCoreConfig('vice_x64'). */
const PRODUCTION_OPTIONS = {
    vice_c64_model: 'C64 PAL auto',
    vice_joyport: '2',
    vice_joyport_type: '1',
    vice_autostart: 'enabled',
    vice_drive_true_emulation: 'enabled',
    vice_autoloadwarp: 'disabled',
    vice_warp_boost: 'disabled',
    vice_sid_engine: 'ReSID',
    vice_aspect_ratio: 'auto',
    vice_crop: 'disabled',
    vice_statusbar_startup: 'disabled',
    vice_statusbar_messages: 'enabled',
    vice_keyboard_keymap: 'positional',
};

async function boot(files, contentPath) {
    const core = await loadArtifact(artifact);
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) assert.equal(core.option(key, value), 0, key);
    assert.equal(core.call('recore_init'), 0);
    for (const [file, bytes] of Object.entries(files)) core.writeFile(file, bytes);
    assert.equal(core.needsFile(contentPath), true, 'VICE reads content from the file system');
    core.loadPath(contentPath);
    return core;
}

const ram = (core, address) => core.memory(RETRO_MEMORY_SYSTEM_RAM)[address];
const run = (core, frames) => {
    let peak = 0;
    for (let i = 0; i < frames; i += 1) {
        core.runFrame();
        peak = Math.max(peak, core.audioPeak());
    }
    return peak;
};
/** Frames until the program runs: its frame counter goes up by one per frame for 10 frames. */
function runUntilProgram(core, limit) {
    let previous = ram(core, C64_COUNTER);
    let steady = 0;
    for (let frame = 0; frame < limit; frame += 1) {
        core.runFrame();
        core.audioPeak();
        const counter = ram(core, C64_COUNTER);
        steady = counter === ((previous + 1) & 0xff) ? steady + 1 : 0;
        previous = counter;
        if (steady >= 10) return frame;
    }
    return -1;
}
/** The colour index the program last painted, from the pixel at the top-left of the border. */
function border(core) {
    const frame = core.frame();
    return core.pixel(frame, 4, 4);
}

test('VICE x64 boots the program from .prg, .d64 and .t64 with production options', { skip }, async () => {
    const prg = c64TestPrg();
    for (const [name, bytes, limit] of [
        ['test.prg', prg, 400],
        ['test.d64', c64TestD64(prg), 3000],
        ['test.t64', c64TestT64(prg), 3000],
    ]) {
        const core = await boot({ [`/content/${name}`]: bytes }, `/content/${name}`);
        const info = core.info();
        assert.equal(info.emulatorCore, 'vice_x64');
        assert.equal(info.libraryVersion, '3.10 7946cfa', 'the production build reports VICE 3.10 at 7946cfa');
        assert.equal(info.raConsoleId, 30);
        assert.equal(info.keyboard, true);
        const caps = BigInt(core.call('recore_capabilities'));
        assert.ok(caps & RECORE_CAP_KEYBOARD && caps & RECORE_CAP_DISK_CONTROL);
        const frames = runUntilProgram(core, limit);
        assert.ok(frames >= 0, `${name}: the program runs (autostart)`);
        const av = core.av();
        assert.equal(Math.round(av.fps * 100), 5012, 'PAL C64 timing');
        const frame = core.frame();
        assert.deepEqual([frame.width, frame.height], [384, 272]);
        const idle = border(core);
        const peak = run(core, 50);
        assert.ok(peak > 1000, `${name}: SID sound (peak ${peak})`);
        assert.deepEqual(border(core), idle, 'a steady picture while idle');
        core.call('recore_deinit');
    }
});

test('VICE x64 input: joystick in port 2, the keyboard, the joyport switch hotkey', { skip }, async () => {
    const core = await boot({ '/content/test.prg': c64TestPrg() }, '/content/test.prg');
    assert.ok(runUntilProgram(core, 400) >= 0);
    const idle = border(core);
    assert.equal(ram(core, C64_PORT2) & 0x1f, 0x1f, 'nothing held on port 2');

    core.setButtons(0, 1 << JOYPAD_B);
    run(core, 3);
    assert.equal(ram(core, C64_PORT2) & 0x10, 0, 'RetroPad B is fire on port 2 (vice_joyport 2)');
    const fire = border(core);
    assert.notDeepEqual(fire, idle);
    core.setButtons(0, 1 << JOYPAD_UP);
    run(core, 3);
    assert.equal(ram(core, C64_PORT2) & 0x01, 0, 'up on port 2');
    core.setButtons(0, 0);
    run(core, 3);
    assert.deepEqual(border(core), idle);

    core.key(true, RETROK_a);
    run(core, 4);
    assert.equal(ram(core, C64_KEY), C64_KEY_A, 'A reaches the C64 keyboard matrix');
    assert.notDeepEqual(border(core), idle);
    core.key(false, RETROK_a);
    run(core, 4);
    assert.equal(ram(core, C64_KEY), C64_KEY_NONE);

    // VICE's own hotkey (vice_mapper_joyport_switch, RETROK_RCTRL) moves the RetroPad to port 1
    core.key(true, RETROK_RCTRL);
    run(core, 3);
    core.key(false, RETROK_RCTRL);
    run(core, 3);
    core.setButtons(0, 1 << JOYPAD_B);
    run(core, 3);
    assert.equal(ram(core, C64_PORT1) & 0x10, 0, 'after the switch, fire is on port 1');
    assert.equal(ram(core, C64_PORT2) & 0x10, 0x10, 'and no longer on port 2');
    core.setButtons(0, 0);
    run(core, 3);
    void C64_COLOR;
    core.call('recore_deinit');
});

test('VICE x64 states restore the machine; replays from a state are deterministic; slots', { skip }, async () => {
    const core = await boot({ '/content/test.prg': c64TestPrg() }, '/content/test.prg');
    assert.ok(runUntilProgram(core, 400) >= 0);
    run(core, 20);
    const state = core.saveState();
    assert.ok(state.length > 100000, `a VICE snapshot (${state.length} bytes)`);
    assert.equal(String.fromCharCode(...state.subarray(0, 19)), 'VICE Snapshot File\x1a');
    const counter = ram(core, C64_COUNTER);
    run(core, 100);
    assert.notEqual(ram(core, C64_COUNTER), counter);
    core.loadState(state);
    // the snapshot is taken at a CPU trap a few cycles in; the counter is the saved one or one past it
    assert.ok((ram(core, C64_COUNTER) - counter + 256) % 256 <= 1, 'the counter comes back with the state');

    // VICE paces itself with the frontend's clock (GET_PERF_INTERFACE: retro_ticks -> vsyncarch_gettime),
    // wall time on RetroArch and Recore alike, so replays get the same clock here. Its CIA time-of-day
    // tick counter is not in the snapshot (two CIA bytes and one drive byte can differ between replays);
    // RAM and the picture must not.
    const realNow = performance.now;
    let clock = 0;
    performance.now = () => clock;
    const replay = () => {
        clock = 1e6;
        core.loadState(state);
        for (let frame = 0; frame < 300; frame += 1) {
            clock += 20;
            core.setButtons(0, frame % 30 < 5 ? 1 << JOYPAD_B : 0);
            if (frame === 40) core.key(true, RETROK_a);
            if (frame === 50) core.key(false, RETROK_a);
            core.runFrame();
            core.audioPeak();
        }
        core.setButtons(0, 0);
        const frame = core.frame();
        const picture = Buffer.from(core.module.HEAPU8.subarray(frame.data, frame.data + frame.pitch * frame.height)).toString('base64');
        return { memory: Buffer.from(core.memory(RETRO_MEMORY_SYSTEM_RAM)).toString('base64'), picture };
    };
    try {
        const first = replay();
        const second = replay();
        assert.equal(second.memory, first.memory, 'the same inputs from the same state give the same 64 KB of RAM');
        assert.equal(second.picture, first.picture, 'and the same picture');
    } finally {
        performance.now = realNow;
    }

    assert.equal(core.call('recore_slots_configure', 2), 0);
    assert.equal(core.call('recore_slot_save', 0), 0);
    const atSlot = ram(core, C64_COUNTER);
    run(core, 30);
    assert.equal(core.call('recore_slot_load', 0), 0);
    assert.ok((ram(core, C64_COUNTER) - atSlot + 256) % 256 <= 1, 'a rollback slot restores the counter');
    core.call('recore_deinit');
});

test('VICE x64 disk control: an M3U of two disks, swapped as the console does', { skip }, async () => {
    const prg = c64TestPrg();
    const files = {
        '/content/side-a.d64': c64TestD64(prg, { diskName: 'SIDE A' }),
        '/content/side-b.d64': c64TestD64(prg, { diskName: 'SIDE B' }),
        '/content/game.m3u': new TextEncoder().encode('side-a.d64\nside-b.d64\n'),
    };
    const core = await boot(files, '/content/game.m3u');
    assert.ok(runUntilProgram(core, 3000) >= 0, 'autostarts the first disk of the playlist');
    assert.equal(core.call('recore_disk_count'), 2);
    assert.equal(core.call('recore_disk_index'), 0);
    assert.equal(core.call('recore_disk_ejected'), 0);
    const labels = [0, 1].map((index) => core.text(core.call('recore_disk_label', index)));
    assert.deepEqual(labels, ['side-a', 'side-b']);
    // RetroArch's order: open the tray, next disk, close the tray
    assert.equal(core.call('recore_disk_set_index', 1), -1, 'the index changes only with the tray open');
    assert.equal(core.call('recore_disk_eject', 1), 0);
    assert.equal(core.call('recore_disk_set_index', 1), 0);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    run(core, 10);
    assert.equal(core.call('recore_disk_index'), 1);
    assert.equal(core.call('recore_disk_ejected'), 0);
    // the program keeps running across the swap
    const counter = ram(core, C64_COUNTER);
    run(core, 10);
    assert.notEqual(ram(core, C64_COUNTER), counter);
    core.call('recore_deinit');
});
