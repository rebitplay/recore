/*
 * Headless tests of the link-mgba extension of mgba_recore_<build> in Node:
 *   REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/wasm/mgba-link.test.mjs
 *
 * The cartridges come from the user's library (REBIT_FIXTURES/mgba/<game id>, never committed):
 * FireRed (246), Quetzal Alpha 9 (8619) and Kirby & The Amazing Mirror (474). Tests that need one
 * skip without it. The equivalence test also needs Rebit's previous runtime gba-link-rollback-13
 * (build-cores' build/mgba_link_rollback.*, or REBIT_GBA_LINK_ROLLBACK_13=<dir>).
 *
 * Pixel format: build 13 was compiled with mGBA's 32-bit colour; this artifact shares the libretro
 * build's RGB565 core objects with single player. Their software renderers round blends and
 * brightness differently (up to 1 in a 5-bit channel), so against production build 13 pictures are
 * compared in RGB555 within that rounding. Against build 13's own source compiled with
 * -DCOLOR_16_BIT -DCOLOR_5_6_5 (REBIT_GBA_LINK_ROLLBACK_13_RGB565=<dir>) they must be identical:
 *   emcmake cmake -S <mgba>/rebit/emscripten -B <dir> -DMGBA_SOURCE_DIR=<mgba> -DREBIT_GBA_ROLLBACK=ON \
 *     -DRCHEEVOS_SOURCE_DIR=<build-cores>/vendor/rcheevos -DCMAKE_BUILD_TYPE=Release \
 *     "-DCMAKE_C_FLAGS=-DCOLOR_16_BIT -DCOLOR_5_6_5" && emmake cmake --build <dir>   (output in <dir>/dist)
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadArtifact } from './harness.mjs';
import {
    fixtureGame,
    HEADER_SIZE,
    NO_SEAT,
    recoreLink,
    rollback13,
    rollback13Directory,
    RUN_AUDIO,
    RUN_REPLAY,
    RUN_VIDEO,
    scriptedKeys,
    sha,
    snapshotIdentity,
    snapshotLayout,
} from './mgba-link.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// the recipe's current build (RECORE_MGBA_BUILD tests another one)
const build = process.env.RECORE_MGBA_BUILD || String(JSON.parse(readFileSync(path.join(root, 'recipes/mgba.json'), 'utf8')).build);
const artifact = path.join(root, `build/out/mgba_recore_${build}.js`);
const haveArtifact = existsSync(artifact);
const fireRed = haveArtifact ? fixtureGame(246) : null;
const quetzal = haveArtifact ? fixtureGame(8619) : null;
const kirby = haveArtifact ? fixtureGame(474) : null;
const old13 = rollback13Directory(root);
const old13Rgb565 = process.env.REBIT_GBA_LINK_ROLLBACK_13_RGB565 || null;

const E_STATE = -1;
const E_ARGUMENT = -2;
const E_CORE = -4;
const FRAME_NONE = 0xffffffff;
const ERROR_SNAPSHOT = 8;
const KEY_START = 1 << 3;
const KEY_A = 1 << 0;
const EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);
const RTC_TIME = 132 + 0x2b0; // seat 0: header, coordinator, GBASerializedState hw.time

const session = (game, players, localSeat = 0, extra = {}) =>
    recoreLink(artifact, { players, localSeat, games: Array(players).fill(game.rom), srams: Array(players).fill(game.sram), rtcEpochMs: EPOCH, ...extra });

function play(link, players, frames, flags = RUN_VIDEO | RUN_AUDIO, keys = scriptedKeys) {
    for (let i = 0; i < frames; i += 1) {
        const frame = link.frameNumber();
        for (let seat = 0; seat < players; seat += 1) link.input(seat, keys(seat, frame));
        link.run(flags);
    }
}

test('link-mgba is listed, and its lifecycle and arguments are checked', { skip: !haveArtifact }, async () => {
    const core = await loadArtifact(artifact);
    const { call } = core;
    const info = core.info();
    assert.deepEqual(info.extensions, ['multi', 'link-mgba', 'gen3-link', 'world-rom']);
    assert.deepEqual(info.link, { version: 'link-mgba-2', snapshotAbi: 3, minPlayers: 2, maxPlayers: 4 });
    const capabilities = BigInt(info.capabilities);
    assert.equal((capabilities >> 32n) & 1n, 1n, 'multi');
    assert.equal((capabilities >> 34n) & 1n, 1n, 'link-mgba');
    assert.equal((capabilities >> 33n) & 1n, 0n, 'no microphone');
    assert.equal(core.text(call('recore_ext_link_version')), 'link-mgba-2');

    assert.equal(call('recore_ext_link_run', 3), E_STATE);
    assert.equal(call('recore_ext_link_close'), E_STATE);
    assert.equal(call('recore_ext_link_logical_frame') >>> 0, FRAME_NONE);
    assert.equal(call('recore_ext_link_open', 1, 0), E_ARGUMENT);
    assert.equal(call('recore_ext_link_open', 5, 0), E_ARGUMENT);
    assert.equal(call('recore_ext_link_open', 2, 2), E_ARGUMENT);
    assert.equal(call('recore_ext_link_open', 2, 1), 0);
    assert.equal(call('recore_ext_link_open', 2, 1), E_STATE, 'one session at a time');
    // not a GBA cartridge: rejected, and the buffer is Recore's (freed)
    const junk = call('recore_alloc', 1024);
    assert.equal(call('recore_ext_link_load', 0, junk, 1024, 0, 0), E_ARGUMENT);
    assert.equal(call('recore_ext_link_load', 2, call('recore_alloc', 16), 16, 0, 0), E_ARGUMENT, 'seat out of range');
    assert.equal(call('recore_ext_link_run', 3), E_STATE, 'not started before every seat has a cartridge');
    assert.equal(call('recore_ext_link_state_size'), 0);
    assert.equal(call('recore_ext_link_frame', 0), 0);
    assert.equal(call('recore_ext_link_render_mask', 4), E_ARGUMENT);
    assert.equal(call('recore_ext_link_close'), 0);
    call('recore_deinit');
});

test('open, load and close 2, 3 and 4 linked consoles; spectators rasterize every seat', { skip: !kirby && 'needs REBIT_FIXTURES (474)' }, async () => {
    const sizes = [];
    for (const players of [2, 3, 4]) {
        const link = await session(kirby, players, players - 1);
        assert.equal(link.frameNumber(), 0);
        const layout = snapshotLayout(link.snapshot());
        assert.equal(layout.players, players);
        assert.equal(layout.abi, 3);
        sizes.push(layout.totalSize);
        const frame = link.frameInfo(players - 1);
        assert.deepEqual([frame.width, frame.height, frame.pitch, frame.pixelFormat], [240, 160, 480, 2]);
        play(link, players, 120);
        assert.equal(link.frameNumber(), 120);
        assert.equal(link.frameInfo(players - 1).serial, 120, 'the local seat is presented every frame');
        assert.equal(link.frameInfo(0).serial, 0, 'other seats are not rasterized');
        assert.ok(link.audio().length > 0);
        const layoutAfter = snapshotLayout(link.snapshot());
        assert.ok(layoutAfter.seats.every((seat) => seat.frames >= 120), 'every console ran');
        // the instance is reusable after close
        link.call('recore_ext_link_close');
        assert.equal(link.call('recore_ext_link_open', players, 0), 0);
        assert.equal(link.call('recore_ext_link_close'), 0);
        link.call('recore_deinit');
    }
    assert.ok(sizes[0] < sizes[1] && sizes[1] < sizes[2], `snapshot sizes ${sizes}`);

    const spectator = await session(kirby, 3, NO_SEAT);
    play(spectator, 3, 30);
    assert.deepEqual([0, 1, 2].map((seat) => spectator.frameInfo(seat).serial), [30, 30, 30]);
    spectator.close();

    // render mask: a seat rasterized on request, besides the local one
    const grid = await session(kirby, 2, 0);
    assert.equal(grid.call('recore_ext_link_render_mask', 0b10), 0);
    play(grid, 2, 10);
    assert.deepEqual([grid.frameInfo(0).serial, grid.frameInfo(1).serial], [10, 10]);
    grid.close();
});

test('input goes to its seat only, for the current frame', { skip: !kirby && 'needs REBIT_FIXTURES (474)' }, async () => {
    const run = async (pressSeat) => {
        const link = await session(kirby, 4, 0);
        play(link, 4, 400, RUN_VIDEO, (seat, frame) => (seat === pressSeat && frame % 40 < 4 ? KEY_START | KEY_A : 0));
        const bytes = link.snapshot();
        link.close();
        return bytes;
    };
    const baseline = await run(-1);
    const pressed = await run(2);
    const layout = snapshotLayout(baseline);
    const region = (bytes, seat) => sha(bytes.subarray(layout.seats[seat].start, layout.seats[seat].end));
    assert.notEqual(region(pressed, 2), region(baseline, 2), 'seat 2 reacted');
    for (const seat of [0, 1, 3]) assert.equal(region(pressed, seat), region(baseline, seat), `seat ${seat} untouched`);

    const link = await session(kirby, 2, 0);
    const { call } = link;
    assert.equal(call('recore_ext_link_input', 0, 1, 0), E_ARGUMENT, 'input for a frame that is not next');
    assert.equal(call('recore_ext_link_input', 2, 0, 0), E_ARGUMENT, 'no such seat');
    assert.equal(call('recore_ext_link_input', 0, 0, 0x400), E_ARGUMENT, 'not a GBA key');
    assert.equal(call('recore_ext_link_input', 1, 0, 0x3ff), 0);
    link.close();
});

test('run flags change output only, never emulation', { skip: !fireRed && 'needs REBIT_FIXTURES (246)' }, async () => {
    const identities = new Set();
    for (let flags = 0; flags < 8; flags += 1) {
        const runFlags = (flags & 1 ? RUN_VIDEO : 0) | (flags & 2 ? RUN_AUDIO : 0) | (flags & 4 ? RUN_REPLAY : 0);
        const link = await session(fireRed, 2, 1);
        play(link, 2, 180, runFlags);
        identities.add(snapshotIdentity(link.snapshot()));
        const audio = link.audio();
        assert.equal(audio.length > 0, (runFlags & RUN_AUDIO) !== 0, `audio with flags ${runFlags}`);
        assert.equal(link.frameInfo(1).serial, runFlags & RUN_VIDEO ? 180 : 0, `serial with flags ${runFlags}`);
        link.close();
    }
    assert.equal(identities.size, 1, 'one emulation trajectory for every flag combination');
});

test('whole-link state: size, save, load, hash, rejection of mutated and truncated snapshots', { skip: !fireRed && 'needs REBIT_FIXTURES (246)' }, async () => {
    const link = await session(fireRed, 2, 0);
    const { call } = link;
    play(link, 2, 240);
    const frame = link.frameNumber();
    const saved = link.snapshot();
    assert.equal(saved.length, call('recore_ext_link_state_size'));
    const layout = snapshotLayout(saved);
    assert.equal(layout.frame, frame);
    const canonical = new DataView(saved.buffer).getUint32(88, true);
    assert.notEqual(canonical, 0);
    assert.equal(call('recore_ext_link_state_hash', 0n), BigInt(canonical), 'state_hash = the snapshot\'s canonical hash');
    assert.notEqual(call('recore_ext_link_state_hash', 7n), BigInt(canonical), 'a seed changes the hash');

    play(link, 2, 120);
    const after = snapshotIdentity(link.snapshot());
    assert.equal(link.load(saved, frame), 0);
    assert.equal(link.frameNumber(), frame);
    assert.equal(call('recore_ext_link_state_hash', 0n), BigInt(canonical), 'the loaded state hashes as saved');
    play(link, 2, 120);
    assert.equal(snapshotIdentity(link.snapshot()), after, 'the same inputs from the loaded state give the same state');

    const current = snapshotIdentity(link.snapshot());
    const currentFrame = link.frameNumber();
    const reject = (bytes, at = frame) => {
        assert.equal(link.load(bytes, at), E_CORE);
        assert.equal(call('recore_ext_link_last_error'), ERROR_SNAPSHOT);
    };
    const mutated = saved.slice();
    mutated[HEADER_SIZE + 4096] ^= 0x01; // payload
    reject(mutated);
    const mutatedHeader = saved.slice();
    mutatedHeader[56] ^= 0x01; // a seat's frame counter
    reject(mutatedHeader);
    const mutatedHash = saved.slice();
    mutatedHash[92] ^= 0x80; // integrity hash
    reject(mutatedHash);
    reject(saved.subarray(0, saved.length - 1)); // truncated
    reject(saved.subarray(0, 64)); // shorter than a header
    const oldAbi = saved.slice();
    new DataView(oldAbi.buffer).setUint32(4, 2, true); // a build 13 (snapshot ABI 2) snapshot
    reject(oldAbi);
    reject(saved, frame + 1); // not the frame the caller expects
    assert.equal(snapshotIdentity(link.snapshot()), current, 'a rejected snapshot leaves the session as it was');
    assert.equal(link.frameNumber(), currentFrame);
    link.close();
});

test('rollback slots: configure, save, load, hash, and replay converges', { skip: !quetzal && 'needs REBIT_FIXTURES (8619)' }, async () => {
    const link = await session(quetzal, 2, 1);
    const { call } = link;
    assert.equal(call('recore_ext_link_slot_save', 0), E_STATE, 'no ring yet');
    assert.equal(call('recore_ext_link_slots_configure', 2), E_ARGUMENT);
    assert.equal(call('recore_ext_link_slots_configure', 35), E_ARGUMENT);
    assert.equal(call('recore_ext_link_slots_configure', 12), 0);
    assert.equal(call('recore_ext_link_slots_configure', 8), E_STATE, 'the ring is fixed until released');
    assert.equal(call('recore_ext_link_slot_frame', 0) >>> 0, FRAME_NONE);
    assert.equal(call('recore_ext_link_slot_hash', 0, 0n), 0n);
    assert.equal(call('recore_ext_link_slot_load', 0), E_STATE, 'empty slot');
    assert.equal(call('recore_ext_link_slot_save', 12), E_ARGUMENT);

    play(link, 2, 600);
    let checks = 0;
    for (let round = 0; round < 6; round += 1) {
        const start = link.frameNumber();
        const slot = round % 12;
        assert.equal(call('recore_ext_link_slot_save', slot), 0);
        assert.equal(call('recore_ext_link_slot_frame', slot) >>> 0, start);
        const slotHash = call('recore_ext_link_slot_hash', slot, 0n);
        assert.equal(slotHash, call('recore_ext_link_state_hash', 0n));
        const pointer = call('recore_ext_link_slot_data', slot);
        assert.equal(snapshotIdentity(link.module.HEAPU8.slice(pointer, pointer + call('recore_ext_link_state_size'))), snapshotIdentity(link.snapshot()));
        // the predicted 8 frames
        play(link, 2, 8, RUN_VIDEO | RUN_AUDIO, () => 0);
        const predicted = snapshotIdentity(link.snapshot());
        link.audio();
        // the confirmed inputs differ: back to the slot, replay with them, then compare with a straight run
        assert.equal(call('recore_ext_link_slot_load', slot), 0);
        assert.equal(link.frameNumber(), start);
        assert.equal(call('recore_ext_link_slot_hash', slot, 0n), slotHash, 'a slot hash is kept');
        play(link, 2, 7, RUN_VIDEO | RUN_REPLAY);
        play(link, 2, 1, RUN_VIDEO | RUN_AUDIO);
        const replayed = { state: snapshotIdentity(link.snapshot()), video: sha(Buffer.from(link.localFrame().buffer)), audio: sha(link.audio()) };
        assert.equal(call('recore_ext_link_slot_load', slot), 0);
        play(link, 2, 7, RUN_VIDEO);
        link.audio();
        play(link, 2, 1, RUN_VIDEO | RUN_AUDIO);
        const straight = { state: snapshotIdentity(link.snapshot()), video: sha(Buffer.from(link.localFrame().buffer)), audio: sha(link.audio()) };
        assert.deepEqual(replayed, straight, `round ${round}: replay converges (state, picture, audio)`);
        if (predicted !== straight.state) checks += 1;
        play(link, 2, 50);
    }
    assert.ok(checks > 0, 'the predicted frames really differed from the confirmed ones');
    // a loaded snapshot becomes slot 0 and empties the others
    const bytes = link.snapshot();
    const frame = link.frameNumber();
    assert.equal(link.load(bytes, frame), 0);
    assert.equal(call('recore_ext_link_slot_frame', 0) >>> 0, frame);
    assert.equal(call('recore_ext_link_slot_frame', 1) >>> 0, FRAME_NONE);
    assert.equal(call('recore_ext_link_slots_configure', 0), 0);
    assert.equal(call('recore_ext_link_slot_frame', 0) >>> 0, FRAME_NONE);
    assert.equal(call('recore_ext_link_slots_configure', 3), 0, 'a released ring can be configured again');
    link.close();
});

test('battery saves per seat, carried inside snapshots', { skip: !fireRed && 'needs REBIT_FIXTURES (246)' }, async () => {
    assert.ok(fireRed.sram && fireRed.sram.length === 131072, 'the FireRed fixture has a 128 KiB Flash save');
    const link = await recoreLink(artifact, { players: 2, localSeat: 0, games: [fireRed.rom, fireRed.rom], srams: [fireRed.sram, null], rtcEpochMs: EPOCH });
    const { call, module } = link;
    play(link, 2, 60);
    const saveOf = (seat) => {
        const size = call('recore_ext_link_save_size', seat);
        const pointer = call('recore_ext_link_save_data', seat);
        return pointer ? module.HEAPU8.slice(pointer, pointer + size) : new Uint8Array();
    };
    const seat0 = saveOf(0);
    assert.equal(seat0.length, 131072);
    assert.equal(sha(seat0), sha(fireRed.sram), 'seat 0 exports the save it loaded');
    const seat1 = saveOf(1);
    assert.notEqual(sha(seat1), sha(fireRed.sram), 'seat 1 has its own (empty) cartridge');
    assert.equal(call('recore_ext_link_save_size', 2), 0);
    assert.equal(call('recore_ext_link_save_data', 2), 0);

    // the snapshot carries each seat's save bytes after the players' auxiliary state
    const bytes = link.snapshot();
    const v = new DataView(bytes.buffer);
    const capacity0 = v.getUint32(72, true);
    const capacity1 = v.getUint32(76, true);
    assert.equal(capacity0, 131072);
    const saves = bytes.length - capacity0 - capacity1;
    assert.equal(sha(bytes.subarray(saves, saves + capacity0)), sha(seat0));
    assert.equal(sha(bytes.subarray(saves + capacity0, saves + capacity0 + seat1.length)), sha(seat1));
    link.close();
});

test('single player and a link session never share the instance at the same time', { skip: !fireRed && 'needs REBIT_FIXTURES (246)' }, async () => {
    const core = await loadArtifact(artifact);
    const { call } = core;
    assert.equal(call('recore_init'), 0);
    core.loadContent('/content/firered.gba', fireRed.rom);
    assert.equal(call('recore_ext_link_open', 2, 0), E_STATE);
    call('recore_unload');
    assert.equal(call('recore_ext_link_open', 2, 0), 0);
    const pointer = call('recore_alloc', fireRed.rom.length);
    core.module.HEAPU8.set(fireRed.rom, pointer);
    assert.equal(core.withString('/content/firered.gba', (path) => call('recore_load_game', path, pointer, fireRed.rom.length)), E_STATE);
    assert.equal(call('recore_load_no_game'), E_STATE);
    const rom = call('recore_alloc', fireRed.rom.length);
    core.module.HEAPU8.set(fireRed.rom, rom);
    assert.equal(call('recore_ext_link_load', 0, rom, fireRed.rom.length, 0, 0), 0);
    assert.equal(call('recore_ext_link_load', 1, rom, fireRed.rom.length, 0, 0), 0, 'one ROM buffer for both seats');
    assert.equal(call('recore_ext_link_run', 3), 0);
    assert.equal(call('recore_ext_link_close'), 0);
    // single player again, in the same instance
    core.loadContent('/content/firered.gba', fireRed.rom);
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(core.frame().width, 240);
    assert.equal(call('recore_ext_link_open', 2, 0), E_STATE);
    call('recore_deinit');
});

test('the link RTC is the frame-counter clock read as UTC, whatever the time zone', { skip: !quetzal && 'needs REBIT_FIXTURES (8619)' }, async () => {
    const zone = process.env.TZ;
    const results = [];
    try {
        for (const tz of ['Asia/Ho_Chi_Minh', 'America/New_York']) {
            process.env.TZ = tz;
            const link = await session(quetzal, 2, 0);
            play(link, 2, 300);
            const bytes = link.snapshot();
            results.push({ identity: snapshotIdentity(bytes), time: Buffer.from(bytes.subarray(RTC_TIME, RTC_TIME + 7)).toString('hex') });
            link.close();
        }
    } finally {
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
    }
    // BCD year, month, day, weekday, hour, minute, second latched by the game at boot: 2026-01-01 (Thursday) 00:00 UTC
    assert.equal(results[0].time, '26010104000000');
    assert.deepEqual(results[1], results[0]);
});

// build-cores' generated MULTI-mode SIO stress cartridges (derived from mgba-siolink's MPL-2.0 test
// ROM, no game data), when that checkout is next to this one: SIO traffic in 3P and 4P too
const sioRomModule = path.resolve(root, '../build-cores/scripts/lib/gba-sio-test-rom.mjs');
const sioRoms = existsSync(sioRomModule) ? await import(sioRomModule) : null;
const synthetic = (rom) => (sioRoms ? { rom, sram: null } : null);

const equivalence = [
    { name: 'FireRed', game: () => fireRed, players: 2, localSeat: 0 },
    { name: 'Quetzal', game: () => quetzal, players: 2, localSeat: 1 },
    { name: 'Kirby', game: () => kirby, players: 4, localSeat: 3 },
    ...[2, 3, 4].map((players) => ({ name: 'SIO stress (generated)', game: () => synthetic(sioRoms?.buildGbaSioTestRom()), players, localSeat: players - 1 })),
    { name: 'SIO + DMA FIFO audio (generated)', game: () => synthetic(sioRoms?.buildGbaSioTestRom({ directSoundDma: true })), players: 4, localSeat: 1 },
];
const FRAMES = Number(process.env.RECORE_LINK_EQUIVALENCE_FRAMES || 3600);

for (const row of equivalence) {
    const game = row.game();
    const skip = !game ? 'needs REBIT_FIXTURES' : !old13 ? 'needs gba-link-rollback-13 (REBIT_GBA_LINK_ROLLBACK_13)' : false;
    test(`equivalence with gba-link-rollback-13: ${row.name} ${row.players}P, ${FRAMES} frames`, { skip }, async () => {
        const options = { players: row.players, localSeat: row.localSeat, games: Array(row.players).fill(game.rom), srams: Array(row.players).fill(game.sram), rtcEpochMs: EPOCH };
        const reference = await rollback13(old13, options);
        const control = old13Rgb565 ? await rollback13(old13Rgb565, options) : null;
        const link = await recoreLink(artifact, { ...options, slots: 12 });
        let checkpoints = 0;
        let roundedPictures = 0;
        for (let frame = 0; frame < FRAMES; frame += 1) {
            for (let seat = 0; seat < row.players; seat += 1) {
                const keys = scriptedKeys(seat, frame);
                reference.input(seat, keys);
                control?.input(seat, keys);
                link.input(seat, keys);
            }
            reference.run(RUN_VIDEO | RUN_AUDIO);
            control?.run(RUN_VIDEO | RUN_AUDIO);
            link.run(RUN_VIDEO | RUN_AUDIO);
            const audio = link.audio();
            assert.equal(sha(audio), sha(reference.audio()), `${row.name} frame ${frame + 1}: local-seat audio`);
            if (control) control.audio();
            if ((frame + 1) % 60 !== 0) continue;
            checkpoints += 1;
            const at = `${row.name} ${row.players}P frame ${frame + 1}`;
            assert.equal(link.frameNumber(), reference.frameNumber(), `${at}: logical frame`);
            assert.equal(link.sioTransfers(), reference.sioTransfers(), `${at}: SIO transfers`);
            const ours = link.snapshot();
            const theirs = reference.snapshot();
            assert.equal(ours.length, theirs.length, `${at}: snapshot size`);
            assert.equal(snapshotIdentity(ours), snapshotIdentity(theirs), `${at}: whole-link state`);
            const picture = link.localFrame();
            const theirPicture = reference.localFrame();
            if (sha(Buffer.from(picture.buffer)) !== sha(Buffer.from(theirPicture.buffer))) {
                roundedPictures += 1;
                for (let i = 0; i < picture.length; i += 1) {
                    for (const shift of [0, 5, 10]) {
                        const delta = Math.abs(((picture[i] >> shift) & 31) - ((theirPicture[i] >> shift) & 31));
                        assert.ok(delta <= 1, `${at}: pixel ${i} differs by ${delta} (more than RGB565 rounding)`);
                    }
                }
            }
            if (control) {
                const theirs565 = control.module._mgba_demo_get_framebuffer(row.localSeat);
                const frame565 = link.frameInfo(row.localSeat);
                const heap = link.module.HEAPU8;
                const controlHeap = control.module.HEAPU8;
                for (let y = 0; y < 160; y += 1) {
                    const ourRow = heap.subarray(frame565.data + y * frame565.pitch, frame565.data + y * frame565.pitch + 480);
                    const theirRow = controlHeap.subarray(theirs565 + y * 512, theirs565 + y * 512 + 480);
                    assert.ok(Buffer.compare(Buffer.from(ourRow), Buffer.from(theirRow)) === 0, `${at}: RGB565 row ${y} equals build 13 compiled for RGB565`);
                }
            }
        }
        console.log(`equivalence ${row.name} ${row.players}P seat ${row.localSeat}: ${checkpoints} checkpoints, state and audio identical, SIO transfers ${link.sioTransfers()}, pictures within RGB565 rounding at ${roundedPictures}${control ? ', identical to build 13 compiled for RGB565' : ''}`);
        reference.close();
        control?.close();
        link.close();
    });
}

// Classic lockstep (link-mgba-2): a seat leaves a running room and the others keep playing.
test('classic lockstep: a seat leaves, the others keep playing, snapshots and replay stay exact', { skip: !fireRed }, async () => {
    const run = async () => {
        const link = await session(fireRed, 3);
        const { call } = link;
        const playSeats = (seats, frames) => {
            for (let i = 0; i < frames; i += 1) {
                const frame = link.frameNumber();
                for (const seat of seats) link.input(seat, scriptedKeys(seat, frame));
                link.run(RUN_VIDEO | RUN_AUDIO);
            }
        };
        playSeats([0, 1, 2], 300);
        assert.equal(call('recore_ext_link_attached'), 0b111);
        assert.equal(call('recore_ext_link_read_memory', 0, 0x080000b2, 1), 0x96, 'GBA header fixed byte');
        assert.equal(call('recore_ext_link_read_memory', 0, 0x080000b2, 3), 0, 'bad width');
        const sizeBefore = call('recore_ext_link_state_size');

        const frameBeforeDetach = link.frameNumber();
        assert.equal(call('recore_ext_link_detach', 2), 0);
        assert.equal(link.frameNumber(), frameBeforeDetach, 'frames keep counting when a seat leaves');
        assert.equal(call('recore_ext_link_attached'), 0b011);
        assert.equal(call('recore_ext_link_detach', 2), E_ARGUMENT, 'already gone');
        assert.equal(call('recore_ext_link_input', 2, link.frameNumber(), 0), E_ARGUMENT, 'no input for a gone seat');
        assert.equal(call('recore_ext_link_read_memory', 2, 0x080000b2, 1), 0);
        assert.equal(call('recore_ext_link_seat_hash', 2, 0), 0);
        assert.equal(call('recore_ext_link_frame', 2) !== 0, true, 'frame info stays addressable');
        assert.equal(call('recore_ext_link_state_size') < sizeBefore, true, 'the gone seat has no save bytes');

        playSeats([0, 1], 300);
        // snapshot round trip after the detach, and replay converges
        const frame = link.frameNumber();
        const snapshot = link.snapshot();
        assert.equal(snapshotLayout(snapshot).attachedMask, 0b011);
        const hash = call('recore_ext_link_state_hash', 0n);
        playSeats([0, 1], 120);
        const later = call('recore_ext_link_state_hash', 0n);
        assert.equal(link.load(snapshot, frame), 0);
        assert.equal(call('recore_ext_link_state_hash', 0n), hash);
        playSeats([0, 1], 120);
        assert.equal(call('recore_ext_link_state_hash', 0n), later, 'replay after the detach converges');

        const seatHash = call('recore_ext_link_seat_hash', 0, 0);
        assert.notEqual(seatHash, 0);
        assert.equal(call('recore_ext_link_seat_hash', 0, 0), seatHash, 'seat hash is stable');

        assert.equal(call('recore_ext_link_detach', 1), 0);
        assert.equal(call('recore_ext_link_detach', 0), E_STATE, 'the last seat stays');
        playSeats([0], 60);
        assert.equal(call('recore_ext_link_reset'), 0);
        playSeats([0], 60);
        const result = { hash: call('recore_ext_link_state_hash', 0n), seatHash, later };
        link.close();
        return result;
    };
    // the same room on two peers: identical
    assert.deepEqual(await run(), await run());
});

test('a spectator picks whose audio it hears; emulation is unaffected', { skip: !fireRed }, async () => {
    const hashes = [];
    for (const audioSeat of [0, 1]) {
        const link = await session(fireRed, 2, NO_SEAT);
        const { call } = link;
        assert.equal(call('recore_ext_link_audio_seat_get'), 0, 'a spectator hears seat 0 by default');
        assert.equal(call('recore_ext_link_audio_seat', 5), E_ARGUMENT);
        assert.equal(call('recore_ext_link_audio_seat', audioSeat), 0);
        assert.equal(call('recore_ext_link_audio_seat_get'), audioSeat);
        play(link, 2, 240);
        assert.ok(link.audio().length > 0, 'audio is produced');
        hashes.push(call('recore_ext_link_state_hash', 0n));
        link.close();
    }
    assert.equal(hashes[0], hashes[1]);
});

test('the published audio rate follows the game (FireRed switches to 65536 Hz)', { skip: !fireRed }, async () => {
    const link = await session(fireRed, 2, 0);
    const { call, core } = link;
    let samples = 0;
    let frames = 0;
    for (let i = 0; i < 900; i += 1) {
        play(link, 2, 1);
        if (i >= 300) {
            samples += call('recore_audio_available');
            frames += 1;
        }
        call('recore_audio_read', 100000);
    }
    const av = core.av();
    // what the core produced per frame must match the published rate
    const produced = (samples / frames) * av.fps;
    assert.ok(Math.abs(produced - av.sampleRate) / av.sampleRate < 0.02, `rate ${av.sampleRate}, produced ${produced.toFixed(0)} Hz`);
    assert.equal(av.sampleRate, 65536);
    link.close();
});
