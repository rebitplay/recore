/* Virtual Boy on Beetle VB. The ROMs are VUEngine's MIT-licensed demos, kept outside the repo:
 * VUEngine/VUEngine-Platformer-Demo v20180905 (platformer.vb) and VUEngine/SPONG v1.0 (spong.vb)
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/mednafen_vb.test.mjs   (files under vb/)
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/mednafen_vb_recore_1.js', import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'vb', name);
const skip = !existsSync(artifact) || !['platformer.vb', 'spong.vb'].every((name) => fixture(name) && existsSync(fixture(name)));
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const START = 1 << 3;
const frames = (core, count, buttons = 0) => { for (let i = 0; i < count; i++) { core.setButtons(0, buttons); core.runFrame(); } };
const rom = (name) => new Uint8Array(readFileSync(fixture(name)));

async function boot(t, name = 'platformer.vb', save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile(`/content/${name}`), false, 'cartridges load from memory');
    core.loadContent(`/content/${name}`, rom(name));
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}
const lit = (core) => {
    const f = core.frame(); let count = 0;
    for (let y = 0; y < f.height; y += 4) for (let x = 0; x < f.width; x += 4) if (core.pixel(f, x, y)[0] > 0) count++;
    return count / ((f.height / 4) * (f.width / 4));
};

test('mednafen_vb info, AV and achievement console', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'Beetle VB');
    assert.equal(info.validExtensions, 'vb|vboy|bin');
    assert.equal(info.raConsoleId, 28);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [384, 224, 44100]);
    assert.ok(Math.abs(av.fps - 50.27) < 0.01, 'the Virtual Boy runs at 50.27 Hz');
    assert.equal(core.memory(SYSTEM_RAM).length, 65536);
    assert.equal(core.memory(SAVE_RAM).length, 65536);
});

test('mednafen_vb boots the platformer demo into a level, in red, with sound', { skip }, async (t) => {
    const core = await boot(t);
    let peak = 0;
    for (let k = 0; k < 6; k++) {
        frames(core, 5, START);
        for (let i = 0; i < 120; i++) { core.call('recore_audio_clear'); frames(core, 1); peak = Math.max(peak, core.audioPeak()); }
    }
    assert.ok(lit(core) > 0.2, `the level is drawn (${lit(core)})`);
    const f = core.frame();
    const [r, g, b] = core.pixel(f, f.width >> 1, f.height - 20);
    assert.ok(g === 0 && b === 0, `black & red palette (${r},${g},${b})`);
    assert.ok(peak > 1000, `audio peak ${peak}`);
});

test('mednafen_vb exposes the right-stick option for the right D-pad', { skip }, async (t) => {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    const options = core.options();
    const option = (options.options ?? options).find?.((o) => o.key === 'vb_right_analog_to_digital');
    assert.ok(option, 'the core exposes vb_right_analog_to_digital');
});

test('mednafen_vb cartridge RAM survives a fresh boot', { skip }, async (t) => {
    const core = await boot(t, 'spong.vb');
    frames(core, 30);
    const save = core.memory(SAVE_RAM);
    save.set([0x52, 0x45, 0x42], 0x40);
    core.call('recore_unload');
    const fresh = await boot(t, 'spong.vb', save);
    frames(fresh, 10);
    assert.deepEqual([...fresh.memory(SAVE_RAM).slice(0x40, 0x43)], [0x52, 0x45, 0x42]);
});

test('mednafen_vb states restore RAM and continue identically', { skip }, async (t) => {
    const core = await boot(t, 'spong.vb'); frames(core, 120);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 5, START); frames(core, 60);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, 'spong.vb'); fresh.loadState(state);
    frames(core, 60); frames(fresh, 60);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
    assert.equal(fresh.stateHash(), core.stateHash());
});
