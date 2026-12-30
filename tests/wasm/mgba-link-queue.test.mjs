/*
 * The GBA link's event queue when it fills up, on generated cartridges only (no fixtures needed):
 *   node --test tests/wasm/mgba-link-queue.test.mjs
 *
 * A console has 8 link event slots. While a guest holds B, gba-link-rom.mjs switches SIO mode in a
 * tight loop, which used every slot of the others; up to build 13 the next event was then written
 * through a null pointer. The comparisons with the build before the fix need its artifact:
 *   RECORE_MGBA_BASELINE=/path/to/mgba_recore_13.js
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    GBA_LINK_BAD,
    GBA_LINK_HASH,
    GBA_LINK_STORMS,
    GBA_LINK_TRANSFERS,
    GBA_LINK_VALID,
    KEY_STORM,
    gbaLinkRom,
} from '../fixtures/gba-link-rom.mjs';
import { RUN_AUDIO, RUN_REPLAY, RUN_VIDEO, recoreLink, sha, snapshotLayout } from './mgba-link.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { build } = JSON.parse(readFileSync(path.join(root, 'recipes/mgba.json'), 'utf8'));
const artifact = process.env.RECORE_MGBA_ARTIFACT || path.join(root, `build/out/mgba_recore_${build}.js`);
const skip = !existsSync(artifact) && 'build the mgba artifact first';
const baseline = process.env.RECORE_MGBA_BASELINE || '';
const skipBaseline = skip || (!existsSync(baseline) && 'needs RECORE_MGBA_BASELINE');

const EPOCH = Date.UTC(2026, 0, 1);
const SLOTS = 8;
const DRIVER_STATE = 0x1f0;
const GUESTS = 0b1110;

const open = (js, rom, players) => recoreLink(js, { players, localSeat: 0, games: Array(players).fill(rom), rtcEpochMs: EPOCH });

/** One frame; seats in `mask` storm during frames [from, to). */
function step(link, players, { mask = 0, from = 0, to = 0 } = {}, flags = RUN_VIDEO | RUN_AUDIO) {
    const frame = link.frameNumber();
    for (let seat = 0; seat < players; seat += 1) link.input(seat, (mask >> seat) & 1 && frame >= from && frame < to ? KEY_STORM : 0);
    link.run(flags);
}

const word = (link, seat, address) =>
    (link.call('recore_ext_link_read_memory', seat, address, 2) | (link.call('recore_ext_link_read_memory', seat, address + 2, 2) << 16)) >>> 0;

const results = (link, seat) => ({
    transfers: word(link, seat, GBA_LINK_TRANSFERS),
    hash: word(link, seat, GBA_LINK_HASH),
    bad: word(link, seat, GBA_LINK_BAD),
    storms: word(link, seat, GBA_LINK_STORMS),
    valid: [0, 1, 2, 3].map((from) => word(link, seat, GBA_LINK_VALID + from * 4)),
});

/** Each seat's queued event count and whether it waits for a full queue, from the snapshot's driver states. */
function queues(snapshot) {
    const { players, seats } = snapshotLayout(snapshot);
    const view = new DataView(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength);
    return seats.map((_, seat) => {
        const flags = view.getUint32(seats[players - 1].end + seat * DRIVER_STATE + 4, true);
        return { queued: (flags >>> 3) & 0xf, throttled: Boolean((flags >>> 22) & 1) };
    });
}

const lowMemory = (link) => sha(link.module.HEAPU8.slice(0, 1024));

// The fastest storms measured to stay within the slots: at most 7, 8 and 6 events queued.
const BUSIEST_HOLD = { 2: 1600, 3: 2800, 4: 6000 };

// Ordinary play, and mode switching at rates that stay within the 8 slots or just reach them.
for (const players of [2, 3, 4]) {
    test(`${players}P: identical to the previous build while no queue is over ${SLOTS} events`, { skip: skipBaseline }, async () => {
        for (const [name, options, storm] of [
            ['fast exchanges', { baud: 3 }, {}],
            ['slow exchanges and streamed sound', { baud: 0, soundDma: true }, {}],
            ['mode switches', { baud: 3, hold: BUSIEST_HOLD[players] }, { mask: GUESTS, from: 20, to: 160 }],
        ]) {
            const rom = gbaLinkRom(options);
            const [now, before] = await Promise.all([open(artifact, rom, players), open(baseline, rom, players)]);
            for (let i = 0; i < 180; i += 1) {
                step(now, players, storm);
                step(before, players, storm);
                assert.equal(sha(now.snapshot()), sha(before.snapshot()), `${name}: frame ${i}`);
            }
            assert.deepEqual(now.audio(), before.audio(), name);
            assert.deepEqual(now.localFrame(), before.localFrame(), name);
            assert.ok(results(now, 0).transfers > 100, name);
            if (storm.mask) assert.ok(results(now, 1).storms > 50, 'it did switch modes');
            else for (let seat = 0; seat < players; seat += 1) assert.equal(results(now, seat).bad, 0);
            now.close();
            before.close();
        }
    });
}

