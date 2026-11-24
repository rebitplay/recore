/*
 * A generated Famicom Disk System test disk (no commercial content), in fwNES .fds format.
 *
 * The FDS BIOS boots a disk only if it carries the Nintendo license screen (the "KYODAKU-" file,
 * loaded to PPU $2800), which the BIOS compares with its own 224 bytes at $ED37. Rather than keep
 * them here, fdsTestDisk() takes them from the BIOS the test is given.
 *
 * The program (loaded to $6000, started through the reset vector the disk loads to $DFFC):
 * - copies its "saved" byte ($6100, part of the disk file) to RAM $02, so a disk image restored
 *   through SAVE_RAM before boot shows up in RAM;
 * - clears the name table with the BIOS font's blank tile, sets the backdrop to $21 (light blue)
 *   and enables background rendering and NMI;
 * - plays a steady square wave on APU pulse 1;
 * - on every NMI: increments RAM $00, stores the A button in RAM $01 and the drive status
 *   ($4032; bit 0 set when no disk is in) in RAM $03.
 */
export const FDS_TEST_BACKDROP = 0x21;
/** Where the saved byte is in the side's data (side offset of the PRG file's byte $6100). */
export const FDS_TEST_SAVED_BYTE = 0x5a;
const SIDE_BYTES = 65500;
const KYODAKU_OFFSET = 0xed37 - 0xe000;
const KYODAKU_BYTES = 0xe0;

const program = [
    // reset at $6000
    0x78, //             SEI
    0xd8, //             CLD
    0xa2, 0xff, //       LDX #$FF
    0x9a, //             TXS
    0xad, 0x00, 0x61, // LDA $6100 (the saved byte)
    0x85, 0x02, //       STA $02
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x00, 0x20, // STA $2000
    0x8d, 0x01, 0x20, // STA $2001
    0x8d, 0x22, 0x40, // STA $4022 (no disk timer IRQ)
    0x2c, 0x02, 0x20, // vbl1: BIT $2002
    0x10, 0xfb, //       BPL vbl1
    0x2c, 0x02, 0x20, // vbl2: BIT $2002
    0x10, 0xfb, //       BPL vbl2
    // clear $2000-$23FF with tile $24 (the BIOS font's space)
    0xa9, 0x20, //       LDA #$20
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x06, 0x20, // STA $2006
    0xa2, 0x04, //       LDX #4
    0xa0, 0x00, //       LDY #0
    0xa9, 0x24, //       LDA #$24
    0x8d, 0x07, 0x20, // fill: STA $2007
    0xc8, //             INY
    0xd0, 0xfa, //       BNE fill
    0xca, //             DEX
    0xd0, 0xf7, //       BNE fill
    // backdrop
    0xa9, 0x3f, //       LDA #$3F
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x06, 0x20, // STA $2006
    0xa9, FDS_TEST_BACKDROP, // LDA #$21
    0x8d, 0x07, 0x20, // STA $2007
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x05, 0x20, // STA $2005
    0x8d, 0x05, 0x20, // STA $2005
    0xa9, 0x08, //       LDA #$08 (show background)
    0x8d, 0x01, 0x20, // STA $2001
    // tone
    0xa9, 0x01, //       LDA #$01
    0x8d, 0x15, 0x40, // STA $4015
    0xa9, 0xbf, //       LDA #$BF
    0x8d, 0x00, 0x40, // STA $4000
    0xa9, 0xfd, //       LDA #$FD
    0x8d, 0x02, 0x40, // STA $4002
    0xa9, 0x00, //       LDA #$00
    0x8d, 0x03, 0x40, // STA $4003
    // the BIOS's NMI handler jumps through the vector $0100 picks: $C0 → $DFFA
    0xa9, 0xc0, //       LDA #$C0
    0x8d, 0x00, 0x01, // STA $0100
    0xa9, 0x80, //       LDA #$80 (NMI on)
    0x8d, 0x00, 0x20, // STA $2000
    0x4c, null, null, // loop: JMP loop (patched below)
    // nmi
    0xe6, 0x00, //       INC $00
    0xa9, 0x01, //       LDA #1
    0x8d, 0x16, 0x40, // STA $4016
    0xa9, 0x00, //       LDA #0
    0x8d, 0x16, 0x40, // STA $4016
    0xad, 0x16, 0x40, // LDA $4016
    0x29, 0x01, //       AND #1
    0x85, 0x01, //       STA $01
    0xad, 0x32, 0x40, // LDA $4032
    0x85, 0x03, //       STA $03
    0x40, //             RTI (also the IRQ handler)
];

