/*
 * A generated Watara Supervision cartridge (32 KiB, no commercial content). The 65C02 program at $C000
 * sets a 160-pixel-wide screen, paints the first rows black and starts a tone on sound channel 1. Then,
 * forever, it copies the controller port ($2020, active low) into byte 0 of LCD row 20, so the test reads
 * the buttons back from four pixels, and keeps a 16-bit loop counter in bytes 1-2 of row 21.
 */
export const SUPERVISION_INPUT_ROW = 20;
export const SUPERVISION_COUNTER_ROW = 21;

export function supervisionTestRom() {
    const code = [
        0x78, 0xd8, 0xa2, 0xff, 0x9a, // SEI, CLD, LDX #$FF, TXS
        0xa9, 0xa0, 0x8d, 0x00, 0x20, // XSIZE = 160
        0xa9, 0x00, 0x8d, 0x02, 0x20, 0x8d, 0x03, 0x20, // XPOS = YPOS = 0
        0xa2, 0x00, 0xa9, 0xff, // LDX #0, LDA #$FF
        0x9d, 0x00, 0x40, 0x9d, 0x00, 0x41, 0xe8, 0xd0, 0xf7, // fill $4000-$41FF black
        0xa9, 0x40, 0x8d, 0x10, 0x20, 0xa9, 0x00, 0x8d, 0x11, 0x20, // channel 1 period
    ];
    const loop = 0xc000 + code.length;
    const inputByte = 0x4000 + SUPERVISION_INPUT_ROW * 0x30;
    const counterByte = 0x4000 + SUPERVISION_COUNTER_ROW * 0x30 + 1;
    code.push(0xa9, 0x4f, 0x8d, 0x12, 0x20); // channel 1 on, volume 15
    code.push(0xa9, 0x10, 0x8d, 0x13, 0x20); // and a length
    code.push(0xad, 0x20, 0x20); // LDA controls
    code.push(0x8d, inputByte & 0xff, inputByte >> 8); // STA row 20, byte 0
    code.push(0xee, counterByte & 0xff, counterByte >> 8); // INC counter (low)
    code.push(0xd0, 0x03); // BNE +3
    code.push(0xee, (counterByte + 1) & 0xff, (counterByte + 1) >> 8); // INC counter (high)
    code.push(0x4c, loop & 0xff, loop >> 8); // JMP loop
    const rom = new Uint8Array(0x8000).fill(0xff);
    rom.set(code, 0x4000); // $C000 is the last 16 KiB bank
    const rti = 0xc000 + code.length;
    rom[0x4000 + code.length] = 0x40; // RTI for NMI and IRQ
    rom.set([rti & 0xff, rti >> 8, 0x00, 0xc0, rti & 0xff, rti >> 8], 0x7ffa); // NMI, RESET, IRQ
    return rom;
}
