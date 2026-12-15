/*
 * The `gen3-link` extension: Gen 3 Link, a latency-tolerant GBA link cable for one console per device.
 *
 * Every player runs only their own GBA (the normal libretro single-player instance: its video,
 * audio, saves and achievements are unchanged). This extension attaches a serial driver to that
 * console while a Gen 3 Link room runs and detaches it afterwards; nothing changes when it is not
 * opened, so single player and the other link modes never reach this code.
 *
 * The cable (research: docs/gen3-link.md):
 *   - Seat 0 (the host) clocks multiplayer transfers. Transfer `slot` of host frame F pairs the
 *     host's word with each guest's reply to transfer `slot` of host frame F - K (or 0 if that
 *     frame had fewer transfers). The host only starts frame F once every guest reply of frame
 *     F - K is in and every guest finished frame F - K + D, so a frame never stalls in the middle,
 *     every word is known when a transfer starts, and the host is never more than K - D frames
 *     ahead of a guest.
 *   - At the end of each frame the host publishes the frame's transfers (cycle offset in the
 *     frame, length, words) as a bundle. A guest replays host frame F during its own frame F + D at
 *     the same cycle offsets, answers each transfer with its own word, and only starts frame G
 *     once the bundle of host frame G - D is in. Both consoles therefore pause together (never
 *     error) when the network stalls.
 *   - Gen 3 Pokemon (flag RECORE_GEN3_LINK_FLAG_GEN3) checksum every 9-transfer block over the words
 *     each console received; under the skew the consoles received different pairs, so each side
 *     replaces the others' slot-0 checksum with its own sum, only between two full blocks.
 *   - A transfer the game cancels (a mode switch) is aborted like on hardware; every host transfer
 *     is still answered so the pairing never waits on it. A host transfer cancelled after its frame
 *     was published already completed on the guests (they replay whole frames); the host side
 *     still ends it as aborted.
 *   - Unplugging (close) ends a transfer in flight as with no partner (0xFFFF from every other
 *     seat) and restores the lines of a console without a cable, so a game polling the busy bit
 *     sees its link error instead of hanging.
 *
 * Messages (little endian) the host passes between devices unchanged and in order:
 *   bundle (host -> guests): u8 type=1, i8 host SIO mode, u16 count, u32 host frame,
 *                            count x { u32 offset, u16 cycles (low), u8 flags, u8 cycles (high),
 *                                      u16 words[4] }
 *                            (build 7 sent the high byte as 0: slow 3-4 player transfers came out
 *                            65,536 cycles short; both builds read each other's bundles)
 *   replies (guest -> host): u8 type=2, u8 seat, i8 guest SIO mode, u8 0, u32 guest frame,
 *                            u16 count, u16 0, count x { u32 host frame, u16 slot, u16 word }
 *
 * Built only into artifacts whose recipe defines RECORE_EXT_GEN3_LINK (compiled with the mGBA
 * core's own flags); without it every export answers RECORE_E_UNSUPPORTED (or 0 / NULL).
 */
#include "recore_internal.h"

#ifdef RECORE_EXT_GEN3_LINK

#include <mgba/core/core.h>
#include <mgba/core/timing.h>
#include <mgba/gba/interface.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/io.h>
#include <mgba/internal/gba/sio.h>

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* mgba-libretro-core.patch: the libretro single-player core instance */
struct mCore *recoreMgbaLibretroCore(void);

#define GEN3_LINK_MAX_PLAYERS 4
#define GEN3_LINK_RING 256u           /* frames of transfer history; K and D are below this */
#define GEN3_LINK_MAX_SLOTS 192u      /* multiplayer transfers in one frame (~1,500 cycles each at least) */
#define GEN3_LINK_MAX_DELAY 60u
#define GEN3_LINK_BUNDLE_HEADER 8u
#define GEN3_LINK_BUNDLE_ENTRY 16u
#define GEN3_LINK_REPLY_HEADER 12u
#define GEN3_LINK_REPLY_ENTRY 8u
#define GEN3_LINK_MAX_REPLIES (4u * GEN3_LINK_MAX_SLOTS) /* answers in one guest frame, carried-over ones included */
#define GEN3_LINK_OUT_MAX (GEN3_LINK_BUNDLE_HEADER + GEN3_LINK_MAX_SLOTS * GEN3_LINK_BUNDLE_ENTRY > GEN3_LINK_REPLY_HEADER + GEN3_LINK_MAX_REPLIES * GEN3_LINK_REPLY_ENTRY ? GEN3_LINK_BUNDLE_HEADER + GEN3_LINK_MAX_SLOTS * GEN3_LINK_BUNDLE_ENTRY : GEN3_LINK_REPLY_HEADER + GEN3_LINK_MAX_REPLIES * GEN3_LINK_REPLY_ENTRY)
#define GEN3_LINK_FLAG_ABORTED 0x01u
#define GEN3_LINK_FRAME_CYCLES 280896u /* one GBA frame */
#define GEN3_LINK_MAX_OFFSET (2u * GEN3_LINK_FRAME_CYCLES) /* a frame runs a little over when the core overshoots */
#define GEN3_LINK_MAX_CYCLES 131072u   /* the slowest transfer (9,600 baud, four GBAs) is 125,829 */
#define GEN3_LINK_GEN3_BLOCK 9u
#define GEN3_LINK_MODE_UNKNOWN (-1)

