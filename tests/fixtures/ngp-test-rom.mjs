/* Original, hand-assembled TLCS-900H test cartridge; no third-party ROM bytes.
 * A frame counter lives at $4000, the input byte at $4002, the flash byte read on
 * boot at $4003, and the save buffer at $4100. Holding any button increments the
 * counter twice and writes a new value to cartridge flash through VECT_FLASHWRITE.
 * The background is blue initially, red while pressed, green after a save/reload.
 */
export const NGP_TEST_RAM = { counter: 0, input: 2, restored: 3, save: 0x100 };
export function ngpTestRom({ color = true, flashOffset = 0x10000 } = {}) {
    const rom = new Uint8Array(128 * 1024).fill(0xff);
    const header = new DataView(rom.buffer);
    rom.set(new TextEncoder().encode('REBIT ORIGINAL TEST CARTRIDGE'), 0);
    header.setUint32(0x1c, 0x200040, true);
    header.setUint16(0x20, 0, true);
    rom[0x22] = 0;
    rom[0x23] = color ? 0x10 : 0;
    rom.set(new TextEncoder().encode('RECORE TEST '), 0x24);
    rom.fill(0, 0x30, 0x40);
    const bytes = [], labels = new Map(), jumps = [];
    const emit = (...values) => bytes.push(...values.map((v) => v & 255));
    const word = (value) => [value & 255, (value >> 8) & 255];
    const label = (name) => labels.set(name, bytes.length);
    const jr = (condition, name) => { emit(0x70 | condition, 0, 0); jumps.push([bytes.length - 2, name]); };
    const ld = (address, value) => emit(0xf1, ...word(address), 0x00, value); // LD (nn),n
    const ldw = (address, value) => emit(0xf1, ...word(address), 0x02, ...word(value));
    const cp = (address, value) => emit(0xc1, ...word(address), 0x3f, value);
    const inc = (address, wide = false) => emit(wide ? 0xd1 : 0xc1, ...word(address), 0x61);
    const copy = (from, to) => emit(0xc2, from, from >> 8, from >> 16, 0x19, ...word(to));
    emit(0x17, 3); // LDF 3: BIOS arguments live in register bank 3
    ldw(0x4000, 0); ld(0x4002, 0); ld(0x4100, 0);
    copy(0x200000 + flashOffset, 0x4003); // observes a save loaded before the cartridge starts
    ld(0x8000, 0); ld(0x8004, 160); ld(0x8005, 152);
    ld(0x8118, 0x80); ldw(0x83e0, 0x0f00); // blue background palette
    ld(0xb9, 0xaa); ld(0xb8, 0x55); // Z80 off, PSG enabled
    for (const port of [0xa0, 0xa1]) for (const value of [0x80, 0x10, 0x90]) ld(port, value);
    label('frame');
    cp(0x8009, 100); jr(14, 'frame'); // wait for raster line 100
    label('leave'); cp(0x8009, 100); jr(6, 'leave');
    inc(0x4000, true);
    copy(0x6f82, 0x4002);
    cp(0x4002, 0); jr(6, 'released');
    inc(0x4000, true); inc(0x4100);
    ldw(0x83e0, 0x000f); // red
    emit(0x21, 0); // LD A,0: low ROM bank (RA3)
    emit(0x31, 1, 0); // LD BC,1: one 256-byte block (RBC3)
    emit(0x42, flashOffset, flashOffset >> 8, flashOffset >> 16, 0); // LD XDE,$10000: flash offset (XDE3)
    emit(0x43, 0x00, 0x41, 0x00, 0x00); // LD XHL,$4100: source buffer (XHL3)
    emit(0x1d, 0xd8, 0x6f, 0xff); // CALL $FF6FD8: HLE flash-write vector
    jr(8, 'frame');
    label('released');
    cp(0x4100, 0); jr(14, 'saved');
    cp(0x4003, 0xff); jr(14, 'saved');
    ldw(0x83e0, 0x0f00); jr(8, 'frame');
    label('saved'); ldw(0x83e0, 0x00f0); jr(8, 'frame');
    for (const [at, name] of jumps) {
        if (!labels.has(name)) throw new Error(`Unknown label ${name}`);
        const offset = labels.get(name) - (at + 2);
        bytes[at] = offset & 255; bytes[at + 1] = (offset >> 8) & 255;
    }
    rom.set(bytes, 0x40);
    return rom;
}
