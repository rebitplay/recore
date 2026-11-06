#!/usr/bin/env node
/*
 * Real games on snes9x_recore_1 (local only; no commercial content is committed):
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/snes9x-real.mjs [png-output-dir]
 *
 * Reads <fixtures>/snes9x/<gameId>/meta.json (ROM, production states and SRAM from RetroArch).
 * For every game: boots with its SRAM (when there is one), runs, and checks the picture is not black;
 * then loads every production state (RZIP, RASTATE) and checks the game keeps running from it
 * (frames advance, work RAM changes, picture not black). Prints ms per frame. With an output
 * directory, writes a PNG of each picture so they can be looked at.
 * Exits 0 without fixtures (skipped).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/snes9x_recore_1.js');
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'snes9x') : null;
const pngDir = process.argv[2] ?? null;
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;

if (!fixtures || !existsSync(fixtures)) {
    console.log('skipped: set REBIT_FIXTURES to the real test material');
    process.exit(0);
}
if (!existsSync(artifact)) {
    console.error(`build ${path.basename(artifact)} first`);
    process.exit(1);
}

/** RetroArch's containers, as the client's runtime/recore/state.ts reads them. */
function decodeState(input) {
    let bytes = input;
    let format = 'raw';
    if (bytes.length >= 20 && bytes.subarray(0, 6).toString('latin1') === '#RZIPv' && bytes[6] === 1 && bytes[7] === 0x23) {
        const total = bytes.readUInt32LE(12) + bytes.readUInt32LE(16) * 2 ** 32;
        const parts = [];
        for (let offset = 20; offset < bytes.length; ) {
            const size = bytes.readUInt32LE(offset);
            parts.push(inflateSync(bytes.subarray(offset + 4, offset + 4 + size)));
            offset += 4 + size;
        }
        bytes = Buffer.concat(parts);
        if (bytes.length !== total) throw new Error(`RZIP says ${total} bytes, inflated ${bytes.length}`);
        format = 'rzip';
    }
    if (bytes.subarray(0, 7).toString('latin1') !== 'RASTATE') return { core: bytes, format };
    format = format === 'rzip' ? 'rzip+rastate' : 'rastate';
    const blocks = [];
    let core = null;
    for (let offset = 8; offset + 8 <= bytes.length; ) {
        const marker = bytes.subarray(offset, offset + 4).toString('latin1');
        const size = bytes.readUInt32LE(offset + 4);
        blocks.push(marker.trim());
        if (marker === 'END ') break;
        if (marker === 'MEM ') core = bytes.subarray(offset + 8, offset + 8 + size);
        offset += 8 + ((size + 7) & ~7);
    }
    return { core, format: `${format} [${blocks.join(',')}]` };
}

