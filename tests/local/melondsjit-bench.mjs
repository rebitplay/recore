#!/usr/bin/env node
/*
 * Emulation-only benchmark of the melonDS JIT core on a staff library (never committed): the null
 * renderer (melonds_bench_null_renderer), fixed frames and input, the median of RUNS runs (default 3):
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/melondsjit-bench.mjs <artifact> [soul|pkmn|mkds|kh...]
 * BENCH_RELOAD=1 checks main RAM after three identical 120-frame replays before timing.
 * BENCH_VERIFY=1 hashes audio, main RAM and the final state instead of measuring speed.
 * Workloads: mkds (1043, racing), soul (180, SoulSilver city), pkmn (14136, boot, Continue, walking), kh
 * (5341, boot to the menus). OPTS=key=value,... sets core options (melonds_sync_cycles=512). The
 * state hash at the end shows the emulation is unchanged between builds; the host clock is pinned so
 * the RTC (and states from a boot) are the same every run. Typical spread between runs is under 1%.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

// the RTC reads the host clock: pinned, boots replay the same
{
    const fixed = Date.UTC(2026, 10, 27, 12, 0, 0);
    Date.now = () => fixed;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES;
if (!fixtures || !existsSync(path.join(fixtures, 'melonds'))) {
    console.log('skipped: set REBIT_FIXTURES to the staff fixture directory');
    process.exit(0);
}
const [artifact, ...names] = process.argv.slice(2);
const RUNS = Number(process.env.RUNS ?? 3);
const W = {
    soul: { id: '180', scene: 'city', warm: 120, frames: 1800, input: (f) => f % 240 < 120 ? 16 : 32 },
    mkds: { id: '1043', scene: 'race1', warm: 300, frames: 2400, input: (f) => (f % 120 < 60 ? 64 : 128) | 256 | (f % 97 < 3 ? 1 : 0) },
    pkmn: { id: '14136', warm: 2400, frames: 3000, input: (f) => (f < 2400 ? (f % 90 < 4 ? 256 : f % 200 < 4 ? 8 : 0) : (f % 240 < 120 ? 16 : 32) | (f % 47 < 3 ? 256 : 0)) },
    kh: { id: '5341', warm: 1800, frames: 2400, input: (f) => (f % 180 < 4 ? 8 : f % 90 < 4 ? 256 : 0) },
};
async function once(name) {
    const w = W[name];
    const dir = path.join(fixtures, 'melonds', w.id);
    const meta = JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8'));
    const core = await loadArtifact(path.join(root, 'build/out', `${artifact}.js`));
    core.option('melonds_opengl_renderer', 'disabled');
    core.option('melonds_bench_null_renderer', 'enabled');
    for (const o of (process.env.OPTS ?? '').split(',').filter(Boolean)) { const [k, v] = o.split('='); core.option(k, v); }
    core.call('recore_init');
    for (const f of ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin', 'BIOSGBA.ROM', 'key.cfg']) core.module.FS.writeFile(`/system/${f}`, readFileSync(path.join(fixtures, 'bios/nds', f)));
    const sram = meta.saves.find((s) => s.type === 'sram');
    if (sram) core.module.FS.writeFile(`/saves/${meta.rom.replace(/\.[^.]+$/, '')}.sav`, readFileSync(path.join(dir, sram.file)));
    core.loadContent(`/content/${meta.rom}`, readFileSync(path.join(dir, meta.rom)));
    if (w.scene) {
        const file = path.join(fixtures, 'melonds-1x', `${w.id}-${w.scene}.state`);
        // Older fixture sets keep the compatible state in the game's directory instead.
        const state = existsSync(file) ? readFileSync(file)
            : decodeRetroArchState(readFileSync(path.join(dir, meta.saves.find((s) => s.type === 'state').file))).core;
        core.loadState(state);
    }
    const run = (from, to) => { for (let f = from; f < to; f++) { core.setButtons(0, w.input(f)); core.runFrame(); core.call('recore_audio_clear'); } };
    run(0, w.warm);
    if (process.env.BENCH_RELOAD) {
        const saved = core.saveState();
        const hashes = [];
        for (let n = 0; n < 3; n++) {
            core.loadState(saved);
            run(w.warm, w.warm + 120);
            hashes.push(createHash('sha256').update(core.memory(2)).digest('hex').slice(0, 16));
        }
        if (new Set(hashes).size !== 1) throw new Error(`${name}: main RAM diverged after reload: ${hashes}`);
        console.log(`${name}: main RAM after three replays: ${hashes[0]}`);
        core.loadState(saved);
    }
    if (process.env.BENCH_VERIFY) {
        const audio = createHash('sha256');
        for (let f = w.warm; f < w.warm + w.frames; f++) {
            core.setButtons(0, w.input(f));
            core.runFrame();
            const count = core.call('recore_audio_read', 8192);
            const start = core.call('recore_audio_buffer');
            audio.update(core.module.HEAPU8.subarray(start, start + count * 4));
        }
        const ram = createHash('sha256').update(core.memory(2)).digest('hex');
        const state = createHash('sha256').update(core.saveState()).digest('hex');
        core.call('recore_deinit');
        console.log(`${name}: RAM ${ram} PCM ${audio.digest('hex')} state ${state}`);
        return;
    }
    const t = performance.now();
    run(w.warm, w.warm + w.frames);
    const ms = (performance.now() - t) / w.frames;
    const h = core.stateHash(0n).toString(16).slice(-8);
    core.call('recore_deinit');
    return { ms, h };
}
for (const name of names.length ? names : Object.keys(W)) {
    if (process.env.BENCH_VERIFY) {
        await once(name);
        continue;
    }
    const results = [];
    for (let i = 0; i < RUNS; i++) results.push(await once(name));
    const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
    console.log(`${artifact.padEnd(28)} ${name.padEnd(5)} median ${sorted[Math.floor(RUNS / 2)].toFixed(3)} ms/frame (min ${sorted[0].toFixed(3)}) state ${results[0].h}${results.every((r) => r.h === results[0].h) ? '' : ' NONDETERMINISTIC'}`);
}
