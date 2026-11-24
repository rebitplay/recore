/* Neo Geo CD on fbneo_neogeo (the neocdz driver; it exposes no system RAM, so the checks use the
 * picture, the memory card and state hashes). The disc is author-released homebrew kept outside
 * the repo: Artemio Urbina's 240p Test Suite for Neo Geo CD (GPL-3.0), its cue/ISO/WAV compressed to
 * a CHD the way the app's upload does (chdman createcd), and the CDZ BIOS as FBNeo wants it:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/fbneo-neocd.test.mjs
 * with neocd/240pTestSuite.chd and neocd/neocdz.zip (neocd.bin, CRC df9de490, and 000-lo.lo).
 * FBNeo takes a CD game from a parent folder named neocd.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadArtifact } from './harness.mjs';

const recipe = JSON.parse(readFileSync(fileURLToPath(new URL('../../recipes/fbneo_neogeo.json', import.meta.url)), 'utf8'));
const artifact = fileURLToPath(new URL(`../../build/out/fbneo_neogeo_recore_${recipe.build}.js`, import.meta.url));
const fixture = (name) => process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'neocd', name);
const skip = !existsSync(artifact) || !['240pTestSuite.chd', 'neocdz.zip'].every((name) => fixture(name) && existsSync(fixture(name)));
const SAVE_RAM = 0;
const JOYPAD = { B: 0, START: 3, DOWN: 5, A: 8 };
const GAME = '/content/neocd/240pTestSuite.chd';
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};
const press = (core, button) => {
    frames(core, 6, 1 << button);
    frames(core, 60);
};

async function boot(t, save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.needsFile(GAME), true, 'FBNeo reads the disc from the file system');
    core.writeFile('/system/neocdz.zip', readFileSync(fixture('neocdz.zip')));
    core.writeFile(GAME, readFileSync(fixture('240pTestSuite.chd')));
    core.loadPath(GAME);
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

function colours(core) {
    const frame = core.frame();
    const seen = new Set();
    for (let y = 0; y < frame.height; y += 4) for (let x = 0; x < frame.width; x += 4) seen.add(core.pixel(frame, x, y).join());
    return seen.size;
}

// the CDZ BIOS's logo and the disc's first reads take about 20 s
const BOOT_FRAMES = 1200;

test('neocd boots the disc through the CDZ BIOS: driver, picture, input', { skip }, async (t) => {
    const core = await boot(t);
    const log = core.drainEvents().map((event) => event.text).join('\n');
    assert.match(log, /Initialized driver for neocdz/, log.slice(-2000));
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight], [320, 224]);
    assert.ok(Math.abs(av.fps - 59.59) < 0.05, `fps ${av.fps}`);
    frames(core, BOOT_FRAMES);
    assert.ok(colours(core) > 10, 'the title screen');
    const picture = () => {
        const frame = core.frame();
        return Array.from({ length: 64 }, (_, i) => core.pixel(frame, (i * 37) % frame.width, (i * 53) % frame.height).join()).join();
    };
    const title = picture();
    press(core, JOYPAD.START);
    assert.notEqual(picture(), title, 'Start reaches the game (its help screen)');
});

test('neocd: the memory card is SAVE_RAM and survives a fresh boot', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, 10);
    const card = core.memory(SAVE_RAM);
    assert.equal(card.length, 0x4000, 'the 16 KiB built-in memory card (Recore patch)');
    card.set([0x52, 0x45, 0x42, 0x49, 0x54], 0x100);
    core.call('recore_unload');
    const fresh = await boot(t, card);
    frames(fresh, 120);
    assert.deepEqual([...fresh.memory(SAVE_RAM).slice(0x100, 0x105)], [0x52, 0x45, 0x42, 0x49, 0x54]);
});

test('neocd: states load, and two consoles continue identically from one', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    const state = core.saveState();
    const earlier = core.stateHash();
    press(core, JOYPAD.START);
    assert.notEqual(core.stateHash(), earlier);
    core.loadState(state);
    const fresh = await boot(t);
    fresh.loadState(state);
    frames(core, 120);
    frames(fresh, 120);
    assert.equal(fresh.stateHash(), core.stateHash(), 'deterministic after a shared state');
});

test('neocd: CD audio plays from the disc (the suite’s CDDA sound test)', { skip }, async (t) => {
    const core = await boot(t);
    frames(core, BOOT_FRAMES);
    // main menu (Start), Audio Tests (two down), its first entry the YM2610 & CDDA Sound Test (A twice)
    press(core, JOYPAD.START);
    press(core, JOYPAD.DOWN);
    press(core, JOYPAD.DOWN);
    press(core, JOYPAD.B);
    press(core, JOYPAD.B);
    // its sixth row is CDDA Play: a track of music, not a short sample
    for (let k = 0; k < 5; k++) press(core, JOYPAD.DOWN);
    press(core, JOYPAD.B);
    const windows = [];
    for (let w = 0; w < 6; w++) {
        let peak = 0;
        for (let i = 0; i < 60; i++) {
            core.runFrame();
            peak = Math.max(peak, core.audioPeak());
        }
        windows.push(peak);
    }
    assert.ok(windows.every((peak) => peak > 1000), `audio over 6 s: ${windows}`);
});
