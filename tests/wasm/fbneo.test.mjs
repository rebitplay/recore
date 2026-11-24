/* FinalBurn Neo subsets. The smoke tests need no ROMs: FBNeo names a known set's missing files.
 * The gameplay test uses author-released homebrew kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/fbneo.test.mjs
 * with fbneo/doubled1.zip (Double Dragon One, OzzyOuzo, free on itch.io) and fbneo/neogeo.zip.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const build = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../recipes/${name}.json`, import.meta.url)), 'utf8')).build;
const artifact = (name) => fileURLToPath(new URL(`../../build/out/${name}_recore_${build(name)}.js`, import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'fbneo', name);
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, typeof buttons === 'function' ? buttons(i) : buttons);
        core.runFrame();
    }
};

async function boot(t, core, set, files) {
    const instance = await loadArtifact(artifact(core));
    t.after(() => instance.call('recore_deinit'));
    assert.equal(instance.call('recore_init'), 0);
    // Arcade sets are zips FBNeo reads by path; the file name is the set name.
    assert.equal(instance.needsFile(`/content/${set}.zip`), true);
    for (const [name, bytes] of Object.entries(files)) instance.writeFile(name, bytes);
    instance.loadPath(`/content/${set}.zip`);
    return instance;
}

for (const [core, set, label] of [
    ['fbneo_cps12', 'sf2', 'Street Fighter II'],
    ['fbneo_cps12', 'ssf2t', 'Super Street Fighter II Turbo'],
    ['fbneo_neogeo', 'mslug', 'Metal Slug'],
]) {
    test(`${core} knows ${label} and names its missing files`, { skip: !existsSync(artifact(core)) }, async (t) => {
        // An empty zip: end-of-central-directory record only.
        const empty = Uint8Array.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
        const instance = await boot(t, core, set, { [`/content/${set}.zip`]: empty });
        assert.match(instance.info().libraryName, /^FinalBurn Neo/);
        frames(instance, 2);
        const log = instance.drainEvents().map((event) => event.text).join('\n');
        assert.match(log, new RegExp(`Romset name: ${set}\\b`), log);
        assert.match(log, /P1 Coin/, log);
        assert.ok(instance.frame().width > 0);
    });
}

const game = fixture('doubled1.zip');
const bios = fixture('neogeo.zip');
const skipGame = !existsSync(artifact('fbneo_neogeo')) || !game || !existsSync(game) || !bios || !existsSync(bios);

test('fbneo_neogeo plays Double Dragon One with the BIOS from the system folder', { skip: skipGame }, async (t) => {
    const core = await boot(t, 'fbneo_neogeo', 'doubled1', {
        '/content/doubled1.zip': readFileSync(game),
        '/system/neogeo.zip': readFileSync(bios),
    });
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [320, 224]);
    assert.ok(Math.abs(av.fps - 59.18) < 0.01);
    frames(core, 600);
    assert.deepEqual([core.frame().width, core.frame().height], [320, 224]);

    // Neo Geo work RAM is system RAM: a coin (Select) changes the credit count the game keeps there.
    const before = core.memory(2);
    assert.equal(before.length, 65536);
    for (let i = 0; i < 3; i++) frames(core, 40, (frame) => (frame < 10 ? 1 << 2 : 0));
    assert.notDeepEqual(core.memory(2), before);
    frames(core, 250, (frame) => (frame < 10 ? 1 << 3 : 0));
    frames(core, 250, (frame) => (frame < 10 ? 1 << 3 : 0));
    frames(core, 300, (frame) => (frame % 16 < 8 ? 1 << 0 : 0) | (1 << 7));
    core.call('recore_audio_clear');
    frames(core, 30);
    assert.ok(core.audioPeak(8192 * 4) > 1000, 'the game plays sound');

    const state = core.saveState();
    const ram = core.memory(2);
    frames(core, 120, (i) => (i % 16 < 8 ? 1 << 3 : 0));
    core.loadState(state);
    assert.deepEqual(core.memory(2), ram);
});

test('fbneo_neogeo identical inputs from a shared state produce identical hashes', { skip: skipGame }, async (t) => {
    const files = { '/content/doubled1.zip': readFileSync(game), '/system/neogeo.zip': readFileSync(bios) };
    const a = await boot(t, 'fbneo_neogeo', 'doubled1', files);
    const b = await boot(t, 'fbneo_neogeo', 'doubled1', files);
    frames(a, 300);
    b.loadState(a.saveState());
    for (let i = 0; i < 240; i++) {
        const buttons = (i % 30 < 4 ? 1 << 2 : 0) | (i % 50 < 6 ? 1 << 3 : 0) | (i % 9 < 4 ? 1 << 0 : 0);
        for (const core of [a, b]) {
            core.setButtons(0, buttons);
            core.runFrame();
        }
    }
    assert.equal(a.stateHash(), b.stateHash());
});
