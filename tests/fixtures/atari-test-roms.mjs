/*
 * Generated Atari test cartridges (no commercial content), one per machine Rebit plays: 2600
 * (stella2014), 5200 (a5200), 7800 (prosystem) and Lynx (handy). Every program does the same:
 * - fills the screen with one background colour: blue at power-on, red while the first fire button
 *   is held, and green once it has been pressed (a latch in RAM, so a state shows where it came from);
 * - plays a steady square tone;
 * - counts frames in RAM and keeps the fire button state next to it (the latch is the byte after).
 * None of these machines has battery saves in Rebit (the emulator cores expose no SAVE_RAM).
 */
import { assemble6502 } from './asm6502.mjs';

/** Where each cartridge keeps its frame counter (the fire button state is the next byte). */
export const ATARI_TEST_COUNTER = {
    // RETRO_MEMORY_SYSTEM_RAM offsets: stella2014 exposes the 128 bytes of RIOT RAM ($80-$FF),
    // prosystem and handy expose the whole 64 KiB address space
    stella2014: 0x00,
    prosystem: 0x1800,
    handy: 0x80,
    // a5200 exposes no memory
    a5200: null,
};

/** Atari 2600: a 4 KiB cartridge drawing a 262-line NTSC frame. */
export function atari2600TestRom() {
    const VSYNC = 0x00;
    const VBLANK = 0x01;
    const WSYNC = 0x02;
    const COLUBK = 0x09;
    const INPT4 = 0x0c;
    const AUDC0 = 0x15;
    const AUDF0 = 0x17;
    const AUDV0 = 0x19;
    const SWCHA = 0x280;
    const { bytes } = assemble6502(0xf000, (a) => {
        a.label('reset');
        a.op('SEI');
        a.op('CLD');
        a.op('LDX', '#', 0xff);
        a.op('TXS');
        a.op('LDA', '#', 0);
        a.op('TAX');
        a.label('clear'); // TIA registers and RAM
        a.op('STA', 'zp,X', 0);
        a.op('INX');
        a.op('BNE', 'rel', 'clear');
        a.op('LDA', '#', 4); // pure tone
        a.op('STA', 'zp', AUDC0);
        a.op('LDA', '#', 0x08);
        a.op('STA', 'zp', AUDF0);
        a.op('LDA', '#', 0x0f);
        a.op('STA', 'zp', AUDV0);
        a.label('frame');
        a.op('LDA', '#', 2);
        a.op('STA', 'zp', WSYNC);
        a.op('STA', 'zp', VSYNC);
        a.op('STA', 'zp', WSYNC);
        a.op('STA', 'zp', WSYNC);
        a.op('STA', 'zp', WSYNC);
        a.op('LDA', '#', 0);
        a.op('STA', 'zp', VSYNC);
        a.op('LDX', '#', 37);
        a.label('vblank');
        a.op('STA', 'zp', WSYNC);
        a.op('DEX');
        a.op('BNE', 'rel', 'vblank');
        a.op('INC', 'zp', 0x80);
        a.op('LDA', '#', 0x9a); // blue
        a.op('LDX', 'zp', 0x82); // the latch
        a.op('BEQ', 'rel', 'fire');
        a.op('LDA', '#', 0xc8); // green
        a.label('fire');
        a.op('BIT', 'zp', INPT4); // bit 7 clear while the fire button is held
        a.op('BMI', 'rel', 'colour');
        a.op('LDA', '#', 0x44); // red
        a.op('STA', 'zp', 0x82);
        a.label('colour');
        a.op('STA', 'zp', COLUBK);
        a.op('STA', 'zp', 0x81);
        a.op('LDA', 'abs', SWCHA);
        a.op('STA', 'zp', 0x83);
        a.op('LDA', '#', 0);
        a.op('STA', 'zp', VBLANK);
        a.op('LDX', '#', 192);
        a.label('visible');
        a.op('STA', 'zp', WSYNC);
        a.op('DEX');
        a.op('BNE', 'rel', 'visible');
        a.op('LDA', '#', 2);
        a.op('STA', 'zp', VBLANK);
        a.op('LDX', '#', 30);
        a.label('overscan');
        a.op('STA', 'zp', WSYNC);
        a.op('DEX');
        a.op('BNE', 'rel', 'overscan');
        a.op('JMP', 'abs', 'frame');
    });
    const rom = new Uint8Array(4096);
    rom.set(bytes, 0);
    rom.set([0x00, 0xf0, 0x00, 0xf0], 0xffc); // RESET and IRQ/BRK → $F000
    return rom;
}

