/*
 * Headless test of melonds_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 *
 * Committed part: the generated DS test cartridge (tests/fixtures/nds-test-rom.mjs) with melonDS's
 * own FreeBIOS and firmware. With REBIT_FIXTURES=/tmp/rt-fixtures it also boots with the BIOS
 * files production serves (bios/nds/), loads every production state and save in
 * melonds/<gameId>/ and measures a heavy game. Those files never enter the repository.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    NDS_TEST_BOTTOM,
    NDS_TEST_PRESSED,
    NDS_TEST_SAVE_BYTES,
    NDS_TEST_CALLS,
    NDS_TEST_SHARED,
    NDS_TEST_SHARED_OFFSET,
    NDS_TEST_TOP,
    ndsGarbageRom,
    ndsTestRom,
} from '../fixtures/nds-test-rom.mjs';
import { decodeRetroArchState } from '../local/retroarch-state.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// MELONDS_ARTIFACT=build/out/melondsjit_recore_1.js: the melonDS 1.x core (docs/melonds-1x-plan.md),
// which cannot load production's 0.9.3 states
const artifact = process.env.MELONDS_ARTIFACT ? path.resolve(process.env.MELONDS_ARTIFACT) : path.join(root, 'build/out/melonds_recore_2.js');
const is1x = /^melonds(1x|jit)_/.test(path.basename(artifact));
const fixtures = process.env.REBIT_FIXTURES;
const biosDir = fixtures ? path.join(fixtures, 'bios/nds') : null;
const gamesDir = fixtures ? path.join(fixtures, 'melonds') : null;
const haveBios = !!biosDir && existsSync(biosDir);
const haveGames = !!gamesDir && existsSync(gamesDir);

const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD = { b: 0, y: 1, select: 2, start: 3, up: 4, down: 5, left: 6, right: 7, a: 8, x: 9, l: 10, r: 11, l2: 12, r2: 13 };
const CAP_EXT_MIC = 1n << 33n;
const PORT_BYTES = 44;
/** What production passes as BIOS files (core-utils.ts MELONDS_BIOS), under the same names. */
const PRODUCTION_BIOS = ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin', 'BIOSGBA.ROM', 'key.cfg'];

// garbage programs that stopped build 20 (GARBAGE_SEEDS=1-500 runs a range)
const GARBAGE_SEEDS = /^\d+-\d+$/.test(process.env.GARBAGE_SEEDS ?? '')
    ? ((from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i))(...process.env.GARBAGE_SEEDS.split('-').map(Number))
    : [7, 9, 28, 83, 1002, 1016];

/** BGR555 → the XRGB8888 melonDS shows (5-bit channels widened by melonDS's 6-bit path). */
function rgb(bgr555) {
    return [(bgr555 & 0x1f) << 3, ((bgr555 >> 5) & 0x1f) << 3, ((bgr555 >> 10) & 0x1f) << 3];
}

function close(actual, expected, tolerance = 8) {
    return actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);
}

