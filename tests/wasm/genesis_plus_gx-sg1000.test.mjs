/* SG-1000 on the existing Genesis Plus GX artifact (.sg). Mojon Twins' LGPL-3.0 SG-1000 ports, kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/genesis_plus_gx-sg1000.test.mjs
 * sg1000/{cheril_perils_ntsc,jet_paco_ntsc,che_man_ntsc}.sg from mojontwins/loves_the_sg1000 examples/.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const artifact = fileURLToPath(new URL('../../build/out/genesis_plus_gx_recore_2.js', import.meta.url));
const dir = process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'sg1000');
const games = ['cheril_perils_ntsc.sg', 'jet_paco_ntsc.sg', 'che_man_ntsc.sg'];
const skip = !existsSync(artifact) || !dir || !games.every((g) => existsSync(path.join(dir, g)));
const SYSTEM_RAM = 2;
const frames = (core, count, buttons = 0) => { for (let i = 0; i < count; i++) { core.setButtons(0, buttons); core.runFrame(); } };

async function boot(t, game) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile(`/content/${game}`), false);
    core.loadContent(`/content/${game}`, new Uint8Array(readFileSync(path.join(dir, game))));
    return core;
}

test('genesis_plus_gx runs SG-1000 cartridges (TMS9918 video, SN76489 sound)', { skip }, async (t) => {
    for (const game of games) {
        const core = await boot(t, game);
        assert.deepEqual([core.av().baseWidth, core.av().baseHeight], [256, 192], game);
        assert.ok(Math.abs(core.av().fps - 59.92) < 0.01);
        let peak = 0;
        for (let k = 0; k < 4; k++) {
            frames(core, 5, 1 << 0); frames(core, 5, 1 << 8); frames(core, 5, 1 << 3);
            for (let i = 0; i < 90; i++) { core.call('recore_audio_clear'); frames(core, 1); peak = Math.max(peak, core.audioPeak()); }
        }
        assert.ok(peak > 1000, `${game} sound (${peak})`);
        assert.equal(core.memory(SYSTEM_RAM).length, 1024, 'SG-1000 work RAM');
    }
});

test('genesis_plus_gx SG-1000 states restore RAM and continue identically', { skip }, async (t) => {
    const core = await boot(t, 'cheril_perils_ntsc.sg');
    for (let k = 0; k < 3; k++) { frames(core, 5, 1 << 0); frames(core, 60); }
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 60, 1 << 7);
    assert.notDeepEqual(core.memory(SYSTEM_RAM), earlier);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, 'cheril_perils_ntsc.sg'); fresh.loadState(state);
    frames(core, 60); frames(fresh, 60);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
});
