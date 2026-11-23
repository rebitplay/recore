/*
 * A generated Sega 32X test cartridge (no commercial content). The emulator core boots it without
 * the 32X BIOS: its built-in boot reads the header at $3C0 like the real BIOS does.
 *
 * The 68000 (Mega Drive side):
 * - shows a solid Mega Drive backdrop in GENESIS_TEST_COLOR and plays a steady PSG tone;
 * - turns the 32X on, gives the SH-2s the 32X VDP and releases them from reset (one write of $8003
 *   to $A15100: FM, nRES, ADEN);
 * - every frame (at the start of vblank): counts in work RAM byte $FF0000, copies the pad's C and B
 *   buttons to $FF0001 (bit 0 = C, the RetroPad A button; bit 1 = B) and copies the master SH-2's
 *   counter (COMM word $A15128) to $FF0002 (word).
 *
 * The master SH-2 sets the 32X VDP to packed-pixel mode, sets palette entry 1 to SEGA32X_TEST_COLOR,
 * points every framebuffer line at one row of colour-1 pixels, flips to that framebuffer and then
 * counts forever into COMM word $20004028. The slave SH-2 loops.
 */
import { abs, assemble, ascii, D, disp, GENESIS_TEST_COLOR, imm, ind, A } from './genesis-test-rom.mjs';

export { GENESIS_TEST_COLOR };
/** 32X palette colour (BGR555): red 31, green 8, blue 4. */
export const SEGA32X_TEST_COLOR = 31 | (8 << 5) | (4 << 10);
export const SEGA32X_TEST_RAM = { frames: 0, buttons: 1, sh2Counter: 2 };

const VDP_DATA = 0xc00000;
const VDP_CONTROL = 0xc00004;
const PSG = 0xc00011;
const PAD1_DATA = 0xa10003;
const PAD1_CONTROL = 0xa10009;
const ADAPTER = 0xa15100;
const COMM_SH2_COUNTER = 0xa15128;
const WORK_RAM = 0xff0000;
const SRAM = 0x200000;

const MASTER_ENTRY = 0x1000; // ROM offsets of the SH-2 programs (SH-2 address $22000000 + offset)
const SLAVE_ENTRY = 0x1100;

function program68k() {
    return assemble((a) => {
        a.moveToSr(0x2700);
        a.move('b', abs(0xa10001), D(0));
        a.andiB(0x0f, 0);
        a.beq('tmssDone');
        a.move('l', imm(0x53454741, 'l'), abs(0xa14000));
        a.label('tmssDone');
        a.move('l', imm(VDP_CONTROL, 'l'), A(0));
        a.move('l', imm(VDP_DATA, 'l'), A(1));
        for (const register of [0x8004, 0x8144, 0x8230, 0x8407, 0x8c81, 0x8f02, 0x8700]) {
            a.move('w', imm(register, 'w'), ind(0));
        }
        a.move('l', imm(0xc0000000, 'l'), ind(0));
        a.move('w', imm(GENESIS_TEST_COLOR, 'w'), ind(1));
        a.move('l', imm(PSG, 'l'), A(2));
        for (const value of [0x8e, 0x0f, 0x90, 0xbf, 0xdf, 0xff]) a.move('b', imm(value, 'b'), ind(2));
        // the 32X: adapter on, SH-2s own its VDP, SH-2s out of reset
        a.move('w', imm(0x8003, 'w'), abs(ADAPTER));
        a.move('l', imm(WORK_RAM, 'l'), A(4));
        a.move('l', imm(SRAM + 1, 'l'), A(3));
        a.move('b', ind(3), D(6));
        a.move('b', D(6), disp(4, 4));
        a.move('l', imm(PAD1_DATA, 'l'), A(5));
        a.move('b', imm(0x40, 'b'), abs(PAD1_CONTROL));
        a.move('b', imm(0x40, 'b'), ind(5));
        a.label('frame');
        a.label('waitActive');
        a.move('w', ind(0), D(0));
        a.btst(3, 0);
        a.bne('waitActive');
        a.label('waitVblank');
        a.move('w', ind(0), D(0));
        a.btst(3, 0);
        a.beq('waitVblank');
        a.addqB(1, 6);
        a.move('b', D(6), ind(4));
        a.move('b', D(6), ind(3));
        a.move('b', ind(5), D(0));
        a.notB(0);
        a.move('b', D(0), D(1));
        a.lsrB(5, 0);
        a.andiB(0x01, 0);
        a.lsrB(3, 1);
        a.andiB(0x02, 1);
        a.orB(1, 0);
        a.move('b', D(0), disp(4, 1));
        a.move('w', abs(COMM_SH2_COUNTER), disp(4, 2));
        a.bra('frame');
    });
}

