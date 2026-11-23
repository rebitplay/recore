/* Original, hand-assembled HuC6280 test HuCard; no third-party ROM bytes.
 * Bank 0 sits at $E000 after reset. RAM is mapped at $2000 and the 2 KiB backup RAM at $4000.
 * The VDC vertical-blank interrupt increments a counter at RAM $2000 every frame and stores the
 * pad state at $2002 (low nibble Up/Right/Down/Left, high nibble I/II/Select/Run). Holding any
 * button increments the counter once more and increments backup RAM byte 16, so a test can see a
 * battery save change. Boot copies backup RAM byte 16 to $2003. PSG channel 0 plays a square wave.
 */
export const PCE_TEST_RAM = { counter: 0, input: 2, restored: 3 };
export const PCE_TEST_SAVE_BYTE = 16;

export function pceTestRom() {
    const rom = new Uint8Array(32 * 1024).fill(0xff);
    const bytes = [];
    const labels = new Map();
    const branches = [];
    const emit = (...values) => bytes.push(...values.map((v) => v & 255));
    const abs = (opcode, address) => emit(opcode, address & 255, address >> 8);
    const label = (name) => labels.set(name, 0xe000 + bytes.length);
    const branch = (opcode, name) => {
        emit(opcode, 0);
        branches.push([bytes.length - 1, name]);
    };
    const lda = (value) => emit(0xa9, value);
    const sta = (address) => abs(0x8d, address);
    const stz = (address) => abs(0x9c, address);
    const inc = (address) => abs(0xee, address);

    label('reset');
    emit(0x78, 0xd4, 0xd8, 0xa2, 0xff, 0x9a); // SEI, CSH, CLD, LDX #$FF, TXS
    lda(0xff), emit(0x53, 0x01); // TAM: MPR0 = I/O
    lda(0xf8), emit(0x53, 0x02); // TAM: MPR1 = RAM
    lda(0xf7), emit(0x53, 0x04); // TAM: MPR2 = backup RAM
    stz(0x2000), stz(0x2001), stz(0x2002);
    abs(0xad, 0x4000 + PCE_TEST_SAVE_BYTE), sta(0x2003); // the battery byte the game sees on boot

    stz(0x0800); // PSG channel 0
    lda(0xff), sta(0x0801); // main volume
    lda(0x40), sta(0x0804), stz(0x0804); // reset the waveform index, channel off
    emit(0xa2, 0x20); // LDX #32
    label('wave');
    emit(0x8a, 0x29, 0x10); // TXA, AND #$10
    sta(0x0806);
    emit(0xca); // DEX
    branch(0xd0, 'wave');
    lda(0x80), sta(0x0802), lda(0x01), sta(0x0803); // frequency
    lda(0xff), sta(0x0805); // balance
    lda(0x9f), sta(0x0804); // channel on, full volume

    emit(0x03, 0x05, 0x13, 0x08, 0x23, 0x00); // ST0 #5 (CR), ST1 #$08 (vblank IRQ), ST2 #0
    lda(0x05), sta(0x1402); // enable only IRQ1 (VDC)
    emit(0x58); // CLI
    label('idle');
    branch(0x80, 'idle');

    label('vblank');
    emit(0x48); // PHA
    abs(0xad, 0x0000); // read VDC status: acknowledges the interrupt
    inc(0x2000);
    lda(0x01), sta(0x1000), lda(0x03), sta(0x1000), lda(0x01), sta(0x1000); // pad 1, directions
    abs(0xad, 0x1000), emit(0x29, 0x0f, 0x49, 0x0f), sta(0x2004);
    lda(0x00), sta(0x1000); // buttons
    abs(0xad, 0x1000), emit(0x29, 0x0f, 0x49, 0x0f, 0x0a, 0x0a, 0x0a, 0x0a);
    abs(0x0d, 0x2004), sta(0x2002);
    branch(0xf0, 'done');
    inc(0x2000);
    inc(0x4000 + PCE_TEST_SAVE_BYTE);
    label('done');
    emit(0x68, 0x40); // PLA, RTI

    for (const [offset, name] of branches) {
        const target = labels.get(name) - 0xe000;
        const relative = target - (offset + 1);
        if (relative < -128 || relative > 127) throw new Error(`branch to ${name} out of range`);
        bytes[offset] = relative & 255;
    }
    rom.set(bytes, 0);
    const vector = (offset, name) => {
        rom[offset] = labels.get(name) & 255;
        rom[offset + 1] = labels.get(name) >> 8;
    };
    vector(0x1ff6, 'idle'); // IRQ2 (unused)
    vector(0x1ff8, 'vblank'); // IRQ1: VDC
    vector(0x1ffa, 'idle'); // timer (unused)
    vector(0x1ffc, 'idle'); // NMI (unused)
    vector(0x1ffe, 'reset');
    return rom;
}
