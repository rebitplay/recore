/*
 * Node drivers for GBA link sessions, used by mgba-link.test.mjs:
 *   - recoreLink: the link-mgba extension of an mgba_recore_<build> artifact (recore_ext_link_*);
 *   - rollback13: Rebit's previous whole-link runtime gba-link-rollback-13 (createMGBALinkRollbackModule,
 *     built in build-cores as build/mgba_link_rollback.{js,wasm}), for the equivalence check.
 * Both expose the same small surface: load, input, run, snapshot (whole-link bytes), localFrame
 * (the local seat's picture as RGB555 words), audio (the local seat's stereo S16 since last read).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { loadArtifact } from './harness.mjs';

export const RUN_VIDEO = 1;
export const RUN_AUDIO = 2;
export const RUN_REPLAY = 16;
export const NO_SEAT = 0xffffffff;
export const HEADER_SIZE = 96;

/** The first cartridge and battery save of a fixture game (REBIT_FIXTURES/<core>/<id>), or null. */
export function fixtureGame(id, core = 'mgba') {
    const fixtures = process.env.REBIT_FIXTURES;
    if (!fixtures) return null;
    const dir = path.join(fixtures, core, String(id));
    if (!existsSync(path.join(dir, 'meta.json'))) return null;
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const rom = path.join(dir, meta.rom);
    if (!existsSync(rom)) return null;
    const sramEntry = (meta.saves ?? []).find((save) => save.type === 'sram');
    return {
        id,
        name: meta.name,
        rom: new Uint8Array(readFileSync(rom)),
        sram: sramEntry ? new Uint8Array(readFileSync(path.join(dir, sramEntry.file))) : null,
    };
}

