/*
 * Headless test of mgba_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated GBA test cartridge from tests/fixtures/gba-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { GBA_TEST_COLOR, gbaTestRom } from '../fixtures/gba-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// the recipe's current build (RECORE_MGBA_BUILD tests another one)
const build = process.env.RECORE_MGBA_BUILD || String(JSON.parse(readFileSync(path.join(root, 'recipes/mgba.json'), 'utf8')).build);
const artifact = path.join(root, `build/out/mgba_recore_${build}.js`);
const RETRO_MEMORY_SAVE_RAM = 0;
const JOYPAD_A = 8;

test(`mgba_recore_${build} boots a GBA cartridge with picture, sound, input, SRAM and determinism`, { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'mgba');
    assert.equal(info.raConsoleId, 5);
    assert.equal(core.needsFile('/content/game.gba'), false);

    core.loadContent('/content/recore-test.gba', gbaTestRom());
    // an in-game save from a previous session: the cartridge resumes counting from 200
    const save = new Uint8Array(32 * 1024);
    save[0] = 200;
    core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);

    const av = core.av();
    assert.ok(av.fps > 59.7 && av.fps < 59.8, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 48000, 'mgba outputs at the target sample rate');
    assert.equal(av.baseWidth, 240);

    for (let i = 0; i < 60; i += 1) core.runFrame();
    const frame = core.frame();
    assert.equal(frame.width, 240);
    assert.equal(frame.height, 160);
    const [r, g, b] = core.pixel(frame, 120, 80);
    assert.ok(b > 220 && g > 140 && g < 190 && r < 80, `pixel ${[r, g, b]}`);

    const sram = () => core.memory(RETRO_MEMORY_SAVE_RAM);
    assert.equal(sram().length, 32 * 1024, 'SRAM detected from the SRAM_V tag');
    const counter = sram()[0];
    assert.ok(counter >= 255 || counter < 30, `counter continued from the save (${counter})`);
    core.runFrame();
    assert.equal(sram()[0], (counter + 1) & 0xff, 'one frame per VBlank');

    assert.equal(sram()[1], 0);
    core.setButtons(0, 1 << JOYPAD_A);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 1, 'A button read by the game');
    core.setButtons(0, 0);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 0);

    // cheats: a CodeBreaker 8-bit write to work RAM, which the cartridge copies to SRAM byte 2
    assert.equal(sram()[2], 0);
    core.cheats(['32000000 005A']);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[2], 0x5a, 'cheat applied');
    core.cheats([]);

    core.call('recore_audio_clear');
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.ok(core.audioPeak() > 1000, 'the square wave is audible');

    const options = core.options();
    assert.ok(options.options.some((option) => option.key === 'mgba_solar_sensor_level'));

    // the game's own frame counter (r6) lives in the CPU registers of mGBA's state (0x20 + 6 * 4)
    const gameCounter = (bytes) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(0x20 + 6 * 4, true);

    // determinism: the same inputs from the same loaded state give the same state. (Continuing live
    // and continuing from a loaded state differ in a few bytes of mGBA's audio timing bookkeeping,
    // which its states do not capture; that is mGBA's behaviour, not the frontend's.)
    const state = core.saveState();
    const script = (i) => (i % 9 < 4 ? 1 << JOYPAD_A : 0);
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        return core.stateHash();
    };
    const first = replay();
    assert.equal(gameCounter(core.saveState()), gameCounter(state) + 90, 'the game runs on after a load');
    assert.equal(replay(), first);

    // after a state load the state's save data is the game's save, and in-game saves keep landing in
    // the battery the frontend persists (Rebit's mgba patch; upstream masks them until a reset)
    const counterBefore = sram()[0];
    core.runFrame();
    assert.equal(sram()[0], (counterBefore + 1) & 0xff, 'the game saves into the battery after a load');
    const atLoad = core.saveState();
    for (let i = 0; i < 5; i += 1) core.runFrame();
    core.loadState(atLoad);
    assert.equal(sram()[0], gameCounter(atLoad) & 0xff, "the state's save data becomes the battery");

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSave = core.saveState();
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(gameCounter(core.saveState()), gameCounter(atSave) + 10);
    assert.equal(core.call('recore_slot_load', 1), 0);
    const restored = core.saveState();
    assert.equal(gameCounter(restored), gameCounter(atSave));
    // everything but the PSG channels' lazily updated timing fields (0x130-0x18b) is identical
    const outsidePsg = (bytes) => Buffer.concat([Buffer.from(bytes.subarray(0, 0x130)), Buffer.from(bytes.subarray(0x18c))]);
    assert.ok(outsidePsg(restored).equals(outsidePsg(atSave)), 'the slot holds the whole state');
    core.call('recore_deinit');
});

/* The World (world-rom): the host writes the cartridge through the memory map and the game runs what it wrote */
test(`mgba_recore_${build} world-rom: a write to the cartridge through the map is what the game reads`, { skip: !existsSync(artifact) }, async (t) => {
    const core = await loadArtifact(artifact);
    if (typeof core.module._recore_ext_world_rom_writable !== 'function') return t.skip('this build predates world-rom');
    assert.equal(core.call('recore_init'), 0);
    assert.equal(core.call('recore_ext_world_rom_writable'), -1, 'no game: RECORE_E_STATE');
    core.loadContent('/content/recore-test.gba', gbaTestRom());
    assert.ok(core.info().extensions.includes('world-rom'));

    const cartridge = () => {
        for (let index = 0; index < core.call('recore_memory_map_count'); index += 1) {
            const entry = core.call('recore_memory_map_entry', index);
            const view = new DataView(core.module.HEAPU8.buffer);
            if (view.getUint32(entry, true) === 0x08000000) return { pointer: view.getUint32(entry + 8, true), length: view.getUint32(entry + 4, true) };
        }
        return null;
    };
    assert.equal(core.call('recore_ext_world_rom_writable'), 0);
    const rom = cartridge();
    assert.equal(core.call('recore_ext_world_rom_writable'), 0, 'asking again is fine');
    assert.equal(cartridge().pointer, rom.pointer, 'and the map does not move');

    // the colour the cartridge fills the screen with is a literal of its code: make it red before it runs
    const heap = core.module.HEAPU8;
    const view = new DataView(heap.buffer);
    const colour = (GBA_TEST_COLOR << 16) | GBA_TEST_COLOR;
    let literal = -1;
    for (let offset = 0; offset < 0x400; offset += 4) {
        if (view.getUint32(rom.pointer + offset, true) >>> 0 === colour >>> 0) literal = offset;
    }
    assert.ok(literal >= 0, 'the colour literal is in the cartridge');
    const red = 0x001f;
    view.setUint32(rom.pointer + literal, ((red << 16) | red) >>> 0, true);
    for (let i = 0; i < 10; i += 1) core.runFrame();
    const frame = core.frame();
    assert.deepEqual(core.pixel(frame, 120, 80).slice(0, 3), core.pixel(frame, 10, 10).slice(0, 3));
    const [r, g, b] = core.pixel(frame, 120, 80);
    assert.ok(r > 200 && g < 40 && b < 40, `the game drew what was written: ${r},${g},${b}`);
    core.call('recore_deinit');
});

