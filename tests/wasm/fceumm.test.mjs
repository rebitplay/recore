/*
 * Headless test of fceumm_recore_<build> in Node: node --test tests/wasm/
 * Uses the generated NES test cartridge from tests/fixtures/nes-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { nesTestRom, NES_TEST_BACKDROP } from '../fixtures/nes-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/fceumm_recore_1.js');
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_A = 8;

// fceumm's default palette entry $21 (light blue), as RGB565 and XRGB8888
function isLightBlue(r, g, b) {
    return b > 200 && g > 120 && r < 140;
}

test('fceumm_recore_1 boots, renders, reads input, keeps SRAM and runs deterministically', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.abi(), 'recore-abi-1');
    assert.equal(core.call('recore_init'), 0);

    const info = core.info();
    assert.equal(info.emulatorCore, 'fceumm');
    // fceumm declares need_fullpath, then overrides it so .nes content is passed in memory
    assert.equal(info.needFullpath, true);
    assert.equal(core.needsFile('/content/game.nes'), false);
    assert.match(info.validExtensions, /nes/);
    assert.equal(info.raConsoleId, 7);

    core.loadContent('/content/recore-test.nes', nesTestRom());
    const av = core.av();
    assert.ok(av.fps > 60 && av.fps < 60.2, `fps ${av.fps}`);
    assert.ok(av.sampleRate >= 44100, `sample rate ${av.sampleRate}`);
    assert.equal(av.baseWidth, 256);

    const started = performance.now();
    for (let i = 0; i < 120; i += 1) core.runFrame();
    const frameMs = (performance.now() - started) / 120;

    const frame = core.frame();
    assert.equal(frame.width, 256);
    assert.ok(frame.height === 240 || frame.height === 224, `height ${frame.height}`);
    assert.equal(frame.frame, 120n);
    const pixel = core.pixel(frame, 128, 120);
    assert.ok(isLightBlue(...pixel), `backdrop pixel ${pixel} (format ${frame.pixelFormat}) should be palette $${NES_TEST_BACKDROP.toString(16)}`);

    const ram = () => core.memory(RETRO_MEMORY_SYSTEM_RAM);
    const counter = ram()[0];
    assert.ok(counter >= 100, `NMI counter ${counter}`);
    core.runFrame();
    assert.equal(ram()[0], (counter + 1) & 0xff, 'one NMI per frame');

    const sram = core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(sram.length, 8192, 'battery RAM exposed');
    assert.equal(sram[0], ram()[0]);

    assert.equal(ram()[1], 0);
    core.setButtons(0, 1 << JOYPAD_A);
    core.runFrame();
    core.runFrame();
    assert.equal(ram()[1], 1, 'A button read by the game');
    assert.equal(core.memory(RETRO_MEMORY_SAVE_RAM)[1], 1);
    core.setButtons(0, 0);
    core.runFrame();
    core.runFrame();
    assert.equal(ram()[1], 0);

    assert.ok(core.call('recore_audio_available') > 1500, 'about two frames of audio queued');
    // the cartridge's square wave is audible: real levels, not just samples
    const frames = core.call('recore_audio_read', 4096);
    const pcm = new Int16Array(core.module.HEAPU8.buffer, core.call('recore_audio_buffer'), frames * 2);
    let peak = 0;
    for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
    assert.ok(peak > 1000, `audio peak ${peak}`);

    const options = core.options();
    assert.ok(options.options.length > 5, 'fceumm registered its options');
    assert.ok(options.options.some((option) => option.key === 'fceumm_region'));

    // determinism: the same inputs from the same state give the same state hash
    const state = core.saveState();
    const script = (i) => (i % 7 < 3 ? 1 << JOYPAD_A : 0);
    for (let i = 0; i < 60; i += 1) {
        core.setButtons(0, script(i));
        core.runFrame();
    }
    const first = core.stateHash();
    core.loadState(state);
    for (let i = 0; i < 60; i += 1) {
        core.setButtons(0, script(i));
        core.runFrame();
    }
    assert.equal(core.stateHash(), first);

    // rollback slots inside WASM memory
    assert.equal(core.call('recore_slots_configure', 8), 0);
    assert.equal(core.call('recore_slot_save', 3), 0);
    const slotHash = core.call('recore_slot_hash', 3, 0n);
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(core.call('recore_slot_load', 3), 0);
    assert.equal(core.call('recore_slot_save', 4), 0);
    assert.equal(core.call('recore_slot_hash', 4, 0n), slotHash);

    const events = core.drainEvents();
    assert.ok(Array.isArray(events));

    core.call('recore_deinit');
    console.log(`fceumm: ${frameMs.toFixed(3)} ms per frame in Node, ${events.length} events`);
});
