/*
 * Headless test of dosbox_pure_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 *
 * The artifact is threaded (worker-mt): DOSBox Pure runs DOS on a pthread of its own, here a Node
 * worker thread from the module's pool. The committed content is the generated test game
 * (tests/fixtures/dos-test-content.mjs): a ZIP with RECORE.COM, which DOSBox Pure mounts as C: and
 * starts by itself (the only program in it). Real games and production states are checked by
 * tests/local/dosbox-real.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DOS_COLORS, DOS_TEST_PROGRAM, DOS_TEST_SAVE_TEXT, dosTestProgram, dosTestZip, storedZip } from '../fixtures/dos-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/dosbox_pure_recore_1.js');
const skip = !existsSync(artifact);

const CAP_THREADS = 1n << 6n;
const CAP_KEYBOARD = 1n << 4n;
const CAP_SERIALIZE = 1n << 0n;
const RETROK = { a: 97, s: 115 };
const PORT_BYTES = 44;
const GAME = '/content/RECORETEST.zip';
const SAVE = '/saves/RECORETEST.pure.zip';

/** The console's options for DOSBox Pure (use-emulator.ts buildRetroarchCoreConfig). */
const PRODUCTION_OPTIONS = { dosbox_pure_force60fps: 'true' };

async function dosbox({ save = null, zip = dosTestZip() } = {}) {
    const core = await loadArtifact(artifact);
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) {
        assert.equal(core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v))), 0);
    }
    assert.equal(core.call('recore_init'), 0);
    if (save) core.writeFile(SAVE, save);
    core.writeFile(GAME, zip);
    assert.equal(core.needsFile(GAME), true, 'DOSBox Pure mounts the ZIP from the file system');
    core.loadPath(GAME);
    const view = () => new DataView(core.module.HEAPU8.buffer);
    const port = () => core.call('recore_input_block');
    return {
        ...core,
        /** Frames with a moment between them: DOS runs on its own thread while the host waits for vsync. */
        async frames(count) {
            let peak = 0;
            for (let i = 0; i < count; i += 1) {
                core.runFrame();
                peak = Math.max(peak, core.audioPeak());
                await new Promise((resolve) => setTimeout(resolve, 1));
            }
            return peak;
        },
        async key(keycode) {
            assert.equal(core.call('recore_key_event', 1, keycode, keycode, 0), 0);
            await this.frames(3);
            assert.equal(core.call('recore_key_event', 0, keycode, keycode, 0), 0);
        },
        mouse({ buttons = 0, dx = 0, dy = 0 }) {
            const base = port();
            view().setUint16(base + 26, buttons, true);
            view().setInt16(base + 28, dx, true);
            view().setInt16(base + 30, dy, true);
        },
        color() {
            const frame = core.frame();
            assert.equal(frame.width, 320);
            assert.equal(frame.height, 200);
            const corners = [core.pixel(frame, 2, 2), core.pixel(frame, 317, 197), core.pixel(frame, 160, 100)];
            for (const pixel of corners.slice(1)) assert.deepEqual(pixel, corners[0], 'the program fills the whole screen');
            const name = Object.entries(DOS_COLORS).find(([, color]) => color.rgb.every((value, index) => value === corners[0][index]));
            return name ? name[0] : `rgb(${corners[0].join(',')})`;
        },
        saveFile: () => (core.module.FS.analyzePath(SAVE).exists ? core.module.FS.readFile(SAVE).slice() : null),
        log: () => core.drainEvents().map((event) => event.text),
    };
}

/**
 * Runs frames until DOSBox Pure has written its save (it schedules the write about a second of DOS
 * time after a change, and writes it from the DOS thread in several calls, so the file is complete
 * once its ZIP end record is there).
 */
async function untilSaved(core, frames = 600) {
    for (let i = 0; i < frames; i += 1) {
        await core.frames(1);
        const save = core.saveFile();
        if (save && Buffer.from(save).lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) >= 0) return save;
    }
    return null;
}

/** The files in a stored ZIP (DOSBox Pure writes its save uncompressed or deflated; names are enough here). */
function zipNames(bytes) {
    const names = [];
    const buffer = Buffer.from(bytes);
    for (let offset = buffer.indexOf('PK\x01\x02', 0, 'latin1'); offset >= 0; offset = buffer.indexOf('PK\x01\x02', offset + 4, 'latin1')) {
        const length = buffer.readUInt16LE(offset + 28);
        names.push(buffer.subarray(offset + 46, offset + 46 + length).toString('latin1'));
    }
    return names;
}

test('dosbox_pure_recore_1 describes itself: threaded, keyboard, the production core', { skip }, async () => {
    const core = await dosbox();
    const info = core.info();
    assert.equal(info.emulatorCore, 'dosbox_pure');
    assert.equal(info.libraryName, 'DOSBox-pure');
    assert.equal(info.libraryVersion, '1.0-preview4', 'the version production reports (dosbox_pure_ver.h at dac2dda)');
    assert.equal(info.needFullpath, true);
    assert.equal(info.raConsoleId, 26);
    await core.frames(30);
    const capabilities = core.call('recore_capabilities');
    assert.ok(capabilities & CAP_THREADS, 'worker-mt artifact');
    assert.ok(capabilities & CAP_KEYBOARD, 'DOSBox Pure takes the keyboard');
    assert.ok(capabilities & CAP_SERIALIZE);
    assert.equal(
        core.options().options.find((option) => option.key === 'dosbox_pure_force60fps')?.value,
        'true',
        'production option set before retro_init',
    );
});

