/* Original cartridge only. No network or licensed fixture required. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ngpTestRom } from '../fixtures/ngp-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/mednafen_ngp_recore_1.js', import.meta.url));
const skip = !existsSync(artifact);
const savePath = '/saves/recore-test.flash';
const frames = (core, count) => { for (let i = 0; i < count; i++) core.runFrame(); };
const counter = (core) => new DataView(core.memory(2).buffer).getUint16(0, true);
const flash = (core) => core.files('/saves').get(path.basename(savePath));
async function boot(t, save, color = true, flashOffset = 0x10000) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    if (save) core.writeFile(savePath, save);
    // LOAD_FROM_MEMORY overrides the nominal need_fullpath flag for all four extensions.
    assert.equal(core.needsFile('/content/recore-test.ngc'), false);
    core.loadContent('/content/recore-test.ngc', ngpTestRom({ color, flashOffset }));
    return core;
}

test('mednafen_ngp info, input descriptors and achievement memory resolution', { skip }, async (t) => {
    const core = await boot(t);
    const info = core.info();
    assert.equal(info.libraryName, 'Beetle NeoPop');
    assert.equal(info.validExtensions, 'ngp|ngc|ngpc|npc');
    assert.equal(info.raConsoleId, 14);
    assert.deepEqual(info.inputDescriptors.map(({ port, id }) => [port, id]), [[0, 6], [0, 4], [0, 5], [0, 7], [0, 0], [0, 8], [0, 3]]);
    assert.deepEqual([core.av().baseWidth, core.av().baseHeight, core.av().fps, core.av().sampleRate], [160, 152, 60.25, 44100]);
    assert.equal(core.memory(2).length, 16384);
    assert.equal(core.memory(0).length, 0);
    // A successful mocked login can begin identification only after rc_libretro_memory_init
    // resolves this console's system RAM. All requests remain in-process; no RA account/API.
    assert.equal(core.call('recore_ra_set_enabled', 1), 0);
    core.withString('fixture', (user) => core.withString('fixture-token', (token) => assert.equal(core.call('recore_ra_login_token', user, token), 0)));
    const login = core.call('recore_ra_next_request');
    assert.ok(login);
    const body = JSON.stringify({ Success: true, User: 'fixture', Token: 'fixture-token', Score: 0, SoftcoreScore: 0, Messages: 0 });
    core.withString(body, (p) => assert.equal(core.call('recore_ra_http_response', login, p, Buffer.byteLength(body), 200), 0));
    assert.equal(core.call('recore_ra_last_result'), 0);
    const identify = core.call('recore_ra_next_request');
    assert.ok(identify, core.text(core.call('recore_ra_status')));
    assert.match(core.text(core.call('recore_ra_request_post', identify)), /r=achievementsets/);
});

for (const color of [true, false]) test(`mednafen_ngp ${color ? 'Color' : 'mono'} boots, renders, sounds and responds to joypad`, { skip }, async (t) => {
    const core = await boot(t, undefined, color);
    frames(core, 60);
    assert.deepEqual([core.frame().width, core.frame().height], [160, 152]);
    assert.equal(counter(core), 60);
    core.call('recore_audio_clear'); frames(core, 1);
    assert.ok(core.audioPeak() > 1000);
    for (const [button, input] of [[0, 16], [8, 32], [3, 64], [4, 1], [5, 2], [6, 4], [7, 8]]) {
        const before = counter(core);
        core.setButtons(0, 1 << button); frames(core, 2);
        assert.equal(counter(core), before + 4);
        assert.equal(core.memory(2)[2], input);
    }
    core.setButtons(0, 0); frames(core, 1);
    assert.equal(core.memory(2)[2], 0);
});

test('mednafen_ngp flash: blank stays absent, quiet period, rewrites, fresh load', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 60); assert.equal(flash(core), undefined);
    core.setButtons(0, 1); frames(core, 40);
    assert.equal(flash(core), undefined, 'writes reset the quiet period even for a registered block');
    core.setButtons(0, 0); frames(core, 29); assert.equal(flash(core), undefined);
    frames(core, 1); const first = flash(core); assert.ok(first);
    assert.equal(first[16], 40);
    core.setButtons(0, 1); frames(core, 2);
    core.setButtons(0, 0); frames(core, 30);
    const second = flash(core); assert.equal(second[16], 42); assert.notDeepEqual(second, first);
    core.call('recore_unload');
    const fresh = await boot(t, second); frames(fresh, 1);
    assert.equal(fresh.memory(2)[3], 42, 'game reads saved flash from the cartridge on boot');
});

test('mednafen_ngp states restore RAM and write restored flash in a fresh session', { skip }, async (t) => {
    const core = await boot(t); frames(core, 10);
    core.setButtons(0, 1); frames(core, 3); core.setButtons(0, 0);
    const state = core.saveState(), earlier = core.memory(2);
    frames(core, 60); assert.notEqual(counter(core), new DataView(earlier.buffer).getUint16(0, true));
    core.loadState(state); assert.deepEqual(core.memory(2), earlier);
    const fresh = await boot(t); fresh.loadState(state);
    assert.deepEqual(fresh.memory(2), earlier);
    assert.equal(flash(fresh), undefined); frames(fresh, 31);
    assert.equal(flash(fresh)[16], 3);
    // The save follows an older state even when a newer flash file already exists.
    fresh.setButtons(0, 1); frames(fresh, 4); fresh.setButtons(0, 0); frames(fresh, 30);
    assert.equal(flash(fresh)[16], 7);
    fresh.loadState(state); frames(fresh, 31); assert.equal(flash(fresh)[16], 3);
});

test('mednafen_ngp identical inputs from a shared state produce identical hashes', { skip }, async (t) => {
    const a = await boot(t), b = await boot(t);
    frames(a, 20); const state = a.saveState(); b.loadState(state);
    for (let i = 0; i < 120; i++) {
        const buttons = i % 17 < 5 ? 1 : 0;
        for (const core of [a, b]) { core.setButtons(0, buttons); core.runFrame(); }
    }
    assert.equal(a.stateHash(), b.stateHash());
});

test('mednafen_ngp trimmed cartridge preserves upper-bank flash across state and reboot', { skip }, async (t) => {
    const core = await boot(t, undefined, true, 0x1e0000);
    frames(core, 5);
    assert.equal(core.memory(2)[3], 0xff, 'unwritten cartridge flash is erased');
    core.setButtons(0, 1); frames(core, 3); core.setButtons(0, 0); frames(core, 30);
    const save = flash(core);
    assert.equal(save[16], 3, 'the upper flash bytes must not become zeros');
    const state = core.saveState();
    const fresh = await boot(t, save, true, 0x1e0000); frames(fresh, 1);
    assert.equal(fresh.memory(2)[3], 3);
    const restored = await boot(t, undefined, true, 0x1e0000);
    restored.loadState(state); frames(restored, 31);
    assert.deepEqual(flash(restored), save);
});
