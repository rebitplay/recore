/* MSX on blueMSX with only the free C-BIOS machines and the ROM database in /system (what Rebit ships).
 * Games are Santi Ontañón's open releases, kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/bluemsx.test.mjs
 * msx/spelunk-en.rom (XSpelunker 1.4.3, GPL-3.0), msx/ToP-en.rom (Tales of Popolon 1.3.1, GPL-3.0),
 * msx/triton.rom (The Menace from Triton 1.2, Apache-2.0); msx/system/ = Databases/msxromdb.xml,
 * Databases/msxsysromdb.xml and Machines/{MSX,MSX2,MSX2+} - C-BIOS/ from the core's own system/bluemsx.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/bluemsx_recore_1.js', import.meta.url));
const dir = process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'msx');
const games = ['spelunk-en.rom', 'ToP-en.rom', 'triton.rom'];
const skip = !existsSync(artifact) || !dir || !games.every((g) => existsSync(path.join(dir, g))) || !existsSync(path.join(dir, 'system'));
const SYSTEM_RAM = 2;
const A = 1 << 8, B = 1 << 0, SELECT = 1 << 2, RIGHT = 1 << 7;
const frames = (core, count, buttons = 0) => { for (let i = 0; i < count; i++) { core.setButtons(0, buttons); core.runFrame(); } };
const walk = (d) => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

async function boot(t, game, system = true) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    if (system) for (const file of walk(path.join(dir, 'system'))) core.writeFile('/system/' + path.relative(path.join(dir, 'system'), file), new Uint8Array(readFileSync(file)));
    assert.equal(core.needsFile(`/content/${game}`), true, 'blueMSX reads content from a file');
    core.writeFile(`/content/${game}`, new Uint8Array(readFileSync(path.join(dir, game))));
    core.loadPath(`/content/${game}`);
    return core;
}
const picture = (core) => { const f = core.frame(); const out = []; for (let y = 0; y < f.height; y += 3) for (let x = 0; x < f.width; x += 3) out.push(core.pixel(f, x, y).join()); return out.join('|'); };

test('bluemsx info and AV', { skip }, async (t) => {
    const core = await boot(t, 'spelunk-en.rom');
    const info = core.info();
    assert.equal(info.libraryName, 'blueMSX');
    for (const ext of ['rom', 'mx1', 'mx2', 'dsk']) assert.ok(info.validExtensions.split('|').includes(ext));
    assert.equal(info.raConsoleId, 29);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [272, 240, 44100]);
});

test('bluemsx runs cartridges on the C-BIOS machines alone, with sound', { skip }, async (t) => {
    for (const game of games) {
        const core = await boot(t, game);
        let peak = 0;
        for (let k = 0; k < 4; k++) {
            frames(core, 5, A); frames(core, 5, B);
            for (let i = 0; i < 120; i++) { core.call('recore_audio_clear'); frames(core, 1); peak = Math.max(peak, core.audioPeak()); }
        }
        // Tales of Popolon's title screen is silent; the others play music on theirs.
        if (game !== 'ToP-en.rom') assert.ok(peak > 1000, `${game} plays sound (${peak})`);
        const f0 = core.frame(); let lit = 0;
        for (let y = 0; y < f0.height; y += 4) for (let x = 0; x < f0.width; x += 4) if (core.pixel(f0, x, y).some((v) => v > 40)) lit++;
        assert.ok(lit > 10, `${game} draws a picture (${lit})`);
        const f = core.frame();
        assert.deepEqual([f.width, f.height], [272, 240], game);
    }
});

test('bluemsx refuses to start without system files', { skip }, async (t) => {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    core.writeFile('/content/spelunk-en.rom', new Uint8Array(readFileSync(path.join(dir, 'spelunk-en.rom'))));
    assert.throws(() => core.loadPath('/content/spelunk-en.rom'));
});

test('bluemsx joystick moves the player and Select opens the core keyboard', { skip }, async (t) => {
    const core = await boot(t, 'spelunk-en.rom');
    for (let k = 0; k < 4; k++) { frames(core, 5, A); frames(core, 120); }
    const ram = core.memory(SYSTEM_RAM);
    frames(core, 60, RIGHT);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), ram, 'the game reacts to the joystick');
    const before = picture(core);
    frames(core, 2, SELECT); frames(core, 4);
    assert.notEqual(picture(core), before, 'the on-screen keyboard is drawn');
});

test('bluemsx states save, restore RAM and continue identically (Recore patch)', { skip }, async (t) => {
    const core = await boot(t, 'triton.rom'); frames(core, 200);
    const state = core.saveState();
    assert.ok(state.length > 0);
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 5, A); frames(core, 60);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, 'triton.rom'); fresh.loadState(state);
    frames(core, 60); frames(fresh, 60);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
});
