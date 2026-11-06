/*
 * A generated MS-DOS test game for DOSBox Pure: a ZIP holding one program, RECORE.COM, so the
 * dosbox_pure artifact is tested without commercial content. The program
 *
 *   - switches to VGA mode 13h (320x200, 256 colours) and fills the screen: red, or green when its
 *     save file C:\SAVE.DAT already exists (DOSBox Pure keeps it in <game>.pure.zip);
 *   - plays a 1 kHz square wave on the PC speaker the whole time;
 *   - on key 'a' fills the screen blue; on 's' writes SAVE.DAT ("REBIT-DOS-SAVE") and fills green;
 *   - while the left mouse button is held (INT 33h) fills yellow; after the mouse moves right
 *     (INT 33h AX=0Bh) fills magenta;
 *   - counts its main loop in a word at offset COUNTER of its own code segment, which states carry.
 *
 * dosTestZip() returns the ZIP (stored, no compression) as a Uint8Array.
 */

export const DOS_TEST_PROGRAM = 'RECORE.COM';
export const DOS_TEST_SAVE_FILE = 'SAVE.DAT';
export const DOS_TEST_SAVE_TEXT = 'REBIT-DOS-SAVE';
/** VGA palette indices the program fills with, and the colours DOSBox shows for them (default palette). */
export const DOS_COLORS = {
    red: { index: 4, rgb: [0xaa, 0x00, 0x00] },
    green: { index: 2, rgb: [0x00, 0xaa, 0x00] },
    blue: { index: 1, rgb: [0x00, 0x00, 0xaa] },
    yellow: { index: 14, rgb: [0xff, 0xff, 0x55] },
    magenta: { index: 5, rgb: [0xaa, 0x00, 0xaa] },
};

/** Just enough of an 8086 assembler for the test program: bytes, labels and relative jumps. */
class Assembler {
    constructor(origin) {
        this.origin = origin;
        this.bytes = [];
        this.labels = new Map();
        this.fixups = [];
    }
    get pc() {
        return this.origin + this.bytes.length;
    }
    label(name) {
        this.labels.set(name, this.pc);
    }
    emit(...bytes) {
        for (const byte of bytes) this.bytes.push(byte & 0xff);
    }
    word(value) {
        this.emit(value & 0xff, (value >> 8) & 0xff);
    }
    /** A short conditional or unconditional jump (opcode then rel8). */
    jump8(opcode, label) {
        this.emit(opcode, 0);
        this.fixups.push({ at: this.bytes.length - 1, label, size: 1 });
    }
    /** CALL rel16 (E8) or JMP rel16 (E9). */
    jump16(opcode, label) {
        this.emit(opcode, 0, 0);
        this.fixups.push({ at: this.bytes.length - 2, label, size: 2 });
    }
    /** An absolute 16-bit address of a label (for MOV DX, imm16 and friends). */
    address(label) {
        this.emit(0, 0);
        this.fixups.push({ at: this.bytes.length - 2, label, size: 2, absolute: true });
    }
    finish() {
        for (const { at, label, size, absolute } of this.fixups) {
            const target = this.labels.get(label);
            if (target === undefined) throw new Error(`unknown label ${label}`);
            const value = absolute ? target : target - (this.origin + at + size);
            if (size === 1) {
                if (value < -128 || value > 127) throw new Error(`jump to ${label} out of range`);
                this.bytes[at] = value & 0xff;
            } else {
                this.bytes[at] = value & 0xff;
                this.bytes[at + 1] = (value >> 8) & 0xff;
            }
        }
        return Uint8Array.from(this.bytes);
    }
}

const JE = 0x74;
const JNE = 0x75;
const JC = 0x72;
const JZ = 0x74;
const JLE = 0x7e;
const JMP8 = 0xeb;
const CALL = 0xe8;

