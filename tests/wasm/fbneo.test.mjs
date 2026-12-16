/* FinalBurn Neo subsets. The smoke tests need no ROMs: FBNeo names a known set's missing files.
 * The gameplay test uses author-released homebrew kept outside the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/fbneo.test.mjs
 * with fbneo/doubled1.zip (Double Dragon One, OzzyOuzo, free on itch.io) and fbneo/neogeo.zip, and
 * arcade-free/gridlee.zip and robby.zip (Gridlee and Robby Roto, free for non-commercial use from
 * https://www.mamedev.org/roms/ with their rights holders' permission).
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
    ['fbneo_sega', 'goldnaxe', 'Golden Axe'],
    ['fbneo_sega', 'outrun', 'Out Run'],
    ['fbneo_konami', 'tmnt', 'Teenage Mutant Ninja Turtles'],
    ['fbneo_konami', 'simpsons', 'The Simpsons'],
    ['fbneo_taito', 'bublbobl', 'Bubble Bobble'],
    ['fbneo_taito', 'pbobble2', 'Puzzle Bobble 2'],
    ['fbneo_shmup', 'ddonpach', 'DoDonPachi'],
    ['fbneo_shmup', 'batsugun', 'Batsugun'],
    ['fbneo_pre90s', 'pacman', 'Pac-Man'],
    ['fbneo_pre90s', 'galaga', 'Galaga'],
    ['fbneo_misc', 'rtype', 'R-Type'],
    ['fbneo_misc', 'mk', 'Mortal Kombat'],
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

const freeRom = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'arcade-free', name);

for (const [set, label] of [['gridlee', 'Gridlee'], ['robby', 'Robby Roto']]) {
    const zip = freeRom(`${set}.zip`);
    const skipFree = !existsSync(artifact('fbneo_pre90s')) || !zip || !existsSync(zip);

    test(`fbneo_pre90s plays ${label}: picture, coin and start, sound, states, determinism`, { skip: skipFree }, async (t) => {
        const files = { [`/content/${set}.zip`]: readFileSync(zip) };
        const core = await boot(t, 'fbneo_pre90s', set, files);
        frames(core, 300);
        const { width, height } = core.frame();
        assert.ok(width > 0 && height > 0);
        let lit = 0;
        for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
            const [r, g, b] = core.pixel(core.frame(), x, y);
            if (r + g + b > 60) lit++;
        }
        assert.ok(lit > 100, `the attract screen draws (${lit})`);
        // coin (Select), then start (Start)
        const before = core.memory(2);
        frames(core, 30, (frame) => (frame < 8 ? 1 << 2 : 0));
        frames(core, 60, (frame) => (frame < 8 ? 1 << 3 : 0));
        frames(core, 240, (frame) => (frame % 20 < 10 ? 1 << 8 : 1 << 6));
        if (before) assert.notDeepEqual(core.memory(2), before, 'the game reacts to the coin and start');
        // Gridlee stays silent until the game is under way: play on for a while
        let peak = 0;
        for (let i = 0; i < 1500; i++) {
            frames(core, 1, (i % 20 < 10 ? 1 << 8 : 0) | (i % 60 < 30 ? 1 << 6 : 1 << 7) | (i % 90 < 10 ? 1 << 3 : 0));
            peak = Math.max(peak, core.audioPeak(8192));
        }
        assert.ok(peak > 500, `the game plays sound (${peak})`);
        // Two consoles that load the same state stay in step. (Robby Roto's Astrocade driver keeps a
        // little state outside the save, so the console that saved it can drift from them: a known
        // FBNeo quirk; arcade rooms are streamed, so only the loaders have to agree.)
        const state = core.saveState();
        const [one, two] = [await boot(t, 'fbneo_pre90s', set, files), await boot(t, 'fbneo_pre90s', set, files)];
        frames(one, 5);
        frames(two, 9);
        one.loadState(state);
        two.loadState(state);
        for (let i = 0; i < 180; i++) {
            const buttons = (i % 11 < 5 ? 1 << 8 : 0) | (i % 23 < 9 ? 1 << 6 : 1 << 7);
            frames(one, 1, buttons);
            frames(two, 1, buttons);
        }
        assert.equal(one.stateHash(), two.stateHash());
    });
}

// Rollback rooms (Retro Rollback) save a slot every frame and load one to replay corrected inputs: the
// console that rolls back over mispredicted inputs, coin included, must land on the same state as one
// that never did. Gridlee and Robby Roto render through FBNeo's Stream re-sampler, whose position the
// rollback-state patch keeps in states.
for (const [set, label] of [['gridlee', 'Gridlee'], ['robby', 'Robby Roto']]) {
    const zip = freeRom(`${set}.zip`);
    const skipFree = !existsSync(artifact('fbneo_pre90s')) || !zip || !existsSync(zip);

    test(`fbneo_pre90s ${label}: a console that rolls back stays identical to one that does not`, { skip: skipFree }, async (t) => {
        const files = { [`/content/${set}.zip`]: readFileSync(zip) };
        const host = await boot(t, 'fbneo_pre90s', set, files);
        const coin = (i) => (i % 300 < 6 ? 1 << 2 : i % 300 > 100 && i % 300 < 106 ? 1 << 3 : 0);
        frames(host, 600, coin);
        const guest = await boot(t, 'fbneo_pre90s', set, files);
        guest.loadState(host.saveState());
        for (const core of [host, guest]) assert.equal(core.call('recore_slots_configure', 8), 0);
        const real = (i) => coin(i) | (i % 20 < 10 ? 1 << 8 : 0) | (i % 60 < 30 ? 1 << 6 : 1 << 7);
        for (let i = 0; i < 1500; i++) {
            for (const core of [host, guest]) assert.equal(core.call('recore_slot_save', i % 8), 0);
            if (i % 7 === 0) {
                // mispredicted: the opposite buttons, a coin where there is none
                for (let ahead = 0; ahead <= i % 5; ahead++) frames(guest, 1, (real(i + ahead) ^ 0x1f4) & 0xfff);
                assert.equal(guest.call('recore_slot_load', i % 8), 0);
            }
            frames(host, 1, real(i));
            frames(guest, 1, real(i));
            if (i % 30 === 29) assert.equal(guest.stateHash(), host.stateHash(), `frame ${i + 1}`);
        }
    });
}
