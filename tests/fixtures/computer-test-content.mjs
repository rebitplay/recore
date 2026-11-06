/*
 * Generated Amstrad CPC and ZX Spectrum test content (no commercial content), in the formats
 * players upload: a CPC disk image (.dsk) that Caprice32 autoruns, and a ZX Spectrum tape (.tap)
 * that Fuse auto-loads. Both programs:
 * - colour the screen (CPC: ink 0 and border; Spectrum: paper and border) blue at power-on, red
 *   while Space (CPC: Space or joystick fire) is held, and
 *   green once it has been pressed (a latch in RAM, so a state shows where it came from);
 * - play a tone;
 * - count frames in RAM.
 */

/** A tiny Z80 code builder: raw bytes plus labels for relative and absolute jumps. */
function assembleZ80(origin, build) {
    const items = [];
    const labels = new Map();
    let pc = origin;
    const emit = (item, size) => {
        items.push({ pc, ...item });
        pc += size;
    };
    build({
        label(name) {
            labels.set(name, pc);
        },
        /** Bytes; a string entry is a label whose 16-bit address is written there (little endian). */
        b(...parts) {
            for (const part of parts) {
                if (typeof part === 'string') emit({ word: part }, 2);
                else emit({ bytes: [part] }, 1);
            }
        },
        /** JR/DJNZ-style: opcode then a relative offset to a label. */
        rel(opcode, label) {
            emit({ opcode, rel: label }, 2);
        },
    });
    const out = new Uint8Array(pc - origin);
    const address = (name) => {
        if (!labels.has(name)) throw new Error(`unknown label ${name}`);
        return labels.get(name);
    };
    for (const item of items) {
        const at = item.pc - origin;
        if (item.bytes) out.set(item.bytes, at);
        else if (item.word) {
            out[at] = address(item.word) & 0xff;
            out[at + 1] = address(item.word) >> 8;
        } else {
            const offset = address(item.rel) - (item.pc + 2);
            if (offset < -128 || offset > 127) throw new Error(`jump to ${item.rel} is out of range`);
            out[at] = item.opcode;
            out[at + 1] = offset & 0xff;
        }
    }
    return { bytes: out, labels };
}

const JR_NZ = 0x20;
const JR_Z = 0x28;
const JR = 0x18;
const DJNZ = 0x10;

/* ---------------------------------------------------------------- ZX Spectrum (Fuse) */

export const ZX_TEST_CODE = 0x8000;

/**
 * The machine code: border and paper blue (1), red (2) while Space is held, then green (4); a beeper
 * tone every frame.
 */
export function zxTestProgram() {
    return assembleZ80(ZX_TEST_CODE, (a) => {
        a.b(0xfb); //                      EI
        a.label('loop');
        a.b(0x76); //                      HALT (one frame)
        a.b(0x21, 'counter'); //           LD HL,counter
        a.b(0x34); //                      INC (HL)
        a.b(0x3e, 0x7f); //                LD A,$7F
        a.b(0xdb, 0xfe); //                IN A,($FE): B N M SymbolShift Space
        a.b(0xe6, 0x01); //                AND 1 (0 while Space is held)
        a.b(0x32, 'pressed'); //           LD (pressed),A
        a.rel(JR_NZ, 'released');
        a.b(0x3e, 0x01, 0x32, 'latch'); // LD A,1: LD (latch),A
        a.b(0x3e, 0x02); //                LD A,2 (red)
        a.rel(JR, 'colour');
        a.label('released');
        a.b(0x3a, 'latch', 0xb7); //       LD A,(latch): OR A
        a.b(0x3e, 0x01); //                LD A,1 (blue)
        a.rel(JR_Z, 'colour');
        a.b(0x3e, 0x04); //                LD A,4 (green)
        a.label('colour');
        a.b(0x32, 'border'); //            LD (border),A
        a.b(0x87, 0x87, 0x87); //          ADD A,A (x3): the paper colour
        a.b(0x21, 0x00, 0x58); //          LD HL,$5800 (attributes)
        a.b(0x11, 0x01, 0x58); //          LD DE,$5801
        a.b(0x01, 0xff, 0x02); //          LD BC,767
        a.b(0x77, 0xed, 0xb0); //          LD (HL),A: LDIR
        a.b(0x3a, 'border'); //            LD A,(border)
        a.b(0x06, 64); //                  LD B,64 half waves
        a.label('tone');
        a.b(0xee, 0x10); //                XOR $10 (beeper)
        a.b(0xd3, 0xfe); //                OUT ($FE),A (border colour and beeper)
        a.b(0x0e, 40); //                  LD C,40
        a.label('delay');
        a.b(0x0d); //                      DEC C
        a.rel(JR_NZ, 'delay');
        a.rel(DJNZ, 'tone');
        a.rel(JR, 'loop');
        a.label('counter');
        a.b(0);
        a.label('pressed');
        a.b(0);
        a.label('border');
        a.b(0);
        a.label('latch');
        a.b(0);
    });
}

