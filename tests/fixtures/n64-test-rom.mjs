/*
 * Generated N64 cartridges for the bounds of instruction fetch (no commercial content). The program is the
 * cartridge's own boot code (0x40), which the core runs from SP memory at 0xA4000040. It counts boots in
 * RDRAM (a soft reset keeps them), optionally installs an exception handler, then jumps to `target`.
 *
 * RDRAM words: 0x400 boots, 0x404 heartbeat, 0x408 exceptions, 0x40C Cause, 0x410 EPC, 0x414 returns.
 */
const BASE = 0xa0000000;
export const WORDS = { boots: 0x400, heartbeat: 0x404, exceptions: 0x408, cause: 0x40c, epc: 0x410, returns: 0x414 };
export const DONE = 0xa0000300;
export const CODE = 0xa0000500;

const [T0, T1, T2, T3, T5, K1, RA] = [8, 9, 10, 11, 13, 27, 31];
const lui = (rt, v) => (0x3c000000 | (rt << 16) | (v & 0xffff)) >>> 0;
const ori = (rt, rs, v) => (0x34000000 | (rs << 21) | (rt << 16) | (v & 0xffff)) >>> 0;
const lw = (rt, o, rs) => (0x8c000000 | (rs << 21) | (rt << 16) | o) >>> 0;
const sw = (rt, o, rs) => (0xac000000 | (rs << 21) | (rt << 16) | o) >>> 0;
const addiu = (rt, rs, v) => (0x24000000 | (rs << 21) | (rt << 16) | (v & 0xffff)) >>> 0;
const li = (rt, v) => [lui(rt, v >>> 16), ori(rt, rt, v)];
const jr = (rs) => ((rs << 21) | 8) >>> 0;
const jalr = (rs) => ((rs << 21) | (RA << 11) | 9) >>> 0;
const mfc0 = (rt, rd) => (0x40000000 | (rt << 16) | (rd << 11)) >>> 0;
const mtc0 = (rt, rd) => (0x40800000 | (rt << 16) | (rd << 11)) >>> 0;
const ERET = 0x42000018;
export const NOP = 0;
export const JR_RA = jr(RA);
/** beq $0,$0,-1: jumps to itself (an idle loop when the next word is a nop). */
export const LOOP = 0x1000ffff;
const count = (offset) => [lw(T1, offset, T0), addiu(T1, T1, 1), sw(T1, offset, T0)];

/** `tail` holds the cartridge's last words, `code` words the program puts in RDRAM at CODE first. `handler`: 'record' (then runs the heartbeat, as another thread would),
 * 'repair' (goes on after the bad instruction), 'patch' (puts a nop in its place and runs it again), 'return' (straight back to the bad address) or 'none'. */
export function n64FetchRom({ target, size = 1 << 20, tail = [], code = [], handler = 'record' }) {
    // counts forever: the CPU is alive
    const heartbeat = [lui(T0, BASE >>> 16), ...count(WORDS.heartbeat), 0x1000fffc, NOP];
    const onException = [
        lui(T0, BASE >>> 16),
        ...count(WORDS.exceptions),
        mfc0(T2, 13), sw(T2, WORDS.cause, T0),
        mfc0(T2, 14), sw(T2, WORDS.epc, T0),
        ...li(T3, DONE), mtc0(T3, 14), NOP, ERET, NOP,
    ];
    // the soft reset's own interrupt also comes here: only the jump's exception is recorded
    const interruptFirst = [mfc0(T5, 13), (0x31ad0000 | 0x7c) >>> 0, 0x15a00003, NOP, ERET, NOP];
    // a handler that takes the program on leaves its registers as they were: k1 is the system's own
    const interruptFirstK1 = [mfc0(K1, 13), (0x337b0000 | 0x7c) >>> 0, 0x17600003, NOP, ERET, NOP];
    const repair = [...interruptFirstK1, mfc0(K1, 14), addiu(K1, K1, 4), mtc0(K1, 14), NOP, ERET, NOP];
    const patch = [...interruptFirstK1, mfc0(K1, 14), sw(0, 0, K1), ERET, NOP];
    const copy = (words, address) => words.flatMap((word, i) => [...li(T2, word), sw(T2, address + i * 4, T0)]);
    const program = [
        lui(T0, BASE >>> 16),
        ...count(WORDS.boots),
        ...copy(heartbeat, 0x300),
        ...copy({ record: [...interruptFirst, ...onException], repair, patch, return: [ERET, NOP], none: [] }[handler], 0x180),
        ...copy(code, CODE - BASE),
        ...li(T3, target),
        jalr(T3), NOP,
        ...count(WORDS.returns),
        ...li(T3, DONE), jr(T3), NOP,
    ];
    if (program.length * 4 > 0xfc0) throw new Error('the program does not fit the boot code');
    const rom = new Uint8Array(size);
    const view = new DataView(rom.buffer);
    [0x80371240, 0x0000000f, 0x80000400].forEach((word, i) => view.setUint32(i * 4, word));
    rom.set(new TextEncoder().encode('REBIT FETCH TEST    '), 0x20);
    rom[0x3e] = 0x45;
    program.forEach((word, i) => view.setUint32(0x40 + i * 4, word));
    const end = size & ~3;
    tail.forEach((word, i) => view.setUint32(end - (tail.length - i) * 4, word));
    return rom;
}

/** Where the audio cartridge keeps its samples, and how many bytes the AI is told to play. */
export const AUDIO = { address: 0x2000, bytes: 0x400, left: 0x1000, right: 0xf800 };

/** Queues two buffers on the audio interface, then counts for ever: RDRAM must stay as the program wrote it. */
export function n64AudioRom() {
    const AI = 0xa4500000;
    const { address, bytes, left, right } = AUDIO;
    const program = [
        lui(T0, BASE >>> 16),
        ...li(T1, BASE + address),
        ...li(T2, ((left << 16) | right) >>> 0),
        ...li(T3, BASE + address + bytes * 2),
        sw(T2, 0, T1), addiu(T1, T1, 4), ((5 << 26) | (T1 << 21) | (T3 << 16) | 0xfffd) >>> 0, NOP, // bne
        ...li(T1, AI),
        ...li(T2, 1), sw(T2, 8, T1), // DMA on
        ...li(T2, 0x5ff), sw(T2, 0x10, T1), ...li(T2, 15), sw(T2, 0x14, T1), // about 32 kHz, 16 bits
        ...li(T2, address), sw(T2, 0, T1), ...li(T2, bytes), sw(T2, 4, T1), // played at once
        ...li(T2, address + bytes), sw(T2, 0, T1), ...li(T2, bytes), sw(T2, 4, T1), // queued behind it
        ...count(WORDS.heartbeat), 0x1000fffc, NOP,
    ];
    const rom = new Uint8Array(1 << 20);
    const view = new DataView(rom.buffer);
    [0x80371240, 0x0000000f, 0x80000400].forEach((word, i) => view.setUint32(i * 4, word));
    rom.set(new TextEncoder().encode('REBIT AUDIO TEST    '), 0x20);
    rom[0x3e] = 0x45;
    program.forEach((word, i) => view.setUint32(0x40 + i * 4, word));
    return rom;
}
