/*
 * Headless tests of the Atari artifacts (stella2014, a5200, prosystem, handy) in Node:
 * node --test 'tests/wasm/*.test.mjs'. Uses the generated cartridges from
 * tests/fixtures/atari-test-roms.mjs. Production passes these emulator cores no BIOS and no
 * options, so neither do the tests: a5200 runs its built-in Altirra 5200 OS and handy its built-in
 * boot replacement, as on production RetroArch.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ATARI_TEST_COUNTER, atari2600TestRom, atari5200TestRom, atari7800TestRom, lynxTestRom } from '../fixtures/atari-test-roms.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const JOYPAD_A = 8;

const machines = [
    {
        core: 'stella2014',
        // the library name and version production's RetroArch build reports (its wasm has the same strings)
        libraryName: 'Stella 2014',
        libraryVersion: '3.9.3 4a7da82',
        extensions: 'a26|bin|mvc',
        raConsoleId: 25,
        file: 'recore-test.a26',
        rom: atari2600TestRom,
        fire: JOYPAD_B,
        fps: [59.9, 59.95],
        size: [160, 210],
        options: ['stella2014_palette', 'stella2014_color_depth'],
    },
    {
        core: 'a5200',
        libraryName: 'a5200',
        libraryVersion: '2.0.2  45227ac',
        extensions: 'a52|bin',
        raConsoleId: 50,
        file: 'recore-test.a52',
        rom: atari5200TestRom,
        fire: JOYPAD_A,
        fps: [59.99, 60.01],
        size: [320, 224],
        options: ['a5200_bios', 'a5200_digital_sensitivity'],
    },
    {
        core: 'prosystem',
        libraryName: 'ProSystem',
        libraryVersion: '1.3e 8a88014',
        extensions: 'a78|bin|cdf',
        raConsoleId: 51,
        file: 'recore-test.a78',
        rom: atari7800TestRom,
        fire: JOYPAD_B,
        fps: [59.99, 60.01],
        size: [320, 223],
        options: ['prosystem_color_depth', 'prosystem_gamepad_dual_stick_hack'],
    },
    {
        core: 'handy',
        libraryName: 'Handy',
        libraryVersion: '0.97 bc55d46',
        extensions: 'lnx|lyx|o',
        raConsoleId: 13,
        file: 'recore-test.lnx',
        rom: lynxTestRom,
        fire: JOYPAD_A,
        fps: [59.99, 60.01],
        size: [160, 102],
        options: ['handy_rot', 'handy_refresh_rate'],
    },
];

const isBlue = ([r, g, b]) => b > 150 && r < 120;
const isRed = ([r, g, b]) => r > 150 && b < 100 && g < 100;
const isGreen = ([r, g, b]) => g > 150 && r < 120 && b < 100;

for (const machine of machines) {
    const artifact = path.join(root, `build/out/${machine.core}_recore_1.js`);
    const skip = !existsSync(artifact);

    async function boot() {
        const core = await loadArtifact(artifact);
        assert.equal(core.call('recore_init'), 0);
        core.loadContent(`/content/${machine.file}`, machine.rom());
        return core;
    }
    const centre = (core) => {
        const frame = core.frame();
        return core.pixel(frame, frame.width >> 1, frame.height >> 1);
    };
    const counter = (core) => {
        const offset = ATARI_TEST_COUNTER[machine.core];
        return offset === null ? null : core.memory(RETRO_MEMORY_SYSTEM_RAM)[offset];
    };

    test(`${machine.core}_recore_1 identifies itself as production's ${machine.libraryName}`, { skip }, async () => {
        const core = await loadArtifact(artifact);
        assert.equal(core.abi(), 'recore-abi-1');
        assert.equal(core.call('recore_init'), 0);
        const info = core.info();
        assert.equal(info.emulatorCore, machine.core);
        assert.equal(info.libraryName, machine.libraryName);
        assert.equal(info.libraryVersion, machine.libraryVersion);
        assert.equal(info.validExtensions, machine.extensions);
        assert.equal(info.raConsoleId, machine.raConsoleId);
        assert.equal(core.needsFile(`/content/${machine.file}`), false, 'the cartridge is passed in memory');
        const keys = core.options().options.map((option) => option.key);
        for (const key of machine.options) assert.ok(keys.includes(key), key);
        core.call('recore_deinit');
    });

    test(`${machine.core}_recore_1 plays the generated cartridge: picture, sound, fire button, no battery save`, { skip }, async () => {
        const core = await boot();
        const av = core.av();
        assert.ok(av.fps > machine.fps[0] && av.fps < machine.fps[1], `fps ${av.fps}`);
        assert.ok(av.sampleRate > 20000, `sample rate ${av.sampleRate}`);
        for (let i = 0; i < 240; i += 1) core.runFrame();
        const frame = core.frame();
        assert.deepEqual([frame.width, frame.height], machine.size);
        assert.ok(isBlue(centre(core)), `blue background ${centre(core)}`);
        // the emulator core has no in-game save: RetroArch writes no .srm, Recore exports nothing
        assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0);

        const before = counter(core);
        core.runFrame();
        if (before !== null) assert.equal(counter(core), (before + 1) & 0xff, 'one game frame per frame');

        core.call('recore_audio_clear');
        core.runFrame();
        assert.ok(core.audioPeak(16384) > 1000, 'the tone is audible');

        core.setButtons(0, 1 << machine.fire);
        for (let i = 0; i < 4; i += 1) core.runFrame();
        assert.ok(isRed(centre(core)), `red while fire is held ${centre(core)}`);
        core.setButtons(0, 0);
        for (let i = 0; i < 4; i += 1) core.runFrame();
        // the cartridge latches the press: green from now on
        assert.ok(isGreen(centre(core)), `green after the press ${centre(core)}`);
        core.call('recore_deinit');
    });

    test(`${machine.core}_recore_1 states: round trip, determinism from a loaded state, rollback slots`, { skip }, async () => {
        const core = await boot();
        for (let i = 0; i < 120; i += 1) core.runFrame();
        const size = core.call('recore_state_size');
        assert.ok(size > 100, `state size ${size}`);
        const state = core.saveState();
        const atState = counter(core);

        const script = (i) => (i % 11 < 5 ? 1 << machine.fire : 0);
        const replay = () => {
            core.loadState(state);
            for (let i = 0; i < 60; i += 1) {
                core.setButtons(0, script(i));
                core.runFrame();
            }
            core.setButtons(0, 0);
            return { hash: core.stateHash(), picture: centre(core) };
        };
        const first = replay();
        assert.deepEqual(replay(), first, 'the same inputs from the same state give the same state');
        if (atState !== null) {
            core.loadState(state);
            assert.equal(counter(core), atState, 'the state carries the RAM');
        }

        assert.equal(core.call('recore_slots_configure', 4), 0);
        core.loadState(state);
        assert.equal(core.call('recore_slot_save', 2), 0);
        const atSlot = core.stateHash();
        for (let i = 0; i < 10; i += 1) core.runFrame();
        assert.notEqual(core.stateHash(), atSlot);
        assert.equal(core.call('recore_slot_load', 2), 0);
        assert.equal(core.stateHash(), atSlot, 'the slot restores the whole state');
        core.call('recore_deinit');

        // a state taken in one session loads in a fresh one
        const fresh = await boot();
        fresh.setButtons(0, 1 << machine.fire);
        for (let i = 0; i < 30; i += 1) fresh.runFrame();
        fresh.setButtons(0, 0);
        fresh.loadState(state);
        if (atState !== null) assert.equal(counter(fresh), atState);
        for (let i = 0; i < 30; i += 1) fresh.runFrame();
        assert.ok(isBlue(centre(fresh)), 'the state from before any press clears the latch');
        fresh.call('recore_deinit');
    });
}

test('handy_recore_1 turns the picture for a cartridge whose header says it is played rotated', { skip: !existsSync(path.join(root, 'build/out/handy_recore_1.js')) }, async () => {
    const core = await loadArtifact(path.join(root, 'build/out/handy_recore_1.js'));
    assert.equal(core.call('recore_init'), 0);
    const rom = lynxTestRom();
    rom[58] = 1; // .lnx header: rotate left (handy_rot is Auto, production's default)
    core.loadContent('/content/recore-test.lnx', rom);
    for (let i = 0; i < 60; i += 1) core.runFrame();
    // Handy draws the turned picture itself and reports it with SET_GEOMETRY
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [102, 160]);
    assert.deepEqual([core.frame().width, core.frame().height], [102, 160]);
    assert.ok(isBlue(core.pixel(core.frame(), 51, 80)));
    core.call('recore_deinit');
});
