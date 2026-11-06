/*
 * A generated Commodore 64 test program (6502 machine code behind a BASIC `SYS` line) and the
 * three content formats Rebit's C64 players use: the bare .prg, a .d64 floppy and a .t64 tape.
 * No commercial content: every byte is built here.
 *
 * The program, once per frame (raster line 248):
 * - counts frames in $C000 (states and determinism read it from SYSTEM_RAM),
 * - stores CIA 1 port A ($DC00, joystick port 2, active low) in $C001 and port B ($DC01,
 *   joystick port 1) in $C003, and the KERNAL's current key ($CB, $40 = none) in $C002,
 * - paints the border and background: blue idle, red while fire is held on port 2, green for up,
 *   yellow while A is held on the keyboard, purple for fire on port 1,
 * - plays a constant sawtooth on SID voice 1, so a running machine is audible.
 */

export const C64_LOAD_ADDRESS = 0x0801;
export const C64_COUNTER = 0xc000;
export const C64_PORT2 = 0xc001;
export const C64_KEY = 0xc002;
export const C64_PORT1 = 0xc003;
/** KERNAL keyboard matrix code of A ($CB). */
export const C64_KEY_A = 0x0a;
export const C64_KEY_NONE = 0x40;
/** VIC-II colour indexes the program paints. */
export const C64_COLOR = { idle: 6, fire: 2, up: 5, keyA: 7, port1Fire: 4 };
/** Pepto's VIC-II palette as VICE's default renders the five colours (approximate, for tolerances). */
export const C64_RGB = {
    6: [0x35, 0x28, 0x79],
    2: [0x68, 0x37, 0x2b],
    5: [0x58, 0x8d, 0x43],
    7: [0xb8, 0xc7, 0x6f],
    4: [0x6f, 0x3d, 0x86],
};

/** The program as a .prg: load address, BASIC "10 SYS2061", machine code at $080D. */
export function c64TestPrg() {
    const basic = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];
    const code = [];
    const at = () => 0x080d + code.length;
    const emit = (...bytes) => code.push(...bytes);
    // SID voice 1: volume 15, attack 0 / decay 0, sustain 15 / release 0, ~440 Hz sawtooth
    emit(0xa9, 0x0f, 0x8d, 0x18, 0xd4); // LDA #$0F; STA $D418
    emit(0xa9, 0x00, 0x8d, 0x05, 0xd4); // LDA #$00; STA $D405
    emit(0xa9, 0xf0, 0x8d, 0x06, 0xd4); // LDA #$F0; STA $D406
    emit(0xa9, 0x45, 0x8d, 0x00, 0xd4); // LDA #$45; STA $D400
    emit(0xa9, 0x1d, 0x8d, 0x01, 0xd4); // LDA #$1D; STA $D401
    emit(0xa9, 0x21, 0x8d, 0x04, 0xd4); // LDA #$21; STA $D404 (sawtooth + gate)
    emit(0xa9, 0x00, 0x8d, 0x00, 0xc0); // LDA #0; STA $C000
    const loop = at();
    // wait for raster line 248, then for it to pass (one iteration per frame)
    const wait1 = at();
    emit(0xad, 0x12, 0xd0, 0xc9, 0xf8, 0xd0, 0x100 - 7); // LDA $D012; CMP #$F8; BNE wait1
    const wait2 = at();
    emit(0xad, 0x12, 0xd0, 0xc9, 0xf8, 0xf0, 0x100 - 7); // LDA $D012; CMP #$F8; BEQ wait2
    void wait1;
    void wait2;
    emit(0xee, 0x00, 0xc0); // INC $C000
    emit(0xad, 0x00, 0xdc, 0x8d, 0x01, 0xc0); // LDA $DC00; STA $C001
    emit(0xad, 0x01, 0xdc, 0x8d, 0x03, 0xc0); // LDA $DC01; STA $C003
    emit(0xa5, 0xcb, 0x8d, 0x02, 0xc0); // LDA $CB; STA $C002
    emit(0xa2, C64_COLOR.idle); // LDX #idle
    emit(0xad, 0x01, 0xc0, 0x29, 0x10, 0xd0, 0x02, 0xa2, C64_COLOR.fire); // fire on port 2
    emit(0xad, 0x01, 0xc0, 0x29, 0x01, 0xd0, 0x02, 0xa2, C64_COLOR.up); // up on port 2
    emit(0xad, 0x03, 0xc0, 0x29, 0x10, 0xd0, 0x02, 0xa2, C64_COLOR.port1Fire); // fire on port 1
    emit(0xad, 0x02, 0xc0, 0xc9, C64_KEY_A, 0xd0, 0x02, 0xa2, C64_COLOR.keyA); // A held
    emit(0x8e, 0x20, 0xd0, 0x8e, 0x21, 0xd0); // STX $D020; STX $D021
    emit(0x4c, loop & 0xff, loop >> 8); // JMP loop
    return Uint8Array.from([C64_LOAD_ADDRESS & 0xff, C64_LOAD_ADDRESS >> 8, ...basic, ...code]);
}

