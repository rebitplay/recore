/*
 * Headless test of fuse_recore_1 (Fuse, ZX Spectrum) in Node: node --test 'tests/wasm/*.test.mjs'.
 * Uses the generated tape from tests/fixtures/computer-test-content.mjs, with the options
 * production's console passes (buildRetroarchCoreConfig in rebit-client).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { zxTestTape } from '../fixtures/computer-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/fuse_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SAVE_RAM = 0;
const JOYPAD_A = 8;
const JOYPAD_B = 0;
const RETROK_SPACE = 32;
const RECORE_KEY_STATE_ONLY = 1;
const RECORE_CAP_ACHIEVEMENTS = 1n << 2n;
const RECORE_CAP_DISK_CONTROL = 1n << 3n;

// rebit-client buildRetroarchCoreConfig('fuse')
const PRODUCTION_OPTIONS = {
    fuse_machine: 'Spectrum 48K',
    fuse_auto_load: 'enabled',
    fuse_fast_load: 'enabled',
    fuse_key_ovrlay_transp: 'enabled',
    fuse_joypad_up: 'q',
    fuse_joypad_down: 'a',
    fuse_joypad_left: 'o',
    fuse_joypad_right: 'p',
    fuse_joypad_start: 'Enter',
    fuse_joypad_a: 'Space',
    fuse_joypad_b: 'Enter',
    fuse_joypad_l: 'Caps',
    fuse_joypad_r: 'Symbol',
};

async function boot() {
    const core = await loadArtifact(artifact);
    // before retro_init, as RetroArch has them (and the console's host sets them): Caprice32 picks
    // its colour depth and pixel format in retro_init
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) {
        const result = core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v)));
        assert.equal(result, 0, key);
    }
    assert.equal(core.call('recore_init'), 0);
    core.loadContent('/content/recore-test.tap', zxTestTape());
    return core;
}

const border = (core) => core.pixel(core.frame(), 8, 8);
const isBlue = ([r, g, b]) => b > 150 && r < 100;
const isRed = ([r, g, b]) => r > 150 && b < 100;
const isGreen = ([r, g, b]) => g > 150 && r < 100 && b < 100;
const frames = (core, count) => {
    for (let i = 0; i < count; i += 1) core.runFrame();
};
const key = (core, down, flags = 0) =>
    assert.equal(core.call('recore_key_event_ex', down ? 1 : 0, RETROK_SPACE, down ? 32 : 0, 0, flags), 0);

test('fuse_recore_1 identifies itself as production Fuse, without RetroAchievements', { skip }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'fuse');
    assert.equal(info.libraryName, 'Fuse');
    assert.equal(info.libraryVersion, '1.6.0 f527427');
    assert.equal(info.validExtensions, 'tzx|tap|z80|rzx|scl|trd|dsk|dck|sna|szx|ipf|zip|m3u');
    assert.equal(info.raConsoleId, 59);
    assert.equal(core.needsFile('/content/game.tap'), false);
    const capabilities = BigInt(core.call('recore_capabilities'));
    // production forces RetroAchievements off for Fuse; the artifact is built without rcheevos
    assert.equal(capabilities & RECORE_CAP_ACHIEVEMENTS, 0n);
    assert.ok(capabilities & RECORE_CAP_DISK_CONTROL);
    const keys = core.options().options.map((option) => option.key);
    for (const option of Object.keys(PRODUCTION_OPTIONS)) assert.ok(keys.includes(option), option);
    core.call('recore_deinit');
});

test('fuse_recore_1 auto-loads the tape: picture, sound, keyboard, joystick keys, no battery save', { skip }, async () => {
    const core = await boot();
    const av = core.av();
    assert.equal(av.fps, 50);
    assert.equal(av.sampleRate, 44100);
    assert.deepEqual([av.baseWidth, av.baseHeight], [320, 288]);
    // fuse_auto_load types LOAD "" and fuse_fast_load loads the tape at once
    frames(core, 300);
    assert.ok(isBlue(border(core)), `blue border ${border(core)}`);
    assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0, 'no in-game save, as on RetroArch');

    core.call('recore_audio_clear');
    core.runFrame();
    assert.ok(core.audioPeak(16384) > 1000, 'the beeper tone is audible');

    // Fuse polls the keyboard (port 3 is the Spectrum keyboard), so a key reaches it with or
    // without the keyboard callback, as on RetroArch
    for (const flags of [0, RECORE_KEY_STATE_ONLY]) {
        key(core, true, flags);
        frames(core, 3);
        assert.ok(isRed(border(core)), `red while Space is held ${border(core)}`);
        key(core, false);
        frames(core, 3);
        assert.ok(isGreen(border(core)), `green once pressed ${border(core)}`);
    }

    // RetroPad A is Space through fuse_joypad_a; B is Enter
    core.setButtons(0, 1 << JOYPAD_A);
    frames(core, 3);
    assert.ok(isRed(border(core)), `red while A is held ${border(core)}`);
    core.setButtons(0, 1 << JOYPAD_B);
    frames(core, 3);
    assert.ok(isGreen(border(core)), `B is not Space ${border(core)}`);
    core.setButtons(0, 0);
    core.call('recore_deinit');
});

test('fuse_recore_1 states: round trip, determinism from a loaded state, rollback slots', { skip }, async () => {
    const core = await boot();
    frames(core, 300);
    const state = core.saveState();
    assert.equal(state.length, core.call('recore_state_size'));
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 60; i += 1) {
            if (i === 10) key(core, true);
            if (i === 20) key(core, false);
            core.setButtons(0, i % 9 < 3 ? 1 << JOYPAD_A : 0);
            core.runFrame();
        }
        core.setButtons(0, 0);
        return core.stateHash();
    };
    const first = replay();
    assert.equal(replay(), first, 'the same keys and buttons from the same state give the same state');

    assert.equal(core.call('recore_slots_configure', 2), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSlot = core.stateHash();
    frames(core, 5);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.equal(core.stateHash(), atSlot);
    core.call('recore_deinit');

    // a state from one session loads in a fresh one and the program runs on (the state is from
    // before any press, so the fresh session's latch is gone)
    const fresh = await boot();
    frames(fresh, 300);
    key(fresh, true);
    frames(fresh, 3);
    key(fresh, false);
    frames(fresh, 3);
    assert.ok(isGreen(border(fresh)));
    fresh.loadState(state);
    frames(fresh, 10);
    assert.ok(isBlue(border(fresh)));
    fresh.call('recore_deinit');
});

test('fuse_recore_1 plays a tape set from an M3U playlist and swaps tapes', { skip }, async () => {
    const core = await loadArtifact(artifact);
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) {
        core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v)));
    }
    assert.equal(core.call('recore_init'), 0);
    // the console writes the set's files next to the playlist, as RetroArch has them
    core.writeFile('/content/Side A.tap', zxTestTape());
    core.writeFile('/content/Side B.tap', zxTestTape());
    core.loadContent('/content/rebit-zx-spectrum-1.m3u', new TextEncoder().encode('Side A.tap\nSide B.tap\n'));
    frames(core, 300);
    assert.ok(isBlue(border(core)), `the first tape auto-loads ${border(core)}`);
    assert.equal(core.call('recore_disk_count'), 2);
    assert.equal(core.call('recore_disk_index'), 0);
    assert.equal(core.call('recore_disk_eject', 1), 0);
    assert.equal(core.call('recore_disk_set_index', 1), 0);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    assert.equal(core.call('recore_disk_index'), 1);
    frames(core, 10);
    core.call('recore_deinit');
});
