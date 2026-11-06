/*
 * A small two-pass 6502/65C02 assembler for the generated Atari test cartridges.
 *
 *   const code = assemble6502(0xf000, (a) => {
 *       a.label('loop');
 *       a.op('LDA', '#', 0x10);
 *       a.op('STA', 'abs', 0xd01a);
 *       a.op('BNE', 'rel', 'loop');
 *   });
 *
 * Operands are numbers or label names; `a.byte(...)` emits data, `a.word(...)` little-endian words.
 * Only the instructions the fixtures use are listed.
 */
const OPCODES = {
    ADC: { '#': 0x69, zp: 0x65 },
    AND: { '#': 0x29, zp: 0x25, abs: 0x2d },
    BCC: { rel: 0x90 },
    BCS: { rel: 0xb0 },
    BEQ: { rel: 0xf0 },
    BIT: { zp: 0x24, abs: 0x2c },
    BMI: { rel: 0x30 },
    BNE: { rel: 0xd0 },
    BPL: { rel: 0x10 },
    BRA: { rel: 0x80 },
    CLC: { imp: 0x18 },
    CLD: { imp: 0xd8 },
    CMP: { '#': 0xc9, zp: 0xc5, abs: 0xcd },
    CPX: { '#': 0xe0 },
    CPY: { '#': 0xc0 },
    DEX: { imp: 0xca },
    DEY: { imp: 0x88 },
    EOR: { '#': 0x49, zp: 0x45 },
    INC: { zp: 0xe6, abs: 0xee },
    INX: { imp: 0xe8 },
    INY: { imp: 0xc8 },
    JMP: { abs: 0x4c },
    JSR: { abs: 0x20 },
    LDA: { '#': 0xa9, zp: 0xa5, abs: 0xad, 'abs,X': 0xbd, 'abs,Y': 0xb9 },
    LDX: { '#': 0xa2, zp: 0xa6, abs: 0xae },
    LDY: { '#': 0xa0, zp: 0xa4, abs: 0xac },
    ORA: { '#': 0x09, zp: 0x05 },
    PHA: { imp: 0x48 },
    PLA: { imp: 0x68 },
    RTI: { imp: 0x40 },
    RTS: { imp: 0x60 },
    SEC: { imp: 0x38 },
    SEI: { imp: 0x78 },
    STA: { zp: 0x85, abs: 0x8d, 'zp,X': 0x95, 'abs,X': 0x9d, 'abs,Y': 0x99 },
    STX: { zp: 0x86, abs: 0x8e },
    STY: { zp: 0x84, abs: 0x8c },
    STZ: { zp: 0x64, abs: 0x9c, 'abs,X': 0x9e },
    TAX: { imp: 0xaa },
    TAY: { imp: 0xa8 },
    TXA: { imp: 0x8a },
    TXS: { imp: 0x9a },
};

const SIZE = { imp: 1, '#': 2, zp: 2, 'zp,X': 2, rel: 2, abs: 3, 'abs,X': 3, 'abs,Y': 3 };

export function assemble6502(origin, build) {
    const items = [];
    const labels = new Map();
    let pc = origin;
    const api = {
        label(name) {
            if (labels.has(name)) throw new Error(`label ${name} defined twice`);
            labels.set(name, pc);
        },
        op(mnemonic, mode = 'imp', operand = 0) {
            const opcode = OPCODES[mnemonic]?.[mode];
            if (opcode === undefined) throw new Error(`no ${mnemonic} ${mode}`);
            items.push({ pc, opcode, mode, operand, mnemonic });
            pc += SIZE[mode];
        },
        byte(...bytes) {
            items.push({ pc, bytes });
            pc += bytes.length;
        },
        word(...words) {
            for (const word of words) api.byte(word & 0xff, (word >> 8) & 0xff);
        },
        get pc() {
            return pc;
        },
    };
    build(api);
    const value = (operand) => {
        if (typeof operand === 'number') return operand;
        if (!labels.has(operand)) throw new Error(`unknown label ${operand}`);
        return labels.get(operand);
    };
    const out = new Uint8Array(pc - origin);
    for (const item of items) {
        const at = item.pc - origin;
        if (item.bytes) {
            out.set(item.bytes.map(value), at);
            continue;
        }
        out[at] = item.opcode;
        const operand = value(item.operand);
        if (item.mode === 'rel') {
            const offset = operand - (item.pc + 2);
            if (offset < -128 || offset > 127) throw new Error(`${item.mnemonic} to ${item.operand} is out of range`);
            out[at + 1] = offset & 0xff;
        } else if (SIZE[item.mode] === 2) {
            if (operand < 0 || operand > 0xff) throw new Error(`${item.mnemonic} operand ${operand} is not a byte`);
            out[at + 1] = operand;
        } else if (SIZE[item.mode] === 3) {
            out[at + 1] = operand & 0xff;
            out[at + 2] = (operand >> 8) & 0xff;
        }
    }
    return { bytes: out, labels };
}
