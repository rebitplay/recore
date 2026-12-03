/*
 * Headless tests of Game Boy / Game Boy Color rooms on the link-mgba extension of mgba_recore_<build>
 * in Node: two consoles linked by mGBA's GB SIO lockstep, and equivalence with mgba_gb_link_libretro
 * (mgba_dual's wrapper with the GB core), the core GB/GBC rooms ran before Recore.
 *
 * Cartridges: generated link-cable test ROMs, plus the user's games from
 * $REBIT_FIXTURES/sameboy/<game id> (never committed): Pokemon Gold 1615 (with its battery save),
 * Link's Awakening 55 (DMG), Metal Gear Solid 56 (GBC).
 *
 *   node --test tests/wasm/mgba-gb-link.test.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { fixtureGame, gbLinkDirectory, gbLinkOld, gbLinkPacedRom, gbLinkTestRom, recoreLink, RUN_AUDIO, RUN_VIDEO, scriptedKeys, sha } from './mgba-link.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const build = process.env.RECORE_MGBA_BUILD || String(JSON.parse(readFileSync(path.join(root, 'recipes/mgba.json'), 'utf8')).build);
const artifact = path.join(root, `build/out/mgba_recore_${build}.js`);
const haveArtifact = existsSync(artifact);
const gold = haveArtifact ? fixtureGame(1615, 'sameboy') : null;
const zelda = haveArtifact ? fixtureGame(55, 'sameboy') : null;
const metalGear = haveArtifact ? fixtureGame(56, 'sameboy') : null;
const old = gbLinkDirectory(root);
/* mgba-gb-link-3, the production artifact at f.rebit.cc/cores until GB rooms moved to Recore */
const OLD_WASM_SHA256 = '53c1eae84f4e18ebcec05047cb0ec088e80607dfefca19085ea741296599be53';
const RTC_EPOCH_MS = 1767225600000;
const SEED = 0x6d474241;
const master = gbLinkTestRom(true);
const slave = gbLinkTestRom(false);

const recoreGb = (games, { localSeat = 0, srams = [] } = {}) =>
    recoreLink(artifact, { players: 2, localSeat, games, srams, rtcEpochMs: RTC_EPOCH_MS });

/** Runs `frames` frames of scripted input; with `audio` (a hash), each frame's sound goes into it. */
function play(link, frames, flags = RUN_VIDEO | RUN_AUDIO, audio = null) {
    for (let i = 0; i < frames; i += 1) {
        const frame = link.frameNumber();
        link.input(0, scriptedKeys(0, frame));
        link.input(1, scriptedKeys(1, frame));
        link.run(flags);
        if (audio) audio.update(link.audio());
    }
}

const seatHashes = (link) => [0, 1].map((seat) => link.call('recore_ext_link_seat_hash', seat, SEED) >>> 0);

test('a GB room: 160x144 frames at 131072 Hz audio, two consoles of one platform, no snapshots', { skip: !haveArtifact }, async () => {
    const link = await recoreGb([master, slave]);
    const { call, core } = link;
    const frame = link.frameInfo(0);
    assert.deepEqual([frame.width, frame.height, frame.pitch, frame.pixelFormat], [160, 144, 320, 2]);
    const av = core.av();
    assert.deepEqual([av.baseWidth, av.baseHeight, av.sampleRate], [160, 144, 131072]);
    assert.ok(av.fps > 59.7 && av.fps < 59.8, `fps ${av.fps}`);
    assert.equal(call('recore_ext_link_state_size'), 0);
    assert.equal(call('recore_ext_link_slots_configure', 8), -5);
    assert.equal(call('recore_ext_link_attached'), 0x3);
    let samples = 0;
    for (let i = 0; i < 300; i += 1) {
        play(link, 1);
        if (i >= 60) samples += call('recore_audio_available');
        call('recore_audio_read', 100000);
    }
    // the core produces what it publishes
    const produced = (samples / 240) * av.fps;
    assert.ok(Math.abs(produced - av.sampleRate) / av.sampleRate < 0.02, `produced ${produced.toFixed(0)} Hz`);
    link.close();

    // two consoles only, and both of one platform
    const three = await recoreLink(artifact, { players: 3, localSeat: 0, games: [master, master, master] }).catch((error) => error);
    assert.match(String(three), /recore_ext_link_load returned -2/);
});

