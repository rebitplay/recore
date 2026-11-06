#!/usr/bin/env node
/*
 * Real games on sameboy_recore_1, headless. Needs a staff fixture library outside the repository:
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/sameboy-real.mjs [screenshot-dir]
 *
 * For every game in $REBIT_FIXTURES/sameboy/<gameId>/ (meta.json lists the files): boots the ROM with
 * its in-game save (SRAM as production stores it), loads every production state (RZIP around
 * RASTATE, as RetroArch writes them) and checks the game keeps running, and reports ms per frame.
 * Writes PNG screenshots into the screenshot directory (default /tmp/sameboy-real) to look at.
 * Skips (exit 0) without the fixtures or the artifact. Never commit fixture content.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/sameboy_recore_1.js');
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'sameboy') : null;
const shots = process.argv[2] ?? '/tmp/sameboy-real';

if (!fixtures || !existsSync(fixtures) || !existsSync(artifact)) {
    console.log('skip: set REBIT_FIXTURES to a fixture library with sameboy/ and build sameboy_recore_1 first');
    process.exit(0);
}
mkdirSync(shots, { recursive: true });

/** RZIP (#RZIPv1#) → RASTATE blocks → the MEM block; raw data passes through. */
function coreState(bytes) {
    let data = bytes;
    const format = [];
    if (Buffer.from(data.subarray(0, 6)).toString('latin1') === '#RZIPv' && data[6] === 1) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const total = view.getUint32(12, true) + view.getUint32(16, true) * 2 ** 32;
        const parts = [];
        for (let offset = 20; offset < data.length; ) {
            const size = view.getUint32(offset, true);
            parts.push(inflateSync(data.subarray(offset + 4, offset + 4 + size)));
            offset += 4 + size;
        }
        data = new Uint8Array(Buffer.concat(parts));
        if (data.length !== total) throw new Error(`RZIP size ${data.length}, header says ${total}`);
        format.push('rzip');
    }
    if (Buffer.from(data.subarray(0, 7)).toString('latin1') !== 'RASTATE') return { mem: data, format: [...format, 'raw'], blocks: [] };
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const blocks = [];
    let mem = null;
    for (let offset = 8; offset + 8 <= data.length; ) {
        const marker = Buffer.from(data.subarray(offset, offset + 4)).toString('latin1');
        const size = view.getUint32(offset + 4, true);
        blocks.push(`${marker.trim()}:${size}`);
        if (marker === 'END ') break;
        if (marker === 'MEM ') mem = data.subarray(offset + 8, offset + 8 + size);
        offset += 8 + ((size + 7) & ~7);
    }
    return { mem, format: [...format, 'rastate'], blocks };
}

/** Byte offset of a field in SameBoy's native state: sections are a u32 size and the data, after an
 * 8-byte header, in the order of save_state_internal (Core/save_state.c). */
function videoSectionOffset(state) {
    const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
    let offset = 8;
    for (const name of ['core_state', 'dma', 'mbc', 'hram', 'timing', 'apu', 'rtc']) {
        offset += 4 + view.getUint32(offset, true);
        void name;
    }
    return offset + 4;
}
// video section field reset by SameBoy's sanitize_state on every load: "object_low_line_address &=
// gb->vram_size & ~1" (the mask should be vram_size - 1), so it is always 0 after a load
const OBJECT_LOW_LINE_ADDRESS = 0x1b0;

function png(file, frame, rgb) {
    const { width, height } = frame;
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) raw.set(rgb(x, y), y * (width * 3 + 1) + 1 + x * 3);
    }
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (bytes) => {
        let c = 0xffffffff;
        for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const out = Buffer.alloc(8 + data.length + 4);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc(body), 8 + data.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    writeFileSync(
        file,
        Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]),
    );
}

/** Distinct colours in a frame and a hash of its pixels. */
function picture(core) {
    const frame = core.frame();
    const colours = new Set();
    let hash = 0;
    for (let y = 0; y < frame.height; y += 2) {
        for (let x = 0; x < frame.width; x += 2) {
            const [r, g, b] = core.pixel(frame, x, y);
            colours.add((r << 16) | (g << 8) | b);
            hash = (Math.imul(hash, 31) + ((r << 16) | (g << 8) | b)) | 0;
        }
    }
    return { frame, colours: colours.size, hash };
}

function shot(core, name) {
    const frame = core.frame();
    const file = path.join(shots, `${name}.png`);
    png(file, frame, (x, y) => core.pixel(frame, x, y));
    return file;
}