function tapBlock(flag, data) {
    const block = new Uint8Array(data.length + 4);
    new DataView(block.buffer).setUint16(0, data.length + 2, true);
    block[2] = flag;
    block.set(data, 3);
    let checksum = flag;
    for (const byte of data) checksum ^= byte;
    block[block.length - 1] = checksum;
    return block;
}

function tapHeader(type, name, length, param1, param2) {
    const header = new Uint8Array(17);
    header[0] = type;
    header.set(new TextEncoder().encode(name.padEnd(10).slice(0, 10)), 1);
    const view = new DataView(header.buffer);
    view.setUint16(11, length, true);
    view.setUint16(13, param1, true);
    view.setUint16(15, param2, true);
    return tapBlock(0x00, header);
}

/** A Spectrum number literal: its digits, then the 5-byte small-integer form. */
function basicNumber(value) {
    return [...new TextEncoder().encode(String(value)), 0x0e, 0x00, 0x00, value & 0xff, value >> 8, 0x00];
}

/** 10 CLEAR 32767: LOAD "" CODE: RANDOMIZE USR 32768 */
function zxLoader() {
    const CLEAR = 0xfd;
    const LOAD = 0xef;
    const CODE = 0xaf;
    const RANDOMIZE = 0xf9;
    const USR = 0xc0;
    const body = [CLEAR, ...basicNumber(ZX_TEST_CODE - 1), 0x3a, LOAD, 0x22, 0x22, CODE, 0x3a, RANDOMIZE, USR, ...basicNumber(ZX_TEST_CODE), 0x0d];
    const line = new Uint8Array(4 + body.length);
    line[0] = 0;
    line[1] = 10;
    new DataView(line.buffer).setUint16(2, body.length, true);
    line.set(body, 4);
    return line;
}

/** A .tap: an autostarting BASIC loader, then the machine code. */
export function zxTestTape() {
    const loader = zxLoader();
    const { bytes: code } = zxTestProgram();
    const blocks = [
        tapHeader(0, 'rebit', loader.length, 10, loader.length),
        tapBlock(0xff, loader),
        tapHeader(3, 'rebitcode', code.length, ZX_TEST_CODE, 0x8000),
        tapBlock(0xff, code),
    ];
    const tape = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
    let offset = 0;
    for (const block of blocks) {
        tape.set(block, offset);
        offset += block.length;
    }
    return tape;
}

/* ---------------------------------------------------------------- Amstrad CPC (Caprice32) */

export const CPC_TEST_ADDRESS = 0x4000;

/** Firmware colours: 2 bright blue, 6 bright red, 18 bright green. */
export function cpcTestProgram() {
    const SCR_SET_MODE = 0xbc0e;
    const SCR_SET_INK = 0xbc32;
    const SCR_SET_BORDER = 0xbc38;
    const MC_WAIT_FLYBACK = 0xbd19;
    const SOUND_QUEUE = 0xbcaa;
    const KM_TEST_KEY = 0xbb1e;
    const call = (address) => [0xcd, address & 0xff, address >> 8];
    return assembleZ80(CPC_TEST_ADDRESS, (a) => {
        a.b(0x3e, 1, ...call(SCR_SET_MODE)); //       LD A,1: CALL SCR SET MODE (clears the screen to ink 0)
        a.label('loop');
        a.b(...call(MC_WAIT_FLYBACK));
        a.b(0x21, 'counter', 0x34); //                LD HL,counter: INC (HL)
        a.b(0x21, 'sound', ...call(SOUND_QUEUE)); //  LD HL,sound: CALL SOUND QUEUE (ignored while the queue is full)
        a.b(0x3e, 47, ...call(KM_TEST_KEY)); //        LD A,47 (Space): CALL KM TEST KEY (NZ while held)
        a.rel(JR_NZ, 'pressed');
        a.b(0x3e, 76, ...call(KM_TEST_KEY)); //        joystick 0 fire 2
        a.rel(JR_NZ, 'pressed');
        a.b(0x3e, 77, ...call(KM_TEST_KEY)); //        joystick 0 fire 1
        a.rel(JR_NZ, 'pressed');
        a.b(0x3a, 'latch', 0xb7); //                   LD A,(latch): OR A
        a.b(0x0e, 2); //                              LD C,2 (blue; the firmware calls corrupt C)
        a.rel(JR_Z, 'colour');
        a.b(0x0e, 18); //                             LD C,18 (green)
        a.rel(JR, 'colour');
        a.label('pressed');
        a.b(0x3e, 1, 0x32, 'latch'); //                LD A,1: LD (latch),A
        a.b(0x0e, 6); //                              LD C,6 (red)
        a.label('colour');
        a.b(0x79, 0x32, 'pressed_colour'); //          LD A,C: LD (pressed_colour),A
        a.b(0x41); //                                 LD B,C
        a.b(0xc5, 0xaf, ...call(SCR_SET_INK)); //       PUSH BC: XOR A: CALL SCR SET INK (ink 0)
        a.b(0xc1, ...call(SCR_SET_BORDER)); //          POP BC: CALL SCR SET BORDER
        a.rel(JR, 'loop');
        a.label('sound'); // channel A, no envelopes, period 284 (440 Hz), no noise, volume 15, 5 s
        a.b(0x01, 0x00, 0x00, 0x1c, 0x01, 0x00, 0x0f, 0xf4, 0x01);
        a.label('counter');
        a.b(0);
        a.label('pressed_colour');
        a.b(0);
        a.label('latch');
        a.b(0);
    });
}