/** Atari 5200: a 32 KiB cartridge ($4000-$BFFF) that the BIOS starts directly ($BFFD = $FF). */
export function atari5200TestRom() {
    const COLBK = 0xc01a;
    const TRIG0 = 0xc010;
    const DMACTL = 0xd400;
    const VCOUNT = 0xd40b;
    const NMIEN = 0xd40e;
    const AUDF1 = 0xe800;
    const AUDC1 = 0xe801;
    const AUDCTL = 0xe808;
    const SKCTL = 0xe80f;
    const { bytes } = assemble6502(0x4000, (a) => {
        a.op('SEI');
        a.op('CLD');
        a.op('LDX', '#', 0xff);
        a.op('TXS');
        a.op('LDA', '#', 0);
        a.op('STA', 'abs', NMIEN); // no BIOS interrupts
        a.op('STA', 'abs', DMACTL); // no playfield: the background colour fills the screen
        a.op('STA', 'zp', 0x80);
        a.op('STA', 'zp', 0x82);
        a.op('STA', 'abs', AUDCTL);
        a.op('LDA', '#', 3);
        a.op('STA', 'abs', SKCTL);
        a.op('LDA', '#', 0x40);
        a.op('STA', 'abs', AUDF1);
        a.op('LDA', '#', 0xaf); // pure tone, volume 15
        a.op('STA', 'abs', AUDC1);
        a.label('frame');
        a.op('LDA', 'abs', VCOUNT);
        a.op('CMP', '#', 100);
        a.op('BNE', 'rel', 'frame');
        a.label('line');
        a.op('LDA', 'abs', VCOUNT);
        a.op('CMP', '#', 100);
        a.op('BEQ', 'rel', 'line');
        a.op('INC', 'zp', 0x80);
        a.op('LDA', '#', 0x94); // blue
        a.op('LDX', 'zp', 0x82); // the latch
        a.op('BEQ', 'rel', 'fire');
        a.op('LDA', '#', 0xc8); // green
        a.label('fire');
        a.op('LDX', 'abs', TRIG0); // 0 while fire 1 is held
        a.op('BNE', 'rel', 'colour');
        a.op('LDA', '#', 0x34); // red
        a.op('STA', 'zp', 0x82);
        a.label('colour');
        a.op('STA', 'abs', COLBK);
        a.op('STA', 'zp', 0x81);
        a.op('JMP', 'abs', 'frame');
    });
    const rom = new Uint8Array(32 * 1024);
    rom.set(bytes, 0);
    rom[0x7ffd] = 0xff; // skip the BIOS title screen
    rom[0x7ffe] = 0x00; // start address $4000
    rom[0x7fff] = 0x40;
    return rom;
}

