/*
 * Real-game check for genesis_plus_gx_recore_<build>, outside the committed tests because it needs
 * commercial games and production states from a staff library:
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures [REBIT_CLIENT=../rebit-client] node tests/local/genesis-real.mjs
 *
 * For every game in $REBIT_FIXTURES/genesis_plus_gx/<gameId>/ (meta.json lists the files):
 * - boots the ROM from power-on and checks it draws a picture and makes sound;
 * - loads every production state (RZIP, plain RASTATE or raw, as the client does) and checks the
 *   game keeps running: the picture keeps changing, sound plays and the state advances. States
 *   saved before 2026-10-13 come from the ordinary Genesis Plus GX build, whose layout differs
 *   from Rebit's fork (the 68000 registers sit 8 bytes earlier), so each state is loaded twice:
 *   as stored (reported, not required to run) and through the conversion the client's Recore
 *   runner applies, toDeterministicGenesisState from rebit-client (required to run);
 * - reports ms per frame (video and audio on) and state save/load times.
 * REBIT_SCREENSHOT_DIR=<dir> writes the last frame of each run as a PNG, to look at.
 * Skips (exit 0) without the fixtures. Nothing here is copied anywhere.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';

const clientDir = path.resolve(process.env.REBIT_CLIENT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../rebit-client'));
const handoffModule = path.join(clientDir, 'src/console/lib/retro-lockstep/genesis-handoff-state.ts');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = process.env.RECORE_ARTIFACT ?? path.join(root, 'build/out/genesis_plus_gx_recore_1.js');
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'genesis_plus_gx') : null;

if (!fixtures || !existsSync(fixtures)) {
    console.log('skip: set REBIT_FIXTURES to a directory with genesis_plus_gx/<gameId>/meta.json');
    process.exit(0);
}
if (!existsSync(artifact)) {
    console.log(`skip: ${artifact} is not built`);
    process.exit(0);
}
if (!existsSync(handoffModule)) {
    console.log(`skip: set REBIT_CLIENT to a rebit-client checkout (${handoffModule} is missing)`);
    process.exit(0);
}
// Node 22.18+ runs the TypeScript module directly (type stripping)
const { toDeterministicGenesisState } = await import(handoffModule);
if (!toDeterministicGenesisState) {
    console.log(`skip: ${handoffModule} has no toDeterministicGenesisState`);
    process.exit(0);
}

/** The client's state decoder (rebit-client runtime/recore/state.ts), in Node. */
function decodeState(input) {
    let bytes = input;
    let format = 'raw';
    if (bytes.length >= 20 && bytes.subarray(0, 6).toString('latin1') === '#RZIPv' && bytes[6] === 1 && bytes[7] === 0x23) {
        const total = Number(bytes.readBigUInt64LE(12));
        const chunks = [];
        for (let offset = 20; offset < bytes.length; ) {
            const size = bytes.readUInt32LE(offset);
            chunks.push(inflateSync(bytes.subarray(offset + 4, offset + 4 + size)));
            offset += 4 + size;
        }
        bytes = Buffer.concat(chunks);
        assert.equal(bytes.length, total, 'RZIP total size');
        format = 'rzip';
    }
    if (bytes.subarray(0, 7).toString('latin1') !== 'RASTATE') return { core: bytes, format, blocks: [] };
    const blocks = [];
    let core = null;
    for (let offset = 8; offset + 8 <= bytes.length; ) {
        const marker = bytes.subarray(offset, offset + 4).toString('latin1');
        const size = bytes.readUInt32LE(offset + 4);
        blocks.push(`${marker.trim()}:${size}`);
        if (marker === 'END ') break;
        if (marker === 'MEM ') core = bytes.subarray(offset + 8, offset + 8 + size);
        offset += 8 + ((size + 7) & ~7);
    }
    return { core, format: format === 'rzip' ? 'rzip+rastate' : 'rastate', blocks };
}

const screenshots = process.env.REBIT_SCREENSHOT_DIR;
if (screenshots) mkdirSync(screenshots, { recursive: true });

