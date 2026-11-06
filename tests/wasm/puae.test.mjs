/*
 * Headless test of puae_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated boot-block floppy from tests/fixtures/amiga-test-content.mjs on PUAE's
 * built-in AROS Kickstart (no Kickstart file is committed), with production's core options
 * (rebit-client buildRetroarchCoreConfig('puae')).
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { AMIGA_COLOR, AMIGA_KEY_A, amigaLha, amigaTestAdf, findAmigaStatus, readAmigaStatus } from '../fixtures/amiga-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/puae_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const JOYPAD_UP = 4;
const RETROK_a = 97;
const RECORE_MOUSE_LEFT = 1;
const RECORE_CAP_DISK_CONTROL = 1n << 3n;

/** rebit-client's buildRetroarchCoreConfig('puae') (the last three are forced for saves). */
const PRODUCTION_OPTIONS = {
    puae_model: 'auto',
    puae_cpu_compatibility: 'normal',
    puae_gfx_resolution: 'lores',
    puae_gfx_linemode: 'single',
    puae_autoloadfastforward: 'disabled',
    puae_mapper_start: 'SWITCH_JOYMOUSE',
    puae_floppy_write_redirect: 'enabled',
    puae_use_whdload: 'files',
    puae_use_whdload_nowritecache: 'enabled',
};

async function boot(files, contentPath) {
    const core = await loadArtifact(artifact);
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) assert.equal(core.option(key, value), 0, key);
    assert.equal(core.call('recore_init'), 0);
    for (const [file, bytes] of Object.entries(files)) core.writeFile(file, bytes);
    assert.equal(core.needsFile(contentPath), true, 'PUAE reads content from the file system');
    core.loadPath(contentPath);
    return core;
}

function status(core) {
    const ram = core.memory(RETRO_MEMORY_SYSTEM_RAM);
    const offset = findAmigaStatus(ram);
    return offset < 0 ? null : readAmigaStatus(ram, offset);
}

function run(core, frames, input = () => {}) {
    let peak = 0;
    for (let frame = 0; frame < frames; frame += 1) {
        input(frame);
        core.runFrame();
        peak = Math.max(peak, core.audioPeak());
    }
    return peak;
}

/** AROS boots the floppy's boot block in about 10 s; then the program counts frames. */
function runUntilProgram(core, limit = 1500) {
    for (let frame = 0; frame < limit; frame += 50) {
        run(core, 50);
        const now = status(core);
        if (now && now.frames > 10) return now;
    }
    return null;
}

function centre(core) {
    const frame = core.frame();
    return core.pixel(frame, frame.width >> 1, frame.height >> 1);
}

test('PUAE boots the generated floppy on AROS: picture, sound, the boot block read its disk', { skip }, async () => {
    const core = await boot({ '/content/Rebit Test.adf': amigaTestAdf({ bootCount: 41 }) }, '/content/Rebit Test.adf');
    const info = core.info();
    assert.equal(info.emulatorCore, 'puae');
    assert.equal(info.libraryVersion, '5.3.1 6536174', 'the production build reports PUAE 5.3.1 at 6536174');
    assert.equal(info.raConsoleId, 35);
    assert.equal(info.keyboard, true);
    assert.ok(BigInt(core.call('recore_capabilities')) & RECORE_CAP_DISK_CONTROL);
    const started = runUntilProgram(core);
    assert.ok(started, 'the boot block program runs');
    assert.equal(started.bootCount, 41, 'it read sector 2 of the disk through trackdisk');
    assert.equal(started.color, AMIGA_COLOR.idle);
    assert.deepEqual(centre(core), [0, 0, 255], 'a blue background (COLOR00 $00F)');
    const av = core.av();
    assert.equal(av.fps, 50);
    assert.equal(av.sampleRate, 44100);
    const peak = run(core, 50);
    assert.ok(peak > 1000, `Paula sound (peak ${peak})`);
    core.call('recore_deinit');
});