enum Gen3LinkRole { GEN3_LINK_HOST = 0, GEN3_LINK_GUEST = 1 };

struct Gen3LinkTransfer {
    uint32_t offset;
    uint32_t cycles;
    uint8_t flags;
    uint16_t words[4];
    /* host: guests' replies to this transfer */
    uint16_t reply[4];
    uint8_t replied;
};

struct Gen3LinkFrame {
    uint32_t frame;      /* host frame number this entry holds (UINT32_MAX: empty) */
    uint16_t count;
    bool complete;       /* host: frame closed; guest: bundle received */
    int8_t hostMode;
    struct Gen3LinkTransfer transfers[GEN3_LINK_MAX_SLOTS];
};

/* the checksum phase of one host frame, as this console saw it */
struct Gen3LinkGen3 {
    uint32_t frame;      /* host frame of the current block */
    uint32_t next;       /* the slot expected next: a gap (an aborted or skipped transfer) breaks the block */
    bool contiguous;
    uint16_t sum;
    uint32_t prevFrame;
    bool prevBlock;      /* the previous host frame was exactly one full 9-transfer block */
    uint16_t prevSum;
    uint32_t fixed;
    bool started;
};

static struct {
    bool open;
    enum Gen3LinkRole role;
    uint32_t seat;
    uint32_t players;
    uint32_t delay;      /* D: host frame F plays in guest frame F + D */
    uint32_t replyLag;   /* K: host frame F pairs with guest replies to frame F - K */
    uint32_t flags;
    struct mCore *core;
    struct GBA *gba;
    struct GBASIODriver driver;
    struct GBASIODriver *previousDriver;
    struct mTimingEvent hostEvent;
    struct mTimingEvent applyEvent;
    /* emulated cycles since open */
    int64_t emu;
    uint32_t lastNow;
    int64_t frameStart;
    uint32_t frame;      /* the frame being run (host: host frame, guest: guest frame) */
    bool inFrame;
    enum GBASIOMode mode;
    int8_t peerMode[GEN3_LINK_MAX_PLAYERS];
    struct Gen3LinkFrame *ring; /* GEN3_LINK_RING frames */
    /* host */
    int64_t guestDone[GEN3_LINK_MAX_PLAYERS]; /* the last frame each guest finished (from its replies) */
    bool busy;
    uint32_t curFrame;
    uint16_t curSlot;
    /* guest: a cursor over the host's transfers, replayed in order */
    uint32_t applyFrame;  /* host frame of the next transfer to replay */
    uint16_t applyNext;   /* its slot */
    int64_t guestStart[GEN3_LINK_RING]; /* emulated cycle each guest frame started at */
    bool slaveBusy;
    uint32_t slaveFrame;  /* host frame of the transfer in flight */
    uint16_t data[4];
    uint8_t *replies;     /* this guest frame's answers (GEN3_LINK_REPLY_ENTRY each) */
    uint32_t replyCount;
    /* the message end_frame prepared, until recore_ext_gen3_link_outgoing takes it */
    uint8_t *out;
    uint32_t outSize;
    bool outPending;
    /* gen 3 */
    struct Gen3LinkGen3 gen3;
    /* stats */
    uint32_t transfers;
    uint32_t fills;
    uint32_t aborts;
    uint32_t lateApplies;
    uint32_t waits;
} P;

static struct Gen3LinkFrame *ringFrame(uint32_t frame) {
    return &P.ring[frame % GEN3_LINK_RING];
}

static int64_t gen3LinkEmu(void) {
    uint32_t now = (uint32_t) mTimingCurrentTime(&P.gba->timing);
    P.emu += (int32_t) (now - P.lastNow);
    P.lastNow = now;
    return P.emu;
}

static void gen3LinkApplyReady(void) {
    if (P.mode != GBA_SIO_MULTI) {
        return;
    }
    bool ready = true;
    if (P.role == GEN3_LINK_HOST) {
        for (uint32_t i = 1; i < P.players; ++i) {
            ready = ready && P.peerMode[i] == GBA_SIO_MULTI;
        }
    } else {
        ready = P.peerMode[0] == GBA_SIO_MULTI;
    }
    struct GBASIO *sio = &P.gba->sio;
    sio->siocnt = GBASIOMultiplayerSetReady(sio->siocnt, ready);
    sio->rcnt = GBASIORegisterRCNTSetSd(sio->rcnt, ready);
}

static bool frameIsBlock(const struct Gen3LinkFrame *f, uint32_t frame) {
    if (f->frame != frame || f->count != GEN3_LINK_GEN3_BLOCK) {
        return false;
    }
    for (uint32_t slot = 0; slot < f->count; ++slot) {
        if (f->transfers[slot].flags & GEN3_LINK_FLAG_ABORTED) {
            return false;
        }
    }
    return true;
}

