/*
 * Generated Game Boy and Game Boy Color test cartridges (no commercial content), assembled here
 * from SM83 instructions. The program:
 * - restores a frame counter from cartridge RAM byte 0, like a game loading its save;
 * - shows one solid colour: background colour 0 everywhere (DMG: BGP shade 1; GBC: background
 *   palette 0 colour 0 = GB_TEST_COLOR);
 * - plays a steady square wave on sound channel 2 (about 440 Hz);
 * - every frame (at LY 144, the start of VBlank): counts in cartridge RAM byte 0, copies the A
 *   button to byte 1 and copies work RAM byte 0xC000 (a cheat target) to byte 2;
 * - with an MBC3 timer, latches the real-time clock and copies its seconds and minutes to bytes 3
 *   and 4.
 *
 * Headers: GB = MBC1+RAM+BATTERY, GBC = MBC5+RAM+BATTERY (CGB flag 0x80), RTC = MBC3+TIMER+RAM+
 * BATTERY; 32 KiB ROM and 8 KiB of battery RAM each.
 */
export const GB_TEST_COLOR = 0x7e88; // BGR555: red 8, green 20, blue 31 (the GBA cartridge's colour)
export const GB_TEST_SHADE = 1; // DMG: BGP maps colour 0 to shade 1 (light grey)

/** The cartridge kinds: header cartridge type and whether it runs in Game Boy Color mode. */
export const GB_TEST_CARTRIDGES = {
    gb: { title: 'RECORE GB', type: 0x03, color: false, rtc: false },
    gbc: { title: 'RECORE GBC', type: 0x1b, color: true, rtc: false },
    rtc: { title: 'RECORE RTC', type: 0x10, color: false, rtc: true },
};

const REG8 = { b: 0, c: 1, d: 2, e: 3, h: 4, l: 5, a: 7 };

function assemble(origin, build) {
    const bytes = [];
    const labels = {};
    const fixups = [];
    const at = () => origin + bytes.length;
    const emit = (...values) => bytes.push(...values.map((value) => value & 0xff));
    const word = (value) => emit(value & 0xff, value >> 8);
    const jr = (opcode, name) => {
        emit(opcode, 0);
        fixups.push({ index: bytes.length - 1, name });
    };
    const asm = {
        label: (name) => (labels[name] = at()),
        di: () => emit(0xf3),
        ldSp: (value) => (emit(0x31), word(value)),
        ldHl: (value) => (emit(0x21), word(value)),
        ldBc: (value) => (emit(0x01), word(value)),
        /** LD r, n */
        ldImm: (register, value) => emit(0x06 | (REG8[register] << 3), value),
        /** LD r1, r2 */
        ld: (to, from) => emit(0x40 | (REG8[to] << 3) | REG8[from]),
        /** LD (a16), A and LD A, (a16) */
        store: (address) => (emit(0xea), word(address)),
        load: (address) => (emit(0xfa), word(address)),
        /** LDH (0xFF00 + n), A and LDH A, (0xFF00 + n) */
        ldhStore: (register) => emit(0xe0, register),
        ldhLoad: (register) => emit(0xf0, register),
        /** LD (HL+), A */
        ldiHlA: () => emit(0x22),
        xorA: () => emit(0xaf),
        orC: () => emit(0xb1),
        incE: () => emit(0x1c),
        incA: () => emit(0x3c),
        decBc: () => emit(0x0b),
        cp: (value) => emit(0xfe, value),
        and: (value) => emit(0xe6, value),
        xor: (value) => emit(0xee, value),
        jr: (name) => jr(0x18, name),
        jrNz: (name) => jr(0x20, name),
        jrZ: (name) => jr(0x28, name),
        jrC: (name) => jr(0x38, name),
        jp: (address) => (emit(0xc3), word(address)),
    };
    build(asm);
    for (const { index, name } of fixups) {
        const offset = labels[name] - (origin + index + 1);
        if (offset < -128 || offset > 127) throw new Error(`jr to ${name} is out of range`);
        bytes[index] = offset & 0xff;
    }
    return bytes;
}

const LCDC = 0x40;
const LY = 0x44;
const BGP = 0x47;
const P1 = 0x00;
const VBK = 0x4f;
const BCPS = 0x68;
const BCPD = 0x69;

