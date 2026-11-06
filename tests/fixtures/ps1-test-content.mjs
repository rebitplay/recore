/*
 * A generated PlayStation test program and disc, so the pcsx_rearmed artifact is tested without
 * commercial content or a BIOS. The program runs on pcsx_rearmed's HLE BIOS (no BIOS files in
 * /system) and, at 0x80100000 in RAM (RETRO_MEMORY_SYSTEM_RAM offset 0x100000), reports:
 *
 *   +0x00 'RCOR' once it runs           +0x04 its disc id (0 for the bare EXE)
 *   +0x08 memory card: 1 = it read its save file "bu00:RECORETEST", 2 = it created it, 3 = real
 *         BIOS (card not used)
 *   +0x0c a loop counter                +0x10 the pad's buttons (active low, from the BIOS pad driver)
 *   +0x20 the 128 bytes it read from its save file
 *
 * It fills the screen (320x240, 15-bit) blue (green for disc 0xb2), or red while Cross is held, and plays a square wave
 * on SPU voice 0. Its save file holds "REBIT-PS1-CARD", the disc id and a pattern.
 *
 * ps1TestExe() is a PS-X EXE; ps1TestDisc() is a raw MODE2/2352 image (.bin) with an ISO 9660 file
 * system holding SYSTEM.CNF and PSX.EXE, which the HLE BIOS boots like a game disc.
 */

export const PS1_MARKER_BASE = 0x100000;
export const PS1_MARKER = { magic: 0x00, disc: 0x04, card: 0x08, counter: 0x0c, buttons: 0x10, cardData: 0x20 };
export const PS1_MAGIC = 0x524f4352; // 'RCOR'
export const PS1_COLOR_IDLE = [0x20, 0x80, 0xf0];
export const PS1_COLOR_CROSS = [0xf0, 0x40, 0x20];
/** The idle colour tells discs apart on screen: disc 0xb2 is green, everything else blue. */
export function ps1IdleColor(discId = 0) {
    return discId === 0xb2 ? [0x30, 0xd0, 0x40] : PS1_COLOR_IDLE;
}
export const PS1_CARD_FILE = 'RECORETEST';
export const PS1_CARD_TEXT = 'REBIT-PS1-CARD';

const LOAD_ADDRESS = 0x80010000;

const REG = {
    zero: 0, at: 1, v0: 2, v1: 3, a0: 4, a1: 5, a2: 6, a3: 7,
    t0: 8, t1: 9, t2: 10, t3: 11, t4: 12, t5: 13, t6: 14, t7: 15,
    s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23,
    t8: 24, t9: 25, k0: 26, k1: 27, gp: 28, sp: 29, fp: 30, ra: 31,
};