export function sha(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

/**
 * What both runtimes must agree on in a whole-link snapshot: everything but the magic, the snapshot
 * ABI version (2 there, 3 here) and the two stored hashes (which cover the version).
 */
export function snapshotIdentity(bytes) {
    const digest = createHash('sha256');
    digest.update(bytes.subarray(8, 88));
    digest.update(bytes.subarray(HEADER_SIZE));
    return digest.digest('hex');
}

/** Frame, per-seat core frame counters and the seats' core-state regions of a snapshot. */
export function snapshotLayout(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const players = v.getUint32(16, true);
    const coreSize = v.getUint32(40, true);
    const coordinator = v.getUint32(52, true);
    const seats = [];
    for (let i = 0; i < players; i += 1) {
        const start = HEADER_SIZE + coordinator + i * coreSize;
        seats.push({ start, end: start + coreSize, frames: v.getUint32(56 + i * 4, true) });
    }
    return { magic: v.getUint32(0, true), abi: v.getUint32(4, true), totalSize: v.getUint32(12, true), players, attachedMask: v.getUint32(20, true), frame: v.getUint32(24, true), coreSize, seats };
}

const rgb555From565 = (value) => (((value >> 11) & 0x1f) << 10) | (((value >> 6) & 0x1f) << 5) | (value & 0x1f);
const rgb555From8888 = (value) => (((value & 0xff) >> 3) << 10) | ((((value >> 8) & 0xff) >> 3) << 5) | (((value >> 16) & 0xff) >> 3);

export async function recoreLink(artifactPath, { players, localSeat, games, srams = [], rtcEpochMs = null, slots = 0 }) {
    const core = await loadArtifact(artifactPath);
    const { module, call } = core;
    const check = (name, result) => {
        if (result !== 0) throw new Error(`${name} returned ${result} (last error ${call('recore_ext_link_last_error')})`);
    };
    check('recore_ext_link_open', call('recore_ext_link_open', players, localSeat));
    if (rtcEpochMs !== null) check('recore_ext_link_set_rtc_epoch', call('recore_ext_link_set_rtc_epoch', BigInt(rtcEpochMs)));
    // one ROM buffer per distinct cartridge, shared by the seats that play it
    const romPointers = new Map();
    for (let seat = 0; seat < players; seat += 1) {
        const rom = games[seat];
        let romPointer = romPointers.get(rom);
        if (!romPointer) {
            romPointer = call('recore_alloc', rom.length);
            module.HEAPU8.set(rom, romPointer);
            romPointers.set(rom, romPointer);
        }
        const sram = srams[seat];
        let sramPointer = 0;
        if (sram) {
            sramPointer = call('recore_alloc', sram.length);
            module.HEAPU8.set(sram, sramPointer);
        }
        const result = call('recore_ext_link_load', seat, romPointer, rom.length, sramPointer, sram ? sram.length : 0);
        if (sramPointer) call('recore_free', sramPointer);
        check('recore_ext_link_load', result);
    }
    if (slots) check('recore_ext_link_slots_configure', call('recore_ext_link_slots_configure', slots));
    const snapshotSize = () => call('recore_ext_link_state_size');
    const frameInfo = (seat) => {
        const base = call('recore_ext_link_frame', seat);
        const v = new DataView(module.HEAPU8.buffer);
        return {
            data: v.getUint32(base + 4, true),
            width: v.getUint32(base + 8, true),
            height: v.getUint32(base + 12, true),
            pitch: v.getUint32(base + 16, true),
            pixelFormat: v.getUint32(base + 20, true),
            serial: v.getUint32(base + 24, true),
            frame: v.getBigUint64(base + 32, true),
        };
    };
    return {
        core,
        call,
        module,
        frameNumber: () => call('recore_ext_link_logical_frame'),
        input(seat, held) {
            check('recore_ext_link_input', call('recore_ext_link_input', seat, call('recore_ext_link_logical_frame'), held));
        },
        run(flags = RUN_VIDEO | RUN_AUDIO) {
            check('recore_ext_link_run', call('recore_ext_link_run', flags));
        },
        snapshot() {
            const size = snapshotSize();
            const pointer = call('recore_alloc', size);
            try {
                const written = call('recore_ext_link_state_save', pointer, size);
                if (written !== size) throw new Error(`recore_ext_link_state_save wrote ${written} of ${size}`);
                return module.HEAPU8.slice(pointer, pointer + size);
            } finally {
                call('recore_free', pointer);
            }
        },
        load(bytes, frame) {
            const pointer = call('recore_alloc', bytes.length);
            module.HEAPU8.set(bytes, pointer);
            try {
                return call('recore_ext_link_state_load', pointer, bytes.length, frame);
            } finally {
                call('recore_free', pointer);
            }
        },
        frameInfo,
        localFrame(seat = localSeat) {
            const frame = frameInfo(seat);
            const pixels = new Uint16Array(frame.width * frame.height);
            const v = new DataView(module.HEAPU8.buffer);
            for (let y = 0; y < frame.height; y += 1) {
                for (let x = 0; x < frame.width; x += 1) {
                    pixels[y * frame.width + x] = rgb555From565(v.getUint16(frame.data + y * frame.pitch + x * 2, true));
                }
            }
            return pixels;
        },
        audio() {
            const chunks = [];
            for (;;) {
                const frames = call('recore_audio_read', 8192);
                if (!frames) break;
                chunks.push(module.HEAPU8.slice(call('recore_audio_buffer'), call('recore_audio_buffer') + frames * 4));
            }
            return Buffer.concat(chunks);
        },
        sioTransfers: () => call('recore_ext_link_sio_transfers'),
        close() {
            call('recore_ext_link_close');
            call('recore_deinit');
        },
    };
}

/** The old module's loader: its script is an Emscripten MODULARIZE build for web and worker. */
export async function rollback13(directory, { players, localSeat, games, srams = [], rtcEpochMs = null, slots = 12 }) {
    const source = readFileSync(path.join(directory, 'mgba_link_rollback.js'), 'utf8');
    const factory = new Function(`${source}\nreturn createMGBALinkRollbackModule;`)();
    const module = await factory({ wasmBinary: readFileSync(path.join(directory, 'mgba_link_rollback.wasm')), print() {}, printErr() {} });
    const alloc = (size) => module._rebit_rollback_malloc(size);
    if (rtcEpochMs !== null) {
        module._mgba_demo_set_rtc_epoch(rtcEpochMs % 2 ** 32, Math.floor(rtcEpochMs / 2 ** 32));
    }
    const args = [];
    const romPointers = new Map();
    for (let seat = 0; seat < 4; seat += 1) {
        const rom = games[seat];
        if (seat >= players || !rom) {
            args.push(0, 0);
            continue;
        }
        let pointer = romPointers.get(rom);
        if (!pointer) {
            pointer = alloc(rom.length);
            module.HEAPU8.set(rom, pointer);
            romPointers.set(rom, pointer);
        }
        args.push(pointer, rom.length);
    }
    for (let seat = 0; seat < 4; seat += 1) {
        const sram = seat < players ? srams[seat] : null;
        if (!sram) {
            args.push(0, 0);
            continue;
        }
        const pointer = alloc(sram.length);
        module.HEAPU8.set(sram, pointer);
        args.push(pointer, sram.length);
    }
    if (module._mgba_demo_load_game_multi(...args, players, localSeat === NO_SEAT ? -1 : localSeat) !== 1) {
        throw new Error('mgba_demo_load_game_multi failed');
    }
    if (module._mgba_link_rollback_configure(slots) !== 1) throw new Error('mgba_link_rollback_configure failed');
    const stateSize = module._mgba_link_rollback_state_size();
    return {
        module,
        frameNumber: () => module._mgba_link_rollback_frame(),
        input(seat, held) {
            module._mgba_demo_set_keys(seat, held);
        },
        run(flags = RUN_VIDEO | RUN_AUDIO) {
            module._mgba_link_rollback_set_output_flags(flags & (RUN_VIDEO | RUN_AUDIO));
            module._mgba_link_rollback_set_replay(flags & RUN_REPLAY ? 1 : 0);
            if (module._mgba_link_rollback_run_frame() !== 1) {
                throw new Error(`mgba_link_rollback_run_frame failed (last error ${module._mgba_link_rollback_last_error()})`);
            }
        },
        snapshot() {
            // the last slot of the ring is the scratch for these comparisons
            const slot = slots - 1;
            if (module._mgba_link_rollback_save_slot(slot, module._mgba_link_rollback_frame()) !== 1) throw new Error('save_slot failed');
            const pointer = module._mgba_link_rollback_slot_data(slot);
            return module.HEAPU8.slice(pointer, pointer + stateSize);
        },
        localFrame(seat = localSeat) {
            const pointer = module._mgba_demo_get_framebuffer(seat);
            const stride = module._mgba_demo_get_stride();
            const v = new DataView(module.HEAPU8.buffer);
            const pixels = new Uint16Array(240 * 160);
            for (let y = 0; y < 160; y += 1) {
                for (let x = 0; x < 240; x += 1) {
                    pixels[y * 240 + x] = rgb555From8888(v.getUint32(pointer + (y * stride + x) * 4, true));
                }
            }
            return pixels;
        },
        audio() {
            const chunks = [];
            for (;;) {
                const frames = module._mgba_demo_audio_read(localSeat === NO_SEAT ? 0 : localSeat, 4096);
                if (!frames) break;
                const pointer = module._mgba_demo_audio_buffer();
                chunks.push(module.HEAPU8.slice(pointer, pointer + frames * 4));
            }
            return Buffer.concat(chunks);
        },
        sioTransfers: () => module._mgba_link_rollback_sio_transfer_count(),
        close() {
            module._mgba_demo_destroy();
        },
    };
}

/** Where build-cores keeps gba-link-rollback-13 (REBIT_GBA_LINK_ROLLBACK_13 overrides). */
export function rollback13Directory(root) {
    const directory = process.env.REBIT_GBA_LINK_ROLLBACK_13 || path.resolve(root, '../build-cores/build');
    const manifest = path.join(directory, 'mgba_link_rollback.manifest.json');
    if (!existsSync(manifest)) return null;
    const { coreBuild } = JSON.parse(readFileSync(manifest, 'utf8'));
    return coreBuild === 'gba-link-rollback-13' ? directory : null;
}

/** Scripted, per-seat input: menus advance (A, Start), with some movement, different per seat. */
export function scriptedKeys(seat, frame) {
    const f = frame + seat * 37;
    let keys = 0;
    if (f % 90 < 6) keys |= 1 << 0; // A
    if (f % 233 >= 220) keys |= 1 << 1; // B
    if (f % 311 < 5) keys |= 1 << 3; // Start
    const direction = Math.floor(f / 47) % 6;
    if (direction === 1) keys |= 1 << 4; // Right
    if (direction === 2) keys |= 1 << 6; // Up
    if (direction === 3) keys |= 1 << 5; // Left
    if (direction === 4) keys |= 1 << 7; // Down
    return keys;
}


/**
 * A generated Game Boy link-cable cartridge (no commercial content; the same program as
 * tests/native/test_link.c's gb_link_rom): MBC1+RAM+BATTERY, 32 KiB ROM, 8 KiB RAM. It sends 256
 * bytes over the serial port, `i ^ key` for transfer i (master 0x5a, slave 0xa5), and stores each
 * received byte at cartridge RAM $A000 + i. The master clocks each transfer after a short delay;
 * the slave arms each one on the external clock.
 */
export function gbLinkTestRom(master) {
    const rom = new Uint8Array(32768);
    rom.set([0x00, 0xc3, 0x50, 0x01], 0x100);
    rom.set(
        Buffer.from('ceed6666cc0d000b03730083000c000d0008111f8889000edccc6ee6ddddd999bbbb67636e0eecccdddc999fbbb9333e', 'hex'),
        0x104,
    );
    rom.set(Buffer.from(master ? 'LINK MASTER' : 'LINK SLAVE', 'ascii'), 0x134);
    rom[0x147] = 0x03;
    rom[0x148] = 0x00;
    rom[0x149] = 0x02;
    let checksum = 0;
    for (let i = 0x134; i <= 0x14c; i += 1) checksum = (checksum - rom[i] - 1) & 0xff;
    rom[0x14d] = checksum;
    rom.set(
        [
            0xf3, 0x31, 0xfe, 0xff, 0x3e, 0x0a, 0xea, 0x00, 0x00, 0x21, 0x00, 0xa0, 0x0e, 0x00, 0x79, 0xee,
            master ? 0x5a : 0xa5, 0xe0, 0x01, 0x06, master ? 0x40 : 0x01, 0x05, 0x20, 0xfd, 0x3e, master ? 0x81 : 0x80,
            0xe0, 0x02, 0xf0, 0x02, 0xcb, 0x7f, 0x20, 0xfa, 0xf0, 0x01, 0x22, 0x0c, 0x20, 0xe6, 0x18, 0xfe,
        ],
        0x150,
    );
    return rom;
}

/**
 * gbLinkTestRom's exchange as Gen 1/2 Pokémon pace it (the master spaces its transfers ~11,000 timing
 * units apart; the slave re-arms at once), with the master optionally switching its LCD off for
 * `lcdOffLoops` loop passes at boot so the two consoles' video frames run out of phase. Up to
 * mgba_recore_10 the frame loop's 4096-unit slave credit cap then delivered a transfer to the slave
 * before it had shifted in the previous one, and bytes went missing.
 */
export function gbLinkPacedRom(master, lcdOffLoops = 0) {
    const rom = new Uint8Array(32768);
    rom.set([0x00, 0xc3, 0x50, 0x01], 0x100);
    rom.set(
        Buffer.from('ceed6666cc0d000b03730083000c000d0008111f8889000edccc6ee6ddddd999bbbb67636e0eecccdddc999fbbb9333e', 'hex'),
        0x104,
    );
    rom.set(Buffer.from(master ? 'PACED MASTER' : 'PACED SLAVE', 'ascii'), 0x134);
    rom[0x147] = 0x03;
    rom[0x149] = 0x02;
    let checksum = 0;
    for (let i = 0x134; i <= 0x14c; i += 1) checksum = (checksum - rom[i] - 1) & 0xff;
    rom[0x14d] = checksum;
    // di; ld sp,$fffe; enable cartridge RAM
    const code = [0xf3, 0x31, 0xfe, 0xff, 0x3e, 0x0a, 0xea, 0x00, 0x00];
    if (master && lcdOffLoops) {
        // LCD off; ld bc,n; dec bc / ld a,b / or c / jr nz; LCD on
        code.push(0x3e, 0x00, 0xe0, 0x40, 0x01, lcdOffLoops & 0xff, lcdOffLoops >> 8, 0x0b, 0x78, 0xb1, 0x20, 0xfb, 0x3e, 0x91, 0xe0, 0x40);
    }
    code.push(0x21, 0x00, 0xa0, 0x0e, 0x00); // ld hl,$a000; ld c,0
    const loop = code.length;
    code.push(0x79, 0xee, master ? 0x5a : 0xa5, 0xe0, 0x01); // SB = c ^ key
    if (master) code.push(0x06, 0x40, 0x05, 0x20, 0xfd); // the master's pause before it clocks
    code.push(0x3e, master ? 0x81 : 0x80, 0xe0, 0x02); // start the transfer
    code.push(0xf0, 0x02, 0xcb, 0x7f, 0x20, 0xfa); // wait for it
    code.push(0xf0, 0x01, 0x22, 0x0c); // store the received byte; next
    code.push(0x20, (loop - (code.length + 2)) & 0xff); // jr nz loop
    code.push(0x18, 0xfe); // done
    rom.set(code, 0x150);
    return rom;
}

/** XXH32, as recore_ext_link_seat_hash computes over a console's savestate. */
export function xxh32(bytes, seed = 0) {
    const p1 = 0x9e3779b1, p2 = 0x85ebca77, p3 = 0xc2b2ae3d, p4 = 0x27d4eb2f, p5 = 0x165667b1;
    const rotl = (x, r) => ((x << r) | (x >>> (32 - r))) >>> 0;
    const mul = (a, b) => Math.imul(a, b) >>> 0;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = bytes.byteLength;
    let at = 0;
    let h;
    if (length >= 16) {
        let a = (seed + p1 + p2) >>> 0, b = (seed + p2) >>> 0, c = seed >>> 0, d = (seed - p1) >>> 0;
        const limit = length - 16;
        do {
            a = mul(rotl((a + mul(v.getUint32(at, true), p2)) >>> 0, 13), p1);
            b = mul(rotl((b + mul(v.getUint32(at + 4, true), p2)) >>> 0, 13), p1);
            c = mul(rotl((c + mul(v.getUint32(at + 8, true), p2)) >>> 0, 13), p1);
            d = mul(rotl((d + mul(v.getUint32(at + 12, true), p2)) >>> 0, 13), p1);
            at += 16;
        } while (at <= limit);
        h = (rotl(a, 1) + rotl(b, 7) + rotl(c, 12) + rotl(d, 18)) >>> 0;
    } else {
        h = (seed + p5) >>> 0;
    }
    h = (h + length) >>> 0;
    for (; length - at >= 4; at += 4) h = mul(rotl((h + mul(v.getUint32(at, true), p3)) >>> 0, 17), p4);
    for (; at < length; at += 1) h = mul(rotl((h + mul(bytes[at], p5)) >>> 0, 11), p1);
    h = mul((h ^ (h >>> 15)) >>> 0, p2);
    h = mul((h ^ (h >>> 13)) >>> 0, p3);
    return (h ^ (h >>> 16)) >>> 0;
}

/** Where build-cores keeps the GB link core GB/GBC rooms ran before Recore (REBIT_MGBA_GB_LINK overrides). */
export function gbLinkDirectory(root) {
    const directory = process.env.REBIT_MGBA_GB_LINK || path.resolve(root, '../build-cores/build/mgba_gb_link-emscripten/dist');
    return existsSync(path.join(directory, 'mgba_gb_link_libretro.wasm')) ? directory : null;
}

/**
 * The GB link core GB/GBC rooms ran before Recore (mgba_gb_link_libretro, mgba_dual's wrapper with
 * the GB core), driven as the room hook drove it: keys, then up to 8 mgba_demo_run_frame calls until
 * every console has passed the frame.
 */
export async function gbLinkOld(directory, { localSeat, games, srams = [], rtcEpochMs }) {
    const source = readFileSync(path.join(directory, 'mgba_gb_link_libretro.js'), 'utf8');
    const factory = new Function(`${source}\nreturn createMGBAModule;`)();
    const module = await factory({ wasmBinary: readFileSync(path.join(directory, 'mgba_gb_link_libretro.wasm')), print() {}, printErr() {} });
    module._mgba_demo_set_rtc_epoch(rtcEpochMs % 2 ** 32, Math.floor(rtcEpochMs / 2 ** 32));
    const args = [];
    const block = (bytes) => {
        if (!bytes) return [0, 0];
        const pointer = module._malloc(bytes.length);
        module.HEAPU8.set(bytes, pointer);
        return [pointer, bytes.length];
    };
    for (let seat = 0; seat < 4; seat += 1) args.push(...(seat < 2 ? block(games[seat]) : [0, 0]));
    for (let seat = 0; seat < 4; seat += 1) args.push(...(seat < 2 ? block(srams[seat]) : [0, 0]));
    if (module._mgba_demo_load_game_multi(...args, 2, localSeat) !== 1) throw new Error('mgba_demo_load_game_multi failed');
    const keys = [0, 0];
    let frame = 0;
    const minimum = () => Math.min(module._mgba_demo_get_frame(0), module._mgba_demo_get_frame(1));
    return {
        module,
        frameNumber: () => frame,
        input(seat, held) {
            keys[seat] = held;
        },
        run() {
            const before = minimum();
            for (let attempt = 0; attempt < 8 && minimum() <= before; attempt += 1) {
                module._mgba_demo_set_keys(0, keys[0]);
                module._mgba_demo_set_keys(1, keys[1]);
                if (module._mgba_demo_run_frame() === 0) break;
            }
            if (minimum() <= before) throw new Error(`mgba_gb_link did not advance past frame ${frame}`);
            frame += 1;
        },
        /** XXH32 of the console's savestate in a zeroed buffer, as recore_ext_link_seat_hash: the old
         * export writes into a reused allocation, whose fields mGBA doesn't serialize (reserved words,
         * the Super Game Boy block of a DMG/CGB console) keep earlier heap bytes. */
        seatHash(seat, seed) {
            let pointer = module._mgba_demo_export_state(seat);
            const size = module._mgba_demo_export_state_size();
            for (let attempt = 0; attempt < 4; attempt += 1) {
                module.HEAPU8.fill(0, pointer, pointer + size);
                const again = module._mgba_demo_export_state(seat);
                if (again === pointer) return xxh32(module.HEAPU8.subarray(pointer, pointer + size), seed);
                pointer = again;
            }
            throw new Error('mgba_gb_link moved its state export between calls');
        },
        localFrame() {
            const pointer = module._mgba_demo_get_framebuffer(localSeat);
            const stride = module._mgba_demo_get_stride();
            const v = new DataView(module.HEAPU8.buffer);
            const pixels = new Uint16Array(160 * 144);
            for (let y = 0; y < 144; y += 1) {
                for (let x = 0; x < 160; x += 1) pixels[y * 160 + x] = rgb555From8888(v.getUint32(pointer + (y * stride + x) * 4, true));
            }
            return pixels;
        },
        audio() {
            const chunks = [];
            for (;;) {
                const frames = module._mgba_demo_audio_read(localSeat, 8192);
                if (!frames) break;
                const pointer = module._mgba_demo_audio_buffer();
                chunks.push(module.HEAPU8.slice(pointer, pointer + frames * 4));
            }
            return Buffer.concat(chunks);
        },
        save(seat) {
            const pointer = module._mgba_demo_export_save(seat);
            const size = module._mgba_demo_export_save_size();
            return module.HEAPU8.slice(pointer, pointer + size);
        },
        close() {
            module._mgba_demo_destroy();
        },
    };
}
