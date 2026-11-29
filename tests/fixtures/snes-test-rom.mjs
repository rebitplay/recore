/*
 * A generated SNES test cartridge (no commercial content), assembled here from 65816 and SPC700
 * instructions. LoROM, 128 KiB, with 8 KiB of battery SRAM declared in the header. The program:
 * - restores a frame counter from battery SRAM byte 0, like a game loading its save;
 * - shows a solid light-blue picture (the backdrop colour SNES_TEST_COLOR, no layers);
 * - uploads a small SPC700 program through the IPL boot protocol that plays a steady 1 kHz square
 *   wave (a looping BRR sample) on DSP voice 0;
 * - on every NMI (start of vblank) writes battery SRAM:
 *   0: the frame counter
 *   1: the A button of controller 1
 *   2: work RAM byte $7E0010 (a Pro Action Replay cheat target)
 *   3: the B button of controller 1
 *   4: the ROM byte at $00FF00 (a Game Genie cheat target)
 *   5: the A button of controller 2
 *   6: the A button on port 2's second data line, which only a multitap fills (player 3)
 *   7: the A button of the multitap's third pad (player 4), read by hand with port 2's select
 *      line low, as 4-player games read it
 */
export const SNES_TEST_COLOR = 0x7e88; // BGR555: red 8, green 20, blue 31
/** The work RAM byte the cartridge copies to SRAM byte 2 (a Pro Action Replay target). */
export const SNES_TEST_WRAM_CHEAT_ADDRESS = 0x7e0010;
/** The ROM byte the cartridge copies to SRAM byte 4 (a Game Genie target); it holds 0. */
export const SNES_TEST_ROM_CHEAT_ADDRESS = 0x00ff00;
export const SNES_TEST_SRAM_SIZE = 8 * 1024;

const ROM_SIZE = 128 * 1024;

/** A tiny 65816 assembler: 8-bit accumulator and 16-bit index registers throughout (after setup). */
function createAssembler(origin) {
    const bytes = [];
    const labels = {};
    const fixups = [];
    const at = () => origin + bytes.length;
    const emit = (...values) => bytes.push(...values.map((value) => value & 0xff));
    const word = (value) => emit(value, value >> 8);
    const long = (value) => emit(value, value >> 8, value >> 16);
    const branch = (opcode, name) => {
        emit(opcode, 0);
        fixups.push({ index: bytes.length - 1, name });
    };
    const asm = {
        label: (name) => (labels[name] = at()),
        sei: () => emit(0x78),
        clc: () => emit(0x18),
        xce: () => emit(0xfb),
        rep: (mask) => emit(0xc2, mask),
        sep: (mask) => emit(0xe2, mask),
        ldxImm16: (value) => (emit(0xa2), word(value)),
        cpxImm16: (value) => (emit(0xe0), word(value)),
        txs: () => emit(0x9a),
        txa: () => emit(0x8a),
        inx: () => emit(0xe8),
        ldaImm: (value) => emit(0xa9, value),
        cmpImm: (value) => emit(0xc9, value),
        lda: (address) => (emit(0xad), word(address)),
        sta: (address) => (emit(0x8d), word(address)),
        stz: (address) => (emit(0x9c), word(address)),
        cmp: (address) => (emit(0xcd), word(address)),
        ldaX: (address) => (emit(0xbd), word(address)),
        ldaLong: (address) => (emit(0xaf), long(address)),
        staLong: (address) => (emit(0x8f), long(address)),
        ldaDp: (address) => emit(0xa5, address),
        staDp: (address) => emit(0x85, address),
        incDp: (address) => emit(0xe6, address),
        asl: () => emit(0x0a),
        rol: () => emit(0x2a),
        lsr: () => emit(0x4a),
        andImm: (value) => emit(0x29, value),
        bne: (name) => branch(0xd0, name),
        bcs: (name) => branch(0xb0, name),
        bra: (name) => branch(0x80, name),
        rti: () => emit(0x40),
    };
    const finish = () => {
        for (const { index, name } of fixups) {
            if (!(name in labels)) throw new Error(`unknown label ${name}`);
            const offset = labels[name] - (origin + index + 1);
            if (offset < -128 || offset > 127) throw new Error(`branch to ${name} is out of range`);
            bytes[index] = offset & 0xff;
        }
        return { bytes, labels };
    };
    return { asm, finish };
}

// SPC700 side: the BRR sample directory at $0200 (DIR = 2), the sample at $0204, code after it.
const SPC_BASE = 0x0200;
const SPC_SAMPLE = SPC_BASE + 4;

/** One looping 1 kHz square wave in BRR: 16 samples high, 16 low, at 32 kHz with pitch $1000. */
const brrSample = [
    0xc0, 0x77, 0x77, 0x77, 0x77, 0x77, 0x77, 0x77, 0x77, // range 12, filter 0, +7
    0xc3, 0x99, 0x99, 0x99, 0x99, 0x99, 0x99, 0x99, 0x99, // range 12, filter 0, -7, loop + end
];

