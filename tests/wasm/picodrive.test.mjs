/* Sega 32X on PicoDrive. Generated cartridge only: no BIOS, network or licensed fixture required. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SEGA32X_TEST_COLOR, sega32xTestRom } from '../fixtures/sega32x-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/picodrive_recore_1.js', import.meta.url));
const skip = !existsSync(artifact);
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const JOYPAD_A = 8;
const frames = (core, count) => { for (let i = 0; i < count; i++) core.runFrame(); };
// 68000 work RAM is stored in 16-bit host-endian words: byte $FF000n is at index n ^ 1
const ram = (core, offset) => core.memory(SYSTEM_RAM)[offset ^ 1];
const sh2Counter = (core) => ram(core, 2) << 8 | ram(core, 3);
// the battery save is on odd bytes; SAVE_RAM keeps them at odd offsets ($200001 -> index 1)
const savedCounter = (core) => core.memory(SAVE_RAM)[1];
const rgb = (bgr555) => [(bgr555 & 0x1f) << 3, ((bgr555 >> 5) & 0x1f) << 3, ((bgr555 >> 10) & 0x1f) << 3];

async function boot(t, save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/recore-test.32x'), false, 'cartridges load from memory');
    core.loadContent('/content/recore-test.32x', sega32xTestRom());
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

test('picodrive info, AV, memory and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'PicoDrive');
    assert.ok(info.validExtensions.split('|').includes('32x'));
    assert.equal(info.raConsoleId, 10);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [320, 240, 44100]);
    assert.equal(core.memory(SYSTEM_RAM).length, 65536);
    assert.equal(core.memory(SAVE_RAM).length, 16384, 'the header\'s SRAM window, as RetroArch writes it to .srm');
});

test('picodrive boots the 32X without a BIOS: both SH-2 and 68000 run, the 32X layer shows, the PSG sounds', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 60);
    assert.ok(ram(core, 0) >= 58, `68000 counted vblanks (${ram(core, 0)})`);
    const first = sh2Counter(core);
    frames(core, 1);
    assert.notEqual(sh2Counter(core), first, 'the master SH-2 counts into COMM');
    const frame = core.frame();
    assert.deepEqual([frame.width, frame.height, frame.pixelFormat], [320, 224, 2]);
    for (const [x, y] of [[160, 112], [2, 2], [318, 222]]) {
        assert.deepEqual(core.pixel(frame, x, y), rgb(SEGA32X_TEST_COLOR), `32X framebuffer at ${x},${y}`);
    }
    core.call('recore_audio_clear'); frames(core, 1);
    assert.ok(core.audioPeak() > 1000);
});

test('picodrive maps the pad like Genesis Plus GX (RetroPad A = C, B = B)', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 5);
    for (const [button, value] of [[JOYPAD_A, 1], [JOYPAD_B, 2]]) {
        core.setButtons(0, 1 << button); frames(core, 2);
        assert.equal(ram(core, 1), value, `button ${button}`);
    }
    core.setButtons(0, 0); frames(core, 2);
    assert.equal(ram(core, 1), 0);
});

test('picodrive battery SRAM survives a fresh boot', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 30);
    const save = core.memory(SAVE_RAM);
    const counted = savedCounter(core);
    assert.ok(counted >= 28);
    core.call('recore_unload');
    const fresh = await boot(t, save);
    frames(fresh, 1);
    assert.equal(ram(fresh, 4), counted, 'the game reads the restored SRAM');
});

test('picodrive states restore 68000 RAM and SH-2 progress; SRAM is not in states', { skip }, async (t) => {
    const core = await boot(t); frames(core, 20);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 40);
    const laterSave = core.memory(SAVE_RAM);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    // PicoDrive states carry no SRAM chunk (as in RetroArch): the battery save keeps its newer bytes
    assert.deepEqual(core.memory(SAVE_RAM), laterSave, 'SRAM does not follow the state');
    const fresh = await boot(t); fresh.loadState(state);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), earlier);
    frames(core, 10); frames(fresh, 10);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM), 'both continue identically');
});

// Same boot, same inputs: identical. Not proven across a state load: PicoDrive keeps pad I/O timing
// (state chunk IOPORTSv2) from before the load, so lockstep rooms would need a core patch first.
test('picodrive identical inputs from the same boot produce identical hashes', { skip }, async (t) => {
    const a = await boot(t), b = await boot(t);
    for (let i = 0; i < 180; i++) {
        const buttons = i % 17 < 5 ? 1 << JOYPAD_A : 0;
        for (const core of [a, b]) { core.setButtons(0, buttons); core.runFrame(); }
    }
    assert.equal(a.stateHash(), b.stateHash());
});
