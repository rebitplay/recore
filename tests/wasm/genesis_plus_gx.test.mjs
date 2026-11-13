/*
 * Headless test of genesis_plus_gx_recore_<build> in Node: node --test 'tests/wasm/*.test.mjs'
 * Uses the generated cartridges from tests/fixtures/genesis-test-rom.mjs.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { genesisTestRom, segaEightBitTestRom } from '../fixtures/genesis-test-rom.mjs';
import { loadArtifact } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const artifact = path.join(root, 'build/out/genesis_plus_gx_recore_2.js');
const RETRO_MEMORY_SAVE_RAM = 0;
const RETRO_MEMORY_SYSTEM_RAM = 2;
const JOYPAD_B = 0;
const JOYPAD_A = 8;
/** 68000 D6 (the cartridge's frame counter) in Rebit's Genesis Plus GX state layout. */
const STATE_D6 = 144168 + 6 * 4;
const gameCounter = (state) => new DataView(state.buffer, state.byteOffset).getUint32(STATE_D6, true) & 0xff;

test('genesis_plus_gx_recore_2 runs a Mega Drive cartridge with picture, sound, input, SRAM, cheats and determinism', { skip: !existsSync(artifact) }, async () => {
    const core = await loadArtifact(artifact);
    assert.equal(core.call('recore_init'), 0);
    const info = core.info();
    assert.equal(info.emulatorCore, 'genesis_plus_gx');
    assert.equal(info.raConsoleId, 1);
    assert.equal(info.libraryVersion, 'v1.7.4 0fe7db7', 'the version string production reports');
    for (const extension of ['md', 'gen', 'smd', 'bin', '68k', 'sgd', 'sms', 'gg']) {
        assert.equal(core.needsFile(`/content/game.${extension}`), false, `.${extension} loads from memory`);
    }
    assert.equal(core.needsFile('/content/game.cue'), true, 'CD images are read from files');

    core.loadContent('/content/recore-test.md', genesisTestRom());
    // before the first frame the core reports its whole 64 KiB SRAM, so a frontend can load a save
    assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0x10000);
    // an in-game save from a previous session: the cartridge resumes counting from 200
    const save = new Uint8Array(0x10000).fill(0xff);
    save[0] = 200;
    core.writeMemory(RETRO_MEMORY_SAVE_RAM, save);

    const av = core.av();
    assert.ok(av.fps > 59.92 && av.fps < 59.93, `NTSC fps ${av.fps}`);
    assert.equal(av.sampleRate, 44100, 'Genesis Plus GX always outputs 44.1 kHz');

    for (let i = 0; i < 60; i += 1) core.runFrame();
    const frame = core.frame();
    assert.equal(frame.width, 320);
    assert.equal(frame.height, 224);
    assert.equal(frame.pixelFormat, 2, 'RGB565');
    // CRAM 0x0e82 (blue 7, green 4, red 1) as the core expands it to RGB565
    assert.deepEqual(core.pixel(frame, 160, 112), [32, 136, 232]);
    assert.deepEqual(core.pixel(frame, 0, 0), [32, 136, 232]);
    const geometry = core.av();
    assert.equal(geometry.baseWidth, 320);
    assert.equal(geometry.baseHeight, 224);

    const sram = () => core.memory(RETRO_MEMORY_SAVE_RAM);
    // Genesis Plus GX parity: while running it reports SRAM only up to its last byte that is not
    // 0xff, so frontends save just the part the game wrote (the cartridge writes bytes 0-3)
    assert.equal(sram().length, 4, 'SRAM trimmed to the written bytes');
    const counter = sram()[0];
    assert.ok(counter >= 255 || counter < 30, `counter continued from the save (${counter})`);
    core.runFrame();
    assert.equal(sram()[0], (counter + 1) & 0xff, 'one frame per vblank');

    // the pad: RetroPad A is the Mega Drive C button (bit 0), RetroPad B is B (bit 1)
    assert.equal(sram()[1], 0);
    core.setButtons(0, 1 << JOYPAD_A);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 1, 'C read by the game');
    core.setButtons(0, 1 << JOYPAD_B);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 2, 'B read by the game');
    core.setButtons(0, 0);
    core.runFrame();
    core.runFrame();
    assert.equal(sram()[1], 0);

    // cheats in the core's own format (24-bit address : 16-bit value).
    // Genesis Plus GX parity: a value below 0x100 is a byte patch that indexes the core's
    // byte-swapped work RAM directly, so "FF0000:005A" changes the 68000 byte at $FF0001
    // (RetroArch with this core does the same)
    assert.deepEqual([...sram().subarray(2, 4)], [0, 0]);
    core.cheats(['FF0000:005A']);
    core.runFrame();
    core.runFrame();
    assert.deepEqual([...sram().subarray(2, 4)], [0, 0x5a], 'byte cheat lands on the odd byte');
    // a value of 0x100 or more writes the word at $FF0000
    core.cheats(['FF0000:125A']);
    core.runFrame();
    core.runFrame();
    assert.deepEqual([...sram().subarray(2, 4)], [0x12, 0x5a], 'word cheat applied');
    core.cheats([]);

    core.call('recore_audio_clear');
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.ok(core.audioPeak() > 1000, 'the PSG tone is audible');

    // options: the core reads changes at the next frame
    const options = core.options();
    assert.equal(options.options.find((option) => option.key === 'genesis_plus_gx_region_detect')?.value, 'auto');
    // (the core's audio buffer still holds a few frames made before the change)
    const peakAfterChange = () => {
        for (let i = 0; i < 10; i += 1) core.runFrame();
        core.call('recore_audio_clear');
        for (let i = 0; i < 10; i += 1) core.runFrame();
        return core.audioPeak();
    };
    withOption(core, 'genesis_plus_gx_psg_preamp', '0', () => {
        assert.equal(peakAfterChange(), 0, 'PSG muted by its preamp option');
    });
    assert.ok(peakAfterChange() > 1000, 'and back');

    // determinism (Rebit's fork serializes the audio and controller state): continuing live and
    // continuing from a loaded state give the same machine, frame for frame
    const state = core.saveState();
    assert.equal(state.length, 0xfd000);
    const script = (i) => (i % 9 < 4 ? 1 << JOYPAD_A : 0) | (i % 13 < 3 ? 1 << JOYPAD_B : 0);
    const play = () => {
        for (let i = 0; i < 90; i += 1) {
            core.setButtons(0, script(i));
            core.runFrame();
        }
        core.setButtons(0, 0);
        return core.stateHash();
    };
    const live = play();
    core.loadState(state);
    const first = play();
    assert.equal(gameCounter(core.saveState()), (gameCounter(state) + 90) & 0xff, 'the game runs on after a load');
    core.loadState(state);
    assert.equal(play(), first, 'replays from a state are identical');
    assert.equal(first, live, 'a loaded state continues exactly like the live game');

    // rollback slots restore the game exactly
    assert.equal(core.call('recore_slots_configure', 4), 0);
    assert.equal(core.call('recore_slot_save', 1), 0);
    const atSave = core.saveState();
    for (let i = 0; i < 10; i += 1) core.runFrame();
    assert.equal(gameCounter(core.saveState()), (gameCounter(atSave) + 10) & 0xff);
    assert.equal(core.call('recore_slot_load', 1), 0);
    assert.ok(Buffer.from(core.saveState()).equals(Buffer.from(atSave)), 'the slot holds the whole state');

    // work RAM is exposed for RetroAchievements and cheats
    assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SYSTEM_RAM), 0x10000);
    core.call('recore_deinit');
});

