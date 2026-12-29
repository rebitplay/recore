#!/usr/bin/env node
/*
 * mupen64plus instruction fetch past the end of the ROM, instructions that crash a game, audio that leaves the game's memory alone, and the
 * same frames as the build before it (state hashes differ between builds 5 and 6: 5 swapped played audio in RDRAM).
 * Needs a browser with WebGL2, so it is run by hand:
 *
 *   REBIT_CLIENT_DIR=../rebit-client node tests/local/mupen-fetch.mjs [new.js] [old.js]
 *
 * Bounds: generated cartridges (tests/fixtures/n64-test-rom.mjs). Same frames: ROMs in $N64_ROMS
 * (<name>/rom.z64, optional *.bin production states), never committed: state hashes of the two builds
 * with the same inputs and a Reset, states each way between them. N64_BENCH=20 measures frame cost.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { AUDIO, CODE, DONE, JR_RA, LOOP, n64AudioRom, n64FetchRom, NOP, WORDS } from '../fixtures/n64-test-rom.mjs';
import { n64ThreadsRom, THREADS } from '../fixtures/n64-threads-rom.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const next = path.resolve(process.argv[2] ?? path.join(root, 'build/out/mupen64plus_recore_8.js'));
const previous = process.argv[3] ? path.resolve(process.argv[3]) : null;
const clientDir = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const { chromium } = createRequire(path.join(clientDir, 'package.json'))('@playwright/test');
const FRAMES = Number(process.env.N64_FRAMES ?? 900);

let rom = null;
const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const send = (body, type) => (response.writeHead(200, { 'content-type': type }), response.end(body));
    if (pathname === '/') return send('<!doctype html><body></body>', 'text/html');
    if (pathname === '/bytes') return send(Buffer.from(rom), 'application/octet-stream');
    const [, which, file] = pathname.split('/');
    const from = which === 'next' ? next : which === 'previous' ? previous : null;
    if (!from || !file) return response.writeHead(404), response.end();
    send(readFileSync(path.join(path.dirname(from), file)), file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
// the full browser: the headless shell crashes on a WASM trap instead of throwing
const browser = await chromium.launch({
    channel: 'chromium',
    args: process.env.N64_GL === 'software'
        ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'],
});

async function boot(which, bytes) {
    const page = await browser.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(base);
    rom = bytes;
    await page.evaluate(async ([which, file]) => {
        const { default: create } = await import(`/${which}/${file}`);
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
        const M = await create({ print() {}, printErr() {} });
        const call = (name, ...args) => M[`_${name}`](...args);
        const str = (value) => {
            const n = M.lengthBytesUTF8(value) + 1;
            const p = call('recore_alloc', n);
            M.stringToUTF8(value, p, n);
            return p;
        };
        const view = () => new DataView(M.HEAPU8.buffer);
        const put = (bytes) => {
            const p = call('recore_alloc', bytes.length);
            M.HEAPU8.set(bytes, p);
            return p;
        };
        const check = (name, result) => {
            if (result !== 0) throw new Error(`${name} ${result}`);
        };
        check('init', call('recore_init'));
        M.recoreWebGL = gl;
        check('attach', call('recore_hw_attach'));
        const options = {
            'mupen64plus-cpucore': 'pure_interpreter',
            'mupen64plus-rspmode': 'HLE',
            'mupen64plus-43screensize': '320x240',
            'mupen64plus-169screensize': '640x360',
            'mupen64plus-aspect': '4:3',
        };
        for (const [key, value] of Object.entries(options)) call('recore_option_set', str(key), str(value));
        const fetchBytes = async () => new Uint8Array(await (await fetch('/bytes')).arrayBuffer());
        const game = await fetchBytes();
        check('load', call('recore_load_game', str('/content/rom.z64'), put(game), game.length));
        window.n64 = {
            /** Same inputs for the same frame numbers; returns ms per frame and the slowest frame. */
            run(frames, from = 0, press = false) {
                let worst = 0;
                const t0 = performance.now();
                for (let i = from; i < from + frames; i += 1) {
                    const b = call('recore_input_block');
                    const buttons = press ? (i % 90 < 6 ? 1 << 3 : i % 40 < 5 ? 1 << 8 : 0) : 0;
                    view().setUint32(b + 4, buttons, true);
                    view().setInt16(b + 8, press ? ((i % 60) - 30) * 900 : 0, true);
                    const t = performance.now();
                    check('run', call('recore_run_frame', 7));
                    worst = Math.max(worst, performance.now() - t);
                }
                return { ms: (performance.now() - t0) / frames, worst };
            },
            /** How often the core reported the fault since the last call (the client reads these log lines). */
            again: 0,
            faults() {
                let count = 0;
                window.n64.again = 0;
                for (let p = call('recore_event_next'); p; p = call('recore_event_next')) {
                    const line = M.UTF8ToString(p + 20);
                    if (/^mupen64plus: (no memory at the program counter: [0-9A-F]+|the game crashed at: [0-9A-F]{8} \([0-9A-F]{8}\))$/.test(line)) count += 1;
                    if (/^mupen64plus: the game (started again|goes on)$/.test(line)) window.n64.again += 1;
                    call('recore_event_pop');
                }
                return count;
            },
            /** Runs up to `frames`, stops after the one the game crashes in: how many ran, and whether it crashed. */
            untilCrash(frames, from = 0, press = false) {
                const t0 = performance.now();
                for (let i = 0; i < frames; i += 1) {
                    window.n64.run(1, from + i, press);
                    if (window.n64.faults()) return { ran: i + 1, crashed: true, ms: (performance.now() - t0) / (i + 1) };
                }
                return { ran: frames, crashed: false, ms: (performance.now() - t0) / frames };
            },
            /** The cartridge's own save, as text to compare. */
            ingameSave() {
                const at = call('recore_memory_data', 0);
                return M.HEAPU8.slice(at, at + call('recore_memory_size', 0)).reduce((hash, byte) => (Math.imul(hash, 31) + byte) | 0, 0);
            },
            word: (offset) => view().getUint32(call('recore_memory_data', 2) + offset, true),
            /** Runs and returns the sound: how many stereo frames, a hash, and the loudest left and right sample. */
            sound(frames, from = 0, press = false) {
                call('recore_audio_clear');
                let count = 0;
                let hash = 0;
                const loudest = [0, 0];
                for (let f = from; f < from + frames; f += 1) {
                    window.n64.run(1, f, press);
                    for (let n = call('recore_audio_read', 8192); n; n = call('recore_audio_read', 8192)) {
                        const pcm = new Int16Array(M.HEAPU8.buffer, call('recore_audio_buffer'), n * 2);
                        count += n;
                        pcm.forEach((v, i) => {
                            hash = (Math.imul(hash, 31) + v) | 0;
                            if (Math.abs(v) > Math.abs(loudest[i & 1])) loudest[i & 1] = v;
                        });
                    }
                }
                return { count, hash, loudest };
            },
            hash: () => call('recore_state_hash', 0n).toString(16),
            reset: () => call('recore_reset'),
            save() {
                const size = call('recore_state_size');
                const p = call('recore_alloc', size);
                const written = call('recore_state_save', p, size);
                const bytes = M.HEAPU8.slice(p, p + written);
                call('recore_free', p);
                return bytes;
            },
            load(bytes) {
                const p = put(bytes);
                const result = call('recore_state_load', p, bytes.length);
                call('recore_free', p);
                return result;
            },
            fetchBytes,
        };
    }, [which, path.basename(which === 'next' ? next : previous)]);
    return page;
}

