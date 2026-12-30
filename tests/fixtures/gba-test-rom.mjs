/*
 * A generated GBA test cartridge (no commercial content), assembled here from ARM instructions.
 * The program:
 * - restores a frame counter from battery SRAM byte 0, like a game loading its save;
 * - shows a solid light-blue picture (mode 3 bitmap, colour GBA_TEST_COLOR);
 * - plays a steady square wave on sound channel 1;
 * - every frame (at VCOUNT 160): counts in SRAM byte 0, copies the A button to SRAM byte 1 and
 *   copies work RAM byte 0x02000000 (a cheat target) to SRAM byte 2.
 * The "SRAM_V113" tag makes the emulator core give it 32 KiB of battery SRAM.
 */
export const GBA_TEST_COLOR = 0x7e88; // BGR555: red 8, green 20, blue 31

const COND_AL = 0xe;
const COND_NE = 0x1;
const COND_EQ = 0x0;

/** A data-processing immediate (rotated 8-bit) for value, or null if it has none. */
function rotatedImmediate(value) {
    for (let rotate = 0; rotate < 16; rotate += 1) {
        const imm = ((value << (rotate * 2)) | (value >>> (32 - rotate * 2))) >>> 0;
        if (imm <= 0xff) return (rotate << 8) | imm;
    }
    return null;
}

