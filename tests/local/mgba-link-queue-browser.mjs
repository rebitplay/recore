/*
 * Local browser proof (not CI) of a GBA rollback room whose link event queues fill up, on generated
 * cartridges. Two Chromium contexts play the same 2/3/4-seat room as different devices: each knows
 * its own keys at once and everyone else's DELAY frames late, predicts, and rolls back. Guests hold
 * the mode-switch key on and off all the time. Both must confirm the same state at every checkpoint.
 *
 *   PLAYWRIGHT=/path/to/rebit-client/node_modules/@playwright/test/index.mjs \
 *     node tests/local/mgba-link-queue-browser.mjs build/out/mgba_recore_14.js [frames] [baseline.js]
 *
 * With a baseline artifact it also times ordinary play on both, in alternating runs.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { gbaLinkRom } from '../fixtures/gba-link-rom.mjs';

const [artifact, frameArgument = '1800', baseline] = process.argv.slice(2);
const FRAMES = Number(frameArgument);
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');

const files = {
    '/new.js': artifact,
    '/new.wasm': artifact.replace(/\.js$/, '.wasm'),
    ...(baseline ? { '/old.js': baseline, '/old.wasm': baseline.replace(/\.js$/, '.wasm') } : {}),
};
const types = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((request, response) => {
    if (request.url === '/') return response.setHeader('content-type', 'text/html').end('<!doctype html><canvas width="240" height="160"></canvas>');
    const file = files[request.url];
    if (!file) return response.writeHead(404).end();
    return response.setHeader('content-type', types[path.extname(request.url)]).end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

/** Runs in the page: opens a room on /<name>.js. */
async function setup({ name, rom, players, localSeat }) {
    const { default: create } = await import(`/${name}.js`);
    const module = await create({ wasmBinary: await (await fetch(`/${name}.wasm`)).arrayBuffer(), print() {}, printErr() {} });
    const call = (fn, ...args) => module[`_recore_${fn}`](...args);
    const ok = (fn, ...args) => {
        const result = call(fn, ...args);
        if (result !== 0) throw new Error(`${fn} returned ${result}, link error ${call('ext_link_last_error')}`);
    };
    ok('ext_link_open', players, localSeat);
    ok('ext_link_set_rtc_epoch', 1767225600000n);
    const pointer = call('alloc', rom.length);
    module.HEAPU8.set(rom, pointer);
    for (let seat = 0; seat < players; seat += 1) ok('ext_link_load', seat, pointer, rom.length, 0, 0);
    globalThis.room = { module, call, ok, players, localSeat };
}

async function rollbackRoom({ frames, delay }) {
    const { module, call, ok, players, localSeat } = globalThis.room;
    // every guest switches modes for 40 of every 97 frames, at its own offset
    const keys = (seat, frame) => (seat > 0 && frame > 20 && (frame + seat * 13) % 97 < 40 ? 2 : 0);
    const size = call('ext_link_state_size');
    const ring = Array.from({ length: delay + 2 }, () => call('alloc', size));
    const low = module.HEAPU8.slice(0, 1024);
    const used = [];
    const hashes = [];
    const times = [];
    let rollbacks = 0;
    const run = (frame, known, flags) => {
        used[frame] = [];
        for (let seat = 0; seat < players; seat += 1) {
            const held = seat === localSeat || frame <= known ? keys(seat, frame) : keys(seat, Math.max(known, 0));
            used[frame][seat] = held;
            ok('ext_link_input', seat, frame, held);
        }
        ok('ext_link_run', flags);
    };
    const save = (frame) => {
        if (call('ext_link_state_save', ring[frame % ring.length], size) !== size) throw new Error('state_save failed');
    };
    for (let frame = 0; frame < frames; frame += 1) {
        const started = performance.now();
        const known = frame - delay; // the newest frame of the others' keys
        if (known >= 0 && used[known].some((held, seat) => held !== keys(seat, known))) {
            rollbacks += 1;
            ok('ext_link_state_load', ring[known % ring.length], size, known);
            for (let again = known; again < frame; again += 1) {
                save(again);
                run(again, known, 16);
            }
        }
        // the state before `known` is confirmed by now
        if (known >= 0 && known % 60 === 0) {
            const at = ring[known % ring.length];
            const digest = await crypto.subtle.digest('SHA-256', module.HEAPU8.slice(at, at + size));
            hashes.push([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''));
        }
        save(frame);
        run(frame, known, 3);
        while (call('audio_read', 8192));
        times.push(performance.now() - started);
        if (frame % 120 === 0) await new Promise((resolve) => setTimeout(resolve));
    }
    const word = (address) => call('ext_link_read_memory', localSeat, address, 2);
    times.sort((a, b) => a - b);
    return {
        hashes,
        rollbacks,
        lowMemoryClean: low.every((byte, i) => module.HEAPU8[i] === byte),
        exchanges: call('ext_link_sio_transfers'),
        storms: word(0x0300000c),
        p50: times[times.length >> 1],
        p99: times[Math.floor(times.length * 0.99)],
    };
}

async function ordinary({ frames }) {
    const { call, ok, players } = globalThis.room;
    const started = performance.now();
    for (let i = 0; i < frames; i += 1) {
        for (let seat = 0; seat < players; seat += 1) ok('ext_link_input', seat, i, 0);
        ok('ext_link_run', 3);
        while (call('audio_read', 8192));
    }
    return (performance.now() - started) / frames;
}

const browser = await chromium.launch({ channel: process.env.CHANNEL });
let failed = false;
const newPage = async (options) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log('page error', error.message));
    await page.goto(url);
    await page.evaluate(setup, options);
    return page;
};
try {
    for (const players of [2, 3, 4]) {
        const rom = [...gbaLinkRom({ baud: 1, soundDma: true })];
        const seats = [0, players - 1];
        const pages = await Promise.all(seats.map((localSeat) => newPage({ name: 'new', rom, players, localSeat })));
        const [a, b] = await Promise.all(pages.map((page) => page.evaluate(rollbackRoom, { frames: FRAMES, delay: 6 })));
        const same = a.hashes.length > 5 && a.hashes.every((hash, i) => hash === b.hashes[i]);
        const pass = same && a.lowMemoryClean && b.lowMemoryClean && a.rollbacks > 20 && b.storms > 0;
        failed ||= !pass;
        const show = ({ hashes, ...rest }) => JSON.stringify(rest);
        console.log(`${pass ? 'PASS' : 'FAIL'} ${players}P: ${a.hashes.length} checkpoints ${same ? 'equal' : 'DIFFERENT'}\n  seat ${seats[0]} ${show(a)}\n  seat ${seats[1]} ${show(b)}`);
        for (const page of pages) await page.context().close();
    }
    if (baseline) {
        for (const players of [2, 3, 4]) {
            const rom = [...gbaLinkRom({ baud: 3 })];
            const cost = { old: [], new: [] };
            for (const name of ['old', 'new', 'new', 'old', 'old', 'new', 'new', 'old']) {
                const page = await newPage({ name, rom, players, localSeat: 0 });
                cost[name].push(await page.evaluate(ordinary, { frames: 900 }));
                await page.context().close();
            }
            const median = (list) => list.sort((x, y) => x - y)[list.length >> 1].toFixed(3);
            console.log(`ordinary play ${players}P: old ${median(cost.old)} ms/frame, new ${median(cost.new)} ms/frame`);
        }
    }
} finally {
    await browser.close();
    server.close();
}
process.exitCode = failed ? 1 : 0;
