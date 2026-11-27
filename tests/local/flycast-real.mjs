#!/usr/bin/env node
/*
 * Real-game checks of flycast_recore_<build> (Dreamcast) in headless Chromium (WebGL2), with the free discs
 * tests/local/dreamcast/make-fixtures.sh builds into $REBIT_FIXTURES/flycast:
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures REBIT_CLIENT_DIR=../rebit-client node tests/local/flycast-real.mjs
 *
 * Checks: info and AV; the 240p Test Suite booting on the HLE BIOS and its menu answering the D-pad;
 * nuQuake (KallistiOS, GLdc, Quake shareware data) playing its 3D demos with sound; the save RAM (VMU A1:
 * 128 KiB, a formatted VMU, restored by the frontend before the first frame, carried by states); save
 * states that load back and replay the same frames (Flycast with rec-wasm is deterministic across a state
 * load); the real BIOS booting a disc (when $REBIT_FIXTURES/bios/dc has it); ms/frame of the SH4 under
 * full load (the Quake demo). Screenshots go to $REBIT_SHOTS (default /tmp/flycast-real). REBIT_GPU=1 uses
 * the real GPU.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const recipe = JSON.parse(readFileSync(path.join(root, 'recipes/flycast.json'), 'utf8'));
const artifact = process.env.REBIT_ARTIFACT ?? `flycast_recore_${recipe.build}`;
const out = path.join(root, 'build/out');
const shots = process.env.REBIT_SHOTS ?? '/tmp/flycast-real';
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'flycast') : null;
const suite = fixtures ? path.join(fixtures, '240pSuite.cdi') : null;
const quake = fixtures ? path.join(fixtures, 'nuquake/disc.gdi') : null;
const biosDir = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'bios/dc') : null;
if (!suite || !existsSync(suite) || !existsSync(quake)) {
    console.log('skip: build the discs with tests/local/dreamcast/make-fixtures.sh ($REBIT_FIXTURES)');
    process.exit(0);
}
if (!existsSync(path.join(out, `${artifact}.wasm`))) {
    console.log(`skip: build ${artifact} first (node tools/build.mjs recipes/flycast.json)`);
    process.exit(0);
}
const bios = biosDir && existsSync(path.join(biosDir, 'dc_boot.bin')) ? ['dc_boot.bin', 'dc_flash.bin'] : [];
const clientDir = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const { chromium } = createRequire(path.join(clientDir, 'package.json'))('@playwright/test');

const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    let file = null;
    let type = 'application/octet-stream';
    if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end('<!doctype html><body style="margin:0;background:#000"></body>');
    }
    if (url.pathname.startsWith('/out/')) {
        file = path.join(out, path.basename(url.pathname));
        type = file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
    } else if (url.pathname.startsWith('/disc/')) {
        // a disc and its track files, by path below the fixtures
        file = path.join(fixtures, decodeURIComponent(url.pathname.slice('/disc/'.length)));
        if (!file.startsWith(fixtures)) file = null;
    } else if (url.pathname.startsWith('/bios/')) {
        file = path.join(biosDir, path.basename(url.pathname));
    }
    if (!file || !existsSync(file)) {
        response.writeHead(404);
        return response.end();
    }
    response.writeHead(200, { 'content-type': type, 'content-length': statSync(file).size });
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

// libretro joypad bits (Recore's input block)
const JOYPAD = { B: 0, START: 3, UP: 4, DOWN: 5, A: 8 };
const pageErrors = [];

/** Opens a page with the artifact and loads a disc (the .gdi's tracks too); withBios puts the BIOS in. */
async function boot(disc, { withBios = false, save = null } = {}) {
    const page = await browser.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(base);
    const relative = path.relative(fixtures, disc);
    const tracks = disc.endsWith('.gdi')
        ? readFileSync(disc, 'utf8').split('\n').slice(1).map((line) => line.trim().split(/\s+/)[4]).filter(Boolean)
        : [];
    const info = await page.evaluate(
        async ({ artifact, relative, tracks, bios, save }) => {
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
            for (const file of bios) {
                M.FS.mkdirTree('/system/dc');
                M.FS.writeFile(`/system/dc/${file}`, new Uint8Array(await (await fetch(`/bios/${file}`)).arrayBuffer()));
            }
            if (call('recore_init') !== 0) throw new Error('init');
            M.recoreWebGL = gl;
            if (call('recore_hw_attach') !== 0) throw new Error('attach');
            const dir = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/') + 1) : '';
            const name = relative.slice(dir.length);
            M.FS.mkdirTree('/content');
            for (const track of tracks) {
                M.FS.writeFile(`/content/${track}`, new Uint8Array(await (await fetch(`/disc/${dir}${track}`)).arrayBuffer()));
            }
            const content = `/content/${name}`;
            const needsFile = call('recore_needs_file', str(content)) === 1;
            M.FS.writeFile(content, new Uint8Array(await (await fetch(`/disc/${relative}`)).arrayBuffer()));
            if (call('recore_load_game', str(content), 0, 0) !== 0) throw new Error(`load: ${lines.slice(-20).join('\n')}`);
            // the frontend restores the save RAM after the load, before the first frame
            const saveSize = call('recore_memory_size', 0);
            const savePtr = call('recore_memory_data', 0);
            const formatted = saveSize ? Array.from(M.HEAPU8.subarray(savePtr + 0x1fe00, savePtr + 0x1fe10)) : null;
            if (save) M.HEAPU8.set(new Uint8Array(save), savePtr);
            const lib = JSON.parse(M.UTF8ToString(call('recore_info_json')));
            const av = call('recore_av');
            window.dc = {
                M,
                call,
                lines,
                setPort(buttons) {
                    view().setUint32(call('recore_input_block') + 4, buttons >>> 0, true);
                },
                peak: 0,
                async run(frames) {
                    const times = [];
                    for (let i = 0; i < frames; i += 1) {
                        const t0 = performance.now();
                        if (call('recore_run_frame', 7) !== 0) throw new Error('run');
                        for (let n = call('recore_audio_read', 8192); n; n = call('recore_audio_read', 8192)) {
                            const pcm = new Int16Array(M.HEAPU8.buffer, call('recore_audio_buffer'), n * 2);
                            for (const s of pcm) this.peak = Math.max(this.peak, Math.abs(s));
                        }
                        times.push(performance.now() - t0);
                        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
                    }
                    times.sort((a, b) => a - b);
                    return { avg: times.reduce((a, b) => a + b, 0) / frames, p95: times[Math.floor(frames * 0.95)] };
                },
                audioPeak() {
                    const peak = this.peak;
                    this.peak = 0;
                    return peak;
                },
                save() {
                    return Array.from(M.HEAPU8.subarray(call('recore_memory_data', 0), call('recore_memory_data', 0) + call('recore_memory_size', 0)));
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
                    let hash = 0;
                    const rgba = new Uint8ClampedArray(width * height * 4);
                    for (let i = 0; i < width * height; i += 1) {
                        const [b, g, r] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
                        rgba.set([r, g, b, 255], i * 4);
                        if (r + g + b > 48) lit += 1;
                        colors.add((r << 16) | (g << 8) | b);
                        hash = (Math.imul(hash, 31) + ((r << 16) | (g << 8) | b)) | 0;
                    }
                    const c = document.createElement('canvas');
                    c.width = width;
                    c.height = height;
                    c.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
                    return { width, height, lit: lit / (width * height), colors: colors.size, hash, png: c.toDataURL('image/png') };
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
            };
            return {
                needsFile,
                lib,
                saveSize,
                formatted,
                av: { fps: view().getFloat64(av + 8, true), sampleRate: view().getFloat64(av + 16, true), width: view().getUint32(av + 24, true), height: view().getUint32(av + 28, true) },
            };
        },
        { artifact, relative, tracks, bios: withBios ? bios : [], save },
    );
    const run = (frames) => page.evaluate((frames) => window.dc.run(frames), frames);
    const shot = async (label) => {
        const picture = await page.evaluate(() => window.dc.picture());
        assert.ok(picture, `${label}: no frame`);
        writeFileSync(path.join(shots, `${label}.png`), Buffer.from(picture.png.split(',')[1], 'base64'));
        return picture;
    };
    const press = async (button, frames = 6) => {
        await page.evaluate((b) => window.dc.setPort(1 << b), button);
        await run(frames);
        await page.evaluate(() => window.dc.setPort(0));
    };
    return { page, info, run, shot, press, close: () => page.close() };
}

{
    const dc = await boot(suite);
    await check('info and AV', async () => {
        assert.equal(dc.info.lib.libraryName, 'Flycast');
        for (const ext of ['chd', 'cdi', 'gdi']) assert.match(dc.info.lib.validExtensions, new RegExp(ext));
        assert.equal(dc.info.needsFile, true, 'Flycast reads the disc from the file system');
        assert.ok(Math.abs(dc.info.av.fps - 59.83) < 0.1, `fps ${dc.info.av.fps}`);
        return `${dc.info.lib.libraryVersion}, ${dc.info.av.width}x${dc.info.av.height} at ${dc.info.av.fps.toFixed(2)} Hz, ${dc.info.av.sampleRate} Hz audio`;
    });

    await check('the 240p Test Suite boots on the HLE BIOS', async () => {
        await dc.run(420);
        const menu = await dc.shot('1-240p-menu');
        assert.ok(menu.lit > 0.5 && menu.colors > 20, `lit ${menu.lit}, colours ${menu.colors}`);
        return `${menu.width}x${menu.height}, ${menu.colors} colours`;
    });

    await check('the D-pad moves the menu cursor', async () => {
        const before = await dc.shot('2-240p-before');
        await dc.press(JOYPAD.DOWN);
        await dc.run(20);
        const after = await dc.shot('2-240p-after-down');
        assert.notEqual(after.hash, before.hash, 'the picture changed');
        return 'the selection moved';
    });

    await check('save RAM is VMU A1: 128 KiB, a formatted VMU', async () => {
        assert.equal(dc.info.saveSize, 128 * 1024);
        // the root block (255) begins with 0x55 x16 on a formatted VMU
        assert.deepEqual(dc.info.formatted, new Array(16).fill(0x55));
        return '128 KiB, formatted root block';
    });
    await dc.close();
}

{
    // a save restored before the first frame is the VMU the game sees, and states carry it
    const dc0 = await boot(suite);
    const save = await dc0.page.evaluate(() => window.dc.save());
    await dc0.close();
    Buffer.from('REBIT-VMU-PROOF!').forEach((byte, i) => {
        save[0x200 + i] = byte;
    });
    const dc = await boot(suite, { save });
    await check('a restored save is in the VMU and in states', async () => {
        await dc.run(120);
        const inState = await dc.page.evaluate(() => {
            const state = window.dc.saveState();
            const marker = [...'REBIT-VMU-PROOF!'].map((c) => c.charCodeAt(0));
            outer: for (let i = 0; i + marker.length <= state.length; i += 1) {
                for (let j = 0; j < marker.length; j += 1) if (state[i + j] !== marker[j]) continue outer;
                return true;
            }
            return false;
        });
        const marker = Buffer.from('REBIT-VMU-PROOF!');
        assert.ok(inState, 'the VMU contents are in the state');
        const kept = await dc.page.evaluate(() => window.dc.save());
        assert.equal(Buffer.from(kept).indexOf(marker), 0x200, 'the save RAM keeps it');
        return 'restored before the first frame, in the VMU, in the state';
    });
    await dc.close();
}

let msPerFrame = null;
{
    const dc = await boot(quake);
    await check('nuQuake plays its 3D demo with sound (KallistiOS, GLdc)', async () => {
        await dc.run(900);
        await dc.page.evaluate(() => window.dc.audioPeak());
        await dc.run(600);
        const peak = await dc.page.evaluate(() => window.dc.audioPeak());
        const demo = await dc.shot('3-quake-demo');
        assert.ok(demo.colors > 1500, `colours ${demo.colors}`);
        assert.ok(peak > 1000, `audio peak ${peak}`);
        return `${demo.colors} colours, audio peak ${peak}`;
    });

    await check('ms/frame with the SH4 fully busy (the Quake demo, 300 frames)', async () => {
        const t = await dc.run(300);
        msPerFrame = t;
        return `${t.avg.toFixed(2)} ms average, p95 ${t.p95.toFixed(2)} ms${gpu ? '' : ' (SwiftShader: use REBIT_GPU=1 for the real GPU)'}`;
    });

    await check('save states load back and replay the same frames, three times', async () => {
        let size = 0;
        for (let round = 0; round < 3; round += 1) {
            size = await dc.page.evaluate(() => {
                window.saved = window.dc.saveState();
                return window.saved.length;
            });
            await dc.run(90);
            const first = await dc.shot(`4-state-${round}-first`);
            assert.equal(await dc.page.evaluate(() => window.dc.loadState(window.saved)), 0, 'load result');
            await dc.run(90);
            const replay = await dc.shot(`4-state-${round}-replay`);
            assert.equal(replay.hash, first.hash, 'the same picture after the same frames');
            await dc.run(120);
        }
        return `${(size / 1e6).toFixed(1)} MB raw`;
    });
    await dc.close();
}

if (bios.length) {
    const dc = await boot(suite, { withBios: true });
    await check('the real BIOS boots the disc (its logo, then the game)', async () => {
        await dc.run(300);
        const logo = await dc.shot('5-bios-logo');
        await dc.run(900);
        const game = await dc.shot('5-bios-game');
        assert.ok(logo.lit > 0.9, `logo lit ${logo.lit}`);
        assert.ok(game.colors > 20 && game.width === 320, `game ${game.width}x${game.height}, colours ${game.colors}`);
        return `the 240p Test Suite after the BIOS logo`;
    });
    await dc.close();
} else {
    results.push('skip the real BIOS: put dc_boot.bin and dc_flash.bin in $REBIT_FIXTURES/bios/dc');
}

console.log('\n' + results.join('\n'));
console.log(`\n${artifact}${gpu ? ' (GPU)' : ' (SwiftShader)'}; screenshots in ${shots}`);
if (pageErrors.length) console.log('page errors:\n' + pageErrors.slice(0, 10).join('\n'));
await browser.close();
server.close();
process.exit(failures || pageErrors.length ? 1 : 0);