test('dosbox_pure_recore_1 runs the test game: picture, sound, keyboard, mouse', { skip }, async () => {
    const core = await dosbox();
    await core.frames(120);
    assert.equal(core.color(), 'red', 'RECORE.COM started by itself and filled the screen');
    assert.ok((await core.frames(30)) > 1000, 'the PC speaker square wave reaches the audio output');
    const av = core.av();
    assert.equal(av.fps, 60, 'dosbox_pure_force60fps');

    await core.key(RETROK.a);
    await core.frames(10);
    assert.equal(core.color(), 'blue', 'key a');

    core.mouse({ buttons: 1 });
    await core.frames(10);
    assert.equal(core.color(), 'yellow', 'left mouse button');
    core.mouse({ buttons: 0 });
    await core.frames(5);
    for (let i = 0; i < 5; i += 1) {
        core.mouse({ dx: 20 });
        await core.frames(1);
    }
    core.mouse({});
    await core.frames(10);
    assert.equal(core.color(), 'magenta', 'mouse moved right');
});

test('dosbox_pure_recore_1 in-game saves: the drive changes go to /saves/<game>.pure.zip and come back', { skip }, async () => {
    const core = await dosbox();
    await core.frames(60);
    assert.equal(core.saveFile(), null);
    await core.key(RETROK.s);
    const save = await untilSaved(core);
    assert.ok(save, 'DOSBox Pure wrote its save file');
    assert.ok(zipNames(save).some((name) => name.toUpperCase() === 'SAVE.DAT'), `save holds SAVE.DAT: ${zipNames(save)}`);
    assert.ok(Buffer.from(save).includes(Buffer.from(DOS_TEST_SAVE_TEXT)), 'stored as written');
    assert.ok(core.log().some((line) => line.includes('Saving filesystem modifications to /saves/RECORETEST.pure.zip')));

    // a new session with that save file starts with the program seeing SAVE.DAT
    const next = await dosbox({ save });
    await next.frames(120);
    assert.equal(next.color(), 'green');
});

test('dosbox_pure_recore_1 states and rollback slots', { skip }, async (t) => {
    const core = await dosbox();
    await core.frames(60);
    await core.key(RETROK.a);
    await core.frames(30);
    assert.equal(core.color(), 'blue');
    const state = core.saveState();
    assert.ok(state.length > 100000);

    core.mouse({ buttons: 1 });
    await core.frames(10);
    core.mouse({});
    assert.equal(core.color(), 'yellow');
    core.loadState(state);
    await core.frames(5);
    assert.equal(core.color(), 'blue', 'the state restores the screen');

    // Not asserted: replays from a loaded state usually give the same machine, but not always
    // (DOSBox Pure runs DOS on its own thread and reads the wall clock). DOS has no netplay mode
    // that needs determinism; the diagnostic records how often runs matched.
    const hashes = [];
    for (let run = 0; run < 4; run += 1) {
        core.loadState(state);
        await core.frames(60);
        hashes.push(core.stateHash());
    }
    t.diagnostic(`replays from one state: ${new Set(hashes.map(String)).size} distinct of ${hashes.length}`);

    assert.equal(core.call('recore_slots_configure', 4), 0);
    core.loadState(state);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSlot = core.stateHash();
    core.mouse({ buttons: 1 });
    await core.frames(10);
    core.mouse({});
    assert.equal(core.color(), 'yellow');
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.equal(core.stateHash(), atSlot, 'the slot restores the machine');
    await core.frames(3);
    assert.equal(core.color(), 'blue');
});

test('dosbox_pure_recore_1 refuses a state on its start menu and takes it once the game runs, as production', { skip }, async () => {
    const running = await dosbox();
    await running.frames(60);
    await running.key(RETROK.a);
    await running.frames(20);
    const state = running.saveState();

    // with two programs in the ZIP, DOSBox Pure opens on its start menu (like the Doom ZIP)
    const zip = storedZip([
        { name: DOS_TEST_PROGRAM, bytes: dosTestProgram() },
        { name: 'ZZOTHER.COM', bytes: dosTestProgram() },
    ]);
    const core = await dosbox({ zip });
    await core.frames(120);
    assert.throws(() => core.loadState(state), /recore_state_load failed/);
    assert.ok(core.log().some((line) => line.includes('start it first')), 'DOSBox Pure says why');
    assert.throws(() => core.saveState(), 'nothing to save on the start menu (the console skips that autosave)');
    // Enter runs the highlighted program, the first one (the menu can miss a key pressed right as it opens)
    let loaded = false;
    for (let attempt = 0; attempt < 10 && !loaded; attempt += 1) {
        await core.key(13);
        await core.frames(30);
        try {
            core.loadState(state);
            loaded = true;
        } catch {
            // still on the menu
        }
    }
    assert.ok(loaded, 'the state loads once the game runs');
    await core.frames(5);
    assert.equal(core.color(), 'blue');
});