function withOption(core, key, value, fn) {
    const previous = core.module.UTF8ToString(callWithString(core, 'recore_option_get', key));
    assert.equal(setOption(core, key, value), 0);
    try {
        fn();
    } finally {
        assert.equal(setOption(core, key, previous), 0);
    }
}

function setOption(core, key, value) {
    const keyPointer = allocString(core, key);
    const valuePointer = allocString(core, value);
    try {
        return core.call('recore_option_set', keyPointer, valuePointer);
    } finally {
        core.call('recore_free', keyPointer);
        core.call('recore_free', valuePointer);
    }
}

function callWithString(core, name, value) {
    const pointer = allocString(core, value);
    try {
        return core.call(name, pointer);
    } finally {
        core.call('recore_free', pointer);
    }
}

function allocString(core, value) {
    const bytes = core.module.lengthBytesUTF8(value) + 1;
    const pointer = core.call('recore_alloc', bytes);
    core.module.stringToUTF8(value, pointer, bytes);
    return pointer;
}

for (const [extension, width, height, colour] of [
    ['sms', 256, 192, [0, 168, 248]],
    ['gg', 160, 144, [32, 136, 232]],
]) {
    test(`genesis_plus_gx_recore_2 runs a ${extension === 'sms' ? 'Master System' : 'Game Gear'} cartridge from its .${extension} extension`, { skip: !existsSync(artifact) }, async () => {
        const core = await loadArtifact(artifact);
        assert.equal(core.call('recore_init'), 0);
        core.loadContent(`/content/recore-test.${extension}`, segaEightBitTestRom(extension));
        // 8-bit cartridges have no header for battery RAM: the core offers 64 KiB to load a save
        // into, then reports nothing while the game has not written any
        assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0x10000);
        for (let i = 0; i < 60; i += 1) core.runFrame();
        assert.equal(core.call('recore_memory_size', RETRO_MEMORY_SAVE_RAM), 0, 'nothing to save');
        const frame = core.frame();
        assert.equal(frame.width, width);
        assert.equal(frame.height, height);
        assert.deepEqual(core.pixel(frame, width >> 1, height >> 1), colour);
        const ram = () => core.memory(RETRO_MEMORY_SYSTEM_RAM)[0];
        const before = ram();
        core.runFrame();
        assert.equal(ram(), (before + 1) & 0xff, 'one frame per V counter pass');
        core.call('recore_audio_clear');
        for (let i = 0; i < 10; i += 1) core.runFrame();
        assert.ok(core.audioPeak() > 1000, 'the PSG tone is audible');
        const state = core.saveState();
        for (let i = 0; i < 30; i += 1) core.runFrame();
        const hash = core.stateHash();
        core.loadState(state);
        for (let i = 0; i < 30; i += 1) core.runFrame();
        assert.equal(core.stateHash(), hash, 'a loaded state continues exactly');
        core.call('recore_deinit');
    });
}

