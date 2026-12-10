/*
 * Headless test of np2kai_recore_1 (Neko Project II kai, NEC PC-9801/PC-9821) in Node:
 * node --test 'tests/wasm/*.test.mjs'. Uses the generated boot floppy from
 * tests/fixtures/pc98-test-disk.mjs with the options the console passes. The emulated BIOS is built
 * into the core, so nothing is needed from outside the repo; the character ROM image
 * (/system/np2kai/font.bmp, tools/make-pc98-font.mjs) is only needed for text, which the test
 * program does not draw.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PC98_DISK_BYTES, PC98_SAVE_OFFSET, pc98TestDisk } from '../fixtures/pc98-test-disk.mjs';
import { loadArtifact } from './harness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/np2kai.json'), 'utf8'));
const artifact = path.join(root, `build/out/np2kai_recore_${recipe.build}${process.env.RECORE_DEV ? '_dev' : ''}.js`);
const skip = !existsSync(artifact);
const RETRO_MEMORY_SAVE_RAM = 0;
const JOYPAD = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, R: 11 };
const RETROK_RETURN = 13;
const RETROK_SPACE = 32;
const RECORE_CAP_DISK_CONTROL = 1n << 3n;
const RECORE_CAP_NEED_FULLPATH = 1n << 7n;
const DISK = '/content/recore-test.hdm';

// what the console passes (rebit-client buildRetroarchCoreConfig('np2kai'))
const PRODUCTION_OPTIONS = {
    np2kai_joymode: 'Arrows', // D-pad arrows, A = X, B = Z, X = Space, Y = Ctrl, L = Backspace, R = Shift, Select = Esc, Start = Return
    np2kai_joynp2menu: 'OFF', // the emulator's own menu stays off the screen
    np2kai_FastMC: 'ON', // the memory count at power-on does not hold the boot back
};

async function boot(t, files = { [DISK]: pc98TestDisk() }, content = DISK, options = PRODUCTION_OPTIONS) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    for (const [key, value] of Object.entries(options)) assert.equal(core.option(key, value), 0, key);
    assert.equal(core.call('recore_init'), 0);
    // the core keeps its font, its settings and the temporary file of a state in /system/np2kai:
    // without the folder a state has size 0
    core.module.FS.mkdirTree('/system/np2kai');
    for (const [file, bytes] of Object.entries(files)) core.writeFile(file, bytes);
    core.loadPath(content);
    // the machine is set up in the first frame, counts its memory and boots the floppy
    for (let i = 0; i < 900 && !isBlue(colour(core)); i += 1) core.runFrame();
    assert.ok(isBlue(colour(core)), `the boot sector runs: ${colour(core)}`);
    return core;
}

const colour = (core) => core.pixel(core.frame(), 100, 100);
const isBlue = ([r, g, b]) => b > 150 && r < 100 && g < 100;
const isRed = ([r, g, b]) => r > 150 && g < 100 && b < 100;
const isGreen = ([r, g, b]) => g > 150 && r < 100 && b < 100;
/** A byte the program shows as eight white or black pixels of the first line. */
const shown = (core, x) => {
    const frame = core.frame();
    let value = 0;
    for (let i = 0; i < 8; i += 1) value = (value << 1) | (core.pixel(frame, x + i, 0)[0] > 128 ? 1 : 0);
    return value;
};
const counter = (core) => shown(core, 0);
const saveByte = (core) => shown(core, 8);
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i += 1) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};

test('np2kai info, AV and capabilities', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.emulatorCore, 'np2kai');
    assert.equal(info.libraryName, 'Neko Project II kai');
    for (const extension of ['d88', 'fdi', 'hdm', 'xdf', 'nfd', 'hdi', 'nhd', 'cmd', 'm3u']) assert.match(info.validExtensions, new RegExp(`\\b${extension}\\b`));
    assert.equal(info.keyboard, false, 'the core polls key states; it has no keyboard callback');
    assert.equal(core.needsFile(DISK), true);
    const capabilities = BigInt(core.call('recore_capabilities'));
    assert.ok(capabilities & RECORE_CAP_NEED_FULLPATH);
    assert.ok(capabilities & RECORE_CAP_DISK_CONTROL);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [640, 400, 44100]);
    assert.ok(Math.abs(av.fps - 56.4) < 0.01, `fps ${av.fps}`);
    const keys = core.options().options.map((option) => option.key);
    for (const option of Object.keys(PRODUCTION_OPTIONS)) assert.ok(keys.includes(option), option);
    assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0, 'no battery save: games write their disk');
});

test('np2kai boots the floppy: a frame a frame, the blue screen and the beeper', { skip }, async (t) => {
    const core = await boot(t);
    const frame = core.frame();
    assert.deepEqual([frame.width, frame.height], [640, 400]);
    frames(core, 4);
    const before = counter(core);
    frames(core, 10);
    assert.equal(counter(core), (before + 10) & 0xff, 'one vertical sync per frame');
    core.call('recore_audio_clear');
    core.runFrame();
    assert.ok(core.audioPeak(16384) > 1000, 'the beeper is audible');
});

