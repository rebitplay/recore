/* Real GPL 240p suite: cue/WAVE and CHD boot, CD-DA, state restore and internal BRAM.
 * REBIT_FIXTURES=~/.cache/rt-fixtures RECORE_ARTIFACT=build/out/genesis_plus_gx_recore_2.js node tests/local/segacd-real.mjs
 * The CHD is produced by the client's bundled-chdman Chromium proof. No fixture bytes are committed.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadArtifact } from '../wasm/harness.mjs';
const fixtures = process.env.REBIT_FIXTURES ?? path.join(os.homedir(), '.cache/rt-fixtures');
const directory = path.join(fixtures, 'genesis_plus_gx/segacd/240p');
const bios = path.join(fixtures, 'bios/segacd/bios_CD_U.bin');
const artifact = path.resolve(process.env.RECORE_ARTIFACT ?? 'build/out/genesis_plus_gx_recore_2.js');
if (!existsSync(bios) || !existsSync(directory) || !existsSync(artifact)) {
    console.log('skip: install the 240p suite, BIOS and artifact');
    process.exit(0);
}
async function launch(disc, bram) {
    const core = await loadArtifact(artifact);
    core.call('recore_init');
    core.writeFile('/system/bios_CD_U.bin', readFileSync(bios));
    for (const name of readdirSync(directory)) core.writeFile(`/content/${name}`, readFileSync(path.join(directory, name)));
    core.loadPath(`/content/${disc}`);
    if (bram) core.writeMemory(0, bram);
    return core;
}
for (const disc of ['240pSuite_USA.cue', '240pSuite_USA.chd']) {
    if (!existsSync(path.join(directory, disc))) { console.log(`skip: ${disc}`); continue; }
    const core = await launch(disc);
    try {
        for (let i = 0; i < 1800; i++) {
            core.setButtons(0, i >= 600 && i < 610 ? 8 : 0);
            core.runFrame();
        }
        const press = (bit) => {
            core.setButtons(0, 1 << bit);
            for (let i = 0; i < 2; i++) core.runFrame();
            core.setButtons(0, 0);
            for (let i = 0; i < 120; i++) core.runFrame();
        };
        // Main menu -> Audio tests -> Sound Test -> CD-DA -> Play.
        for (const bit of [5, 5, 1, 1, 5, 5, 5, 5, 1]) press(bit);
        core.call('recore_audio_clear');
        let peak = 0;
        for (let i = 0; i < 300; i++) { core.runFrame(); peak = Math.max(peak, core.audioPeak()); }
        assert.ok(peak > 1000, 'CD-DA is audible after selecting its sound test');
        const state = core.saveState();
        const ram = core.memory(2);
        press(5);
        assert.notDeepEqual(core.memory(2), ram);
        core.loadState(state);
        assert.deepEqual(core.memory(2), ram, 'state restores game RAM');
        const bram = core.memory(0);
        if (artifact.endsWith('_1.js')) {
            assert.equal(bram.length, 0, 'build 1 does not expose internal BRAM');
        } else {
            assert.equal(bram.length, 8192);
            assert.match(Buffer.from(bram.subarray(-32)).toString('ascii'), /SEGA/);
            bram.set([82, 69, 66, 73, 84, 67, 68, 2], 128);
            core.writeMemory(0, bram);
            assert.deepEqual(core.memory(0), bram);
            const relaunched = await launch(disc, bram);
            try {
                for (let i = 0; i < 1800; i++) relaunched.runFrame();
                assert.deepEqual(relaunched.memory(0), bram, 'formatted BRAM survives relaunch and BIOS/game reads');
            } finally { relaunched.call('recore_deinit'); }
        }
        console.log(`${disc}: CD-DA peak ${peak}, state ${state.length}, BRAM ${bram.length}: passed`);
    } finally { core.call('recore_deinit'); }
}