/** RECORE.COM (loaded at CS:0100h). */
export function dosTestProgram() {
    const a = new Assembler(0x100);
    a.emit(0xb8, 0x13, 0x00); //            mov ax, 0013h
    a.emit(0xcd, 0x10); //                  int 10h            ; VGA 320x200x256
    a.emit(0xb8, 0x00, 0xa0); //            mov ax, 0A000h
    a.emit(0x8e, 0xc0); //                  mov es, ax
    a.emit(0xfc); //                        cld
    // PC speaker: PIT channel 2 square wave at 1193182 / 1193 Hz, gate and speaker on
    a.emit(0xb0, 0xb6); //                  mov al, 0B6h
    a.emit(0xe6, 0x43); //                  out 43h, al
    a.emit(0xb8); a.word(1193); //          mov ax, 1193
    a.emit(0xe6, 0x42); //                  out 42h, al
    a.emit(0x88, 0xe0); //                  mov al, ah
    a.emit(0xe6, 0x42); //                  out 42h, al
    a.emit(0xe4, 0x61); //                  in al, 61h
    a.emit(0x0c, 0x03); //                  or al, 3
    a.emit(0xe6, 0x61); //                  out 61h, al
    // the mouse driver
    a.emit(0x31, 0xc0); //                  xor ax, ax
    a.emit(0xcd, 0x33); //                  int 33h            ; reset
    // red, or green when SAVE.DAT exists (open it read-only)
    a.emit(0xb8, 0x00, 0x3d); //            mov ax, 3D00h
    a.emit(0xba); a.address('fname'); //    mov dx, fname
    a.emit(0xcd, 0x21); //                  int 21h
    a.jump8(JC, 'nosave'); //               jc nosave
    a.emit(0x89, 0xc3); //                  mov bx, ax
    a.emit(0xb4, 0x3e); //                  mov ah, 3Eh
    a.emit(0xcd, 0x21); //                  int 21h            ; close
    a.emit(0xb0, DOS_COLORS.green.index); //mov al, green
    a.jump8(JMP8, 'first'); //              jmp first
    a.label('nosave');
    a.emit(0xb0, DOS_COLORS.red.index); //  mov al, red
    a.label('first');
    a.jump16(CALL, 'fill'); //              call fill

    a.label('main');
    a.emit(0x2e, 0xff, 0x06); a.address('counter'); // inc word [cs:counter]
    a.emit(0xb4, 0x01); //                  mov ah, 1
    a.emit(0xcd, 0x16); //                  int 16h            ; key waiting?
    a.jump8(JZ, 'mouse'); //                jz mouse
    a.emit(0xb4, 0x00); //                  mov ah, 0
    a.emit(0xcd, 0x16); //                  int 16h            ; AL = character
    a.emit(0x3c, 0x61); //                  cmp al, 'a'
    a.jump8(JNE, 'not_a'); //               jne not_a
    a.emit(0xb0, DOS_COLORS.blue.index); // mov al, blue
    a.jump16(CALL, 'fill'); //              call fill
    a.jump8(JMP8, 'main'); //               jmp main
    a.label('not_a');
    a.emit(0x3c, 0x73); //                  cmp al, 's'
    a.jump8(JNE, 'mouse'); //               jne mouse
    a.jump16(CALL, 'save'); //              call save
    a.emit(0xb0, DOS_COLORS.green.index); //mov al, green
    a.jump16(CALL, 'fill'); //              call fill
    a.label('mouse');
    a.emit(0xb8, 0x03, 0x00); //            mov ax, 3
    a.emit(0xcd, 0x33); //                  int 33h            ; BX = buttons
    a.emit(0xf6, 0xc3, 0x01); //            test bl, 1
    a.jump8(JE, 'motion'); //               je motion
    a.emit(0xb0, DOS_COLORS.yellow.index); // mov al, yellow
    a.jump16(CALL, 'fill'); //              call fill
    a.jump8(JMP8, 'wait'); //               jmp wait
    a.label('motion');
    a.emit(0xb8, 0x0b, 0x00); //            mov ax, 0Bh
    a.emit(0xcd, 0x33); //                  int 33h            ; CX = mickeys right since last call
    a.emit(0x83, 0xf9, 0x00); //            cmp cx, 0
    a.jump8(JLE, 'wait'); //                jle wait
    a.emit(0xb0, DOS_COLORS.magenta.index); // mov al, magenta
    a.jump16(CALL, 'fill'); //              call fill
    a.label('wait');
    a.emit(0xf4); //                        hlt                ; until the next timer tick
    a.jump16(0xe9, 'main'); //              jmp main

    a.label('fill'); //                     AL = colour
    a.emit(0x31, 0xff); //                  xor di, di
    a.emit(0xb9); a.word(64000); //         mov cx, 64000
    a.emit(0xf3, 0xaa); //                  rep stosb
    a.emit(0xc3); //                        ret

    a.label('save'); //                     create SAVE.DAT and write the text
    a.emit(0xb4, 0x3c); //                  mov ah, 3Ch
    a.emit(0x31, 0xc9); //                  xor cx, cx
    a.emit(0xba); a.address('fname'); //    mov dx, fname
    a.emit(0xcd, 0x21); //                  int 21h
    a.jump8(JC, 'saved'); //                jc saved
    a.emit(0x89, 0xc3); //                  mov bx, ax
    a.emit(0xb4, 0x40); //                  mov ah, 40h
    a.emit(0xb9); a.word(DOS_TEST_SAVE_TEXT.length); // mov cx, length
    a.emit(0xba); a.address('text'); //     mov dx, text
    a.emit(0xcd, 0x21); //                  int 21h
    a.emit(0xb4, 0x3e); //                  mov ah, 3Eh
    a.emit(0xcd, 0x21); //                  int 21h
    a.label('saved');
    a.emit(0xc3); //                        ret

    a.label('fname');
    a.emit(...Buffer.from(`${DOS_TEST_SAVE_FILE}\0`, 'latin1'));
    a.label('text');
    a.emit(...Buffer.from(DOS_TEST_SAVE_TEXT, 'latin1'));
    a.label('counter');
    a.word(0);
    return a.finish();
}