/** Just enough of a MIPS R3000 assembler for the test program (delay slots are explicit). */
class Assembler {
    constructor(origin) {
        this.origin = origin;
        this.words = [];
        this.labels = new Map();
        this.fixups = [];
    }
    get pc() {
        return this.origin + this.words.length * 4;
    }
    label(name) {
        this.labels.set(name, this.pc);
    }
    emit(word) {
        this.words.push(word >>> 0);
    }
    r(funct, rs, rt, rd, shamt = 0) {
        this.emit((REG[rs] << 21) | (REG[rt] << 16) | (REG[rd] << 11) | (shamt << 6) | funct);
    }
    i(op, rs, rt, immediate) {
        this.emit((op << 26) | (REG[rs] << 21) | (REG[rt] << 16) | (immediate & 0xffff));
    }
    nop() {
        this.emit(0);
    }
    addu(rd, rs, rt) {
        this.r(0x21, rs, rt, rd);
    }
    jalr(rs) {
        this.r(0x09, rs, 'zero', 'ra');
    }
    addiu(rt, rs, immediate) {
        this.i(0x09, rs, rt, immediate);
    }
    andi(rt, rs, immediate) {
        this.i(0x0c, rs, rt, immediate);
    }
    ori(rt, rs, immediate) {
        this.i(0x0d, rs, rt, immediate);
    }
    lui(rt, immediate) {
        this.i(0x0f, 'zero', rt, immediate);
    }
    lw(rt, offset, base) {
        this.i(0x23, base, rt, offset);
    }
    lhu(rt, offset, base) {
        this.i(0x25, base, rt, offset);
    }
    lbu(rt, offset, base) {
        this.i(0x24, base, rt, offset);
    }
    sw(rt, offset, base) {
        this.i(0x2b, base, rt, offset);
    }
    sh(rt, offset, base) {
        this.i(0x29, base, rt, offset);
    }
    sb(rt, offset, base) {
        this.i(0x28, base, rt, offset);
    }
    branch(op, rs, rt, label) {
        this.fixups.push({ index: this.words.length, label, kind: 'branch' });
        this.i(op, rs, rt, 0);
    }
    beq(rs, rt, label) {
        this.branch(0x04, rs, rt, label);
    }
    bne(rs, rt, label) {
        this.branch(0x05, rs, rt, label);
    }
    bltz(rs, label) {
        this.fixups.push({ index: this.words.length, label, kind: 'branch' });
        this.emit((0x01 << 26) | (REG[rs] << 21));
    }
    j(label) {
        this.fixups.push({ index: this.words.length, label, kind: 'jump' });
        this.emit(0x02 << 26);
    }
    li(rt, value) {
        value >>>= 0;
        if (value <= 0xffff) {
            this.ori(rt, 'zero', value);
        } else {
            this.lui(rt, value >>> 16);
            if (value & 0xffff) this.ori(rt, rt, value & 0xffff);
        }
    }
    move(rd, rs) {
        this.addu(rd, rs, 'zero');
    }
    /** A BIOS B-table call: t1 = function, jump through 0xb0 (the delay slot sets t1). */
    bios(table, fn) {
        this.addiu('t2', 'zero', table);
        this.jalr('t2');
        this.addiu('t1', 'zero', fn);
    }
    /** Stores a 32-bit value at an absolute address (uses at). */
    store32(address, value) {
        this.lui('at', (address >>> 16) + ((address & 0x8000) ? 1 : 0));
        this.li('t8', value);
        this.sw('t8', address & 0xffff, 'at');
    }
    store16(address, value) {
        this.lui('at', (address >>> 16) + ((address & 0x8000) ? 1 : 0));
        this.li('t8', value);
        this.sh('t8', address & 0xffff, 'at');
    }
    assemble() {
        for (const fixup of this.fixups) {
            const target = this.labels.get(fixup.label);
            if (target === undefined) throw new Error(`unknown label ${fixup.label}`);
            if (fixup.kind === 'branch') {
                const offset = (target - (this.origin + fixup.index * 4 + 4)) >> 2;
                this.words[fixup.index] = (this.words[fixup.index] | (offset & 0xffff)) >>> 0;
            } else {
                this.words[fixup.index] = (this.words[fixup.index] | ((target >>> 2) & 0x3ffffff)) >>> 0;
            }
        }
        const bytes = new Uint8Array(this.words.length * 4);
        const view = new DataView(bytes.buffer);
        this.words.forEach((word, index) => view.setUint32(index * 4, word, true));
        return bytes;
    }
}

const GP0 = 0x1f801810;
const GP1 = 0x1f801814;
const SPU = 0x1f801c00;

function gp(asm, port, word) {
    asm.store32(port, word);
}

function fill(asm, [r, g, b]) {
    gp(asm, GP0, (0x02 << 24) | (b << 16) | (g << 8) | r);
    gp(asm, GP0, 0x00000000);
    gp(asm, GP0, (240 << 16) | 320);
}