/** N64_BENCH=<rounds>: only frame cost, both builds from the same point, the order swapped every round. */
if (process.env.N64_BENCH) {
    const rounds = Number(process.env.N64_BENCH);
    const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
    for (const name of readdirSync(process.env.N64_ROMS).sort()) {
        if (process.env.N64_ONLY && !process.env.N64_ONLY.split(',').includes(name)) continue;
        const bytes = readFileSync(path.join(process.env.N64_ROMS, name, 'rom.z64'));
        const pages = { previous: await boot('previous', bytes), next: await boot('next', bytes) };
        const cost = { previous: [], next: [] };
        for (const page of Object.values(pages)) await page.evaluate(() => (window.n64.run(900, 0, true), (window.at = window.n64.save()), 0));
        for (let round = 0; round < rounds; round += 1)
            for (const which of round % 2 ? ['next', 'previous'] : ['previous', 'next'])
                cost[which].push(await pages[which].evaluate(() => (window.n64.load(window.at), window.n64.run(120, 0, true).ms)));
        const ratio = middle(cost.next.map((ms, i) => ms / cost.previous[i]));
        console.log(`${name}: ${middle(cost.previous).toFixed(3)} -> ${middle(cost.next).toFixed(3)} ms/frame, median ratio ${ratio.toFixed(3)}`);
        for (const page of Object.values(pages)) await page.close();
    }
    await browser.close();
    server.close();
    process.exit(0);
}