async function melonds({ options = {}, bios = false, save = null, name = 'recore-test' } = {}) {
    const core = await loadArtifact(artifact);
    const { FS } = core.module;
    assert.equal(core.call('recore_init'), 0);
    const withString = (value, fn) => {
        const bytes = core.module.lengthBytesUTF8(value) + 1;
        const pointer = core.call('recore_alloc', bytes);
        core.module.stringToUTF8(value, pointer, bytes);
        try {
            return fn(pointer);
        } finally {
            core.call('recore_free', pointer);
        }
    };
    const setOption = (key, value) => withString(key, (k) => withString(value, (v) => core.call('recore_option_set', k, v)));
    // the console's settings for melonDS (use-emulator.ts buildRetroarchCoreConfig)
    // MELONDS_OPTIONS=melonds_jit=disabled,...: extra core options for every test
    const extra = Object.fromEntries((process.env.MELONDS_OPTIONS ?? '').split(',').filter(Boolean).map((pair) => pair.split('=')));
    for (const [key, value] of Object.entries({ melonds_touch_mode: 'Touch', ...extra, ...options })) {
        assert.equal(setOption(key, value), 0, `${key}=${value}`);
    }
    if (bios) for (const file of PRODUCTION_BIOS) FS.writeFile(`/system/${file}`, readFileSync(path.join(biosDir, file)));
    if (save) FS.writeFile(`/saves/${name}.sav`, save);
    const view = () => new DataView(core.module.HEAPU8.buffer);
    const port = () => core.call('recore_input_block');
    return {
        ...core,
        FS,
        setOption,
        press(...buttons) {
            core.setButtons(0, buttons.reduce((mask, button) => mask | (1 << JOYPAD[button]), 0));
        },
        /** RETRO_DEVICE_POINTER over the whole picture, -0x7fff..0x7fff */
        touch(x, y, pressed = true) {
            const base = port();
            view().setInt16(base + 20, x, true);
            view().setInt16(base + 22, y, true);
            view().setUint16(base + 24, pressed ? 1 : 0, true);
        },
        release() {
            view().setUint16(port() + 24, 0, true);
        },
        frames(count, flags) {
            for (let i = 0; i < count; i += 1) core.runFrame(flags);
        },
        shared() {
            const ram = core.memory(RETRO_MEMORY_SYSTEM_RAM);
            const v = new DataView(ram.buffer, ram.byteOffset + NDS_TEST_SHARED_OFFSET);
            return {
                frames: v.getUint32(0, true),
                keys: v.getUint16(4, true),
                save: [v.getUint8(8), v.getUint8(9)],
                savesWritten: v.getUint8(0x0a),
                penDown: (v.getUint16(0x10, true) & 0x40) === 0,
                touchX: v.getUint16(0x12, true) >> 4,
                touchY: v.getUint16(0x14, true) >> 4,
                micPeak: v.getUint16(0x18, true),
                mic: v.getUint16(0x16, true),
                arm7Loops: v.getUint32(0x1c, true),
            };
        },
        resetMicPeak() {
            const pointer = core.call('recore_memory_data', RETRO_MEMORY_SYSTEM_RAM);
            view().setUint16(pointer + NDS_TEST_SHARED_OFFSET + 0x18, 0, true);
        },
        micPush(samples) {
            const pointer = core.call('recore_alloc', samples.length * 2);
            new Int16Array(core.module.HEAPU8.buffer, pointer, samples.length).set(samples);
            const result = core.call('recore_ext_mic_push', pointer, samples.length);
            core.call('recore_free', pointer);
            return result;
        },
        saveFile: (file = `/saves/${name}.sav`) => (FS.analyzePath(file).exists ? FS.readFile(file) : null),
        /** recore_ext_arm9_call: { status, result } */
        arm9Call(func, args = [], stackTop = 0x02200000) {
            const argp = core.call('recore_alloc', 64);
            const resp = core.call('recore_alloc', 4);
            args.forEach((value, i) => view().setUint32(argp + i * 4, value >>> 0, true));
            const status = core.call('recore_ext_arm9_call', func >>> 0, argp, args.length, stackTop >>> 0, resp);
            const result = view().getUint32(resp, true);
            core.call('recore_free', argp);
            core.call('recore_free', resp);
            return { status, result };
        },
        /** Runs frames until the ARM9 idles at a frame's end. */
        untilIdle(limit = 10) {
            for (let i = 0; i < limit; i += 1) {
                if (core.call('recore_ext_arm9_idle') === 1) return true;
                core.runFrame(7);
            }
            return core.call('recore_ext_arm9_idle') === 1;
        },
        load(rom = ndsTestRom(), file = `/content/${name}.nds`) {
            core.loadContent(file, rom);
        },
    };
}

/** Runs frames until melonDS writes the save file (it waits about 3 s of wall time after the game's last write). */
async function untilSaveWritten(core, file, previous, timeoutMs = 8000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        core.frames(2);
        const now = core.saveFile(file);
        if (now && (!previous || Buffer.compare(Buffer.from(now), Buffer.from(previous)) !== 0)) return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return core.saveFile(file);
}

test('melonds_recore_2 describes itself', { skip: !existsSync(artifact) }, async () => {
    const core = await melonds();
    const info = core.info();
    assert.equal(info.emulatorCore, is1x ? path.basename(artifact).split('_')[0] : 'melonds');
    assert.equal(info.libraryName, 'melonDS');
    assert.equal(info.libraryVersion, is1x ? '1.1' : '0.9.3 75f03e5', 'the version production reports');
    assert.equal(info.raConsoleId, 18);
    // melonDS 1.x from build 13 also has `arm9` (The World on DS)
    assert.deepEqual(info.extensions.filter((extension) => extension !== 'arm9'), ['mic']);
    assert.equal(info.micSampleRate, 44100);
    assert.ok((BigInt(core.call('recore_capabilities')) & CAP_EXT_MIC) !== 0n);
    assert.equal(info.needFullpath, false);
    assert.equal(core.needsFile('/content/game.nds'), false, 'melonDS takes the game from memory');
    const options = core.options().options;
    const option = (key) => options.find((entry) => entry.key === key);
    if (!is1x) assert.equal(option('melonds_wfc_online')?.default, 'disabled');
    assert.equal(option('melonds_screen_layout')?.default, 'Top/Bottom');
    // one artifact for both renderers: OpenGL when enabled (read at load), software by default
    assert.equal(option('melonds_opengl_renderer')?.default, 'disabled');
    if (!is1x) assert.ok((BigInt(core.call('recore_capabilities')) & (1n << 5n)) !== 0n, 'RECORE_CAP_HW_RENDER');
    core.call('recore_deinit');
});

