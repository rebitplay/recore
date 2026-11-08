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

/** The first cartridge and battery save of a fixture game (REBIT_FIXTURES/mgba/<id>), or null. */
export function fixtureGame(id) {
    const fixtures = process.env.REBIT_FIXTURES;
    if (!fixtures) return null;
    const dir = path.join(fixtures, 'mgba', String(id));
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

