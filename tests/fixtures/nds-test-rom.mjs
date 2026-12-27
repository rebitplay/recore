/*
 * A generated Nintendo DS test cartridge (no commercial content), assembled here from ARM
 * instructions. melonDS boots it directly (its default), with or without real BIOS files.
 *
 * ARM9 (main RAM 0x02000000):
 * - powers both 2D engines with engine A on the upper screen and shows a solid backdrop colour on
 *   each screen: NDS_TEST_TOP (blue) above, NDS_TEST_BOTTOM (orange) below; the upper screen turns
 *   NDS_TEST_PRESSED (green) while A is held;
 * - reads the first two bytes of its save memory (EEPROM, 8 KiB) at power-on;
 * - every frame (VCOUNT 192): counts frames and copies KEYINPUT;
 * - when START is pressed, writes 'R' and the low byte of the frame counter to save bytes 0 and 1.
 * ARM7 (WRAM 0x03800000):
 * - plays a steady square wave on sound channel 8;
 * - in a loop, reads EXTKEYIN (pen down), the touch screen X and Y and the microphone through the
 *   touch screen controller, and keeps the largest microphone deviation from silence.
 *
 * ndsTestRom({ idle: true }) (Recore's `arm9` extension): the ARM9 waits for each VBlank with the CP15 halt, as
 * games idle (interrupts masked in the CPU: VBlank only wakes it), and calls a frame hook every frame; NDS_TEST_CALLS gives functions for the host to call (add, store,
 * divide with the hardware divider, halt, spin) and the hook it may patch.
 *
 * Results live in main RAM at NDS_TEST_SHARED (RETRO_MEMORY_SYSTEM_RAM offset NDS_TEST_SHARED_OFFSET):
 *   +0x00 u32 frame counter      +0x04 u16 KEYINPUT        +0x08 u8 save byte 0 at power-on
 *   +0x09 u8 save byte 1         +0x0a u8 saves written    +0x10 u16 EXTKEYIN
 *   +0x12 u16 touch X (12-bit, screen X * 16)  +0x14 u16 touch Y (screen Y * 16)
 *   +0x16 u16 last microphone sample (12-bit, 0x800 = silence)
 *   +0x18 u16 largest |sample - 0x800| seen    +0x1c u32 ARM7 loop counter
 */
export const NDS_TEST_TOP = 0x7c00 | (12 << 5) | 4; // BGR555: blue 31, green 12, red 4
export const NDS_TEST_BOTTOM = (4 << 10) | (16 << 5) | 31; // red 31, green 16, blue 4
export const NDS_TEST_PRESSED = (4 << 10) | (31 << 5) | 6; // green
export const NDS_TEST_SHARED = 0x02300000;
export const NDS_TEST_SHARED_OFFSET = NDS_TEST_SHARED - 0x02000000;
export const NDS_TEST_SAVE_BYTES = 8192;
/** An address the ARM9's protection unit refuses once it is on (a data abort on the console). */
export const NDS_TEST_BLOCKED = 0x30000000;
/** CP15 control after a direct boot, with the protection unit on as games have it. */
const CP15_PROTECTED = 0x00052079;
export const NDS_TEST_GAME_CODE = 'RCRT';

const AL = 0xe;
const EQ = 0x0;
const NE = 0x1;
const GT = 0xc;
const LT = 0xb;

const OP = { and: 0x0, eor: 0x1, sub: 0x2, rsb: 0x3, add: 0x4, tst: 0x8, cmp: 0xa, orr: 0xc, mov: 0xd };
const SHIFT = { lsl: 0, lsr: 1 };
const PC = 15;
const LR = 14;

function rotatedImmediate(value) {
    for (let rotate = 0; rotate < 16; rotate += 1) {
        const imm = ((value << (rotate * 2)) | (value >>> (32 - rotate * 2))) >>> 0;
        if (imm <= 0xff) return (rotate << 8) | imm;
    }
    return null;
}

/** A tiny ARM (ARMv4/v5) assembler: data processing, word/byte/halfword loads and stores,
 * literal-pool constants and branches, with condition codes. */
