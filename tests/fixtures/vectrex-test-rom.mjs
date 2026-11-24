/*
 * A generated Vectrex test cartridge (no commercial content). After the BIOS's title screen, the
 * program, every frame:
 * - waits for the frame and recalibrates (BIOS Wait_Recal), sets full intensity and draws a square
 *   from the centre (Moveto_d, Draw_VLc);
 * - plays a steady tone on PSG channel A (Sound_Byte: tone period, mixer, volume);
 * - reads the buttons (Read_Btns) and copies their state (Vec_Btn_State, $C80F) to $C880, and
 *   counts frames at $C881.
 */
const WAIT_RECAL = 0xf192;
const INTENSITY_A = 0xf2ab;
const MOVETO_D = 0xf312;
const DRAW_VLC = 0xf3ce;
const READ_BTNS = 0xf1ba;
const SOUND_BYTE = 0xf256;
const BUTTON_STATE = 0xc80f;
export const VECTREX_TEST_BUTTONS = 0xc880;
export const VECTREX_TEST_COUNTER = 0xc881;

const hi = (word) => (word >> 8) & 0xff;
const lo = (word) => word & 0xff;
const jsr = (address) => [0xbd, hi(address), lo(address)];
const ldaImm = (value) => [0x86, value & 0xff];
const ldbImm = (value) => [0xc6, value & 0xff];

export function vectrexTestRom() {
    const header = [
        ...Array.from('g GCE 1982', (character) => character.charCodeAt(0)),
        0x80,
        0xfd, 0x0d, // the BIOS's own title music
        0xf8, 0x50, 0x20, 0xd0, // title height, width, y, x
        ...Array.from('REBIT TEST', (character) => character.charCodeAt(0)),
        0x80,
        0x00,
    ];
    const start = header.length;
    const code = [];
    const loop = start;
    code.push(...jsr(WAIT_RECAL));
    code.push(...ldaImm(0x7f), ...jsr(INTENSITY_A));
    code.push(0xcc, 0x00, 0x00, ...jsr(MOVETO_D)); // LDD #0
    const ldx = code.length;
    code.push(0x8e, 0x00, 0x00, ...jsr(DRAW_VLC)); // LDX #square (patched)
    // tone on channel A: period $0100, mixer enables tone A only, volume 15
    for (const [register, value] of [[0, 0x00], [1, 0x01], [7, 0x3e], [8, 0x0f]]) {
        code.push(...ldaImm(register), ...ldbImm(value), ...jsr(SOUND_BYTE));
    }
    code.push(...jsr(READ_BTNS));
    code.push(0xb6, hi(BUTTON_STATE), lo(BUTTON_STATE)); // LDA Vec_Btn_State
    code.push(0xb7, hi(VECTREX_TEST_BUTTONS), lo(VECTREX_TEST_BUTTONS)); // STA
    code.push(0x7c, hi(VECTREX_TEST_COUNTER), lo(VECTREX_TEST_COUNTER)); // INC
    const branch = code.length;
    code.push(0x7e, hi(loop), lo(loop)); // JMP loop
    void branch;
    const square = start + code.length;
    code[ldx + 1] = hi(square);
    code[ldx + 2] = lo(square);
    // Draw_VLc: the count less one, then (y, x) moves
    code.push(3, 0x40, 0x00, 0x00, 0x40, 0xc0, 0x00, 0x00, 0xc0);
    const rom = new Uint8Array(4096);
    rom.set([...header, ...code], 0);
    return rom;
}