/*
 * Whether slot 0 of host frame `frame` carries the checksum: a guest holds the host's whole bundle
 * before it replays slot 0, so it repairs only when this frame and the one before are full
 * 9-transfer blocks (a handshake or a single-word exchange right after a block is never rewritten).
 * The host cannot know its own frame yet, and must not ask the peers: their words are K frames
 * behind, still from the handshake when the host's game starts checking blocks. It relies on its own
 * previous frame being a full, gap-free block (gen3LinkGen3's prevBlock), as pokeemerald's DoRecv does.
 */
static bool gen3BlockPhase(uint32_t frame) {
    if (P.role == GEN3_LINK_GUEST) {
        return frame >= 1 && frameIsBlock(ringFrame(frame), frame) && frameIsBlock(ringFrame(frame - 1), frame - 1);
    }
    return true;
}

static void gen3Roll(struct Gen3LinkGen3 *g, uint32_t frame) {
    if (g->started && g->frame != frame) {
        g->prevFrame = g->frame;
        g->prevBlock = g->contiguous && g->next == GEN3_LINK_GEN3_BLOCK;
        g->prevSum = g->sum;
    }
    if (!g->started || g->frame != frame) {
        g->frame = frame;
        g->next = 0;
        g->contiguous = true;
        g->sum = 0;
        g->started = true;
    }
}

/* A transfer this console aborted: the block it belongs to is not a full one. */
static void gen3LinkGen3Abort(uint32_t frame) {
    if (!(P.flags & RECORE_GEN3_LINK_FLAG_GEN3)) {
        return;
    }
    gen3Roll(&P.gen3, frame);
    P.gen3.contiguous = false;
}

/* gen 3 Pokemon block checksum (pokeemerald link.c DoRecv): see the file comment */
static void gen3LinkGen3(uint32_t frame, uint32_t slot, uint16_t data[4]) {
    if (!(P.flags & RECORE_GEN3_LINK_FLAG_GEN3)) {
        return;
    }
    struct Gen3LinkGen3 *g = &P.gen3;
    gen3Roll(g, frame);
    if (slot != g->next) {
        g->contiguous = false;
    }
    g->next = slot + 1;
    if (slot == 0) {
        bool block = g->prevFrame + 1 == frame && g->prevBlock && gen3BlockPhase(frame);
        if (block) {
            for (uint32_t i = 0; i < P.players; ++i) {
                if (i != P.seat && data[i] != g->prevSum) {
                    data[i] = g->prevSum;
                    ++g->fixed;
                }
            }
        }
        return;
    }
    if (slot < GEN3_LINK_GEN3_BLOCK) {
        for (uint32_t i = 0; i < P.players; ++i) {
            g->sum = (uint16_t) (g->sum + data[i]);
        }
    }
}

/* ---- serial driver ---- */
static bool drvInit(struct GBASIODriver *driver) { (void) driver; return true; }
static void drvDeinit(struct GBASIODriver *driver) { (void) driver; }
static void drvReset(struct GBASIODriver *driver) { (void) driver; }
static bool drvHandlesMode(struct GBASIODriver *driver, enum GBASIOMode mode) { (void) driver; (void) mode; return true; }
static int drvConnectedDevices(struct GBASIODriver *driver) { (void) driver; return (int) P.players - 1; }
static int drvDeviceId(struct GBASIODriver *driver) { (void) driver; return (int) P.seat; }
static uint16_t drvWriteSIOCNT(struct GBASIODriver *driver, uint16_t value) { (void) driver; return value; }
static uint16_t drvWriteRCNT(struct GBASIODriver *driver, uint16_t value) { (void) driver; return value; }

static void guestApply(void);

static void drvSetMode(struct GBASIODriver *driver, enum GBASIOMode mode) {
    (void) driver;
    if (P.mode == mode) {
        return;
    }
    P.mode = mode;
    struct GBASIO *sio = &P.gba->sio;
    if (P.role == GEN3_LINK_GUEST && P.slaveBusy) {
        /* like hardware: switching modes aborts the transfer in flight (its reply is already out);
           its completion must not fire if the game comes back to multiplayer before it was due */
        P.slaveBusy = false;
        mTimingDeschedule(&P.gba->timing, &sio->completeEvent);
        sio->siocnt = GBASIOMultiplayerClearBusy(sio->siocnt);
        gen3LinkGen3Abort(P.slaveFrame);
        ++P.aborts;
    }
    if (P.role == GEN3_LINK_HOST && P.busy) {
        /* the host's own transfer: abort it now (still published, so guests answer it) */
        P.busy = false;
        mTimingDeschedule(&P.gba->timing, &P.hostEvent);
        ringFrame(P.curFrame)->transfers[P.curSlot].flags |= GEN3_LINK_FLAG_ABORTED;
        sio->siocnt = GBASIOMultiplayerClearBusy(sio->siocnt);
        gen3LinkGen3Abort(P.curFrame);
        ++P.aborts;
    }
    gen3LinkApplyReady();
}

