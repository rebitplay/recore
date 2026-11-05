/*
 * A generated NROM test cartridge (no commercial content). The program:
 * - restores its frame counter (RAM $00) from battery RAM $6000, like a game loading its save;
 * - waits for the PPU, sets the backdrop colour to $21 (light blue) and enables background
 *   rendering and NMI;
 * - plays a steady square wave on APU pulse 1, so audio output can be measured;
 * - on every NMI: increments RAM $00 and copies it to battery RAM $6000, then reads controller 1
 *   and stores the A button in RAM $01 and battery RAM $6001.
 * The header sets the battery flag, so the emulator core exposes 8 KiB of SAVE_RAM.
 */
export const NES_TEST_BACKDROP = 0x21;

const program = [
    // reset at $C000
    0x78, //             SEI
    0xd8, //             CLD
    0xa2, 0x40, //       LDX #$40
    0x8e, 0x17, 0x40, // STX $4017
    0xa2, 0xff, //       LDX #$FF
    0x9a, //             TXS
    0xad, 0x00, 0x60, // LDA $6000 (the saved counter)
    0x85, 0x00, //       STA $00
    0xe8, //             INX
    0x8e, 0x00, 0x20, // STX $2000
    0x8e, 0x01, 0x20, // STX $2001
    0x2c, 0x02, 0x20, // vbl1: BIT $2002
    0x10, 0xfb, //       BPL vbl1
    0x2c, 0x02, 0x20, // vbl2: BIT $2002
    0x10, 0xfb, //       BPL vbl2
    0xa9, 0x3f, //       LDA #$3F
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, NES_TEST_BACKDROP, // LDA #$21
    0x8d, 0x07, 0x20, // STA $2007
    0xa9, 0x20, //       LDA #$20
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, 0x08, //       LDA #$08 (show background)
    0x8d, 0x01, 0x20, // STA $2001
    0xa9, 0x01, //       LDA #$01 (pulse 1 on)
    0x8d, 0x15, 0x40, // STA $4015
    0xa9, 0xbf, //       LDA #$BF (50% duty, constant volume 15, no length counter)
    0x8d, 0x00, 0x40, // STA $4000
    0xa9, 0xfd, //       LDA #$FD (period low: about 440 Hz)
    0x8d, 0x02, 0x40, // STA $4002
    0xa9, 0x00, //       LDA #$00 (period high)
    0x8d, 0x03, 0x40, // STA $4003
    0xa9, 0x80, //       LDA #$80 (NMI on)
    0x8d, 0x00, 0x20, // STA $2000
    0x4c, 0x57, 0xc0, // loop: JMP $C057
    // nmi at $C05A
    0xe6, 0x00, //       INC $00
    0xa5, 0x00, //       LDA $00
    0x8d, 0x00, 0x60, // STA $6000
    0xa9, 0x01, //       LDA #1
    0x8d, 0x16, 0x40, // STA $4016
    0xa9, 0x00, //       LDA #0
    0x8d, 0x16, 0x40, // STA $4016
    0xad, 0x16, 0x40, // LDA $4016
    0x29, 0x01, //       AND #1
    0x85, 0x01, //       STA $01
    0x8d, 0x01, 0x60, // STA $6001
    0x40, //             RTI ($C075, also the IRQ handler)
];

export function nesTestRom() {
    const prgSize = 16 * 1024;
    const chrSize = 8 * 1024;
    const rom = new Uint8Array(16 + prgSize + chrSize);
    rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0x02, 0x00], 0);
    const prg = rom.subarray(16, 16 + prgSize);
    prg.set(program, 0);
    if (program.length !== 0x76) {
        throw new Error(`NES test program is ${program.length} bytes; the vectors assume 0x76`);
    }
    const vector = (offset, address) => {
        prg[offset] = address & 0xff;
        prg[offset + 1] = address >> 8;
    };
    vector(0x3ffa, 0xc05a); // NMI
    vector(0x3ffc, 0xc000); // RESET
    vector(0x3ffe, 0xc075); // IRQ → RTI
    return rom;
}
