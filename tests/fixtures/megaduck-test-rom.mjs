/*
 * A generated Mega Duck cartridge (32 KiB, no commercial content). The Duck has no boot ROM and starts at
 * $0000; its I/O registers sit at other addresses than the Game Boy's (LCDC $FF10, BGP $FF1B, NR52 $FF45...).
 * Its LCDC bits differ too (BG enable is bit 6). The program fills tile 0 with colour 3 (black), turns the LCD on, starts a square wave on channel 1, then
 * forever reads the joypad: directions into the high nibble and buttons into the low nibble of $C000
 * (active low), and counts loops at $C001-$C002.
 */
export const DUCK_TEST = { input: 0x0000, counter: 0x0001 }; // offsets into work RAM ($C000)

export function megaDuckTestRom() {
    const ldh = (register, value) => [0x3e, value, 0xe0, register]; // LD A,n / LDH (n),A
    const code = [
        0xf3, 0x31, 0xff, 0xdf, // DI, LD SP,$DFFF
        ...ldh(0x10, 0x00), // LCD off
        0x21, 0x00, 0x80, 0x3e, 0xff, 0x06, 0x10, 0x22, 0x05, 0x20, 0xfc, // tile 0 = 16 x $FF
        ...ldh(0x1b, 0xe4), // BGP
        ...ldh(0x10, 0xd0), // LCD on (bit 7), BG on (the Duck's bit 6), tiles at $8000 (bit 4)
        ...ldh(0x45, 0x80), ...ldh(0x44, 0x77), ...ldh(0x46, 0xff), // NR52, NR50, NR51
        ...ldh(0x22, 0x80), ...ldh(0x21, 0xf0), ...ldh(0x23, 0x00), ...ldh(0x24, 0x87), // NR11 NR12 NR13 NR14
    ];
    const loop = code.length;
    code.push(
        ...ldh(0x00, 0x20), 0xf0, 0x00, 0xf0, 0x00, 0xe6, 0x0f, 0xcb, 0x37, 0x47, // directions -> B (high nibble)
        ...ldh(0x00, 0x10), 0xf0, 0x00, 0xf0, 0x00, 0xe6, 0x0f, 0xb0, 0xea, 0x00, 0xc0, // | buttons -> ($C000)
        0x21, 0x01, 0xc0, 0x34, 0x20, 0x02, 0x23, 0x34, // INC ($C001), carry into ($C002)
    );
    code.push(0x18, (loop - (code.length + 2)) & 0xff); // JR loop
    const rom = new Uint8Array(0x8000);
    rom.set(code, 0);
    return rom;
}