/** A few SH-2 instructions with labels and a literal pool (mov.l @(disp,PC),Rn). */
function assembleSh2(base, build) {
    const words = [];
    const labels = {};
    const literals = [];
    const branches = [];
    const at = () => base + words.length * 2;
    const sh2 = {
        label: (name) => (labels[name] = at()),
        /** mov.l #value, Rn through the literal pool */
        movl: (value, n) => {
            literals.push({ index: words.length, value: value >>> 0 });
            words.push(0xd000 | (n << 8));
        },
        mov: (value, n) => words.push(0xe000 | (n << 8) | (value & 0xff)),
        movwStore: (m, n) => words.push(0x2001 | (n << 8) | (m << 4)), // mov.w Rm,@Rn
        add: (value, n) => words.push(0x7000 | (n << 8) | (value & 0xff)),
        dt: (n) => words.push(0x4010 | (n << 8)),
        bf: (name) => {
            branches.push({ index: words.length, name, kind: 'bf' });
            words.push(0x8b00);
        },
        bra: (name) => {
            branches.push({ index: words.length, name, kind: 'bra' });
            words.push(0xa000);
        },
        nop: () => words.push(0x0009),
    };
    build(sh2);
    if (words.length % 2) words.push(0x0009); // literals are longword aligned
    const pool = new Map();
    for (const { value } of literals) {
        if (!pool.has(value)) {
            pool.set(value, at());
            words.push(value >>> 16, value & 0xffff);
        }
    }
    for (const { index, value } of literals) {
        const pc = base + index * 2;
        const offset = (pool.get(value) - ((pc & ~3) + 4)) / 4;
        if (offset < 0 || offset > 255) throw new Error('literal out of range');
        words[index] |= offset;
    }
    for (const { index, name, kind } of branches) {
        const offset = (labels[name] - (base + index * 2 + 4)) / 2;
        words[index] |= kind === 'bf' ? offset & 0xff : offset & 0xfff;
    }
    return words;
}

function masterSh2() {
    return assembleSh2(0x22000000 + MASTER_ENTRY, (s) => {
        s.movl(0x20004100, 1); // bitmap mode: packed pixel
        s.mov(1, 0);
        s.movwStore(0, 1);
        s.movl(0x20004202, 1); // palette entry 1
        s.movl(SEGA32X_TEST_COLOR, 0);
        s.movwStore(0, 1);
        // line table: every line starts at word $100
        s.movl(0x24000000, 1);
        s.movl(0x100, 0);
        s.movl(256, 3);
        s.label('lines');
        s.movwStore(0, 1);
        s.add(2, 1);
        s.dt(3);
        s.bf('lines');
        // one row of colour-1 pixels at word $100 (two pixels a word), longer than a line
        s.movl(0x0101, 0);
        s.movl(256, 3);
        s.label('pixels');
        s.movwStore(0, 1);
        s.add(2, 1);
        s.dt(3);
        s.bf('pixels');
        // show the framebuffer just drawn
        s.movl(0x2000410a, 1);
        s.mov(1, 0);
        s.movwStore(0, 1);
        // count forever into COMM word 4
        s.movl(0x20004028, 1);
        s.mov(0, 4);
        s.label('count');
        s.add(1, 4);
        s.movwStore(4, 1);
        s.bra('count');
        s.nop();
    });
}

export function sega32xTestRom() {
    const rom = new Uint8Array(128 * 1024);
    const view = new DataView(rom.buffer);
    view.setUint32(0x000, 0x00fffe00);
    view.setUint32(0x004, 0x00000400);
    ascii(rom, 0x100, 16, 'SEGA 32X');
    ascii(rom, 0x110, 16, '(C)RCRE 2026.NOV');
    ascii(rom, 0x120, 48, 'RECORE 32X TEST');
    ascii(rom, 0x150, 48, 'RECORE 32X TEST');
    ascii(rom, 0x180, 14, 'GM RCTE0032-00');
    ascii(rom, 0x190, 16, 'J');
    view.setUint32(0x1a0, 0x00000000);
    view.setUint32(0x1a4, rom.length - 1);
    view.setUint32(0x1a8, 0x00ff0000);
    view.setUint32(0x1ac, 0x00ffffff);
    // external RAM: "RA", backup RAM on odd bytes, SRAM, $200001-$203FFF (16 KiB window, 8 KiB of bytes)
    rom[0x1b0] = 0x52;
    rom[0x1b1] = 0x41;
    rom[0x1b2] = 0xf8;
    rom[0x1b3] = 0x20;
    view.setUint32(0x1b4, SRAM + 1);
    view.setUint32(0x1b8, SRAM + 0x3fff);
    ascii(rom, 0x1f0, 16, 'JUE');
    // 32X header read by the boot code: initial data load (none), SH-2 entry points and VBRs
    ascii(rom, 0x3c0, 16, 'MARS CHECK MODE');
    view.setUint32(0x3d4, 0);
    view.setUint32(0x3d8, 0);
    view.setUint32(0x3dc, 0);
    view.setUint32(0x3e0, 0x22000000 + MASTER_ENTRY);
    view.setUint32(0x3e4, 0x22000000 + SLAVE_ENTRY);
    view.setUint32(0x3e8, 0x06000000);
    view.setUint32(0x3ec, 0x06000400);
    program68k().forEach((word, index) => view.setUint16(0x400 + index * 2, word));
    masterSh2().forEach((word, index) => view.setUint16(MASTER_ENTRY + index * 2, word));
    view.setUint16(SLAVE_ENTRY, 0xaffe); // bra <self>
    view.setUint16(SLAVE_ENTRY + 2, 0x0009); // nop
    let checksum = 0;
    for (let i = 0x200; i < rom.length; i += 2) checksum = (checksum + view.getUint16(i)) & 0xffff;
    view.setUint16(0x18e, checksum);
    return rom;
}
