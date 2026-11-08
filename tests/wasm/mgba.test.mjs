/*
 * Headless test of mgba_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated GBA test cartridge from tests/fixtures/gba-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gbaTestRom } from '../fixtures/gba-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// the recipe's current build (RECORE_MGBA_BUILD tests another one)
const build = process.env.RECORE_MGBA_BUILD || String(JSON.parse(readFileSync(path.join(root, 'recipes/mgba.json'), 'utf8')).build);
const artifact = path.join(root, `build/out/mgba_recore_${build}.js`);
const RETRO_MEMORY_SAVE_RAM = 0;
const JOYPAD_A = 8;

test(`mgba_recore_${build} boots a GBA cartridge with picture, sound, input, SRAM and determinism`, { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'mgba');
    assert.equal(info.raConsoleId, 5);
    assert.equal(core.needsFile('/content/game.gba'), false);

    core.loadContent('/content/recore-test.gba', gbaTestRom());
    // an in-game save from a previous session: the cartridge resumes counting from 200
    const save = new Uint8Array(32 * 1024);
    save[0] = 200;
    core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);

    const av = core.av();
    assert.ok(av.fps > 59.7 && av.fps < 59.8, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 48000, 'mgba outputs at the target sample rate');
    assert.equal(av.baseWidth, 240);

    for (let i = 0; i < 60; i += 1) core.runFrame();
    const frame = core.frame();
    assert.equal(frame.width, 240);
    assert.equal(frame.height, 160);
    const [r, g, b] = core.pixel(frame, 120, 80);
    assert.ok(b > 220 && g > 140 && g < 190 && r < 80, `pixel ${[r, g, b]}`);

    const sram = () => core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(sram().length, 32 * 1024, 'SRAM detected from the SRAM_V tag');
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
    assert.ok(options.options.some((option) => option.key === 'mgba_solar_sensor_level'));

    // the game's own frame counter (r6) lives in the CPU registers of mGBA's state (0x20 + 6 * 4)
    const gameCounter = (bytes) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(0x20 + 6 * 4, true);

    // determinism: the same inputs from the same loaded state give the same state. (Continuing live
    // and continuing from a loaded state differ in a few bytes of mGBA's audio timing bookkeeping,
    // which its states do not capture; that is mGBA's behaviour, not the frontend's.)
    const state = core.saveState();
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
    assert.equal(gameCounter(core.saveState()), gameCounter(state) + 90, 'the game runs on after a load');
    assert.equal(replay(), first);

    // after a state load the state's save data is the game's save, and in-game saves keep landing in
    // the battery the frontend persists (Rebit's mgba patch; upstream masks them until a reset)
    const counterBefore = sram()[0];
    core.runFrame();
    assert.equal(sram()[0], (counterBefore + 1) & 0xff, 'the game saves into the battery after a load');
    const atLoad = core.saveState();
    for (let i = 0; i < 5; i += 1) core.runFrame();
    core.loadState(atLoad);
    assert.equal(sram()[0], gameCounter(atLoad) & 0xff, "the state's save data becomes the battery");

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSave = core.saveState();
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(gameCounter(core.saveState()), gameCounter(atSave) + 10);
    assert.equal(core.call('recore_slot_load', 1), 0);
    const restored = core.saveState();
    assert.equal(gameCounter(restored), gameCounter(atSave));
    // everything but the PSG channels' lazily updated timing fields (0x130-0x18b) is identical
    const outsidePsg = (bytes) => Buffer.concat([Buffer.from(bytes.subarray(0, 0x130)), Buffer.from(bytes.subarray(0x18c))]);
    assert.ok(outsidePsg(restored).equals(outsidePsg(atSave)), 'the slot holds the whole state');
    core.call('recore_deinit');
});