function crc32(bytes) {
    let crc = ~0;
    for (const byte of bytes) {
        crc ^= byte;
        for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return ~crc >>> 0;
}

function png(width, height, rgb) {
    const chunk = (type, data) => {
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        out.write(type, 4, 'latin1');
        data.copy(out, 8);
        out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/** The picture as RGB, and how much of it is not black. */
function picture(core) {
    const frame = core.frame();
    const rgb = Buffer.alloc(frame.width * frame.height * 3);
    let lit = 0;
    for (let y = 0; y < frame.height; y += 1) {
        for (let x = 0; x < frame.width; x += 1) {
            const [r, g, b] = core.pixel(frame, x, y);
            rgb.set([r, g, b], (y * frame.width + x) * 3);
            if (r + g + b > 48) lit += 1;
        }
    }
    return { frame, rgb, lit: lit / (frame.width * frame.height) };
}

function run(core, frames, buttons = () => 0) {
    const started = performance.now();
    for (let i = 0; i < frames; i += 1) {
        core.setButtons(0, buttons(i));
        core.runFrame();
    }
    core.setButtons(0, 0);
    return (performance.now() - started) / frames;
}

const ramDiffers = (a, b) => a.some((value, index) => value !== b[index]);
let failures = 0;
const fail = (message) => {
    failures += 1;
    console.log(`  FAIL ${message}`);
};
if (pngDir) mkdirSync(pngDir, { recursive: true });

for (const gameId of readdirSync(fixtures).sort((a, b) => Number(a) - Number(b))) {
    const dir = path.join(fixtures, gameId);
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const rom = readFileSync(path.join(dir, meta.rom));
    const sramFile = meta.saves.find((save) => save.type === 'sram');
    console.log(`${gameId} ${meta.name} (${(rom.length / 1024) | 0} KiB${sramFile ? ', SRAM' : ''})`);

    // boot, with the production SRAM when there is one
    const core = await loadArtifact(artifact);
    core.loadContent(`/content/${meta.rom}`, rom);
    const romInfo = core.drainEvents().find((event) => event.type === 1 && /CRC32/.test(event.text ?? ''));
    if (romInfo) console.log(`  ${romInfo.text.replace(/\n/g, ' | ')}`);
    if (sramFile) {
        const sram = readFileSync(path.join(dir, sramFile.file));
        if (sram.length !== core.memory(RETRO_MEMORY_SAVE_RAM).length) fail(`SRAM is ${sram.length} bytes, the core has ${core.memory(RETRO_MEMORY_SAVE_RAM).length}`);
        core.writeMemory(RETRO_MEMORY_SAVE_RAM, sram);
    }
    // through the intro: wait, then press Start now and then; keep the brightest picture (intros fade)
    let boot = null;
    let bootMs = 0;
    for (let step = 0; step < 30; step += 1) {
        bootMs += run(core, 30, (i) => (step > 10 && step % 4 === 0 && i < 6 ? 1 << 3 : 0)) / 30;
        const shot = picture(core);
        if (!boot || shot.lit > boot.lit) boot = shot;
    }
    console.log(`  boot (brightest of 30 pictures over 900 frames): ${boot.frame.width}x${boot.frame.height}, ${(boot.lit * 100).toFixed(0)}% lit, ${bootMs.toFixed(2)} ms/frame`);
    if (boot.lit < 0.02) fail('boot picture stays black');
    if (pngDir) writeFileSync(path.join(pngDir, `${gameId}-boot.png`), png(boot.frame.width, boot.frame.height, boot.rgb));
    if (sramFile) {
        const sram = readFileSync(path.join(dir, sramFile.file));
        const now = core.memory(RETRO_MEMORY_SAVE_RAM);
        console.log(`  SRAM after boot: ${Buffer.from(now).equals(sram) ? 'unchanged' : 'changed by the game'}`);
    }

    for (const save of meta.saves.filter((entry) => entry.type === 'state')) {
        const decoded = decodeState(readFileSync(path.join(dir, save.file)));
        const expected = core.call('recore_state_size');
        let line = `  ${save.file}: ${decoded.format}, ${decoded.core?.length} bytes (core ${expected})`;
        try {
            core.loadState(decoded.core);
        } catch (error) {
            fail(`${line}: ${error.message}`);
            continue;
        }
        const frameBefore = core.frame().frame;
        const ram = core.memory(RETRO_MEMORY_SYSTEM_RAM);
        const ms = run(core, 600, (i) => (i % 40 < 20 ? 1 << 8 : 0) | (i % 90 < 30 ? 1 << 7 : 0));
        const advanced = core.frame().frame - frameBefore;
        const after = picture(core);
        const ramAfter = core.memory(RETRO_MEMORY_SYSTEM_RAM);
        // the loudest sample over the next half second
        let peak = 0;
        core.call('recore_audio_clear');
        for (let i = 0; i < 30; i += 1) {
            core.runFrame();
            peak = Math.max(peak, core.audioPeak());
        }
        line += `, ${after.frame.width}x${after.frame.height}, ${(after.lit * 100).toFixed(0)}% lit, audio peak ${peak}, ${ms.toFixed(2)} ms/frame`;
        console.log(line);
        if (advanced !== 600n) fail('frames did not advance');
        if (!ramDiffers(ram, ramAfter)) fail('work RAM did not change: the game is stuck');
        if (after.lit < 0.02) fail('picture is black');
        // a state taken now loads back and gives the same bytes
        const again = core.saveState();
        core.loadState(again);
        if (!Buffer.from(core.saveState()).equals(Buffer.from(again))) fail('save, load, save differs');
        if (pngDir) writeFileSync(path.join(pngDir, `${gameId}-${save.file.replace(/\.bin$/, '')}.png`), png(after.frame.width, after.frame.height, after.rgb));
    }
    core.call('recore_deinit');
}

console.log(failures ? `${failures} failure(s)` : 'all real games pass');
process.exit(failures ? 1 : 0);