function spcProgram() {
    const code = [];
    // MOV $F2,#reg ; MOV $F3,#value
    const dsp = (register, value) => code.push(0x8f, register, 0xf2, 0x8f, value, 0xf3);
    dsp(0x6c, 0x20); // FLG: not muted, echo writes off
    dsp(0x5c, 0x00); // KOFF
    dsp(0x0c, 0x7f); // MVOL L
    dsp(0x1c, 0x7f); // MVOL R
    dsp(0x2c, 0x00); // EVOL L
    dsp(0x3c, 0x00); // EVOL R
    dsp(0x2d, 0x00); // PMON
    dsp(0x3d, 0x00); // NON
    dsp(0x4d, 0x00); // EON
    dsp(0x5d, SPC_BASE >> 8); // DIR
    dsp(0x00, 0x7f); // voice 0 VOL L
    dsp(0x01, 0x7f); // voice 0 VOL R
    dsp(0x02, 0x00); // voice 0 PITCH low
    dsp(0x03, 0x10); // voice 0 PITCH high: $1000, the sample's own rate
    dsp(0x04, 0x00); // voice 0 SRCN
    dsp(0x05, 0x00); // voice 0 ADSR1: GAIN mode
    dsp(0x07, 0x7f); // voice 0 GAIN: direct, full
    dsp(0x4c, 0x01); // KON voice 0
    code.push(0x2f, 0xfe); // BRA self
    const directory = [SPC_SAMPLE & 0xff, SPC_SAMPLE >> 8, SPC_SAMPLE & 0xff, SPC_SAMPLE >> 8];
    const image = [...directory, ...brrSample, ...code];
    return { image, entry: SPC_BASE + directory.length + brrSample.length };
}

const SRAM = 0x700000;
const COUNTER = 0x00; // direct page = work RAM $0000

function program(spc, imageAddress) {
    const { asm: a, finish } = createAssembler(0x8000);
    a.label('reset');
    a.sei();
    a.clc();
    a.xce(); // native mode
    a.rep(0x10); // 16-bit X/Y
    a.sep(0x20); // 8-bit A
    a.ldxImm16(0x1fff);
    a.txs();
    a.ldaImm(0x8f);
    a.sta(0x2100); // forced blank
    a.stz(0x4200); // no NMI yet
    // the saved counter, and a clear cheat target
    a.ldaLong(SRAM);
    a.staDp(COUNTER);
    a.stz(SNES_TEST_WRAM_CHEAT_ADDRESS & 0xffff);
    // backdrop colour, no layers on the main screen
    a.stz(0x2121);
    a.ldaImm(SNES_TEST_COLOR & 0xff);
    a.sta(0x2122);
    a.ldaImm(SNES_TEST_COLOR >> 8);
    a.sta(0x2122);
    a.stz(0x212c);
    a.stz(0x212d);

    // SPC700 upload through the IPL: wait for $BBAA, send the image to SPC_BASE, run the entry
    a.label('apuReady');
    a.lda(0x2140);
    a.cmpImm(0xaa);
    a.bne('apuReady');
    a.lda(0x2141);
    a.cmpImm(0xbb);
    a.bne('apuReady');
    a.ldaImm(SPC_BASE & 0xff);
    a.sta(0x2142);
    a.ldaImm(SPC_BASE >> 8);
    a.sta(0x2143);
    a.ldaImm(0x01);
    a.sta(0x2141);
    a.ldaImm(0xcc);
    a.sta(0x2140);
    a.label('apuStart');
    a.cmp(0x2140);
    a.bne('apuStart');
    a.ldxImm16(0);
    a.label('apuByte');
    a.ldaX(imageAddress);
    a.sta(0x2141);
    a.txa();
    a.sta(0x2140);
    a.label('apuEcho');
    a.cmp(0x2140);
    a.bne('apuEcho');
    a.inx();
    a.cpxImm16(spc.image.length);
    a.bne('apuByte');
    a.ldaImm(spc.entry & 0xff);
    a.sta(0x2142);
    a.ldaImm(spc.entry >> 8);
    a.sta(0x2143);
    a.stz(0x2141);
    const kick = (spc.image.length + 2) & 0xff;
    a.ldaImm(kick);
    a.sta(0x2140);
    a.label('apuRun');
    a.cmp(0x2140);
    a.bne('apuRun');

    // display on, NMI and automatic joypad reading on
    a.ldaImm(0x0f);
    a.sta(0x2100);
    a.ldaImm(0x81);
    a.sta(0x4200);
    a.label('idle');
    a.bra('idle');

    a.label('nmi');
    a.lda(0x4210); // acknowledge
    a.incDp(COUNTER);
    a.ldaDp(COUNTER);
    a.staLong(SRAM);
    a.label('joypadBusy');
    a.lda(0x4212);
    a.lsr();
    a.bcs('joypadBusy');
    // A is bit 7 of $4218, B bit 7 of $4219: shift it into carry, then into a clear byte
    a.lda(0x4218);
    a.asl();
    a.ldaImm(0);
    a.rol();
    a.staLong(SRAM + 1);
    a.ldaLong(SNES_TEST_WRAM_CHEAT_ADDRESS);
    a.staLong(SRAM + 2);
    a.lda(0x4219);
    a.asl();
    a.ldaImm(0);
    a.rol();
    a.staLong(SRAM + 3);
    a.ldaLong(SNES_TEST_ROM_CHEAT_ADDRESS);
    a.staLong(SRAM + 4);
    // controller 2 ($421A) and port 2's second data line ($421E, multitap player 3)
    a.lda(0x421a);
    a.asl();
    a.ldaImm(0);
    a.rol();
    a.staLong(SRAM + 5);
    a.lda(0x421e);
    a.asl();
    a.ldaImm(0);
    a.rol();
    a.staLong(SRAM + 6);
    // the multitap's third and fourth pads answer on port 2 while its select line ($4201 bit 7)
    // is low: latch, skip B Y Select Start and the D-pad, then the ninth bit of data line 1 is A
    a.ldaImm(0x7f);
    a.sta(0x4201);
    a.ldaImm(0x01);
    a.sta(0x4016);
    a.stz(0x4016);
    for (let bit = 0; bit < 8; bit += 1) a.lda(0x4017);
    a.lda(0x4017);
    a.andImm(0x01);
    a.staLong(SRAM + 7);
    a.ldaImm(0xff);
    a.sta(0x4201);
    a.rti();

    a.label('irq');
    a.rti();
    return finish();
}

