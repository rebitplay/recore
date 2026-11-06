/*
 * A generated Amiga test floppy (no commercial content): an 880 KB .adf whose boot block runs a
 * small 68000 program, assembled here. It runs on PUAE's built-in AROS Kickstart, so no Kickstart
 * file is needed.
 *
 * At boot, through the trackdisk request Kickstart hands the boot block (A1):
 * - reads sector 2 and keeps its first long word (the disk's "boot count") in the status block,
 *   then writes the count + 1 back to the disk and flushes it. With PUAE's floppy write redirection
 *   the write lands in a save file, so a restored save shows up as a higher count at the next boot.
 * Then it takes the machine over (interrupts and the OS display off) and, once per frame:
 * - counts frames, keeps JOY1DAT (port 2 joystick), JOY0DAT (port 1 mouse counters), CIA-A port A
 *   (fire buttons, left mouse button), POTGOR (right mouse button) and the last keyboard code
 *   (CIA-A serial port, with the handshake) in the status block,
 * - paints the background (COLOR00): blue idle, red for fire on port 2, green for up on port 2,
 *   yellow for the left mouse button, purple while A is held on the keyboard,
 * - plays a square wave on Paula channel 0.
 *
 * The status block lives in chip RAM (AllocMem MEMF_CHIP); it starts with AMIGA_MAGIC, so a test
 * finds it by searching SYSTEM_RAM. Field offsets: AMIGA_FIELDS.
 */

export const AMIGA_MAGIC = 'RBIT';
export const AMIGA_FIELDS = {
    bootCount: 4, // long: the sector 2 count read at boot
    frames: 8, // long
    joy1dat: 12, // word: port 2 joystick
    joy0dat: 14, // word: port 1 mouse counters (vertical in the high byte, horizontal in the low)
    ciaa: 16, // byte: CIA-A PRA, bit 7 port 2 fire, bit 6 port 1 fire / left mouse button (active low)
    potgor: 18, // word: bit 10 = right mouse button (active low)
    key: 20, // byte: last raw key code (bit 7 set on release)
    color: 22, // word: the COLOR00 painted this frame
};
/** COLOR00 values (12-bit RGB). */
export const AMIGA_COLOR = { idle: 0x00f, fire: 0xf00, up: 0x0f0, leftMouse: 0xff0, keyA: 0xf0f };
/** Raw Amiga keyboard code of A. */
export const AMIGA_KEY_A = 0x20;
export const ADF_SIZE = 901120;

const SIZE = { b: 1, w: 3, l: 2 };
const OP_SIZE = { b: 0, w: 1, l: 2 };

/** Effective addresses: mode, register and extension words. */
const D = (n) => ({ mode: 0, reg: n, ext: [] });
const A = (n) => ({ mode: 1, reg: n, ext: [] });
const ind = (n) => ({ mode: 2, reg: n, ext: [] });
const post = (n) => ({ mode: 3, reg: n, ext: [] });
const disp = (n, offset) => ({ mode: 5, reg: n, ext: [offset & 0xffff] });
const abs = (address) => ({ mode: 7, reg: 1, ext: [(address >>> 16) & 0xffff, address & 0xffff] });
const imm = (value, size) => ({
    mode: 7,
    reg: 4,
    ext: size === 'l' ? [(value >>> 16) & 0xffff, value & 0xffff] : [value & (size === 'b' ? 0xff : 0xffff)],
});
const ea = (operand) => (operand.mode << 3) | operand.reg;