test('the DS test cartridge: picture on both screens, buttons, sound, touch, microphone, saves', { skip: !existsSync(artifact) }, async () => {
    const save = new Uint8Array(NDS_TEST_SAVE_BYTES).fill(0xff);
    save[0] = 0x52;
    save[1] = 0x2a;
    const core = await melonds({ save });
    core.load();

    const av = core.av();
    assert.ok(av.fps > 59.89 && av.fps < 59.9, `fps ${av.fps}`);
    assert.equal(av.sampleRate, 32768);
    assert.equal(av.baseWidth, 256);
    assert.equal(av.baseHeight, 384);

    core.frames(30);
    let frame = core.frame();
    assert.equal(frame.width, 256);
    assert.equal(frame.height, 384);
    assert.ok(close(core.pixel(frame, 128, 96), rgb(NDS_TEST_TOP)), `top ${core.pixel(frame, 128, 96)}`);
    assert.ok(close(core.pixel(frame, 128, 288), rgb(NDS_TEST_BOTTOM)), `bottom ${core.pixel(frame, 128, 288)}`);
    const shared = core.shared();
    assert.ok(shared.frames >= 28 && shared.frames <= 30, `the game counts frames (${shared.frames})`);
    assert.deepEqual(shared.save, [0x52, 0x2a], 'the game read the save from /saves/<rom>.sav');

    // buttons
    core.press('a');
    core.frames(2);
    frame = core.frame();
    assert.ok(close(core.pixel(frame, 128, 96), rgb(NDS_TEST_PRESSED)), 'A turns the upper screen green');
    assert.equal(core.shared().keys & 1, 0);
    core.press();
    core.frames(2);
    assert.ok(close(core.pixel(core.frame(), 128, 96), rgb(NDS_TEST_TOP)));

    // sound: the square wave on channel 8
    core.call('recore_audio_clear');
    core.frames(10);
    assert.ok(core.audioPeak() > 4000, 'the square wave is audible');

    // touch: the pointer over the lower half is the touch screen; the upper half is not
    core.touch(0, 0x4000);
    core.frames(3);
    let touch = core.shared();
    assert.ok(touch.penDown, 'pen down');
    assert.equal(touch.touchX, 128);
    assert.equal(touch.touchY, 96);
    core.touch(-0x7fff, 0x7fff);
    core.frames(3);
    touch = core.shared();
    assert.equal(touch.touchX, 0);
    assert.equal(touch.touchY, 191);
    core.release();
    core.frames(3);
    assert.equal(core.shared().penDown, false, 'pen up');
    core.touch(0, -0x4000);
    core.frames(3);
    assert.equal(core.shared().penDown, false, 'the upper screen is not touchable');
    core.release();

    // microphone (the `mic` extension): 44.1 kHz mono reaches the DS microphone while active
    const tone = Int16Array.from({ length: 735 }, (_, i) => Math.round(Math.sin(i / 8) * 12000));
    core.resetMicPeak();
    assert.equal(core.micPush(tone), 0);
    core.frames(3);
    assert.ok(core.shared().micPeak < 16, 'inactive: the core ignores pushed PCM');
    assert.equal(core.call('recore_ext_mic_set_active', 1), 0);
    for (let i = 0; i < 5; i += 1) {
        core.micPush(tone);
        core.runFrame();
    }
    const peak = core.shared().micPeak;
    assert.ok(peak > 600 && peak <= 760, `the game hears the tone (${peak}, ${12000 >> 4} expected)`);
    assert.equal(core.call('recore_ext_mic_set_active', 0), 0);
    // the touch screen controller still holds its last conversion; the game may read it once
    core.frames(1);
    core.resetMicPeak();
    core.frames(3);
    assert.ok(core.shared().micPeak < 16, `silence after the microphone stops (${core.shared().micPeak})`);

    // blow key (L2): feeds blow noise without the real microphone, takes priority over it, silence once released
    core.press('l2');
    core.frames(4);
    const blowPeak = core.shared().micPeak;
    assert.ok(blowPeak > 600, `the game hears L2 blow noise (${blowPeak})`);
    // L2 blow takes priority over real microphone PCM
    const quiet = Int16Array.from({ length: 735 }, (_, i) => Math.round(Math.sin(i / 8) * 1600));
    assert.equal(core.call('recore_ext_mic_set_active', 1), 0);
    core.resetMicPeak();
    for (let i = 0; i < 4; i += 1) {
        core.micPush(quiet);
        core.runFrame();
    }
    assert.ok(core.shared().micPeak > 600, `L2 blow takes priority over quiet real mic (${core.shared().micPeak})`);
    core.press();
    assert.equal(core.call('recore_ext_mic_set_active', 0), 0);
    core.frames(1);
    core.resetMicPeak();
    core.frames(3);
    assert.ok(core.shared().micPeak < 16, `silence after L2 blow stops (${core.shared().micPeak})`);

    // the in-game save: START writes 'R' and the frame counter; melonDS writes /saves/<rom>.sav
    const before = core.saveFile();
    core.press('start');
    core.frames(2);
    core.press();
    const counter = core.shared().frames;
    assert.equal(core.shared().savesWritten, 1);
    const written = await untilSaveWritten(core, undefined, before);
    assert.equal(written.length, NDS_TEST_SAVE_BYTES);
    assert.equal(written[0], 0x52);
    assert.ok(Math.abs(written[1] - (counter & 0xff)) <= 2, `save byte 1 ${written[1]} ≈ frame ${counter & 0xff}`);
    assert.ok(written.subarray(2).every((byte) => byte === 0xff), 'the rest of the save is untouched');
    core.call('recore_deinit');
});

