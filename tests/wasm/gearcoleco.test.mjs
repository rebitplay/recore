/* ColecoVision on Gearcoleco. Needs the OS-7 BIOS and CVBasic example games, kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/gearcoleco.test.mjs
 * coleco/colecovision.rom (MD5 2c66f5911e5b42b8ebe113403548eee7) and coleco/{brinquitos,music,controller}.rom,
 * compiled from nanochess/CVBasic examples with CVBasic + gasm80 built from source.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/gearcoleco_recore_1.js', import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'coleco', name);
const names = ['colecovision.rom', 'brinquitos.rom', 'music.rom', 'controller.rom'];
const skip = !existsSync(artifact) || !names.every((name) => fixture(name) && existsSync(fixture(name)));
const SYSTEM_RAM = 2;
const frames = (core, count, buttons = 0) => { for (let i = 0; i < count; i++) { core.setButtons(0, buttons); core.runFrame(); } };

async function boot(t, name, bios = true) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    if (bios) core.writeFile('/system/colecovision.rom', new Uint8Array(readFileSync(fixture('colecovision.rom'))));
    assert.equal(core.needsFile('/content/game.col'), false, 'cartridges load from memory');
    core.loadContent('/content/game.col', new Uint8Array(readFileSync(fixture(name))));
    return core;
}
const picture = (core) => { const f = core.frame(); const out = []; for (let y = 0; y < f.height; y += 2) for (let x = 0; x < f.width; x += 2) out.push(core.pixel(f, x, y).join()); return out.join('|'); };

test('gearcoleco info, AV and achievement console', { skip }, async (t) => {
    const core = await boot(t, 'brinquitos.rom');
    const info = core.info();
    assert.equal(info.libraryName, 'Gearcoleco');
    assert.ok(info.validExtensions.split('|').includes('col'));
    assert.equal(info.raConsoleId, 44);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [256, 192, 44100]);
    assert.ok(Math.abs(av.fps - 59.92) < 0.01);
    assert.equal(core.memory(SYSTEM_RAM).length, 1024);
});

test('gearcoleco refuses to start without the OS-7 BIOS', { skip }, async (t) => {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.throws(() => core.loadContent('/content/game.col', new Uint8Array(readFileSync(fixture('brinquitos.rom')))));
});

test('gearcoleco plays a game with sound', { skip }, async (t) => {
    const core = await boot(t, 'music.rom');
    frames(core, 150); frames(core, 5, 1 << 8); // after its one-second prompt, a fire button starts a tune
    let peak = 0;
    for (let i = 0; i < 240; i++) { core.call('recore_audio_clear'); frames(core, 1); peak = Math.max(peak, core.audioPeak()); }
    assert.ok(peak > 1000, `music plays (${peak})`);
    const game = await boot(t, 'brinquitos.rom');
    frames(game, 120);
    const ram = game.memory(SYSTEM_RAM);
    frames(game, 60, 1 << 7); // right
    assert.notDeepEqual(game.memory(SYSTEM_RAM), ram, 'the game reacts to the joystick');
});

test('gearcoleco reaches all twelve keypad keys from Rebit controls (right stick: 7 8 9 0, Recore patch)', { skip }, async (t) => {
    const core = await boot(t, 'controller.rom');
    const base = core.call('recore_input_block');
    const analog = (rx, ry) => { const v = new DataView(core.module.HEAPU8.buffer); v.setInt16(base + 12, rx, true); v.setInt16(base + 14, ry, true); };
    frames(core, 60);
    const idle = picture(core);
    const keys = [['1', 9], ['2', 1], ['3', 10], ['4', 11], ['5', 12], ['6', 13], ['*', 3], ['#', 2], ['7', [-30000, 0]], ['8', [30000, 0]], ['9', [0, -30000]], ['0', [0, 30000]]];
    const seen = new Set();
    for (const [name, input] of keys) {
        if (Array.isArray(input)) { analog(...input); frames(core, 6); } else frames(core, 6, 1 << input);
        const shown = picture(core);
        assert.notEqual(shown, idle, `keypad ${name} is shown as pressed`);
        assert.ok(!seen.has(shown), `keypad ${name} is a different key`);
        seen.add(shown);
        analog(0, 0); frames(core, 6);
    }
});

test('gearcoleco states restore RAM and continue identically', { skip }, async (t) => {
    const core = await boot(t, 'brinquitos.rom'); frames(core, 90);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 60, 1 << 7);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, 'brinquitos.rom'); fresh.loadState(state);
    frames(core, 60); frames(fresh, 60);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
});