/** Atari 7800: a 32 KiB cartridge ($8000-$FFFF) with its .a78 header, in 7800 mode with MARIA on. */
export function atari7800TestRom() {
    const INPTCTRL = 0x01;
    const INPT1 = 0x09;
    const INPT4 = 0x0c;
    const AUDC0 = 0x15;
    const AUDF0 = 0x17;
    const AUDV0 = 0x19;
    const BACKGRND = 0x20;
    const MSTAT = 0x28;
    const DPPH = 0x2c;
    const DPPL = 0x30;
    const CTRL = 0x3c;
    const DLL = 0x1880;
    const DL = 0x1900;
    const { bytes } = assemble6502(0x8000, (a) => {
        a.label('reset');
        a.op('SEI');
        a.op('CLD');
        a.op('LDA', '#', 0x07); // lock 7800 mode, MARIA on, BIOS off
        a.op('STA', 'zp', INPTCTRL);
        a.op('LDA', '#', 0x7f); // DMA off while setting up
        a.op('STA', 'zp', CTRL);
        a.op('LDX', '#', 0xff);
        a.op('TXS');
        a.op('LDA', '#', 0);
        a.op('STA', 'abs', 0x1800);
        a.op('STA', 'abs', 0x1801);
        a.op('STA', 'abs', 0x1802);
        a.op('STA', 'abs', DL); // an empty display list: every line shows the background colour
        a.op('STA', 'abs', DL + 1);
        a.op('LDX', '#', 0);
        a.label('dll'); // 16 zones of 16 lines, all pointing at the empty display list
        a.op('LDA', '#', 0x0f);
        a.op('STA', 'abs,X', DLL);
        a.op('INX');
        a.op('LDA', '#', DL >> 8);
        a.op('STA', 'abs,X', DLL);
        a.op('INX');
        a.op('LDA', '#', DL & 0xff);
        a.op('STA', 'abs,X', DLL);
        a.op('INX');
        a.op('CPX', '#', 48);
        a.op('BNE', 'rel', 'dll');
        a.op('LDA', '#', DLL >> 8);
        a.op('STA', 'zp', DPPH);
        a.op('LDA', '#', DLL & 0xff);
        a.op('STA', 'zp', DPPL);
        a.op('LDA', '#', 4); // TIA pure tone
        a.op('STA', 'zp', AUDC0);
        a.op('LDA', '#', 0x08);
        a.op('STA', 'zp', AUDF0);
        a.op('LDA', '#', 0x0f);
        a.op('STA', 'zp', AUDV0);
        a.op('LDA', '#', 0x40); // DMA on, 160A
        a.op('STA', 'zp', CTRL);
        a.label('frame');
        a.op('BIT', 'zp', MSTAT); // bit 7 set during vertical blank
        a.op('BMI', 'rel', 'frame');
        a.label('visible');
        a.op('BIT', 'zp', MSTAT);
        a.op('BPL', 'rel', 'visible');
        a.op('INC', 'abs', 0x1800);
        a.op('LDA', '#', 0x94); // blue
        a.op('LDX', 'abs', 0x1802); // the latch
        a.op('BEQ', 'rel', 'fire');
        a.op('LDA', '#', 0xc8); // green
        a.label('fire');
        a.op('BIT', 'zp', INPT4); // one-button mode: bit 7 clear while held
        a.op('BPL', 'rel', 'pressed');
        a.op('BIT', 'zp', INPT1); // two-button mode: bit 7 set while button 1 is held
        a.op('BMI', 'rel', 'pressed');
        a.op('JMP', 'abs', 'store');
        a.label('pressed');
        a.op('LDA', '#', 0x34); // red
        a.op('STA', 'abs', 0x1802);
        a.label('store');
        a.op('STA', 'zp', BACKGRND);
        a.op('STA', 'abs', 0x1801);
        a.op('JMP', 'abs', 'frame');
        a.label('nmi');
        a.op('RTI');
    });
    const rom = new Uint8Array(32 * 1024);
    rom.set(bytes, 0);
    const nmi = 0x8000 + bytes.length - 1;
    rom.set([nmi & 0xff, nmi >> 8, 0x00, 0x80, nmi & 0xff, nmi >> 8], 0x7ffa); // NMI, RESET, IRQ
    const header = new Uint8Array(128);
    header[0] = 1;
    header.set(new TextEncoder().encode('ATARI7800'), 1);
    header.set(new TextEncoder().encode('Rebit Recore test'), 17);
    new DataView(header.buffer).setUint32(49, rom.length, false);
    header[55] = 1; // joystick
    header[56] = 1;
    header.set(new TextEncoder().encode('ACTUAL CART DATA STARTS HERE'), 100);
    const file = new Uint8Array(header.length + rom.length);
    file.set(header, 0);
    file.set(rom, header.length);
    return file;
}

/*
 * Lynx: the cartridge starts with cc65's encrypted boot loader (Karri Kaksonen, cc65
 * libsrc/lynx/bootldr.s, zlib licence), which the Lynx boot ROM (or Handy's replacement when there
 * is no BIOS) decrypts to $0200. It reads the next 151 bytes of the cartridge to $FB68 and jumps
 * there: those bytes are the test program.
 */
const LYNX_ENCRYPTED_LOADER = [
    0xff, 0xb6, 0xbb, 0x82, 0xd5, 0x9f, 0x48, 0xcf, 0x23, 0x37, 0x8e, 0x07, 0x38, 0xf5, 0xb6, 0x30,
    0xd6, 0x2f, 0x12, 0x29, 0x9f, 0x43, 0x5b, 0x2e, 0xf5, 0x66, 0x5c, 0xdb, 0x93, 0x1a, 0x78, 0x55,
    0x5e, 0xc9, 0x0d, 0x72, 0x1b, 0xe9, 0xd8, 0x4d, 0x2f, 0xe4, 0x95, 0xc0, 0x4f, 0x7f, 0x1b, 0x66,
    0x8b, 0xa7, 0xfc, 0x21,
];