export function assemble(build) {
    const words = [];
    const labels = {};
    const fixups = [];
    const literals = [];
    const at = () => words.length * 4;
    const emit = (word) => words.push(word >>> 0);
    const dp = (cond, opcode, s, rn, rd, operand) => emit((cond << 28) | (1 << 25) | (opcode << 21) | (s << 20) | (rn << 16) | (rd << 12) | operand);
    const imm = (value) => {
        const encoded = rotatedImmediate(value >>> 0);
        if (encoded === null) throw new Error(`no ARM immediate for ${value}`);
        return encoded;
    };
    const asm = {
        label: (name) => (labels[name] = at()),
        mov: (rd, value) => dp(COND_AL, 0xd, 0, 0, rd, imm(value)),
        add: (rd, rn, value) => dp(COND_AL, 0x4, 0, rn, rd, imm(value)),
        subs: (rd, rn, value) => dp(COND_AL, 0x2, 1, rn, rd, imm(value)),
        and: (rd, rn, value) => dp(COND_AL, 0x0, 0, rn, rd, imm(value)),
        eor: (rd, rn, value) => dp(COND_AL, 0x1, 0, rn, rd, imm(value)),
        cmp: (rn, value) => dp(COND_AL, 0xa, 1, rn, 0, imm(value)),
        /** LDR rd, =value (from a literal pool after the code) */
        ldrConst: (rd, value) => {
            literals.push({ index: words.length, value: value >>> 0 });
            emit((COND_AL << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (1 << 20) | (15 << 16) | (rd << 12));
        },
        tst: (rn, value) => dp(COND_AL, 0x8, 1, rn, 0, imm(value)),
        orr: (rd, rn, value) => dp(COND_AL, 0xc, 0, rn, rd, imm(value)),
        /** ADD/ORR/CMP with a register operand, ORR and ADD with an optional left shift of rm */
        addReg: (rd, rn, rm, shift = 0) => emit((COND_AL << 28) | (0x4 << 21) | (rn << 16) | (rd << 12) | (shift << 7) | rm),
        orrReg: (rd, rn, rm, shift = 0) => emit((COND_AL << 28) | (0xc << 21) | (rn << 16) | (rd << 12) | (shift << 7) | rm),
        cmpReg: (rn, rm) => emit((COND_AL << 28) | (0xa << 21) | (1 << 20) | (rn << 16) | rm),
        /** MOV rd, rm, LSR #shift */
        lsr: (rd, rm, shift) => emit((COND_AL << 28) | (0xd << 21) | (rd << 12) | (shift << 7) | (1 << 5) | rm),
        str: (rd, rn, offset) => emit((COND_AL << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (rn << 16) | (rd << 12) | offset),
        ldr: (rd, rn, offset) => emit((COND_AL << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (1 << 20) | (rn << 16) | (rd << 12) | offset),
        /** STMIA/LDMIA rn, {registers} (no writeback) */
        stm: (rn, registers) => emit((COND_AL << 28) | (0b100 << 25) | (1 << 23) | (rn << 16) | registers.reduce((mask, r) => mask | (1 << r), 0)),
        /** STR rd, [rn], #4 */
        strPost4: (rd, rn) => emit((COND_AL << 28) | (1 << 26) | (1 << 23) | (rn << 16) | (rd << 12) | 4),
        /** STRB/LDRB rd, [rn, #offset] */
        strb: (rd, rn, offset) => emit((COND_AL << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (1 << 22) | (rn << 16) | (rd << 12) | offset),
        ldrb: (rd, rn, offset) => emit((COND_AL << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (1 << 22) | (1 << 20) | (rn << 16) | (rd << 12) | offset),
        /** STRH/LDRH rd, [rn, #offset] */
        strh: (rd, rn, offset) =>
            emit((COND_AL << 28) | (1 << 24) | (1 << 23) | (1 << 22) | (rn << 16) | (rd << 12) | ((offset >> 4) << 8) | 0xb0 | (offset & 0xf)),
        ldrh: (rd, rn, offset) =>
            emit((COND_AL << 28) | (1 << 24) | (1 << 23) | (1 << 22) | (1 << 20) | (rn << 16) | (rd << 12) | ((offset >> 4) << 8) | 0xb0 | (offset & 0xf)),
        b: (name, cond = COND_AL) => {
            fixups.push({ index: words.length, name });
            emit((cond << 28) | (0b101 << 25));
        },
        bne: (name) => asm.b(name, COND_NE),
        beq: (name) => asm.b(name, COND_EQ),
    };
    build(asm);
    for (const { index, name } of fixups) {
        const offset = (labels[name] - (index * 4 + 8)) >> 2;
        words[index] = (words[index] | (offset & 0xffffff)) >>> 0;
    }
    for (const { index, value } of literals) {
        const literalIndex = words.length;
        words.push(value);
        words[index] = (words[index] | (literalIndex * 4 - (index * 4 + 8))) >>> 0;
    }
    return words;
}

const IO = 0x04000000;
const SRAM = 0x0e000000;

function program() {
    return assemble((a) => {
        // r0 = IO base, r5 = SRAM, r6 = frame counter
        a.mov(0, IO);
        a.mov(5, SRAM);
        a.ldrb(6, 5, 0); // the saved counter
        // display: mode 3, BG2 on
        a.ldrConst(1, 0x0403);
        a.strh(1, 0, 0x00);
        // fill VRAM with the colour, two pixels per word
        a.mov(2, 0x06000000);
        a.ldrConst(3, (GBA_TEST_COLOR << 16) | GBA_TEST_COLOR);
        a.ldrConst(4, (240 * 160) / 2);
        a.label('fill');
        a.strPost4(3, 2);
        a.subs(4, 4, 1);
        a.bne('fill');
        // sound: master on, PSG at full volume, channel 1 left and right, steady square wave
        a.mov(1, 0x80);
        a.strh(1, 0, 0x84); // SOUNDCNT_X
        a.ldrConst(1, 0x1177);
        a.strh(1, 0, 0x80); // SOUNDCNT_L: volume 7, channel 1 on both sides
        a.mov(1, 0x02);
        a.strh(1, 0, 0x82); // SOUNDCNT_H: PSG 100%
        a.mov(1, 0);
        a.strh(1, 0, 0x60); // SOUND1CNT_L: no sweep
        a.ldrConst(1, 0xf080);
        a.strh(1, 0, 0x62); // SOUND1CNT_H: volume 15, 50% duty
        a.ldrConst(1, 0x8000 | 1750);
        a.strh(1, 0, 0x64); // SOUND1CNT_X: start, about 440 Hz, no length
        a.label('frame');
        // wait for VCOUNT 160 (start of vblank)
        a.label('waitVblank');
        a.ldrh(1, 0, 0x06);
        a.cmp(1, 160);
        a.bne('waitVblank');
        // count the frame into SRAM byte 0
        a.add(6, 6, 1);
        a.and(6, 6, 0xff);
        a.strb(6, 5, 0);
        // A button (KEYINPUT bit 0, active low) into SRAM byte 1
        a.ldrConst(2, IO + 0x130);
        a.ldrh(1, 2, 0);
        a.and(1, 1, 1);
        a.eor(1, 1, 1);
        a.strb(1, 5, 1);
        // work RAM byte 0 into SRAM byte 2, so cheats that write memory show up in the save
        a.mov(2, 0x02000000);
        a.ldrb(1, 2, 0);
        a.strb(1, 5, 2);
        // wait for the line to change before the next frame
        a.label('waitLine');
        a.ldrh(1, 0, 0x06);
        a.cmp(1, 160);
        a.beq('waitLine');
        a.b('frame');
    });
}

/** A 256 KiB cartridge image with a valid header around an assembled program (entered at 0x08000100). */
export function cartridge(words, title = 'RECORE TEST') {
    const rom = new Uint8Array(256 * 1024);
    const view = new DataView(rom.buffer);
    // entry: branch over the 192-byte header to 0x08000100
    view.setUint32(0, ((COND_AL << 28) | (0b101 << 25) | ((0x100 - 8) >> 2)) >>> 0, true);
    for (let i = 0; i < title.length; i += 1) rom[0xa0 + i] = title.charCodeAt(i);
    for (const [i, c] of [...'RCTE01'].entries()) rom[0xac + i] = c.charCodeAt(0);
    rom[0xb2] = 0x96; // fixed value
    let check = 0;
    for (let i = 0xa0; i <= 0xbc; i += 1) check = (check - rom[i]) & 0xff;
    rom[0xbd] = (check - 0x19) & 0xff; // header complement
    words.forEach((word, index) => view.setUint32(0x100 + index * 4, word, true));
    const tag = 'SRAM_V113';
    for (let i = 0; i < tag.length; i += 1) rom[0x1000 + i] = tag.charCodeAt(i);
    return rom;
}

export function gbaTestRom() {
    return cartridge(program());
}