static bool drvStart(struct GBASIODriver *driver) {
    (void) driver;
    struct GBASIO *sio = &P.gba->sio;
    if (P.role != GEN3_LINK_HOST || sio->mode != GBA_SIO_MULTI || !P.inFrame) {
        return true; /* normal modes are not bridged: sio.c completes them as without a cable */
    }
    struct Gen3LinkFrame *f = ringFrame(P.frame);
    if (f->count >= GEN3_LINK_MAX_SLOTS) {
        return true; /* beyond any real game's transfer rate: complete it unpaired */
    }
    uint16_t slot = f->count++;
    struct Gen3LinkTransfer *t = &f->transfers[slot];
    memset(t, 0, sizeof(*t));
    t->offset = (uint32_t) (gen3LinkEmu() - P.frameStart);
    t->cycles = (uint32_t) GBASIOTransferCycles(sio->mode, sio->siocnt, (int) P.players - 1);
    t->words[0] = P.gba->memory.io[GBA_REG(SIOMLT_SEND)];
    /* pair with each guest's reply to the same slot K frames earlier (present: the frame was gated) */
    const struct Gen3LinkFrame *from = P.frame >= P.replyLag ? ringFrame(P.frame - P.replyLag) : NULL;
    bool paired = from && from->frame == P.frame - P.replyLag && slot < from->count;
    for (uint32_t i = 1; i < 4; ++i) {
        t->words[i] = i >= P.players ? 0xFFFF : paired ? from->transfers[slot].reply[i] : 0;
    }
    if (!paired) {
        ++P.fills;
    }
    P.busy = true;
    P.curFrame = P.frame;
    P.curSlot = slot;
    ++P.transfers;
    mTimingDeschedule(&P.gba->timing, &P.hostEvent);
    mTimingSchedule(&P.gba->timing, &P.hostEvent, t->cycles);
    return false;
}

static void hostComplete(struct mTiming *timing, void *context, uint32_t cyclesLate) {
    (void) timing;
    (void) context;
    if (!P.busy) {
        return;
    }
    P.busy = false;
    struct Gen3LinkTransfer *t = &ringFrame(P.curFrame)->transfers[P.curSlot];
    if (P.gba->sio.mode != GBA_SIO_MULTI) {
        t->flags |= GEN3_LINK_FLAG_ABORTED; /* still published, so guests answer it */
        gen3LinkGen3Abort(P.curFrame);
        ++P.aborts;
        return;
    }
    uint16_t data[4];
    memcpy(data, t->words, sizeof(data));
    gen3LinkGen3(P.curFrame, P.curSlot, data);
    GBASIOMultiplayerFinishTransfer(&P.gba->sio, data, cyclesLate);
}

static void drvFinishMultiplayer(struct GBASIODriver *driver, uint16_t data[4]) {
    (void) driver;
    memcpy(data, P.data, sizeof(P.data));
    P.slaveBusy = false;
    if (P.role == GEN3_LINK_GUEST) {
        guestApply();
    }
}

/* ---- guest replay ---- */
static void addReply(uint32_t hostFrame, uint16_t slot, uint16_t word) {
    if (P.replyCount >= GEN3_LINK_MAX_REPLIES) {
        return; /* unreachable at real transfer rates; the host would wait, never mis-pair */
    }
    uint8_t *entry = P.replies + P.replyCount * GEN3_LINK_REPLY_ENTRY;
    entry[0] = (uint8_t) hostFrame;
    entry[1] = (uint8_t) (hostFrame >> 8);
    entry[2] = (uint8_t) (hostFrame >> 16);
    entry[3] = (uint8_t) (hostFrame >> 24);
    entry[4] = (uint8_t) slot;
    entry[5] = (uint8_t) (slot >> 8);
    entry[6] = (uint8_t) word;
    entry[7] = (uint8_t) (word >> 8);
    ++P.replyCount;
}

static void guestServe(const struct Gen3LinkFrame *f, uint16_t slot) {
    const struct Gen3LinkTransfer *t = &f->transfers[slot];
    struct GBASIO *sio = &P.gba->sio;
    uint16_t word = 0xFFFF;
    if (!(t->flags & GEN3_LINK_FLAG_ABORTED) && sio->mode == GBA_SIO_MULTI) {
        word = P.gba->memory.io[GBA_REG(SIOMLT_SEND)];
        memcpy(P.data, t->words, sizeof(P.data));
        P.data[P.seat] = word;
        gen3LinkGen3(f->frame, slot, P.data);
        P.slaveBusy = true;
        P.slaveFrame = f->frame;
        sio->siocnt |= 0x80;
        mTimingDeschedule(&P.gba->timing, &sio->completeEvent);
        mTimingSchedule(&P.gba->timing, &sio->completeEvent, t->cycles);
        ++P.transfers;
    }
    addReply(f->frame, slot, word);
}