let failures = 0;
const inTime = (work) => Promise.race([work, new Promise((_, reject) => setTimeout(() => reject(new Error('hung for 90 s')), 90_000).unref())]);
async function check(label, body) {
    try {
        console.log(`ok   ${label}${await inTime(body()).then((v) => (v ? `: ${v}` : ''))}`);
    } catch (error) {
        failures += 1;
        console.log(`FAIL ${label}: ${error.message.split('\n').slice(0, 6).join(' | ')}`);
    }
}

const read = (page) =>
    page.evaluate((words) => Object.fromEntries(Object.entries(words).map(([k, o]) => [k, window.n64.word(o)])), WORDS);
const MB = 1 << 20;
const IBE = 6;
/** target, the exception it must raise (null: it returns), its EPC, and whether it was in a delay slot. */
const BOUNDS = [
    ['the last two words run', { target: 0x90000000 + MB - 8, tail: [JR_RA, NOP] }, null],
    ['the first word past the end', { target: 0x90000000 + MB }, 0x90000000 + MB],
    ['running off the end', { target: 0x90000000 + MB - 4, tail: [NOP] }, 0x90000000 + MB],
    ['a delay slot past the end', { target: 0x90000000 + MB - 4, tail: [JR_RA] }, 0x90000000 + MB - 4, true],
    ['a self-loop on the last word', { target: 0x90000000 + MB - 4, tail: [LOOP] }, 0x90000000 + MB - 4, true],
    ['uncached, past the end', { target: 0xb0000000 + MB }, 0xb0000000 + MB],
    ['far past the end', { target: 0x9f000000 }, 0x9f000000],
    ['the last address', { target: 0xbffffffc }, 0xbffffffc],
    ['no memory after RDRAM', { target: 0x80800000 }, 0x80800000],
    ['a size that is not whole words', { target: 0x90000000 + MB, size: MB + 2 }, 0x90000000 + MB],
    ['a 64 MB cartridge, last words', { target: 0x94000000 - 8, size: 64 * MB, tail: [JR_RA, NOP] }, null],
    ['a 64 MB cartridge, past the end', { target: 0x94000000, size: 64 * MB }, 0x94000000],
];
for (const [label, options, epc, delaySlot = false] of BOUNDS) {
    await check(label, async () => {
        const page = await boot('next', n64FetchRom(options));
        try {
            const { worst } = await page.evaluate(() => window.n64.run(60));
            const before = await read(page);
            if (epc === null) assert.deepEqual([before.returns, before.exceptions], [1, 0], 'returned, no exception');
            else {
                assert.equal(before.exceptions, 1, 'one exception');
                assert.equal((before.cause >>> 2) & 31, IBE, 'instruction bus error');
                assert.equal(before.cause >>> 31, delaySlot ? 1 : 0, 'delay slot bit');
                assert.equal(before.epc, epc >>> 0, 'EPC');
            }
            await page.evaluate(() => window.n64.run(30));
            const alive = await read(page);
            assert.ok(alive.heartbeat > before.heartbeat, 'the CPU goes on');
            // Reset (the core raises it about a second later): the cartridge boots again and gets the same result
            await page.evaluate(() => (window.n64.reset(), window.n64.run(150)));
            const again = await read(page);
            assert.equal(again.boots, 2, 'Reset boots again');
            if (epc !== null) assert.equal(again.exceptions, 2, 'the same exception after Reset');
            return `slowest frame ${worst.toFixed(0)} ms`;
        } finally {
            await page.close();
        }
    });
}
for (const [label, options] of [
    ['a game without a handler', { target: 0x9f000000, handler: 'none' }],
    ['a handler that returns to the bad address', { target: 0x9f000000, handler: 'return' }],
    ['the same from a delay slot', { target: 0x90000000 + MB - 4, tail: [JR_RA], handler: 'return' }],
]) await check(`${label}: frames still end, Reset still works, states load`, async () => {
    const page = await boot('next', n64FetchRom(options));
    try {
        const { ms, worst } = await page.evaluate(() => window.n64.run(120));
        assert.ok(worst < 1000, `slowest frame ${worst.toFixed(0)} ms`);
        const faults = () => page.evaluate(() => window.n64.faults());
        assert.equal(await faults(), 1, 'the fault is reported once, not every time around');
        assert.equal(await page.evaluate(() => window.n64.load(window.n64.save())), 0);
        await page.evaluate(() => window.n64.run(60));
        // without a handler this cartridge has slid back into its own program by then
        assert.equal(await faults(), options.handler === 'none' ? 0 : 1, 'reported again when a loaded state runs into it');
        await page.evaluate(() => (window.n64.reset(), window.n64.run(150)));
        assert.equal((await read(page)).boots, 2);
        assert.equal(await faults(), 1, 'reported again after Reset');
        return `${ms.toFixed(1)} ms/frame, slowest ${worst.toFixed(0)} ms`;
    } finally {
        await page.close();
    }
});
// builds before 8 stopped the CPU here for good: Reset did nothing, and the client saved the dead game over good states
for (const [name, word, code] of [['BREAK', 0x0000000d, 9], ['a reserved SPECIAL', 0x0000000e, 10], ['a reserved major opcode', 0x4c000000, 10], ['LLD, not implemented', 0xd0000000, 10]])
    for (const handler of ['record', 'repair', 'return', 'none']) await check(`${name}, handler: ${handler}`, async () => {
        const target = 0x90000000 + MB - 16;
        const page = await boot('next', n64FetchRom({ target, tail: [word, JR_RA, NOP, NOP], handler }));
        try {
            const { worst } = await page.evaluate(() => window.n64.run(60));
            assert.ok(worst < 1000, `slowest frame ${worst.toFixed(0)} ms`);
            const state = await read(page);
            if (handler === 'record') assert.deepEqual([state.exceptions, (state.cause >>> 2) & 31, state.epc, state.returns], [1, code, target, 0]);
            if (handler === 'repair') assert.equal(state.returns, 1, 'the program goes on after it');
            const told = await page.evaluate(() => window.n64.faults());
            assert.equal(told, handler === 'repair' ? 0 : 1, 'a crash is told once, a repaired one never');
            await page.evaluate(() => (window.n64.reset(), window.n64.run(150)));
            assert.equal((await read(page)).boots, 2, 'Reset boots again');
            const after = await page.evaluate(() => [window.n64.faults(), window.n64.again]);
            assert.deepEqual(after, [told, 1], 'the start is told, then the same crash');
        } finally {
            await page.close();
        }
    });