/* Gen 3 Link (gen3-link): two instances, one console each, wired only through the extension's messages */
test(`mgba_recore_${build} declares the GBA address space`, { skip: !existsSync(artifact) }, async (t) => {
    const core = await loadArtifact(artifact);
    if (typeof core.module._recore_memory_map_count !== 'function') return t.skip('this build predates the memory map export');
    assert.equal(core.call('recore_init'), 0);
    const rom = gbaTestRom();
    core.loadContent('/content/recore-test.gba', rom);
    for (let i = 0; i < 10; i += 1) core.runFrame();

    const regions = [];
    for (let index = 0; index < core.call('recore_memory_map_count'); index += 1) {
        const entry = core.call('recore_memory_map_entry', index);
        const view = new DataView(core.module.HEAPU8.buffer);
        regions.push({ start: view.getUint32(entry, true), length: view.getUint32(entry + 4, true), pointer: view.getUint32(entry + 8, true) });
    }
    assert.equal(core.call('recore_memory_map_entry', regions.length), 0, 'no entry past the end');
    const region = (start) => regions.find((candidate) => candidate.start === start);

    // work RAM, in both halves, at the addresses the game uses
    assert.equal(region(0x02000000)?.length, 0x40000);
    assert.equal(region(0x03000000)?.length, 0x8000);
    assert.equal(region(0x02000000).pointer, core.call('recore_memory_data', 2), 'EWRAM is the system RAM');
    // video memory, palettes and sprites
    assert.equal(region(0x06000000)?.length, 0x18000);
    assert.equal(region(0x05000000)?.length, 0x400);
    assert.equal(region(0x07000000)?.length, 0x400);
    // the cartridge, byte for byte
    const cartridge = region(0x08000000);
    assert.ok(cartridge && cartridge.length >= rom.length);
    assert.deepEqual(core.module.HEAPU8.slice(cartridge.pointer, cartridge.pointer + 256), rom.slice(0, 256));

    // a write through the map is the game's memory: the state that follows holds it
    const before = core.saveState();
    core.module.HEAPU8[region(0x02000000).pointer + 0x3fff0] ^= 0xa5;
    assert.notDeepEqual(core.saveState(), before);
});