/** The test program's code and data, loaded at 0x80010000. */
function program(discId) {
    const asm = new Assembler(LOAD_ADDRESS);
    // data lives after the code, at fixed offsets from the load address
    const DATA = LOAD_ADDRESS + 0x600;
    const NAME = DATA; // "bu00:RECORETEST\0"
    const CARD_OUT = DATA + 0x20; // 128 bytes written to the card
    const PAD1 = DATA + 0xa0; // 0x22 bytes
    const PAD2 = DATA + 0xd0; // 0x22 bytes
    const MARK = 0x80000000 + PS1_MARKER_BASE;

    asm.lui('s0', MARK >>> 16); // s0 = marker base
    asm.li('t0', PS1_MAGIC);
    asm.sw('t0', PS1_MARKER.magic, 's0');
    asm.li('t0', discId);
    asm.sw('t0', PS1_MARKER.disc, 's0');


    // GPU: reset, 320x240 NTSC 15-bit, display on, drawing area = whole screen
    gp(asm, GP1, 0x00000000);
    gp(asm, GP1, 0x08000001);
    gp(asm, GP1, 0x06c60260);
    gp(asm, GP1, 0x07040010);
    gp(asm, GP1, 0x05000000);
    gp(asm, GP1, 0x03000000);
    gp(asm, GP0, 0xe1000400);
    gp(asm, GP0, 0xe3000000);
    gp(asm, GP0, 0xe4000000 | (239 << 10) | 319);
    gp(asm, GP0, 0xe5000000);
    fill(asm, ps1IdleColor(discId));

    // SPU: a one-block looping ADPCM square wave at 0x1000, on voice 0
    asm.store16(0x1f801daa, 0x0000);
    asm.store16(0x1f801dac, 0x0004);
    asm.store16(0x1f801da6, 0x1000 >> 3);
    for (const half of [0x0700, 0x7777, 0x7777, 0x7777, 0x8877, 0x8888, 0x8888, 0x8888]) asm.store16(0x1f801da8, half);
    asm.store16(0x1f801daa, 0xc000);
    asm.store16(0x1f801d80, 0x3fff);
    asm.store16(0x1f801d82, 0x3fff);
    asm.store16(SPU + 0x0, 0x3fff);
    asm.store16(SPU + 0x2, 0x3fff);
    asm.store16(SPU + 0x4, 0x1000);
    asm.store16(SPU + 0x6, 0x1000 >> 3);
    asm.store16(SPU + 0x8, 0x000f);
    asm.store16(SPU + 0xa, 0x0000);
    asm.store16(SPU + 0xe, 0x1000 >> 3);
    asm.store16(0x1f801d88, 0x0001);
    asm.store16(0x1f801d8a, 0x0000);

    // memory card, on the HLE BIOS only (a real BIOS's card driver needs a full kernel boot this
    // program does not do; real games cover it): InitCARD(1), StartCARD(), _bu_init(),
    // ChangeClearPad(0), then read the save file, or create and write it. 3 = skipped (real BIOS).
    // pcsx_rearmed's HLE BIOS names itself "CEX-3000 PCSX HLE" at 0xbfc0012c.
    asm.lui('t0', 0xbfc0);
    asm.lbu('t1', 0x135, 't0');
    asm.li('t2', 0x50); // 'P'
    asm.beq('t1', 't2', 'hle_card');
    asm.nop();
    asm.li('t0', 3);
    asm.sw('t0', PS1_MARKER.card, 's0');
    asm.j('card_done');
    asm.nop();
    asm.label('hle_card');
    asm.li('a0', 1);
    asm.bios(0xb0, 0x4a);
    asm.nop();
    asm.bios(0xb0, 0x4b);
    asm.nop();
    asm.bios(0xa0, 0x55);
    asm.nop();
    asm.move('a0', 'zero');
    asm.bios(0xb0, 0x5b);
    asm.nop();
    asm.li('a0', NAME);
    asm.li('a1', 0x0001); // FREAD
    asm.bios(0xb0, 0x32);
    asm.nop();
    asm.sw('v0', 0x14, 's0');
    asm.bltz('v0', 'create');
    asm.nop();
    asm.move('s2', 'v0');
    asm.move('a0', 's2');
    asm.addiu('a1', 's0', PS1_MARKER.cardData);
    asm.li('a2', 128);
    asm.bios(0xb0, 0x34); // read
    asm.nop();
    asm.move('a0', 's2');
    asm.bios(0xb0, 0x36); // close
    asm.nop();
    asm.li('t0', 1);
    asm.sw('t0', PS1_MARKER.card, 's0');
    asm.j('card_done');
    asm.nop();
    asm.label('create');
    asm.li('a0', NAME);
    asm.li('a1', 0x10202); // FCREAT | FWRITE, one block
    asm.bios(0xb0, 0x32);
    asm.nop();
    asm.bltz('v0', 'card_done');
    asm.nop();
    asm.move('s2', 'v0');
    asm.move('a0', 's2');
    asm.li('a1', CARD_OUT);
    asm.li('a2', 128);
    asm.bios(0xb0, 0x35); // write
    asm.nop();
    asm.move('a0', 's2');
    asm.bios(0xb0, 0x36); // close
    asm.nop();
    asm.li('t0', 2);
    asm.sw('t0', PS1_MARKER.card, 's0');
    asm.label('card_done');

    // pad: InitPAD(PAD1, 0x22, PAD2, 0x22), StartPAD()
    asm.li('a0', PAD1);
    asm.li('a1', 0x22);
    asm.li('a2', PAD2);
    asm.li('a3', 0x22);
    asm.bios(0xb0, 0x12);
    asm.nop();
    asm.bios(0xb0, 0x13);
    asm.nop();

    // main loop: count, publish the buttons, repaint when they change
    asm.li('s3', PAD1);
    asm.li('s1', 0xffffffff);
    asm.label('loop');
    asm.lw('t0', PS1_MARKER.counter, 's0');
    asm.nop();
    asm.addiu('t0', 't0', 1);
    asm.sw('t0', PS1_MARKER.counter, 's0');
    asm.lhu('t1', 2, 's3');
    asm.nop();
    asm.sw('t1', PS1_MARKER.buttons, 's0');
    asm.beq('t1', 's1', 'loop');
    asm.nop();
    asm.move('s1', 't1');
    asm.andi('t2', 't1', 0x4000); // Cross, active low
    asm.bne('t2', 'zero', 'idle');
    asm.nop();
    fill(asm, PS1_COLOR_CROSS);
    asm.j('loop');
    asm.nop();
    asm.label('idle');
    fill(asm, ps1IdleColor(discId));
    asm.j('loop');
    asm.nop();

    const code = asm.assemble();
    if (code.length > 0x600) throw new Error(`test program code is ${code.length} bytes`);
    const image = new Uint8Array(0x800);
    image.set(code, 0);
    image.set(new TextEncoder().encode(`bu00:${PS1_CARD_FILE}\0`), NAME - LOAD_ADDRESS);
    const card = new Uint8Array(128);
    for (let i = 0; i < 128; i += 1) card[i] = (i * 7) ^ 0x5a;
    card.set(new TextEncoder().encode(PS1_CARD_TEXT), 0);
    card[16] = discId;
    image.set(card, CARD_OUT - LOAD_ADDRESS);
    return image;
}

