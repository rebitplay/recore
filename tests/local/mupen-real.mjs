#!/usr/bin/env node
/*
 * Real-game checks of mupen64plus_recore_1 in headless Chromium (WebGL2 on SwiftShader), with the
 * staff fixtures in $REBIT_FIXTURES/mupen64plus/<gameId>/ (meta.json, ROM, production states and
 * saves). Nothing here is committed content; without the fixtures the script skips.
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures REBIT_CLIENT_DIR=../rebit-client node tests/local/mupen-real.mjs
 *
 * For each game: boot (picture, sound), every production state (loads, runs, picture, sound),
 * the production battery save restores and exports unchanged, analog stick, determinism, rollback
 * slots and ms/frame. Screenshots go to $REBIT_SHOTS (default /tmp/mupen-real) for a look by eye.
 * Production states are RetroArch RZIP → RASTATE → MEM, decoded here.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'mupen64plus') : null;
const out = path.join(root, 'build/out');
const shots = process.env.REBIT_SHOTS ?? '/tmp/mupen-real';
const artifact = 'mupen64plus_recore_1';
if (!fixtures || !existsSync(fixtures)) {
    console.log('skip: set REBIT_FIXTURES to the folder with mupen64plus/<gameId>/meta.json');
    process.exit(0);
}
if (!existsSync(path.join(out, `${artifact}.wasm`))) {
    console.log(`skip: build ${artifact} first (node tools/build.mjs recipes/mupen64plus.json)`);
    process.exit(0);
}
const clientDir = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const { chromium } = createRequire(path.join(clientDir, 'package.json'))('@playwright/test');

/** RetroArch RZIP or RASTATE (or raw) → the core's own state bytes. */
export function coreState(bytes) {
    let data = Buffer.from(bytes);
    if (data.subarray(0, 8).toString('latin1') === '#RZIPv\u0001#') {
        const parts = [];
        for (let offset = 20; offset < data.length; ) {
            const size = data.readUInt32LE(offset);
            parts.push(zlib.inflateSync(data.subarray(offset + 4, offset + 4 + size)));
            offset += 4 + size;
        }
        data = Buffer.concat(parts);
    }
    if (data.subarray(0, 8).toString('latin1') === 'RASTATE\u0001') {
        for (let offset = 8; offset + 8 <= data.length; ) {
            const id = data.subarray(offset, offset + 4).toString('latin1');
            const size = data.readUInt32LE(offset + 4);
            if (id === 'MEM ') return data.subarray(offset + 8, offset + 8 + size);
            offset += 8 + ((size + 7) & ~7);
        }
        throw new Error('RASTATE without a MEM block');
    }
    return data;
}

// production options (rebit-client buildRetroarchCoreConfig for N64)
const OPTIONS = {
    'mupen64plus-cpucore': 'pure_interpreter',
    'mupen64plus-rspmode': 'HLE',
    'mupen64plus-43screensize': '320x240',
    'mupen64plus-169screensize': '640x360',
    'mupen64plus-aspect': '4:3',
};