test('DS idle slices: ARM7 wakes on timers while ARM9 waits for VBlank', { skip: !existsSync(artifact) || !is1x }, async () => {
    const core = await melonds({ options: { melonds_sync_cycles: '64' } });
    core.load(ndsTestRom({ idle: true, timerWake: true }));
    core.frames(10);
    const state = core.saveState();
    const before = core.shared();
    const run = () => {
        core.frames(30);
        const after = core.shared();
        assert.equal(after.frames - before.frames, 30, 'one ARM9 wakeup per VBlank');
        const ticks = after.arm7Loops - before.arm7Loops;
        const expected = (30 * 263 * 2130) / 4096;
        assert.ok(Math.abs(ticks - expected) <= 1, `${ticks} timer wakeups, expected ${expected}`);
        return ticks;
    };
    const ticks = run();
    core.loadState(state);
    assert.equal(run(), ticks, 'same timer phase after restoring a halted machine');
    core.call('recore_deinit');
});

test('ARM9: thread restores and exact square roots at 32/64-bit boundaries', { skip: !existsSync(artifact) || !is1x }, async () => {
    const core = await melonds({ options: { melonds_sync_cycles: '64' } });
    core.load(ndsTestRom({ idle: true, mathUnits: true }));
    core.frames(12); // warm the LDM/STM sites
    const shared = () => new DataView(core.module.HEAPU8.buffer, core.call('recore_memory_data', 2) + NDS_TEST_SHARED_OFFSET);
    function check(input, wide) {
        const divisor = wide ? 0x100000003n : 7n;
        shared().setBigUint64(0x80, input, true);
        shared().setBigUint64(0x88, divisor, true);
        shared().setUint32(0x90, Number(wide), true);
        core.frames(1);
        const v = shared();
        assert.equal(v.getBigUint64(0xa0, true), input);
        assert.equal(v.getBigUint64(0xa8, true), divisor);
        assert.equal(v.getBigUint64(0xb0, true), input);
        const low = Number(BigInt.asUintN(32, input + 1n));
        assert.equal(v.getUint32(0xc0, true), low, 'block store and load');
        assert.equal(v.getUint32(0xc4, true), low, 'scalar store and block load');
        assert.equal(v.getUint32(0x98, true), Number(BigInt.asUintN(32, BigInt.asIntN(64, input) / divisor)));
        const root = BigInt(v.getUint32(0x94, true));
        const n = wide ? input : BigInt.asUintN(32, input);
        assert.ok(root * root <= n && (root + 1n) ** 2n > n, `floor(sqrt(${n})) was ${root}`);
    }
    for (const r of [1n, 65535n, 65536n, 94906267n, 0x80000001n, 0xffffffffn]) {
        for (const delta of [-1n, 0n, 1n]) check(r * r + delta, true);
    }
    check(0xffffffffffffffffn, true);
    check(0xffffffffffffffffn, false);
    check(0xffffffff00000000n, false);
    for (const target of [NDS_TEST_SHARED + 0x1fc, NDS_TEST_SHARED + 0xffc, 0x04000290]) {
        shared().setUint32(0xbc, target, true);
        check(0x1234567800000000n + BigInt(target), true);
    }
    core.call('recore_deinit');
});