/** The 128 bytes the program writes to its save file. */
export function ps1TestCardData(discId = 0) {
    return program(discId).slice(0x620, 0x620 + 128);
}

/** A PS-X EXE of the test program. */
export function ps1TestExe(discId = 0) {
    const body = program(discId);
    const exe = new Uint8Array(0x800 + body.length);
    const view = new DataView(exe.buffer);
    exe.set(new TextEncoder().encode('PS-X EXE'), 0);
    view.setUint32(0x10, LOAD_ADDRESS, true); // pc0
    view.setUint32(0x14, 0, true); // gp0
    view.setUint32(0x18, LOAD_ADDRESS, true); // t_addr
    view.setUint32(0x1c, body.length, true); // t_size
    view.setUint32(0x30, 0x801fff00, true); // s_addr
    exe.set(new TextEncoder().encode('Sony Computer Entertainment Inc. for North America area'), 0x4c);
    exe.set(body, 0x800);
    return exe;
}

/** A formatted, empty PlayStation memory card (128 KiB), as pcsx_rearmed creates it. */
export function ps1BlankCard() {
    const card = new Uint8Array(128 * 1024);
    let offset = 0;
    card[offset++] = 0x4d; // 'M'
    card[offset++] = 0x43; // 'C'
    offset += 0x7d;
    card[offset++] = 0x0e;
    for (let i = 0; i < 15; i += 1) {
        card[offset++] = 0xa0;
        offset += 0x07;
        card[offset++] = 0xff;
        card[offset++] = 0xff;
        offset += 0x75;
        card[offset++] = 0xa0;
    }
    for (let i = 0; i < 20; i += 1) {
        card.fill(0xff, offset, offset + 4);
        offset += 8;
        card[offset++] = 0xff;
        card[offset++] = 0xff;
        offset += 0x76;
    }
    return card;
}

const SECTOR = 2048;
const RAW_SECTOR = 2352;

function bothEndian32(view, offset, value) {
    view.setUint32(offset, value, true);
    view.setUint32(offset + 4, value, false);
}

function bothEndian16(view, offset, value) {
    view.setUint16(offset, value, true);
    view.setUint16(offset + 2, value, false);
}

function directoryRecord(name, extent, size, isDirectory) {
    const nameBytes = typeof name === 'string' ? new TextEncoder().encode(name) : name;
    const length = 33 + nameBytes.length + ((33 + nameBytes.length) % 2);
    const record = new Uint8Array(length);
    const view = new DataView(record.buffer);
    record[0] = length;
    bothEndian32(view, 2, extent);
    bothEndian32(view, 10, size);
    record.set([126, 1, 1, 0, 0, 0, 0], 18); // 2026-01-01
    record[25] = isDirectory ? 2 : 0;
    bothEndian16(view, 28, 1);
    record[32] = nameBytes.length;
    record.set(nameBytes, 33);
    return record;
}

