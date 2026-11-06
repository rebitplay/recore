#!/usr/bin/env node
/*
 * Real-game check of melonds_recore_1 on a staff library (never committed):
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/melonds-real.mjs [out-dir]
 * For every game in $REBIT_FIXTURES/melonds/<gameId>/ it boots with the BIOS files production
 * serves, restores the production save, loads every production state, runs 4 seconds, and writes
 * a PNG of both screens per state (default out-dir /tmp/melonds-real) with the frame time and
 * the audio level, so the pictures can be checked by eye. Skips without the fixtures.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES;
if (!fixtures || !existsSync(path.join(fixtures, 'melonds'))) {
    console.log('skipped: set REBIT_FIXTURES to the staff fixture directory');
    process.exit(0);
}
const outDir = process.argv[2] ?? '/tmp/melonds-real';
mkdirSync(outDir, { recursive: true });
const BIOS = ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin', 'BIOSGBA.ROM', 'key.cfg'];

function crc32(bytes) {
    let crc = ~0;
    for (const byte of bytes) {
        crc ^= byte;
        for (let k = 0; k < 8; k += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    return ~crc >>> 0;
}

function png(width, height, rgb) {
    const chunk = (type, data) => {
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        out.write(type, 4, 'ascii');
        data.copy(out, 8);
        out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function screenshot(core, file) {
    const frame = core.frame();
    const rgb = Buffer.alloc(frame.width * frame.height * 3);
    for (let y = 0; y < frame.height; y += 1) {
        for (let x = 0; x < frame.width; x += 1) {
            const [r, g, b] = core.pixel(frame, x, y);
            rgb.set([r, g, b], (y * frame.width + x) * 3);
        }
    }
    writeFileSync(file, png(frame.width, frame.height, rgb));
}

for (const id of readdirSync(path.join(fixtures, 'melonds'))) {
    const dir = path.join(fixtures, 'melonds', id);
    if (!existsSync(path.join(dir, 'meta.json'))) continue;
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const base = meta.rom.replace(/\.[^.]+$/, '');
    const core = await loadArtifact(path.join(root, 'build/out/melonds_recore_1.js'));
    core.call('recore_init');
    for (const file of BIOS) core.module.FS.writeFile(`/system/${file}`, readFileSync(path.join(fixtures, 'bios/nds', file)));
    const sram = meta.saves.find((save) => save.type === 'sram');
    if (sram) core.module.FS.writeFile(`/saves/${base}.sav`, readFileSync(path.join(dir, sram.file)));
    const started = performance.now();
    core.loadContent(`/content/${meta.rom}`, readFileSync(path.join(dir, meta.rom)));
    console.log(`${meta.name} (${id}): loaded in ${(performance.now() - started).toFixed(0)} ms`);
    for (let i = 0; i < 240; i += 1) core.runFrame();
    screenshot(core, path.join(outDir, `${id}-boot.png`));
    for (const entry of meta.saves.filter((save) => save.type === 'state')) {
        const { core: raw, format } = decodeRetroArchState(readFileSync(path.join(dir, entry.file)));
        core.loadState(raw);
        core.call('recore_audio_clear');
        let peak = 0;
        const t = performance.now();
        for (let i = 0; i < 240; i += 1) {
            core.runFrame();
            peak = Math.max(peak, core.audioPeak());
        }
        const ms = (performance.now() - t) / 240;
        const file = path.join(outDir, `${id}-${entry.file.replace(/\.bin$/, '')}.png`);
        screenshot(core, file);
        console.log(`  ${entry.file} (${format}): ${ms.toFixed(2)} ms/frame, audio peak ${peak} -> ${file}`);
    }
    core.call('recore_deinit');
}