for (const players of [2, 3, 4]) {
    for (const [storm, mask] of [['cpu', GUESTS], ['stm', GUESTS], ['dma', GUESTS], ['dma', 0b1111]]) {
        const who = mask & 1 ? 'every seat' : 'the guests';
        test(`${players}P: full queues (${storm}, ${who}) neither stop the room nor touch memory, and the link recovers`, { skip }, async () => {
            const link = await open(artifact, gbaLinkRom({ baud: 0, storm }), players);
            const low = lowMemory(link);
            const window = { mask, from: 20, to: 60 };
            for (let i = 0; i < 70; i += 1) step(link, players, window);
            assert.equal(lowMemory(link), low, 'nothing was written through a null pointer');
            const before = Array.from({ length: players }, (_, seat) => results(link, seat));
            for (let seat = 0; seat < players; seat += 1) {
                if ((mask >> seat) & 1) assert.ok(before[seat].storms > 1000, `seat ${seat} kept running (${before[seat].storms})`);
            }
            for (let i = 0; i < 120; i += 1) step(link, players);
            const after = Array.from({ length: players }, (_, seat) => results(link, seat));
            const exchanged = after[0].transfers - before[0].transfers;
            assert.ok(exchanged > 200, `exchanges after the storm: ${exchanged}`);
            for (let seat = 0; seat < players; seat += 1) {
                assert.equal(after[seat].bad, before[seat].bad, `seat ${seat}: every word is right again`);
                assert.ok(Math.abs(after[seat].transfers - before[seat].transfers - exchanged) <= 1, `seat ${seat} saw every exchange`);
                for (let from = 0; from < players; from += 1) {
                    assert.equal(after[seat].valid[from] - before[seat].valid[from], after[seat].transfers - before[seat].transfers, `seat ${seat} from ${from}`);
                }
            }
            link.close();
        });
    }
}

for (const players of [2, 3, 4]) {
    test(`${players}P: rollback and a second instance agree while queues are full`, { skip }, async () => {
        let overfull = 0;
        let throttled = 0;
        for (const options of [{ baud: 0 }, { baud: 1, storm: 'stm', soundDma: true }, { baud: 0, holdFirst: 600 }]) {
            const rom = gbaLinkRom(options);
            const link = await open(artifact, rom, players);
            const other = await open(artifact, rom, players);
            const window = { mask: GUESTS, from: 10, to: 70 };
            for (let i = 0; i < 90; i += 1) {
                const frame = link.frameNumber();
                const saved = link.snapshot();
                for (const queue of queues(saved)) {
                    overfull += queue.queued > SLOTS;
                    throttled += queue.throttled;
                }
                const ahead = 1 + (i % 4);
                for (let j = 0; j < ahead; j += 1) step(link, players, window);
                const expected = sha(link.snapshot());
                assert.equal(link.load(saved, frame), 0);
                assert.equal(sha(link.snapshot()), sha(saved), `frame ${frame}: load then save`);
                for (let j = 0; j < ahead; j += 1) step(link, players, window, RUN_REPLAY);
                assert.equal(sha(link.snapshot()), expected, `frame ${frame}: replayed ${ahead}`);
                if (i % 5 === 0) {
                    assert.equal(other.load(saved, frame), 0);
                    for (let j = 0; j < ahead; j += 1) step(other, players, window);
                    assert.equal(sha(other.snapshot()), expected, `frame ${frame}: another instance`);
                }
                assert.equal(link.load(saved, frame), 0);
                step(link, players, window);
            }
            link.close();
            other.close();
        }
        // with two seats only the clock owner falls behind, and it handles its queue by the end of a frame
        if (players > 2) assert.ok(overfull > 0, 'snapshots were taken with more events than slots');
        if (players > 2) assert.ok(throttled > 0, 'snapshots were taken with a seat held back');
    });
}

test('a seat leaves while the queues are full and the others keep playing', { skip }, async () => {
    for (const leaver of [0, 1, 3]) {
        const link = await open(artifact, gbaLinkRom({ baud: 0 }), 4);
        const window = { mask: GUESTS, from: 10, to: 60 };
        for (let i = 0; i < 30; i += 1) step(link, 4, window);
        assert.equal(link.call('recore_ext_link_detach', leaver), 0);
        const run = (frames) => {
            for (let i = 0; i < frames; i += 1) {
                const frame = link.frameNumber();
                for (let seat = 0; seat < 4; seat += 1) {
                    if (seat !== leaver) link.input(seat, (window.mask >> seat) & 1 && frame < window.to ? KEY_STORM : 0);
                }
                link.run();
            }
        };
        run(60);
        const seats = [0, 1, 2, 3].filter((seat) => seat !== leaver);
        const before = seats.map((seat) => results(link, seat).transfers);
        run(60);
        seats.forEach((seat, i) => assert.ok(results(link, seat).transfers > before[i] + 50, `seat ${leaver} left: seat ${seat} still exchanges`));
        link.close();
    }
});

test('snapshots move both ways between this build and the previous one', { skip: skipBaseline }, async () => {
    for (const players of [2, 3, 4]) {
        for (const options of [{ baud: 3 }, { baud: 0, soundDma: true }]) {
            const rom = gbaLinkRom(options);
            for (const [from, to] of [[artifact, baseline], [baseline, artifact]]) {
                const [source, target] = await Promise.all([open(from, rom, players), open(to, rom, players)]);
                for (let i = 0; i < 40; i += 1) step(source, players);
                const saved = source.snapshot();
                assert.equal(target.load(saved, source.frameNumber()), 0);
                assert.equal(sha(target.snapshot()), sha(saved), 'same bytes after a load');
                for (let i = 0; i < 60; i += 1) {
                    step(source, players);
                    step(target, players);
                }
                assert.equal(sha(target.snapshot()), sha(source.snapshot()), `${players}P, 60 frames later`);
                source.close();
                target.close();
            }
        }
    }
});