function assemble(build) {
    const words = [];
    const labels = {};
    const fixups = [];
    const at = () => words.length * 2;
    const emit = (...values) => values.forEach((value) => words.push(value & 0xffff));
    const branch = (condition, name) => {
        fixups.push({ index: words.length + 1, from: at() + 2, name });
        emit(0x6000 | (condition << 8), 0);
    };
    const asm = {
        label: (name) => (labels[name] = at()),
        /** MOVE.size src, dst (MOVEA when dst is an address register) */
        move: (size, src, dst) =>
            emit((SIZE[size] << 12) | (dst.reg << 9) | (dst.mode << 6) | ea(src), ...src.ext, ...dst.ext),
        moveq: (value, n) => emit(0x7000 | (n << 9) | (value & 0xff)),
        lea: (src, n) => emit(0x41c0 | (n << 9) | ea(src), ...src.ext),
        jsr: (target) => emit(0x4e80 | ea(target), ...target.ext),
        /** ADDQ.size #value, ea (1-8) */
        addq: (size, value, target) => emit(0x5000 | ((value & 7) << 9) | (OP_SIZE[size] << 6) | ea(target), ...target.ext),
        clr: (size, target) => emit(0x4200 | (OP_SIZE[size] << 6) | ea(target), ...target.ext),
        andi: (size, value, target) => emit(0x0200 | (OP_SIZE[size] << 6) | ea(target), ...imm(value, size).ext, ...target.ext),
        cmpi: (size, value, target) => emit(0x0c00 | (OP_SIZE[size] << 6) | ea(target), ...imm(value, size).ext, ...target.ext),
        btst: (bit, target) => emit(0x0800 | ea(target), bit, ...target.ext),
        bset: (bit, target) => emit(0x08c0 | ea(target), bit, ...target.ext),
        bclr: (bit, target) => emit(0x0880 | ea(target), bit, ...target.ext),
        notL: (target) => emit(0x4680 | ea(target), ...target.ext),
        /** NOT.B Dn */
        notB: (n) => emit(0x4600 | n),
        /** ROR.B #count, Dn (1-8) */
        rorB: (count, n) => emit(0xe018 | ((count & 7) << 9) | n),
        /** LSR.W #count, Dn (1-8) */
        lsrW: (count, n) => emit(0xe048 | ((count & 7) << 9) | n),
        /** EOR.W Ds, Dd */
        eorW: (source, destination) => emit(0xb140 | (source << 9) | destination),
        dbra: (n, name) => {
            fixups.push({ index: words.length + 1, from: at() + 2, name });
            emit(0x51c8 | n, 0);
        },
        bra: (name) => branch(0x0, name),
        bne: (name) => branch(0x6, name),
        beq: (name) => branch(0x7, name),
    };
    build(asm);
    for (const { index, from, name } of fixups) {
        if (labels[name] === undefined) throw new Error(`unknown label ${name}`);
        words[index] = (labels[name] - from) & 0xffff;
    }
    return words;
}

const EXEC = { AllocMem: -198, DoIO: -456, Disable: -120 };
const IO = { command: 28, length: 36, data: 40, offset: 44 };
const CMD = { read: 2, write: 3, update: 4, motor: 9 };
const CUSTOM = 0xdff000;
const CIAA = 0xbfe001;