const SECTORS_PER_TRACK = (track) => (track <= 17 ? 21 : track <= 24 ? 19 : track <= 30 ? 18 : 17);

function petscii(name, length, pad) {
    const bytes = new Array(length).fill(pad);
    for (let i = 0; i < Math.min(length, name.length); i += 1) bytes[i] = name.toUpperCase().charCodeAt(i);
    return bytes;
}

/**
 * A 35-track .d64 with one PRG file. The file's sectors run from track 1 sector 0 on, chained in
 * order; the BAM marks them used. `diskName` and `fileName` are shown by LOAD"$",8.
 */
export function c64TestD64(prg = c64TestPrg(), { diskName = 'REBIT TEST', fileName = 'REBIT', id = 'RB' } = {}) {
    const offsets = [];
    let offset = 0;
    for (let track = 1; track <= 35; track += 1) {
        offsets[track] = offset;
        offset += SECTORS_PER_TRACK(track) * 256;
    }
    const image = new Uint8Array(offset);
    const sector = (track, index) => image.subarray(offsets[track] + index * 256, offsets[track] + index * 256 + 256);
    const used = new Map();
    const use = (track, index) => {
        if (!used.has(track)) used.set(track, new Set());
        used.get(track).add(index);
    };

    // file data: 254 bytes per sector, chained
    const chunks = [];
    for (let i = 0; i < prg.length; i += 254) chunks.push(prg.subarray(i, i + 254));
    const places = [];
    for (let track = 1, index = 0; places.length < chunks.length; ) {
        places.push([track, index]);
        index += 1;
        if (index >= SECTORS_PER_TRACK(track)) {
            track += 1;
            index = 0;
        }
    }
    chunks.forEach((chunk, i) => {
        const [track, index] = places[i];
        const data = sector(track, index);
        if (i + 1 < chunks.length) {
            data[0] = places[i + 1][0];
            data[1] = places[i + 1][1];
        } else {
            data[0] = 0;
            data[1] = chunk.length + 1;
        }
        data.set(chunk, 2);
        use(track, index);
    });

    // directory (18/1): one PRG entry
    const directory = sector(18, 1);
    directory[0] = 0;
    directory[1] = 0xff;
    directory[2] = 0x82;
    directory[3] = places[0][0];
    directory[4] = places[0][1];
    directory.set(petscii(fileName, 16, 0xa0), 5);
    directory[30] = chunks.length & 0xff;
    directory[31] = chunks.length >> 8;
    use(18, 0);
    use(18, 1);

    // BAM (18/0)
    const bam = sector(18, 0);
    bam[0] = 18;
    bam[1] = 1;
    bam[2] = 0x41;
    for (let track = 1; track <= 35; track += 1) {
        const count = SECTORS_PER_TRACK(track);
        let bits = 0;
        for (let index = 0; index < count; index += 1) if (!used.get(track)?.has(index)) bits |= 1 << index;
        const entry = 4 + (track - 1) * 4;
        bam[entry] = count - (used.get(track)?.size ?? 0);
        bam[entry + 1] = bits & 0xff;
        bam[entry + 2] = (bits >> 8) & 0xff;
        bam[entry + 3] = (bits >> 16) & 0xff;
    }
    bam.set(petscii(diskName, 16, 0xa0), 0x90);
    bam[0xa0] = 0xa0;
    bam[0xa1] = 0xa0;
    bam.set(petscii(id, 2, 0xa0), 0xa2);
    bam[0xa4] = 0xa0;
    bam[0xa5] = 0x32; // "2A"
    bam[0xa6] = 0x41;
    bam.fill(0xa0, 0xa7, 0xab);
    return image;
}

/** A .t64 tape image holding the PRG as its only entry. */
export function c64TestT64(prg = c64TestPrg(), { tapeName = 'REBIT TEST', fileName = 'REBIT' } = {}) {
    const header = new Uint8Array(64 + 32);
    header.set(new TextEncoder().encode('C64 tape image file'), 0);
    header[0x20] = 0x01;
    header[0x21] = 0x01; // version $0101
    header[0x22] = 1; // directory entries
    header[0x24] = 1; // used entries
    header.set(petscii(tapeName, 24, 0x20), 0x28);
    const start = prg[0] | (prg[1] << 8);
    const data = prg.subarray(2);
    const end = start + data.length;
    const entry = header.subarray(64, 96);
    entry[0] = 1; // normal tape file
    entry[1] = 0x82; // PRG
    entry[2] = start & 0xff;
    entry[3] = start >> 8;
    entry[4] = end & 0xff;
    entry[5] = end >> 8;
    const dataOffset = header.length;
    entry[8] = dataOffset & 0xff;
    entry[9] = (dataOffset >> 8) & 0xff;
    entry.set(petscii(fileName, 16, 0x20), 16);
    const image = new Uint8Array(header.length + data.length);
    image.set(header, 0);
    image.set(data, header.length);
    return image;
}
