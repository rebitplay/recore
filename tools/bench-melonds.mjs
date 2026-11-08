// Frame cost of a melonDS Recore artifact on real games, and a hash of each game's state after the
// measured frames, so a speed change that alters emulation shows up. Fixtures are never committed:
//   REBIT_FIXTURES=/tmp/rt-fixtures node tools/bench-melonds.mjs build/out/melonds_recore_3.js [frames]
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { decodeRetroArchState } from '../tests/local/retroarch-state.mjs';
import { loadArtifact } from '../tests/wasm/harness.mjs';

const [artifact, framesArg = '600'] = process.argv.slice(2);
const frames = Number(framesArg);
const root = path.join(process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures', 'melonds');
const results = [];
// BENCH_GAMES=1043 BENCH_STATES=956067,956053: only those (quick A/B on one game)
const onlyGames = process.env.BENCH_GAMES?.split(',');
const onlyStates = process.env.BENCH_STATES?.split(',');
for (const id of readdirSync(root).sort()) {
    if (onlyGames && !onlyGames.includes(id)) continue;
    const dir = path.join(root, id);
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    for (const save of meta.saves.filter(
        (entry) => entry.type === 'state' && (!onlyStates || onlyStates.some((state) => entry.file.includes(state))),
    )) {
        const core = await loadArtifact(path.resolve(artifact));
        core.call('recore_init');
        core.loadContent(`/content/${meta.rom}`, readFileSync(path.join(dir, meta.rom)));
        for (let i = 0; i < 5; i += 1) core.runFrame();
        const decoded = decodeRetroArchState(new Uint8Array(readFileSync(path.join(dir, save.file))));
        try {
            core.loadState(decoded.core ?? decoded);
        } catch {
            results.push({ game: meta.name, state: save.file, error: 'state did not load' });
            continue;
        }
        for (let i = 0; i < 120; i += 1) core.runFrame();
        // BENCH_FF=4: fast-forward as Recore's runner does it, where only every 4th frame is shown
        const ff = Number(process.env.BENCH_FF ?? 1);
        const times = [];
        for (let i = 0; i < frames; i += 1) {
            const shown = (i + 1) % ff === 0;
            const flags = ff > 1 ? (shown ? 1 | 2 | 4 | 8 : 4 | 8) : 7;
            const started = performance.now();
            core.runFrame(flags);
            times.push(performance.now() - started);
        }
        const hash = createHash('sha256').update(core.saveState()).digest('hex').slice(0, 16);
        // the last shown picture, so renderer changes must draw the same pixels
        const frame = core.frame();
        const pixels = frame.data
            ? core.module.HEAPU8.subarray(frame.data, frame.data + frame.pitch * frame.height)
            : new Uint8Array(0);
        const picture = createHash('sha256').update(pixels).digest('hex').slice(0, 12);
        times.sort((a, b) => a - b);
        const mean = times.reduce((sum, value) => sum + value, 0) / times.length;
        results.push({
            game: meta.name.split(' (')[0],
            state: save.file.replace(/^state-(\d+).*/, '$1'),
            meanMs: +mean.toFixed(2),
            p95Ms: +times[Math.floor(times.length * 0.95)].toFixed(2),
            fps: +(1000 / mean).toFixed(1),
            hash,
            picture,
        });
        try {
            core.call('recore_deinit');
        } catch {
            /* the instance is dropped */
        }
    }
}
const totalMs = results.reduce((sum, row) => sum + (row.meanMs ?? 0), 0);
console.log(JSON.stringify({ artifact: path.basename(artifact), totalMs: +totalMs.toFixed(2), results }));
