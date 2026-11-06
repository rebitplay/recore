/*
 * Headless test of gpsp_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated GBA test cartridge from tests/fixtures/gba-test-rom.mjs (the one mgba's test uses).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gbaTestRom } from '../fixtures/gba-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/gpsp_recore_1.js');
const RETRO_MEMORY_SAVE_RAM = 0;
const JOYPAD_A = 8;
const RETRO_PIXEL_FORMAT_RGB565 = 2;

test('gpsp_recore_1 boots a GBA cartridge with picture, sound, input, SRAM, states and determinism', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'gpsp');
    // the version production's gpsp_libretro.wasm reports: same core commit
    assert.equal(info.libraryVersion, 'v1.1.0-82d7496');
    assert.equal(info.raConsoleId, 5);
    // gpSP reads the game from a file (need_fullpath), as on RetroArch
    assert.equal(core.needsFile('/content/game.gba'), true);

    core.writeFile('/content/recore-test.gba', gbaTestRom());
    core.loadPath('/content/recore-test.gba');
    // an in-game save from a previous session (gpSP's raw 128 KiB backup; a 32 KiB SRAM file fills its start)
    const save = new Uint8Array(32 * 1024);
    save[0] = 200;
    core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);

    const av = core.av();
    assert.ok(av.fps > 59.7 && av.fps < 59.8, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 65536, 'gpSP outputs at its own 64 KiHz rate');
    assert.equal(av.baseWidth, 240);
    assert.equal(av.baseHeight, 160);

    for (let i = 0; i < 60; i += 1) core.runFrame();
    const frame = core.frame();
    assert.equal(frame.width, 240);
    assert.equal(frame.height, 160);
    assert.equal(frame.pixelFormat, RETRO_PIXEL_FORMAT_RGB565);
    const [r, g, b] = core.pixel(frame, 120, 80);
    assert.ok(b > 220 && g > 140 && g < 190 && r < 80, `pixel ${[r, g, b]}`);

    const sram = () => core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(sram().length, 128 * 1024, "gpSP's save memory is always 128 KiB");
    const counter = sram()[0];
    assert.ok(counter >= 255 || counter < 30, `counter continued from the save (${counter})`);
    core.runFrame();
    assert.equal(sram()[0], (counter + 1) & 0xff, 'one frame per VBlank');

    assert.equal(sram()[1], 0);
    core.setButtons(0, 1 << JOYPAD_A);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 1, 'A button read by the game');
    core.setButtons(0, 0);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 0);

    // cheats: a CodeBreaker 8-bit write to work RAM, which the cartridge copies to SRAM byte 2
    assert.equal(sram()[2], 0);
    core.cheats(['32000000 005A']);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[2], 0x5a, 'cheat applied');
    core.cheats([]);

    core.call('recore_audio_clear');
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.ok(core.audioPeak() > 1000, 'the square wave is audible');

    const options = core.options();
    const option = (key) => options.options.find((entry) => entry.key === key);
    assert.equal(option('gpsp_bios')?.value, 'auto', 'built-in BIOS unless /system/gba_bios.bin exists (production passes none)');
    assert.equal(option('gpsp_serial')?.value, 'auto');

    // determinism: the same inputs from the same loaded state give byte-identical states
    const state = core.saveState();
    assert.equal(state.length, 425984, "gpSP's fixed state size (production RetroArch's too)");
    const script = (i) => (i % 9 < 4 ? 1 << JOYPAD_A : 0);
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        return core.saveState();
    };
    const counterAtState = sram()[0];
    const first = replay();
    assert.equal(sram()[0], (counterAtState + 90) & 0xff, 'the game runs on after a load');
    assert.ok(Buffer.from(replay()).equals(Buffer.from(first)), 'replays are byte-identical');
    assert.equal(core.stateHash(), core.stateHash());

    // gpSP states hold no save memory (its "backup" section is only the chip's mode registers): a
    // state load keeps the battery as it is, and the game's next save writes into it (as on RetroArch)
    const atLoad = core.saveState();
    const savedCounter = sram()[0];
    for (let i = 0; i < 5; i += 1) core.runFrame();
    assert.equal(sram()[0], (savedCounter + 5) & 0xff);
    core.loadState(atLoad);
    assert.equal(sram()[0], (savedCounter + 5) & 0xff, 'the battery is not part of the state');
    core.runFrame();
    assert.equal(sram()[0], (savedCounter + 1) & 0xff, 'the game keeps saving into the battery after a load');

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSave = core.saveState();
    const counterAtSlot = sram()[0];
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(sram()[0], (counterAtSlot + 10) & 0xff);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.ok(Buffer.from(core.saveState()).equals(Buffer.from(atSave)), 'the slot holds the whole state');
    core.call('recore_deinit');
});
