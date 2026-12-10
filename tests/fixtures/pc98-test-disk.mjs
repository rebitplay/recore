/*
 * A generated PC-9801 boot floppy (no commercial content): a raw 2HD image (77 cylinders, 2 heads,
 * 8 sectors of 1024 bytes, the .hdm/.xdf format) whose boot sector is the whole program. The BIOS
 * loads the first sector at 1FC0:0000 and jumps to it. The program:
 * - shows the 640x400 graphics screen blue at power-on, red while Space is held and green once it
 *   has been pressed (a latch in RAM, so a state shows where it came from);
 * - turns the beeper on;
 * - counts frames (vertical syncs) in RAM and shows the count as the first eight pixels of the
 *   screen (white for a set bit, most significant first), since the core's SYSTEM_RAM is the
 *   extended memory above 1 MiB, not the program's;
 * - copies the byte at offset 0x200 of its own sector to the second eight pixels, and writes the
 *   sector back to the disk with that byte incremented when Return is pressed (a game saving to
 *   its disk).
 */

export const PC98_DISK_BYTES = 77 * 2 * 8 * 1024;
/** Offset in the image of the byte the program increments and writes back on Return. */
export const PC98_SAVE_OFFSET = 0x200;

/** A tiny 8086 code builder: raw bytes plus labels for short jumps, near calls and addresses. */
function assemble8086(build) {
    const items = [];
    const labels = new Map();
    let pc = 0;
    const emit = (item, size) => {
        items.push({ pc, ...item });
        pc += size;
    };
    build({
        label(name) {
            labels.set(name, pc);
        },
        /** Bytes; a string entry is a label whose 16-bit offset is written there. */
        b(...parts) {
            for (const part of parts) {
                if (typeof part === 'string') emit({ word: part }, 2);
                else emit({ bytes: [part] }, 1);
            }
        },
        /** A short jump: opcode then an 8-bit displacement to a label. */
        rel(opcode, label) {
            emit({ opcode, rel8: label }, 2);
        },
        /** A near call or jump: opcode then a 16-bit displacement to a label. */
        near(opcode, label) {
            emit({ opcode, rel16: label }, 3);
        },
        /** A label at a fixed offset, outside the code. */
        at(name, offset) {
            labels.set(name, offset);
        },
    });
    const out = new Uint8Array(pc);
    const address = (name) => {
        if (!labels.has(name)) throw new Error(`unknown label ${name}`);
        return labels.get(name);
    };
    for (const item of items) {
        if (item.bytes) out.set(item.bytes, item.pc);
        else if (item.word) {
            out[item.pc] = address(item.word) & 0xff;
            out[item.pc + 1] = address(item.word) >> 8;
        } else if (item.rel8) {
            const offset = address(item.rel8) - (item.pc + 2);
            if (offset < -128 || offset > 127) throw new Error(`jump to ${item.rel8} is out of range`);
            out[item.pc] = item.opcode;
            out[item.pc + 1] = offset & 0xff;
        } else {
            const offset = (address(item.rel16) - (item.pc + 3)) & 0xffff;
            out[item.pc] = item.opcode;
            out[item.pc + 1] = offset & 0xff;
            out[item.pc + 2] = offset >> 8;
        }
    }
    return { bytes: out, labels };
}

const JZ = 0x74;
const JNZ = 0x75;
const JNC = 0x73;
const JMP_SHORT = 0xeb;
const JMP_NEAR = 0xe9;
const CALL = 0xe8;

