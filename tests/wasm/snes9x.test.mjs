/*
 * Headless test of snes9x_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated SNES test cartridge from tests/fixtures/snes-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SNES_TEST_ROM_CHEAT_ADDRESS, SNES_TEST_SRAM_SIZE, snesGameGenieCode, snesTestRom } from '../fixtures/snes-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/snes9x_recore_1.js');
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const RETRO_PIXEL_FORMAT_RGB565 = 2;
const RETRO_DEVICE_JOYPAD_MULTITAP = 257;
const JOYPAD_B = 0;
const JOYPAD_A = 8;

test('snes9x_recore_1 boots a SNES cartridge with picture, sound, input, SRAM, cheats and options', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.abi(), 'recore-abi-1');
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'snes9x');
    assert.equal(info.libraryVersion, '1.63 5a40cd5', 'the version string of the production build');
    assert.equal(info.raConsoleId, 3);
    assert.equal(info.needFullpath, false);
    assert.match(info.validExtensions, /(^|\|)sfc(\||$)/);
    assert.match(info.validExtensions, /(^|\|)smc(\||$)/);
    assert.equal(core.needsFile('/content/game.sfc'), false);
    assert.ok(info.controllers[1].types.some((type) => type.id === RETRO_DEVICE_JOYPAD_MULTITAP), 'multitap on port 2');

    core.loadContent('/content/recore-test.sfc', snesTestRom());
    // an in-game save from a previous session: the cartridge resumes counting from 200
    const save = new Uint8Array(SNES_TEST_SRAM_SIZE);
    save[0] = 200;
    core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);
    const romInfo = core.drainEvents().find((event) => /RECORE TEST/.test(event.text ?? ''));
    assert.match(romInfo.text, /LoROM/);
    assert.match(romInfo.text, /Checksum OK/);
    assert.doesNotMatch(romInfo.text, /Corrupt/);

    const av = core.av();
    assert.ok(Math.abs(av.fps - 21477272 / 357366) < 1e-9, `NTSC fps ${av.fps}`);
    assert.equal(av.sampleRate, 32040, 'snes9x outputs 32040 Hz and leaves resampling to the frontend');
    assert.equal(av.baseWidth, 256);
    assert.equal(av.baseHeight, 224, 'overscan cropped by default');
    assert.ok(Math.abs(av.aspect - 4 / 3) < 1e-6, `aspect ${av.aspect}`);

    const started = performance.now();
    for (let i = 0; i < 60; i += 1) core.runFrame();
    const frameMs = (performance.now() - started) / 60;
    const frame = core.frame();
    assert.equal(frame.width, 256);
    assert.equal(frame.height, 224);
    assert.equal(frame.pixelFormat, RETRO_PIXEL_FORMAT_RGB565);
    assert.equal(frame.frame, 60n);
    for (const [x, y] of [[0, 0], [128, 112], [255, 223]]) {
        const [r, g, b] = core.pixel(frame, x, y);
        assert.ok(b > 220 && g > 140 && g < 190 && r < 80, `pixel ${x},${y}: ${[r, g, b]}`);
    }

    const sram = () => core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(sram().length, SNES_TEST_SRAM_SIZE, 'SRAM size from the header');
    // 200 + one NMI for each frame after the first
    assert.equal(sram()[0], (200 + 59) & 0xff, 'counter continued from the save');
    core.runFrame();
    assert.equal(sram()[0], (200 + 60) & 0xff, 'one NMI per frame');

    assert.deepEqual([...sram().subarray(1, 5)], [0, 0, 0, 0]);
    core.setButtons(0, 1 << JOYPAD_A);
    core.runFrame();
    assert.deepEqual([sram()[1], sram()[3]], [1, 0], 'A button read by the game');
    core.setButtons(0, 1 << JOYPAD_B);
    core.runFrame();
    assert.deepEqual([sram()[1], sram()[3]], [0, 1], 'B button read by the game');
    core.setButtons(0, 0);
    core.runFrame();
    assert.deepEqual([sram()[1], sram()[3]], [0, 0]);

    // cheats in snes9x's own formats: Pro Action Replay (and its GoldFinger-style "address:value"
    // spelling) writes work RAM every frame; Game Genie patches ROM. snes9x applies a new cheat
    // list from the next frame on, so the game sees it within two frames.
    const cheat = (codes) => {
        core.cheats(codes);
        core.runFrame();
        core.runFrame();
    };
    cheat(['7E00105A']);
    assert.equal(sram()[2], 0x5a, 'Pro Action Replay code applied');
    cheat(['7E0010:33']);
    assert.equal(sram()[2], 0x33, 'address:value code applied');
    const genie = snesGameGenieCode(SNES_TEST_ROM_CHEAT_ADDRESS, 0x42);
    cheat([genie]);
    assert.equal(sram()[4], 0x42, `Game Genie code ${genie} applied`);
    cheat([`7E001077+${genie}`]);
    assert.deepEqual([sram()[2], sram()[4]], [0x77, 0x42], 'every part of a "+" joined code applies');
    cheat([]);
    // snes9x puts back the bytes a cheat replaced when the list is cleared, in ROM and in work RAM
    assert.deepEqual([sram()[2], sram()[4]], [0, 0]);
    assert.equal(core.memory(RETRO_MEMORY_SYSTEM_RAM)[0x10], 0);

    core.call('recore_audio_clear');
    for (let i = 0; i < 10; i += 1) core.runFrame();
    const queued = core.call('recore_audio_available');
    assert.ok(Math.abs(queued - (10 * 32040) / av.fps) < 64, `about 533 stereo frames per frame (${queued} for 10)`);
    assert.ok(core.audioPeak() > 8000, 'the 1 kHz square wave from the SPC700/DSP is audible');

    // options: snes9x's own definitions; turning overscan cropping off changes the geometry
    const options = core.options();
    const overscan = options.options.find((option) => option.key === 'snes9x_overscan');
    assert.ok(overscan, 'snes9x_overscan defined');
    const setOption = (key, value) => {
        const bytes = (text) => {
            const size = core.module.lengthBytesUTF8(text) + 1;
            const pointer = core.call('recore_alloc', size);
            core.module.stringToUTF8(text, pointer, size);
            return pointer;
        };
        const k = bytes(key);
        const v = bytes(value);
        const result = core.call('recore_option_set', k, v);
        core.call('recore_free', k);
        core.call('recore_free', v);
        return result;
    };
    assert.equal(setOption('snes9x_overscan', 'disabled'), 0);
    core.runFrame();
    core.runFrame();
    assert.equal(core.frame().height, 239, 'overscan shown');
    assert.equal(core.av().baseHeight, 239);
    assert.equal(setOption('snes9x_overscan', 'enabled'), 0);
    core.runFrame();
    core.runFrame();
    assert.equal(core.frame().height, 224);
    console.log(`snes9x test cartridge: ${frameMs.toFixed(3)} ms per frame`);
    core.call('recore_deinit');
});

test('snes9x_recore_1 states: deterministic replays and rollback slots', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    core.loadContent('/content/recore-test.sfc', snesTestRom());
    for (let i = 0; i < 30; i += 1) core.runFrame();
    const counter = () => core.memory(RETRO_MEMORY_SAVE_RAM)[0];

    const state = core.saveState();
    assert.equal(state.length, core.call('recore_state_size'));
    assert.equal(Buffer.from(state.subarray(0, 8)).toString('latin1'), '#!s9xsnp');
    const atSave = counter();
    const script = (i) => (i % 9 < 4 ? 1 << JOYPAD_A : 0) | (i % 7 < 2 ? 1 << JOYPAD_B : 0);
    const replay = () => {
        core.loadState(state);
        assert.equal(counter(), atSave, 'SRAM comes back with the state');
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        core.setButtons(0, 0);
        return { hash: core.stateHash(), state: Buffer.from(core.saveState()) };
    };
    const first = replay();
    assert.equal(counter(), (atSave + 90) & 0xff, 'the game runs on after a load');
    const second = replay();
    assert.equal(second.hash, first.hash);
    assert.ok(second.state.equals(first.state), 'replays from a loaded state are identical');

    // a live run and a replay from a state taken at the same point agree too
    core.loadState(state);
    const live = core.saveState();
    assert.ok(Buffer.from(live).equals(Buffer.from(state)), 'save, load, save gives the same bytes');

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const slotState = Buffer.from(core.saveState());
    const slotHash = core.stateHash();
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(counter(), (atSave + 10) & 0xff);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.equal(counter(), atSave);
    assert.equal(core.stateHash(), slotHash);
    assert.ok(Buffer.from(core.saveState()).equals(slotState), 'the slot holds the whole state');
    core.call('recore_deinit');
});

test('snes9x_recore_1 reads players 2 to 5 through a multitap on port 2, as RetroArch does for 3+ player rooms', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    core.loadContent('/content/recore-test.sfc', snesTestRom());
    // SRAM 5: controller 2 (player 2), 6: port 2's second data line (player 3), 7: the multitap's third pad (player 4)
    const sram = () => [...core.memory(RETRO_MEMORY_SAVE_RAM).subarray(5, 8)];
    const press = (port) => {
        for (let p = 0; p < 4; p += 1) core.setButtons(p, p === port ? 1 << JOYPAD_A : 0);
        core.runFrame();
        return sram();
    };
    for (let i = 0; i < 5; i += 1) core.runFrame();
    // plain joypads: port 2 is controller 2, nothing on the second data line (a plain pad answers
    // the hand read whatever the select line says, so byte 7 shows controller 2 as well)
    assert.deepEqual(press(1), [1, 0, 1]);
    assert.deepEqual(press(2), [0, 0, 0]);
    assert.deepEqual(press(3), [0, 0, 0]);
    // RetroArch sets port 2 to the multitap (device 257) for 3 and 4 player stream rooms:
    // libretro ports 1-4 become the multitap's pads, player 3 arrives on the second data line
    assert.equal(core.call('recore_controller_set', 1, RETRO_DEVICE_JOYPAD_MULTITAP), 0);
    assert.deepEqual(press(1), [1, 0, 0]);
    assert.deepEqual(press(2), [0, 1, 0]);
    assert.deepEqual(press(3), [0, 0, 1]);
    assert.deepEqual(press(0), [0, 0, 0]);
    assert.equal(core.memory(RETRO_MEMORY_SAVE_RAM)[1], 1, 'player 1 unchanged');
    core.call('recore_deinit');
});

/**
 * snes9x's state keeps the multitap's first two pad assignments on each port (SControlSnapshot,
 * internal bytes 56-59). A state saved with plain joypads holds pad 0 there, so loading it with the
 * multitap on port 2 sends players 2 and 3 to pad 0. Setting the device again would fix the map but
 * also rewinds port 2's read position, so two peers would no longer hold the same state. Rooms
 * instead write the multitap's assignments (pads 1 and 2) into the state before loading it.
 */