function timeFrames(core, count, flags = 7) {
    const start = performance.now();
    for (let i = 0; i < count; i += 1) {
        core.runFrame(flags);
        if (flags & 2) core.call('recore_audio_clear');
    }
    return (performance.now() - start) / count;
}

let failures = 0;
const check = (ok, message) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
    if (!ok) failures += 1;
};

for (const id of readdirSync(fixtures).sort((a, b) => Number(a) - Number(b))) {
    const dir = path.join(fixtures, id);
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const rom = new Uint8Array(readFileSync(path.join(dir, meta.rom)));
    console.log(`${id} ${meta.name} (${meta.system}, ${rom.length} bytes, CGB flag 0x${rom[0x143].toString(16)})`);
    const sramFile = meta.saves.find((save) => save.type === 'sram');

    const boot = async () => {
        const core = await loadArtifact(artifact);
        core.call('recore_init');
        core.loadContent(`/content/${meta.rom}`, rom);
        return core;
    };

    // a cold boot with the in-game save, as production launches a game
    const core = await boot();
    const info = core.info();
    check(info.raGameConsoleId === (rom[0x143] & 0x80 ? 6 : 4), `RA console ${info.raGameConsoleId}`);
    if (sramFile) {
        const save = new Uint8Array(readFileSync(path.join(dir, sramFile.file)));
        const size = core.memory(0).length;
        check(save.length === size, `in-game save ${save.length} bytes, SAVE_RAM ${size} bytes, RTC ${core.memory(1).length} bytes`);
        core.writeMemory(0, save);
    }
    for (let i = 0; i < 600; i += 1) core.runFrame();
    const booted = picture(core);
    check(booted.colours > 1, `boots to a picture (${booted.colours} colours) ${shot(core, `${id}-boot`)}`);
    if (sramFile) {
        const save = new Uint8Array(readFileSync(path.join(dir, sramFile.file)));
        let same = 0;
        const now = core.memory(0);
        for (let i = 0; i < save.length; i += 1) if (now[i] === save[i]) same += 1;
        check(same > save.length * 0.9, `the in-game save is in SAVE_RAM after boot (${((same / save.length) * 100).toFixed(1)}% unchanged)`);
    }
    const msAll = timeFrames(core, 600);
    const msNoAudio = timeFrames(core, 600, 1);
    console.log(`  ${msAll.toFixed(2)} ms/frame with audio, ${msNoAudio.toFixed(2)} ms/frame video only`);
    core.call('recore_deinit');

    for (const state of meta.saves.filter((save) => save.type === 'state')) {
        const bytes = new Uint8Array(readFileSync(path.join(dir, state.file)));
        const decoded = coreState(bytes);
        const game = await boot();
        const size = game.call('recore_state_size');
        check(decoded.mem && decoded.mem.length === size, `${state.file} (${state.created}): ${decoded.format.join('+')} [${decoded.blocks.join(' ')}], MEM ${decoded.mem?.length} bytes, core ${size}`);
        game.loadState(decoded.mem);
        const loadedHash = game.stateHash();
        const start = performance.now();
        game.runFrame();
        const first = picture(game);
        for (let i = 0; i < 299; i += 1) game.runFrame();
        const ms = (performance.now() - start) / 300;
        const after = picture(game);
        const moved = game.stateHash() !== loadedHash;
        check(first.colours > 1 && moved, `loads and keeps running (${first.colours} colours, ${ms.toFixed(2)} ms/frame) ${shot(game, `${id}-${path.parse(state.file).name}-a`)}`);
        // a few seconds with input, then a Recore state of its own round-trips
        for (let i = 0; i < 300; i += 1) {
            game.setButtons(0, i % 60 < 5 ? 1 << 8 : 0);
            game.runFrame();
        }
        shot(game, `${id}-${path.parse(state.file).name}-b`);
        const again = game.saveState();
        game.loadState(again);
        const reloaded = game.saveState();
        const field = videoSectionOffset(again) + OBJECT_LOW_LINE_ADDRESS;
        const differing = [];
        for (let i = 0; i < again.length; i += 1) if (again[i] !== reloaded[i] && i !== field && i !== field + 1) differing.push(i);
        game.loadState(reloaded);
        const stable = Buffer.from(game.saveState()).equals(Buffer.from(reloaded));
        check(
            differing.length === 0 && stable,
            `Recore state round-trips (${again.length} bytes; only SameBoy's sanitized object_low_line_address changes, then stable); picture ${after.hash === first.hash ? 'static' : 'changing'}`,
        );
        game.call('recore_deinit');
    }
}

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