/** The main loop counter's offset in the program's segment (CS:offset). */
export function dosTestCounterOffset() {
    const program = dosTestProgram();
    return 0x100 + program.length - 2;
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

export function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** A ZIP with stored (uncompressed) files, dated 1994-01-01 so the bytes never change. */
export function storedZip(files) {
    const local = [];
    const central = [];
    let offset = 0;
    const DATE = ((1994 - 1980) << 9) | (1 << 5) | 1;
    for (const { name, bytes } of files) {
        const nameBytes = Buffer.from(name, 'latin1');
        const crc = crc32(bytes);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(10, 4);
        header.writeUInt16LE(0, 6);
        header.writeUInt16LE(0, 8);
        header.writeUInt16LE(0, 10);
        header.writeUInt16LE(DATE, 12);
        header.writeUInt32LE(crc, 14);
        header.writeUInt32LE(bytes.length, 18);
        header.writeUInt32LE(bytes.length, 22);
        header.writeUInt16LE(nameBytes.length, 26);
        header.writeUInt16LE(0, 28);
        local.push(header, nameBytes, Buffer.from(bytes));
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(10, 4);
        entry.writeUInt16LE(10, 6);
        entry.writeUInt16LE(0, 8);
        entry.writeUInt16LE(0, 10);
        entry.writeUInt16LE(0, 12);
        entry.writeUInt16LE(DATE, 14);
        entry.writeUInt32LE(crc, 16);
        entry.writeUInt32LE(bytes.length, 20);
        entry.writeUInt32LE(bytes.length, 24);
        entry.writeUInt16LE(nameBytes.length, 28);
        entry.writeUInt32LE(offset, 42);
        central.push(entry, nameBytes);
        offset += header.length + nameBytes.length + bytes.length;
    }
    const centralBytes = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralBytes.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...local, centralBytes, end]));
}

/** The test game: a ZIP DOSBox Pure mounts as drive C:, holding RECORE.COM. */
export function dosTestZip() {
    return storedZip([{ name: DOS_TEST_PROGRAM, bytes: dosTestProgram() }]);
}
