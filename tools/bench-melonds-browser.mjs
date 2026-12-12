#!/usr/bin/env node
/*
 * Frame cost of the melonDS 1.x experiment (melondsjit_*) in Chromium on this machine's GPU: the
 * software renderer and the OpenGL renderer on WebGL2, with the JIT or the interpreter, on the
 * 1.x benchmark scenes ($REBIT_FIXTURES/melonds-1x/<gameId>-<scene>.state, see
 * docs/melonds-1x-plan.md). Pictures go to $REBIT_SHOTS (default /tmp/melonds-browser).
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tools/bench-melonds-browser.mjs build/out/melondsjit_recore_1.js \
 *       [frames] [configs: soft,gl,soft-interp,gl-interp,gl-hidden,no-render]
 *   Compare gl,gl-hidden,no-render at fixed BENCH_SYNC to isolate presentation vs drawing.
 *   no-render is a diagnostic ceiling only: DS display capture needs real rendered pixels.
 *   BENCH_GAMES=1043 BENCH_STATES=race1 ... for one scene; BENCH_SWIFTSHADER=1 without a GPU.
 *   BENCH_THROTTLE=4 BENCH_RELOADS=3 ... CPU slowdown and repeated 120-frame replays before timing.
 *   BENCH_GL_STATS=1 ... count texture binds, 2D uploads, indexed draws and index buffer traffic.
 *   BENCH_WALK=1 ... alternate up/down every 120 measured frames, as on the local JIT bench.
 *   BENCH_PROFILE=1 ... save a Chromium CPU profile per scene next to the PNGs. For named core
 *       functions build a local artifact with --profiling-funcs in the recipe's link flags.
 *   BENCH_VIDEO_HASH=1 BENCH_SYNC=64 ... compare every frame. Run separately from timing.
 *   BENCH_SYNC=64 ... hold sync fixed for A/B runs. Leave unset for production's automatic sync.
 *
 * Uses rebit-client's Playwright Chromium (REBIT_CLIENT_DIR, default ../rebit-client). One
 * Chromium at a time on the workstation: run it under `flock /tmp/rt-scratch/chrome.lock`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [artifactArg, framesArg = '600', configsArg = 'soft,gl'] = process.argv.slice(2);
if (!artifactArg) {
    console.error('usage: node tools/bench-melonds-browser.mjs build/out/melondsjit_recore_N.js [frames] [configs]');
    process.exit(2);
}
const artifactPath = path.resolve(artifactArg);
const artifactDir = path.dirname(artifactPath);
const artifact = path.basename(artifactPath, '.js');
const frames = Number(framesArg);
const fixtures = process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures';
// the 0.9.3 artifacts (melonds_recore_N) run the same scenes from their own states (melonds-093)
const scenes = path.join(fixtures, /^melonds(1x|jit)_/.test(artifact) ? 'melonds-1x' : 'melonds-093');
const shots = process.env.REBIT_SHOTS ?? '/tmp/melonds-browser';
mkdirSync(shots, { recursive: true });

const CONFIGS = {
    soft: { melonds_opengl_renderer: 'disabled', melonds_jit: 'enabled' },
    gl: { melonds_opengl_renderer: 'enabled', melonds_jit: 'enabled' },
    'gl-hidden': { melonds_opengl_renderer: 'enabled', melonds_jit: 'enabled' },
    'no-render': { melonds_opengl_renderer: 'disabled', melonds_jit: 'enabled', melonds_bench_null_renderer: 'enabled' },
    'soft-interp': { melonds_opengl_renderer: 'disabled', melonds_jit: 'disabled' },
    'gl-interp': { melonds_opengl_renderer: 'enabled', melonds_jit: 'disabled' },
};
const configs = configsArg.split(',');
const hidden = (config) => config === 'gl-hidden' || config === 'no-render';
for (const config of configs) {
    if (!Object.hasOwn(CONFIGS, config)) throw new Error(`Unknown config: ${config}`);
    if (hidden(config) && process.env.BENCH_VIDEO_HASH) throw new Error(`No video to hash for ${config}`);
}
if (process.env.BENCH_SYNC) {
    if (!['64', '128', '256', '512'].includes(process.env.BENCH_SYNC)) throw new Error('Invalid BENCH_SYNC');
    for (const options of Object.values(CONFIGS)) options.melonds_sync_cycles = process.env.BENCH_SYNC;
}

const clientDir = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const { chromium } = createRequire(path.join(clientDir, 'package.json'))('@playwright/test');

const files = new Map();
for (const f of ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin']) files.set(`/bios/${f}`, path.join(fixtures, 'bios/nds', f));
const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end('<!doctype html><body style="margin:0;background:#000"></body>');
    }
    let file = null;
    if (url.pathname.startsWith('/out/')) file = path.join(artifactDir, path.basename(url.pathname));
    else if (files.has(url.pathname)) file = files.get(url.pathname);
    if (!file || !existsSync(file)) {
        response.writeHead(404);
        return response.end();
    }
    const type = file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type });
    response.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = !!process.env.BENCH_PROFILE;
const args = process.env.BENCH_SWIFTSHADER
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan', '--enable-features=Vulkan'];
const browser = await chromium.launch({ args });

const onlyGames = process.env.BENCH_GAMES?.split(',');
const onlyStates = process.env.BENCH_STATES?.split(',');
const results = [];
for (const id of readdirSync(path.join(fixtures, 'melonds')).sort()) {
    if (onlyGames && !onlyGames.includes(id)) continue;
    const meta = JSON.parse(readFileSync(path.join(fixtures, 'melonds', id, 'meta.json'), 'utf8'));
    files.set(`/rom/${id}`, path.join(fixtures, 'melonds', id, meta.rom));
    const states = readdirSync(scenes).filter((f) => f.startsWith(`${id}-`) && f.endsWith('.state')).sort();
    for (const stateFile of states) {
        const scene = stateFile.replace(/^\d+-(.*)\.state$/, '$1');
        if (onlyStates && !onlyStates.includes(scene)) continue;
        files.set(`/state/${id}-${scene}`, path.join(scenes, stateFile));
        for (const config of configs) {
            const page = await browser.newPage();
            if (profile || process.env.BENCH_THROTTLE) {
                const cdp = await page.context().newCDPSession(page);
                if (process.env.BENCH_THROTTLE) {
                    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.BENCH_THROTTLE) });
                }
                if (profile) {
                    await cdp.send('Profiler.enable');
                    await cdp.send('Profiler.setSamplingInterval', { interval: 125 });
                    await page.exposeFunction('startProfile', () => cdp.send('Profiler.start'));
                    await page.exposeFunction('stopProfile', async () => {
                        const { profile } = await cdp.send('Profiler.stop');
                        writeFileSync(path.join(shots, `${id}-${scene}-${config}.cpuprofile`), JSON.stringify(profile));
                    });
                }
            }
            const logs = [];
            page.on('console', (message) => logs.push(message.text()));
            page.on('pageerror', (error) => logs.push(`pageerror: ${error.message}`));
            await page.goto(base);
            const result = await page.evaluate(
                async ({ artifact, options, id, scene, rom, frames, repeat, glDebug, glStats, videoHash, profile, noDrawBuffersIndexed, present, walk }) => {
                    const { default: create } = await import(`/out/${artifact}.js`);
                    if (noDrawBuffersIndexed) {
                        // a browser without OES_draw_buffers_indexed (BENCH_NO_DBI=1)
                        const getExtension = WebGL2RenderingContext.prototype.getExtension;
                        WebGL2RenderingContext.prototype.getExtension = function (name) {
                            return name === 'OES_draw_buffers_indexed' ? null : getExtension.call(this, name);
                        };
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = 512;
                    canvas.height = 384;
                    document.body.append(canvas);
                    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
                    const glErrors = [];
                    if (glDebug) {
                        // every GL call checked: the first errors with the call that made them
                        const names = { 1280: 'INVALID_ENUM', 1281: 'INVALID_VALUE', 1282: 'INVALID_OPERATION', 1286: 'INVALID_FRAMEBUFFER_OPERATION' };
                        for (const key of Object.getOwnPropertyNames(WebGL2RenderingContext.prototype)) {
                            const original = gl[key];
                            if (typeof original !== 'function' || key === 'getError') continue;
                            gl[key] = function (...a) {
                                const r = original.apply(gl, a);
                                const e = gl.getError();
                                if (e && glErrors.length < 40) glErrors.push(`${names[e] ?? e} ${key}(${a.map((x) => (typeof x === 'object' && x ? x.constructor.name : x)).join(', ')})`);
                                return r;
                            };
                        }
                    }
                    const lines = [];
                    const M = await create({ print: (t) => lines.push(t), printErr: (t) => lines.push(t) });
                    const call = (name, ...a) => M[`_${name}`](...a);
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
                    for (const [key, value] of Object.entries(options)) {
                        if (call('recore_option_set', str(key), str(value)) !== 0) throw new Error(`option ${key}=${value}`);
                    }
                    for (const f of ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin']) {
                        M.FS.writeFile(`/system/${f}`, new Uint8Array(await (await fetch(`/bios/${f}`)).arrayBuffer()));
                    }
                    const romBytes = new Uint8Array(await (await fetch(`/rom/${id}`)).arrayBuffer());
                    const p = call('recore_alloc', romBytes.length);
                    M.HEAPU8.set(romBytes, p);
                    if (call('recore_load_game', str(`/content/${rom}`), p, romBytes.length) !== 0) throw new Error('load');
                    for (let i = 0; i < 5; i += 1) call('recore_run_frame', 7);
                    const state = new Uint8Array(await (await fetch(`/state/${id}-${scene}`)).arrayBuffer());
                    const sp = call('recore_alloc', state.length);
                    M.HEAPU8.set(state, sp);
                    if (call('recore_state_load', sp, state.length) !== 0) throw new Error('state');
                    let coldWorstMs = 0;
                    for (let i = 0; i < 120; i += 1) {
                        const t = performance.now();
                        call('recore_run_frame', 7);
                        call('recore_audio_clear');
                        coldWorstMs = Math.max(coldWorstMs, performance.now() - t);
                    }
                    gl.finish();
                    // Repeat the same transition with a warm runtime, separate from steady frame costs.
                    const reloads = [];
                    for (let n = 0; n < repeat; n++) {
                        const start = performance.now();
                        if (call('recore_state_load', sp, state.length) !== 0) throw new Error('reload');
                        const loaded = performance.now();
                        let worst = 0;
                        for (let i = 0; i < 120; i++) {
                            const t = performance.now();
                            call('recore_run_frame', 7);
                            call('recore_audio_clear');
                            worst = Math.max(worst, performance.now() - t);
                        }
                        gl.finish();
                        reloads.push({ loadMs: loaded - start, worstFrameMs: worst, totalMs: performance.now() - start });
                    }
                    const indices = glStats ? { calls: 0, allocated: 0, uploaded: 0, draws: 0 } : undefined;
                    let textureBinds;
                    const uploads = glStats ? { vramBytes: 0, paletteBytes: 0, calls: 0 } : undefined;
                    if (indices) {
                        textureBinds = 0;
                        const subImage = gl.texSubImage2D;
                        gl.texSubImage2D = function (...args) {
                            const [, , , , w, h, format, type] = args;
                            if (w === 1024 && format === gl.RED_INTEGER && type === gl.UNSIGNED_BYTE) uploads.vramBytes += w * h;
                            else if (w === 256 && format === gl.RGBA && type === gl.UNSIGNED_SHORT_5_5_5_1) uploads.paletteBytes += w * h * 2;
                            uploads.calls++;
                            return subImage.apply(gl, args);
                        };
                        const drawElements = gl.drawElements;
                        gl.drawElements = function (...args) {
                            indices.draws++;
                            return drawElements.apply(gl, args);
                        };
                        const bindTexture = gl.bindTexture;
                        gl.bindTexture = function (target, texture) {
                            textureBinds++;
                            return bindTexture.call(gl, target, texture);
                        };
                        for (const key of ['bufferData', 'bufferSubData']) {
                            const original = gl[key];
                            gl[key] = function (target, ...args) {
                                if (target === gl.ELEMENT_ARRAY_BUFFER) {
                                    const allocate = key === 'bufferData';
                                    const data = args[allocate ? 0 : 1];
                                    // Both WebGL2 overloads take srcOffset and length after the first three arguments.
                                    const stride = data?.BYTES_PER_ELEMENT ?? 1;
                                    const bytes = typeof data === 'number' ? data
                                        : args[3] ? args[3] * stride : (data?.byteLength ?? 0) - (args[2] ?? 0) * stride;
                                    indices.calls++;
                                    if (allocate) indices.allocated += bytes;
                                    if (typeof data !== 'number') indices.uploaded += bytes;
                                }
                                return original.call(gl, target, ...args);
                            };
                        }
                    }
                    const picture = () => {
                        const frame = call('recore_frame');
                        const hw = view().getUint32(frame + 28, true);
                        const f = hw ? call('recore_hw_capture') : frame;
                        if (!f) throw new Error('capture failed');
                        const v = view();
                        const data = v.getUint32(f + 4, true);
                        const width = v.getUint32(f + 8, true);
                        const height = v.getUint32(f + 12, true);
                        const pitch = v.getUint32(f + 16, true);
                        if (!data || !width || !height || !pitch || data + height * pitch > M.HEAPU8.length) throw new Error('invalid frame');
                        return { hw, data, width, height, pitch };
                    };
                    // Keep just the 32-byte digest of each frame, not the pictures.
                    const digests = videoHash ? new Uint8Array(32 * frames) : null;
                    const times = [];
                    const flags = present ? 7 : 6; // keep audio and achievements, omit RECORE_RUN_VIDEO
                    const buttons = walk ? call('recore_input_block') + 4 : 0;
                    if (profile) await window.startProfile();
                    const t0 = performance.now();
                    for (let i = 0; i < frames; i += 1) {
                        if (walk) view().setUint32(buttons, i % 240 < 120 ? 16 : 32, true);
                        const t = performance.now();
                        if (call('recore_run_frame', flags) !== 0) throw new Error(`run failed on frame ${i}`);
                        call('recore_audio_clear');
                        times.push(performance.now() - t);
                        if (digests) {
                            const { data, height, pitch } = picture();
                            const digest = await crypto.subtle.digest('SHA-256', M.HEAPU8.subarray(data, data + height * pitch));
                            digests.set(new Uint8Array(digest), 32 * i);
                        }
                    }
                    gl.finish();
                    const total = performance.now() - t0;
                    if (profile) await window.stopProfile();
                    times.sort((a, b) => a - b);
                    const result = {
                        coldWorstMs,
                        indices,
                        uploads,
                        textureBinds,
                        reloads,
                        videoSha256: digests ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', digests)),
                            (byte) => byte.toString(16).padStart(2, '0')).join('') : undefined,
                        // Keep instrumented runs separate from throughput measurements.
                        ...(!digests && !profile && {
                            overBudget: times.filter((ms) => ms > 1000 / 60).length,
                            uncappedFps: +(frames * 1000 / total).toFixed(2),
                            p99Ms: times[Math.floor(times.length * 0.99)],
                            meanMs: total / frames,
                            p95Ms: times[Math.floor(times.length * 0.95)],
                        }),
                        syncChanges: lines.filter((l) => l.includes('CPU sync every')),
                        hw: view().getUint32(call('recore_frame') + 28, true),
                        renderer: lines.filter((l) => /OpenGL|software rendering|WebGL/.test(l)).slice(0, 3),
                        errors: lines.filter((l) => /error|failed/i.test(l)).slice(0, 5),
                    };
                    // Don't count another frame's uploads or capture stale pixels for hidden runs.
                    if (present) {
                        const { data, width, height, pitch } = picture();
                        const rgba = new Uint8ClampedArray(width * height * 4);
                        for (let y = 0; y < height; y += 1)
                            for (let x = 0; x < width; x += 1) {
                                const o = data + y * pitch + x * 4;
                                rgba.set([M.HEAPU8[o + 2], M.HEAPU8[o + 1], M.HEAPU8[o], 255], (y * width + x) * 4);
                            }
                        const c = document.createElement('canvas');
                        c.width = width;
                        c.height = height;
                        c.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
                        result.png = c.toDataURL('image/png');
                    }
                    return { ...result, glErrors: [...new Set(glErrors)] };
                },
                {
                    artifact, options: CONFIGS[config], id, scene, rom: meta.rom, frames,
                    repeat: Number(process.env.BENCH_RELOADS ?? 0),
                    glDebug: !!process.env.BENCH_GLDEBUG,
                    glStats: !!(process.env.BENCH_GL_STATS || process.env.BENCH_INDEX_STATS),
                    videoHash: !!process.env.BENCH_VIDEO_HASH,
                    present: !hidden(config),
                    walk: !!process.env.BENCH_WALK,
                    profile,
                    noDrawBuffersIndexed: !!process.env.BENCH_NO_DBI,
                },
            ).catch((error) => ({ error: String(error), logs: logs.slice(-10) }));
            if (result.png) {
                writeFileSync(path.join(shots, `${id}-${scene}-${config}.png`), Buffer.from(result.png.split(',')[1], 'base64'));
                delete result.png;
            }
            if (process.env.BENCH_CONSOLE) result.console = [...new Set(logs)].slice(0, 30);
            results.push({ game: meta.name.split(' (')[0], scene, config, ...result, meanMs: result.meanMs && +result.meanMs.toFixed(2), p95Ms: result.p95Ms && +result.p95Ms.toFixed(2) });
            console.error(JSON.stringify(results.at(-1)));
            await page.close();
        }
    }
}
await browser.close();
server.close();
console.log(JSON.stringify({
    artifact, frames, sync: process.env.BENCH_SYNC ?? 'auto', throttle: Number(process.env.BENCH_THROTTLE ?? 1),
    walk: !!process.env.BENCH_WALK, noDrawBuffersIndexed: !!process.env.BENCH_NO_DBI, results,
}));
