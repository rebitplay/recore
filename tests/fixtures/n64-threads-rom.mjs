/*
 * A generated N64 cartridge with two threads that share a function (no commercial content). The function checks its
 * divisor as N64 compilers do: branch over a BREAK to the next instruction. Thread A calls it with 0 (at once after
 * 2000 good calls, or with `waits` once the word THREADS.go is set) and stays stopped, as an operating system leaves a
 * crashed thread. Thread B then calls the same function for ever, with the timer interrupting it anywhere, so also
 * right after the BREAK, where a repaired thread A would go on.
 */
/** RDRAM words. */
export const THREADS = { boots: 0x400, a: 0x404, exceptions: 0x408, aWentOn: 0x414, b: 0x418, go: 0x430 };
const [T0, T1, T2, T3, A0, S0, S1, K0, K1, SP, RA] = [8, 9, 10, 11, 4, 16, 17, 26, 27, 29, 31];
const i = (op, rs, rt, v) => ((op << 26) | (rs << 21) | (rt << 16) | (v & 0xffff)) >>> 0;
const lui = (rt, v) => i(15, 0, rt, v);
const li = (rt, v) => [lui(rt, v >>> 16), i(13, rt, rt, v)];
const lw = (rt, o, rs) => i(35, rs, rt, o);
const sw = (rt, o, rs) => i(43, rs, rt, o);
const addiu = (rt, rs, v) => i(9, rs, rt, v);
const addu = (rd, rs, rt) => ((rs << 21) | (rt << 16) | (rd << 11) | 0x21) >>> 0;
const mfc0 = (rt, rd) => (0x40000000 | (rt << 16) | (rd << 11)) >>> 0;
const mtc0 = (rt, rd) => (0x40800000 | (rt << 16) | (rd << 11)) >>> 0;
const jal = (address) => (0x0c000000 | ((address & 0x0fffffff) >>> 2)) >>> 0;
const jr = (rs) => ((rs << 21) | 8) >>> 0;
const [NOP, ERET, BREAK] = [0, 0x42000018, 0x1cd];
/** Branches name a label; a string is a label. */
const beq = (rs, rt, to) => (at, k) => i(4, rs, rt, at[to] - k - 1);
const bne = (rs, rt, to) => (at, k) => i(5, rs, rt, at[to] - k - 1);
function assemble(...list) {
    const at = {};
    const out = [];
    for (const item of list.flat(Infinity)) typeof item === 'string' ? (at[item] = out.length) : out.push(item);
    return out.map((item, k) => (typeof item === 'function' ? item(at, k) : item));
}
const count = (offset, base = T0, value = T1) => [lui(base, 0xa000), lw(value, offset, base), addiu(value, value, 1), sw(value, offset, base)];

/** `work`: how long B waits between calls. `ownCode`: B has its own copy of the function. `sameStack`: B has A's stack pointer. */
export function n64ThreadsRom({ work = 100, ownCode = false, sameStack = false, waits = false } = {}) {
    const PERIOD = 97003;
    const [DIVIDE, COPY, A, B] = [0x80002000, 0x80002100, 0x80003000, 0x80004000];
    const divide = assemble(bne(A0, 0, 'fine'), NOP, BREAK, 'fine', jr(RA), NOP);
    const handler = assemble(
        mfc0(K0, 13), i(12, K0, K1, 0x7c), bne(K1, 0, 'fault'), NOP,
        mfc0(K0, 11), li(K1, PERIOD), addu(K0, K0, K1), mtc0(K0, 11), ERET, NOP,
        'fault', count(THREADS.exceptions, K0, K1), li(SP, sameStack ? 0xa0a0 : 0xb0b0), li(K0, B), mtc0(K0, 14), ERET, NOP,
    );
    const a = assemble(
        li(SP, 0xa0a0), mfc0(T0, 9), li(T1, PERIOD), addu(T0, T0, T1), mtc0(T0, 11), li(T0, 0x34008001), mtc0(T0, 12), li(S0, 2000),
        'good', count(THREADS.a), jal(DIVIDE), addiu(A0, 0, 1), addiu(S0, S0, -1), bne(S0, 0, 'good'), NOP,
        waits ? [addiu(S0, 0, 1), lui(T0, 0xa000), lw(T1, THREADS.go, T0), beq(T1, 0, 'good'), NOP] : [],
        jal(DIVIDE), addiu(A0, 0, 0), 'on', count(THREADS.aWentOn), beq(0, 0, 'on'), NOP,
    );
    const b = assemble(
        'again', count(THREADS.b), jal(ownCode ? COPY : DIVIDE), addiu(A0, 0, 1),
        li(S1, work), 'wait', addiu(S1, S1, -1), bne(S1, 0, 'wait'), NOP, beq(0, 0, 'again'), NOP,
    );
    const rom = new Uint8Array(1 << 20);
    const view = new DataView(rom.buffer);
    [0x80371240, 0x0000000f, 0x80000400].forEach((word, k) => view.setUint32(k * 4, word));
    rom.set(new TextEncoder().encode('REBIT THREADS TEST  '), 0x20);
    rom[0x3e] = 0x45;
    let from = 0x2000;
    const boot = [count(THREADS.boots), sw(0, THREADS.go, T0)];
    for (const [to, words] of [[0x80000180, handler], [DIVIDE, divide], [COPY, divide], [A, a], [B, b]]) {
        words.forEach((word, k) => view.setUint32(from + k * 4, word));
        boot.push(li(T1, 0xb0000000 + from), li(T2, to), li(T0, words.length), `copy${to}`, lw(T3, 0, T1), sw(T3, 0, T2), addiu(T1, T1, 4), addiu(T0, T0, -1), bne(T0, 0, `copy${to}`), addiu(T2, T2, 4));
        from += words.length * 4;
    }
    assemble(boot, li(T1, A), jr(T1), NOP).forEach((word, k) => view.setUint32(0x40 + k * 4, word));
    return rom;
}
