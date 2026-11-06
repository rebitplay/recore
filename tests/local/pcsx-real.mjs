/*
 * Real PlayStation games on pcsx_rearmed_recore_1, from a local fixture library that is never
 * committed: REBIT_FIXTURES=/tmp/rt-fixtures node --test tests/local/pcsx-real.mjs
 *
 * Layout: $REBIT_FIXTURES/pcsx_rearmed/<gameId>/{meta.json, <rom>, state-*.bin} and
 * $REBIT_FIXTURES/bios/ps1/*.bin (the BIOS files production serves from f.rebit.cc/bios/ps1).
 * Skips without REBIT_FIXTURES.
 *
 * Per game: boots with the production BIOS set (pcsx_rearmed picks scph101.bin), every production
 * state loads and the game keeps running (frames advance, picture not black, sound), the memory
 * card survives boot and state loads, determinism from a production state, rollback slots, and
 * ms/frame and peak memory.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

import { ps1BlankCard } from '../fixtures/ps1-test-content.mjs';
import { loadArtifact } from '../wasm/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/pcsx_rearmed_recore_1.js');
const fixtures = process.env.REBIT_FIXTURES;
const gamesDir = fixtures ? path.join(fixtures, 'pcsx_rearmed') : null;
const biosDir = fixtures ? path.join(fixtures, 'bios', 'ps1') : null;
const skip = !fixtures || !existsSync(artifact) || !existsSync(gamesDir) ? 'set REBIT_FIXTURES and build the artifact' : false;
const RETRO_MEMORY_SAVE_RAM = 0;
const GPU_CONTROL = 37 + 128 * 96 * 3 + 0x200000 + 0x80000 + 0x10000 + 0x318 + 8;

/** RetroArch's containers: RZIP ("#RZIPv1#", chunked zlib) around RASTATE (MEM block) or raw. */
export function coreState(bytes) {
    let data = Buffer.from(bytes);
    if (data.subarray(0, 6).toString('latin1') === '#RZIPv') {
        const parts = [];
        for (let offset = 20; offset + 4 <= data.length; ) {
            const size = data.readUInt32LE(offset);
            parts.push(inflateSync(data.subarray(offset + 4, offset + 4 + size)));
            offset += 4 + size;
        }
        data = Buffer.concat(parts);
    }
    if (data.subarray(0, 8).toString('latin1') === 'RASTATE\u0001') {
        for (let offset = 8; offset + 8 <= data.length; ) {
            const marker = data.subarray(offset, offset + 4).toString('latin1');
            const size = data.readUInt32LE(offset + 4);
            if (marker === 'MEM ') return data.subarray(offset + 8, offset + 8 + size);
            offset += 8 + ((size + 7) & ~7);
        }
        throw new Error('RASTATE without a MEM block');
    }
    return data;
}

function normalized(state) {
    const copy = Buffer.from(state);
    copy.fill(0, GPU_CONTROL + 16 * 4, GPU_CONTROL + 0xe0 * 4);
    copy.fill(0, GPU_CONTROL + 0xe8 * 4, GPU_CONTROL + 0x100 * 4);
    return copy;
}

const games = gamesDir && existsSync(gamesDir)
    ? readdirSync(gamesDir).filter((id) => existsSync(path.join(gamesDir, id, 'meta.json'))).sort((a, b) => Number(a) - Number(b))
    : [];

async function boot(meta, dir, card) {
    const core = await loadArtifact(artifact);
    // BIOS before recore_init: pcsx_rearmed picks its BIOS in retro_init, as on RetroArch
    for (const file of readdirSync(biosDir)) core.writeFile(`/system/${file}`, readFileSync(path.join(biosDir, file)));
    assert.equal(core.call('recore_init'), 0);
    const initLog = core.drainEvents().map((event) => event.text);
    const content = `/content/${meta.rom}`;
    core.writeFile(content, readFileSync(path.join(dir, meta.rom)));
    for (const extra of meta.romFiles ?? []) core.writeFile(`/content/${extra.file ?? extra}`, readFileSync(path.join(dir, extra.file ?? extra)));
    core.loadPath(content);
    if (card) core.writeMemory(RETRO_MEMORY_SAVE_RAM, card);
    return { core, initLog };
}

function lit(core) {
    const frame = core.frame();
    if (!frame.data) return 0;
    let count = 0;
    for (let y = 0; y < frame.height; y += 4) {
        for (let x = 0; x < frame.width; x += 4) {
            const [r, g, b] = core.pixel(frame, x, y);
            if (r + g + b > 48) count += 1;
        }
    }
    return count / (Math.ceil(frame.height / 4) * Math.ceil(frame.width / 4));
}

function runMeasured(core, frames) {
    let peak = 0;
    let serials = new Set();
    const start = performance.now();
    for (let i = 0; i < frames; i += 1) {
        core.runFrame();
        serials.add(core.frame().serial);
        peak = Math.max(peak, core.audioPeak());
    }
    return { ms: (performance.now() - start) / frames, audioPeak: peak, newFrames: serials.size };
}