test('PUAE input: joystick in port 2, the mouse in port 1, the keyboard', { skip }, async () => {
    const core = await boot({ '/content/test.adf': amigaTestAdf() }, '/content/test.adf');
    assert.ok(runUntilProgram(core));
    core.setButtons(0, 1 << JOYPAD_B);
    run(core, 3);
    assert.equal(status(core).ciaa & 0x80, 0, 'RetroPad B is fire on port 2');
    assert.equal(status(core).color, AMIGA_COLOR.fire);
    core.setButtons(0, 1 << JOYPAD_UP);
    run(core, 3);
    assert.equal(status(core).color, AMIGA_COLOR.up, 'up on port 2');
    core.setButtons(0, 0);
    run(core, 3);
    assert.equal(status(core).color, AMIGA_COLOR.idle);

    const before = status(core).joy0dat;
    core.setMouse(0, { dx: 10, dy: 5 });
    run(core, 1);
    core.setMouse(0, {});
    run(core, 3);
    const after = status(core).joy0dat;
    assert.equal(((after & 0xff) - (before & 0xff) + 256) % 256, 10, 'the mouse moved 10 counts right');
    assert.equal(((after >> 8) - (before >> 8) + 256) % 256, 5, 'and 5 counts down');
    core.setMouse(0, { buttons: RECORE_MOUSE_LEFT });
    run(core, 3);
    assert.equal(status(core).ciaa & 0x40, 0, 'the left mouse button');
    assert.equal(status(core).color, AMIGA_COLOR.leftMouse);
    core.setMouse(0, {});
    run(core, 3);

    core.key(true, RETROK_a);
    run(core, 5);
    assert.equal(status(core).key, AMIGA_KEY_A, 'A reaches the Amiga keyboard');
    assert.equal(status(core).color, AMIGA_COLOR.keyA);
    core.key(false, RETROK_a);
    run(core, 5);
    assert.equal(status(core).key, AMIGA_KEY_A | 0x80, 'and is released');
    core.call('recore_deinit');
});

test('PUAE floppy saves: the redirected disk lands in /saves, flushes, and restores at the next boot', { skip }, async () => {
    const disk = amigaTestAdf({ bootCount: 7 });
    const first = await boot({ '/content/test.adf': disk }, '/content/test.adf');
    assert.equal(runUntilProgram(first).bootCount, 7);
    assert.equal(first.call('recore_saves_flush'), 0);
    const saves = first.files('/saves');
    assert.deepEqual([...saves.keys()], ['test_save.adf'], 'production layout: <disk>_save.adf in the save directory');
    assert.equal(Buffer.from(saves.get('test_save.adf').subarray(0, 8)).toString('latin1'), 'UAE-1ADF');
    first.call('recore_deinit');

    // a fresh console with the save restored before loading, as the client restores a bundle
    const second = await boot({ '/content/test.adf': disk, '/saves/test_save.adf': saves.get('test_save.adf') }, '/content/test.adf');
    assert.equal(runUntilProgram(second).bootCount, 8, 'the disk write from the first session is back');
    second.call('recore_deinit');

    const fresh = await boot({ '/content/test.adf': disk }, '/content/test.adf');
    assert.equal(runUntilProgram(fresh).bootCount, 7, 'without the save the disk is as shipped');
    fresh.call('recore_deinit');
});

