/*
 * Headless test of sameboy_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated Game Boy and Game Boy Color test cartridges from tests/fixtures/gb-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gbTestRom } from '../fixtures/gb-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/sameboy_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_RTC = 1;
const JOYPAD_A = 8;
// SameBoy outputs audio at half the Game Boy clock
const SAMPLE_RATE = 2097152;

async function boot(kind, save = null, options = {}) {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    for (const [key, value] of Object.entries(options)) {
        const set = (k, v) => {
            const bytes = (text) => {
                const length = core.module.lengthBytesUTF8(text) + 1;
                const pointer = core.call('recore_alloc', length);
                core.module.stringToUTF8(text, pointer, length);
                return pointer;
            };
            const kp = bytes(k);
            const vp = bytes(v);
            const result = core.call('recore_option_set', kp, vp);
            core.call('recore_free', kp);
            core.call('recore_free', vp);
            return result;
        };
        assert.equal(set(key, value), 0, `option ${key}`);
    }
    core.loadContent(`/content/recore-test.${kind === 'gbc' ? 'gbc' : 'gb'}`, gbTestRom(kind));
    if (save) core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);
    return core;
}

/** Drains the audio of the frames run so far: [frames, peak]. */
function drainAudio(core) {
    let frames = 0;
    let peak = 0;
    for (let read = core.call('recore_audio_read', 8192); read; read = core.call('recore_audio_read', 8192)) {
        frames += read;
        const pcm = new Int16Array(core.module.HEAPU8.buffer, core.call('recore_audio_buffer'), read * 2);
        for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
    }
    return [frames, peak];
}

test('sameboy_recore_1 identifies itself as production SameBoy', { skip }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'sameboy');
    assert.equal(info.libraryName, 'SameBoy');
    assert.equal(info.libraryVersion, '1.0.2 be2c352', 'the version production RetroArch reports');
    assert.equal(info.validExtensions, 'gb|gbc');
    assert.equal(info.raConsoleId, 4);
    assert.equal(info.raGameConsoleId, 0, 'nothing loaded yet');
    assert.equal(core.needsFile('/content/game.gbc'), false);
    const keys = core.options().options.map((option) => option.key);
    for (const key of ['sameboy_model', 'sameboy_rtc', 'sameboy_mono_palette', 'sameboy_color_correction_mode', 'sameboy_rumble']) {
        assert.ok(keys.includes(key), key);
    }
    core.call('recore_deinit');
});

for (const kind of ['gb', 'gbc']) {
    test(`sameboy_recore_1 plays the ${kind.toUpperCase()} cartridge: picture, sound, input, SRAM, cheats`, { skip }, async () => {
        // an in-game save from a previous session: the cartridge resumes counting from 200
        const save = new Uint8Array(8192);
        save[0] = 200;
        const core = await boot(kind, save);
        assert.equal(core.info().raGameConsoleId, kind === 'gbc' ? 6 : 4, 'RA console by the CGB flag');

        const av = core.av();
        assert.ok(av.fps > 59.727 && av.fps < 59.728, `fps ${av.fps}`);
        assert.equal(av.sampleRate, SAMPLE_RATE);
        assert.equal(av.baseWidth, 160);
        assert.equal(av.baseHeight, 144);
        assert.equal(sram(core).length, 8192, 'battery RAM from the header');

        // past the boot ROM animation (about 90 frames on DMG, 200 on CGB)
        for (let i = 0; i < 300; i += 1) core.runFrame();
        const frame = core.frame();
        assert.equal(frame.width, 160);
        assert.equal(frame.height, 144);
        for (const [x, y] of [[0, 0], [80, 72], [159, 143]]) {
            const [r, g, b] = core.pixel(frame, x, y);
            if (kind === 'gb') {
                // greyscale palette (default), shade 1
                assert.deepEqual([r, g, b], [170, 170, 170], `pixel ${x},${y}`);
            } else {
                // BGR555 (8, 20, 31) through SameBoy's default "emulate hardware" colour correction
                assert.deepEqual([r, g, b], [66, 216, 255], `pixel ${x},${y}`);
            }
        }

        const counter = sram(core)[0];
        assert.ok(counter !== 200 && counter !== 0, `counter continued from the save (${counter})`);
        core.runFrame();
        assert.equal(sram(core)[0], (counter + 1) & 0xff, 'one game frame per frame');

        assert.equal(sram(core)[1], 0);
        core.setButtons(0, 1 << JOYPAD_A);
        core.runFrame();
        core.runFrame();
        assert.equal(sram(core)[1], 1, 'A button read by the game');
        core.setButtons(0, 0);
        core.runFrame();
        core.runFrame();
        assert.equal(sram(core)[1], 0);

        // a whole frame of audio arrives (about 35,112 stereo frames at 2 MHz) with the tone in it
        core.call('recore_audio_clear');
        core.runFrame();
        const [frames, peak] = drainAudio(core);
        assert.ok(Math.abs(frames - SAMPLE_RATE / av.fps) < 16, `audio frames ${frames}`);
        assert.ok(peak > 2000, `the square wave is audible (${peak})`);

        // cheats: SameBoy's libretro retro_cheat_set is empty (built with GB_DISABLE_CHEATS), as on
        // production RetroArch, so a GameShark write to work RAM 0xC000 changes nothing
        core.cheats(['015A00C0']); // GameShark: write 0x5A to 0xC000
        core.runFrame();
        core.runFrame();
        assert.equal(sram(core)[2], 0, 'cheats have no effect on SameBoy');
        core.cheats([]);

        // the cartridge copies 0xC000 into byte 2: a direct memory write shows the path works
        const ram = core.call('recore_memory_data', 2);
        core.module.HEAPU8[ram] = 0x5a;
        core.runFrame();
        assert.equal(sram(core)[2], 0x5a);
        core.module.HEAPU8[ram] = 0;
        core.runFrame();
        core.call('recore_deinit');
    });
}

