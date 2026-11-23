/*
 * A generated Mega Drive / Genesis test cartridge (no commercial content), assembled here from
 * 68000 instructions. The program:
 * - restores a frame counter from battery SRAM byte 0, like a game loading its save;
 * - shows a solid backdrop in GENESIS_TEST_COLOR (display on, every tile transparent);
 * - plays a steady tone on PSG channel 0 (about 440 Hz, full volume);
 * - every frame (at the start of vblank): counts in SRAM byte 0, copies the pad's C and B
 *   buttons to SRAM byte 1 (bit 0 = C, which is the RetroPad A button; bit 1 = B) and copies work
 *   RAM bytes $FF0000 and $FF0001 (cheat targets) to SRAM bytes 2 and 3.
 * The header declares 64 KiB of battery SRAM at $200000-$20FFFF ("RA", backup, byte-wide), so
 * the emulator core gives it SRAM, and the region "JUE" makes it an NTSC (60 Hz) console.
 */
export const GENESIS_TEST_COLOR = 0x0e82; // CRAM 0000BBB0GGG0RRR0: blue 7, green 4, red 1

const VDP_DATA = 0xc00000;
const VDP_CONTROL = 0xc00004;
const PSG = 0xc00011;
const PAD1_DATA = 0xa10003;
const PAD1_CONTROL = 0xa10009;
const SRAM = 0x200000;
const WORK_RAM = 0xff0000;

const SIZE = { b: 1, w: 3, l: 2 }; // MOVE size field

/** Effective addresses: mode, register and extension words. */
export const D = (n) => ({ mode: 0, reg: n, ext: [] });
export const A = (n) => ({ mode: 1, reg: n, ext: [] });
export const ind = (n) => ({ mode: 2, reg: n, ext: [] });
export const disp = (n, offset) => ({ mode: 5, reg: n, ext: [offset & 0xffff] });
export const abs = (address) => ({ mode: 7, reg: 1, ext: [(address >>> 16) & 0xffff, address & 0xffff] });
export const imm = (value, size) => ({
    mode: 7,
    reg: 4,
    ext: size === 'l' ? [(value >>> 16) & 0xffff, value & 0xffff] : [value & (size === 'b' ? 0xff : 0xffff)],
});

export function assemble(build) {
    const words = [];
    const labels = {};
    const fixups = [];
    const at = () => words.length * 2;
    const emit = (...values) => values.forEach((value) => words.push(value & 0xffff));
    const branch = (condition, name) => {
        fixups.push({ index: words.length + 1, from: at() + 2, name });
        emit(0x6000 | (condition << 8), 0);
    };
    const asm = {
        label: (name) => (labels[name] = at()),
        /** MOVE.size src, dst (MOVEA when dst is an address register) */
        move: (size, src, dst) =>
            emit((SIZE[size] << 12) | (dst.reg << 9) | (dst.mode << 6) | (src.mode << 3) | src.reg, ...src.ext, ...dst.ext),
        /** MOVE.W #value, SR */
        moveToSr: (value) => emit(0x46fc, value),
        /** ANDI.B #value, Dn */
        andiB: (value, n) => emit(0x0200 | n, value & 0xff),
        /** NOT.B Dn */
        notB: (n) => emit(0x4600 | n),
        /** LSR.B #count, Dn (1-8) */
        lsrB: (count, n) => emit(0xe008 | ((count & 7) << 9) | n),
        /** OR.B Ds, Dd */
        orB: (source, destination) => emit(0x8000 | (destination << 9) | source),
        /** ADDQ.B #value, Dn (1-8) */
        addqB: (value, n) => emit(0x5000 | ((value & 7) << 9) | n),
        /** BTST #bit, Dn */
        btst: (bit, n) => emit(0x0800 | n, bit),
        bra: (name) => branch(0x0, name),
        bne: (name) => branch(0x6, name),
        beq: (name) => branch(0x7, name),
    };
    build(asm);
    for (const { index, from, name } of fixups) {
        if (labels[name] === undefined) throw new Error(`unknown label ${name}`);
        words[index] = (labels[name] - from) & 0xffff;
    }
    return words;
}

