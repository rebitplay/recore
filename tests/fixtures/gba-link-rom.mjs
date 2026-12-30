/*
 * A generated GBA link-cable cartridge (no commercial content) that every seat of a room runs.
 * It exchanges MULTI words and, while a seat holds B, makes that seat switch SIO mode in a tight
 * loop (a "storm"), which is what fills the lockstep's event queues.
 *
 * - Every word carries its sender in the top nibble and a counter below, so each receiver can tell
 *   a correct word from a wrong one; 0xffff is a seat that was not there.
 * - Results are words in IWRAM (GBA_LINK_*), read with recore_ext_link_read_memory.
 */
import { assemble, cartridge } from './gba-test-rom.mjs';

export const GBA_LINK_TRANSFERS = 0x03000000; // exchanges seen
export const GBA_LINK_HASH = 0x03000004; // running hash of every word received, in order
export const GBA_LINK_BAD = 0x03000008; // words that carry the wrong sender
export const GBA_LINK_STORMS = 0x0300000c; // storm loops done
export const GBA_LINK_VALID = 0x03000010; // + 4 * seat: correct words from that seat
export const GBA_LINK_TIMEOUTS = 0x03000020; // exchanges that never ended (clock owner)
export const KEY_STORM = 1 << 1;

const MULTI = 0x2000;

/**
 * baud: 0 (9600, a 4-seat exchange lasts 125829 cycles) to 3 (115200).
 * storm: 'cpu' two SIOCNT writes per loop with `hold` delay loops after each
 *        (`holdFirst` for seat 1, so that seats can storm at different rates);
 *        'stm' two mode changes in one instruction (SIOCNT, then RCNT);
 *        'dma' DMA3 copies 64 alternating SIOCNT values while the CPU is stopped.
 * save: also keeps the exchange count's low byte in battery SRAM byte 0, and this seat's id in byte 1.
 * soundDma: also feeds direct sound from DMA1, as games do, for rollback tests.
 */
