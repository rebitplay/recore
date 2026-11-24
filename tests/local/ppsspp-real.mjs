#!/usr/bin/env node
/*
 * Real-game checks of ppsspp_recore_<build> in headless Chromium (WebGL2, shared memory), with a
 * game image the staff keep outside the repo: $REBIT_FIXTURES/ppsspp/game.iso (or .cso / .chd).
 * PPSSPP's own system files (fonts, atlases, compat.ini) come from its checkout's assets/.
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures REBIT_CLIENT_DIR=../rebit-client node tests/local/ppsspp-real.mjs
 *
 * Checks: info and AV, boot to a picture, input reaching the game (into play, with sound), a save state that
 * loads back the same frame and keeps running (repeatedly), the memory stick under /saves, and
 * ms/frame. PPSSPP is not deterministic across a state load (its emu thread and GPU thread run on
 * their own), so there is no determinism check: PSP stays out of lockstep and rollback.
 * Screenshots go to $REBIT_SHOTS (default /tmp/ppsspp-real). REBIT_GPU=1 uses the real GPU.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/ppsspp.json'), 'utf8'));
const artifact = process.env.REBIT_ARTIFACT ?? `ppsspp_recore_${recipe.build}`;
const out = path.join(root, 'build/out');
const shots = process.env.REBIT_SHOTS ?? '/tmp/ppsspp-real';
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'ppsspp') : null;
const game = fixtures && existsSync(fixtures) ? readdirSync(fixtures).find((name) => /\.(iso|cso|chd)$/i.test(name)) : null;
if (!game) {
    console.log('skip: put a PSP game image (.iso, .cso or .chd) in $REBIT_FIXTURES/ppsspp/');
    process.exit(0);
}
if (!existsSync(path.join(out, `${artifact}.wasm`))) {
    console.log(`skip: build ${artifact} first (node tools/build.mjs recipes/ppsspp.json)`);
    process.exit(0);
}
const assetsDir = path.resolve(root, process.env.REBIT_PPSSPP_ASSETS ?? path.join(recipe.source.checkout, 'assets'));
const SYSTEM_FILES = ['ppge_atlas.zim', 'font_atlas.zim', 'asciifont_atlas.zim', 'compat.ini'].concat(
    readdirSync(path.join(assetsDir, 'flash0/font')).filter((name) => name.endsWith('.pgf')).map((name) => `flash0/font/${name}`),
);
const clientDir = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const { chromium } = createRequire(path.join(clientDir, 'package.json'))('@playwright/test');

const gamePath = path.join(fixtures, game);
const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const headers = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
    let file = null;
    let type = 'application/octet-stream';
    if (url.pathname === '/') {
        response.writeHead(200, { ...headers, 'content-type': 'text/html' });
        return response.end('<!doctype html><body style="margin:0;background:#000"></body>');
    }
    if (url.pathname.startsWith('/out/')) {
        file = path.join(out, path.basename(url.pathname));
        type = file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
    } else if (url.pathname === '/game') {
        file = gamePath;
    } else if (url.pathname.startsWith('/assets/')) {
        file = path.join(assetsDir, decodeURIComponent(url.pathname.slice('/assets/'.length)));
        if (!file.startsWith(assetsDir)) file = null;
    }
    if (!file || !existsSync(file)) {
        response.writeHead(404, headers);
        return response.end();
    }
    response.writeHead(200, { ...headers, 'content-type': type, 'content-length': statSync(file).size });
    response.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const gpu = process.env.REBIT_GPU === '1';
const browser = await chromium.launch({
    args: gpu ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan', '--enable-features=Vulkan'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
mkdirSync(shots, { recursive: true });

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

const JOYPAD = { B: 0, START: 3, UP: 4, DOWN: 5, A: 8 };

const page = await browser.newPage();
const logs = [];
page.on('console', (message) => logs.push(message.text()));
page.on('pageerror', (error) => logs.push(`pageerror: ${error.message}`));
await page.goto(base);
assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'the page is cross-origin isolated (shared memory)');

const boot = await page.evaluate(
    async ({ artifact, systemFiles, game }) => {
        const { default: create } = await import(`/out/${artifact}.js`);
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 272;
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
        const events = () => {
            const list = [];
            for (let p = call('recore_event_next'); p; p = call('recore_event_next')) {
                list.push(`${view().getUint32(p + 8, true)}: ${M.UTF8ToString(p + 20)}`);
                call('recore_event_pop');
            }
            return list;
        };
        // PPSSPP looks for its system files while it initializes.
        for (const file of systemFiles) {
            const bytes = new Uint8Array(await (await fetch(`/assets/${file}`)).arrayBuffer());
            const target = `/system/PPSSPP/${file}`;
            M.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
            M.FS.writeFile(target, bytes);
        }
        if (call('recore_init') !== 0) throw new Error('init');
        M.recoreWebGL = gl;
        if (call('recore_hw_attach') !== 0) throw new Error('attach');
        const content = `/content/${game}`;
        const needsFile = call('recore_needs_file', str(content)) === 1;
        const bytes = new Uint8Array(await (await fetch('/game')).arrayBuffer());
        let result;
        if (needsFile) {
            M.FS.mkdirTree('/content');
            M.FS.writeFile(content, bytes);
            result = call('recore_load_game', str(content), 0, 0);
        } else {
            const p = call('recore_alloc', bytes.length);
            M.HEAPU8.set(bytes, p);
            result = call('recore_load_game', str(content), p, bytes.length);
        }
        if (result !== 0) throw new Error(`load ${result}: ${events().join('\n')}`);
        const info = JSON.parse(M.UTF8ToString(call('recore_info_json')));
        const av = call('recore_av');
        const v = view();
        window.psp = {
            M,
            call,
            lines,
            events,
            setPort(buttons, analog = [0, 0, 0, 0, 0, 0]) {
                const b = call('recore_input_block');
                view().setUint32(b + 4, buttons >>> 0, true);
                analog.forEach((value, i) => view().setInt16(b + 8 + i * 2, value, true));
            },
            // Frames at the real rate: PPSSPP boots and loads on its own threads meanwhile. Returns the
            // time recore_run_frame took per frame.
            async run(frames, flags = 7) {
                let busy = 0;
                for (let i = 0; i < frames; i += 1) {
                    const t0 = performance.now();
                    if (call('recore_run_frame', flags) !== 0) throw new Error('run');
                    // drained every frame, as the app does (a full buffer makes PSP games wait)
                    window.psp.drainAudio();
                    const spent = performance.now() - t0;
                    busy += spent;
                    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 16.7 - spent)));
                }
                return busy / frames;
            },
            peak: 0,
            drainAudio() {
                for (let n = call('recore_audio_read', 8192); n; n = call('recore_audio_read', 8192)) {
                    const pcm = new Int16Array(M.HEAPU8.buffer, call('recore_audio_buffer'), n * 2);
                    for (const s of pcm) this.peak = Math.max(this.peak, Math.abs(s));
                }
            },
            // the loudest sample since the last call
            audioPeak() {
                this.drainAudio();
                const peak = this.peak;
                this.peak = 0;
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
                return { width, height, lit: lit / (width * height), colors: colors.size, sum: px.reduce((a, b) => (a + b) | 0, 0), png: c.toDataURL('image/png') };
            },
            saveState() {
                const size = call('recore_state_size');
                const p = call('recore_alloc', size);
                const written = call('recore_state_save', p, size);
                const bytes = written > 0 ? M.HEAPU8.slice(p, p + written) : null;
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
            saves() {
                const list = [];
                const visit = (dir) => {
                    if (!M.FS.analyzePath(dir).exists) return;
                    for (const name of M.FS.readdir(dir)) {
                        if (name === '.' || name === '..') continue;
                        const full = `${dir}/${name}`;
                        if (M.FS.isDir(M.FS.stat(full).mode)) visit(full);
                        else list.push(full);
                    }
                };
                visit('/saves');
                return list;
            },
        };
        return {
            needsFile,
            info,
            av: { fps: v.getFloat64(av + 8, true), sampleRate: v.getFloat64(av + 16, true), width: v.getUint32(av + 24, true), height: v.getUint32(av + 28, true) },
        };
    },
    { artifact, systemFiles: SYSTEM_FILES, game },
);

async function shot(label) {
    const picture = await page.evaluate(() => window.psp.picture());
    assert.ok(picture, `${label}: no frame`);
    writeFileSync(path.join(shots, `${label}.png`), Buffer.from(picture.png.split(',')[1], 'base64'));
    return picture;
}
const run = (frames) => page.evaluate((frames) => window.psp.run(frames), frames);
const press = async (button, frames = 6) => {
    await page.evaluate((b) => window.psp.setPort(1 << b), button);
    await run(frames);
    await page.evaluate(() => window.psp.setPort(0));
};

await check('info and AV', async () => {
    assert.equal(boot.info.libraryName, 'PPSSPP');
    assert.match(boot.info.validExtensions, /iso/);
    assert.match(boot.info.validExtensions, /cso/);
    assert.match(boot.info.validExtensions, /chd/);
    assert.equal(boot.needsFile, true, 'PPSSPP reads the image from the file system');
    assert.ok(Math.abs(boot.av.fps - 59.94) < 0.1, `fps ${boot.av.fps}`);
    return `${boot.info.libraryVersion}, ${boot.info.validExtensions}, ${boot.av.width}x${boot.av.height} at ${boot.av.fps.toFixed(2)} Hz, ${boot.av.sampleRate} Hz audio`;
});

await check('boots to a picture (Tekken 6 waits at its save dialog)', async () => {
    let best = null;
    for (let i = 0; i < 30 && !(best && best.lit > 0.2); i += 1) {
        await run(60);
        const picture = await shot('1-boot');
        if (!best || picture.lit > best.lit) best = picture;
    }
    assert.ok(best.lit > 0.2, `lit ${best.lit}`);
    return `${best.width}x${best.height}, ${(best.lit * 100).toFixed(0)}% lit`;
});

await check('input reaches the game (Cross and Start through its menus, into play)', async () => {
    await run(20 * 60);
    const before = (await shot('2-before-input')).sum;
    // Tekken 6: the save dialog, the title, then Arcade with the default fighter into a fight.
    for (let i = 0; i < 8; i += 1) {
        await press(JOYPAD.B);
        await run(90);
        await press(JOYPAD.START);
        await run(90);
        if (process.env.REBIT_VERBOSE) await shot(`2-menu-${i}`);
    }
    for (let i = 0; i < 10; i += 1) {
        await press(JOYPAD.B);
        await run(72);
    }
    // between fights the screen goes black for a while: wait for the next picture
    await page.evaluate(() => window.psp.audioPeak());
    let peak = 0;
    let after = null;
    for (let i = 0; i < 40 && !(after && after.colors > 50 && peak > 500); i += 1) {
        // a black attract movie (no FFmpeg in this build) ends with Start
        if (i % 5 === 4) await press(i % 10 === 4 ? JOYPAD.START : JOYPAD.B);
        await run(60);
        peak = Math.max(peak, await page.evaluate(() => window.psp.audioPeak()));
        after = await shot('3-after-input');
    }
    assert.notEqual(after.sum, before, 'the picture changed');
    assert.ok(after.colors > 50, `colours ${after.colors}`);
    assert.ok(peak > 500, `audio peak ${peak}`);
    return `${after.colors} colours, audio peak ${peak}`;
});

let msPerFrame = 0;
await check('ms/frame (60 frames, after warm-up)', async () => {
    await run(120);
    msPerFrame = await run(60);
    return `${msPerFrame.toFixed(2)} ms`;
});

await check('save state loads back the same frame and runs on, three times', async () => {
    let size = 0;
    for (let round = 0; round < 3; round += 1) {
        await run(30);
        const state = await page.evaluate(() => {
            window.saved = window.psp.saveState();
            return window.saved ? window.saved.length : 0;
        });
        assert.ok(state > 1_000_000, `state of ${state} bytes`);
        size = state;
        const at = await shot(`4-state-${round}-saved`);
        for (let i = 0; i < 4; i += 1) {
            await press(JOYPAD.B);
            await run(20);
        }
        assert.equal(await page.evaluate(() => window.psp.loadState(window.saved)), 0, 'load result');
        await run(2);
        const loaded = await shot(`4-state-${round}-loaded`);
        const diff = Math.abs(loaded.sum - at.sum) / Math.max(1, Math.abs(at.sum));
        assert.ok(diff < 0.05, `the loaded frame differs from the saved one by ${(diff * 100).toFixed(1)}%`);
        await run(60);
    }
    return `${(size / 1e6).toFixed(1)} MB raw`;
});

await check('memory stick under /saves (firmware from the disc in PSP/NAND, not a save)', async () => {
    const files = await page.evaluate(() => window.psp.saves());
    const nand = files.filter((file) => file.startsWith('/saves/PSP/NAND/'));
    const other = files.filter((file) => !file.startsWith('/saves/PSP/NAND/'));
    return `${nand.length} firmware files in PSP/NAND; others: ${other.slice(0, 6).join(', ') || 'none'}`;
});

console.log('\n' + results.join('\n'));
console.log(`\n${artifact} on ${game}${gpu ? ' (GPU)' : ' (SwiftShader)'}; screenshots in ${shots}`);
if (process.env.REBIT_VERBOSE) console.log((await page.evaluate(() => [...window.psp.lines.slice(-40), ...window.psp.events()])).join('\n'));
const errors = logs.filter((line) => /abort|pageerror|RuntimeError/i.test(line));
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
server.close();
process.exit(failures || errors.length ? 1 : 0);
