/*
 * mupen64plus SP DMA (RDRAM <-> DMEM/IMEM) on local arrays, no cartridge: the core's CPU-side registers
 * (rsp_core.c) and the LLE RSP's (cxd4 su.c), each against the hardware's rule. Built by test-n64-sp-dma.sh.
 *
 * The rule (n64brew.dev, Reality Signal Processor/Interface): one transfer only accesses the bank that
 * bit 12 of SP_MEM_ADDR selects and wraps around at its end; SP memory is always linear, the skip is
 * added to the RDRAM address after each row; rows are 8 to 4096 bytes in steps of 8.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef TEST_CXD4
#include "su.h"
RSP_INFO RSP_INFO_NAME;
void message(const char *body) { (void)body; } /* builds before 7 warn at the end of a bank */
enum { SP_MEM = 0x2000 };
static uint32_t sp_regs[8];
static uint32_t sp_words[SP_MEM / 4];
static uint32_t busy;
#define NAME "cxd4"
#else
#include "rsp/rsp_core.c"
enum { SP_MEM = SP_MEM_SIZE };
/* what the rest of rsp_core.c calls: no task or interrupt is started here */
rsp_plugin_functions rsp;
void cp0_update_count(void) { abort(); }
void add_interupt_event(int type, unsigned int delay) { abort(); }
void new_frame(void) { abort(); }
void protect_framebuffers(struct rdp_core *dp) { abort(); }
void unprotect_framebuffers(struct rdp_core *dp) { abort(); }
void clear_rcp_interrupt(struct r4300_core *r4300, uint32_t mask) { abort(); }
void signal_rcp_interrupt(struct r4300_core *r4300, uint32_t mask) { abort(); }
static struct rsp_core sp;
static struct ri_controller ri;
#define sp_words sp.mem
#define sp_regs sp.regs
#define NAME "core"
#endif

enum { RDRAM = 0x800000 };
static uint32_t *dram, *expected_dram;
static uint8_t expected_sp[SP_MEM];
static int failures, checks;

/* both memories hold big-endian words in host order */
static uint8_t *byte_at(void *memory, uint32_t address) { return (uint8_t *)memory + (address ^ 3); }

static void transfer(int to_sp, uint32_t mem, uint32_t ram, uint32_t len)
{
#ifdef TEST_CXD4
    sp_regs[0] = mem;
    sp_regs[1] = ram;
    sp_regs[to_sp ? 2 : 3] = len | 7; /* as its mtc0 does */
    if (to_sp) SP_DMA_READ(); else SP_DMA_WRITE();
#else
    write_rsp_regs(&sp, 0x04040000, mem, ~0u);
    write_rsp_regs(&sp, 0x04040004, ram, ~0u);
    write_rsp_regs(&sp, to_sp ? 0x04040008 : 0x0404000c, len, ~0u);
#endif
}

static void check(const char *label, int to_sp, uint32_t mem, uint32_t ram, unsigned bytes, unsigned rows, unsigned skip)
{
    uint32_t value = 0x9e3779b9u ^ mem ^ ram, before[8], after[8];
    uint32_t span = rows * (bytes + skip), from = ram >= 64 ? ram - 64 : 0, n = 0;
    if (ram + span - skip > RDRAM) abort(); /* only transfers inside RDRAM */
    for (uint32_t i = 0; i < SP_MEM / 4; i++) sp_words[i] = value = value * 1664525u + 1013904223u;
    for (uint32_t a = from & ~3u; a < RDRAM && a < ram + span + 64; a += 4) dram[a / 4] = value = value * 1664525u + 1013904223u;
    memcpy(expected_sp, sp_words, SP_MEM);
    memcpy(expected_dram, dram, RDRAM);
    for (unsigned row = 0; row < rows; row++)
        for (unsigned i = 0; i < bytes; i++, n++) {
            uint8_t *s = byte_at(expected_sp, (mem & 0x1000) | ((mem + n) & 0xfff));
            uint8_t *d = byte_at(expected_dram, ram + row * (bytes + skip) + i);
            if (to_sp) *s = *d; else *d = *s;
        }
    uint32_t len = (skip << 20) | ((rows - 1) << 12) | (bytes - 1);
    memcpy(before, sp_regs, sizeof(before));
    before[0] = mem;
    before[1] = ram;
    before[to_sp ? 2 : 3] = len;
    transfer(to_sp, mem, ram, len);
    memcpy(after, sp_regs, sizeof(after));
    int bad_sp = memcmp(expected_sp, sp_words, SP_MEM) != 0, bad_ram = memcmp(expected_dram, dram, RDRAM) != 0;
    int bad_regs = memcmp(before, after, sizeof(after)) != 0;
    checks++;
    if (bad_sp || bad_ram || bad_regs) {
        failures++;
        printf("FAIL " NAME " %s, %s: mem %04x ram %06x, %u x %u, skip %u:%s%s%s\n", label, to_sp ? "RDRAM to SP" : "SP to RDRAM",
               mem, ram, rows, bytes, skip, bad_sp ? " SP memory" : "", bad_ram ? " RDRAM" : "", bad_regs ? " registers" : "");
    }
}

