/*
 * A generated Atari Jaguar test cartridge (no commercial content): a 1 MiB cart whose vector at
 * $800404 points at $802000. The 68000 program, forever:
 * - selects each of joypad port 1's four rows (JOYSTICK $F14000, row nibbles $E $D $B $7) and
 *   stores the JOYSTICK and JOYBUTS ($F14002) words it reads at JAGUAR_TEST_PAD + row * 4;
 * - counts loops at JAGUAR_TEST_COUNTER.
 * Main RAM is the core's SYSTEM_RAM, so the test reads both straight from memory.
 */
export const JAGUAR_TEST_PAD = 0x100000;
export const JAGUAR_TEST_COUNTER = 0x100020;
export const JAGUAR_TEST_ROWS = [0xe, 0xd, 0xb, 0x7];

const word = (value) => [(value >> 8) & 0xff, value & 0xff];
const long = (value) => [...word(value >>> 16), ...word(value & 0xffff)];

export function jaguarTestCart() {
    const code = [];
    code.push(0x46, 0xfc, 0x27, 0x00); // move.w #$2700,sr
    code.push(0x4f, 0xf9, ...long(0x1fff00)); // lea $1fff00,a7
    const loop = code.length;
    JAGUAR_TEST_ROWS.forEach((nibble, row) => {
        code.push(0x33, 0xfc, ...word(0x81f0 | nibble), ...long(0xf14000)); // move.w #row,JOYSTICK
        code.push(0x30, 0x39, ...long(0xf14000)); // move.w JOYSTICK,d0
        code.push(0x33, 0xc0, ...long(JAGUAR_TEST_PAD + row * 4)); // move.w d0,pad
        code.push(0x30, 0x39, ...long(0xf14002)); // move.w JOYBUTS,d0
        code.push(0x33, 0xc0, ...long(JAGUAR_TEST_PAD + row * 4 + 2));
    });
    code.push(0x52, 0xb9, ...long(JAGUAR_TEST_COUNTER)); // addq.l #1,counter
    code.push(0x60, 0x00, ...word((loop - (code.length + 2)) & 0xffff)); // bra.w loop
    const cart = new Uint8Array(1 << 20).fill(0xff);
    cart.set(long(0x1fff00), 0x400);
    cart.set(long(0x802000), 0x404);
    cart.set(code, 0x2000);
    return cart;
}