test('ARM9: hot scalar and block accesses follow DTCM remaps and state loads', { skip: !existsSync(artifact) || !is1x }, async () => {
    const core = await melonds();
    core.load(ndsTestRom({ idle: true, remapTCM: true }));
    core.frames(20);
    const ram = () => new DataView(core.module.HEAPU8.buffer, core.call('recore_memory_data', 2));
    const step = (overlay, value, expectedRAM, previous) => {
        ram().setUint32(NDS_TEST_SHARED_OFFSET + 0xd0, overlay ? 0x0210000a : 0x0220000a, true);
        ram().setUint32(NDS_TEST_SHARED_OFFSET + 0xdc, value, true);
        core.frames(1);
        const v = ram();
        if (previous !== undefined) {
            assert.equal(v.getUint32(NDS_TEST_SHARED_OFFSET + 0xd4, true), previous, 'block load after scalar store');
            assert.equal(v.getUint32(NDS_TEST_SHARED_OFFSET + 0xd8, true), previous, 'second word of block load');
        }
        assert.equal(v.getUint32(NDS_TEST_SHARED_OFFSET + 0xe0, true), value + 1, 'scalar load after block store');
        for (const at of [0x100000, 0x100004]) assert.equal(v.getUint32(at, true), expectedRAM, 'underlying main RAM');
    };
    step(false, 10, 11, 1);
    step(true, 20, 11);
    step(true, 30, 11, 21);
    const state = core.saveState();
    step(false, 40, 41, 11);
    step(true, 50, 41, 31);
    core.loadState(state);
    step(true, 60, 11, 31);
    step(false, 70, 71, 11);
    core.call('recore_deinit');
});

test('ARM9: a hot I/O load can switch to RAM, with all ARM conditions after CMP', { skip: !existsSync(artifact) || !is1x }, async () => {
    const core = await melonds();
    core.load(ndsTestRom({ idle: true }));
    core.frames(30);
    const shared = () => new DataView(core.module.HEAPU8.buffer, core.call('recore_memory_data', 2) + NDS_TEST_SHARED_OFFSET);
    assert.equal(shared().getUint32(0x60, true) & 0x3ff, 0x3ff, 'KEYINPUT, no buttons');
    shared().setUint32(0x34, NDS_TEST_SHARED + 0x30, true);
    for (const word of [0, 1, 2, 0x80000000, 0xffffffff]) {
        shared().setUint32(0x30, word, true);
        core.frames(2);
        assert.equal(shared().getUint32(0x60, true), word);
        // CMP word, #1: EQ, CS, MI, VS, HI, GE, GT, each followed by its inverse.
        const signed = word | 0;
        const tests = [word === 1, word >= 1, ((word - 1) | 0) < 0, word === 0x80000000, word > 1, signed >= 1, signed > 1];
        const actual = Array.from({ length: 14 }, (_, i) => shared().getUint8(0x64 + i));
        assert.deepEqual(actual, tests.flatMap((ok) => [Number(ok), Number(!ok)]), `CMP ${word.toString(16)}, #1`);
    }
    core.call('recore_deinit');
});

test('ARM9: a read the protection unit refuses does not derail a compiled game', { skip: !existsSync(artifact) || !is1x || (process.env.MELONDS_OPTIONS ?? '').includes('melonds_jit=disabled') }, async () => {
    const core = await melonds();
    core.load(ndsTestRom({ idle: true, blockedRead: true }));
    core.frames(60);
    const shared = new DataView(core.module.HEAPU8.buffer, core.call('recore_memory_data', 2) + NDS_TEST_SHARED_OFFSET);
    const passed = shared.getUint32(0xe8, true);
    assert.ok(passed >= 50, `the code after the read ran ${passed} times in 60 frames`);
    assert.ok(core.shared().frames >= 50, 'and the frame loop with it');
    core.call('recore_deinit');
});

test('ARM9: running garbage never stops the core', { skip: !existsSync(artifact) || !is1x }, async () => {
    for (const seed of GARBAGE_SEEDS) {
        const core = await melonds();
        core.load(ndsGarbageRom(seed));
        assert.doesNotThrow(() => core.frames(12), `seed ${seed}`);
        core.call('recore_deinit');
    }
});

test('a game that branches off its code: the core goes on, says so once, and a reset clears it', { skip: !existsSync(artifact) || !is1x }, async () => {
    // rebit-client's game-crash.ts reads this log and the CPU mode in the state, to keep the crashed game out of autosave
    const aborts = (core) => core.drainEvents().filter((event) => /^ARM9: prefetch abort \(01000004\)/.test(event.text ?? '')).length;
    const arm9Mode = (state) => {
        const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
        let offset = 16;
        while (String.fromCharCode(...state.subarray(offset, offset + 4)) !== 'ARM9') offset += view.getUint32(offset + 4, true);
        return view.getUint32(offset + 16 + 18 * 4, true) & 0x1f;
    };
    const core = await melonds();
    core.load(ndsTestRom({ crashTo: 0x01000000 }));
    core.frames(60);
    assert.equal(aborts(core), 0);
    assert.notEqual(arm9Mode(core.saveState()), 0x17);
    core.press('select');
    core.frames(60);
    assert.equal(aborts(core), 1);
    assert.equal(arm9Mode(core.saveState()), 0x17);
    const { frames } = core.shared();
    core.press();
    core.frames(60);
    assert.equal(core.shared().frames, frames, 'the game stands still');
    core.call('recore_reset');
    core.frames(60);
    assert.equal(aborts(core), 0);
    assert.notEqual(arm9Mode(core.saveState()), 0x17);
    core.call('recore_deinit');
});