const DSK_TRACKS = 40;
const DSK_SECTORS = 9;
const DSK_SECTOR_SIZE = 512;
const DSK_TRACK_SIZE = 0x100 + DSK_SECTORS * DSK_SECTOR_SIZE;

/** An AMSDOS binary file: its 128-byte header, then the data. */
function amsdosFile(name, extension, load, exec, data) {
    const header = new Uint8Array(128);
    header.set(new TextEncoder().encode(name.padEnd(8).slice(0, 8)), 1);
    header.set(new TextEncoder().encode(extension.padEnd(3).slice(0, 3)), 9);
    header[18] = 2; // binary
    const view = new DataView(header.buffer);
    view.setUint16(19, data.length, true);
    view.setUint16(21, load, true);
    header[23] = 0xff;
    view.setUint16(24, data.length, true);
    view.setUint16(26, exec, true);
    view.setUint16(64, data.length, true);
    header[66] = 0;
    let sum = 0;
    for (let i = 0; i < 67; i += 1) sum += header[i];
    view.setUint16(67, sum & 0xffff, true);
    const file = new Uint8Array(128 + data.length);
    file.set(header, 0);
    file.set(data, 128);
    return file;
}

/** A standard CPCEMU disk image in DATA format (sectors &C1-&C9, 1 KiB blocks, 64 directory entries). */
export function cpcTestDisk() {
    const { bytes: program } = cpcTestProgram();
    const file = amsdosFile('TEST', 'BIN', CPC_TEST_ADDRESS, CPC_TEST_ADDRESS, program);
    // logical sectors from track 0, sector &C1: blocks 0-1 hold the directory, the file starts at block 2
    const logical = new Uint8Array(DSK_TRACKS * DSK_SECTORS * DSK_SECTOR_SIZE).fill(0xe5);
    const records = Math.ceil(file.length / 128);
    const blocks = Math.ceil(file.length / 1024);
    if (blocks > 16) throw new Error('the CPC test file needs more than one directory extent');
    const entry = new Uint8Array(32);
    entry[0] = 0;
    entry.set(new TextEncoder().encode('TEST    BIN'), 1);
    entry[15] = records;
    for (let block = 0; block < blocks; block += 1) entry[16 + block] = 2 + block;
    logical.set(entry, 0);
    logical.set(file, 2 * 1024);

    const image = new Uint8Array(0x100 + DSK_TRACKS * DSK_TRACK_SIZE);
    image.set(new TextEncoder().encode('MV - CPCEMU Disk-File\r\nDisk-Info\r\n'), 0);
    image.set(new TextEncoder().encode('Rebit Recore'), 0x22);
    image[0x30] = DSK_TRACKS;
    image[0x31] = 1;
    new DataView(image.buffer).setUint16(0x32, DSK_TRACK_SIZE, true);
    for (let track = 0; track < DSK_TRACKS; track += 1) {
        const base = 0x100 + track * DSK_TRACK_SIZE;
        image.set(new TextEncoder().encode('Track-Info\r\n'), base);
        image[base + 0x10] = track;
        image[base + 0x11] = 0;
        image[base + 0x14] = 2; // 512-byte sectors
        image[base + 0x15] = DSK_SECTORS;
        image[base + 0x16] = 0x4e;
        image[base + 0x17] = 0xe5;
        for (let sector = 0; sector < DSK_SECTORS; sector += 1) {
            const info = base + 0x18 + sector * 8;
            image[info] = track;
            image[info + 1] = 0;
            image[info + 2] = 0xc1 + sector;
            image[info + 3] = 2;
            const from = (track * DSK_SECTORS + sector) * DSK_SECTOR_SIZE;
            image.set(logical.subarray(from, from + DSK_SECTOR_SIZE), base + 0x100 + sector * DSK_SECTOR_SIZE);
        }
    }
    return image;
}
