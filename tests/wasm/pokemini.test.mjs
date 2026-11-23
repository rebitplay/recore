/* Pokémon Mini on PokeMini. The ROMs are PokeMini's own example programs (pokemon-mini/pokemini,
 * dev-misc/examples), kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/pokemini.test.mjs
 * with pokemini/{bouncing,sound_tst}.min under REBIT_FIXTURES.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/pokemini_recore_1.js', import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'pokemini', name);
const skip = !existsSync(artifact) || !fixture('bouncing.min') || !existsSync(fixture('bouncing.min')) || !existsSync(fixture('sound_tst.min'));
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const frames = (core, count) => { for (let i = 0; i < count; i++) core.runFrame(); };

async function boot(t, name = 'bouncing.min', save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile(`/content/${name}`), false, 'cartridges load from memory');
    core.loadContent(`/content/${name}`, new Uint8Array(readFileSync(fixture(name))));
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

test('pokemini info, AV, memory and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'PokeMini');
    assert.equal(info.validExtensions, 'min');
    assert.equal(info.raConsoleId, 24);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate, av.fps], [384, 256, 44100, 60], 'the 96x64 LCD at the default 4x scale');
    assert.equal(core.memory(SYSTEM_RAM).length, 8192);
    assert.equal(core.memory(SAVE_RAM).length, 8192, 'the 8 KiB EEPROM is SAVE_RAM (Recore patch)');
});

test('pokemini runs the free BIOS and the game: video changes, sound plays', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 60);
    const first = core.memory(SYSTEM_RAM);
    frames(core, 30);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), first, 'the program is running');
    const frame = core.frame();
    assert.deepEqual([frame.width, frame.height], [384, 256]);
    const sound = await boot(t, 'sound_tst.min');
    frames(sound, 60);
    sound.setButtons(0, 1 << 8); frames(sound, 10); sound.setButtons(0, 0); // A: play the BGM
    let peak = 0;
    for (let i = 0; i < 30; i++) { sound.call('recore_audio_clear'); frames(sound, 1); peak = Math.max(peak, sound.audioPeak()); }
    assert.ok(peak > 1000, `the sound test plays (${peak})`);
});

test('pokemini EEPROM survives a fresh boot through SAVE_RAM', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 10);
    const save = core.memory(SAVE_RAM);
    save.set([0x52, 0x45, 0x42, 0x49, 0x54], 0x100); // a game's save bytes
    core.call('recore_unload');
    const fresh = await boot(t, 'bouncing.min', save);
    frames(fresh, 5);
    assert.deepEqual([...fresh.memory(SAVE_RAM).slice(0x100, 0x105)], [0x52, 0x45, 0x42, 0x49, 0x54]);
});

test('pokemini states restore RAM and continue identically', { skip }, async (t) => {
    const core = await boot(t); frames(core, 30);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 40);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t); fresh.loadState(state);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), earlier);
    frames(core, 20); frames(fresh, 20);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
});