/** Atari Lynx: a 64 KiB .lnx cartridge (256-byte pages). */
export function lynxTestRom() {
    const JOYSTICK = 0xfcb0;
    const TIM2CNT = 0xfd0a;
    const AUD0VOL = 0xfd20;
    const AUD0SHFTFB = 0xfd21;
    const AUD0L8SHFT = 0xfd23;
    const AUD0TBACK = 0xfd24;
    const AUD0CTL = 0xfd25;
    const MSTEREO = 0xfd50;
    const DISPCTL = 0xfd92;
    const DISPADRL = 0xfd94;
    const DISPADRH = 0xfd95;
    const GREEN0 = 0xfda0;
    const BLUERED0 = 0xfdb0;
    const { bytes } = assemble6502(0xfb68, (a) => {
        a.op('SEI');
        a.op('LDA', '#', 0x00); // the screen at $C000: RAM the boot cleared, so every pixel is pen 0
        a.op('STA', 'abs', DISPADRL);
        a.op('LDA', '#', 0xc0);
        a.op('STA', 'abs', DISPADRH);
        a.op('LDA', '#', 0x0d); // colour, 4 bits per pixel, display DMA on
        a.op('STA', 'abs', DISPCTL);
        a.op('STZ', 'abs', MSTEREO);
        a.op('LDA', '#', 0x40);
        a.op('STA', 'abs', AUD0VOL);
        a.op('LDA', '#', 0x01); // feedback from bit 0 only: the output toggles at every borrow
        a.op('STA', 'abs', AUD0SHFTFB);
        a.op('STZ', 'abs', AUD0L8SHFT);
        a.op('LDA', '#', 0x40);
        a.op('STA', 'abs', AUD0TBACK);
        a.op('LDA', '#', 0x1a); // reload, count, 4 µs clock
        a.op('STA', 'abs', AUD0CTL);
        a.label('frame');
        a.op('LDA', 'abs', TIM2CNT); // the line counter
        a.op('CMP', '#', 50);
        a.op('BNE', 'rel', 'frame');
        a.label('line');
        a.op('LDA', 'abs', TIM2CNT);
        a.op('CMP', '#', 50);
        a.op('BEQ', 'rel', 'line');
        a.op('INC', 'zp', 0x80);
        a.op('LDX', '#', 0x00); // green level
        a.op('LDA', 'abs', JOYSTICK);
        a.op('AND', '#', 0x01); // A
        a.op('STA', 'zp', 0x81);
        a.op('BEQ', 'rel', 'released');
        a.op('STA', 'zp', 0x82); // the latch
        a.op('LDA', '#', 0x0f); // red
        a.op('BRA', 'rel', 'colour');
        a.label('released');
        a.op('LDA', '#', 0xf0); // blue
        a.op('LDY', 'zp', 0x82);
        a.op('BEQ', 'rel', 'colour');
        a.op('LDX', '#', 0x0f); // green
        a.op('LDA', '#', 0x00);
        a.label('colour');
        a.op('STA', 'abs', BLUERED0);
        a.op('STX', 'abs', GREEN0);
        a.op('BRA', 'rel', 'frame');
    });
    if (bytes.length > 151) throw new Error(`Lynx test program is ${bytes.length} bytes; the boot loader reads 151`);
    const cart = new Uint8Array(64 * 1024);
    cart.set(LYNX_ENCRYPTED_LOADER, 0);
    cart.set(bytes, LYNX_ENCRYPTED_LOADER.length);
    const header = new Uint8Array(64);
    header.set(new TextEncoder().encode('LYNX'), 0);
    const view = new DataView(header.buffer);
    view.setUint16(4, 0x100, true); // bank 0 page size
    view.setUint16(6, 0, true);
    view.setUint16(8, 1, true); // version
    header.set(new TextEncoder().encode('Rebit Recore test'), 10);
    header.set(new TextEncoder().encode('Rebit'), 42);
    const file = new Uint8Array(header.length + cart.length);
    file.set(header, 0);
    file.set(cart, header.length);
    return file;
}