/*
 * Replays the host's transfers in order: host frame H at its cycle offsets inside guest frame
 * H + D. One still pending when its guest frame ended is replayed at once in the next frame (late),
 * so every transfer is answered.
 */
static void guestApply(void) {
    if (!P.inFrame) {
        return;
    }
    if (P.slaveBusy && !mTimingIsScheduled(&P.gba->timing, &P.gba->sio.completeEvent)) {
        /* the game cancelled the transfer: it will never complete */
        P.slaveBusy = false;
        gen3LinkGen3Abort(P.slaveFrame);
        ++P.aborts;
    }
    while (!P.slaveBusy && (int64_t) P.applyFrame + P.delay <= (int64_t) P.frame) {
        const struct Gen3LinkFrame *f = ringFrame(P.applyFrame);
        if (f->frame != P.applyFrame || !f->complete) {
            return; /* begin_frame checked the newest one; an older gap cannot happen in order */
        }
        if (P.applyNext >= f->count) {
            ++P.applyFrame;
            P.applyNext = 0;
            continue;
        }
        int64_t now = gen3LinkEmu();
        int64_t when = P.guestStart[(P.applyFrame + P.delay) % GEN3_LINK_RING] + f->transfers[P.applyNext].offset;
        if (now < when) {
            mTimingDeschedule(&P.gba->timing, &P.applyEvent);
            mTimingSchedule(&P.gba->timing, &P.applyEvent, (int32_t) (when - now));
            return;
        }
        if (now - when > 64) {
            ++P.lateApplies;
        }
        guestServe(f, P.applyNext++);
    }
}

static void applyEvent(struct mTiming *timing, void *context, uint32_t cyclesLate) {
    (void) timing;
    (void) context;
    (void) cyclesLate;
    guestApply();
}

static void gen3LinkReset(void) {
    for (uint32_t i = 0; i < GEN3_LINK_RING; ++i) {
        P.ring[i].frame = UINT32_MAX;
        P.ring[i].count = 0;
        P.ring[i].complete = false;
    }
}

/* ---- exports ---- */
RECORE_API const char *recore_ext_gen3_link_version(void) {
    return RECORE_GEN3_LINK_VERSION;
}

RECORE_API int recore_ext_gen3_link_open(uint32_t role, uint32_t seat, uint32_t players, uint32_t delay, uint32_t replyLag, uint32_t flags) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (P.open || role > GEN3_LINK_GUEST || players < 2 || players > GEN3_LINK_MAX_PLAYERS || seat >= players || (role == GEN3_LINK_HOST) != (seat == 0) ||
        delay > GEN3_LINK_MAX_DELAY || replyLag <= delay || replyLag >= GEN3_LINK_RING) {
        return RECORE_E_ARGUMENT;
    }
    struct mCore *core = recoreMgbaLibretroCore();
    if (!core || core->platform(core) != mPLATFORM_GBA) {
        return RECORE_E_UNSUPPORTED;
    }
    struct Gen3LinkFrame *ring = calloc(GEN3_LINK_RING, sizeof(*ring));
    uint8_t *out = malloc(GEN3_LINK_OUT_MAX);
    uint8_t *replies = malloc(GEN3_LINK_MAX_REPLIES * GEN3_LINK_REPLY_ENTRY);
    if (!ring || !out || !replies) {
        free(ring);
        free(out);
        free(replies);
        return RECORE_E_MEMORY;
    }
    memset(&P, 0, sizeof(P));
    P.ring = ring;
    P.out = out;
    P.replies = replies;
    P.role = (enum Gen3LinkRole) role;
    P.seat = seat;
    P.players = players;
    P.delay = delay;
    P.replyLag = replyLag;
    P.flags = flags;
    P.core = core;
    P.gba = core->board;
    P.mode = P.gba->sio.mode;
    for (uint32_t i = 0; i < GEN3_LINK_MAX_PLAYERS; ++i) {
        P.peerMode[i] = GEN3_LINK_MODE_UNKNOWN;
        P.guestDone[i] = -1;
    }
    gen3LinkReset();
    P.driver = (struct GBASIODriver) {
        .init = drvInit,
        .deinit = drvDeinit,
        .reset = drvReset,
        .handlesMode = drvHandlesMode,
        .setMode = drvSetMode,
        .connectedDevices = drvConnectedDevices,
        .deviceId = drvDeviceId,
        .writeSIOCNT = drvWriteSIOCNT,
        .writeRCNT = drvWriteRCNT,
        .start = drvStart,
        .finishMultiplayer = drvFinishMultiplayer,
    };
    P.hostEvent = (struct mTimingEvent) { .context = NULL, .callback = hostComplete, .name = "Gen 3 Link host transfer", .priority = 0x80 };
    P.applyEvent = (struct mTimingEvent) { .context = NULL, .callback = applyEvent, .name = "Gen 3 Link guest replay", .priority = 0x7E };
    P.previousDriver = P.gba->sio.driver;
    GBASIOSetDriver(&P.gba->sio, &P.driver);
    /* The console is usually already running: mGBA derives the cable's ID, slave and SI bits only at
       mode switches and SIOCNT writes, which happened without a cable. Refresh them now. */
    struct GBASIO *sio = &P.gba->sio;
    if (sio->mode == GBA_SIO_MULTI) {
        sio->rcnt = GBASIORegisterRCNTSetSi(sio->rcnt, P.seat != 0);
        sio->siocnt = GBASIOMultiplayerSetSlave(sio->siocnt, P.seat != 0);
        sio->siocnt = GBASIOMultiplayerSetId(sio->siocnt, P.seat);
    }
    P.lastNow = (uint32_t) mTimingCurrentTime(&P.gba->timing);
    P.open = true;
    return RECORE_OK;
}