int main(void)
{
    dram = calloc(1, RDRAM);
    expected_dram = calloc(1, RDRAM);
#ifdef TEST_CXD4
    DRAM = (pu8)dram;
    DMEM = (pu8)sp_words;
    IMEM = DMEM + 0x1000;
    for (int i = 0; i < 8; i++) CR[i] = (pu32)&sp_regs[i];
    RSP_INFO_NAME.SP_RD_LEN_REG = CR[2];
    RSP_INFO_NAME.SP_WR_LEN_REG = CR[3];
    RSP_INFO_NAME.SP_STATUS_REG = CR[4];
    RSP_INFO_NAME.SP_DMA_BUSY_REG = (pu32)&busy;
#else
    ri.rdram.dram = dram;
    ri.rdram.dram_size = RDRAM;
    sp.ri = &ri;
#endif
    for (int to_sp = 0; to_sp < 2; to_sp++)
        for (uint32_t bank = 0; bank < 0x2000; bank += 0x1000) {
            check("one word", to_sp, bank | 0x100, 0x1000, 8, 1, 0);
            check("rows with a skip", to_sp, bank | 0x040, 0x2000, 64, 5, 24);
            check("a whole bank", to_sp, bank, 0x4000, 4096, 1, 0);
            check("up to the end", to_sp, bank | 0xfc0, 0x4000, 64, 1, 0);
            check("the end of RDRAM", to_sp, bank | 0x200, RDRAM - 256, 256, 1, 0);
        }
    int usual = failures;
    for (int to_sp = 0; to_sp < 2; to_sp++)
        for (uint32_t bank = 0; bank < 0x2000; bank += 0x1000) {
            check("one word past the end", to_sp, bank | 0xff8, 0x6000, 16, 1, 0);
            check("a row boundary at the end", to_sp, bank | 0xff8, 0x6000, 8, 2, 8);
        }
    printf("n64 SP DMA, " NAME ": %d usual failures, %d at the end of a bank\n", usual, failures - usual);
    if (failures) return 1; /* without the wrap the longer ones would leave the arrays */

    for (int to_sp = 0; to_sp < 2; to_sp++)
        for (uint32_t bank = 0; bank < 0x2000; bank += 0x1000) {
            check("a whole bank from the middle", to_sp, bank | 0x800, 0x8000, 4096, 1, 0);
            check("more than a bank: the last rows stay", to_sp, bank | 0xf00, 0x8000, 512, 20, 40);
            check("the longest transfer", to_sp, bank | 0x008, 0x10000, 4096, 256, 0xff8);
        }
    srand(2701);
    for (int i = 0; i < 300; i++) {
        unsigned bytes = 8 * (1 + rand() % (i % 2 ? 512 : 32)), rows = 1 + rand() % 12, skip = 8 * (rand() % 64);
        check("random", rand() & 1, (rand() % 0x400) * 8, (rand() % 0x4000) * 8, bytes, rows, skip);
    }
    printf("n64 SP DMA, " NAME ": %d transfers, %d failures\n", checks, failures);
    return failures != 0;
}
