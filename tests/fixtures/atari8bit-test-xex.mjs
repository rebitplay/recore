/*
 * A generated Atari 8-bit executable (.xex, no commercial content). It loads at $3000 and runs from
 * there (RUNAD). It sets a red background (COLOR4), starts a steady tone on POKEY channel 1, then
 * once per frame (when RTCLOK at $14 ticks) copies the OS shadows into page 6:
 * - STICK0 ($0278) to $0600;
 * - STRIG0 ($0284) to $0601;
 * - CONSOL ($D01F: Start/Select/Option, active low) to $0602;
 * - a frame counter at $0603;
 * - CH ($02FC, the last key code; $FF when none) to $0604.
 */
export const ATARI8_TEST = { stick: 0x600, trigger: 0x601, consol: 0x602, counter: 0x603, key: 0x604 };
export const ATARI8_BACKGROUND = 0x46;

export function atari8bitTestXex() {
    const start = 0x3000;
    const code = [
        0xa9, ATARI8_BACKGROUND, 0x8d, 0xc8, 0x02, // LDA #$46 / STA COLOR4
        0xa9, 0x00, 0x8d, 0x08, 0xd2, // AUDCTL = 0
        0xa9, 0x03, 0x8d, 0x0f, 0xd2, // SKCTL = 3
        0xa9, 0x40, 0x8d, 0x00, 0xd2, // AUDF1
        0xa9, 0xaf, 0x8d, 0x01, 0xd2, // AUDC1: pure tone, volume 15
    ];
    const loop = start + code.length;
    code.push(0xa5, 0x14); // LDA RTCLOK+2
    code.push(0xc5, 0x14, 0xf0, 0xfc); // wait: CMP $14 / BEQ wait
    for (const [from, to] of [[0x0278, 0x600], [0x0284, 0x601], [0xd01f, 0x602], [0x02fc, 0x604]]) {
        code.push(0xad, from & 0xff, from >> 8, 0x8d, to & 0xff, to >> 8);
    }
    code.push(0xee, 0x03, 0x06); // INC $0603
    code.push(0xa9, 0xaf, 0x8d, 0x01, 0xd2); // keep the tone on (the OS may silence channel 1)
    code.push(0x4c, loop & 0xff, loop >> 8); // JMP loop
    const end = start + code.length - 1;
    return Uint8Array.from([
        0xff, 0xff, start & 0xff, start >> 8, end & 0xff, end >> 8, ...code,
        0xe0, 0x02, 0xe1, 0x02, start & 0xff, start >> 8, // RUNAD
    ]);
}

/**
 * A generated single-density boot disk (.atr): the boot sector loads at $0700, and the OS calls $0706,
 * which writes $A5 to $0605 and sets a blue background, then waits forever.
 */
export const ATARI8_DISK_MARKER = { address: 0x605, value: 0xa5 };

export function atari8bitTestAtr() {
    const sectors = 720;
    const header = new Uint8Array(16);
    const paragraphs = (sectors * 128) / 16;
    header.set([0x96, 0x02, paragraphs & 0xff, (paragraphs >> 8) & 0xff, 0x80, 0x00, (paragraphs >> 16) & 0xff]);
    const disk = new Uint8Array(16 + sectors * 128);
    disk.set(header, 0);
    const boot = [
        0x00, 0x01, 0x00, 0x07, 0x06, 0x07, // flags, 1 sector, load $0700, init $0706
        0xa9, 0xa5, 0x8d, 0x05, 0x06, // LDA #$A5 / STA $0605
        0xa9, 0x86, 0x8d, 0xc8, 0x02, // LDA #$86 / STA COLOR4
        0x4c, 0x10, 0x07, // JMP $0710 (here)
    ];
    disk.set(boot, 16);
    return disk;
}