test('arm9 extension: game calls between frames, the CPU left as it was, code the host writes runs', { skip: !existsSync(artifact) || !is1x }, async () => {
    const CAP_EXT_ARM9 = 1n << 37n;
    const RECORE_ARM9_HALTED = 2;
    const RECORE_ARM9_TIMEOUT = 3;
    const core = await melonds();
    assert.ok((BigInt(core.call('recore_capabilities')) & CAP_EXT_ARM9) !== 0n, 'RECORE_CAP_EXT_ARM9');
    assert.ok(core.info().extensions.includes('arm9'));
    assert.equal(core.call('recore_ext_arm9_idle'), 0, 'nothing loaded: not idle');
    core.load(ndsTestRom({ idle: true }));
    core.frames(30);
    assert.ok(core.shared().frames >= 25, `the halting cartridge counts frames (${core.shared().frames})`);
    const ram = () => new DataView(core.module.HEAPU8.buffer, core.call('recore_memory_data', 2));

    // the memory map: the DS's main RAM at its ARM9 address
    assert.equal(core.call('recore_memory_map_count'), 1);
    const entry = core.call('recore_memory_map_entry', 0);
    const map = new DataView(core.module.HEAPU8.buffer);
    assert.deepEqual([map.getUint32(entry, true), map.getUint32(entry + 4, true)], [0x02000000, 0x400000]);
    assert.equal(map.getUint32(entry + 8, true), core.call('recore_memory_data', 2));

    // Change the data after the hook is hot so stale interpreter results can't pass.
    ram().setUint32(NDS_TEST_SHARED_OFFSET + 0x30, 0x89abcdef, true);
    core.frames(2);
    const rotations = [0x89abcdef, 0xef89abcd, 0xcdef89ab, 0xabcdef89];
    for (const [i, expected] of rotations.entries()) {
        assert.equal(ram().getUint32(NDS_TEST_SHARED_OFFSET + 0x50 + i * 4, true), expected, `ARM9 LDR offset ${i}`);
    }

    // a pure call changes nothing: the state hashes the same before and after
    assert.ok(core.untilIdle(), 'the cartridge idles at the end of a frame');
    const before = core.stateHash();
    assert.deepEqual(core.arm9Call(NDS_TEST_CALLS.add, [5, 7]), { status: 0, result: 12 });
    assert.equal(core.stateHash(), before, 'registers and memory as they were');

    // memory the call writes stays written; more than four arguments go on the host's stack
    assert.deepEqual(core.arm9Call(NDS_TEST_CALLS.store, [NDS_TEST_SHARED + 0x40, 0xcafe]), { status: 0, result: 0xcafe });
    assert.equal(ram().getUint32(NDS_TEST_SHARED_OFFSET + 0x40, true), 0xcafe);

    // the hardware divider finishes during the call (game code waits on its busy bit)
    assert.deepEqual(core.arm9Call(NDS_TEST_CALLS.divide, [1000, 7]), { status: 0, result: 142 });

    // a function that waits for an interrupt, or never returns, is cut off; the game goes on
    const halted = core.arm9Call(NDS_TEST_CALLS.halt);
    assert.equal(halted.status, RECORE_ARM9_HALTED);
    const spin = core.arm9Call(NDS_TEST_CALLS.spin);
    assert.equal(spin.status, RECORE_ARM9_TIMEOUT);
    assert.equal(spin.result, NDS_TEST_CALLS.spin, 'where it stopped');
    const frames = core.shared().frames;
    core.frames(10);
    assert.ok(core.shared().frames >= frames + 9, 'the game runs on after the cut-off calls');

    // not idle: the call does not run
    assert.ok(core.untilIdle());
    // code the host writes runs once it says so (the JIT dropped what it compiled there): the frame hook writes 0x22
    assert.equal(ram().getUint8(NDS_TEST_SHARED_OFFSET + 0x20), 0x11);
    const hook = NDS_TEST_CALLS.hook - 0x02000000;
    assert.equal(ram().getUint32(hook, true), 0xe3a00011, 'mov r0, #0x11');
    const original = core.saveState();
    ram().setUint32(hook, 0xe3a00022, true);
    assert.equal(core.call('recore_ext_arm9_code_written', NDS_TEST_CALLS.hook, 4), 0);
    core.frames(5);
    assert.equal(ram().getUint8(NDS_TEST_SHARED_OFFSET + 0x20), 0x22, 'the patched hook ran');

    // Same ARM9 address and instruction size, different immediate. A cached export must
    // never be selected by address alone, even after repeatedly switching states.
    const patched = core.saveState();
    for (const [state, expected] of [[original, 0x11], [patched, 0x22], [original, 0x11]]) {
        core.loadState(state);
        ram().setUint8(NDS_TEST_SHARED_OFFSET + 0x20, 0);
        core.frames(12);
        assert.equal(ram().getUint8(NDS_TEST_SHARED_OFFSET + 0x20), expected, 'the restored hook ran');
    }

    // arguments are checked
    assert.equal(core.arm9Call(NDS_TEST_CALLS.add, new Array(17).fill(0)).status, -2);
    core.call('recore_deinit');
});