test('np2kai takes the keyboard and the pad together (Recore patch)', { skip }, async (t) => {
    const core = await boot(t);
    // Space from the keyboard
    core.key(true, RETROK_SPACE, 32);
    frames(core, 8);
    assert.ok(isRed(colour(core)), `red while Space is held ${colour(core)}`);
    core.key(false, RETROK_SPACE);
    frames(core, 8);
    assert.ok(isGreen(colour(core)), `green once pressed ${colour(core)}`);
    // RetroPad X is Space (np2kai_joymode Arrows); upstream reads the pad or the keyboard, not both
    frames(core, 8, 1 << JOYPAD.X);
    assert.ok(isRed(colour(core)), `red while X is held ${colour(core)}`);
    frames(core, 8);
    assert.ok(isGreen(colour(core)), `green again ${colour(core)}`);
    // both hold the key: it stays down until both let go
    core.key(true, RETROK_SPACE, 32);
    frames(core, 8, 1 << JOYPAD.X);
    core.key(false, RETROK_SPACE);
    frames(core, 8, 1 << JOYPAD.X);
    assert.ok(isRed(colour(core)), 'the pad still holds Space');
    frames(core, 8);
    assert.ok(isGreen(colour(core)));
});

test('np2kai never opens its own menu from the pad with np2kai_joynp2menu OFF (Recore patch)', { skip }, async (t) => {
    const core = await boot(t);
    // upstream leaves the menu button at RetroPad B (0) when the option is OFF, so B, the pad's Z key and
    // most games' fire button, opened the emulator's menu over the game
    // the program fills the whole screen with one colour; the menu covers the top of it
    const top = () => core.pixel(core.frame(), 320, 24).join();
    assert.equal(top(), colour(core).join(), "the program's screen at the top");
    for (const button of Object.values(JOYPAD)) {
        frames(core, 6, 1 << button);
        frames(core, 6);
        assert.equal(top(), colour(core).join(), `no menu after RetroPad button ${button}`);
    }
});

test('np2kai writes a game save into the disk image file', { skip }, async (t) => {
    const core = await boot(t);
    assert.equal(saveByte(core), 0);
    // Return (RetroPad Start): the program increments a byte of its boot sector and writes the sector
    frames(core, 10, 1 << JOYPAD.START);
    frames(core, 10);
    assert.equal(saveByte(core), 1);
    const disk = core.module.FS.readFile(DISK);
    assert.equal(disk.length, PC98_DISK_BYTES);
    assert.equal(disk[PC98_SAVE_OFFSET], 1, 'the write is in the file at once: the host keeps the image as the save');
    core.key(true, RETROK_RETURN, 13);
    frames(core, 10);
    core.key(false, RETROK_RETURN);
    frames(core, 10);
    assert.equal(core.module.FS.readFile(DISK)[PC98_SAVE_OFFSET], 2);

    // a fresh machine booting the written image has the save
    const again = await boot(t, { [DISK]: core.module.FS.readFile(DISK) });
    frames(again, 4);
    assert.equal(saveByte(again), 2);
});

test('np2kai states: round trip, determinism from a loaded state, rollback slots', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 30);
    const state = core.saveState();
    assert.equal(state.length, core.call('recore_state_size'));
    const atState = counter(core);

    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 60; i += 1) {
            if (i === 10) core.key(true, RETROK_SPACE, 32);
            if (i === 30) core.key(false, RETROK_SPACE);
            core.setButtons(0, i % 13 < 4 ? 1 << JOYPAD.X : 0);
            core.runFrame();
        }
        core.setButtons(0, 0);
        return core.stateHash();
    };
    const first = replay();
    assert.equal(replay(), first, 'the same keys and buttons from the same state give the same state');
    assert.ok(isGreen(colour(core)) || isRed(colour(core)), 'the replay pressed Space');
    core.loadState(state);
    frames(core, 2);
    assert.ok(isBlue(colour(core)), 'the latch came back with the state');
    assert.equal(counter(core), (atState + 2) & 0xff);

    // a state is not the same bytes once loaded (the core rebuilds its sound streams and event
    // clocks when it loads one), so a slot is checked by what the machine does after it
    assert.equal(core.call('recore_slots_configure', 2), 0);
    frames(core, 3);
    const atSlot = counter(core);
    assert.equal(core.call('recore_slot_save', 0), 0);
    frames(core, 5);
    assert.equal(core.call('recore_slot_load', 0), 0);
    frames(core, 2);
    assert.equal(counter(core), (atSlot + 2) & 0xff);
    assert.notEqual(core.stateHash(), 0n);
});

test('np2kai plays a disk set from an M3U playlist and swaps disks', { skip }, async (t) => {
    const disk = pc98TestDisk();
    const core = await boot(
        t,
        {
            '/content/rebit-pc-98-1.m3u': new TextEncoder().encode('Disk 1.hdm\nDisk 2.hdm\nDisk 3.hdm\n'),
            '/content/Disk 1.hdm': disk,
            '/content/Disk 2.hdm': disk,
            '/content/Disk 3.hdm': disk,
        },
        '/content/rebit-pc-98-1.m3u',
    );
    // disks 1 and 2 start in drives 1 and 2; the swap list changes drive 2 (np2kai_drive). The
    // libretro build has the playlist compiled out upstream (Recore patch)
    assert.equal(core.call('recore_disk_count'), 3);
    assert.equal(core.call('recore_disk_eject', 1), 0);
    assert.equal(core.call('recore_disk_set_index', 2), 0);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    assert.equal(core.call('recore_disk_index'), 2);
    frames(core, 10);
    assert.ok(isBlue(colour(core)), 'still running from drive 1');
});