RECORE_API int recore_ext_gen3_link_close(void) {
    if (!P.open) {
        return RECORE_OK;
    }
    if (P.gba) {
        struct GBASIO *sio = &P.gba->sio;
        mTimingDeschedule(&P.gba->timing, &P.hostEvent);
        mTimingDeschedule(&P.gba->timing, &P.applyEvent);
        bool inFlight = P.busy || P.slaveBusy || (sio->mode == GBA_SIO_MULTI && GBASIOMultiplayerIsBusy(sio->siocnt));
        if (P.slaveBusy) {
            mTimingDeschedule(&P.gba->timing, &sio->completeEvent);
        }
        uint16_t own = P.gba->memory.io[GBA_REG(SIOMLT_SEND)];
        GBASIOSetDriver(&P.gba->sio, P.previousDriver);
        if (sio->mode == GBA_SIO_MULTI) {
            /* the lines of a console without a cable (mGBA's own GBASIOWriteSIOCNT without a driver) */
            sio->rcnt = GBASIORegisterRCNTSetSi(sio->rcnt, false);
            sio->siocnt = GBASIOMultiplayerSetSlave(sio->siocnt, true);
            sio->siocnt = GBASIOMultiplayerSetId(sio->siocnt, 0);
            sio->siocnt = GBASIOMultiplayerFillReady(sio->siocnt);
            if (inFlight) {
                /* unplugged mid-transfer: it ends with nobody on the other end */
                uint16_t data[4] = { own, 0xFFFF, 0xFFFF, 0xFFFF };
                GBASIOMultiplayerFinishTransfer(sio, data, 0);
            }
        }
    }
    free(P.ring);
    free(P.out);
    free(P.replies);
    memset(&P, 0, sizeof(P));
    return RECORE_OK;
}

/*
 * Before running a frame: 1 when it may run (host: every guest reply of frame F - K is in;
 * guest: the host bundle of frame G - D is in), 0 to wait and ask again, < 0 on error.
 */
RECORE_API int recore_ext_gen3_link_begin_frame(void) {
    if (!P.open) {
        return RECORE_E_STATE;
    }
    if (P.inFrame) {
        return 1;
    }
    if (P.role == GEN3_LINK_HOST) {
        /* never more than K - D frames ahead of any guest, transfers or not (bounds the replay window) */
        if (P.frame >= P.replyLag) {
            int64_t need = (int64_t) P.frame - P.replyLag + P.delay;
            for (uint32_t i = 1; i < P.players; ++i) {
                if (P.guestDone[i] < need) {
                    ++P.waits;
                    return 0;
                }
            }
        }
        if (P.frame >= P.replyLag) {
            const struct Gen3LinkFrame *from = ringFrame(P.frame - P.replyLag);
            if (from->frame == P.frame - P.replyLag) {
                uint8_t all = 0;
                for (uint32_t i = 1; i < P.players; ++i) {
                    all |= (uint8_t) (1u << i);
                }
                for (uint16_t slot = 0; slot < from->count; ++slot) {
                    if ((from->transfers[slot].replied & all) != all) {
                        ++P.waits;
                        return 0;
                    }
                }
            }
        }
        struct Gen3LinkFrame *f = ringFrame(P.frame);
        f->frame = P.frame;
        f->count = 0;
        f->complete = false;
    } else if (P.frame >= P.delay) {
        uint32_t hostFrame = P.frame - P.delay;
        const struct Gen3LinkFrame *f = ringFrame(hostFrame);
        if (f->frame != hostFrame || !f->complete) {
            ++P.waits;
            return 0;
        }
        if (f->hostMode != P.peerMode[0]) {
            P.peerMode[0] = f->hostMode;
            gen3LinkApplyReady();
        }
    }
    if (P.outPending) {
        return RECORE_E_STATE; /* the previous frame's message was never taken */
    }
    P.frameStart = gen3LinkEmu();
    P.guestStart[P.frame % GEN3_LINK_RING] = P.frameStart;
    P.inFrame = true;
    if (P.role == GEN3_LINK_GUEST) {
        guestApply();
    }
    return 1;
}

