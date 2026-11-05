/*
 * Headless test of pcsx_rearmed_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated PlayStation program and discs from tests/fixtures/ps1-test-content.mjs, on
 * pcsx_rearmed's HLE BIOS (no BIOS files are committed). Real games: tests/local/pcsx-real.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    PS1_CARD_FILE,
    PS1_CARD_TEXT,
    PS1_COLOR_CROSS,
    PS1_COLOR_IDLE,
    PS1_MAGIC,
    PS1_MARKER,
    PS1_MARKER_BASE,
    ps1BlankCard,
    ps1IdleColor,
    ps1TestCardData,
    ps1TestCue,
    ps1TestDisc,
    ps1TestExe,
} from '../fixtures/ps1-test-content.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/pcsx_rearmed_recore_1.js');
const skip = !existsSync(artifact);
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0; // Cross
const RECORE_CAP_DISK_CONTROL = 1n << 3n;
const RECORE_E_STATE = -1;
const CARD_SIZE = 128 * 1024;

async function boot(files, contentPath, { sram } = {}) {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    for (const [file, bytes] of Object.entries(files)) core.writeFile(file, bytes);
    assert.equal(core.needsFile(contentPath), true, 'pcsx_rearmed reads every content type from the file system');
    core.loadPath(contentPath);
    if (sram) core.writeMemory(RETRO_MEMORY_SAVE_RAM, sram);
    return core;
}

function marker(core, offset) {
    const ram = core.memory(RETRO_MEMORY_SYSTEM_RAM);
    return new DataView(ram.buffer, ram.byteOffset).getUint32(PS1_MARKER_BASE + offset, true);
}

function centre(core) {
    const frame = core.frame();
    return core.pixel(frame, frame.width >> 1, frame.height >> 1);
}

function events(core) {
    return core.drainEvents().map((event) => event.text);
}

function run(core, frames) {
    for (let i = 0; i < frames; i += 1) core.runFrame();
}

/*
 * pcsx_rearmed's state copies its GPU registers into a malloc'd GPUFreeze_t and writes all of it,
 * so ulControl[16..0xe0) and [0xe8..0x100) are uninitialized heap bytes (never read on load). The
 * same happens in production RetroArch states. Comparisons zero them; everything else must match.
 */
const GPU_CONTROL = 37 + 128 * 96 * 3 + 0x200000 + 0x80000 + 0x10000 + 0x318 + 8;
function normalized(state) {
    const copy = Buffer.from(state);
    copy.fill(0, GPU_CONTROL + 16 * 4, GPU_CONTROL + 0xe0 * 4);
    copy.fill(0, GPU_CONTROL + 0xe8 * 4, GPU_CONTROL + 0x100 * 4);
    return copy;
}

/** The directory entry of the program's save file on a memory card, or null. */
function cardFile(card) {
    for (let block = 1; block < 16; block += 1) {
        const entry = card.subarray(block * 128, block * 128 + 128);
        const name = new TextDecoder().decode(entry.subarray(0x0a, 0x0a + PS1_CARD_FILE.length));
        if ((entry[0] & 0xf0) === 0x50 && name === PS1_CARD_FILE) return block;
    }
    return null;
}