test('the cable carries every byte both ways (generated master and slave cartridges)', { skip: !haveArtifact }, async () => {
    const link = await recoreGb([master, slave]);
    play(link, 120);
    const read = (seat, at) => link.call('recore_ext_link_read_memory', seat, 0xa000 + at, 1);
    for (let i = 0; i < 256; i += 1) {
        assert.equal(read(0, i), i ^ 0xa5, `master received byte ${i}`);
        assert.equal(read(1, i), i ^ 0x5a, `slave received byte ${i}`);
    }
    link.close();
});

// Up to mgba_recore_10 the slave's credit cap (4096 units) dropped bytes whenever the two consoles'
// frames ran out of phase: Gen 2 Pokemon link battles desynced and trades broke. Build 11 caps it at
// one video frame.
for (const lcdOffLoops of [0, 300, 750, 2500]) {
    test(`the cable keeps every byte at Pokemon's pace, master's frames shifted by ${lcdOffLoops} LCD-off loops`, { skip: !haveArtifact }, async () => {
        const link = await recoreGb([gbLinkPacedRom(true, lcdOffLoops), gbLinkPacedRom(false)]);
        play(link, 200);
        const read = (seat, at) => link.call('recore_ext_link_read_memory', seat, 0xa000 + at, 1);
        const lost = { master: [], slave: [] };
        for (let i = 0; i < 256; i += 1) {
            if (read(0, i) !== (i ^ 0xa5)) lost.master.push(i);
            if (read(1, i) !== (i ^ 0x5a)) lost.slave.push(i);
        }
        assert.deepEqual(lost, { master: [], slave: [] }, 'transfers that went wrong');
        link.close();
    });
}

// The cartridges that use the cable are left out since build 11: mgba_gb_link had the same credit cap,
// so its slave console no longer matches once bytes flow. Games that never link still must.
for (const [name, games, srams] of [
    ['Pokemon Gold (GBC, battery save)', gold && [gold.rom, gold.rom], gold && [gold.sram, gold.sram]],
    ["Link's Awakening (DMG)", zelda && [zelda.rom, zelda.rom], []],
    ['Metal Gear Solid (GBC)', metalGear && [metalGear.rom, metalGear.rom], []],
]) {
    test(`equivalence with mgba_gb_link: ${name}, 3600 frames`, { skip: !haveArtifact || !old || !games }, async () => {
        assert.equal(sha(readFileSync(path.join(old, 'mgba_gb_link_libretro.wasm'))), OLD_WASM_SHA256);
        const recore = await recoreGb(games, { localSeat: 1, srams });
        const before = await gbLinkOld(old, { localSeat: 1, games, srams, rtcEpochMs: RTC_EPOCH_MS });
        for (let step = 0; step < 12; step += 1) {
            const sounds = [createHash('sha256'), createHash('sha256')];
            play(recore, 300, RUN_VIDEO | RUN_AUDIO, sounds[0]);
            play(before, 300, RUN_VIDEO | RUN_AUDIO, sounds[1]);
            const at = recore.frameNumber();
            assert.deepEqual(seatHashes(recore), [before.seatHash(0, SEED), before.seatHash(1, SEED)], `consoles at frame ${at}`);
            assert.equal(sounds[0].digest('hex'), sounds[1].digest('hex'), `the local seat's sound, frames ${at - 300}-${at}`);
        }
        assert.ok(recore.localFrame(1).every((pixel, i) => pixel === before.localFrame()[i]), 'the local picture');
        const saved = recore.call('recore_ext_link_save_data', 1);
        const size = recore.call('recore_ext_link_save_size', 1);
        assert.equal(sha(recore.module.HEAPU8.slice(saved, saved + size)), sha(before.save(1)), 'the battery save');
        recore.close();
        before.close();
    });
}