function program() {
    return assemble((a) => {
        a.moveToSr(0x2700); // supervisor, interrupts off
        // TMSS: consoles with a version above 0 need "SEGA" at $A14000 before the VDP works
        a.move('b', abs(0xa10001), D(0));
        a.andiB(0x0f, 0);
        a.beq('tmssDone');
        a.move('l', imm(0x53454741, 'l'), abs(0xa14000));
        a.label('tmssDone');
        a.move('l', imm(VDP_CONTROL, 'l'), A(0));
        a.move('l', imm(VDP_DATA, 'l'), A(1));
        // VDP: mode 5 with the display on, planes at $C000/$E000, 40 cells wide, backdrop colour 0
        for (const register of [0x8004, 0x8144, 0x8230, 0x8407, 0x8c81, 0x8f02, 0x8700]) {
            a.move('w', imm(register, 'w'), ind(0));
        }
        a.move('l', imm(0xc0000000, 'l'), ind(0)); // CRAM write at 0
        a.move('w', imm(GENESIS_TEST_COLOR, 'w'), ind(1));
        // PSG: channel 0 at divider 254 (3579545 / 32 / 254 = 440 Hz), full volume; others silent
        a.move('l', imm(PSG, 'l'), A(2));
        for (const value of [0x8e, 0x0f, 0x90, 0xbf, 0xdf, 0xff]) a.move('b', imm(value, 'b'), ind(2));
        // the saved frame counter
        a.move('l', imm(SRAM, 'l'), A(3));
        a.move('b', ind(3), D(6));
        a.move('l', imm(WORK_RAM, 'l'), A(4));
        // pad 1: TH as an output, held high (the data port then reads Up Down Left Right B C)
        a.move('l', imm(PAD1_DATA, 'l'), A(5));
        a.move('b', imm(0x40, 'b'), abs(PAD1_CONTROL));
        a.move('b', imm(0x40, 'b'), ind(5));
        a.label('frame');
        // wait for the end of the current vblank, then for the next one to start
        a.label('waitActive');
        a.move('w', ind(0), D(0));
        a.btst(3, 0);
        a.bne('waitActive');
        a.label('waitVblank');
        a.move('w', ind(0), D(0));
        a.btst(3, 0);
        a.beq('waitVblank');
        // count the frame into SRAM byte 0
        a.addqB(1, 6);
        a.move('b', D(6), ind(3));
        // C into bit 0 and B into bit 1 of SRAM byte 1 (data bits 5 and 4, active low)
        a.move('b', ind(5), D(0));
        a.notB(0);
        a.move('b', D(0), D(1));
        a.lsrB(5, 0);
        a.andiB(0x01, 0);
        a.lsrB(3, 1);
        a.andiB(0x02, 1);
        a.orB(1, 0);
        a.move('b', D(0), disp(3, 1));
        // work RAM $FF0000 and $FF0001 into SRAM bytes 2 and 3, so cheats that write memory show up
        a.move('b', ind(4), disp(3, 2));
        a.move('b', disp(4, 1), disp(3, 3));
        a.bra('frame');
    });
}

export function ascii(rom, offset, length, text) {
    const padded = text.padEnd(length, ' ');
    for (let i = 0; i < length; i += 1) rom[offset + i] = padded.charCodeAt(i);
}