function program() {
    const magic = AMIGA_MAGIC.split('').reduce((value, character) => (value << 8) | character.charCodeAt(0), 0) >>> 0;
    const F = AMIGA_FIELDS;
    return assemble((a) => {
        // A6 = ExecBase, A1 = the trackdisk IOStdReq Kickstart booted from
        a.move('l', A(1), A(4));
        a.move('l', imm(1024, 'l'), D(0));
        a.move('l', imm(0x10003, 'l'), D(1)); // MEMF_PUBLIC | MEMF_CHIP | MEMF_CLEAR
        a.jsr(disp(6, EXEC.AllocMem));
        a.move('l', D(0), A(5)); // A5: 512-byte disk buffer, then the status block (A3), then the sample
        // read sector 2
        a.move('w', imm(CMD.read, 'w'), disp(4, IO.command));
        a.move('l', A(5), disp(4, IO.data));
        a.move('l', imm(512, 'l'), disp(4, IO.length));
        a.move('l', imm(1024, 'l'), disp(4, IO.offset));
        a.move('l', A(4), A(1));
        a.jsr(disp(6, EXEC.DoIO));
        a.lea(disp(5, 512), 3);
        // stored inverted and flipped here, so the magic appears only in the status block (not in the code)
        a.move('l', imm(~magic >>> 0, 'l'), ind(3));
        a.notL(ind(3));
        a.move('l', ind(5), disp(3, F.bootCount));
        // write the count + 1 back, flush, motor off
        a.addq('l', 1, ind(5));
        a.move('w', imm(CMD.write, 'w'), disp(4, IO.command));
        a.move('l', A(4), A(1));
        a.jsr(disp(6, EXEC.DoIO));
        a.move('w', imm(CMD.update, 'w'), disp(4, IO.command));
        a.move('l', A(4), A(1));
        a.jsr(disp(6, EXEC.DoIO));
        a.move('w', imm(CMD.motor, 'w'), disp(4, IO.command));
        a.clr('l', disp(4, IO.length));
        a.move('l', A(4), A(1));
        a.jsr(disp(6, EXEC.DoIO));
        // take the machine over
        a.jsr(disp(6, EXEC.Disable));
        a.lea(abs(CUSTOM), 6);
        a.move('w', imm(0x7fff, 'w'), disp(6, 0x9a)); // INTENA: all off
        a.move('w', imm(0x7fff, 'w'), disp(6, 0x9c)); // INTREQ: clear
        a.move('w', imm(0x01a0, 'w'), disp(6, 0x96)); // DMACON: bitplanes, copper, sprites off
        a.move('w', imm(0x0200, 'w'), disp(6, 0x100)); // BPLCON0: no bitplanes, colour
        // a 32-byte square wave on Paula channel 0 (period 254: about 436 Hz on PAL)
        a.lea(disp(5, 768), 2);
        a.moveq(15, 0);
        a.label('high');
        a.move('b', imm(0x60, 'b'), post(2));
        a.dbra(0, 'high');
        a.moveq(15, 0);
        a.label('low');
        a.move('b', imm(0xa0, 'b'), post(2));
        a.dbra(0, 'low');
        a.lea(disp(5, 768), 2);
        a.move('l', A(2), disp(6, 0xa0)); // AUD0LC
        a.move('w', imm(16, 'w'), disp(6, 0xa4)); // AUD0LEN (words)
        a.move('w', imm(254, 'w'), disp(6, 0xa6)); // AUD0PER
        a.move('w', imm(64, 'w'), disp(6, 0xa8)); // AUD0VOL
        a.move('w', imm(0x8201, 'w'), disp(6, 0x96)); // DMACON: set DMAEN | AUD0EN
        a.lea(abs(CIAA), 0);
        a.label('frame');
        // wait for line $2C (V8 clear), then for it to pass: one iteration per frame
        a.label('wait1');
        a.move('l', disp(6, 0x04), D(0));
        a.andi('l', 0x1ff00, D(0));
        a.cmpi('l', 0x2c00, D(0));
        a.bne('wait1');
        a.label('wait2');
        a.move('l', disp(6, 0x04), D(0));
        a.andi('l', 0x1ff00, D(0));
        a.cmpi('l', 0x2c00, D(0));
        a.beq('wait2');
        a.addq('l', 1, disp(3, F.frames));
        a.move('w', disp(6, 0x0c), D(1)); // JOY1DAT
        a.move('w', D(1), disp(3, F.joy1dat));
        a.move('w', disp(6, 0x0a), disp(3, F.joy0dat)); // JOY0DAT
        a.move('b', ind(0), disp(3, F.ciaa)); // CIA-A PRA
        a.move('w', disp(6, 0x16), disp(3, F.potgor)); // POTGOR
        // keyboard: a byte in the CIA-A serial register (ICR bit 3), then the handshake
        a.btst(3, disp(0, 0xd00));
        a.beq('noKey');
        a.move('b', disp(0, 0xc00), D(2));
        a.bset(6, disp(0, 0xe00)); // CRA: serial port output, KDAT low
        a.move('w', imm(200, 'w'), D(3));
        a.label('handshake');
        a.dbra(3, 'handshake');
        a.bclr(6, disp(0, 0xe00));
        a.notB(2);
        a.rorB(1, 2);
        a.move('b', D(2), disp(3, F.key));
        a.label('noKey');
        // the colour: blue, overridden in order by fire, up, left mouse button, A held
        a.move('w', imm(AMIGA_COLOR.idle, 'w'), D(4));
        a.btst(7, disp(3, F.ciaa));
        a.bne('noFire');
        a.move('w', imm(AMIGA_COLOR.fire, 'w'), D(4));
        a.label('noFire');
        // up on port 2: JOY1DAT bit 8 xor bit 9
        a.move('w', D(1), D(5));
        a.lsrW(1, 5);
        a.eorW(1, 5);
        a.btst(8, D(5));
        a.beq('noUp');
        a.move('w', imm(AMIGA_COLOR.up, 'w'), D(4));
        a.label('noUp');
        a.btst(6, disp(3, F.ciaa));
        a.bne('noLeftMouse');
        a.move('w', imm(AMIGA_COLOR.leftMouse, 'w'), D(4));
        a.label('noLeftMouse');
        a.cmpi('b', AMIGA_KEY_A, disp(3, F.key));
        a.bne('noKeyA');
        a.move('w', imm(AMIGA_COLOR.keyA, 'w'), D(4));
        a.label('noKeyA');
        a.move('w', D(4), disp(6, 0x180)); // COLOR00
        a.move('w', D(4), disp(3, F.color));
        a.bra('frame');
    });
}

/** The 1024-byte boot block: "DOS\0", checksum, root block 880, then the program. */
export function amigaBootBlock() {
    const block = new Uint8Array(1024);
    block.set([0x44, 0x4f, 0x53, 0x00], 0);
    const view = new DataView(block.buffer);
    view.setUint32(8, 880);
    const code = program();
    if (12 + code.length * 2 > 1024) throw new Error('the boot program does not fit the boot block');
    code.forEach((word, index) => view.setUint16(12 + index * 2, word));
    let sum = 0;
    for (let offset = 0; offset < 1024; offset += 4) {
        sum += view.getUint32(offset);
        if (sum > 0xffffffff) sum = sum - 0x100000000 + 1;
    }
    view.setUint32(4, ~sum >>> 0);
    return block;
}

