#!/usr/bin/env node
/*
 * Real-game check of dosbox_pure_recore_1 on a staff library (never committed):
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/dosbox-real.mjs [out-dir]
 * For every game in $REBIT_FIXTURES/dosbox_pure/<gameId>/ and every production state there, it
 * boots the ZIP with production's options, restores the drive changes a Rebit DOS save bundle
 * carries (rebit-dos.json, emulator.state, saves/<game>.pure.zip) to /saves, and loads the state
 * the way the console does: DOSBox Pure takes a state only while a program runs, so, as a player
 * would, it starts a program from the start menu and offers the state (the console offers it every
 * second); when the program ends without taking it (an installer), it resets to the menu and tries
 * the next one. Then it runs
 * 4 seconds and writes a PNG per state (default out-dir /tmp/dosbox-real) with the frame time and
 * the audio level, so the pictures can be checked by eye. Skips without the fixtures.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES;
if (!fixtures || !existsSync(path.join(fixtures, 'dosbox_pure'))) {
    console.log('skipped: set REBIT_FIXTURES to the staff fixture directory');
    process.exit(0);
}
const outDir = process.argv[2] ?? '/tmp/dosbox-real';
mkdirSync(outDir, { recursive: true });
const RETROK_RETURN = 13;
const RETROK_DOWN = 274;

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
        for (let x = 0; x < frame.width; x += 1) rgb.set(core.pixel(frame, x, y), (y * frame.width + x) * 3);
    }
    writeFileSync(file, png(frame.width, frame.height, rgb));
}

/** A Rebit DOS save bundle (a ZIP) or a bare RetroArch state, as dos-saves.ts unpacks it. */
function unpack(file) {
    const bytes = readFileSync(file);
    if (bytes.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') return { state: bytes, saves: [] };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dosbox-real-'));
    try {
        execFileSync('unzip', ['-q', file, '-d', dir]);
        const manifest = JSON.parse(readFileSync(path.join(dir, 'rebit-dos.json'), 'utf8'));
        if (manifest.format !== 'rebit-dos-save' || manifest.kind !== 'state') throw new Error(`${file}: not a DOS state bundle`);
        const savesDir = path.join(dir, 'saves');
        const saves = existsSync(savesDir)
            ? readdirSync(savesDir).map((name) => ({ name, bytes: readFileSync(path.join(savesDir, name)) }))
            : [];
        return { state: readFileSync(path.join(dir, 'emulator.state')), saves, core: manifest.core };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** About a display refresh between frames, as in a browser: DOSBox Pure's start menu reads keys in real time. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 12));

let failures = 0;
for (const id of readdirSync(path.join(fixtures, 'dosbox_pure'))) {
    const dir = path.join(fixtures, 'dosbox_pure', id);
    if (!existsSync(path.join(dir, 'meta.json'))) continue;
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    for (const save of meta.saves.filter((entry) => entry.type === 'state')) {
        const bundle = unpack(path.join(dir, save.file));
        const decoded = decodeRetroArchState(new Uint8Array(bundle.state));
        const core = await loadArtifact(path.join(root, 'build/out/dosbox_pure_recore_1.js'));
        // the console's options for DOSBox Pure (use-emulator.ts buildRetroarchCoreConfig)
        core.withString('dosbox_pure_force60fps', (k) => core.withString('true', (v) => core.call('recore_option_set', k, v)));
        core.call('recore_init');
        for (const file of bundle.saves) core.writeFile(`/saves/${file.name}`, file.bytes);
        const started = performance.now();
        core.writeFile(`/content/${meta.rom}`, readFileSync(path.join(dir, meta.rom)));
        core.loadPath(`/content/${meta.rom}`);
        const loadMs = performance.now() - started;

        const frames = async (count) => {
            for (let i = 0; i < count; i += 1) {
                core.runFrame();
                core.audioPeak();
                await pause();
            }
        };
        const press = async (keycode) => {
            core.call('recore_key_event', 1, keycode, 0, 0);
            await frames(6);
            core.call('recore_key_event', 0, keycode, 0, 0);
            await frames(6);
        };
        const offer = () => {
            try {
                core.loadState(decoded.core);
                return true;
            } catch {
                return false;
            }
        };
        let program = null;
        await frames(60);
        for (let item = 0; item < 8 && program === null; item += 1) {
            if (item > 0) {
                core.call('recore_reset');
                await frames(90);
            }
            for (let down = 0; down < item; down += 1) await press(RETROK_DOWN);
            await press(RETROK_RETURN);
            for (let second = 0; second < 3 && program === null; second += 1) {
                await frames(60);
                if (offer()) program = item;
            }
        }
        const loadedAfter = program;
        let peak = 0;
        const costs = [];
        for (let frame = 0; frame < 240; frame += 1) {
            const before = performance.now();
            core.runFrame();
            costs.push(performance.now() - before);
            peak = Math.max(peak, core.audioPeak());
            await new Promise((resolve) => setTimeout(resolve, 12));
        }
        costs.sort((a, b) => a - b);
        const image = path.join(outDir, `${id}-${save.file.replace(/\.bin$/, '')}.png`);
        screenshot(core, image);
        const messages = core.drainEvents().filter((event) => event.type === 2).map((event) => event.text);
        const ok = program !== null;
        if (!ok) failures += 1;
        console.log(
            `${meta.name} ${save.file}: ${decoded.format}${bundle.saves.length ? ` + ${bundle.saves.map((f) => f.name).join(', ')}` : ''}` +
                `${bundle.core ? ` (${bundle.core})` : ''}, game loaded in ${loadMs.toFixed(0)} ms, ` +
                `state ${ok ? `loaded into start-menu program #${program + 1}` : 'NOT LOADED'}, ` +
                `frame wait median ${costs[costs.length >> 1].toFixed(2)} ms p95 ${costs[Math.floor(costs.length * 0.95)].toFixed(2)} ms, ` +
                `audio peak ${peak} -> ${image}`,
        );
        if (messages.length) console.log(`  core messages: ${messages.join(' | ')}`);
    }
}
process.exit(failures ? 1 : 0);