test(`mgba_recore_${build} gen3-link: lifecycle, frame gating between two consoles, single player untouched`, { skip: !existsSync(artifact) }, async () => {
    const open = async () => {
        const core = await loadArtifact(artifact);
        assert.equal(core.call('recore_init'), 0);
        return core;
    };
    const host = await open();
    const info = host.info();
    assert.ok(info.extensions.includes('gen3-link'));
    assert.ok((BigInt(info.capabilities) & (1n << 36n)) !== 0n, 'RECORE_CAP_EXT_GEN3_LINK');
    assert.equal(host.text(host.call('recore_ext_gen3_link_version')), 'gen3-link-1');
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 0, 2, 3, 6, 0), -1, 'needs loaded content');

    const guest = await open();
    for (const core of [host, guest]) core.loadContent('/content/recore-test.gba', gbaTestRom());
    // arguments: the host is seat 0, guests are not, K > D, at most 4 players
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 1, 2, 3, 6, 0), -2);
    assert.equal(host.call('recore_ext_gen3_link_open', 1, 0, 2, 3, 6, 0), -2);
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 0, 2, 6, 6, 0), -2);
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 0, 5, 3, 6, 0), -2);
    assert.equal(host.call('recore_ext_gen3_link_begin_frame'), -1, 'not open');

    // reference: the same 120 frames in single player, before any cable
    const reference = await open();
    reference.loadContent('/content/recore-test.gba', gbaTestRom());
    for (let i = 0; i < 120; i += 1) reference.runFrame();
    const referenceHash = reference.stateHash();

    const D = 3;
    const K = 6;
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 0, 2, D, K, 1), 0);
    assert.equal(guest.call('recore_ext_gen3_link_open', 1, 1, 2, D, K, 1), 0);
    assert.equal(host.call('recore_ext_gen3_link_open', 0, 0, 2, D, K, 1), -2, 'already open');
    const buffers = [host, guest].map((core) => core.call('recore_alloc', 65536));
    const step = (core, buffer) => {
        const ready = core.call('recore_ext_gen3_link_begin_frame');
        if (ready !== 1) return null;
        core.runFrame(0);
        assert.equal(core.call('recore_ext_gen3_link_end_frame'), 0);
        const size = core.call('recore_ext_gen3_link_outgoing', buffer, 65536);
        assert.ok(size >= 8, 'a message every frame');
        return core.module.HEAPU8.slice(buffer, buffer + size);
    };
    const deliver = (core, bytes) => {
        const pointer = core.call('recore_alloc', bytes.length);
        core.module.HEAPU8.set(bytes, pointer);
        const result = core.call('recore_ext_gen3_link_incoming', pointer, bytes.length);
        core.call('recore_free', pointer);
        return result;
    };

    // the guest replays host frame F in its frame F + D: without bundles it stops at frame D
    for (let i = 0; i < D; i += 1) assert.ok(step(guest, buffers[1]));
    assert.equal(guest.call('recore_ext_gen3_link_begin_frame'), 0, 'waits for host frame 0');
    assert.equal(guest.call('recore_ext_gen3_link_frame'), D);
    // the host runs K frames on its own, then waits for the guest's replies to frame 0
    const bundles = [];
    for (let i = 0; i < K; i += 1) bundles.push(step(host, buffers[0]));
    assert.equal(host.call('recore_ext_gen3_link_begin_frame'), 0, 'waits for the replies to frame 0');
    // a message only once: taking it twice gives nothing
    assert.equal(host.call('recore_ext_gen3_link_outgoing', buffers[0], 65536), 0);
    // bundles arrive in order; each guest frame then answers one host frame
    const replies = [];
    for (const bundle of bundles) {
        assert.equal(deliver(guest, bundle), 0);
        assert.equal(deliver(guest, bundle), 0, 'a duplicate is ignored');
        const reply = step(guest, buffers[1]);
        assert.ok(reply);
        replies.push(reply);
    }
    for (const reply of replies) assert.equal(deliver(host, reply), 0);
    assert.ok(step(host, buffers[0]), 'the replies to frame 0 release frame K');
    // malformed messages are rejected
    assert.equal(deliver(host, new Uint8Array([2, 1, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0])), -2, 'short replies');
    assert.equal(deliver(guest, new Uint8Array([9, 0, 0, 0, 0, 0, 0, 0])), -2, 'unknown type');

    // closing restores the console's own serial port; single player then matches the reference
    assert.equal(host.call('recore_ext_gen3_link_close'), 0);
    assert.equal(host.call('recore_ext_gen3_link_close'), 0, 'closing twice is fine');
    const fresh = await open();
    fresh.loadContent('/content/recore-test.gba', gbaTestRom());
    assert.equal(fresh.call('recore_ext_gen3_link_open', 0, 0, 2, D, K, 0), 0);
    assert.equal(fresh.call('recore_ext_gen3_link_close'), 0);
    for (let i = 0; i < 120; i += 1) fresh.runFrame();
    assert.equal(fresh.stateHash(), referenceHash, 'opening and closing the cable changes nothing in single player');
    for (const core of [host, guest, reference, fresh]) core.call('recore_deinit');
});