export function gbaLinkRom({ baud = 3, storm = 'cpu', hold = 1, holdFirst = hold, gap = 0x100, soundDma = false, save = false } = {}) {
    const words = assemble((a) => {
        const count = (offset) => {
            a.ldr(2, 4, offset);
            a.add(2, 2, 1);
            a.str(2, 4, offset);
        };
        const delay = (name, loops, first = loops) => {
            if (!loops) return;
            a.ldrConst(7, loops);
            if (first !== loops) {
                a.cmp(8, 0x1000);
                a.bne(name);
                a.ldrConst(7, first);
            }
            a.label(name);
            a.subs(7, 7, 1);
            a.bne(name);
        };
        // r0 SIO base, r4 results, r5 send counter, r8 this seat's id << 12, r9 last MULTI0, r10 VRAM
        a.mov(0, 0x04000000);
        a.ldrConst(1, 0x0403);
        a.strh(1, 0, 0x00); // mode 3, BG2
        if (soundDma) {
            a.ldrConst(1, 0x0080);
            a.strh(1, 0, 0x84);
            a.ldrConst(1, 0x0b04);
            a.strh(1, 0, 0x82);
            a.ldrConst(1, 0x08000100); // the program itself is the sample data
            a.str(1, 0, 0xbc);
            a.ldrConst(1, 0x040000a0);
            a.str(1, 0, 0xc0);
            a.ldrConst(1, 0xb6400004);
            a.str(1, 0, 0xc4);
            a.ldrConst(1, 0x0080ff00);
            a.str(1, 0, 0x100);
        }
        // storm values for the DMA, in EWRAM
        a.mov(2, 0x02000000);
        a.ldrConst(1, MULTI | baud);
        a.mov(3, 32);
        a.label('table');
        a.strPost4(1, 2); // MULTI, then 0 (NORMAL 8)
        a.subs(3, 3, 1);
        a.bne('table');
        a.orr(0, 0, 0x120);
        a.mov(4, 0x03000000);
        a.mov(10, 0x06000000);
        a.mov(5, 0);
        a.mov(9, 0);
        a.mov(1, 0);
        a.strh(1, 0, 0x14); // RCNT: SIO modes

        a.label('top');
        a.ldrConst(1, MULTI | baud);
        a.strh(1, 0, 0x08);
        a.ldrh(1, 0, 0x08);
        a.and(8, 1, 0x30);
        a.orrReg(8, 8, 8, 8);
        a.and(8, 8, 0x3000); // id << 12
        a.ldrh(2, 0, 0x10);
        a.tst(2, KEY_STORM);
        a.beq('storm');
        a.add(5, 5, 1);
        a.and(3, 5, 0xf00);
        a.and(5, 5, 0xff);
        a.orrReg(5, 5, 3);
        a.orrReg(6, 8, 5);
        a.strh(6, 0, 0x0a);
        a.tst(1, 4);
        a.bne('guest');

        // clock owner: exchange when every console is in MULTI mode
        a.tst(1, 8);
        a.beq('top');
        a.ldrConst(1, MULTI | 0x80 | baud);
        a.strh(1, 0, 0x08);
        a.ldrConst(7, 0x8000);
        a.label('busy');
        a.ldrh(1, 0, 0x08);
        a.tst(1, 0x80);
        a.beq('record');
        a.subs(7, 7, 1);
        a.bne('busy');
        count(0x20);
        a.b('top');

        // others: wait a while for a new word from the clock owner, then look at the keys again
        a.label('guest');
        a.ldrConst(7, 0x400);
        a.label('poll');
        a.ldrh(1, 0, 0x00);
        a.cmpReg(1, 9);
        a.bne('changed');
        a.subs(7, 7, 1);
        a.bne('poll');
        a.b('top');
        a.label('changed');
        a.ldrh(1, 0, 0x08);
        a.tst(1, 0x80);
        a.bne('changed');
        a.ldrh(9, 0, 0x00);

        a.label('record');
        count(0x00);
        if (save) {
            a.mov(11, 0x0e000000);
            a.strb(2, 11, 0);
            a.lsr(2, 8, 12);
            a.strb(2, 11, 1);
        }
        a.ldr(3, 4, 0x04);
        for (let seat = 0; seat < 4; seat += 1) {
            a.ldrh(1, 0, seat * 2);
            a.addReg(3, 3, 3, 5);
            a.addReg(3, 3, 1);
            a.lsr(2, 1, 12);
            a.cmp(2, 0xf);
            a.beq(`next${seat}`);
            a.cmp(2, seat);
            a.bne(`bad${seat}`);
            count(0x10 + seat * 4);
            a.b(`next${seat}`);
            a.label(`bad${seat}`);
            count(0x08);
            a.label(`next${seat}`);
        }
        a.str(3, 4, 0x04);
        a.and(2, 5, 0xff);
        a.addReg(2, 10, 2, 1);
        a.strh(3, 2, 0); // something to look at
        a.tst(8, 0x3000);
        a.bne('top');
        delay('gap', gap);
        a.b('top');

        a.label('storm');
        count(0x0c);
        if (storm === 'cpu') {
            a.mov(1, 0);
            a.strh(1, 0, 0x08);
            delay('hold0', hold, holdFirst);
            a.ldrConst(1, MULTI | baud);
            a.strh(1, 0, 0x08);
            delay('hold1', hold, holdFirst);
        } else if (storm === 'stm') {
            // MULTI -> NORMAL 8 -> GPIO at one cycle count, then back
            a.mov(11, 0x04000000);
            a.orr(11, 11, 0x120);
            a.add(11, 11, 8);
            a.mov(1, 0);
            a.mov(2, 0);
            a.mov(3, 0);
            a.mov(6, 0x8000);
            a.stm(11, [1, 2, 3, 6]);
            a.mov(6, 0);
            a.stm(11, [1, 2, 3, 6]);
            delay('hold2', hold);
        } else {
            a.mov(11, 0x04000000);
            a.mov(1, 0x02000000);
            a.str(1, 11, 0xd4);
            a.ldrConst(1, 0x04000128);
            a.str(1, 11, 0xd8);
            a.ldrConst(1, 0x80400040); // enable, 16-bit, source up, destination fixed, 64 units
            a.str(1, 11, 0xdc);
            delay('hold3', hold);
        }
        a.b('top');
    });
    return cartridge(words, 'RECORE LINK');
}