await check('a handler that repairs the instruction and runs it again: not a crash', async () => {
    const page = await boot('next', n64FetchRom({ target: CODE, code: [0x0000000d, JR_RA, NOP], handler: 'patch' }));
    try {
        await page.evaluate(() => window.n64.run(60));
        assert.deepEqual([(await read(page)).returns, await page.evaluate(() => window.n64.faults())], [1, 0]);
    } finally {
        await page.close();
    }
});
for (const [label, options] of [['', {}], [', with the same stack', { sameStack: true }], [', in its own copy of it (control)', { ownCode: true }]])
    await check(`a crashed thread stays a crash while another runs the same code${label}`, async () => {
        const page = await boot('next', n64ThreadsRom(options));
        try {
            await page.evaluate(() => window.n64.run(400));
            const told = await page.evaluate(() => [window.n64.faults(), window.n64.again]);
            const [on, b] = await page.evaluate((w) => [window.n64.word(w.aWentOn), window.n64.word(w.b)], THREADS);
            assert.ok(b > 1000 && on === 0, 'the other thread runs, the crashed one does not');
            assert.deepEqual(told, [1, 0]);
        } finally {
            await page.close();
        }
    });
// a trap instruction is nothing at all when its condition does not hold (0 != 0, 0 < 0, 0 >= 5)
await check('traps whose condition does not hold do nothing', async () => {
    const page = await boot('next', n64FetchRom({ target: CODE, code: [0x00000036, 0x00000032, 0x00000033, 0x040e0000, 0x04080005, 0x040c0005, JR_RA, 0x00000036] }));
    try {
        await page.evaluate(() => window.n64.run(60));
        const state = await read(page);
        assert.deepEqual([state.returns, state.exceptions, await page.evaluate(() => window.n64.faults())], [1, 0, 0]);
    } finally {
        await page.close();
    }
});
const playAudio = async (which) => {
    const page = await boot(which, n64AudioRom());
    try {
        const sound = await page.evaluate(() => window.n64.sound(60));
        const words = await page.evaluate(({ address, bytes }) => Array.from({ length: bytes / 2 }, (_, i) => window.n64.word(address + i * 4)), AUDIO);
        assert.ok((await read(page)).heartbeat > 0, 'the cartridge runs');
        return { sound, changed: words.filter((word) => word !== ((AUDIO.left << 16) | AUDIO.right) >>> 0).length };
    } finally {
        await page.close();
    }
};
await check('playing sound leaves the memory it is played from as the game wrote it', async () => {
    const { sound, changed } = await playAudio('next');
    assert.equal(changed, 0, `${changed} words changed`);
    assert.ok(sound.loudest[0] > 0x800 && sound.loudest[1] < -0x400, `left and right in place: ${sound.loudest}`);
    if (!previous) return null;
    const before = await playAudio('previous');
    assert.deepEqual(sound, before.sound, 'the same sound as the previous build');
    return `the same sound as the previous build, which changed ${before.changed} words`;
});
if (previous) {
    await check('control: the previous build stops on the same cartridge', async () => {
        const page = await boot('previous', n64FetchRom({ target: 0x9f000000 }));
        try {
            const message = await page.evaluate(() => {
                try {
                    window.n64.run(60);
                    return 'ran';
                } catch (error) {
                    return error.message;
                }
            });
            assert.match(message, /out of bounds|^ran$/); // builds before 4 stopped here
            return message;
        } finally {
            await page.close();
        }
    });
}

