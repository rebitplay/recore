#!/usr/bin/env node
/*
 * Real Commodore 64 games on vice_x64_recore_1, headless. Needs a staff fixture library outside the
 * repository:
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/vice-real.mjs [screenshot-dir]
 *
 * For every game in $REBIT_FIXTURES/vice_x64/<gameId>/ (meta.json lists the files): boots it with
 * production's core options (buildRetroarchCoreConfig in rebit-client: autostart, true drive
 * emulation, joystick in port 2), checks it autostarts to a picture with sound, loads every
 * production state (RZIP around RASTATE, as RetroArch writes them) after the first frame, checks the
 * game keeps running, and round-trips a Recore state. Reports ms per frame. Writes PNG screenshots
 * into the screenshot directory (default /tmp/vice-real) to look at. Skips (exit 0) without the
 * fixtures or the artifact. Never commit fixture content.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/vice_x64_recore_1.js');
const fixtures = process.env.REBIT_FIXTURES ? path.join(process.env.REBIT_FIXTURES, 'vice_x64') : null;
const shots = process.argv[2] ?? '/tmp/vice-real';

if (!fixtures || !existsSync(fixtures) || !existsSync(artifact)) {
    console.log('skip: set REBIT_FIXTURES to a fixture library with vice_x64/ and build vice_x64_recore_1 first');
    process.exit(0);
}
mkdirSync(shots, { recursive: true });

/** rebit-client's buildRetroarchCoreConfig('vice_x64') with no per-game options. */
const PRODUCTION_OPTIONS = {
    vice_c64_model: 'C64 PAL auto',
    vice_joyport: '2',
    vice_joyport_type: '1',
    vice_autostart: 'enabled',
    vice_drive_true_emulation: 'enabled',
    vice_autoloadwarp: 'disabled',
    vice_warp_boost: 'disabled',
    vice_sid_engine: 'ReSID',
    vice_aspect_ratio: 'auto',
    vice_crop: 'disabled',
    vice_statusbar_startup: 'disabled',
    vice_statusbar_messages: 'enabled',
    vice_keyboard_keymap: 'positional',
};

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

/** Runs frames, returns ms per frame and the loudest sample. */
function run(core, count, buttons = () => 0) {
    let peak = 0;
    const start = performance.now();
    for (let i = 0; i < count; i += 1) {
        core.setButtons(0, buttons(i));
        core.runFrame();
        peak = Math.max(peak, core.audioPeak());
    }
    return { ms: (performance.now() - start) / count, peak };
}

let failures = 0;
const check = (ok, message) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
    if (!ok) failures += 1;
};

async function boot(meta, dir) {
    const core = await loadArtifact(artifact);
    for (const [key, value] of Object.entries(PRODUCTION_OPTIONS)) {
        core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v)));
    }
    core.call('recore_init');
    const contentPath = `/content/${meta.rom}`;
    if (!core.needsFile(contentPath)) throw new Error('VICE should read content from the file system');
    core.writeFile(contentPath, new Uint8Array(readFileSync(path.join(dir, meta.rom))));
    for (const file of meta.romFiles ?? []) core.writeFile(`/content/${file}`, new Uint8Array(readFileSync(path.join(dir, file))));
    core.loadPath(contentPath);
    return core;
}

for (const id of readdirSync(fixtures).sort((a, b) => Number(a) - Number(b))) {
    const dir = path.join(fixtures, id);
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    console.log(`${id} ${meta.name} (${meta.rom})`);

    // a cold boot: VICE autostarts the disk or tape (true drive emulation, no warp), as production does
    const core = await boot(meta, dir);
    // a real 1541 is slow: some disks need minutes, so wait up to five emulated minutes for the game
    let seconds = 0;
    let loading = { ms: 0 };
    let booted = picture(core);
    while (seconds < 300 && booted.colours <= 3) {
        loading = run(core, 50 * 10);
        seconds += 10;
        booted = picture(core);
    }
    check(booted.colours > 3, `autostarts to a picture after ${seconds} s (${booted.colours} colours) ${shot(core, `${id}-boot`)}`);
    const playing = run(core, 600, (i) => (i % 50 < 4 ? 1 : 0));
    check(playing.peak > 0, `sound (peak ${playing.peak})`);
    console.log(`  ${loading.ms.toFixed(2)} ms/frame loading, ${playing.ms.toFixed(2)} ms/frame running`);
    core.call('recore_deinit');

    for (const state of meta.saves.filter((save) => save.type === 'state')) {
        const bytes = new Uint8Array(readFileSync(path.join(dir, state.file)));
        const decoded = decodeRetroArchState(bytes);
        const game = await boot(meta, dir);
        // VICE takes states once its UI is up, after the first frame (Recore's launch-state path does the same)
        game.runFrame();
        game.loadState(decoded.core);
        const start = performance.now();
        const after = run(game, 50 * 10, (i) => (i % 50 < 4 ? 1 : 0));
        const shown = picture(game);
        check(
            shown.colours > 2,
            `${state.file} (${state.created}, ${decoded.format}, ${decoded.core.length} bytes) loads and runs (${shown.colours} colours, peak ${after.peak}, ${((performance.now() - start) / 500).toFixed(2)} ms/frame) ${shot(game, `${id}-${path.parse(state.file).name}`)}`,
        );
        // a Recore state of its own round-trips: the machine reloads from it and keeps going
        const ours = game.saveState();
        const counterBefore = picture(game).hash;
        run(game, 100);
        game.loadState(ours);
        run(game, 100);
        check(ours.length > 0 && picture(game).colours > 2, `Recore state (${ours.length} bytes) reloads (picture ${picture(game).hash === counterBefore ? 'same' : 'moved on'})`);
        game.call('recore_deinit');
    }
}

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