test('sameboy_recore_1 states: determinism from a loaded state, rollback slots', { skip }, async () => {
    const core = await boot('gbc');
    for (let i = 0; i < 240; i += 1) core.runFrame();
    const size = core.call('recore_state_size');
    assert.ok(size > 100000, `state size ${size}`);

    const state = core.saveState();
    assert.equal(state.length, size);
    const script = (i) => (i % 9 < 4 ? 1 << JOYPAD_A : 0);
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        return core.stateHash();
    };
    const first = replay();
    const counter = sram(core)[0];
    assert.equal(replay(), first, 'the same inputs from the same state give the same state');
    assert.equal(sram(core)[0], counter);

    // a state load puts the cartridge RAM back (SameBoy's states carry it, and the battery RAM the
    // console persists is that same memory)
    core.loadState(state);
    const counterAtState = sram(core)[0];
    core.runFrame();
    assert.equal(sram(core)[0], (counterAtState + 1) & 0xff);

    // rollback slots restore the whole state
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSave = core.saveState();
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(sram(core)[0], (counterAtState + 11) & 0xff);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.ok(Buffer.from(core.saveState()).equals(Buffer.from(atSave)), 'the slot holds the whole state');
    core.call('recore_deinit');
});

test('sameboy_recore_1 RTC: the clock lives in states, the persisted save is the battery RAM only', { skip }, async () => {
    // "accurate" ties the clock to emulated time, so the test does not depend on the wall clock
    const core = await boot('rtc', null, { sameboy_rtc: 'accurate' });
    assert.equal(sram(core).length, 8192, 'SAVE_RAM is the 8 KiB battery RAM, as RetroArch writes to .srm');
    assert.equal(core.memory(RETRO_MEMORY_RTC).length, 32, 'the RTC is separate (RetroArch .rtc, which Rebit does not persist)');
    // 15 emulated seconds
    for (let i = 0; i < 15 * 60; i += 1) core.runFrame();
    const seconds = sram(core)[3];
    assert.ok(seconds >= 13 && seconds <= 15, `RTC seconds ${seconds}`);

    // a state carries the clock: it continues from where it was
    const state = core.saveState();
    const battery = sram(core).slice();
    core.call('recore_deinit');

    const resumed = await boot('rtc', null, { sameboy_rtc: 'accurate' });
    resumed.loadState(state);
    for (let i = 0; i < 2 * 60; i += 1) resumed.runFrame();
    assert.ok(sram(resumed)[3] >= seconds + 1 && sram(resumed)[3] <= seconds + 3, `RTC from the state ${sram(resumed)[3]}`);
    resumed.call('recore_deinit');

    // the battery RAM alone (what Rebit persists): the counter resumes, the clock restarts at zero
    // (production RetroArch behaves the same: its .rtc file is never uploaded)
    const fromSave = await boot('rtc', battery, { sameboy_rtc: 'accurate' });
    for (let i = 0; i < 2 * 60; i += 1) fromSave.runFrame();
    assert.ok(sram(fromSave)[3] <= 2, `RTC restarted ${sram(fromSave)[3]}`);
    assert.notEqual(sram(fromSave)[0], 0, 'the counter resumed from the battery RAM');
    fromSave.call('recore_deinit');
});

test('sameboy_recore_1 options: sameboy_model picks the hardware (CGB, SGB)', { skip }, async () => {
    // a Game Boy cartridge forced onto Game Boy Color hardware shows the CGB boot ROM's colourised
    // palette for monochrome games instead of the greyscale shade
    const core = await boot('gb', null, { sameboy_model: 'Game Boy Color' });
    for (let i = 0; i < 300; i += 1) core.runFrame();
    const [r, g, b] = core.pixel(core.frame(), 80, 72);
    assert.ok(!(r === g && g === b), `colourised pixel ${[r, g, b]}`);
    core.call('recore_deinit');

    // the Super Game Boy draws its 256x224 border around the picture, at its own clock and rate
    const sgb = await boot('gb', null, { sameboy_model: 'Super Game Boy' });
    const av = sgb.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [256, 224]);
    assert.ok(av.fps > 61.1 && av.fps < 61.2, `SGB fps ${av.fps}`);
    assert.equal(av.sampleRate, 2147727);
    for (let i = 0; i < 300; i += 1) sgb.runFrame();
    assert.deepEqual([sgb.frame().width, sgb.frame().height], [256, 224]);
    sgb.call('recore_deinit');
});

function sram(core) {
    return core.memory(RETRO_MEMORY_SAVE_RAM);
}