/** An ISO 9660 image (2048-byte sectors) with SYSTEM.CNF and PSX.EXE. */
function iso(discId) {
    const exe = ps1TestExe(discId);
    const cnf = new TextEncoder().encode('BOOT = cdrom:\\PSX.EXE;1\r\nTCB = 4\r\nEVENT = 10\r\nSTACK = 801FFF00\r\n');
    const ROOT = 20;
    const CNF = 21;
    const EXE = 22;
    const total = 300; // a little padding after the files
    const image = new Uint8Array(total * SECTOR);
    const sector = (index) => new DataView(image.buffer, index * SECTOR, SECTOR);

    // the licence text a real BIOS looks for in the system area before it boots a disc
    image.set(new TextEncoder().encode('          Licensed  by          Sony Computer Entertainment Amer  ica '), 4 * SECTOR);

    const pvd = sector(16);
    const pvdBytes = new Uint8Array(image.buffer, 16 * SECTOR, SECTOR);
    pvdBytes[0] = 1;
    pvdBytes.set(new TextEncoder().encode('CD001'), 1);
    pvdBytes[6] = 1;
    pvdBytes.fill(0x20, 8, 72);
    pvdBytes.set(new TextEncoder().encode('PLAYSTATION'), 8);
    pvdBytes.set(new TextEncoder().encode(`RECORE_TEST_${discId.toString(16).toUpperCase()}`), 40);
    bothEndian32(pvd, 80, total);
    bothEndian16(pvd, 120, 1);
    bothEndian16(pvd, 124, 1);
    bothEndian16(pvd, 128, SECTOR);
    bothEndian32(pvd, 132, 10);
    pvd.setUint32(140, 18, true);
    pvd.setUint32(148, 19, false);
    pvdBytes.set(directoryRecord(new Uint8Array([0]), ROOT, SECTOR, true), 156);
    pvdBytes[881] = 1;

    const terminator = new Uint8Array(image.buffer, 17 * SECTOR, SECTOR);
    terminator[0] = 255;
    terminator.set(new TextEncoder().encode('CD001'), 1);
    terminator[6] = 1;

    for (const [index, littleEndian] of [[18, true], [19, false]]) {
        const table = sector(index);
        table.setUint8(0, 1);
        table.setUint32(2, ROOT, littleEndian);
        table.setUint16(6, 1, littleEndian);
    }

    const root = new Uint8Array(image.buffer, ROOT * SECTOR, SECTOR);
    let offset = 0;
    for (const record of [
        directoryRecord(new Uint8Array([0]), ROOT, SECTOR, true),
        directoryRecord(new Uint8Array([1]), ROOT, SECTOR, true),
        directoryRecord('PSX.EXE;1', EXE, exe.length, false),
        directoryRecord('SYSTEM.CNF;1', CNF, cnf.length, false),
    ]) {
        root.set(record, offset);
        offset += record.length;
    }
    image.set(cnf, CNF * SECTOR);
    image.set(exe, EXE * SECTOR);
    return { image, sectors: total };
}

const bcd = (value) => ((Math.floor(value / 10) << 4) | (value % 10)) & 0xff;

/** A raw MODE2/2352 disc image (.bin) of the test program; discId tells discs apart. */
export function ps1TestDisc(discId = 0xa1) {
    const { image, sectors } = iso(discId);
    const raw = new Uint8Array(sectors * RAW_SECTOR);
    for (let lba = 0; lba < sectors; lba += 1) {
        const base = lba * RAW_SECTOR;
        raw[base] = 0;
        raw.fill(0xff, base + 1, base + 11);
        raw[base + 11] = 0;
        const absolute = lba + 150;
        raw[base + 12] = bcd(Math.floor(absolute / (60 * 75)));
        raw[base + 13] = bcd(Math.floor(absolute / 75) % 60);
        raw[base + 14] = bcd(absolute % 75);
        raw[base + 15] = 2;
        raw.set([0, 0, 8, 0, 0, 0, 8, 0], base + 16); // form 1 data subheader
        raw.set(image.subarray(lba * SECTOR, (lba + 1) * SECTOR), base + 24);
    }
    return raw;
}

/** A cue sheet for one MODE2/2352 data track. */
export function ps1TestCue(binName) {
    return `FILE "${binName}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`;
}