export function snesTestRom() {
    const spc = spcProgram();
    // assemble once to learn the code size, then again with the SPC image right after the code
    const imageAddress = 0x8000 + program(spc, 0).bytes.length;
    const { bytes, labels } = program(spc, imageAddress);

    if (imageAddress - 0x8000 + spc.image.length > 0x7f00) throw new Error('SNES test program too large');
    const rom = new Uint8Array(ROM_SIZE);
    rom.set(bytes, 0);
    rom.set(spc.image, imageAddress - 0x8000);
    // $00FF00 (the Game Genie target) stays 0

    // header at $7FC0 (LoROM)
    const header = 0x7fc0;
    const title = 'RECORE TEST'.padEnd(21, ' ');
    for (let i = 0; i < 21; i += 1) rom[header + i] = title.charCodeAt(i);
    rom[header + 0x15] = 0x20; // LoROM, slow
    rom[header + 0x16] = 0x02; // ROM + RAM + battery
    rom[header + 0x17] = 0x07; // 128 KiB ROM
    rom[header + 0x18] = 0x03; // 8 KiB SRAM
    rom[header + 0x19] = 0x01; // North America (NTSC)
    rom[header + 0x1a] = 0x00;
    rom[header + 0x1b] = 0x00; // version
    const vector = (offset, address) => {
        rom[offset] = address & 0xff;
        rom[offset + 1] = address >> 8;
    };
    // native vectors (COP, BRK, ABORT, NMI, -, IRQ) and emulation vectors (COP, -, ABORT, NMI, RESET, IRQ/BRK)
    for (const offset of [0x7fe4, 0x7fe6, 0x7fe8, 0x7fee, 0x7ff4, 0x7ff8, 0x7ffa, 0x7ffe]) vector(offset, labels.irq);
    vector(0x7fea, labels.nmi);
    vector(0x7ffc, labels.reset);
    // checksum over the whole ROM with complement $FFFF and checksum $0000 in place
    vector(header + 0x1c, 0xffff);
    vector(header + 0x1e, 0x0000);
    let sum = 0;
    for (const byte of rom) sum = (sum + byte) & 0xffff;
    vector(header + 0x1c, sum ^ 0xffff);
    vector(header + 0x1e, sum);
    return rom;
}

/** The Game Genie code (snes9x's decoding) that writes `value` at a ROM `address`. */
export function snesGameGenieCode(address, value) {
    // inverse of the address scramble in snes9x's S9xGameGenieToRaw
    const scrambled =
        (((address >> 10) & 0x003c00) | ((address >> 14) & 0x00003c) | ((address << 8) & 0xf00000) | ((address >> 10) & 0x000003) |
            ((address << 6) & 0x00c000) | ((address << 12) & 0x0f0000) | ((address << 6) & 0x0003c0)) >>>
        0;
    const data = ((value << 24) | scrambled) >>> 0;
    const hex = data.toString(16).toUpperCase().padStart(8, '0');
    const genie = 'DF4709156BC8A23E';
    const digits = [...hex].map((digit) => genie[parseInt(digit, 16)]).join('');
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}
