/* Optional author-licensed homebrew, kept outside the repo. See the workspace NGP report.
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/mednafen_ngp-real.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/mednafen_ngp_recore_1.js', import.meta.url));
const rom = process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'mednafen_ngp/asteroids.ngp');
const skip = !existsSync(artifact) || !rom || !existsSync(rom);
const flashPath = '/saves/asteroids.flash';

test('real ASTEROIDS neo gameplay, audio, states and high-score flash survive a reboot', { skip }, async (t) => {
    async function boot(save) {
        const core = await loadArtifact(artifact);
        t.after(() => core.call('recore_deinit'));
        assert.equal(core.call('recore_init'), 0);
        if (save) core.writeFile(flashPath, save);
        core.loadContent('/content/asteroids.ngp', readFileSync(rom));
        return core;
    }
    const core = await boot();
    let peak = 0;
    function run(count) {
        for (let i = 0; i < count; i++) {
            core.runFrame();
            peak = Math.max(peak, core.audioPeak());
        }
    }
    function video() {
        const f = core.frame();
        assert.deepEqual([f.width, f.height], [160, 152]);
        return core.module.HEAPU8.slice(f.data, f.data + f.pitch * f.height);
    }
    run(180);
    const title = video();
    core.setButtons(0, 1); run(1); core.setButtons(0, 0); run(60);
    assert.notDeepEqual(video(), title);
    const start = core.saveState();
    run(120); const idle = core.memory(2);
    core.loadState(start); core.setButtons(0, (1 << 4) | (1 << 7) | 1); run(120);
    assert.notDeepEqual(core.memory(2), idle, 'input changes the game from the same starting state');
    const moving = video();
    for (let i = 0; i < 40; i++) {
        core.setButtons(0, (1 << 4) | (1 << 7) | 1); run(6);
        core.setButtons(0, (1 << 4) | (1 << 7)); run(6);
    }
    assert.notDeepEqual(video(), moving);
    assert.ok(peak > 1000, 'real game sound effects are non-silent');
    const state = core.saveState(), ram = core.memory(2);
    run(120); core.loadState(state);
    assert.deepEqual(core.memory(2), ram);
    core.setButtons(0, 0); run(3600); // finish this game naturally; no RAM writes or injected score
    const flash = core.files('/saves').get('asteroids.flash');
    assert.ok(flash);
    assert.equal(flash.length, 528);
    assert.deepEqual([...flash.slice(16, 22)], [0xbe, 0xba, 0xfe, 0xca, 0x02, 0xa5]);
    const scores = flash.slice(22, 32);
    const fresh = await boot(flash);
    for (let i = 0; i < 180; i++) fresh.runFrame();
    assert.ok(Buffer.from(fresh.memory(2)).includes(Buffer.from(scores)), 'game loads the saved score table');
    assert.deepEqual(fresh.files('/saves').get('asteroids.flash'), flash);
    console.log(JSON.stringify({ audioPeak: peak, flashBytes: flash.length, scores: [...new Uint16Array(scores.buffer)] }));
});