/**
 * An empty OFS file system: root block 880 and its bitmap block 881, with blocks 2 (the boot
 * count), 880 and 881 marked used. AROS boots only floppies that also carry a valid file system.
 */
function writeFileSystem(disk, name) {
    const view = new DataView(disk.buffer, disk.byteOffset, disk.byteLength);
    const root = 880 * 512;
    const bitmap = 881 * 512;
    view.setUint32(root, 2); // T_HEADER
    view.setUint32(root + 12, 72); // hash table size
    view.setInt32(root + 0x138, -1); // bitmap valid
    view.setUint32(root + 0x13c, 881); // bitmap block
    disk[root + 0x1b0] = name.length;
    for (let i = 0; i < name.length; i += 1) disk[root + 0x1b1 + i] = name.charCodeAt(i);
    view.setUint32(root + 0x1fc, 1); // ST_ROOT
    let sum = 0;
    for (let offset = 0; offset < 512; offset += 4) sum = (sum + view.getUint32(root + offset)) >>> 0;
    view.setUint32(root + 20, -sum >>> 0);
    // one bit per block from block 2, set = free
    for (let block = 2; block < 1760; block += 1) {
        if (block === 2 || block === 880 || block === 881) continue;
        const bit = block - 2;
        const offset = bitmap + 4 + Math.floor(bit / 32) * 4;
        view.setUint32(offset, (view.getUint32(offset) | (1 << (bit % 32))) >>> 0);
    }
    let bits = 0;
    for (let offset = 4; offset < 512; offset += 4) bits = (bits + view.getUint32(bitmap + offset)) >>> 0;
    view.setUint32(bitmap, -bits >>> 0);
}

/** The test floppy; `bootCount` is the long word sector 2 starts with (the program's boot count). */
export function amigaTestAdf({ bootCount = 0, name = 'Rebit Test' } = {}) {
    const disk = new Uint8Array(ADF_SIZE);
    disk.set(amigaBootBlock(), 0);
    new DataView(disk.buffer).setUint32(1024, bootCount >>> 0);
    writeFileSystem(disk, name);
    return disk;
}

/** The status block's offset in SYSTEM_RAM (chip RAM), or -1 before the program wrote it. */
export function findAmigaStatus(ram) {
    const magic = [...AMIGA_MAGIC].map((character) => character.charCodeAt(0));
    for (let offset = 0; offset + 32 <= ram.length; offset += 2) {
        if (ram[offset] === magic[0] && ram[offset + 1] === magic[1] && ram[offset + 2] === magic[2] && ram[offset + 3] === magic[3]) {
            return offset;
        }
    }
    return -1;
}

/** Reads the status block (big-endian, as the 68000 wrote it). */
export function readAmigaStatus(ram, offset) {
    const view = new DataView(ram.buffer, ram.byteOffset + offset, 32);
    const F = AMIGA_FIELDS;
    return {
        bootCount: view.getUint32(F.bootCount),
        frames: view.getUint32(F.frames),
        joy1dat: view.getUint16(F.joy1dat),
        joy0dat: view.getUint16(F.joy0dat),
        ciaa: view.getUint8(F.ciaa),
        potgor: view.getUint16(F.potgor),
        key: view.getUint8(F.key),
        color: view.getUint16(F.color),
    };
}

function crc16(bytes) {
    let crc = 0;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
    return crc;
}

/**
 * An LHA archive of stored (-lh0-, level 0 headers) files, the format of WHDLoad installs.
 * `files` maps archive paths to bytes.
 */
export function amigaLha(files) {
    const parts = [];
    for (const [name, data] of Object.entries(files)) {
        const path = new TextEncoder().encode(name);
        const header = new Uint8Array(24 + path.length);
        const view = new DataView(header.buffer);
        header[0] = 22 + path.length;
        header.set(new TextEncoder().encode('-lh0-'), 2);
        view.setUint32(7, data.length, true);
        view.setUint32(11, data.length, true);
        view.setUint32(15, 0x5a210000, true); // 2025-01-01 00:00 (MS-DOS date and time)
        header[19] = 0x20;
        header[21] = path.length;
        header.set(path, 22);
        view.setUint16(22 + path.length, crc16(data), true);
        let sum = 0;
        for (let i = 2; i < header.length; i += 1) sum = (sum + header[i]) & 0xff;
        header[1] = sum;
        parts.push(header, data);
    }
    parts.push(new Uint8Array(1));
    const archive = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        archive.set(part, offset);
        offset += part.length;
    }
    return archive;
}