/* After running a frame: closes it and prepares the outgoing message (recore_ext_gen3_link_outgoing). */
RECORE_API int recore_ext_gen3_link_end_frame(void) {
    if (!P.open || !P.inFrame) {
        return RECORE_E_STATE;
    }
    P.inFrame = false;
    mTimingDeschedule(&P.gba->timing, &P.applyEvent); /* re-armed when the next frame begins */
    if (P.role == GEN3_LINK_HOST) {
        struct Gen3LinkFrame *f = ringFrame(P.frame);
        f->complete = true;
        uint8_t *o = P.out;
        o[0] = 1;
        o[1] = (uint8_t) (int8_t) P.mode;
        o[2] = (uint8_t) f->count;
        o[3] = (uint8_t) (f->count >> 8);
        o[4] = (uint8_t) P.frame;
        o[5] = (uint8_t) (P.frame >> 8);
        o[6] = (uint8_t) (P.frame >> 16);
        o[7] = (uint8_t) (P.frame >> 24);
        uint32_t size = GEN3_LINK_BUNDLE_HEADER;
        for (uint16_t slot = 0; slot < f->count; ++slot) {
            const struct Gen3LinkTransfer *t = &f->transfers[slot];
            uint8_t *e = o + size;
            e[0] = (uint8_t) t->offset;
            e[1] = (uint8_t) (t->offset >> 8);
            e[2] = (uint8_t) (t->offset >> 16);
            e[3] = (uint8_t) (t->offset >> 24);
            e[4] = (uint8_t) t->cycles;
            e[5] = (uint8_t) (t->cycles >> 8);
            e[6] = t->flags;
            e[7] = (uint8_t) (t->cycles >> 16);
            for (int w = 0; w < 4; ++w) {
                e[8 + 2 * w] = (uint8_t) t->words[w];
                e[9 + 2 * w] = (uint8_t) (t->words[w] >> 8);
            }
            size += GEN3_LINK_BUNDLE_ENTRY;
        }
        P.outSize = size;
    } else {
        uint32_t entries = P.replyCount;
        uint8_t *o = P.out;
        memcpy(o + GEN3_LINK_REPLY_HEADER, P.replies, entries * GEN3_LINK_REPLY_ENTRY);
        P.replyCount = 0;
        o[0] = 2;
        o[1] = (uint8_t) P.seat;
        o[2] = (uint8_t) (int8_t) P.mode;
        o[3] = 0;
        o[4] = (uint8_t) P.frame;
        o[5] = (uint8_t) (P.frame >> 8);
        o[6] = (uint8_t) (P.frame >> 16);
        o[7] = (uint8_t) (P.frame >> 24);
        o[8] = (uint8_t) entries;
        o[9] = (uint8_t) (entries >> 8);
        o[10] = 0;
        o[11] = 0;
        P.outSize = GEN3_LINK_REPLY_HEADER + entries * GEN3_LINK_REPLY_ENTRY;
    }
    P.outPending = true;
    ++P.frame;
    return RECORE_OK;
}

/* Copies the message end_frame prepared (always sent, also when it carries no transfers). */
RECORE_API uint32_t recore_ext_gen3_link_outgoing(void *out, uint32_t capacity) {
    if (!P.open || !P.outPending || !out || capacity < P.outSize) {
        return 0;
    }
    uint32_t size = P.outSize;
    memcpy(out, P.out, size);
    P.outPending = false;
    P.outSize = 0;
    return size;
}

static uint32_t rd32(const uint8_t *p) {
    return (uint32_t) p[0] | ((uint32_t) p[1] << 8) | ((uint32_t) p[2] << 16) | ((uint32_t) p[3] << 24);
}
static uint16_t rd16(const uint8_t *p) {
    return (uint16_t) (p[0] | (p[1] << 8));
}