function assemble() {
    const code = program.slice();
    const loop = code.indexOf(null) - 1; // the JMP opcode
    const loopAddress = 0x6000 + loop;
    code[loop + 1] = loopAddress & 0xff;
    code[loop + 2] = loopAddress >> 8;
    const nmi = 0x6000 + loop + 3;
    const rti = 0x6000 + code.length - 1;
    const prg = new Uint8Array(0x101);
    prg.set(code, 0);
    if (code.length > 0x100) throw new Error('FDS test program is too long');
    prg[0x100] = FDS_TEST_SAVED_BYTE;
    // $DFF6: NMI 1, NMI 2, NMI 3, reset, IRQ
    const vectors = new Uint8Array(10);
    [nmi, nmi, nmi, 0x6000, rti].forEach((address, index) => {
        vectors[index * 2] = address & 0xff;
        vectors[index * 2 + 1] = address >> 8;
    });
    return { prg, vectors };
}

/**
 * The disk, one side (with the 16-byte fwNES header), and where its saved byte is in the side.
 * `bios` is the 8 KiB FDS BIOS (disksys.rom), for the license screen.
 */
export function fdsTestDisk(bios) {
    if (!bios || bios.length !== 8192) throw new Error('fdsTestDisk needs the 8 KiB FDS BIOS');
    const { prg, vectors } = assemble();
    const ascii = (text) => Array.from(text, (character) => character.charCodeAt(0));
    const side = new Uint8Array(SIDE_BYTES);
    let offset = 0;
    const put = (bytes) => {
        side.set(bytes, offset);
        offset += bytes.length;
    };
    // block 1: disk info
    const info = new Uint8Array(56);
    info.set([0x01, ...ascii('*NINTENDO-HVC*'), 0x00, ...ascii('RBT'), 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    info.set([0xff, 0xff, 0xff, 0xff, 0xff, 0x61, 0x01, 0x01, 0x49, 0x61, 0x00, 0x00, 0x02], 26);
    put(info);
    const files = [
        { name: 'KYODAKU-', address: 0x2800, type: 2, data: bios.subarray(KYODAKU_OFFSET, KYODAKU_OFFSET + KYODAKU_BYTES) },
        { name: 'RBTPRG  ', address: 0x6000, type: 0, data: prg },
        { name: 'RBTVEC  ', address: 0xdff6, type: 0, data: vectors },
    ];
    // block 2: file amount
    put([0x02, files.length]);
    let savedOffset = -1;
    files.forEach((file, number) => {
        // block 3: file header (all boot files: id 0 ≤ the boot read code)
        put([
            0x03,
            number,
            0x00,
            ...ascii(file.name),
            file.address & 0xff,
            file.address >> 8,
            file.data.length & 0xff,
            file.data.length >> 8,
            file.type,
        ]);
        // block 4: file data
        put([0x04]);
        if (file.name === 'RBTPRG  ') savedOffset = offset + 0x100;
        put(file.data);
    });
    const disk = new Uint8Array(16 + SIDE_BYTES);
    disk.set([0x46, 0x44, 0x53, 0x1a, 1], 0);
    disk.set(side, 16);
    return { disk, savedOffset };
}
