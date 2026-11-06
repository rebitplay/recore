#!/usr/bin/env node
/*
 * Real games on the wave 6 artifacts (stella2014, a5200, prosystem, handy, cap32, fuse), headless.
 * Needs a staff fixture library outside the repository:
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tests/local/atari-computers-real.mjs [screenshot-dir]
 *
 * For every game in $REBIT_FIXTURES/<core>/<gameId>/ (meta.json lists the files): boots the game with
 * production's options, runs it, loads every production state (RZIP around RASTATE, or plain
 * RASTATE) and checks the game keeps running, and reports ms per frame. Writes PNG screenshots to
 * look at (default /tmp/atari-computers-real). Skips (exit 0) without fixtures. Never commit
 * fixture content.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import { loadArtifact } from '../wasm/harness.mjs';
import { decodeRetroArchState } from './retroarch-state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = process.env.REBIT_FIXTURES;
const shots = process.argv[2] ?? '/tmp/atari-computers-real';

// rebit-client buildRetroarchCoreConfig: the Atari cores get no options
const OPTIONS = {
    cap32: (rom) => ({
        cap32_model: /\.cpr$/i.test(rom) ? '6128+ (experimental)' : '6128',
        cap32_autorun: 'enabled',
        cap32_ram: '128',
        cap32_retrojoy0: 'auto',
        cap32_retrojoy1: 'auto',
        cap32_db_mapkeys: 'enabled',
        cap32_statusbar: 'onloading',
        cap32_scr_crop: 'disabled',
        cap32_gfx_colors: /\.cpr$/i.test(rom) ? '24bit' : '16bit',
    }),
    fuse: () => ({
        fuse_machine: 'Spectrum 48K',
        fuse_auto_load: 'enabled',
        fuse_fast_load: 'enabled',
        fuse_key_ovrlay_transp: 'enabled',
        fuse_joypad_up: 'q',
        fuse_joypad_down: 'a',
        fuse_joypad_left: 'o',
        fuse_joypad_right: 'p',
        fuse_joypad_start: 'Enter',
        fuse_joypad_a: 'Space',
        fuse_joypad_b: 'Enter',
        fuse_joypad_l: 'Caps',
        fuse_joypad_r: 'Symbol',
    }),
};

function png(file, core) {
    const frame = core.frame();
    const { width, height } = frame;
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) raw.set(core.pixel(frame, x, y), y * (width * 3 + 1) + 1 + x * 3);
    }
    const table = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (bytes) => {
        let c = 0xffffffff;
        for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc(body), 8 + data.length);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

function picture(core) {
    const frame = core.frame();
    const colours = new Set();
    let hash = 0;
    for (let y = 0; y < frame.height; y += 2) {
        for (let x = 0; x < frame.width; x += 2) {
            const [r, g, b] = core.pixel(frame, x, y);
            const colour = (r << 16) | (g << 8) | b;
            colours.add(colour);
            hash = Math.imul(hash ^ colour, 16777619) >>> 0;
        }
    }
    return { colours: colours.size, hash };
}

function timed(core, count) {
    const started = performance.now();
    for (let i = 0; i < count; i += 1) core.runFrame();
    return (performance.now() - started) / count;
}

if (!fixtures || !existsSync(fixtures)) {
    console.log('skip: set REBIT_FIXTURES to a fixture library');
    process.exit(0);
}
mkdirSync(shots, { recursive: true });
let failures = 0;
let games = 0;
for (const coreName of ['stella2014', 'a5200', 'prosystem', 'handy', 'cap32', 'fuse']) {
    const directory = path.join(fixtures, coreName);
    const artifact = path.join(root, `build/out/${coreName}_recore_1.js`);
    if (!existsSync(directory) || !existsSync(artifact)) continue;
    for (const gameId of readdirSync(directory)) {
        const metaFile = path.join(directory, gameId, 'meta.json');
        if (!existsSync(metaFile)) continue;
        const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
        games += 1;
        const boot = async () => {
            const core = await loadArtifact(artifact);
            // before retro_init, as RetroArch and the console's host set them
            for (const [key, value] of Object.entries(OPTIONS[coreName]?.(meta.rom) ?? {})) {
                core.withString(key, (k) => core.withString(value, (v) => core.call('recore_option_set', k, v)));
            }
            if (core.call('recore_init') !== 0) throw new Error('recore_init failed');
            const bytes = new Uint8Array(readFileSync(path.join(directory, gameId, meta.rom)));
            const contentPath = `/content/${meta.rom}`;
            if (core.needsFile(contentPath)) {
                core.writeFile(contentPath, bytes);
                core.loadPath(contentPath);
            } else {
                core.loadContent(contentPath, bytes);
            }
            return core;
        };
        const core = await boot();
        const ms = timed(core, 600);
        const booted = picture(core);
        png(path.join(shots, `${coreName}-${gameId}-boot.png`), core);
        console.log(`${coreName} ${gameId} ${meta.name}: boot ${booted.colours} colours, ${ms.toFixed(3)} ms/frame`);
        if (booted.colours < 2) {
            console.log('  FAIL: no picture');
            failures += 1;
        }
        for (const save of meta.saves.filter((entry) => entry.type === 'state')) {
            const { core: state, format } = decodeRetroArchState(new Uint8Array(readFileSync(path.join(directory, gameId, save.file))));
            try {
                core.loadState(state);
            } catch (error) {
                console.log(`  FAIL: ${save.file} (${format}) does not load: ${error.message}`);
                failures += 1;
                continue;
            }
            const loaded = picture(core);
            const stateMs = timed(core, 300);
            const after = picture(core);
            png(path.join(shots, `${coreName}-${gameId}-${save.file.replace(/\.bin$/, '')}.png`), core);
            const ok = after.colours >= 2;
            if (!ok) failures += 1;
            console.log(
                `  ${ok ? 'ok' : 'FAIL'} ${save.file} (${format}, ${state.length} bytes, created ${save.created}): ` +
                    `${loaded.colours} colours after the load, ${after.colours} after 300 frames, ${stateMs.toFixed(3)} ms/frame`,
            );
        }
        core.call('recore_deinit');
    }
}
console.log(`${games} games, ${failures} failures; screenshots in ${shots}`);
process.exit(failures ? 1 : 0);