/** The boot sector's code, at 1FC0:0000. */
export function pc98TestProgram() {
    return assemble8086((a) => {
        a.b(0xfa); //                            CLI
        a.b(0x0e, 0x1f); //                      PUSH CS: POP DS
        a.b(0x31, 0xc0, 0x8e, 0xc0); //          XOR AX,AX: MOV ES,AX
        a.b(0x26, 0xa0, 0x84, 0x05); //          MOV AL,ES:[0584] (DISK_BOOT: the unit booted from)
        a.b(0xa2, 'drive'); //                   MOV [drive],AL
        a.b(0xb4, 0x42, 0xb5, 0xc0, 0xcd, 0x18); // MOV AH,42: MOV CH,C0: INT 18 (640x400 colour)
        a.b(0xb4, 0x40, 0xcd, 0x18); //          MOV AH,40: INT 18 (graphics on)
        a.b(0xb4, 0x0d, 0xcd, 0x18); //          MOV AH,0D: INT 18 (text off)
        a.b(0xb0, 0x06, 0xe6, 0x37); //          MOV AL,06: OUT 37,AL (beeper on)
        a.b(0xfb); //                            STI
        a.b(0xc6, 0x06, 'last', 0xff); //        MOV BYTE [last],FF
        a.label('loop');
        a.label('wait_on');
        a.b(0xe4, 0x60, 0xa8, 0x20); //          IN AL,60: TEST AL,20 (vertical sync)
        a.rel(JZ, 'wait_on');
        a.label('wait_off');
        a.b(0xe4, 0x60, 0xa8, 0x20); //          IN AL,60: TEST AL,20
        a.rel(JNZ, 'wait_off');
        a.b(0xfe, 0x06, 'counter'); //           INC BYTE [counter]
        a.b(0x31, 0xc0, 0x8e, 0xc0); //          XOR AX,AX: MOV ES,AX
        // Return (key 1C: group 3, bit 4 of the BIOS key table at 0000:052A), once per press
        a.b(0x26, 0xa0, 0x2d, 0x05); //          MOV AL,ES:[052D]
        a.b(0x24, 0x10); //                      AND AL,10
        a.b(0x8a, 0x26, 'return_held'); //       MOV AH,[return_held]
        a.b(0xa2, 'return_held'); //             MOV [return_held],AL
        a.rel(JZ, 'no_save');
        a.b(0x84, 0xe4); //                      TEST AH,AH
        a.rel(JNZ, 'no_save');
        a.near(CALL, 'save');
        a.b(0x31, 0xc0, 0x8e, 0xc0); //          XOR AX,AX: MOV ES,AX
        a.label('no_save');
        // Space (key 34: group 6, bit 4)
        a.b(0x26, 0xa0, 0x30, 0x05); //          MOV AL,ES:[0530]
        a.b(0xa8, 0x10); //                      TEST AL,10
        a.rel(JZ, 'released');
        a.b(0xc6, 0x06, 'latch', 0x01); //       MOV BYTE [latch],1
        a.b(0xb0, 0x02); //                      MOV AL,2 (red)
        a.rel(JMP_SHORT, 'colour');
        a.label('released');
        a.b(0x80, 0x3e, 'latch', 0x00); //       CMP BYTE [latch],0
        a.b(0xb0, 0x01); //                      MOV AL,1 (blue)
        a.rel(JZ, 'colour');
        a.b(0xb0, 0x04); //                      MOV AL,4 (green)
        a.label('colour');
        a.b(0x3a, 0x06, 'last'); //              CMP AL,[last]
        a.rel(JZ, 'show');
        a.b(0xa2, 'last'); //                    MOV [last],AL
        a.b(0x88, 0xc3); //                      MOV BL,AL
        a.b(0xba, 0x00, 0xa8); //                MOV DX,A800 (blue plane)
        a.near(CALL, 'fill');
        a.b(0xba, 0x00, 0xb0); //                MOV DX,B000 (red plane)
        a.near(CALL, 'fill');
        a.b(0xba, 0x00, 0xb8); //                MOV DX,B800 (green plane)
        a.near(CALL, 'fill');
        a.label('show');
        // the counter and the save byte, white on black, as the first sixteen pixels
        a.b(0xa0, 'counter'); //                 MOV AL,[counter]
        a.b(0x8a, 0x26, 'save_byte'); //         MOV AH,[save_byte]
        a.b(0xba, 0x00, 0xa8, 0x8e, 0xc2); //    MOV DX,A800: MOV ES,DX
        a.b(0x26, 0xa3, 0x00, 0x00); //          MOV ES:[0000],AX
        a.b(0xba, 0x00, 0xb0, 0x8e, 0xc2); //    MOV DX,B000: MOV ES,DX
        a.b(0x26, 0xa3, 0x00, 0x00); //          MOV ES:[0000],AX
        a.b(0xba, 0x00, 0xb8, 0x8e, 0xc2); //    MOV DX,B800: MOV ES,DX
        a.b(0x26, 0xa3, 0x00, 0x00); //          MOV ES:[0000],AX
        a.near(JMP_NEAR, 'loop');

        a.label('fill'); //                      a plane (segment DX) all set or all clear, by bit 0 of BL
        a.b(0x8e, 0xc2); //                      MOV ES,DX
        a.b(0x31, 0xc0); //                      XOR AX,AX
        a.b(0xd0, 0xeb); //                      SHR BL,1
        a.rel(JNC, 'fill_go');
        a.b(0x48); //                            DEC AX
        a.label('fill_go');
        a.b(0x31, 0xff); //                      XOR DI,DI
        a.b(0xb9, 0x80, 0x3e); //                MOV CX,16000
        a.b(0xfc, 0xf3, 0xab); //                CLD: REP STOSW
        a.b(0xc3); //                            RET

        a.label('save'); //                      the save byte + 1, then this sector back to the disk
        a.b(0xfe, 0x06, 'save_byte'); //         INC BYTE [save_byte]
        a.b(0x0e, 0x07); //                      PUSH CS: POP ES
        a.b(0x31, 0xed); //                      XOR BP,BP (ES:BP the sector)
        a.b(0xbb, 0x00, 0x04); //                MOV BX,0400 (bytes)
        a.b(0xb9, 0x00, 0x03); //                MOV CX,0300 (CH sector size 1024, CL cylinder 0)
        a.b(0xba, 0x01, 0x00); //                MOV DX,0001 (DH head 0, DL sector 1)
        a.b(0xa0, 'drive'); //                   MOV AL,[drive]
        a.b(0xb4, 0x55); //                      MOV AH,55 (write data, MFM, no seek)
        a.b(0xcd, 0x1b); //                      INT 1B
        a.b(0xc3); //                            RET

        a.label('counter');
        a.b(0);
        a.label('latch');
        a.b(0);
        a.label('last');
        a.b(0);
        a.label('return_held');
        a.b(0);
        a.label('drive');
        a.b(0);
        a.at('save_byte', PC98_SAVE_OFFSET);
    });
}

/** The boot floppy: a raw 2HD image whose first sector is the program. */
export function pc98TestDisk() {
    const disk = new Uint8Array(PC98_DISK_BYTES);
    const program = pc98TestProgram();
    if (program.bytes.length > PC98_SAVE_OFFSET) throw new Error('the program does not fit before its save byte');
    disk.set(program.bytes, 0);
    return disk;
}