function assemble(build) {
    const words = [];
    const labels = {};
    const branches = [];
    const literals = [];
    const at = () => words.length * 4;
    const emit = (word) => words.push(word >>> 0);
    /** Operand 2: a number is an immediate, [rm, 'lsl'|'lsr', amount] a shifted register. */
    const operand = (value) => {
        if (Array.isArray(value)) {
            const [rm, shift = 'lsl', amount = 0] = value;
            return (amount << 7) | (SHIFT[shift] << 5) | rm;
        }
        const encoded = rotatedImmediate(value >>> 0);
        if (encoded === null) throw new Error(`no ARM immediate for ${value}`);
        return (1 << 25) | encoded;
    };
    const dp = (op, s, rn, rd, value, cond = AL) => emit((cond << 28) | (op << 21) | (s << 20) | (rn << 16) | (rd << 12) | operand(value));
    const word = (load, byte, rd, rn, offset, cond = AL) => {
        if (offset < 0 || offset > 0xfff) throw new Error(`offset ${offset}`);
        emit((cond << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (byte << 22) | (load << 20) | (rn << 16) | (rd << 12) | offset);
    };
    const half = (load, rd, rn, offset, cond = AL) => {
        if (offset < 0 || offset > 0xff) throw new Error(`halfword offset ${offset}`);
        emit((cond << 28) | (1 << 24) | (1 << 23) | (1 << 22) | (load << 20) | (rn << 16) | (rd << 12) | ((offset >> 4) << 8) | 0xb0 | (offset & 0xf));
    };
    const a = {
        label: (name) => (labels[name] = at()),
        mov: (rd, value, cond) => dp(OP.mov, 0, 0, rd, value, cond),
        add: (rd, rn, value) => dp(OP.add, 0, rn, rd, value),
        subs: (rd, rn, value) => dp(OP.sub, 1, rn, rd, value),
        rsb: (rd, rn, value, cond) => dp(OP.rsb, 0, rn, rd, value, cond),
        and: (rd, rn, value) => dp(OP.and, 0, rn, rd, value),
        orr: (rd, rn, value) => dp(OP.orr, 0, rn, rd, value),
        cmp: (rn, value) => dp(OP.cmp, 1, rn, 0, value),
        tst: (rn, value) => dp(OP.tst, 1, rn, 0, value),
        ldr: (rd, rn, offset = 0) => word(1, 0, rd, rn, offset),
        str: (rd, rn, offset = 0) => word(0, 0, rd, rn, offset),
        ldrb: (rd, rn, offset = 0) => word(1, 1, rd, rn, offset),
        strb: (rd, rn, offset = 0) => word(0, 1, rd, rn, offset),
        ldrh: (rd, rn, offset = 0) => half(1, rd, rn, offset),
        strh: (rd, rn, offset = 0, cond) => half(0, rd, rn, offset, cond),
        /** LDR rd, =value (from the literal pool after the code) */
        const: (rd, value, cond = AL) => {
            literals.push({ index: words.length, value: value >>> 0 });
            emit((cond << 28) | (1 << 26) | (1 << 24) | (1 << 23) | (1 << 20) | (PC << 16) | (rd << 12));
        },
        b: (name, cond = AL) => {
            branches.push({ index: words.length, name });
            emit((cond << 28) | (0b101 << 25));
        },
        bl: (name) => {
            branches.push({ index: words.length, name });
            emit((AL << 28) | (0b101 << 25) | (1 << 24));
        },
        ret: () => dp(OP.mov, 0, 0, PC, [LR]),
        /** An instruction as its word (what the assembler does not have). */
        raw: (value) => emit(value),
    };
    build(a);
    for (const { index, name } of branches) {
        if (labels[name] === undefined) throw new Error(`no label ${name}`);
        const offset = (labels[name] - (index * 4 + 8)) >> 2;
        words[index] = (words[index] | (offset & 0xffffff)) >>> 0;
    }
    for (const { index, value } of literals) {
        const literal = words.length;
        words.push(value);
        words[index] = (words[index] | (literal * 4 - (index * 4 + 8))) >>> 0;
    }
    words.labels = labels;
    return words;
}

/** Round-trip the math registers and user bank every VBlank, like a thread switch. */
function mathHook(a, shared) {
    a.const(4, 0x04000280);
    a.mov(0, 2);
    a.strh(0, 4); // DIVCNT: signed 64 / 64
    a.ldr(0, shared, 0x90);
    a.strh(0, 4, 0x30); // SQRTCNT: 32 or 64 bits
    a.const(6, NDS_TEST_SHARED + 0x80);
    a.raw(0xe896000f); // ldmia r6, {r0-r3}: input, divisor
    a.const(6, 0x04000290);
    a.raw(0xe886000f); // stmia r6, {r0-r3}: DIV_NUMER, DIV_DENOM
    a.const(6, 0x040002b8);
    a.raw(0xe8860003); // stmia r6, {r0-r1}: SQRT_PARAM
    a.label('math_wait');
    for (const offset of [0, 0x30]) {
        a.ldrh(0, 4, offset);
        a.tst(0, 0x8000);
        a.b('math_wait', NE);
    }
    a.ldr(0, 4, 0x34);
    a.str(0, shared, 0x94); // SQRT_RESULT
    a.ldr(0, 4, 0x20);
    a.str(0, shared, 0x98); // DIV_RESULT low
    a.raw(0xe8960003); // ldmia r6, {r0-r1}: SQRT_PARAM
    a.str(0, shared, 0xb0);
    a.str(1, shared, 0xb4);
    a.const(6, 0x04000290);
    a.raw(0xe896000f); // ldmia r6, {r0-r3}: DIV_NUMER, DIV_DENOM
    a.const(12, NDS_TEST_SHARED + 0x100);
    a.raw(0xe88c7fff); // stmia r12, {r0-r14}
    a.mov(0, 0);
    a.mov(3, 0);
    a.raw(0xe8dc7fff); // ldmia r12, {r0-r14}^: restore user bank
    a.const(6, NDS_TEST_SHARED + 0xa0);
    a.raw(0xe886000f);
    // Warm these sites on RAM, then move the same transfer across a page or into I/O.
    a.ldr(6, shared, 0xbc);
    a.add(0, 0, 1);
    a.raw(0xe886000f); // stmia r6, {r0-r3}
    a.str(0, 6, 4);
    a.mov(0, 0);
    a.mov(1, 0);
    a.raw(0xe896000f); // ldmia r6, {r0-r3}
    a.str(0, shared, 0xc0);
    a.str(1, shared, 0xc4);
}

/** ARM9: picture, keys, save memory over AUXSPI (idle: halts for each VBlank, with the call targets). */
function arm9Program(idle = false, mathUnits = false, remapTCM = false, blockedRead = false, crashTo = null) {
    return assemble((a) => {
        const io = 10, io100 = 9, io300 = 8, palette = 7, shared = 11, startHeld = 5, counter = 1;
        a.const(io, 0x04000000);
        a.const(io100, 0x04000100);
        a.const(io300, 0x04000300);
        a.const(0, 0x8203); // POWCNT1: LCDs, engines A and B, engine A on the upper screen
        a.strh(0, io300, 4);
        a.const(0, 0x00010000); // DISPCNT: graphics display, no layers: the backdrop fills the screen
        a.str(0, io);
        a.const(2, 0x04001000);
        a.str(0, 2);
        a.const(palette, 0x05000000);
        a.const(0, NDS_TEST_TOP);
        a.strh(0, palette);
        a.const(2, 0x05000400);
        a.const(0, NDS_TEST_BOTTOM);
        a.strh(0, 2);
        a.const(shared, NDS_TEST_SHARED);

        // EXMEMCNT: the DS card slot to the ARM9, as retail games do before using save memory
        // (melonDS 1.x leaves it with the ARM7 after a direct boot; 0.9.3 did not check it)
        a.const(2, 0x04000204);
        a.mov(0, 0);
        a.strh(0, 2);
        // read save bytes 0 and 1: READ (03), address 0000, two data bytes
        a.const(0, 0xa040); // AUXSPICNT: slot enabled, SPI mode, chip select held
        a.strh(0, io100, 0xa0);
        a.mov(0, 0x03);
        a.bl('spi');
        a.mov(0, 0);
        a.bl('spi');
        a.mov(0, 0);
        a.bl('spi');
        a.mov(0, 0);
        a.bl('spi');
        a.strb(0, shared, 8);
        a.const(0, 0xa000); // release chip select after the last byte
        a.strh(0, io100, 0xa0);
        a.mov(0, 0);
        a.bl('spi');
        a.strb(0, shared, 9);
        a.mov(startHeld, 0);
        if (idle) {
            if (mathUnits) {
                a.const(0, NDS_TEST_SHARED + 0x200);
                a.str(0, shared, 0xbc);
            }
            if (remapTCM) {
                a.const(0, 0x0220000a); // start with 16 KiB DTCM away from the test words
                a.str(0, shared, 0xd0);
            }
            if (blockedRead) {
                a.const(0, CP15_PROTECTED);
                a.raw(0xee010f10); // mcr p15, 0, r0, c1, c0, 0
            }
            a.const(0, 0x04000130); // start the hook's indirect load at KEYINPUT
            a.str(0, shared, 0x34);
            // VBlank wakes the CP15 halt (IME and IE & IF); the CPU keeps interrupts masked (CPSR I), so it only
            // wakes and no handler is needed
            a.raw(0xe321f0df); // msr cpsr_c, #0xdf: system mode, IRQ and FIQ masked
            a.mov(0, 8); // DISPSTAT: VBlank IRQ
            a.strh(0, io, 4);
            a.mov(0, 1);
            a.const(2, 0x04000208); // IME
            a.str(0, 2);
            a.const(2, 0x04000210); // IE: VBlank
            a.str(0, 2);
        }

        a.label('loop');
        if (idle) {
            a.const(2, 0x04000214); // IF: acknowledge VBlank, then wait for the next
            a.mov(0, 1);
            a.str(0, 2);
            a.raw(0xee070f90); // mcr p15, 0, r0, c7, c0, 4: wait for interrupt
            a.bl('hook');
        } else {
            a.label('wait_vblank');
            a.ldrh(0, io, 6); // VCOUNT
            a.cmp(0, 192);
            a.b('wait_vblank', NE);
        }
        a.ldr(counter, shared, 0);
        a.add(counter, counter, 1);
        a.str(counter, shared, 0);
        a.ldrh(2, io100, 0x30); // KEYINPUT (0 = pressed)
        a.strh(2, shared, 4);
        a.tst(2, 1); // A
        a.const(0, NDS_TEST_PRESSED, EQ);
        a.const(0, NDS_TEST_TOP, NE);
        a.strh(0, palette);
        a.tst(2, 8); // START
        a.mov(startHeld, 0, NE);
        a.b('after_save', NE);
        a.cmp(startHeld, 0);
        a.b('after_save', NE);
        a.mov(startHeld, 1);
        // WREN (06), then WRITE (02) address 0000: 'R', frame counter
        a.const(0, 0xa000);
        a.strh(0, io100, 0xa0);
        a.mov(0, 0x06);
        a.bl('spi');
        a.const(0, 0xa040);
        a.strh(0, io100, 0xa0);
        a.mov(0, 0x02);
        a.bl('spi');
        a.mov(0, 0);
        a.bl('spi');
        a.mov(0, 0);
        a.bl('spi');
        a.mov(0, 0x52);
        a.bl('spi');
        a.const(0, 0xa000);
        a.strh(0, io100, 0xa0);
        a.and(0, counter, 0xff);
        a.bl('spi');
        a.ldrb(0, shared, 0x0a);
        a.add(0, 0, 1);
        a.strb(0, shared, 0x0a);
        a.label('after_save');
        if (crashTo !== null) {
            // SELECT: the game branches off its own code (protection unit on, as games have it)
            a.tst(2, 4);
            a.b('no_crash', NE);
            a.const(0, CP15_PROTECTED);
            a.raw(0xee010f10); // mcr p15, 0, r0, c1, c0, 0
            const from = ARM9_ADDRESS + a.label('crash') + 8;
            a.raw((0xea000000 | (((crashTo - from) >> 2) & 0xffffff)) >>> 0); // b crashTo
            a.label('no_crash');
        }
        if (!idle) {
            a.label('wait_end');
            a.ldrh(0, io, 6);
            a.cmp(0, 192);
            a.b('wait_end', EQ);
        }
        a.b('loop');

        if (idle) {
            // the frame hook: writes 0x11 at shared + 0x20 (the host patches it to see its code run)
            a.label('hook');
            a.mov(0, 0x11);
            a.strb(0, shared, 0x20);
            if (mathUnits) mathHook(a, shared);
            if (blockedRead) {
                // no protection region covers this address; what follows the read must run either way
                a.const(3, NDS_TEST_BLOCKED);
                a.ldr(0, 3);
                a.ldr(1, shared, 0xe8);
                a.add(1, 1, 1);
                a.str(1, shared, 0xe8);
            }
            if (remapTCM) {
                // Move DTCM over or away from the same two words while this block is hot.
                a.const(3, 0x02100000);
                a.ldr(2, shared, 0xd0);
                a.raw(0xee092f11); // mcr p15, 0, r2, c9, c1, 0
                a.raw(0xe8930003); // ldmia r3, {r0,r1}
                a.str(0, shared, 0xd4);
                a.str(1, shared, 0xd8);
                a.ldr(0, shared, 0xdc);
                a.add(1, 0, 1);
                a.raw(0xe8830003); // stmia r3, {r0,r1}
                a.ldr(0, 3, 4);
                a.str(0, shared, 0xe0);
                a.str(0, 3);
            }
            // ARM9 word loads align down then rotate by the low two address bits.
            for (let offset = 0; offset < 4; offset++) {
                a.ldr(0, shared, 0x30 + offset);
                a.str(0, shared, 0x50 + 4 * offset);
            }
            // One hot load site first reads I/O, then a RAM address supplied by the host.
            a.ldr(0, shared, 0x34);
            a.ldr(0, 0);
            a.str(0, shared, 0x60);
            a.cmp(0, 1);
            for (let condition = 0; condition < 14; condition++) {
                a.mov(2, 0);
                a.mov(2, 1, condition);
                a.strb(2, shared, 0x64 + condition);
            }
            a.ret();
            // call targets: add(r0, r1); store(address, value) -> value; divide(r0, r1) with the divider
            a.label('call_add');
            a.add(0, 0, [1]);
            a.ret();
            a.label('call_store');
            a.str(1, 0);
            a.mov(0, [1]);
            a.ret();
            a.label('call_divide');
            a.const(2, 0x04000280);
            a.mov(3, 0);
            a.strh(3, 2); // DIVCNT: 32 / 32
            a.str(0, 2, 0x10); // numerator
            a.str(1, 2, 0x18); // denominator
            a.str(3, 2, 0x1c);
            a.label('divide_wait');
            a.ldrh(3, 2);
            a.tst(3, 0x8000);
            a.b('divide_wait', NE);
            a.ldr(0, 2, 0x20); // quotient
            a.ret();
            a.label('call_halt');
            a.raw(0xee070f90);
            a.ret();
            a.label('call_spin');
            a.b('call_spin');
        }

        // spi: sends r0 on AUXSPI, waits, returns the byte read in r0
        a.label('spi');
        a.strh(0, io100, 0xa2);
        a.label('spi_wait');
        a.ldrh(3, io100, 0xa0);
        a.tst(3, 0x80);
        a.b('spi_wait', NE);
        a.ldrh(0, io100, 0xa2);
        a.ret();
    });
}

/** ARM7: count timer 0 wakeups while ARM9 waits for VBlank. */
function arm7TimerProgram() {
    return assemble((a) => {
        a.const(11, NDS_TEST_SHARED);
        a.const(9, 0x04000200);
        a.const(7, 0x04000300);
        a.mov(0, 0);
        a.str(0, 9, 8); // IME off: wake without jumping into a handler
        a.mov(1, 8);
        a.str(1, 9, 0x10); // IE: timer 0
        a.const(2, 0x04000100);
        a.const(3, 0x00c0f000); // every 4096 system cycles, IRQ enabled
        a.str(3, 2);
        a.mov(4, 0x80);
        a.label('halt');
        a.str(1, 9, 0x14); // acknowledge IF
        a.strb(4, 7, 1); // HALTCNT
        a.add(0, 0, 1);
        a.str(0, 11, 0x1c);
        a.b('halt');
    });
}

/** ARM7: sound, touch screen and microphone through the touch screen controller (SPI). */
function arm7Program() {
    return assemble((a) => {
        const io100 = 9, sound = 8, shared = 11;
        a.const(io100, 0x04000100);
        a.const(sound, 0x04000400);
        a.const(shared, NDS_TEST_SHARED);
        a.const(7, 0x04000300);
        a.mov(0, 1); // POWCNT2: speakers on
        a.strh(0, 7, 4);
        a.const(6, 0x04000500);
        a.const(0, 0x807f); // SOUNDCNT: master enable, volume 127
        a.strh(0, 6);
        a.const(0, 0x10000 - 4760); // channel 8 timer: about 440 Hz
        a.strh(0, sound, 0x88);
        a.const(0, 0xe340007f); // channel 8: start, PSG, duty 4/8, centre, volume 127
        a.str(0, sound, 0x80);

        a.label('loop');
        a.ldrh(0, io100, 0x36); // EXTKEYIN (bit 6 = 0 while the pen is down)
        a.strh(0, shared, 0x10);
        a.mov(0, 0xd0); // TSC: X position
        a.bl('tsc');
        a.strh(0, shared, 0x12);
        a.mov(0, 0x90); // Y position
        a.bl('tsc');
        a.strh(0, shared, 0x14);
        a.mov(0, 0xe0); // microphone (AUX, 12-bit)
        a.bl('tsc');
        // keep 12 bits: melonDS's conversion sets the bits above them for samples above zero
        a.mov(0, [0, 'lsl', 20]);
        a.mov(0, [0, 'lsr', 20]);
        a.strh(0, shared, 0x16);
        a.subs(1, 0, 0x800);
        a.rsb(1, 1, 0, LT);
        a.ldrh(2, shared, 0x18);
        a.cmp(1, [2]);
        a.strh(1, shared, 0x18, GT);
        a.ldr(2, shared, 0x1c);
        a.add(2, 2, 1);
        a.str(2, shared, 0x1c);
        a.b('loop');

        // tsc: control byte in r0, returns the 12-bit conversion in r0
        a.label('tsc');
        a.mov(4, [LR]);
        a.const(1, 0x8a01); // SPICNT: enabled, touch screen, chip select held
        a.strh(1, io100, 0xc0);
        a.strh(0, io100, 0xc2);
        a.bl('spi_wait');
        a.mov(0, 0);
        a.strh(0, io100, 0xc2);
        a.bl('spi_wait');
        a.ldrh(2, io100, 0xc2); // high bits
        a.const(1, 0x8201); // last byte: release chip select
        a.strh(1, io100, 0xc0);
        a.mov(0, 0);
        a.strh(0, io100, 0xc2);
        a.bl('spi_wait');
        a.ldrh(3, io100, 0xc2); // low bits
        a.mov(0, [2, 'lsl', 5]);
        a.orr(0, 0, [3, 'lsr', 3]);
        a.mov(PC, [4]);

        a.label('spi_wait');
        a.ldrh(1, io100, 0xc0);
        a.tst(1, 0x80);
        a.b('spi_wait', NE);
        a.ret();
    });
}

/** CRC-16/MODBUS, as the DS header uses. */
function crc16(bytes) {
    let crc = 0xffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
    return crc & 0xffff;
}

const ARM9_OFFSET = 0x8000; // outside the secure area, so melonDS treats it as a retail cartridge with save memory
const ARM7_OFFSET = 0x9000;
const ARM9_ADDRESS = 0x02000000;
const ARM7_ADDRESS = 0x03800000;
const ROM_SIZE = 0x10000;

/** Where the idle cartridge's call targets are (ndsTestRom({ idle: true })). */
export const NDS_TEST_CALLS = (() => {
    const { labels } = arm9Program(true);
    const at = (name) => 0x02000000 + labels[name];
    return {
        add: at('call_add'),
        store: at('call_store'),
        divide: at('call_divide'),
        halt: at('call_halt'),
        spin: at('call_spin'),
        hook: at('hook'),
        /** Where the hook writes: shared + 0x20. */
        hookByte: NDS_TEST_SHARED + 0x20,
    };
})();

/** The cartridge as bytes; `idle`: the ARM9 halts for each VBlank and has the call targets; `crashTo`: SELECT branches there. */
export function ndsTestRom({ idle = false, timerWake = false, mathUnits = false, remapTCM = false, blockedRead = false, crashTo = null } = {}) {
    const rom = new Uint8Array(ROM_SIZE);
    const view = new DataView(rom.buffer);
    const arm9 = arm9Program(idle, mathUnits, remapTCM, blockedRead, crashTo);
    const arm7 = timerWake ? arm7TimerProgram() : arm7Program();
    const text = (offset, value) => [...value].forEach((char, i) => (rom[offset + i] = char.charCodeAt(0)));
    text(0x000, 'RECORE TEST');
    text(0x00c, NDS_TEST_GAME_CODE);
    text(0x010, '01');
    view.setUint32(0x020, ARM9_OFFSET, true);
    view.setUint32(0x024, ARM9_ADDRESS, true);
    view.setUint32(0x028, ARM9_ADDRESS, true);
    view.setUint32(0x02c, arm9.length * 4, true);
    view.setUint32(0x030, ARM7_OFFSET, true);
    view.setUint32(0x034, ARM7_ADDRESS, true);
    view.setUint32(0x038, ARM7_ADDRESS, true);
    view.setUint32(0x03c, arm7.length * 4, true);
    view.setUint32(0x060, 0x00586000, true); // ROM control, as retail headers have
    view.setUint32(0x064, 0x001808f8, true);
    view.setUint32(0x080, ROM_SIZE, true);
    view.setUint32(0x084, 0x4000, true);
    view.setUint16(0x15c, 0xcf56, true); // logo checksum
    view.setUint16(0x15e, crc16(rom.subarray(0, 0x15e)), true);
    arm9.forEach((word, i) => view.setUint32(ARM9_OFFSET + i * 4, word, true));
    arm7.forEach((word, i) => view.setUint32(ARM7_OFFSET + i * 4, word, true));
    return rom;
}

const GARBAGE_WORDS = 0x2000;

/**
 * The test cartridge with an ARM9 program of garbage (odd seeds: Thumb), mostly loads, branches and arithmetic, its
 * registers pointing at RAM, I/O, TCM and nothing at all: what the CPU meets once a bad cheat or a broken patch has
 * sent a game off its own code. It may do anything except stop the emulator.
 */
export function ndsGarbageRom(seed) {
    const base = ndsTestRom();
    const rom = new Uint8Array(base.length + GARBAGE_WORDS * 4);
    rom.set(base);
    const view = new DataView(rom.buffer);
    let state = Math.imul(seed, 0x9e3779b1) >>> 0 || 1;
    const random = () => {
        state = (state ^ (state << 13)) >>> 0;
        state ^= state >>> 17;
        state = (state ^ (state << 5)) >>> 0;
        return state;
    };
    const thumb = seed & 1;
    const thumbOp = (word) => {
        const kind = random() % 8;
        if (kind < 3) return 0x4800 | (word & 0x7ff); // ldr rd, [pc, #]
        if (kind === 3) return 0xd000 | (word & 0xdff); // b<cond>
        if (kind === 4) return 0x6800 | (word & 0x7ff); // ldr rd, [rb, #]
        if (kind === 5) return 0x2000 | (word & 0x1fff); // mov, cmp, add, sub
        return word & 0xffff;
    };
    const armOp = (word) => {
        const kind = random() % 16;
        const op = ((word & 0x0fffffff) | (random() % 4 ? 0xe0000000 : word & 0xf0000000)) >>> 0;
        if (kind < 4) return (op & 0xf0ffffff) | 0x05000000; // ldr, str with an immediate offset
        if (kind === 4) return (op & 0xf0000fff) | 0x0a000000; // b
        if (kind < 9) return (op & 0xf1ffffff) | 0x02000000; // data processing with an immediate
        return op;
    };
    for (let i = 0; i < GARBAGE_WORDS; i += 1) {
        const word = random();
        view.setUint32(base.length + i * 4, thumb ? (thumbOp(word & 0xffff) | (thumbOp(word >>> 16) << 16)) >>> 0 : armOp(word) >>> 0, true);
    }
    const registers = [
        ARM9_ADDRESS + 0x4000, 0x04000000, NDS_TEST_BLOCKED + (random() & 0xffffff), NDS_TEST_SHARED, random(),
        0x05000000, 0x06800000, 0x01000000, 0x027c0000, 0xffff0000, random() & 0x02ffffff, 0x03000000, 0x08000000,
        0x02200000, ARM9_ADDRESS + 0x2000,
    ];
    const entry = (ARM9_ADDRESS + 0x200 + (random() & 0x1ffc)) | thumb;
    const start = [
        0xe59f0084, // ldr r0, the last word here
        0xee010f10, // mcr p15, 0, r0, c1, c0, 0: the protection unit on
        ...registers.map((_, i) => 0xe59f0000 | (i << 12) | 60), // ldr r<i>, the word 17 further on
        0xe59ff000 | 60, // ldr pc: into the garbage
        0xe1a00000,
        ...registers,
        entry,
        CP15_PROTECTED,
    ];
    start.forEach((word, i) => view.setUint32(base.length + i * 4, word >>> 0, true));
    view.setUint32(0x020, base.length, true);
    view.setUint32(0x024, ARM9_ADDRESS, true);
    view.setUint32(0x02c, GARBAGE_WORDS * 4, true);
    return rom;
}