// build-cores' generated MULTI-mode SIO stress cartridge (no game data), when that checkout is next to this one
const sioRomModule = path.resolve(root, '../build-cores/scripts/lib/gba-sio-test-rom.mjs');
const sioRoms = existsSync(sioRomModule) ? await import(sioRomModule) : null;

for (const players of [2, 4]) {
    test(`mgba_recore_${build} gen3-link carries SIO traffic between ${players} consoles plugged in mid-game`, { skip: !existsSync(artifact) || !sioRoms }, async () => {
        const consoles = [];
        for (let seat = 0; seat < players; seat += 1) {
            const core = await loadArtifact(artifact);
            assert.equal(core.call('recore_init'), 0);
            core.loadContent('/content/sio-stress.gba', sioRoms.buildGbaSioTestRom());
            // the player's game was already running when the room plugged the cable in
            for (let i = 0; i < 300; i += 1) core.runFrame(0);
            consoles.push({ core, seat, buffer: core.call('recore_alloc', 65536), inbox: [] });
        }
        const D = 3;
        const K = 7;
        for (const { core, seat } of consoles) assert.equal(core.call('recore_ext_gen3_link_open', seat === 0 ? 0 : 1, seat, players, D, K, 0), 0);
        const deliver = (target, bytes) => {
            const pointer = target.core.call('recore_alloc', bytes.length);
            target.core.module.HEAPU8.set(bytes, pointer);
            assert.equal(target.core.call('recore_ext_gen3_link_incoming', pointer, bytes.length), 0);
            target.core.call('recore_free', pointer);
        };
        // one frame per tick on every console; each message arrives one tick later, in order
        for (let tick = 0; tick < 1200; tick += 1) {
            for (const target of consoles) for (const bytes of target.inbox.splice(0)) deliver(target, bytes);
            const outgoing = [];
            for (const c of consoles) {
                const ready = c.core.call('recore_ext_gen3_link_begin_frame');
                assert.ok(ready >= 0);
                if (ready === 0) continue;
                c.core.runFrame(0);
                assert.equal(c.core.call('recore_ext_gen3_link_end_frame'), 0);
                const size = c.core.call('recore_ext_gen3_link_outgoing', c.buffer, 65536);
                outgoing.push([c.seat, c.core.module.HEAPU8.slice(c.buffer, c.buffer + size)]);
            }
            for (const [seat, bytes] of outgoing) {
                if (seat === 0) for (const guest of consoles.slice(1)) guest.inbox.push(bytes);
                else consoles[0].inbox.push(bytes);
            }
        }
        const stat = (c, which) => c.core.call('recore_ext_gen3_link_stat', which) >>> 0;
        for (const c of consoles) {
            // every console kept running (a one-tick network never makes anyone wait long) and the cable carried transfers
            assert.ok(c.core.call('recore_ext_gen3_link_frame') > 1100, `seat ${c.seat} ran ${c.core.call('recore_ext_gen3_link_frame')} frames`);
            assert.ok(stat(c, 0) > 1000, `seat ${c.seat} transfers ${stat(c, 0)}`);
            assert.equal(stat(c, 2), 0, `seat ${c.seat} aborted transfers`);
        }
        for (const { core } of consoles) {
            assert.equal(core.call('recore_ext_gen3_link_close'), 0);
            core.call('recore_deinit');
        }
    });
}

