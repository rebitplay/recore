/*
 * mupen64plus SP DMA (RDRAM <-> DMEM/IMEM) on local arrays, no cartridge: the core's CPU-side registers
 * (rsp_core.c) and the LLE RSP's (cxd4 su.c), each against the hardware's rule. Built by test-n64-sp-dma.sh.
 *
 * The rule (n64brew.dev, Reality Signal Processor/Interface): one transfer only accesses the bank that
 * bit 12 of SP_MEM_ADDR selects and wraps around at its end; SP memory is always linear, the skip is
 * added to the RDRAM address after each row; rows are 8 to 4096 bytes in steps of 8.
 * Past the installed RDRAM (n64brew.dev, RDRAM Interface, Memory addressing) no chip answers: reads are 0,
 * writes are ignored, and there is no mirror.
 *
 * The array is as large as the furthest address a transfer can reach; only its first dram_size bytes are the
 * RDRAM. So nothing leaves the array even in a build without the check: the rest must stay as it was, its
 * data must not be seen, and with AddressSanitizer it is off limits while the transfer runs.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __has_feature
#if __has_feature(address_sanitizer) && !defined(__SANITIZE_ADDRESS__)
#define __SANITIZE_ADDRESS__ 1
#endif
#endif
#ifdef __SANITIZE_ADDRESS__
#include <sanitizer/asan_interface.h>
#else
#define ASAN_POISON_MEMORY_REGION(from, size) ((void)0)
#define ASAN_UNPOISON_MEMORY_REGION(from, size) ((void)0)
#endif

#ifdef TEST_CXD4
#include "su.h"
RSP_INFO RSP_INFO_NAME;
void message(const char *body) { (void)body; } /* builds before 7 warn at the end of a bank */
enum { SP_MEM = 0x2000 };
static uint32_t sp_regs[8];
static uint32_t sp_words[SP_MEM / 4];
static uint32_t busy;
#define NAME "cxd4"
#define ADDRESS(a) ((a) & 0xffffff) /* its pointer has 24 bits, as before; the core's goes on past them */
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
#define ADDRESS(a) (a)
#endif

enum { RDRAM = 0x800000, ARRAY = 0x1200000 }; /* 24-bit start + 256 rows of 4096 + 4088 bytes */
static uint32_t dram_size = RDRAM;
static int off_limits; /* set once the plain comparisons pass */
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
    if (ram + span + 64 > ARRAY) abort(); /* only transfers inside the array */
    for (uint32_t i = 0; i < SP_MEM / 4; i++) sp_words[i] = value = value * 1664525u + 1013904223u;
    for (uint32_t a = from & ~3u; a < ram + span + 64; a += 4) dram[a / 4] = value = value * 1664525u + 1013904223u;
    memcpy(expected_sp, sp_words, SP_MEM);
    memcpy(expected_dram, dram, ARRAY);
    for (unsigned row = 0; row < rows; row++)
        for (unsigned i = 0; i < bytes; i++, n++) {
            uint8_t *s = byte_at(expected_sp, (mem & 0x1000) | ((mem + n) & 0xfff));
            uint32_t a = ADDRESS(ram + row * (bytes + skip) + i);
            if (to_sp) *s = a < dram_size ? *byte_at(expected_dram, a) : 0;
            else if (a < dram_size) *byte_at(expected_dram, a) = *s;
        }
    uint32_t len = (skip << 20) | ((rows - 1) << 12) | (bytes - 1);
    memcpy(before, sp_regs, sizeof(before));
    before[0] = mem;
    before[1] = ram;
    before[to_sp ? 2 : 3] = len;
    if (off_limits) ASAN_POISON_MEMORY_REGION((uint8_t *)dram + dram_size, ARRAY - dram_size);
    transfer(to_sp, mem, ram, len);
    ASAN_UNPOISON_MEMORY_REGION(dram, ARRAY);
    memcpy(after, sp_regs, sizeof(after));
    int bad_sp = memcmp(expected_sp, sp_words, SP_MEM) != 0, bad_ram = memcmp(expected_dram, dram, ARRAY) != 0;
    int bad_regs = memcmp(before, after, sizeof(after)) != 0;
    checks++;
    if (bad_sp || bad_ram || bad_regs) {
        failures++;
        printf("FAIL " NAME " %s, %s: mem %04x ram %06x, %u x %u, skip %u:%s%s%s\n", label, to_sp ? "RDRAM to SP" : "SP to RDRAM",
               mem, ram, rows, bytes, skip, bad_sp ? " SP memory" : "", bad_ram ? " RDRAM" : "", bad_regs ? " registers" : "");
    }
}

/* transfers that start before, at or after the end of the RDRAM */
static void past_the_end(uint32_t end)
{
    for (int to_sp = 0; to_sp < 2; to_sp++)
        for (uint32_t bank = 0; bank < 0x2000; bank += 0x1000) {
            check("the last word of RDRAM", to_sp, bank | 0x100, end - 8, 8, 1, 0);
            check("one word past RDRAM", to_sp, bank | 0x100, end - 8, 16, 1, 0);
            check("from the end of RDRAM", to_sp, bank | 0x100, end, 64, 1, 0);
            check("rows across the end of RDRAM", to_sp, bank | 0x040, end - 200, 64, 5, 24);
            check("a skip across the end of RDRAM", to_sp, bank | 0x040, end - 64, 64, 2, 4088);
            check("both ends", to_sp, bank | 0xfc0, end - 64, 256, 2, 8);
            check("far past RDRAM", to_sp, bank | 0x200, 0xc00000, 4096, 4, 8);
            check("across 24 bits", to_sp, bank | 0x200, 0xfffff8, 16, 2, 8);
            check("the longest from the last word", to_sp, bank | 0x008, end - 8, 4096, 256, 4088);
            check("the longest from the last address", to_sp, bank | 0x008, 0xfffff8, 4096, 256, 4088);
        }
}

int main(void)
{
    dram = calloc(1, ARRAY);
    expected_dram = calloc(1, ARRAY);
    for (uint32_t i = 0, value = 2701; i < ARRAY / 4; i++) dram[i] = value = value * 1664525u + 1013904223u;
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
    int inside = failures;
    past_the_end(RDRAM);
    printf("n64 SP DMA, " NAME ": %d failures inside RDRAM, %d past its end\n", inside, failures - inside);
    if (!failures) {
        off_limits = 1; /* a read whose value is thrown away counts too */
        past_the_end(RDRAM);
        for (int i = 0; i < 100; i++) {
            unsigned bytes = 8 * (1 + rand() % 512), rows = 1 + rand() % 12, skip = 8 * (rand() % 512);
            check("random around the end", rand() & 1, (rand() % 0x400) * 8, RDRAM - 0x8000 + (rand() % 0x2000) * 8, bytes, rows, skip);
        }
#ifndef TEST_CXD4 /* cxd4 is not told the size: 8 MB, which is what the core always installs */
        ri.rdram.dram_size = dram_size = 0x400000;
        past_the_end(dram_size);
#endif
    }
    printf("n64 SP DMA, " NAME ": %d transfers, %d failures\n", checks, failures);
    return failures != 0;
}