const previousArtifact = path.join(root, 'build/out/genesis_plus_gx_recore_1.js');
test('build 2 preserves the cartridge state layout, SRAM and frame execution of build 1', { skip: !existsSync(artifact) || !existsSync(previousArtifact) }, async () => {
    for (const extension of ['md', 'sms', 'gg']) {
        const rom = extension === 'md' ? genesisTestRom() : segaEightBitTestRom(extension);
        const cores = await Promise.all([previousArtifact, artifact].map(loadArtifact));
        try {
            for (const core of cores) {
                core.call('recore_init');
                core.loadContent(`/content/game.${extension}`, rom);
                for (let i = 0; i < 120; i++) core.runFrame();
            }
            const [oldState, newState] = cores.map(core => core.saveState());
            assert.equal(oldState.length, newState.length);
            assert.deepEqual(cores[0].memory(0), cores[1].memory(0), `${extension}: SRAM unchanged`);
            // YM2612SaveContext serializes host pointers; YM2612LoadContext rebases those pointers.
            // Loading into the same module address space must give byte-identical states. No field
            // offsets, serialization code, or compatibility converter is changed by the BRAM patch.
            cores[1].loadState(oldState);
            assert.deepEqual(cores[1].saveState(), newState, `${extension}: identical state after native pointer rebasing`);
            cores[0].loadState(newState);
            assert.deepEqual(cores[0].saveState(), oldState, `${extension}: reverse compatibility`);
            for (let i = 0; i < 120; i++) {
                for (const core of cores) { core.setButtons(0, i % 20 < 5 ? 1 : 0); core.runFrame(); }
                assert.deepEqual(cores[0].memory(2), cores[1].memory(2), `${extension}: matching execution`);
            }
        } finally { for (const core of cores) core.call('recore_deinit'); }
    }
});