test(`mgba_recore_${build} gen3-link: unplugging mid-transfer ends it, malformed bundles are rejected, unload closes the cable`, { skip: !existsSync(artifact) || !sioRoms }, async () => {
    const boot = async () => {
        const core = await loadArtifact(artifact);
        assert.equal(core.call('recore_init'), 0);
        core.loadContent('/content/sio-stress.gba', sioRoms.buildGbaSioTestRom());
        for (let i = 0; i < 100; i += 1) core.runFrame(0);
        return core;
    };
    const host = await boot();
    const guest = await boot();
    const pair = [host, guest];
    pair.forEach((core, seat) => {
        assert.equal(core.call('recore_ext_gen3_link_open', seat, seat, 2, 3, 7, 0), 0);
        core.buffer = core.call('recore_alloc', 8192);
    });
    const deliver = (target, bytes) => {
        target.module.HEAPU8.set(bytes, target.buffer);
        return target.call('recore_ext_gen3_link_incoming', target.buffer, bytes.length);
    };
    // SIOCNT in the I/O block of a state (see the reviewer's repro): bit 7 is busy
    const siocnt = (core) => {
        const state = core.saveState();
        return new DataView(state.buffer, state.byteOffset).getUint16(0x528, true);
    };
    let unplugged = false;
    for (let i = 0; i < 300 && !unplugged; i += 1) {
        for (const [core, other] of [[host, guest], [guest, host]]) {
            if (!core.call('recore_ext_gen3_link_begin_frame')) continue;
            core.runFrame(0);
            assert.equal(core.call('recore_ext_gen3_link_end_frame'), 0);
            const size = core.call('recore_ext_gen3_link_outgoing', core.buffer, 8192);
            assert.equal(deliver(other, core.module.HEAPU8.slice(core.buffer, core.buffer + size)), 0);
        }
        if (!(siocnt(host) & 0x80) || !host.call('recore_ext_gen3_link_stat', 0)) continue;
        // the host's transfer is in flight: unplug it
        assert.equal(host.call('recore_ext_gen3_link_close'), 0);
        assert.equal(siocnt(host) & 0x80, 0, 'the transfer in flight ended with the cable');
        for (let j = 0; j < 120; j += 1) host.runFrame(0);
        assert.equal(siocnt(host) & 0x80, 0, 'the game keeps running without a cable, never stuck busy');
        unplugged = true;
    }
    assert.ok(unplugged, 'caught a host transfer in flight');

    // a bundle no host can send is refused before it is stored (the guest is past frame 0 by now)
    const frame = guest.call('recore_ext_gen3_link_frame');
    const bundle = (offset, cycles, flags = 0) => {
        const bytes = new Uint8Array(8 + 16);
        const view = new DataView(bytes.buffer);
        bytes[0] = 1;
        bytes[1] = 2; // MULTI
        view.setUint16(2, 1, true);
        view.setUint32(4, frame + 1, true);
        view.setUint32(8, offset, true);
        view.setUint16(12, cycles & 0xffff, true);
        bytes[14] = flags;
        bytes[15] = cycles >>> 16;
        return bytes;
    };
    assert.equal(deliver(guest, bundle(0xfffffff0, 3140)), -2, 'offset past any frame');
    assert.equal(deliver(guest, bundle(1000, 0)), -2, 'zero-length transfer');
    assert.equal(deliver(guest, bundle(1000, 200000)), -2, 'longer than the slowest transfer');
    assert.equal(deliver(guest, bundle(1000, 3140, 0x80)), -2, 'unknown flag');
    assert.equal(deliver(guest, bundle(1000, 125829)), 0, 'the slowest 4-player transfer (9,600 baud) keeps its length');

    // unloading the game unplugs the cable: it can be opened again on the next game
    guest.loadContent('/content/sio-stress.gba', sioRoms.buildGbaSioTestRom());
    assert.equal(guest.call('recore_ext_gen3_link_begin_frame'), -1, 'the reload closed the cable');
    assert.equal(guest.call('recore_ext_gen3_link_open', 1, 1, 2, 3, 7, 0), 0);
    assert.equal(guest.call('recore_ext_gen3_link_close'), 0);
    for (const core of pair) core.call('recore_deinit');
});
