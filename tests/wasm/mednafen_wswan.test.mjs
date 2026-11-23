/* WonderSwan / Color on Beetle WonderSwan. The ROMs are open homebrew kept outside the repo:
 * asiekierka/240p-test-ws v0.2.4 (144p-test-ws.wsc, GPL-3.0) and asiekierka/chips1 v0.1 (chips1.wsc, MIT)
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/mednafen_wswan.test.mjs   (files under wswan/)
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/mednafen_wswan_recore_1.js', import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'wswan', name);
const skip = !existsSync(artifact) || !['144p-test-ws.wsc', 'chips1.wsc'].every((name) => fixture(name) && existsSync(fixture(name)));
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const JOYPAD = { B: 0, SELECT: 2, DOWN: 5, A: 8 };
const frames = (core, count, buttons = 0) => { for (let i = 0; i < count; i++) { core.setButtons(0, buttons); core.runFrame(); } };
const rom = (name) => new Uint8Array(readFileSync(fixture(name)));

async function boot(t, bytes, save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile('/content/game.wsc'), false, 'cartridges load from memory');
    core.loadContent('/content/game.wsc', bytes);
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

test('mednafen_wswan info, AV and achievement console', { skip }, async (t) => {
    const core = await boot(t, rom('144p-test-ws.wsc'));
    const info = core.info();
    assert.equal(info.libraryName, 'Beetle WonderSwan');
    assert.equal(info.validExtensions, 'ws|wsc|pc2');
    assert.equal(info.raConsoleId, 53);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate, av.rotation], [224, 144, 44100, 0]);
    assert.ok(Math.abs(av.fps - 60.377) < 0.01);
    assert.equal(core.memory(SYSTEM_RAM).length, 65536);
    assert.equal(core.memory(SAVE_RAM).length, 0, 'a cartridge without SRAM or EEPROM has no save');
});

test('mednafen_wswan runs, takes input and sounds', { skip }, async (t) => {
    const core = await boot(t, rom('144p-test-ws.wsc'));
    frames(core, 120);
    const menu = core.memory(SYSTEM_RAM);
    frames(core, 4, 1 << JOYPAD.A); frames(core, 30);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), menu, 'A opens a test');
    // CHIP-8 "Blinky" beeps with the WonderSwan sound hardware
    const chips = await boot(t, rom('chips1.wsc'));
    frames(chips, 120); frames(chips, 4, 1 << JOYPAD.A); frames(chips, 30);
    let peak = 0;
    for (let i = 0; i < 900; i++) {
        chips.setButtons(0, [1 << 4, 1 << 6, 1 << 7, 1 << 5, 1 << 8, 0][(i >> 4) % 6]);
        chips.call('recore_audio_clear'); chips.runFrame(); peak = Math.max(peak, chips.audioPeak());
    }
    assert.ok(peak > 1000, `audio peak ${peak}`);
});

test('mednafen_wswan rotates tall games in the core (Select), with their own geometry', { skip }, async (t) => {
    const core = await boot(t, rom('144p-test-ws.wsc'));
    frames(core, 30);
    frames(core, 1, 1 << JOYPAD.SELECT); frames(core, 3);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.rotation], [144, 224, 0], 'no frontend rotation (Recore patch)');
    assert.ok(Math.abs(av.aspect - 9 / 14) < 0.001);
    assert.deepEqual([core.frame().width, core.frame().height], [144, 224]);
    frames(core, 1, 1 << JOYPAD.SELECT); frames(core, 3);
    assert.deepEqual([core.av().baseWidth, core.av().baseHeight], [224, 144]);
});

test('mednafen_wswan cartridge SRAM survives a fresh boot', { skip }, async (t) => {
    const bytes = rom('144p-test-ws.wsc');
    bytes[bytes.length - 5] = 0x02; // header save type: 32 KiB SRAM
    const core = await boot(t, bytes);
    frames(core, 10);
    const save = core.memory(SAVE_RAM);
    assert.equal(save.length, 32768);
    save.set([0x52, 0x45, 0x42], 100);
    core.call('recore_unload');
    const fresh = await boot(t, bytes, save);
    frames(fresh, 10);
    assert.deepEqual([...fresh.memory(SAVE_RAM).slice(100, 103)], [0x52, 0x45, 0x42]);
});

test('mednafen_wswan states restore RAM and continue identically', { skip }, async (t) => {
    const core = await boot(t, rom('chips1.wsc')); frames(core, 60);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 4, 1 << JOYPAD.DOWN); frames(core, 30);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, rom('chips1.wsc')); fresh.loadState(state);
    frames(core, 30); frames(fresh, 30);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
    assert.equal(fresh.stateHash(), core.stateHash(), 'deterministic after a shared state');
});