test('pcsx_rearmed_recore_1 runs a PS-X EXE: picture, sound, input, memory card, states, determinism, slots', { skip }, async () => {
    const core = await boot({ '/content/recore-test.exe': ps1TestExe(0) }, '/content/recore-test.exe');
    const info = core.info();
    assert.equal(info.emulatorCore, 'pcsx_rearmed');
    assert.equal(info.raConsoleId, 12);
    assert.equal(info.libraryVersion, 'r25 8d91fbd', 'the same version string as the production build');
    assert.equal(info.needFullpath, true);
    assert.equal(info.pixelFormat, 2, 'RGB565, pcsx_rearmed_rgb32_output off as in production');
    assert.ok(BigInt(core.call('recore_capabilities')) & RECORE_CAP_DISK_CONTROL, 'disk control');

    const log = events(core);
    assert.ok(log.includes('No BIOS files found.'), 'no BIOS in /system: HLE');
    assert.ok(log.includes('port: 1  device: standard'), 'ports start as standard pads, like RetroArch (RETRO_DEVICE_JOYPAD)');

    const av = core.av();
    assert.ok(Math.abs(av.fps - 59.94) < 0.1 || av.fps === 60, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 44100);
    assert.equal(av.aspect.toFixed(4), (4 / 3).toFixed(4));

    run(core, 60);
    assert.equal(marker(core, PS1_MARKER.magic), PS1_MAGIC, 'the program runs');
    const frame = core.frame();
    assert.equal(frame.width, 320);
    assert.equal(frame.height, 240);
    const [r, g, b] = centre(core);
    assert.ok(Math.abs(r - PS1_COLOR_IDLE[0]) < 12 && Math.abs(g - PS1_COLOR_IDLE[1]) < 12 && Math.abs(b - PS1_COLOR_IDLE[2]) < 12, `idle ${[r, g, b]}`);

    core.call('recore_audio_clear');
    run(core, 10);
    assert.ok(core.audioPeak() > 8000, 'the SPU square wave is audible');

    // input: Cross through the BIOS pad driver turns the screen red
    assert.equal(marker(core, PS1_MARKER.buttons) & 0xffff, 0xffff);
    core.setButtons(0, 1 << JOYPAD_B);
    run(core, 3);
    assert.equal(marker(core, PS1_MARKER.buttons) & 0x4000, 0, 'Cross read by the game');
    const [r2, g2, b2] = centre(core);
    assert.ok(Math.abs(r2 - PS1_COLOR_CROSS[0]) < 12 && Math.abs(g2 - PS1_COLOR_CROSS[1]) < 12 && Math.abs(b2 - PS1_COLOR_CROSS[2]) < 12, `cross ${[r2, g2, b2]}`);
    core.setButtons(0, 0);
    run(core, 3);
    assert.equal(marker(core, PS1_MARKER.buttons) & 0xffff, 0xffff);

    // memory card 1 is SAVE_RAM: the program created its save file in it
    assert.equal(marker(core, PS1_MARKER.card), 2, 'no save file yet: created');
    const card = core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(card.length, CARD_SIZE);
    assert.equal(String.fromCharCode(card[0], card[1]), 'MC', 'a formatted card');
    const block = cardFile(card);
    assert.ok(block, 'the save file is in the card directory');
    assert.deepEqual(Array.from(card.subarray(block * 8192, block * 8192 + 128)), Array.from(ps1TestCardData(0)));

    // states carry production's header (the same git revision stamp)
    const state = core.saveState();
    assert.equal(state.length, 0x440000);
    assert.equal(new TextDecoder().decode(state.subarray(0, 19)), 'STv4 PCSXra 8d91fbd');

    // determinism: the same inputs from the same loaded state give the same state
    const script = (i) => (i % 7 < 3 ? 1 << JOYPAD_B : 0);
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        return normalized(core.saveState());
    };
    const first = replay();
    assert.ok(marker(core, PS1_MARKER.counter) > 0);
    assert.ok(replay().equals(first), 'the replay is identical');
    core.setButtons(0, 0);

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 2), 0);
    const atSave = core.saveState();
    const counterAtSave = marker(core, PS1_MARKER.counter);
    run(core, 10);
    assert.notEqual(marker(core, PS1_MARKER.counter), counterAtSave);
    assert.equal(core.call('recore_slot_load', 2), 0);
    assert.equal(marker(core, PS1_MARKER.counter), counterAtSave);
    const restoredState = normalized(core.saveState());
    // save_counter (pcsx_rearmed counts its saves in the state's misc block) is the only other change
    const SAVE_COUNTER = 37 + 128 * 96 * 3 + 0x200000 + 0x80000 + 0xf000 + 0x24;
    restoredState.writeUInt32LE(normalized(atSave).readUInt32LE(SAVE_COUNTER), SAVE_COUNTER);
    assert.ok(restoredState.equals(normalized(atSave)), 'the slot holds the whole state');

    // a reset reboots into the HLE BIOS, which reloads a disc (the multi-disc test covers that) but
    // not a bare EXE: pcsx_rearmed's own behaviour, whatever the frontend
    core.call('recore_reset');
    core.writeMemory(RETRO_MEMORY_SYSTEM_RAM, new Uint8Array(PS1_MARKER_BASE + 0x100));
    run(core, 5);
    assert.equal(marker(core, PS1_MARKER.magic), 0, 'the EXE is not reloaded by a reset');
    assert.ok(events(core).some((text) => text.startsWith('game crash')), 'the HLE BIOS has nothing to boot');

    const saved = core.memory(RETRO_MEMORY_SAVE_RAM);
    core.call('recore_deinit');

    // the card restored into SAVE_RAM after load (as the console restores in-game saves) is read by the game
    const restored = await boot({ '/content/recore-test.exe': ps1TestExe(0) }, '/content/recore-test.exe', { sram: saved });
    run(restored, 30);
    assert.equal(marker(restored, PS1_MARKER.card), 1, 'the restored card holds the save file');
    const data = restored.memory(RETRO_MEMORY_SYSTEM_RAM).subarray(PS1_MARKER_BASE + PS1_MARKER.cardData, PS1_MARKER_BASE + PS1_MARKER.cardData + 128);
    assert.deepEqual(Array.from(data), Array.from(ps1TestCardData(0)));
    assert.equal(new TextDecoder().decode(data.subarray(0, PS1_CARD_TEXT.length)), PS1_CARD_TEXT);
    assert.ok(Buffer.from(restored.memory(RETRO_MEMORY_SAVE_RAM)).equals(Buffer.from(saved)), 'reading does not change the card');
    restored.call('recore_deinit');

    // a blank card from the console (pcsx_rearmed's own format) works the same as no card
    const blank = await boot({ '/content/recore-test.exe': ps1TestExe(0) }, '/content/recore-test.exe', { sram: ps1BlankCard() });
    run(blank, 30);
    assert.equal(marker(blank, PS1_MARKER.card), 2);
    blank.call('recore_deinit');
});