test('PUAE states restore the machine; replays from a state are deterministic; slots', { skip }, async () => {
    const core = await boot({ '/content/test.adf': amigaTestAdf() }, '/content/test.adf');
    assert.ok(runUntilProgram(core));
    const state = core.saveState();
    assert.equal(Buffer.from(state.subarray(0, 4)).toString('latin1'), 'ASF ', 'a UAE state file (IFF ASF)');
    const frames = status(core).frames;
    run(core, 100);
    assert.ok(status(core).frames > frames + 90);
    core.loadState(state);
    assert.ok(status(core).frames - frames <= 1, 'the frame counter comes back with the state');
    run(core, 3);
    assert.equal(status(core).color, AMIGA_COLOR.idle);

    // the same inputs from the same state, with the same frontend clock, give the same machine
    const realNow = performance.now;
    let clock = 0;
    performance.now = () => clock;
    const replay = () => {
        clock = 1e6;
        core.loadState(state);
        run(core, 200, (frame) => {
            clock += 20;
            core.setButtons(0, frame % 40 < 6 ? 1 << JOYPAD_B : 0);
            if (frame === 50) core.key(true, RETROK_a);
            if (frame === 60) core.key(false, RETROK_a);
            core.setMouse(0, frame === 80 ? { dx: 3, dy: -2 } : {});
        });
        core.setButtons(0, 0);
        return core.stateHash(3n);
    };
    try {
        const first = replay();
        assert.equal(replay(), first);
    } finally {
        performance.now = realNow;
    }

    assert.equal(core.call('recore_slots_configure', 2), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSlot = status(core).frames;
    run(core, 30);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.ok(status(core).frames - atSlot <= 1, 'a rollback slot restores the machine');
    core.call('recore_deinit');
});

test('PUAE disk control: an M3U disk set, swapped as the console does, boots the other disk', { skip }, async () => {
    const files = {
        '/content/Disk 1.adf': amigaTestAdf({ bootCount: 100 }),
        '/content/Disk 2.adf': amigaTestAdf({ bootCount: 200 }),
        '/content/game.m3u': new TextEncoder().encode('Disk 1.adf\nDisk 2.adf\n'),
    };
    const core = await boot(files, '/content/game.m3u');
    assert.equal(runUntilProgram(core).bootCount, 100, 'boots the first disk');
    assert.equal(core.call('recore_disk_count'), 2);
    assert.equal(core.call('recore_disk_index'), 0);
    assert.deepEqual([0, 1].map((index) => core.text(core.call('recore_disk_label', index))), ['Disk 1', 'Disk 2']);
    assert.equal(core.call('recore_disk_eject', 1), 0);
    assert.equal(core.call('recore_disk_set_index', 1), 0);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    run(core, 10);
    assert.equal(core.call('recore_disk_index'), 1);
    core.call('recore_reset');
    // after a reset the drive holds disk 2, whose boot block reads its own count
    let now = null;
    for (let frame = 0; frame < 1500 && !(now && now.bootCount === 200 && now.frames > 10); frame += 50) {
        run(core, 50);
        now = status(core);
    }
    assert.equal(now?.bootCount, 200, 'disk 2 is in DF0');
    core.call('recore_deinit');
});

test('PUAE WHDLoad files mode: the helper tree and WHDSaves live in /saves, where saves restore', { skip }, async () => {
    const install = amigaLha({ 'RebitTest/RebitTest.slave': new Uint8Array(64), 'RebitTest/data/level1': new Uint8Array(100) });
    const core = await boot(
        { '/content/RebitTest.lha': install, '/saves/WHDSaves/RebitTest/highscore': new TextEncoder().encode('restored') },
        '/content/RebitTest.lha',
    );
    run(core, 100);
    assert.equal(core.call('recore_saves_flush'), 0);
    const files = core.files('/saves');
    // the same layout as production's saves/PUAE: generated helpers (never packed) and the save volume
    for (const helper of ['WHDLoad/C/WHDLoad', 'WHDLoad/S/Startup-Sequence', 'WHDLoad/S/WHDLoad.prefs']) {
        assert.ok(files.has(helper), helper);
    }
    assert.equal(new TextDecoder().decode(files.get('WHDSaves/RebitTest/highscore')), 'restored', 'a restored WHDLoad save stays in place');
    assert.match(new TextDecoder().decode(files.get('WHDLoad/S/WHDLoad.prefs')), /SavePath=WHDSaves:/);
    // no recore_deinit: with a WHDLoad hard drive mounted, PUAE's retro_deinit (leave_program) waits
    // forever (it never returns; seen with any WHDLoad install, likely its file system thread, which a
    // build without threads never starts)
    // (the host terminates the Worker after half a second instead)
});