function withPort2Multitap(state) {
    const bytes = Buffer.from(state);
    const block = bytes.indexOf('CTL:');
    assert.ok(block >= 0, 'the state has a controls block');
    assert.equal(bytes.subarray(block, block + 11).toString('latin1'), 'CTL:000091:');
    bytes[block + 11 + 84] = 1;
    bytes[block + 11 + 85] = 2;
    return new Uint8Array(bytes);
}

test('snes9x_recore_1 needs the multitap pads written into a plain state, then 3-4 player rooms play deterministically', { skip: !existsSync(artifact) }, async () => {
    const sram = (core) => [...core.memory(RETRO_MEMORY_SAVE_RAM).subarray(5, 8)];
    const press = (core, port) => {
        for (let p = 0; p < 4; p += 1) core.setButtons(p, p === port ? 1 << JOYPAD_A : 0);
        core.runFrame();
        return sram(core);
    };
    const roomCore = async () => {
        const core = await loadArtifact(artifact);
        core.loadContent('/content/recore-test.sfc', snesTestRom());
        assert.equal(core.call('recore_controller_set', 1, RETRO_DEVICE_JOYPAD_MULTITAP), 0);
        return core;
    };
    // a single-player state, saved with plain joypads
    const single = await loadArtifact(artifact);
    single.loadContent('/content/recore-test.sfc', snesTestRom());
    for (let i = 0; i < 30; i += 1) single.runFrame();
    const plainState = single.saveState();
    single.call('recore_deinit');

    // the quirk: loaded as it is, players 2 and 3 read pad 0
    const raw = await roomCore();
    raw.loadState(plainState);
    assert.deepEqual(press(raw, 1), [0, 0, 0], 'player 2 lost after a plain state');
    assert.deepEqual(press(raw, 2), [0, 0, 0], 'player 3 lost after a plain state');
    raw.call('recore_deinit');

    // with the multitap's pads written in, all four players reach the game
    const room = await roomCore();
    room.loadState(withPort2Multitap(plainState));
    assert.deepEqual(press(room, 1), [1, 0, 0], 'player 2');
    assert.deepEqual(press(room, 2), [0, 1, 0], 'player 3');
    assert.deepEqual(press(room, 3), [0, 0, 1], 'player 4');

    // a state saved in the room already holds them: the rewrite changes nothing
    const roomState = room.saveState();
    assert.ok(Buffer.from(withPort2Multitap(roomState)).equals(Buffer.from(roomState)));
    for (let i = 0; i < 10; i += 1) press(room, 0);
    room.loadState(roomState);
    assert.deepEqual(press(room, 3), [0, 0, 1], 'player 4 after a room state');

    // two room peers from the same state stay identical frame for frame
    const peer = await roomCore();
    peer.loadState(roomState);
    room.loadState(roomState);
    for (let frame = 0; frame < 240; frame += 1) {
        for (let p = 0; p < 4; p += 1) {
            const buttons = ((frame * (p + 3)) >> 2) & 0x0fff;
            room.setButtons(p, buttons);
            peer.setButtons(p, buttons);
        }
        room.runFrame();
        peer.runFrame();
    }
    assert.equal(room.stateHash(), peer.stateHash(), 'deterministic with four players');
    assert.ok(Buffer.from(room.saveState()).equals(Buffer.from(peer.saveState())));
    room.call('recore_deinit');
    peer.call('recore_deinit');
});
