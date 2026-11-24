/*
 * Famicom Disk System on fceumm_recore_<build>, with the generated test disk
 * (tests/fixtures/fds-test-disk.mjs) and the FDS BIOS, which is not in the repo:
 * REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/fceumm-fds.test.mjs   (fds/disksys.rom)
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { fdsTestDisk, FDS_TEST_SAVED_BYTE } from '../fixtures/fds-test-disk.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/fceumm.json'), 'utf8'));
const artifact = path.join(root, `build/out/fceumm_recore_${recipe.build}.js`);
const biosPath = process.env.REBIT_FIXTURES && path.join(process.env.REBIT_FIXTURES, 'fds', 'disksys.rom');
const skip = !existsSync(artifact) || !biosPath || !existsSync(biosPath);
const SAVE_RAM = 0;
const SYSTEM_RAM = 2;
const JOYPAD = { A: 8, L: 10, R: 11 };
const bios = () => new Uint8Array(readFileSync(biosPath));
const frames = (core, count, buttons = 0) => {
    for (let i = 0; i < count; i++) {
        core.setButtons(0, buttons);
        core.runFrame();
    }
};

async function boot(t, disk, save) {
    const core = await loadArtifact(artifact);
    t.after(() => core.call('recore_deinit'));
    assert.equal(core.call('recore_init'), 0);
    core.writeFile('/system/disksys.rom', bios());
    assert.equal(core.needsFile('/content/game.fds'), false, 'disks load from memory');
    core.loadContent('/content/game.fds', disk);
    if (save) core.writeMemory(SAVE_RAM, save);
    return core;
}

// the BIOS's own boot (the Nintendo logo, then the disk read) takes a few seconds
const BOOT_FRAMES = 600;

test('fds boots the test disk through the BIOS: picture, sound, input', { skip }, async (t) => {
    const { disk } = fdsTestDisk(bios());
    const core = await boot(t, disk);
    const info = core.info();
    assert.match(info.validExtensions, /fds/);
    let peak = 0;
    for (let i = 0; i < BOOT_FRAMES; i++) {
        core.runFrame();
        if (i > BOOT_FRAMES - 60) peak = Math.max(peak, core.audioPeak());
    }
    const ram = core.memory(SYSTEM_RAM);
    assert.ok(ram[0] > 0, 'the program runs (its NMI counter moves)');
    assert.equal(ram[2], FDS_TEST_SAVED_BYTE, 'the program read its byte from the disk');
    const frame = core.frame();
    const [r, g, b] = core.pixel(frame, 128, 120);
    assert.ok(b > 200 && g > 120 && r < 140, `light blue backdrop, got ${[r, g, b]}`);
    assert.ok(peak > 1000, `audio peak ${peak}`);
    frames(core, 3, 1 << JOYPAD.A);
    assert.equal(core.memory(SYSTEM_RAM)[1], 1, 'A reaches the game');
    frames(core, 3);
    assert.equal(core.memory(SYSTEM_RAM)[1], 0);
});

test('fds: R ejects and inserts the disk, which the drive reports', { skip }, async (t) => {
    const { disk } = fdsTestDisk(bios());
    const core = await boot(t, disk);
    frames(core, BOOT_FRAMES);
    assert.equal(core.memory(SYSTEM_RAM)[3] & 1, 0, 'disk in');
    frames(core, 2, 1 << JOYPAD.R);
    frames(core, 10);
    assert.equal(core.memory(SYSTEM_RAM)[3] & 1, 1, 'disk out after R');
    frames(core, 2, 1 << JOYPAD.R);
    frames(core, 10);
    assert.equal(core.memory(SYSTEM_RAM)[3] & 1, 0, 'disk back in after R');
});

test('fds: the disk is SAVE_RAM, and a saved disk restores before boot', { skip }, async (t) => {
    const { disk, savedOffset } = fdsTestDisk(bios());
    const core = await boot(t, disk);
    frames(core, 10);
    const save = core.memory(SAVE_RAM);
    assert.ok(save.length >= 65500, `SAVE_RAM is the disk (${save.length} bytes)`);
    assert.equal(save[savedOffset], FDS_TEST_SAVED_BYTE, 'the side data, without the fwNES header');
    save[savedOffset] = 0x33; // the game "saved" to its disk
    core.call('recore_unload');
    const fresh = await boot(t, disk, save);
    frames(fresh, BOOT_FRAMES);
    assert.equal(fresh.memory(SYSTEM_RAM)[2], 0x33, 'the program read the saved disk');
});

// Known quirk: fceumm keeps two counters of the FDS sound chip (fdso.count and the render position
// FBC) out of its state, so after a state load the FDS audio's clock divider ("CLOC") drifts from a
// run that never stopped. The game (RAM, disk) continues identically; only the state hash differs,
// which keeps FDS out of lockstep and rollback.
test('fds: states restore, and the game continues identically', { skip }, async (t) => {
    const { disk } = fdsTestDisk(bios());
    const core = await boot(t, disk);
    frames(core, BOOT_FRAMES);
    const state = core.saveState();
    const earlier = core.memory(SYSTEM_RAM);
    frames(core, 30);
    core.loadState(state);
    assert.deepEqual(core.memory(SYSTEM_RAM), earlier);
    const fresh = await boot(t, disk);
    fresh.loadState(state);
    frames(core, 60);
    frames(fresh, 60);
    assert.deepEqual(fresh.memory(SYSTEM_RAM), core.memory(SYSTEM_RAM));
    assert.deepEqual(fresh.memory(SAVE_RAM), core.memory(SAVE_RAM));
});