/* A message from another device: host bundles (guests) or guest replies (host). */
RECORE_API int recore_ext_gen3_link_incoming(const void *data, uint32_t size) {
    if (!P.open) {
        return RECORE_E_STATE;
    }
    const uint8_t *m = data;
    if (!m || size < 8) {
        return RECORE_E_ARGUMENT;
    }
    if (m[0] == 1 && P.role == GEN3_LINK_GUEST) {
        uint16_t count = rd16(m + 2);
        uint32_t frame = rd32(m + 4);
        if (count > GEN3_LINK_MAX_SLOTS || size != GEN3_LINK_BUNDLE_HEADER + (uint32_t) count * GEN3_LINK_BUNDLE_ENTRY) {
            return RECORE_E_ARGUMENT;
        }
        struct Gen3LinkFrame *f = ringFrame(frame);
        if (f->frame == frame && f->complete) {
            return RECORE_OK; /* duplicate */
        }
        if (frame >= P.applyFrame + GEN3_LINK_RING || frame < P.applyFrame) {
            return RECORE_E_STATE; /* outside the replay window: the host is too far ahead (or a stale frame) */
        }
        for (uint16_t slot = 0; slot < count; ++slot) {
            /* a malformed bundle must not stall the replay (an offset or length no frame can have) */
            const uint8_t *e = m + GEN3_LINK_BUNDLE_HEADER + slot * GEN3_LINK_BUNDLE_ENTRY;
            uint32_t cycles = (uint32_t) rd16(e + 4) | ((uint32_t) e[7] << 16);
            if (rd32(e) > GEN3_LINK_MAX_OFFSET || cycles == 0 || cycles > GEN3_LINK_MAX_CYCLES || (e[6] & ~GEN3_LINK_FLAG_ABORTED)) {
                return RECORE_E_ARGUMENT;
            }
        }
        f->frame = frame;
        f->count = count;
        f->hostMode = (int8_t) m[1];
        for (uint16_t slot = 0; slot < count; ++slot) {
            const uint8_t *e = m + GEN3_LINK_BUNDLE_HEADER + slot * GEN3_LINK_BUNDLE_ENTRY;
            struct Gen3LinkTransfer *t = &f->transfers[slot];
            t->offset = rd32(e);
            t->cycles = (uint32_t) rd16(e + 4) | ((uint32_t) e[7] << 16);
            t->flags = e[6];
            for (int w = 0; w < 4; ++w) {
                t->words[w] = rd16(e + 8 + 2 * w);
            }
        }
        f->complete = true;
        return RECORE_OK;
    }
    if (m[0] == 2 && P.role == GEN3_LINK_HOST && size >= GEN3_LINK_REPLY_HEADER) {
        uint32_t seat = m[1];
        uint16_t count = rd16(m + 8);
        if (seat == 0 || seat >= P.players || count > GEN3_LINK_MAX_REPLIES || size != GEN3_LINK_REPLY_HEADER + (uint32_t) count * GEN3_LINK_REPLY_ENTRY) {
            return RECORE_E_ARGUMENT;
        }
        int64_t done = (int64_t) rd32(m + 4);
        if (done > P.guestDone[seat]) {
            P.guestDone[seat] = done;
        }
        int8_t mode = (int8_t) m[2];
        if (P.peerMode[seat] != mode) {
            P.peerMode[seat] = mode;
            gen3LinkApplyReady();
        }
        for (uint16_t k = 0; k < count; ++k) {
            const uint8_t *e = m + GEN3_LINK_REPLY_HEADER + k * GEN3_LINK_REPLY_ENTRY;
            uint32_t hostFrame = rd32(e);
            uint16_t slot = rd16(e + 4);
            struct Gen3LinkFrame *f = ringFrame(hostFrame);
            if (f->frame != hostFrame || slot >= f->count) {
                continue; /* older than the ring: no longer needed */
            }
            f->transfers[slot].reply[seat] = rd16(e + 6);
            f->transfers[slot].replied |= (uint8_t) (1u << seat);
        }
        return RECORE_OK;
    }
    return RECORE_E_ARGUMENT;
}

RECORE_API uint32_t recore_ext_gen3_link_frame(void) {
    return P.open ? P.frame : 0;
}

RECORE_API uint32_t recore_ext_gen3_link_stat(uint32_t which) {
    switch (which) {
    case RECORE_GEN3_LINK_STAT_TRANSFERS: return P.transfers;
    case RECORE_GEN3_LINK_STAT_FILLS: return P.fills;
    case RECORE_GEN3_LINK_STAT_ABORTS: return P.aborts;
    case RECORE_GEN3_LINK_STAT_LATE: return P.lateApplies;
    case RECORE_GEN3_LINK_STAT_WAITS: return P.waits;
    case RECORE_GEN3_LINK_STAT_GEN3_FIXED: return P.gen3.fixed;
    default: return 0;
    }
}

uint64_t recore_ext_gen3_link_capabilities(void) {
    return RECORE_CAP_EXT_GEN3_LINK;
}

#else /* !RECORE_EXT_GEN3_LINK */

RECORE_API const char *recore_ext_gen3_link_version(void) { return NULL; }
RECORE_API int recore_ext_gen3_link_open(uint32_t role, uint32_t seat, uint32_t players, uint32_t delay, uint32_t replyLag, uint32_t flags) {
    (void) role; (void) seat; (void) players; (void) delay; (void) replyLag; (void) flags;
    return RECORE_E_UNSUPPORTED;
}
RECORE_API int recore_ext_gen3_link_close(void) { return RECORE_E_UNSUPPORTED; }
RECORE_API int recore_ext_gen3_link_begin_frame(void) { return RECORE_E_UNSUPPORTED; }
RECORE_API int recore_ext_gen3_link_end_frame(void) { return RECORE_E_UNSUPPORTED; }
RECORE_API uint32_t recore_ext_gen3_link_outgoing(void *out, uint32_t capacity) { (void) out; (void) capacity; return 0; }
RECORE_API int recore_ext_gen3_link_incoming(const void *data, uint32_t size) { (void) data; (void) size; return RECORE_E_UNSUPPORTED; }
RECORE_API uint32_t recore_ext_gen3_link_frame(void) { return 0; }
RECORE_API uint32_t recore_ext_gen3_link_stat(uint32_t which) { (void) which; return 0; }
uint64_t recore_ext_gen3_link_capabilities(void) { return 0; }

#endif