for (const id of games.length ? games : ['none']) {
    test(`pcsx_rearmed real game ${id}`, { skip, timeout: 600_000 }, async (t) => {
        const dir = path.join(gamesDir, id);
        const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
        const card = ps1BlankCard();
        // a recognisable byte in an unused block, so changes to the card are visible
        card[15 * 8192 + 100] = 0x42;
        const { core, initLog } = await boot(meta, dir, card);
        // production passes scph101, scph7001, scph5501 and scph1001; pcsx_rearmed's order picks scph101
        assert.ok(initLog.includes('found BIOS file: scph101.bin'), `BIOS selection: ${initLog.filter((line) => /bios/i.test(line)).join(' | ')}`);
        core.drainEvents();
        const av = core.av();

        // cold boot through the BIOS into the game
        const bootRun = runMeasured(core, 900);
        const bootLit = lit(core);
        t.diagnostic(`${meta.name}: ${core.frame().width}x${core.frame().height} @ ${av.fps.toFixed(3)} fps, boot ${bootRun.ms.toFixed(2)} ms/frame, lit ${(bootLit * 100).toFixed(0)}%, audio peak ${bootRun.audioPeak}`);
        assert.ok(bootRun.newFrames > 100, 'frames advance');

        let slowest = 0;
        for (const save of meta.saves.filter((entry) => entry.type === 'state')) {
            const state = coreState(readFileSync(path.join(dir, save.file)));
            core.loadState(state);
            const before = core.frame().frame;
            const result = runMeasured(core, 600);
            const picture = lit(core);
            slowest = Math.max(slowest, result.ms);
            t.diagnostic(`  ${save.file} (${save.created}): ${result.ms.toFixed(2)} ms/frame, ${result.newFrames} new frames, lit ${(picture * 100).toFixed(0)}%, audio peak ${result.audioPeak}`);
            assert.equal(core.frame().frame, before + 600n);
            assert.ok(result.newFrames > 30, `${save.file}: the picture updates`);
            assert.ok(picture > 0.02, `${save.file}: the picture is not black`);
            let audioPeak = result.audioPeak;
            if (audioPeak <= 200) {
                // a silent screen (Symphony of the Night's title): Start moves on to music
                let peak = 0;
                for (let i = 0; i < 900; i += 1) {
                    core.setButtons(0, i % 120 < 5 ? 1 << 3 : 0);
                    core.runFrame();
                    peak = Math.max(peak, core.audioPeak());
                }
                core.setButtons(0, 0);
                t.diagnostic(`    silent; after pressing Start, audio peak ${peak}`);
                audioPeak = peak;
            }
            assert.ok(audioPeak > 200, `${save.file}: sound`);
        }

        // the card is the console's to persist: boot and state loads leave it alone
        const after = core.memory(RETRO_MEMORY_SAVE_RAM);
        assert.equal(after[15 * 8192 + 100], 0x42, 'the restored card is still in place');
        assert.equal(String.fromCharCode(after[0], after[1]), 'MC');

        // determinism from the last production state, and a rollback slot
        const lastState = coreState(readFileSync(path.join(dir, meta.saves.find((entry) => entry.type === 'state').file)));
        const replay = () => {
            core.loadState(lastState);
            for (let i = 0; i < 240; i += 1) {
                core.setButtons(0, i % 30 < 10 ? 1 << 8 : i % 30 < 15 ? 1 << 3 : 0);
                core.runFrame();
            }
            core.setButtons(0, 0);
            return normalized(core.saveState());
        };
        const first = replay();
        assert.ok(replay().equals(first), 'the same inputs from the same state give the same state');

        // rollback slots: a slot load is the same as loading that state, and replays from it repeat.
        // (Continuing from any loaded state is not bit-identical to continuing live: pcsx_rearmed's
        // unserialize recomputes some timing fields, e.g. psxRegs.cycle; RetroArch loads the same way.)
        assert.equal(core.call('recore_slots_configure', 2), 0);
        assert.equal(core.call('recore_slot_save', 1), 0);
        const atSlot = core.saveState();
        const slotTime = performance.now();
        for (let i = 0; i < 20; i += 1) core.call('recore_slot_save', 0);
        const slotMs = (performance.now() - slotTime) / 20;
        for (let i = 0; i < 30; i += 1) core.runFrame();
        const SAVE_COUNTER = 37 + 128 * 96 * 3 + 0x200000 + 0x80000 + 0xf000 + 0x24;
        const comparable = (state) => {
            const copy = normalized(state);
            copy.writeUInt32LE(0, SAVE_COUNTER);
            return copy;
        };
        const afterSlot = () => {
            assert.equal(core.call('recore_slot_load', 1), 0);
            for (let i = 0; i < 30; i += 1) core.runFrame();
            return comparable(core.saveState());
        };
        assert.ok(afterSlot().equals(afterSlot()), 'replays from a slot repeat');
        // (a state load clears the slots, so this comes last)
        assert.equal(core.call('recore_slot_load', 1), 0);
        const fromSlot = comparable(core.saveState());
        core.loadState(atSlot);
        assert.ok(comparable(core.saveState()).equals(fromSlot), 'a slot load equals loading the state');

        const heap = core.module.HEAPU8.length;
        t.diagnostic(`  slowest state ${slowest.toFixed(2)} ms/frame; state save ${slotMs.toFixed(2)} ms; WASM memory ${(heap / 1048576).toFixed(0)} MiB; process RSS ${(process.memoryUsage().rss / 1048576).toFixed(0)} MiB; MEMFS content ${(readFileSync(path.join(dir, meta.rom)).length / 1048576).toFixed(0)} MiB`);
        core.call('recore_deinit');
    });
}
