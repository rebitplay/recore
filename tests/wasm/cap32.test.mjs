/*
 * Headless test of cap32_recore_1 (Caprice32, Amstrad CPC) in Node: node --test 'tests/wasm/*.test.mjs'.
 * Uses the generated disk image from tests/fixtures/computer-test-content.mjs, with the options
 * production's console passes (buildRetroarchCoreConfig in rebit-client).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cpcTestDisk, cpcTestProgram } from '../fixtures/computer-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/cap32_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const RETROK_SPACE = 32;
const RECORE_KEY_STATE_ONLY = 1;
const RECORE_CAP_DISK_CONTROL = 1n << 3n;
const RECORE_CAP_KEYBOARD = 1n << 4n;
const RECORE_CAP_NEED_FULLPATH = 1n << 7n;

// rebit-client buildRetroarchCoreConfig('cap32') for a disk image
const PRODUCTION_OPTIONS = {
    cap32_model: '6128',
    cap32_autorun: 'enabled',
    cap32_ram: '128',
    cap32_retrojoy0: 'auto',
    cap32_retrojoy1: 'auto',
    cap32_db_mapkeys: 'enabled',
    cap32_statusbar: 'onloading',
    cap32_scr_crop: 'disabled',
    cap32_gfx_colors: '16bit',
};
const COUNTER = cpcTestProgram().labels.get('counter');

async function boot(files = { '/content/recore-test.dsk': cpcTestDisk() }, content = '/content/recore-test.dsk', options = PRODUCTION_OPTIONS) {
    const core = await loadArtifact(artifact);
    // before retro_init, as RetroArch has them (and the console's host sets them): Caprice32 picks
    // its colour depth and pixel format in retro_init
    for (const [key, value] of Object.entries(options)) {
        const result = core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v)));
        assert.equal(result, 0, key);
    }
    assert.equal(core.call('recore_init'), 0);
    // Caprice32 reads its content from the file system (need_fullpath), as on RetroArch
    for (const [file, bytes] of Object.entries(files)) core.writeFile(file, bytes);
    core.loadPath(content);
    return core;
}

const corner = (core) => core.pixel(core.frame(), 8, 8);
const isBlue = ([r, g, b]) => b > 150 && r < 100;
const isRed = ([r, g, b]) => r > 150 && b < 100;
const isGreen = ([r, g, b]) => g > 150 && r < 100 && b < 100;
const counter = (core) => core.memory(RETRO_MEMORY_SYSTEM_RAM)[COUNTER];
const frames = (core, count) => {
    for (let i = 0; i < count; i += 1) core.runFrame();
};
const key = (core, down, flags = 0) =>
    assert.equal(core.call('recore_key_event_ex', down ? 1 : 0, RETROK_SPACE, down ? 32 : 0, 0, flags), 0);

test('cap32_recore_1 identifies itself as production Caprice32', { skip }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'cap32');
    assert.equal(info.libraryName, 'cap32');
    assert.equal(info.libraryVersion, '4.5.4 e2d3b94 HI', 'the version production RetroArch reports');
    assert.equal(info.validExtensions, 'dsk|sna|zip|tap|cdt|voc|cpr|m3u');
    assert.equal(info.raConsoleId, 37);
    assert.equal(info.keyboard, true, 'Caprice32 takes keys through the keyboard callback');
    assert.equal(core.needsFile('/content/game.dsk'), true);
    const capabilities = BigInt(core.call('recore_capabilities'));
    assert.ok(capabilities & RECORE_CAP_KEYBOARD);
    assert.ok(capabilities & RECORE_CAP_DISK_CONTROL);
    assert.ok(capabilities & RECORE_CAP_NEED_FULLPATH);
    const keys = core.options().options.map((option) => option.key);
    for (const option of Object.keys(PRODUCTION_OPTIONS)) assert.ok(keys.includes(option), option);
    core.call('recore_deinit');
});

test('cap32_recore_1 autoruns the disk: picture, sound, keyboard, joystick, no battery save', { skip }, async () => {
    const core = await boot();
    const av = core.av();
    assert.ok(av.fps > 50 && av.fps < 50.01, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 44100);
    // the 6128 boots, Caprice32 types RUN"TEST and the program starts
    frames(core, 400);
    const frame = core.frame();
    assert.deepEqual([frame.width, frame.height], [768, 272]);
    assert.ok(isBlue(corner(core)), `blue border and paper ${corner(core)}`);
    const before = counter(core);
    core.runFrame();
    assert.equal(counter(core), (before + 1) & 0xff, 'one frame per frame (MC WAIT FLYBACK)');
    assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0, 'no in-game save, as on RetroArch');

    core.call('recore_audio_clear');
    core.runFrame();
    assert.ok(core.audioPeak(16384) > 1000, 'the tone is audible');

    // Space through the keyboard callback
    key(core, true);
    frames(core, 6);
    assert.ok(isRed(corner(core)), `red while Space is held ${corner(core)}`);
    key(core, false);
    frames(core, 8);
    assert.ok(isGreen(corner(core)), `green once pressed ${corner(core)}`);

    // a key press outside the keyboard callback (RetroArch's RetroPad-bound keys without game focus)
    // does not reach Caprice32, which only listens to the callback
    key(core, true, RECORE_KEY_STATE_ONLY);
    frames(core, 6);
    assert.ok(isGreen(corner(core)), `the CPC does not see it ${corner(core)}`);
    key(core, false);
    frames(core, 8);

    // RetroPad B is the joystick fire (cap32_retrojoy0 auto)
    core.setButtons(0, 1 << JOYPAD_B);
    frames(core, 6);
    assert.ok(isRed(corner(core)), `red while fire is held ${corner(core)}`);
    core.setButtons(0, 0);
    frames(core, 8);
    assert.ok(isGreen(corner(core)), `green again ${corner(core)}`);
    core.call('recore_deinit');
});

test('cap32_recore_1 states: round trip, determinism from a loaded state, rollback slots', { skip }, async () => {
    const core = await boot();
    frames(core, 400);
    const state = core.saveState();
    assert.equal(state.length, core.call('recore_state_size'));
    const atState = counter(core);

    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 60; i += 1) {
            if (i === 10) key(core, true);
            if (i === 30) key(core, false);
            core.setButtons(0, i % 13 < 4 ? 1 << JOYPAD_B : 0);
            core.runFrame();
        }
        core.setButtons(0, 0);
        return core.stateHash();
    };
    const first = replay();
    assert.equal(replay(), first, 'the same keys and buttons from the same state give the same state');
    core.loadState(state);
    assert.equal(counter(core), atState);

    assert.equal(core.call('recore_slots_configure', 2), 0);
    assert.equal(core.call('recore_slot_save', 0), 0);
    const atSlot = core.stateHash();
    frames(core, 5);
    assert.equal(core.call('recore_slot_load', 0), 0);
    assert.equal(core.stateHash(), atSlot);
    core.call('recore_deinit');
});

test('cap32_recore_1 plays a disk set from an M3U playlist and swaps disks', { skip }, async () => {
    const disk = cpcTestDisk();
    const core = await boot(
        {
            '/content/rebit-amstrad-cpc-1.m3u': new TextEncoder().encode('Disk 1.dsk\nDisk 2.dsk\n'),
            '/content/Disk 1.dsk': disk,
            '/content/Disk 2.dsk': disk,
        },
        '/content/rebit-amstrad-cpc-1.m3u',
    );
    frames(core, 400);
    assert.ok(isBlue(corner(core)), 'disk 1 autoruns');
    assert.equal(core.call('recore_disk_count'), 2);
    assert.equal(core.call('recore_disk_index'), 0);
    assert.equal(core.call('recore_disk_eject', 1), 0);
    assert.equal(core.call('recore_disk_set_index', 1), 0);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    assert.equal(core.call('recore_disk_index'), 1);
    frames(core, 10);
    core.call('recore_deinit');
});

test('cap32_recore_1 with the options production uses for cartridges (6128+, 24-bit colour)', { skip }, async () => {
    // buildRetroarchCoreConfig picks these for .cpr content; Caprice32 reads the colour depth in
    // retro_init, so the host sets options before it (as RetroArch has them)
    const core = await boot(undefined, undefined, { ...PRODUCTION_OPTIONS, cap32_model: '6128+ (experimental)', cap32_gfx_colors: '24bit' });
    frames(core, 600);
    const RETRO_PIXEL_FORMAT_XRGB8888 = 1;
    assert.equal(core.frame().pixelFormat, RETRO_PIXEL_FORMAT_XRGB8888);
    assert.ok(isBlue(corner(core)), `the 6128+ runs the disk too ${corner(core)}`);
    core.call('recore_deinit');
});