/** RetroArch RZIP / RASTATE to the core's own state bytes. */
function coreState(bytes) {
    let data = Buffer.from(bytes);
    if (data.subarray(0, 6).toString('latin1') === '#RZIPv') {
        const parts = [];
        for (let o = 20; o < data.length; o += 4 + data.readUInt32LE(o)) parts.push(zlib.inflateSync(data.subarray(o + 4, o + 4 + data.readUInt32LE(o))));
        data = Buffer.concat(parts);
    }
    if (data.subarray(0, 7).toString('latin1') !== 'RASTATE') return data;
    for (let o = 8; o + 8 <= data.length; o += 8 + ((data.readUInt32LE(o + 4) + 7) & ~7))
        if (data.subarray(o, o + 4).toString('latin1') === 'MEM ') return data.subarray(o + 8, o + 8 + data.readUInt32LE(o + 4));
    throw new Error('RASTATE without a MEM block');
}

const roms = process.env.N64_ROMS;
if (previous && roms && existsSync(roms)) {
    for (const name of readdirSync(roms).sort()) {
        const file = path.join(roms, name, 'rom.z64');
        if (!existsSync(file)) continue;
        const bytes = readFileSync(file);
        const pages = {};
        const both = async (fn, arg) => [await pages.previous.evaluate(fn, arg), await pages.next.evaluate(fn, arg)];
        const same = async (at) => {
            const [a, b] = await both(() => window.n64.hash());
            assert.equal(b, a, `state hash ${at}`);
            const [saveA, saveB] = await both(() => window.n64.ingameSave());
            assert.equal(saveB, saveA, `in-game save ${at}`);
        };
        // `press`: Start and A too. A test cartridge may crash on purpose then: both builds must tell it in the same
        // frame with the same frames before it; after it only what a player keeps must be the same (the save, a Reset
        // that starts the game, good states), as a crashed game's interrupts may come at another instruction.
        for (const press of [false, true]) await check(`${name}, ${press ? 'Start and A' : 'no buttons'}: same frames, Reset, states both ways`, async () => {
            for (const which of ['previous', 'next']) {
                await pages[which]?.close();
                pages[which] = await boot(which, bytes);
            }
            const times = [];
            let crash = null;
            await both(() => window.n64.run(1).ms); // mupen64plus takes a state only after its first frame
            const play = async (frames, from, buttons, at) => {
                await both(() => ((window.start = window.n64.save()), 0));
                const [a, b] = await both(([n, f, p]) => window.n64.untilCrash(n, f, p), [frames, from, buttons]);
                times.push([a.ms, b.ms]);
                assert.deepEqual([b.ran, b.crashed], [a.ran, a.crashed], `the crash ${at}`);
                if (!a.crashed) return same(at);
                crash = `crashes on purpose in frame ${from + a.ran}`;
                assert.ok(buttons, `a crash without buttons ${at}`);
                assert.deepEqual(await both(() => window.n64.load(window.start)), [0, 0]);
                await both(([n, f]) => window.n64.untilCrash(n, f, true), [a.ran - 1, from]);
                await same(`in the frame before the crash ${at}`);
                await both(([n, f]) => window.n64.untilCrash(n, f, true), [1, from + a.ran - 1]);
                const saves = await both(() => window.n64.ingameSave());
                assert.equal(saves[1], saves[0], 'in-game save after the crash');
                // Both start again, with the save as it was. The cartridge may crash again by itself (n64SaveRom reads the
                // button it left in RDRAM): on both, then. That Reset leads to a clean start is tested with BREAK above.
                const resets = await both(() => {
                    window.n64.reset();
                    window.n64.run(1);
                    const before = window.n64.hash();
                    const { crashed } = window.n64.untilCrash(150, 0, false);
                    return { crashed, runs: before !== window.n64.hash(), save: window.n64.ingameSave() };
                });
                assert.deepEqual(resets[1], resets[0], 'Reset after the crash');
                assert.deepEqual([resets[1].runs, resets[1].save], [true, saves[0]]);
                assert.equal(await pages.next.evaluate(() => (window.n64.reset(), window.n64.run(150), window.n64.faults(), window.n64.again)), 1, 'Reset is told');
                // on from before the crash, without the button that causes it
                assert.deepEqual(await both(() => window.n64.load(window.start)), [0, 0]);
                await both((n) => window.n64.run(n, 0, false).ms, frames);
                return same(`from the state before the crash ${at}`);
            };
            for (let from = 0; from < FRAMES; from += FRAMES / 3) await play(FRAMES / 3, from, press, `after ${from + FRAMES / 3} frames`);
            await both(() => window.n64.reset());
            await play(FRAMES / 3, 0, press && !crash, 'after Reset');
            for (const [from, to] of [['previous', 'next'], ['next', 'previous']]) {
                const state = Buffer.from(await pages[from].evaluate(() => {
                    const bytes = window.n64.save();
                    let text = '';
                    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
                    return btoa(text);
                }), 'base64');
                rom = state;
                for (const page of [pages.previous, pages.next])
                    assert.equal(await page.evaluate(async () => window.n64.load(await window.n64.fetchBytes())), 0, `${from} state in ${to}`);
                await play(120, 0, press && !crash, `120 frames after a ${from} state`);
            }
            const stored = readdirSync(path.join(roms, name)).filter((f) => f.startsWith('state-'));
            for (const f of stored) {
                rom = coreState(readFileSync(path.join(roms, name, f)));
                for (const page of [pages.previous, pages.next])
                    assert.equal(await page.evaluate(async () => window.n64.load(await window.n64.fetchBytes())), 0, f);
                await play(180, 0, press && !crash, `after ${f}`);
            }
            const median = (i) => times.map((t) => t[i]).sort((a, b) => a - b)[times.length >> 1].toFixed(2);
            return `${median(0)} -> ${median(1)} ms/frame, ${stored.length} stored states${crash ? `, ${crash}` : ''}`;
        });
        for (const page of Object.values(pages)) await page.close();
    }
}
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