const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (body, type) => {
        response.writeHead(200, { 'content-type': type });
        response.end(body);
    };
    if (url.pathname === '/') return send('<!doctype html><body style="margin:0;background:#000"></body>', 'text/html');
    const file = url.pathname.startsWith('/out/') ? path.join(out, path.basename(url.pathname)) : null;
    if (!file || !existsSync(file)) {
        response.writeHead(404);
        return response.end();
    }
    send(readFileSync(file), file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
mkdirSync(shots, { recursive: true });

/** A page with the artifact loaded on a WebGL2 context, the game booted, helpers on window.n64. */
async function boot(rom, romName, sram) {
    const page = await browser.newPage();
    const logs = [];
    page.on('console', (message) => logs.push(message.text()));
    page.on('pageerror', (error) => logs.push(`pageerror: ${error.message}`));
    await page.goto(base);
    await page.evaluate(
        async ({ artifact, options, romName }) => {
            const { default: create } = await import(`/out/${artifact}.js`);
            const canvas = document.createElement('canvas');
            canvas.width = 640;
            canvas.height = 480;
            document.body.append(canvas);
            const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
            const lines = [];
            const M = await create({ print: (t) => lines.push(t), printErr: (t) => lines.push(t) });
            const call = (name, ...args) => M[`_${name}`](...args);
            const str = (value) => {
                const n = M.lengthBytesUTF8(value) + 1;
                const p = call('recore_alloc', n);
                M.stringToUTF8(value, p, n);
                return p;
            };
            const view = () => new DataView(M.HEAPU8.buffer);
            if (call('recore_init') !== 0) throw new Error('init');
            M.recoreWebGL = gl;
            if (call('recore_hw_attach') !== 0) throw new Error('attach');
            for (const [key, value] of Object.entries(options)) call('recore_option_set', str(key), str(value));
            const events = () => {
                const list = [];
                for (let p = call('recore_event_next'); p; p = call('recore_event_next')) {
                    list.push(`${view().getUint32(p + 8, true)}: ${M.UTF8ToString(p + 20)}`);
                    call('recore_event_pop');
                }
                return list;
            };
            window.n64 = {
                M,
                call,
                lines,
                events,
                load(bytes) {
                    const p = call('recore_alloc', bytes.length);
                    M.HEAPU8.set(bytes, p);
                    const result = call('recore_load_game', str(`/content/${romName}`), p, bytes.length);
                    if (result !== 0) throw new Error(`load ${result}: ${events().join('\n')}`);
                },
                setPort(buttons, analog = [0, 0, 0, 0, 0, 0]) {
                    const b = call('recore_input_block');
                    view().setUint32(b + 4, buttons >>> 0, true);
                    analog.forEach((value, i) => view().setInt16(b + 8 + i * 2, value, true));
                },
                run(frames, flags = 7) {
                    const t0 = performance.now();
                    for (let i = 0; i < frames; i += 1) if (call('recore_run_frame', flags) !== 0) throw new Error('run');
                    return (performance.now() - t0) / frames;
                },
                audioPeak() {
                    let peak = 0;
                    for (let n = call('recore_audio_read', 8192); n; n = call('recore_audio_read', 8192)) {
                        const pcm = new Int16Array(M.HEAPU8.buffer, call('recore_audio_buffer'), n * 2);
                        for (const s of pcm) peak = Math.max(peak, Math.abs(s));
                    }
                    return peak;
                },
                picture() {
                    const f = call('recore_hw_capture');
                    if (!f) return null;
                    const v = view();
                    const data = v.getUint32(f + 4, true);
                    const width = v.getUint32(f + 8, true);
                    const height = v.getUint32(f + 12, true);
                    const px = M.HEAPU8.slice(data, data + width * height * 4);
                    const colors = new Set();
                    let lit = 0;
                    const rgba = new Uint8ClampedArray(width * height * 4);
                    for (let i = 0; i < width * height; i += 1) {
                        const [b, g, r] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
                        rgba.set([r, g, b, 255], i * 4);
                        if (r + g + b > 48) lit += 1;
                        colors.add((r << 16) | (g << 8) | b);
                    }
                    const c = document.createElement('canvas');
                    c.width = width;
                    c.height = height;
                    c.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
                    return { width, height, lit: lit / (width * height), colors: colors.size, png: c.toDataURL('image/png') };
                },
                hw() {
                    const b = call('recore_hw');
                    const v = view();
                    return { state: v.getUint32(b + 4, true), type: v.getUint32(b + 8, true), resets: v.getUint32(b + 48, true) };
                },
                saveState() {
                    const size = call('recore_state_size');
                    const p = call('recore_alloc', size);
                    const written = call('recore_state_save', p, size);
                    const bytes = M.HEAPU8.slice(p, p + written);
                    call('recore_free', p);
                    return bytes;
                },
                loadState(bytes) {
                    const p = call('recore_alloc', bytes.length);
                    M.HEAPU8.set(bytes, p);
                    const result = call('recore_state_load', p, bytes.length);
                    call('recore_free', p);
                    return result;
                },
                hash: () => call('recore_state_hash', 0n).toString(16),
                sram() {
                    const p = call('recore_memory_data', 0);
                    return M.HEAPU8.slice(p, p + call('recore_memory_size', 0));
                },
                writeSram(bytes) {
                    M.HEAPU8.set(bytes, call('recore_memory_data', 0));
                },
                rdram(offset, length) {
                    const p = call('recore_memory_data', 2);
                    return Array.from(M.HEAPU8.slice(p + offset, p + offset + length));
                },
            };
        },
        { artifact, options: OPTIONS, romName },
    );
    // the ROM crosses as a transferable fetch from the page, not through evaluate's JSON
    await page.route('**/rom.bin', (route) => route.fulfill({ body: rom, contentType: 'application/octet-stream' }));
    await page.evaluate(async (sram) => {
        const rom = new Uint8Array(await (await fetch('/rom.bin')).arrayBuffer());
        window.n64.load(rom);
        if (sram) window.n64.writeSram(new Uint8Array(sram));
    }, sram ? Array.from(sram) : null);
    return { page, logs };
}

async function shot(page, label) {
    const picture = await page.evaluate(() => window.n64.picture());
    assert.ok(picture, `${label}: no hardware frame`);
    writeFileSync(path.join(shots, `${label}.png`), Buffer.from(picture.png.split(',')[1], 'base64'));
    return picture;
}

/** Sends a page-side Uint8Array of state bytes; state crosses as a fetch too (16 MB). */
async function pageLoadState(page, label, bytes) {
    await page.route(`**/state-${label}.bin`, (route) => route.fulfill({ body: Buffer.from(bytes), contentType: 'application/octet-stream' }));
    return page.evaluate(async (label) => {
        const bytes = new Uint8Array(await (await fetch(`/state-${label}.bin`)).arrayBuffer());
        return window.n64.loadState(bytes);
    }, label);
}

const results = [];
let failures = 0;
const check = async (label, fn) => {
    console.log(`… ${label}`);
    try {
        const value = await fn();
        results.push(`ok   ${label}${value ? `: ${value}` : ''}`);
    } catch (error) {
        failures += 1;
        results.push(`FAIL ${label}: ${error.message}`);
    }
};

const JOYPAD_A = 8;
const JOYPAD_START = 3;

for (const id of readdirSync(fixtures).sort()) {
    const dir = path.join(fixtures, id);
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const rom = readFileSync(path.join(dir, meta.rom));
    const tag = meta.name.replace(/[^A-Za-z0-9]+/g, '-');
    const sramEntry = meta.saves.find((save) => save.type === 'sram');
    const sram = sramEntry ? readFileSync(path.join(dir, sramEntry.file)) : null;
    const states = meta.saves.filter((save) => save.type === 'state');

    // boot from power-on: picture, sound, frame time
    await check(`${meta.name}: boots with picture and sound`, async () => {
        const { page, logs } = await boot(rom, meta.rom, null);
        try {
            const hw = await page.evaluate(() => window.n64.hw());
            assert.equal(hw.state, 2, 'render target ready');
            assert.equal(hw.type, 2, 'GLideN64 asks for OpenGL ES 2 (RETRO_HW_CONTEXT_OPENGLES2)');
            await page.evaluate(() => window.n64.run(600));
            // press Start a few times to get past the logos to a busy screen
            for (let i = 0; i < 4; i += 1) {
                await page.evaluate((start) => {
                    window.n64.setPort(1 << start);
                    window.n64.run(10);
                    window.n64.setPort(0);
                    window.n64.run(110);
                }, JOYPAD_START);
            }
            await page.evaluate(() => window.n64.audioPeak());
            const ms = await page.evaluate(() => window.n64.run(300));
            const peak = await page.evaluate(() => window.n64.audioPeak());
            const picture = await shot(page, `${tag}-boot`);
            assert.ok(picture.lit > 0.05 && picture.colors > 30, `picture lit ${picture.lit.toFixed(2)}, ${picture.colors} colors`);
            return `${picture.width}x${picture.height}, ${picture.colors} colors, audio peak ${peak}, ${ms.toFixed(2)} ms/frame`;
        } catch (error) {
            error.message += `\n${logs.slice(-10).join('\n')}`;
            throw error;
        } finally {
            await page.close();
        }
    });

    // production battery save: restores at boot and exports byte for byte as production persists it
    if (sram) {
        await check(`${meta.name}: production save (${sram.length} bytes) restores and exports unchanged`, async () => {
            const { page } = await boot(rom, meta.rom, sram);
            try {
                const size = await page.evaluate(() => window.n64.sram().length);
                assert.equal(size, sram.length, 'SAVE_RAM is the whole save_memory_data block, like the .srm');
                await page.evaluate(() => window.n64.run(600));
                const exported = Buffer.from(await page.evaluate(() => Array.from(window.n64.sram())));
                assert.ok(exported.equals(sram), 'the exported save equals the production save');
                return null;
            } finally {
                await page.close();
            }
        });
    }

    for (const save of states) {
        const label = `${tag}-${save.file.replace(/\.bin$/, '')}`;
        const state = coreState(readFileSync(path.join(dir, save.file)));
        await check(`${meta.name}: production state ${save.file} loads and runs`, async () => {
            const { page, logs } = await boot(rom, meta.rom, sram);
            try {
                // mupen64plus refuses states before its first frame (as with RetroArch's autoload)
                await page.evaluate(() => window.n64.run(1, 0));
                assert.equal(await pageLoadState(page, label, state), 0, 'recore_state_load');
                await page.evaluate(() => window.n64.audioPeak());
                const ms = await page.evaluate(() => window.n64.run(180));
                const peak = await page.evaluate(() => window.n64.audioPeak());
                const picture = await shot(page, label);
                assert.ok(picture.lit > 0.05 && picture.colors > 30, `picture lit ${picture.lit.toFixed(2)}, ${picture.colors} colors`);
                assert.ok(peak > 300, `audio peak ${peak}`);

                // determinism: the same inputs from the same state give the same state
                const script = () => {
                    const hashes = [];
                    for (let i = 0; i < 60; i += 1) {
                        window.n64.setPort(i % 20 < 10 ? 1 << 8 : 0, [i * 900 - 27000, 0, 0, 0, 0, 0]);
                        window.n64.run(1);
                    }
                    window.n64.setPort(0);
                    hashes.push(window.n64.hash());
                    return hashes[0];
                };
                // the state stays in the page (16 MB)
                assert.equal(await page.evaluate(() => (window.saved = window.n64.saveState()).length), 16789316);
                const reload = () => page.evaluate(() => window.n64.loadState(window.saved));
                const first = await page.evaluate(script);
                assert.equal(await reload(), 0);
                const second = await page.evaluate(script);
                assert.equal(second, first, 'same inputs, same state');

                // analog stick: full left and full right from the same state end in different game states
                const steer = async (x) => {
                    assert.equal(await reload(), 0);
                    return page.evaluate((x) => {
                        window.n64.setPort(0, [x, 0, 0, 0, 0, 0]);
                        window.n64.run(45);
                        window.n64.setPort(0);
                        return window.n64.hash();
                    }, x);
                };
                const left = await steer(-0x8000);
                const right = await steer(0x7fff);
                const still = await steer(0);
                assert.notEqual(left, right, 'the stick moves the game');
                assert.ok(left !== still || right !== still, 'the stick is read');

                // rollback slots hold the whole state
                const slots = await page.evaluate(() => {
                    const { call } = window.n64;
                    if (call('recore_slots_configure', 2) !== 0) return 'configure failed';
                    if (call('recore_slot_save', 1) !== 0) return 'save failed';
                    const at = window.n64.hash();
                    window.n64.run(30);
                    if (call('recore_slot_load', 1) !== 0) return 'load failed';
                    return window.n64.hash() === at ? 'ok' : 'slot state differs';
                });
                assert.equal(slots, 'ok');
                return `${picture.colors} colors, audio peak ${peak}, ${ms.toFixed(2)} ms/frame`;
            } catch (error) {
                error.message += `\n${logs.slice(-10).join('\n')}`;
                throw error;
            } finally {
                await page.close();
            }
        });
    }
}

await browser.close();
server.close();
console.log(results.join('\n'));
console.log(`screenshots: ${shots}`);
process.exit(failures ? 1 : 0);
