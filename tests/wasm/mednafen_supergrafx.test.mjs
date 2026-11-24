/* Original HuCard only (loaded as a .sgx SuperGrafx card). No network or licensed fixture required. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PCE_TEST_RAM, PCE_TEST_SAVE_BYTE, pceTestRom } from '../fixtures/pce-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/mednafen_supergrafx_recore_1.js', import.meta.url));
const skip = !existsSync(artifact);
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const frames = (core, count) => { for (let i = 0; i < count; i++) core.runFrame(); };
const ram = (core) => core.memory(SYSTEM_RAM);
const counter = (core) => ram(core)[PCE_TEST_RAM.counter];
async function boot(t, save, path = '/content/recore-test.sgx') {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    // The core's content override loads HuCards from memory.
    assert.equal(core.needsFile(path), false);
    core.loadContent(path, pceTestRom());
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

test('mednafen_supergrafx info, AV, memory and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'Beetle SuperGrafx');
    assert.equal(info.validExtensions, 'pce|sgx|cue|ccd|chd|toc|m3u');
    assert.equal(info.raConsoleId, 8);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [352, 240, 44100]);
    assert.ok(Math.abs(av.fps - 59.82) < 0.01);
    assert.equal(core.memory(SYSTEM_RAM).length, 32768, 'a .sgx card runs in SuperGrafx mode with 32 KiB of RAM');
    assert.equal(core.memory(SAVE_RAM).length, 2048, 'SAVE_RAM is the 2 KiB backup RAM RetroArch writes to .srm');
});

test('mednafen_supergrafx boots, renders, sounds and maps the pad', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 60);
    assert.deepEqual([core.frame().width, core.frame().height], [256, 240]);
    assert.ok(counter(core) >= 58, `vblank interrupts ran (${counter(core)})`);
    core.call('recore_audio_clear'); frames(core, 1);
    assert.ok(core.audioPeak() > 1000);
    // libretro button -> pad byte: Up/Right/Down/Left low nibble, I/II/Select/Run high nibble.
    for (const [button, input] of [[4, 0x01], [7, 0x02], [5, 0x04], [6, 0x08], [8, 0x10], [0, 0x20], [2, 0x40], [3, 0x80]]) {
        core.setButtons(0, 1 << button); frames(core, 2);
        assert.equal(ram(core)[PCE_TEST_RAM.input], input, `button ${button}`);
    }
    core.setButtons(0, 0); frames(core, 1);
    assert.equal(ram(core)[PCE_TEST_RAM.input], 0);
});

test('mednafen_supergrafx backup RAM survives a fresh boot', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 5);
    assert.equal(core.memory(SAVE_RAM)[PCE_TEST_SAVE_BYTE], 0);
    core.setButtons(0, 1 << 8); frames(core, 7); core.setButtons(0, 0); frames(core, 2);
    const save = core.memory(SAVE_RAM);
    assert.equal(save[PCE_TEST_SAVE_BYTE], 7);
    core.call('recore_unload');
    const fresh = await boot(t, save);
    frames(fresh, 2);
    assert.equal(ram(fresh)[PCE_TEST_RAM.restored], 7, 'the game reads the restored backup RAM');
});

test('mednafen_supergrafx states restore RAM and backup RAM', { skip }, async (t) => {
    const core = await boot(t); frames(core, 10);
    core.setButtons(0, 1 << 8); frames(core, 3); core.setButtons(0, 0);
    const state = core.saveState();
    const earlier = ram(core);
    const earlierSave = core.memory(SAVE_RAM);
    core.setButtons(0, 1 << 8); frames(core, 60); core.setButtons(0, 0);
    assert.notEqual(counter(core), earlier[PCE_TEST_RAM.counter]);
    core.loadState(state);
    assert.deepEqual(ram(core), earlier);
    assert.deepEqual(core.memory(SAVE_RAM), earlierSave, 'the battery save follows the state');
    const fresh = await boot(t); fresh.loadState(state);
    assert.deepEqual(ram(fresh), earlier);
});

test('mednafen_supergrafx identical inputs from a shared state produce identical hashes', { skip }, async (t) => {
    const a = await boot(t), b = await boot(t);
    frames(a, 20); const state = a.saveState(); b.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = i % 17 < 5 ? 1 << 8 : 0;
        for (const core of [a, b]) { core.setButtons(0, buttons); core.runFrame(); }
    }
    assert.equal(a.stateHash(), b.stateHash());
});

test('mednafen_supergrafx runs a plain .pce HuCard as a PC Engine', { skip }, async (t) => {
    const core = await boot(t, undefined, '/content/recore-test.pce');
    assert.equal(core.memory(SYSTEM_RAM).length, 8192, 'plain HuCards keep the 8 KiB PC Engine RAM');
    frames(core, 60);
    assert.ok(counter(core) >= 58);
});