test('pcsx_rearmed_recore_1 boots BIN and CUE+BIN discs', { skip }, async () => {
    const bin = await boot({ '/content/Recore Test.bin': ps1TestDisc(0xa1) }, '/content/Recore Test.bin');
    run(bin, 120);
    assert.equal(marker(bin, PS1_MARKER.magic), PS1_MAGIC, 'a bare .bin boots');
    assert.equal(marker(bin, PS1_MARKER.disc), 0xa1);
    assert.equal(bin.call('recore_disk_count'), 1);
    assert.equal(bin.text(bin.call('recore_disk_label', 0)), 'Recore Test');
    bin.call('recore_deinit');

    const cue = await boot(
        { '/content/Recore Test.cue': new TextEncoder().encode(ps1TestCue('Recore Test (Track 1).bin')), '/content/Recore Test (Track 1).bin': ps1TestDisc(0xa1) },
        '/content/Recore Test.cue',
    );
    run(cue, 120);
    assert.equal(marker(cue, PS1_MARKER.disc), 0xa1, 'a cue sheet with its .bin boots');
    const [r, g, b] = centre(cue);
    assert.ok(Math.abs(b - PS1_COLOR_IDLE[2]) < 12 && r < 60, `picture ${[r, g, b]}`);
    cue.call('recore_deinit');
});

test('pcsx_rearmed_recore_1 multi-disc: M3U playlist and disc switching through disk control', { skip }, async () => {
    const files = {
        '/content/rebit-playstation-1.m3u': new TextEncoder().encode('Disc 1.cue\nDisc 2.cue\n'),
        '/content/Disc 1.cue': new TextEncoder().encode(ps1TestCue('Disc 1.bin')),
        '/content/Disc 1.bin': ps1TestDisc(0xa1),
        '/content/Disc 2.cue': new TextEncoder().encode(ps1TestCue('Disc 2.bin')),
        '/content/Disc 2.bin': ps1TestDisc(0xb2),
    };
    const core = await boot(files, '/content/rebit-playstation-1.m3u');
    run(core, 120);
    assert.equal(marker(core, PS1_MARKER.disc), 0xa1, 'the playlist boots disc 1');
    assert.equal(core.call('recore_disk_count'), 2);
    assert.equal(core.call('recore_disk_index'), 0);
    assert.equal(core.text(core.call('recore_disk_label', 1)), 'Disc 2');
    assert.equal(core.call('recore_disk_ejected'), 0);

    // RetroArch's sequence (DISK_EJECT_TOGGLE, DISK_NEXT, DISK_EJECT_TOGGLE)
    assert.equal(core.call('recore_disk_set_index', 1), RECORE_E_STATE, 'the tray must be open');
    assert.equal(core.call('recore_disk_eject', 1), 0);
    run(core, 5);
    assert.equal(core.call('recore_disk_set_index', 1), 0);
    run(core, 5);
    assert.equal(core.call('recore_disk_eject', 0), 0);
    run(core, 5);
    assert.equal(core.call('recore_disk_index'), 1);
    assert.ok(events(core).some((text) => text.includes('switching to disk 1')), 'the core switched images');

    // the game keeps running, and a reset boots what is in the drive now
    const counter = marker(core, PS1_MARKER.counter);
    run(core, 5);
    assert.ok(marker(core, PS1_MARKER.counter) !== counter);
    core.call('recore_reset');
    core.writeMemory(RETRO_MEMORY_SYSTEM_RAM, new Uint8Array(PS1_MARKER_BASE + 0x100));
    run(core, 120);
    assert.equal(marker(core, PS1_MARKER.disc), 0xb2, 'disc 2 boots after the switch');
    const [r, g, b] = centre(core);
    const green = ps1IdleColor(0xb2);
    assert.ok(Math.abs(r - green[0]) < 12 && Math.abs(g - green[1]) < 12 && Math.abs(b - green[2]) < 12, `disc 2 picture ${[r, g, b]}`);

    // states remember the disc: loading one made on disc 2 into a fresh session switches the drive
    const state = core.saveState();
    core.call('recore_deinit');
    const fresh = await boot(files, '/content/rebit-playstation-1.m3u');
    run(fresh, 10);
    assert.equal(fresh.call('recore_disk_index'), 0);
    fresh.loadState(state);
    assert.equal(fresh.call('recore_disk_index'), 1, 'the state put disc 2 in the drive');
    run(fresh, 10);
    assert.equal(marker(fresh, PS1_MARKER.disc), 0xb2);
    fresh.call('recore_deinit');
});