function program({ color, rtc }) {
    return assemble(0x150, (a) => {
        a.di();
        a.ldSp(0xfffe);
        // the LCD may only be turned off during VBlank
        a.label('waitVblankOff');
        a.ldhLoad(LY);
        a.cp(144);
        a.jrC('waitVblankOff');
        a.xorA();
        a.ldhStore(LCDC);
        // clear video RAM (both banks on the Game Boy Color: tiles, map and map attributes)
        for (const bank of color ? [1, 0] : [0]) {
            if (color) {
                a.ldImm('a', bank);
                a.ldhStore(VBK);
            }
            a.ldHl(0x8000);
            a.ldBc(0x2000);
            a.label(`clear${bank}`);
            a.xorA();
            a.ldiHlA();
            a.decBc();
            a.ld('a', 'b');
            a.orC();
            a.jrNz(`clear${bank}`);
        }
        // the colour: every background pixel is colour 0
        a.ldImm('a', GB_TEST_SHADE);
        a.ldhStore(BGP);
        if (color) {
            a.ldImm('a', 0x80);
            a.ldhStore(BCPS);
            a.ldImm('a', GB_TEST_COLOR & 0xff);
            a.ldhStore(BCPD);
            a.ldImm('a', GB_TEST_COLOR >> 8);
            a.ldhStore(BCPD);
        }
        // the cheat target starts at zero (work RAM powers on with random contents)
        a.xorA();
        a.store(0xc000);
        // sound: master on, full volume, channel 2 on both sides, 50% duty, volume 15, about 440 Hz
        a.ldImm('a', 0x80);
        a.ldhStore(0x26); // NR52
        a.ldImm('a', 0x77);
        a.ldhStore(0x24); // NR50
        a.ldImm('a', 0x22);
        a.ldhStore(0x25); // NR51
        a.ldImm('a', 0x80);
        a.ldhStore(0x16); // NR21
        a.ldImm('a', 0xf0);
        a.ldhStore(0x17); // NR22
        a.ldImm('a', 1750 & 0xff);
        a.ldhStore(0x18); // NR23
        a.ldImm('a', 0x80 | (1750 >> 8));
        a.ldhStore(0x19); // NR24: trigger, no length
        // LCD on: background on, tiles at 0x8000, map at 0x9800
        a.ldImm('a', 0x91);
        a.ldhStore(LCDC);
        // cartridge RAM on, bank 0; the saved counter
        a.ldImm('a', 0x0a);
        a.store(0x0000);
        a.xorA();
        a.store(0x4000);
        a.load(0xa000);
        a.ld('e', 'a');

        a.label('frame');
        a.label('waitVblank');
        a.ldhLoad(LY);
        a.cp(144);
        a.jrNz('waitVblank');
        // count the frame into byte 0
        a.incE();
        a.ld('a', 'e');
        a.store(0xa000);
        // A button (P1 bit 0 with the action buttons selected, active low) into byte 1
        a.ldImm('a', 0x10);
        a.ldhStore(P1);
        a.ldhLoad(P1);
        a.ldhLoad(P1);
        a.and(1);
        a.xor(1);
        a.store(0xa001);
        // work RAM byte 0xC000 into byte 2, so cheats that write memory show up in the save
        a.load(0xc000);
        a.store(0xa002);
        if (rtc) {
            // latch the clock, read seconds (register 8) and minutes (register 9), back to RAM bank 0
            a.xorA();
            a.store(0x6000);
            a.incA();
            a.store(0x6000);
            a.ldImm('a', 0x08);
            a.store(0x4000);
            a.load(0xa000);
            a.ld('b', 'a');
            a.ldImm('a', 0x09);
            a.store(0x4000);
            a.load(0xa000);
            a.ld('c', 'a');
            a.xorA();
            a.store(0x4000);
            a.ld('a', 'b');
            a.store(0xa003);
            a.ld('a', 'c');
            a.store(0xa004);
        }
        // wait for the line to change before the next frame
        a.label('waitLine');
        a.ldhLoad(LY);
        a.cp(144);
        a.jrZ('waitLine');
        a.jr('frame');
    });
}

/** A 32 KiB cartridge: gbTestRom('gb' | 'gbc' | 'rtc'). */
export function gbTestRom(kind = 'gb') {
    const cartridge = GB_TEST_CARTRIDGES[kind];
    if (!cartridge) throw new Error(`unknown test cartridge ${kind}`);
    const rom = new Uint8Array(32 * 1024);
    // entry point: nop; jp 0x0150
    rom.set([0x00, 0xc3, 0x50, 0x01], 0x100);
    // the first four bytes of the header logo are the magic mGBA identifies Game Boy ROMs by (its
    // _knownHeader; mgba_gb_link link rooms need it). The rest stays blank: SameBoy's boot ROMs
    // draw their own logo and check nothing.
    rom.set([0xce, 0xed, 0x66, 0x66], 0x104);
    for (let i = 0; i < cartridge.title.length; i += 1) rom[0x134 + i] = cartridge.title.charCodeAt(i);
    rom[0x143] = cartridge.color ? 0x80 : 0x00; // CGB flag: Game Boy Color, Game Boy compatible
    rom[0x146] = 0x00; // no Super Game Boy functions
    rom[0x147] = cartridge.type;
    rom[0x148] = 0x00; // 32 KiB ROM
    rom[0x149] = 0x02; // 8 KiB RAM
    rom[0x14a] = 0x01; // not Japan
    rom[0x14b] = 0x33; // licensee in 0x144
    let header = 0;
    for (let i = 0x134; i <= 0x14c; i += 1) header = (header - rom[i] - 1) & 0xff;
    rom[0x14d] = header;
    rom.set(program(cartridge), 0x150);
    let global = 0;
    for (let i = 0; i < rom.length; i += 1) if (i !== 0x14e && i !== 0x14f) global = (global + rom[i]) & 0xffff;
    rom[0x14e] = global >> 8;
    rom[0x14f] = global & 0xff;
    return rom;
}