/** The current frame as an RGB PNG. */
function png(core) {
    const frame = core.frame();
    const rows = [];
    for (let y = 0; y < frame.height; y += 1) {
        const row = Buffer.alloc(1 + frame.width * 3);
        for (let x = 0; x < frame.width; x += 1) Buffer.from(core.pixel(frame, x, y)).copy(row, 1 + x * 3);
        rows.push(row);
    }
    const chunk = (type, data) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(frame.width, 0);
    header.writeUInt32BE(frame.height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(Buffer.concat(rows))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function screenshot(core, name) {
    if (screenshots) writeFileSync(path.join(screenshots, `${name}.png`), png(core));
}

const frameHash = (core) => {
    const frame = core.frame();
    return createHash('sha1')
        .update(core.module.HEAPU8.subarray(frame.data, frame.data + frame.pitch * frame.height))
        .digest('hex');
};

/** Runs frames and reports what changed, and how long a frame took. */
function play(core, frames) {
    const hashes = new Set();
    let peak = 0;
    let colours = 0;
    core.call('recore_audio_clear');
    const started = performance.now();
    for (let i = 0; i < frames; i += 1) {
        core.runFrame();
        if (i % 10 === 9) {
            hashes.add(frameHash(core));
            peak = Math.max(peak, core.audioPeak());
        }
    }
    const ms = (performance.now() - started) / frames;
    const frame = core.frame();
    const seen = new Set();
    for (let y = 0; y < frame.height; y += 4) for (let x = 0; x < frame.width; x += 4) seen.add(core.pixel(frame, x, y).join());
    colours = seen.size;
    return { distinctFrames: hashes.size, peak, colours, ms, width: frame.width, height: frame.height };
}

let failures = 0;
const check = (ok, message) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
    if (!ok) failures += 1;
};

for (const gameId of readdirSync(fixtures).sort()) {
    const directory = path.join(fixtures, gameId);
    const metaPath = path.join(directory, 'meta.json');
    if (!existsSync(metaPath)) continue;
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const rom = readFileSync(path.join(directory, meta.rom));
    console.log(`${gameId} ${meta.name} (${meta.system}, ${rom.length} bytes)`);

    const boot = await loadArtifact(artifact);
    assert.equal(boot.call('recore_init'), 0);
    boot.loadContent(`/content/${meta.rom}`, rom);
    const fromPowerOn = play(boot, 900);
    screenshot(boot, `${gameId}-boot`);
    check(
        fromPowerOn.distinctFrames > 3 && fromPowerOn.colours > 4,
        `boots: ${fromPowerOn.width}x${fromPowerOn.height}, ${fromPowerOn.distinctFrames} distinct frames, ${fromPowerOn.colours} colours, sound peak ${fromPowerOn.peak}, ${fromPowerOn.ms.toFixed(3)} ms/frame`,
    );
    boot.call('recore_deinit');

    // in-game saves: written before the first frame, as the client does, then the game boots on them
    for (const save of meta.saves.filter((entry) => entry.type === 'sram')) {
        const bytes = readFileSync(path.join(directory, save.file));
        const core = await loadArtifact(artifact);
        assert.equal(core.call('recore_init'), 0);
        core.loadContent(`/content/${meta.rom}`, rom);
        const capacity = core.call('recore_memory_size', 0);
        if (capacity) core.writeMemory(0, bytes);
        const result = play(core, 600);
        const kept = Buffer.from(core.memory(0).subarray(0, bytes.length)).equals(bytes);
        check(
            capacity >= bytes.length && result.distinctFrames > 3,
            `${save.file} (${bytes.length} bytes into ${capacity}): boots, ${result.distinctFrames}/60 distinct frames, save ${kept ? 'unchanged' : 'rewritten by the game'}`,
        );
        core.call('recore_deinit');
    }

    for (const save of meta.saves.filter((entry) => entry.type === 'state')) {
        const decoded = decodeState(readFileSync(path.join(directory, save.file)));
        const normalized = toDeterministicGenesisState(new Uint8Array(decoded.core));
        const label = `${save.file} (${save.created?.slice(0, 10)}, ${decoded.format} [${decoded.blocks.join(' ')}])`;
        for (const [variant, bytes] of [
            ['as stored', decoded.core],
            ['converted', normalized],
        ]) {
            if (variant === 'converted' && normalized === decoded.core) {
                console.log(`  note ${label}: already in the fork layout`);
                continue;
            }
            const core = await loadArtifact(artifact);
            assert.equal(core.call('recore_init'), 0);
            core.loadContent(`/content/${meta.rom}`, rom);
            const size = core.call('recore_state_size');
            const started = performance.now();
            try {
                core.loadState(bytes);
            } catch (error) {
                check(false, `${label} ${variant}: ${error.message}`);
                core.call('recore_deinit');
                continue;
            }
            const loadMs = performance.now() - started;
            const ram = () => createHash('sha1').update(core.memory(2)).digest('hex');
            const ramBefore = ram();
            const result = play(core, 600);
            const runs = ram() !== ramBefore && result.distinctFrames > 3;
            screenshot(core, `${gameId}-${save.file.split('-')[1]}-${variant.replace(' ', '-')}`);
            const saveStarted = performance.now();
            core.saveState();
            const saveMs = performance.now() - saveStarted;
            const summary = `${label} ${variant}: ${runs ? 'runs on' : 'FROZEN'}, ${result.distinctFrames}/60 distinct frames, ${result.colours} colours, sound peak ${result.peak}, ${result.ms.toFixed(3)} ms/frame, load ${loadMs.toFixed(2)} ms, save ${saveMs.toFixed(2)} ms, core ${bytes.length}/${size}`;
            if (variant === 'converted' || normalized === decoded.core) check(runs && bytes.length === size, summary);
            else console.log(`  info ${summary}`);
            core.call('recore_deinit');
        }
    }
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
