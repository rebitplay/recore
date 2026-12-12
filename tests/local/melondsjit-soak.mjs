#!/usr/bin/env node
/*
 * Long-play soak of the melonDS JIT core (melondsjit_recore_<build>) on a staff library (never committed):
 *   REBIT_FIXTURES=/tmp/rt-fixtures node --expose-gc tests/local/melondsjit-soak.mjs <gameId> [minutes] [artifact]
 * Plays $REBIT_FIXTURES/melonds/<gameId>/ (meta.json, the ROM, sram.bin, an optional state.bin) uncapped
 * for <minutes> of emulated time (default 60) with scripted input (walking, A/B presses, held A for
 * racing), and prints per emulated minute: ms/frame (mean, p95, worst), the JIT's compiles and compile
 * time, its live block modules and function table, and the process's memory. The software renderer
 * runs here (no WebGL in Node); the JIT's behaviour is the same as in the browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES;
const [gameId, minutesArg, artifactArg] = process.argv.slice(2);
const dir = fixtures && gameId ? path.join(fixtures, 'melonds', gameId) : null;
if (!dir || !existsSync(path.join(dir, 'meta.json'))) {
    console.log('skipped: REBIT_FIXTURES with melonds/<gameId>/meta.json');
    process.exit(0);
}
const minutes = Number(minutesArg ?? 60);
const artifact = artifactArg ?? 'melondsjit_recore_8';
const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
const BIOS = ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin', 'BIOSGBA.ROM', 'key.cfg'];
const B = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, R: 11 };

const core = await loadArtifact(path.join(root, 'build/out', `${artifact}.js`));
core.option('melonds_opengl_renderer', 'disabled');
core.option('melonds_jit', 'enabled');
core.call('recore_init');
for (const file of BIOS) core.module.FS.writeFile(`/system/${file}`, readFileSync(path.join(fixtures, 'bios/nds', file)));
const base = meta.rom.replace(/\.[^.]+$/, '');
const sram = meta.saves.find((save) => save.type === 'sram');
if (sram) core.module.FS.writeFile(`/saves/${base}.sav`, readFileSync(path.join(dir, sram.file)));
core.loadContent(`/content/${meta.rom}`, readFileSync(path.join(dir, meta.rom)));
const state = meta.saves.find((save) => save.type === 'state');
if (state && process.env.SOAK_NO_STATE !== '1') core.loadState(decodeRetroArchState(readFileSync(path.join(dir, state.file))).core);

// deterministic pseudo-random input: a held direction for a while, A and B taps, Start now and then
let seed = 12345;
const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
let held = 0;
let heldFor = 0;
const racing = /mario-kart/i.test(meta.rom);
function input(frame) {
    if (heldFor-- <= 0) {
        const dirs = [B.UP, B.DOWN, B.LEFT, B.RIGHT];
        held = random() < 0.15 ? 0 : 1 << dirs[Math.floor(random() * 4)];
        heldFor = 20 + Math.floor(random() * 90);
    }
    let buttons = racing ? held & ((1 << B.LEFT) | (1 << B.RIGHT)) | (1 << B.A) : held;
    const phase = frame % 47;
    if (!racing && phase < 4) buttons |= 1 << B.A;
    if (!racing && frame % 211 < 4) buttons |= 1 << B.B;
    if (frame % 1801 < 4) buttons |= 1 << B.START;
    if (racing && frame % 1801 >= 4 && frame % 1801 < 10) buttons |= 1 << B.A;
    return buttons;
}

const jit = () => core.module.rebitJit ?? { used: new Set(), free: [], table: { length: 0 } };
const mb = (bytes) => (bytes / 1048576).toFixed(0);
console.log(`${meta.name} (${gameId}) on ${artifact}: ${minutes} emulated minutes, uncapped, software renderer`);
console.log('min | ms/frame mean  p95  worst | blocks +compiled  compile ms | active slots  table | cached  code KiB | heap MB  rss MB');
let compiledBefore = 0;
let compileMsBefore = 0;
const statsLine = /JIT: frame (\d+), (\d+) blocks compiled, (\d+) bytes, (\d+) ms compiling/;
core.option('melonds_jit_stats', 'enabled');
const lastStats = () => {
    for (let i = core.logs.length - 1; i >= 0; i -= 1) {
        const match = statsLine.exec(core.logs[i]);
        if (match) return { blocks: Number(match[2]), compileMs: Number(match[4]) };
    }
    return { blocks: compiledBefore, compileMs: compileMsBefore };
};
const started = performance.now();
let frame = 0;
for (let minute = 1; minute <= minutes; minute += 1) {
    const times = new Float64Array(3600);
    for (let i = 0; i < 3600; i += 1, frame += 1) {
        core.setButtons(0, input(frame));
        const t = performance.now();
        core.runFrame();
        times[i] = performance.now() - t;
        core.call('recore_audio_clear');
    }
    if (core.logs.length > 4000) core.logs.splice(0, core.logs.length - 100);
    const sorted = Float64Array.from(times).sort();
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const stats = lastStats();
    const { used, table, cache } = jit();
    let codeBytes = 0;
    for (const block of cache?.values() ?? []) codeBytes += block.code.byteLength;
    const memory = process.memoryUsage();
    console.log(
        `${String(minute).padStart(3)} | ${mean.toFixed(2).padStart(6)} ${sorted[Math.floor(3600 * 0.95)].toFixed(2).padStart(5)} ${sorted[3599].toFixed(1).padStart(6)}` +
            ` | ${String(stats.blocks).padStart(6)} ${String(stats.blocks - compiledBefore).padStart(6)} ${String(stats.compileMs - compileMsBefore).padStart(9)}` +
            ` | ${String(used.size ?? used.length).padStart(12)} ${String(table.length).padStart(6)}` +
            ` | ${String(cache?.size ?? 0).padStart(6)} ${Math.ceil(codeBytes / 1024).toString().padStart(9)} | ${mb(memory.heapUsed).padStart(7)} ${mb(memory.rss).padStart(6)}`,
    );
    compiledBefore = stats.blocks;
    compileMsBefore = stats.compileMs;
}
core.call('recore_deinit');
if (jit().cache?.size) throw new Error('JIT cache retained after deinit');
console.log(`done in ${((performance.now() - started) / 1000).toFixed(0)} s`);