test('reset boots the game again from the content Recore keeps for the session', { skip: !existsSync(artifact) }, async () => {
    const core = await melonds();
    core.load();
    core.frames(60);
    assert.ok(core.shared().frames >= 59);
    // melonDS reloads the ROM through the retro_game_info it got at load (cached_info); Recore keeps
    // it alive. Reuse the stack the load ran on before resetting, as a running page does.
    for (let i = 0; i < 20; i += 1) core.saveState();
    core.options();
    core.call('recore_reset');
    core.frames(30);
    const frames = core.shared().frames;
    assert.ok(frames >= 29 && frames <= 31, `the game restarted and runs (${frames} frames)`);
    assert.ok(close(core.pixel(core.frame(), 128, 96), rgb(NDS_TEST_TOP)), 'top screen drawn again');
    core.call('recore_deinit');
});

test('test cartridge: states, determinism and rollback slots', { skip: !existsSync(artifact) }, async () => {
    const core = await melonds();
    core.load();
    core.frames(20);
    const state = core.saveState();
    assert.equal(state.length, core.call('recore_state_size'));
    assert.equal(String.fromCharCode(...state.subarray(0, 4)), 'MELN');
    const script = (i) => (i % 7 < 3 ? ['a'] : i % 11 === 0 ? ['start'] : []);
    const replay = () => {
        core.loadState(state);
        for (let i = 0; i < 90; i += 1) {
            core.press(...script(i));
            core.runFrame();
        }
        return [core.stateHash(), core.shared().frames];
    };
    const [hash, frames] = replay();
    assert.ok(frames >= 100 && frames <= 112, `the game ran on from the state (${frames})`);
    assert.deepEqual(replay(), [hash, frames], 'same inputs from the same state give the same state');
    core.press();

    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 2), 0);
    const atSave = core.stateHash();
    const framesAtSave = core.shared().frames;
    core.frames(15);
    assert.notEqual(core.stateHash(), atSave);
    assert.equal(core.call('recore_slot_load', 2), 0);
    assert.equal(core.stateHash(), atSave, 'the slot restores the whole state');
    assert.equal(core.shared().frames, framesAtSave);
    core.call('recore_deinit');
});

test('screen layouts: the picture and the touch area follow melonds_screen_layout', { skip: !existsSync(artifact) }, async () => {
    const layouts = [
        // layout, size, where the lower (touch) screen is, a pointer at its centre
        ['Bottom/Top', 256, 384, [128, 96], [0, -0x4000]],
        ['Left/Right', 512, 192, [384, 96], [0x4000, 0]],
        ['Right/Left', 512, 192, [128, 96], [-0x4000, 0]],
        ['Bottom Only', 256, 192, [128, 96], [0, 0]],
    ];
    for (const [layout, width, height, [bx, by], [px, py]] of layouts) {
        const core = await melonds({ options: { melonds_screen_layout: layout } });
        core.load();
        core.frames(10);
        const frame = core.frame();
        assert.deepEqual([frame.width, frame.height], [width, height], layout);
        assert.ok(close(core.pixel(frame, bx, by), rgb(NDS_TEST_BOTTOM)), `${layout}: lower screen at ${bx},${by}`);
        core.touch(px, py);
        core.frames(3);
        const touch = core.shared();
        assert.ok(touch.penDown, `${layout}: touch`);
        assert.equal(touch.touchX, 128, layout);
        assert.equal(touch.touchY, 96, layout);
        core.call('recore_deinit');
    }
});

