/*
 * A generated Odyssey 2 / Videopac cartridge (2 KiB, no commercial content). The cartridge maps at $0400,
 * where the BIOS starts it. The 8048 program starts a tone (the VDC's sound shift register), then forever: selects joystick 1 (P1 = $18, P2 = 1), reads it from the bus
 * (INS A,BUS; active low) into internal RAM $20, and counts loops at $21.
 */
export const O2_TEST = { joystick: 0x20, counter: 0x21 };

export function odyssey2TestRom() {
    const code = [
        0x15, // DIS I
        0x35, // DIS TCNTI
        0x23, 0x10, 0x39, // P1 = $10: the VDC on the external bus
        // a square-ish tone: the sound shift register ($A7-$A9) holds $AA, sound on at volume 15 ($AA)
        ...[0xa7, 0xa8, 0xa9].flatMap((register) => [0xb8, register, 0x23, 0xaa, 0x90]), // MOV R0,#r / MOV A,#$AA / MOVX @R0,A
        0xb8, 0xaa, 0x23, 0x8f, 0x90,
        0xb9, O2_TEST.counter, // MOV R1,#$21
        0xb8, O2_TEST.joystick, // MOV R0,#$20
    ];
    const loop = 0x400 + code.length;
    code.push(
        0x23, 0x18, 0x39, // MOV A,#$18 / OUTL P1,A
        0x23, 0x01, 0x3a, // MOV A,#$01 / OUTL P2,A
        0x08, // INS A,BUS
        0xa0, // MOV @R0,A
        0x11, // INC @R1
        0x04 | (((loop >> 8) & 7) << 5), loop & 0xff, // JMP loop
    );
    // the cartridge maps at $0400: its offset 0 is the entry point
    const rom = new Uint8Array(0x800).fill(0x00);
    rom.set(code, 0);
    return rom;
}