export function genesisTestRom() {
    const rom = new Uint8Array(128 * 1024);
    const view = new DataView(rom.buffer);
    view.setUint32(0x000, 0x00fffe00); // initial stack pointer
    view.setUint32(0x004, 0x00000200); // reset vector
    ascii(rom, 0x100, 16, 'SEGA MEGA DRIVE');
    ascii(rom, 0x110, 16, '(C)RCRE 2026.NOV');
    ascii(rom, 0x120, 48, 'RECORE TEST');
    ascii(rom, 0x150, 48, 'RECORE TEST');
    ascii(rom, 0x180, 14, 'GM RCTE0001-00');
    ascii(rom, 0x190, 16, 'J');
    view.setUint32(0x1a0, 0x00000000);
    view.setUint32(0x1a4, rom.length - 1);
    view.setUint32(0x1a8, 0x00ff0000);
    view.setUint32(0x1ac, 0x00ffffff);
    // external RAM: "RA", backup RAM on both byte lanes, SRAM, $200000-$20FFFF
    rom[0x1b0] = 0x52;
    rom[0x1b1] = 0x41;
    rom[0x1b2] = 0xe0;
    rom[0x1b3] = 0x20;
    view.setUint32(0x1b4, SRAM);
    view.setUint32(0x1b8, SRAM + 0xffff);
    ascii(rom, 0x1bc, 12, '');
    ascii(rom, 0x1c8, 40, '');
    ascii(rom, 0x1f0, 16, 'JUE');
    program().forEach((word, index) => view.setUint16(0x200 + index * 2, word));
    let checksum = 0;
    for (let i = 0x200; i < rom.length; i += 2) checksum = (checksum + view.getUint16(i)) & 0xffff;
    view.setUint16(0x18e, checksum);
    return rom;
}

/*
 * Master System and Game Gear run on the same emulator core, which picks the console from the file
 * extension (.sms, .gg). This 8-bit cartridge (Z80) shows a solid light-blue picture
 * (SMS_TEST_COLOR or GAME_GEAR_TEST_COLOR), plays a steady PSG tone and counts frames in work RAM
 * byte $C000.
 */
export const SMS_TEST_COLOR = 0x38; // blue 3, green 2, red 0
export const GAME_GEAR_TEST_COLOR = 0x0e82; // blue 14, green 8, red 2

export function segaEightBitTestRom(console = 'sms') {
    const rom = new Uint8Array(32 * 1024);
    const code = [];
    const out = (port, value) => code.push(0x3e, value & 0xff, 0xd3, port); // LD A,n; OUT (n),A
    code.push(0xf3); // DI
    code.push(0x31, 0xf0, 0xdf); // LD SP,$DFF0
    // VDP registers (control port $BF): mode 4, display on, border from sprite palette entry 0
    for (const [register, value] of [
        [0, 0x04],
        [1, 0xc0],
        [7, 0xf0],
    ]) {
        out(0xbf, value);
        out(0xbf, 0x80 | register);
    }
    // the colour in background palette entry 0 (every tile pixel, mode 4 has no transparent
    // background) and sprite palette entry 0 (the border); SMS: one byte per entry, Game Gear: two
    for (const entry of [0, 16]) {
        if (console === 'gg') {
            out(0xbf, entry * 2);
            out(0xbf, 0xc0);
            out(0xbe, GAME_GEAR_TEST_COLOR & 0xff);
            out(0xbe, GAME_GEAR_TEST_COLOR >> 8);
        } else {
            out(0xbf, entry);
            out(0xbf, 0xc0);
            out(0xbe, SMS_TEST_COLOR);
        }
    }
    // PSG (port $7F): channel 0 at divider 254, full volume; the others silent
    for (const value of [0x8e, 0x0f, 0x90, 0xbf, 0xdf, 0xff]) out(0x7f, value);
    // frame loop: wait for line 192 (V counter, port $7E), count the frame into $C000, wait for it to pass
    const loop = code.length;
    code.push(0xdb, 0x7e, 0xfe, 0xc0, 0x20, 0xfa); // IN A,($7E); CP 192; JR NZ,-6
    code.push(0x21, 0x00, 0xc0, 0x34); // LD HL,$C000; INC (HL)
    code.push(0xdb, 0x7e, 0xfe, 0xc0, 0x28, 0xfa); // IN A,($7E); CP 192; JR Z,-6
    const back = loop - (code.length + 2);
    code.push(0x18, back & 0xff); // JR loop
    rom.set(code, 0);
    // "TMR SEGA" header (checked by the Master System BIOS, harmless without one)
    for (const [i, c] of [...'TMR SEGA'].entries()) rom[0x7ff0 + i] = c.charCodeAt(0);
    rom[0x7fff] = console === 'gg' ? 0x6c : 0x4c; // region (GG export / SMS export), 32 KiB
    return rom;
}