test('the test cartridge boots with the BIOS files production serves', { skip: !existsSync(artifact) || !haveBios }, async () => {
    const core = await melonds({ bios: true });
    core.load();
    core.frames(30);
    const frame = core.frame();
    assert.ok(close(core.pixel(frame, 128, 96), rgb(NDS_TEST_TOP)));
    assert.ok(close(core.pixel(frame, 128, 288), rgb(NDS_TEST_BOTTOM)));
    // production names them biosnds7.rom/biosnds9.rom; this melonDS looks for bios7.bin/bios9.bin,
    // so it runs FreeBIOS with the real firmware, exactly as production RetroArch does
    assert.ok(core.logs.some((line) => line.includes('ARM9 BIOS not found. Loading FreeBIOS.')));
    assert.ok(core.logs.some((line) => line.includes('FW: USER0 CRC16 = GOOD')), 'the real firmware is used');
    core.call('recore_deinit');
});

const games = haveGames
    ? readdirSync(gamesDir)
          .filter((id) => existsSync(path.join(gamesDir, id, 'meta.json')))
          .map((id) => ({ id, dir: path.join(gamesDir, id), meta: JSON.parse(readFileSync(path.join(gamesDir, id, 'meta.json'), 'utf8')) }))
    : [];

function distinctColors(core, frame, y0, y1) {
    const colors = new Set();
    for (let y = y0; y < y1; y += 6) for (let x = 0; x < frame.width; x += 5) colors.add(core.pixel(frame, x, y).join());
    return colors.size;
}

for (const game of games) {
    test(`production saves and states: ${game.meta.name}`, { skip: !existsSync(artifact) || !haveBios || is1x }, async () => {
        const base = game.meta.rom.replace(/\.[^.]+$/, '');
        const sramEntry = game.meta.saves.find((entry) => entry.type === 'sram');
        const sram = sramEntry ? readFileSync(path.join(game.dir, sramEntry.file)) : null;
        const core = await melonds({ bios: true, save: sram, name: base });
        core.load(readFileSync(path.join(game.dir, game.meta.rom)), `/content/${game.meta.rom}`);
        core.frames(120);
        // the save restores and exports unchanged while the game has not written it
        if (sram) {
            const exported = core.saveFile();
            assert.ok(exported && Buffer.from(exported).equals(sram), 'the save exports exactly as it was restored');
        }
        for (const entry of game.meta.saves.filter((save) => save.type === 'state')) {
            const { core: raw } = decodeRetroArchState(readFileSync(path.join(game.dir, entry.file)));
            core.loadState(raw);
            core.call('recore_audio_clear');
            core.frames(240);
            const frame = core.frame();
            const top = distinctColors(core, frame, 0, 192);
            const bottom = distinctColors(core, frame, 192, 384);
            assert.ok(top > 1 || bottom > 1, `${entry.file}: a picture (${top}/${bottom} colours)`);
            assert.equal(core.call('recore_state_size'), raw.length, `${entry.file}: same state size as production`);
        }
        core.call('recore_deinit');
    });
}

const heavy = games.find((game) => /Platinum/.test(game.meta.name)) ?? games.find((game) => /Kingdom Hearts/.test(game.meta.name));
test('frame time on a heavy game', { skip: !existsSync(artifact) || !haveBios || !heavy || is1x }, async () => {
    const core = await melonds({ bios: true, name: heavy.meta.rom.replace(/\.[^.]+$/, '') });
    core.load(readFileSync(path.join(heavy.dir, heavy.meta.rom)), `/content/${heavy.meta.rom}`);
    const states = heavy.meta.saves.filter((save) => save.type === 'state');
    const results = [];
    for (const entry of states) {
        core.loadState(decodeRetroArchState(readFileSync(path.join(heavy.dir, entry.file))).core.slice());
        core.frames(30);
        const started = performance.now();
        for (let i = 0; i < 300; i += 1) {
            core.runFrame();
            core.call('recore_audio_clear');
        }
        results.push((performance.now() - started) / 300);
    }
    // reported, not asserted: shared CI and workstation load make wall-clock limits flaky
    console.log(`${heavy.meta.name}: ${results.map((ms) => ms.toFixed(2)).join(', ')} ms per frame`);

    // determinism on a real game: the same inputs from a production state give the same state.
    // melonDS's RTC reads the host clock (time()), so the clock is held still, as a netplay
    // runtime would have to; with it running, a game that reads the RTC drifts at each second.
    // The oldest state is used: Platinum's newest one stands in the Union Room, where melonDS's DS
    // wireless (MP sockets) makes runs differ from one replay to the next, on RetroArch as well.
    const realNow = Date.now;
    const now = realNow();
    Date.now = () => now;
    try {
        const state = decodeRetroArchState(readFileSync(path.join(heavy.dir, states.at(-1).file))).core.slice();
        const replay = () => {
            core.loadState(state);
            for (let i = 0; i < 120; i += 1) {
                core.press(...(i % 20 < 5 ? ['down'] : []));
                core.runFrame();
            }
            return core.stateHash();
        };
        assert.equal(replay(), replay());
    } finally {
        Date.now = realNow;
    }
    core.call('recore_deinit');
});
