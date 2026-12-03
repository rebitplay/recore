/*
 * The `link-mgba` extension (with `multi`): 2 to 4 GBAs linked by cable in one instance.
 *
 * N mGBA cores run in this WASM memory, connected through mGBA's deterministic SIO lockstep
 * coordinator, without the libretro single-player path. The emulation, scheduling, snapshot and
 * hashing code is the proven whole-link runtime `mgba_link_rollback.c` of build
 * gba-link-rollback-13 (rebitplay/mgba_dual, rebit/emscripten/src), ported to Recore's
 * conventions; see docs/abi.md "Link extension `link-mgba`". Kept unchanged from build 13:
 *   - the frame loop (round-robin runLoop slices, transfer-drain passes, link-mode barrier
 *     coalescing in the SIO driver) and the 8-attempt logical frame advance;
 *   - whole-link snapshots: header, coordinator, per-seat GBASerializedState, SIO driver state,
 *     the PSG/VBlank/DMA/FIFO auxiliary state, and each cartridge's save bytes (snapshot ABI 2's
 *     layout, version 3 here), canonicalized before they are observed;
 *   - the ring of private slots with lazy hash finalization;
 *   - only the local seat rasterized and only its audio produced, during normal and replay frames;
 *   - the RTC from a fake epoch advanced by the frame counter, read as UTC.
 * Differences, all at the entry points: the ROM is owned instead of copied, seats load one call
 * each and start together, audio goes to Recore's audio ring, frames are described by
 * recore_frame_info, and results are RECORE_E_* codes.
 *
 * Game Boy / Game Boy Color rooms (two consoles) run mgba_dual's GB link unchanged: mGBA's
 * node-based GB SIO lockstep with this frontend's exact cycle ledger, the frame-parity cap, the
 * starved-slave wake and the between-frame node heal. They have no whole-link snapshots or slot
 * ring (GB rooms have no recovery points, spectators or replays): those calls answer
 * RECORE_E_UNSUPPORTED or 0.
 *
 * Built only into artifacts whose recipe defines RECORE_EXT_LINK_MGBA; it is then compiled with
 * the emulator core's own make flags so the mGBA structs match the core's objects. Without it,
 * every export answers RECORE_E_UNSUPPORTED (or 0 / NULL).
 */
#include "recore_internal.h"

#ifdef RECORE_EXT_LINK_MGBA

#include <mgba/core/config.h>
#include <mgba/core/core.h>
#include <mgba/core/lockstep.h>
#include <mgba/core/log.h>
#include <mgba/gba/interface.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/input.h>
#include <mgba/internal/gba/io.h>
#include <mgba/internal/gba/serialize.h>
#include <mgba/internal/gba/sio/lockstep.h>
#include <mgba/gb/interface.h>
#include <mgba/internal/gb/gb.h>
#include <mgba/internal/gb/sio.h>
#include <mgba/internal/gb/sio/lockstep.h>
#include <mgba-util/audio-buffer.h>
#include <mgba-util/hash.h>
#include <mgba-util/vfs.h>

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define DEMO_MIN_PLAYERS 2
#define DEMO_MAX_PLAYERS 4
#define GBA_WIDTH 240
#define GBA_HEIGHT 160
/* Tight rows (build 13 used a 256-pixel stride; the stride is output layout only) */
#define VIDEO_STRIDE GBA_WIDTH
#define MAX_RUN_LOOPS_PER_FRAME 200000
#define TRANSFER_ASSIST_PASSES 1024
#define AUDIO_BUFFER_SAMPLES 4096
#define AUDIO_READ_MAX_SAMPLES 4096
/* Game Boy / Game Boy Color rooms (mgba_dual's GB link, two consoles only) */
#define GB_LINK_WIDTH 160
#define GB_LINK_HEIGHT 144
/* SGB video is 256x224; the model policy forces DMG/CGB, but the buffer holds a stray SGB frame */
#define GB_VIDEO_BUFFER_PIXELS (256 * 224)
#define GB_VIDEO_STRIDE GB_LINK_WIDTH
/* GB audio runs at 131072 Hz (about 2194 frames a video frame) */
#define GB_AUDIO_BUFFER_SAMPLES 8192
/* Upper bound on a plausible single GB ledger accounting step (a few double-speed frames) */
#define GB_LEDGER_MAX_STEP (1 << 20)
/* The most credit the GB slave may pool: one video frame of the timing clock (154 lines of 456 dots,
 * two timing units a dot). Gen 1/2 Pokemon space their bytes ~11,400 units apart and the slave needs
 * 7,168 to shift one in, so a smaller pool drops bytes (see _gbAddCycles). */
#define GB_LINK_MAX_SLAVE_CREDIT (154 * 456 * 2)
#define RENDER_ALL_PLAYERS -1
#define DEFAULT_RTC_EPOCH_MS 946684800000LL
#define REBIT_ROLLBACK_MAGIC 0x52424741U /* RBGA */
#define REBIT_ROLLBACK_ABI RECORE_LINK_SNAPSHOT_ABI
#define REBIT_ROLLBACK_MIN_SLOTS RECORE_LINK_MIN_SLOTS
#define REBIT_ROLLBACK_MAX_SLOTS RECORE_LINK_MAX_SLOTS
#define REBIT_ROLLBACK_MAX_RING_BYTES (64U * 1024U * 1024U)
#define REBIT_ROLLBACK_FRAME_INVALID UINT32_MAX
#define REBIT_ROLLBACK_OUTPUT_VIDEO 0x01U
#define REBIT_ROLLBACK_OUTPUT_AUDIO 0x02U
/* RETRO_PIXEL_FORMAT_RGB565: the core objects are built with COLOR_16_BIT and COLOR_5_6_5 */
#define LINK_PIXEL_FORMAT 2u

#if !defined(COLOR_16_BIT) || !defined(COLOR_5_6_5)
#error "link-mgba expects the libretro build's RGB565 video (COLOR_16_BIT, COLOR_5_6_5)"
#endif

/* Build 13's error values, reported by recore_ext_link_last_error */
enum RebitRollbackError {
	REBIT_ROLLBACK_OK = RECORE_LINK_ERROR_NONE,
	REBIT_ROLLBACK_NOT_LOADED = RECORE_LINK_ERROR_NOT_LOADED,
	REBIT_ROLLBACK_INVALID_SLOT_COUNT = RECORE_LINK_ERROR_SLOT_COUNT,
	REBIT_ROLLBACK_STATE_UNAVAILABLE = RECORE_LINK_ERROR_STATE_UNAVAILABLE,
	REBIT_ROLLBACK_ALLOCATION_FAILED = RECORE_LINK_ERROR_ALLOCATION,
	REBIT_ROLLBACK_INVALID_SLOT = RECORE_LINK_ERROR_SLOT,
	REBIT_ROLLBACK_SERIALIZE_FAILED = RECORE_LINK_ERROR_SERIALIZE,
	REBIT_ROLLBACK_DESERIALIZE_FAILED = RECORE_LINK_ERROR_DESERIALIZE,
	REBIT_ROLLBACK_INVALID_SNAPSHOT = RECORE_LINK_ERROR_SNAPSHOT,
	REBIT_ROLLBACK_FRAME_MISMATCH = RECORE_LINK_ERROR_FRAME,
	REBIT_ROLLBACK_NO_PROGRESS = RECORE_LINK_ERROR_NO_PROGRESS,
};

struct RebitRollbackFifoLane {
	uint32_t fifo[GBA_AUDIO_FIFO_SIZE];
	int32_t fifoWrite;
	int32_t fifoRead;
	uint32_t internalSample;
	int32_t internalRemaining;
	int32_t dmaSource;
	int8_t samples[GBA_MAX_SAMPLES];
};

struct RebitRollbackDmaLane {
	uint16_t reg;
	uint16_t reserved;
	uint32_t source;
	uint32_t dest;
	int32_t count;
	uint32_t nextSource;
	uint32_t nextDest;
	int32_t nextCount;
	uint32_t when;
	int32_t cycles;
};

// GBASerializedState predates rollback and intentionally omits several PSG
// accumulator/output fields. Most PSG configuration is reconstructed from the
// saved I/O registers, but these live values cannot be derived from registers.
// Loading an older ring slot while channel 3 is active would otherwise retain
// the future waveform cursor and rotate a different wave-RAM bank during
// replay. Keep the omissions in the rollback-only auxiliary state instead of
// changing mGBA's public savestate layout.
struct RebitRollbackPsgAux {
	int32_t ch1SweepStep;
	int32_t ch1Frequency;
	int32_t ch2Frequency;
	int32_t ch3Rate;
	int32_t ch3Window;
	int32_t ch4NSamples;
	int32_t ch4Samples;
	int32_t capLeft;
	int32_t capRight;
	int8_t ch1Sample;
	int8_t ch2Sample;
	int8_t ch3Sample;
	int8_t ch4Sample;
};

_Static_assert(sizeof(struct RebitRollbackPsgAux) == 40, "Rollback PSG auxiliary state layout changed");

struct RebitRollbackPlayerAux {
	struct RebitRollbackFifoLane fifo[2];
	struct RebitRollbackDmaLane dma[4];
	struct RebitRollbackPsgAux psg;
	int32_t requestedId;
	uint32_t sleeping;
	uint16_t sioSiocnt;
	uint16_t sioRcnt;
	int32_t sioMode;
	uint16_t ioSiocnt;
	uint16_t ioRcnt;
	uint16_t ioMultiSend;
	uint16_t reserved;
};

struct RebitRollbackCoordinatorAux {
	uint32_t nextId;
	uint32_t attachedPlayers[DEMO_MAX_PLAYERS];
	int32_t nAttached;
	uint32_t pendingTransferStart;
	int32_t pendingTransferMode;
	int32_t pendingTransferCycles;
};

struct RebitRollbackSnapshotHeader {
	uint32_t magic;
	uint32_t abiVersion;
	uint32_t headerSize;
	uint32_t totalSize;
	uint32_t playerCount;
	uint32_t attachedMask;
	uint32_t frame;
	uint32_t flags;
	uint32_t rtcEpochLow;
	uint32_t rtcEpochHigh;
	uint32_t coreStateSize;
	uint32_t driverStateSize;
	uint32_t playerAuxSize;
	uint32_t coordinatorAuxSize;
	uint32_t coreFrames[DEMO_MAX_PLAYERS];
	uint32_t savedataCapacities[DEMO_MAX_PLAYERS];
	uint32_t canonicalHash;
	uint32_t integrityHash;
};

_Static_assert(sizeof(struct RebitRollbackSnapshotHeader) == 96, "Link snapshot header layout changed");

struct RebitRollbackRing {
	uint8_t* data;
	uint32_t stateSize;
	uint32_t slotCount;
	uint32_t frameTags[REBIT_ROLLBACK_MAX_SLOTS];
	uint32_t lastError;
	uint32_t lastErrorDetail; /* RECORE_LINK_DETAIL_*, which snapshot check failed */
	uint32_t outputFlags;
	uint32_t replay;
	uint32_t logicalFrame;
	uint32_t lastSliceCount;
};

struct DemoUser {
	struct mLockstepUser d;
	int requestedId;
	bool sleeping;
};

struct DemoPlayer {
	struct mCore* core;
	struct GBASIOLockstepDriver link;
	struct DemoUser user;
	uint8_t* rom;
	size_t romSize;
	uint32_t savedataCapacity;
	mColor* video;
	bool loaded;
	bool configReady;
	bool renderVideo;
	/* GB rooms: mGBA's node-based GB lockstep and this frontend's cycle ledger */
	struct GBSIOLockstepNode gbNode;
	int32_t gbCyclesPosted;
	int32_t gbCyclesShadow;
	int32_t gbClockAnchor;
	unsigned gbWaitMask;
	bool gbAttached;
};

struct DemoSession {
	struct DemoPlayer players[DEMO_MAX_PLAYERS];
	struct GBASIOLockstepCoordinator coordinator;
	uint8_t* exportedSave;
	size_t exportedSaveSize;
	enum mPlatform platform;
	int width;
	int height;
	int playerCount;
	int visiblePlayer;
	int audioPlayer;
	bool loaded;
	bool coordinatorReady;
	struct GBSIOLockstep gbLockstep;
	bool gbLockstepReady;
};

/* Seats given to recore_ext_link_load before the session starts */
struct LinkPending {
	uint8_t* rom;
	uint32_t romSize;
	uint8_t* sram;
	uint32_t sramSize;
	enum mPlatform platform;
	bool given;
};

static struct DemoSession gSession;
static int64_t gRtcEpochMs = DEFAULT_RTC_EPOCH_MS;
static struct RebitRollbackRing gRollback = {
	.outputFlags = REBIT_ROLLBACK_OUTPUT_VIDEO | REBIT_ROLLBACK_OUTPUT_AUDIO,
};

/* Recore-side session */
static bool gOpen;
static uint32_t gPlayers;
static uint32_t gLocalSeat;
static uint32_t gRenderMask;
static struct LinkPending gPending[DEMO_MAX_PLAYERS];
static recore_frame_info gFrames[DEMO_MAX_PLAYERS];
static uint8_t* gStateScratch;
static uint32_t gStateScratchSize;
static int16_t gAudioScratch[AUDIO_READ_MAX_SAMPLES * 2];
static struct mLogger* gPreviousLogger;

static void _rollbackResetRing(void);

static void _discardLog(struct mLogger* logger, int category, enum mLogLevel level, const char* format, va_list args) {
	(void) logger;
	(void) category;
	(void) level;
	(void) format;
	(void) args;
}

static struct mLogger gLogger = {
	.log = _discardLog,
	.filter = NULL
};

static int _activePlayerCount(void) {
	if (gSession.playerCount >= DEMO_MIN_PLAYERS && gSession.playerCount <= DEMO_MAX_PLAYERS) {
		return gSession.playerCount;
	}
	return DEMO_MIN_PLAYERS;
}

static bool _isValidSlot(int player) {
	return player >= 0 && player < DEMO_MAX_PLAYERS;
}

static bool _isActivePlayer(int player) {
	return _isValidSlot(player) && player < _activePlayerCount();
}

static bool _isAttachedPlayer(int player) {
	return _isActivePlayer(player) && gSession.players[player].loaded && gSession.players[player].core;
}

static int _firstAttachedPlayer(void) {
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (_isAttachedPlayer(i)) {
			return i;
		}
	}
	return -1;
}

/* Seats still in the session (Recore: a seat can leave a running lockstep room) */
static uint32_t _attachedMask(void) {
	uint32_t mask = 0;
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (_isAttachedPlayer(i)) {
			mask |= 1U << i;
		}
	}
	return mask;
}

static struct DemoUser* _demoUser(struct mLockstepUser* user) {
	return (struct DemoUser*) user;
}

static void _sleep(struct mLockstepUser* user) {
	_demoUser(user)->sleeping = true;
}

static void _wake(struct mLockstepUser* user) {
	_demoUser(user)->sleeping = false;
}

static int _requestedId(struct mLockstepUser* user) {
	return _demoUser(user)->requestedId;
}

static void _playerIdChanged(struct mLockstepUser* user, int id) {
	_demoUser(user)->requestedId = id;
}

static bool _isGbSession(void) {
	return gSession.platform == mPLATFORM_GB;
}

/* ---- Game Boy / Game Boy Color rooms ----
 * mgba_dual's GB link, unchanged: GB uses mGBA's older node-based lockstep API, which delegates
 * scheduling to these mLockstep callbacks. The Qt frontend implements them with thread blocking
 * (MultiplayerController.cpp); here the DemoUser sleeping flag stands in for the thread state and
 * the frame loop's round-robin honors it. Node ids are NOT stable per seat: whichever GB claims
 * master swaps itself to node id 0 (GBSIOLockstepNodeWriteSC), so players are always resolved by
 * their node's current id. */

static struct DemoPlayer* _gbPlayerByNodeId(int id) {
	for (int i = 0; i < _activePlayerCount(); ++i) {
		struct DemoPlayer* player = &gSession.players[i];
		if (player->loaded && player->core && player->gbAttached && player->gbNode.id == id) {
			return player;
		}
	}
	return NULL;
}

// The cycle amounts the lockstep driver passes to addCycles/useCycles are derived from its event
// scheduling windows, which drop "late" cycles a few at a time. Measuring elapsed cycles straight
// off each core's emulated clock makes the credit/consume ledger exact, which the frame-locked
// round-robin depends on. The GB timing clock can jump by ~2^31 in one observation (halt
// fast-forward paths and core resets rebase it), so any implausible delta is treated as zero
// progress and the anchor re-seated. gGbClockWarped flags that this observation was a warp.
static bool gGbClockWarped;

static int32_t _gbTakeElapsed(struct DemoPlayer* player) {
	struct GB* gb = (struct GB*) player->core->board;
	int32_t now = mTimingCurrentTime(&gb->timing);
	int64_t elapsed = (int64_t) now - (int64_t) player->gbClockAnchor;
	player->gbClockAnchor = now;
	gGbClockWarped = elapsed < 0 || elapsed > GB_LEDGER_MAX_STEP;
	if (gGbClockWarped) {
		return 0;
	}
	return (int32_t) elapsed;
}

static bool _gbSignal(struct mLockstep* lockstep, unsigned mask) {
	(void) lockstep;
	struct DemoPlayer* master = _gbPlayerByNodeId(0);
	if (!master) {
		return false;
	}
	master->gbWaitMask &= ~mask;
	if (!master->gbWaitMask && master->user.sleeping) {
		master->user.sleeping = false;
		return true;
	}
	return false;
}

static bool _gbWait(struct mLockstep* lockstep, unsigned mask) {
	(void) lockstep;
	struct DemoPlayer* master = _gbPlayerByNodeId(0);
	if (!master) {
		return true;
	}
	master->gbWaitMask |= mask;
	master->user.sleeping = true;
	// _masterUpdate aborts if wait() reports failure; sleeping is always honored by the run loop,
	// so waiting never fails here.
	return true;
}

static void _gbAddCycles(struct mLockstep* lockstep, int id, int32_t cycles) {
	(void) lockstep;
	if (cycles < 0) {
		return;
	}
	// Deviations from the Qt frontend (which tolerates loose pacing because its threads are
	// throttled in real time): the slave's idle self-credit (id != 0) is ignored, and the
	// master's credit is measured off its emulated clock instead of the driver-supplied window.
	// The slave is funded exclusively by the master's actual progress, cycle-locking the pair.
	if (id == 0) {
		struct DemoPlayer* master = _gbPlayerByNodeId(0);
		struct DemoPlayer* slave = _gbPlayerByNodeId(1);
		if (!master || !slave) {
			return;
		}
		int32_t credit = _gbTakeElapsed(master);
		slave->gbCyclesPosted += credit;
		// Cap the pooled budget. The slave's transfer-signal point sits at budget exhaustion, so
		// an unbounded pool can push it several frames out and deadlock against the frame-parity
		// cap. The cap is derived from deterministic emulated state, so both clients agree on it.
		// It must stay above any byte spacing a game relies on: at a frame edge the slave stops
		// while the master runs on, and credit cut below that spacing delivers the next byte
		// before the slave has shifted in the previous one. GBSIOLockstep's _finishTransfer then
		// restarts the shift and the byte is lost. With the old 4096 cap, every Gen 2 Pokemon
		// link battle and trade lost bytes: a different shared battle RNG list on each console
		// (desync), and corrupted party data.
		if (slave->gbCyclesPosted > GB_LINK_MAX_SLAVE_CREDIT) {
			slave->gbCyclesPosted = GB_LINK_MAX_SLAVE_CREDIT;
		}
		slave->gbCyclesShadow = slave->gbCyclesPosted;
		slave->user.sleeping = false;
	}
}

static int32_t _gbUseCycles(struct mLockstep* lockstep, int id, int32_t cycles) {
	(void) lockstep;
	(void) cycles;
	struct DemoPlayer* player = _gbPlayerByNodeId(id);
	if (!player) {
		return 0;
	}
	int32_t consumed = _gbTakeElapsed(player);
	bool warped = gGbClockWarped;
	player->gbCyclesPosted -= consumed;
	if (player->gbCyclesPosted <= 0) {
		// Floor the ledger: consumption beyond funding is accounting noise from clock warps.
		player->gbCyclesPosted = 0;
		// An idle link must not put the slave to sleep (it keeps running until its video frame
		// completes); active transfers still need the exact budget-exhaustion brake.
		bool transferActive = gSession.gbLockstepReady && gSession.gbLockstep.d.transferActive != TRANSFER_IDLE;
		player->user.sleeping = transferActive && !warped;
	}
	player->gbCyclesShadow = player->gbCyclesPosted;
	// The return value is the node's reschedule distance: a small positive boundary so SM83Run can
	// yield; idle links use the normal 512-cycle cadence. Never apply the transfer brake during a
	// clock warp, where rescheduling from cyclesLate can wrap.
	if (player->gbCyclesPosted <= 0) {
		bool transferActive = gSession.gbLockstepReady && gSession.gbLockstep.d.transferActive != TRANSFER_IDLE;
		if (transferActive && !warped) {
			// A zero-distance SIO event cannot yield cleanly from a HALTed SM83 core. Loan exactly
			// one machine cycle (8 clocks normally, 4 in double-speed mode) so the slave can reach
			// and signal the next boundary without running ahead of the transfer.
			struct GB* gb = (struct GB*) player->core->board;
			player->gbCyclesPosted = 4 * (2 - gb->doubleSpeed);
			player->gbCyclesShadow = player->gbCyclesPosted;
			return player->gbCyclesPosted;
		}
		return 512;
	}
	if (player->gbCyclesPosted > GB_LEDGER_MAX_STEP) {
		return GB_LEDGER_MAX_STEP;
	}
	return player->gbCyclesPosted;
}

static int32_t _gbUnusedCycles(struct mLockstep* lockstep, int id) {
	(void) lockstep;
	struct DemoPlayer* player = _gbPlayerByNodeId(id);
	if (!player) {
		return 0;
	}
	return player->gbCyclesPosted;
}

static void _gbUnload(struct mLockstep* lockstep, int id) {
	if (id) {
		struct DemoPlayer* player = _gbPlayerByNodeId(id);
		if (player) {
			player->gbCyclesPosted = 0;
			player->gbCyclesShadow = 0;
		}
		struct DemoPlayer* master = _gbPlayerByNodeId(0);
		if (master) {
			master->gbWaitMask &= ~(1u << id);
			if (!master->gbWaitMask) {
				master->user.sleeping = false;
			}
		}
	} else {
		struct GBSIOLockstep* gbLockstep = (struct GBSIOLockstep*) lockstep;
		int32_t masterEventDiff = gbLockstep->players[0] ? gbLockstep->players[0]->eventDiff : 0;
		for (int i = 1; i < lockstep->attached; ++i) {
			struct DemoPlayer* player = _gbPlayerByNodeId(i);
			if (!player) {
				continue;
			}
			player->gbCyclesPosted += masterEventDiff;
			player->gbCyclesShadow = player->gbCyclesPosted;
			if (player->user.sleeping) {
				player->gbNode.nextEvent += player->gbCyclesPosted;
			}
			player->user.sleeping = false;
		}
	}
}

static void _gbLockstepInit(void) {
	mLockstepInit(&gSession.gbLockstep.d);
	gSession.gbLockstep.d.signal = _gbSignal;
	gSession.gbLockstep.d.wait = _gbWait;
	gSession.gbLockstep.d.addCycles = _gbAddCycles;
	gSession.gbLockstep.d.useCycles = _gbUseCycles;
	gSession.gbLockstep.d.unusedCycles = _gbUnusedCycles;
	gSession.gbLockstep.d.unload = _gbUnload;
	GBSIOLockstepInit(&gSession.gbLockstep);
	gSession.gbLockstepReady = true;
}

static void _gbDetachPlayer(struct DemoPlayer* player) {
	if (!player->gbAttached) {
		return;
	}
	if (player->core) {
		GBSIOSetDriver(&((struct GB*) player->core->board)->sio, NULL);
	}
	GBSIOLockstepDetachNode(&gSession.gbLockstep, &player->gbNode);
	player->gbAttached = false;
}

// While the master is blocked in wait() it cannot post credits, so a slave whose budget ran dry
// would sleep forever: wake any slave the master is waiting on so it can reach its signal point.
static void _gbWakeStarvedSlaves(void) {
	if (!gSession.gbLockstepReady) {
		return;
	}
	struct DemoPlayer* master = _gbPlayerByNodeId(0);
	if (!master || !master->user.sleeping || !master->gbWaitMask) {
		return;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		struct DemoPlayer* player = &gSession.players[i];
		if (player == master || !player->gbAttached) {
			continue;
		}
		if (master->gbWaitMask & (1u << player->gbNode.id)) {
			player->user.sleeping = false;
		}
	}
}

// Pokemon Gold (and other HALT-heavy games) can process timing events while the CPU's relative
// clock is transiently INT_MAX (halt fast-forward). A SIO node event handled during such a warp
// gets rescheduled ~2^31 cycles in the future with a wrecked ledger, permanently detaching that
// player from the link. Both sides of the warp are deterministic, so healing between frames (when
// the clock is sane again) is deterministic too.
static void _gbHealNodes(void) {
	if (!gSession.gbLockstepReady) {
		return;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		struct DemoPlayer* player = &gSession.players[i];
		if (!_isAttachedPlayer(i) || !player->gbAttached) {
			continue;
		}
		struct GBSIOLockstepNode* node = &player->gbNode;
		if (node->nextEvent > -GB_LEDGER_MAX_STEP && node->nextEvent < GB_LEDGER_MAX_STEP &&
		    node->eventDiff > -GB_LEDGER_MAX_STEP && node->eventDiff < GB_LEDGER_MAX_STEP) {
			continue;
		}
		struct GB* gb = (struct GB*) player->core->board;
		node->nextEvent = 0;
		node->eventDiff = 0;
		player->gbCyclesPosted = 0;
		player->gbCyclesShadow = 0;
		player->gbWaitMask = 0;
		player->gbClockAnchor = mTimingCurrentTime(&gb->timing);
		player->user.sleeping = false;
		mTimingDeschedule(&gb->timing, &node->event);
		mTimingSchedule(&gb->timing, &node->event, 0);
	}
}

static void _gbAttachPlayer(struct DemoPlayer* player) {
	player->gbCyclesPosted = 0;
	player->gbCyclesShadow = 0;
	player->gbWaitMask = 0;
	player->gbClockAnchor = mTimingCurrentTime(&((struct GB*) player->core->board)->timing);
	GBSIOLockstepNodeCreate(&player->gbNode);
	GBSIOLockstepAttachNode(&gSession.gbLockstep, &player->gbNode);
	GBSIOSetDriver(&((struct GB*) player->core->board)->sio, &player->gbNode.d);
	player->gbAttached = true;
}

/* A room reset re-runs each GB's SIO driver deinit/init pair, whose unload callback mutates the
 * cycle bookkeeping; restore a clean idle lockstep once every console has been reset. */
static void _gbResetLedger(void) {
	if (!gSession.gbLockstepReady) {
		return;
	}
	gSession.gbLockstep.d.transferActive = TRANSFER_IDLE;
	gSession.gbLockstep.pendingSB[0] = 0xFF;
	gSession.gbLockstep.pendingSB[1] = 0xFF;
	gSession.gbLockstep.masterClaimed = false;
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (!_isAttachedPlayer(i)) {
			continue;
		}
		struct DemoPlayer* player = &gSession.players[i];
		player->gbCyclesPosted = 0;
		player->gbCyclesShadow = 0;
		player->gbWaitMask = 0;
		player->gbClockAnchor = mTimingCurrentTime(&((struct GB*) player->core->board)->timing);
		player->user.sleeping = false;
	}
}

static void _clearPlayer(struct DemoPlayer* player) {
	if (player->core) {
		if (_isGbSession()) {
			_gbDetachPlayer(player);
		} else {
			player->core->setPeripheral(player->core, mPERIPH_GBA_LINK_PORT, NULL);
		}
		player->core->unloadROM(player->core);
		if (player->configReady) {
			mCoreConfigDeinit(&player->core->config);
		}
		player->core->deinit(player->core);
	}
	free(player->video);
	/* the ROM belongs to the seat's pending entry (it may be shared between seats) */
	memset(player, 0, sizeof(*player));
}

static void _clearExportedSave(void) {
	free(gSession.exportedSave);
	gSession.exportedSave = NULL;
	gSession.exportedSaveSize = 0;
}

static bool _shouldRenderPlayer(int id) {
	(void) id;
	// Keep every active player's framebuffer alive. Some link games stall during
	// link transitions if hidden players never receive a video buffer.
	return true;
}

static int _audioPlayer(void) {
	if (_isAttachedPlayer(gSession.audioPlayer)) {
		return gSession.audioPlayer;
	}
	if (_isAttachedPlayer(gSession.visiblePlayer)) {
		return gSession.visiblePlayer;
	}
	int player = _firstAttachedPlayer();
	return player >= 0 ? player : 0;
}

static struct GBASIOLockstepPlayer* _linkPlayerForSlot(int slot) {
	if (!gSession.coordinatorReady || !_isAttachedPlayer(slot) || !gSession.players[slot].link.lockstepId) {
		return NULL;
	}
	return TableLookup(&gSession.coordinator.players, gSession.players[slot].link.lockstepId);
}

static bool _linkTransferPending(void) {
	if (_isGbSession()) {
		if (!gSession.gbLockstepReady) {
			return false;
		}
		if (gSession.gbLockstep.d.transferActive != TRANSFER_IDLE) {
			return true;
		}
		struct DemoPlayer* master = _gbPlayerByNodeId(0);
		return master && master->gbWaitMask != 0;
	}
	if (!gSession.coordinatorReady || (!gSession.coordinator.transferActive && !gSession.coordinator.pendingTransferStart)) {
		return false;
	}
	if (gSession.coordinator.waiting) {
		return true;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		struct GBASIOLockstepPlayer* player = _linkPlayerForSlot(i);
		if (player && player->queue) {
			return true;
		}
	}
	return false;
}

static bool _linkPlayerCanDrainTransfer(int slot) {
	if (_isGbSession()) {
		if (!gSession.gbLockstepReady || !_isAttachedPlayer(slot)) {
			return false;
		}
		struct DemoPlayer* player = &gSession.players[slot];
		if (!player->gbAttached || player->user.sleeping) {
			return false;
		}
		struct DemoPlayer* master = _gbPlayerByNodeId(0);
		if (!master) {
			return false;
		}
		if (player == master) {
			// The master may run extra passes only to feed cycles to a starved slave. No
			// frame-parity cap here: the slave is funded exclusively by the master's clock.
			struct DemoPlayer* slave = _gbPlayerByNodeId(1);
			return slave && slave->user.sleeping;
		}
		// A slave may run extra passes only while the master is blocked waiting on its signal,
		// and never more than one frame ahead of the master. This parity cap bounds lockstep skew.
		int32_t lead = (int32_t) (player->core->frameCounter(player->core) - master->core->frameCounter(master->core));
		if (lead > 1) {
			return false;
		}
		return master->user.sleeping && (master->gbWaitMask & (1u << player->gbNode.id)) != 0;
	}
	if (!gSession.coordinatorReady || (!gSession.coordinator.transferActive && !gSession.coordinator.pendingTransferStart)) {
		return false;
	}
	struct GBASIOLockstepPlayer* player = _linkPlayerForSlot(slot);
	if (!player) {
		return false;
	}
	if (player->queue) {
		return true;
	}
	return gSession.coordinator.waiting && player->playerId > 0 && !player->asleep;
}

static void _applyRtcEpoch(struct DemoPlayer* player) {
	if (!player || !player->core) {
		return;
	}
	player->core->rtc.override = RTC_FAKE_EPOCH;
	player->core->rtc.value = gRtcEpochMs;
}

static void _destroySession(void) {
	_rollbackResetRing();
	for (int i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		// Build 13 detached each driver from the coordinator first; the driver's deinit (called when
		// _clearPlayer removes the link port) then dereferenced the cleared coordinator pointer,
		// which WebAssembly reads as low memory instead of faulting. The deinit removes the player
		// from the coordinator itself, so it runs while the driver still has its coordinator.
		_clearPlayer(&gSession.players[i]);
	}
	if (gSession.coordinatorReady) {
		GBASIOLockstepCoordinatorDeinit(&gSession.coordinator);
	}
	_clearExportedSave();
	memset(&gSession, 0, sizeof(gSession));
}

static bool _loadPlayerSave(struct DemoPlayer* player, const uint8_t* data, int size) {
	if (!data || size <= 0) {
		return true;
	}
	struct VFile* save = VFileMemChunk(data, (size_t) size);
	if (!save) {
		return false;
	}
	if (!player->core->loadSave(player->core, save)) {
		save->close(save);
		return false;
	}
	return true;
}

static uint32_t _rollbackSavedataCapacity(const struct DemoPlayer* player) {
	const struct GBA* gba = (const struct GBA*) player->core->board;
	size_t capacity = GBASavedataSize(&gba->memory.savedata);
	size_t detected = 0;
	if (gba->memory.savedata.type == GBA_SAVEDATA_FORCE_NONE) {
		return 0;
	}
	if (gba->memory.savedata.type == GBA_SAVEDATA_FLASH1M
			|| memmem(player->rom, player->romSize, "FLASH1M_V", 9)) {
		detected = GBA_SIZE_FLASH1M;
	} else if (gba->memory.savedata.type == GBA_SAVEDATA_FLASH512
			|| memmem(player->rom, player->romSize, "FLASH", 5)) {
		detected = GBA_SIZE_FLASH512;
	} else if (gba->memory.savedata.type == GBA_SAVEDATA_EEPROM
			|| gba->memory.savedata.type == GBA_SAVEDATA_EEPROM512
			|| memmem(player->rom, player->romSize, "EEPROM_V", 8)) {
		detected = GBA_SIZE_EEPROM;
	} else if (gba->memory.savedata.type == GBA_SAVEDATA_SRAM512) {
		detected = GBA_SIZE_SRAM512;
	} else if (gba->memory.savedata.type == GBA_SAVEDATA_SRAM
			|| memmem(player->rom, player->romSize, "SRAM_V", 6)) {
		detected = GBA_SIZE_SRAM;
	} else if (!capacity) {
		detected = GBA_SIZE_FLASH1M;
	}
	if (detected > capacity) {
		capacity = detected;
	}
	return capacity <= GBA_SIZE_FLASH1M ? (uint32_t) capacity : 0;
}

static bool _initPlayer(int id, const uint8_t* sram, int sramSize) {
	struct DemoPlayer* player = &gSession.players[id];
	player->core = mCoreCreate(gSession.platform);
	if (!player->core) {
		return false;
	}
	if (!player->core->init(player->core)) {
		/* init failed: mGBA has freed nothing it allocated for the core object itself */
		free(player->core);
		player->core = NULL;
		return false;
	}
	/* Recore: the fake-epoch RTC is read as UTC on every device (build 13 compiled its mGBA with
	   REBIT_DETERMINISTIC_RTC; this artifact shares its objects with single player, which keeps
	   local time). A GB cartridge clock (MBC3) counts Unix seconds and has no time zone. */
	if (!_isGbSession()) {
		((struct GBA*) player->core->board)->rtcUtc = true;
	}

	mCoreInitConfig(player->core, "mgba-web-link");
	mCoreConfigSetDefaultIntValue(&player->core->config, "skipBios", true);
	mCoreConfigSetDefaultIntValue(&player->core->config, "useBios", false);
	mCoreConfigSetDefaultIntValue(&player->core->config, "mute", false);
	mCoreConfigSetDefaultIntValue(&player->core->config, "volume", 0x100);
	mCoreConfigSetDefaultValue(&player->core->config, "idleOptimization", "remove");
	if (_isGbSession()) {
		mCoreConfigSetDefaultIntValue(&player->core->config, "sgb.borders", 0);
	}
	mCoreLoadConfig(player->core);
	mCoreConfigSetIntValue(&player->core->config, "mute", false);
	mCoreConfigSetIntValue(&player->core->config, "volume", 0x100);
	if (player->core->reloadConfigOption) {
		player->core->reloadConfigOption(player->core, "mute", NULL);
		player->core->reloadConfigOption(player->core, "volume", NULL);
	}
	_applyRtcEpoch(player);
	player->configReady = true;

	player->renderVideo = _shouldRenderPlayer(id);
	if (player->renderVideo) {
		const bool gb = _isGbSession();
		player->video = calloc(gb ? GB_VIDEO_BUFFER_PIXELS : VIDEO_STRIDE * GBA_HEIGHT, sizeof(mColor));
		if (!player->video) {
			return false;
		}
		player->core->setVideoBuffer(player->core, player->video, gb ? GB_VIDEO_STRIDE : VIDEO_STRIDE);
	}
	player->core->setAudioBufferSize(player->core, _isGbSession() ? GB_AUDIO_BUFFER_SAMPLES : AUDIO_BUFFER_SAMPLES);

	struct VFile* rom = VFileFromConstMemory(player->rom, player->romSize);
	if (!rom || !player->core->loadROM(player->core, rom)) {
		if (rom) {
			rom->close(rom);
		}
		return false;
	}

	if (_isGbSession()) {
		// Resolve the model from cart flags now so the choice is deterministic across clients, and
		// never run SGB (256x224 video, different timing). CGB carts stay CGB; SGB-flagged carts
		// (Pokemon Red/Blue) run as DMG. GBDetectModel checks CGB support before SGB, so an SGB
		// result never carries the CGB bit.
		struct GB* gb = (struct GB*) player->core->board;
		GBDetectModel(gb);
		if (gb->model & GB_MODEL_SGB) {
			gb->model = GB_MODEL_DMG;
		}
	}

	if (!_loadPlayerSave(player, sram, sramSize)) {
		return false;
	}
	if (!_isGbSession()) {
		/* whole-link snapshots carry each GBA cartridge's save bytes (GB rooms have no snapshots) */
		player->savedataCapacity = _rollbackSavedataCapacity(player);
		if (!player->savedataCapacity && ((struct GBA*) player->core->board)->memory.savedata.type != GBA_SAVEDATA_FORCE_NONE) {
			return false;
		}
	}
	_applyRtcEpoch(player);

	memset(&player->user, 0, sizeof(player->user));
	player->user.d.sleep = _sleep;
	player->user.d.wake = _wake;
	player->user.d.requestedId = _requestedId;
	player->user.d.playerIdChanged = _playerIdChanged;
	player->user.requestedId = id;

	if (_isGbSession()) {
		_gbAttachPlayer(player);
	} else {
		GBASIOLockstepDriverCreate(&player->link, &player->user.d);
		GBASIOLockstepCoordinatorAttach(&gSession.coordinator, &player->link);
		player->core->setPeripheral(player->core, mPERIPH_GBA_LINK_PORT, &player->link.d);
	}
	player->loaded = true;
	return true;
}

static enum mPlatform _detectPlatform(const uint8_t* data, uint32_t size) {
	struct VFile* vf = VFileFromConstMemory(data, (size_t) size);
	if (!vf) {
		return mPLATFORM_NONE;
	}
	enum mPlatform platform = mCoreIsCompatible(vf);
	vf->close(vf);
	return platform;
}

/* Build 13's _loadGameMulti (mgba_dual's for GB), for seats whose content is already validated as
 * one platform. */
static bool _startSession(enum mPlatform platform, int playerCount, int visiblePlayer) {
	mLogSetDefaultLogger(&gLogger);
	mLogSetThreadLogger(&gLogger);
	_destroySession();
	gSession.platform = platform;
	gSession.width = platform == mPLATFORM_GB ? GB_LINK_WIDTH : GBA_WIDTH;
	gSession.height = platform == mPLATFORM_GB ? GB_LINK_HEIGHT : GBA_HEIGHT;
	gSession.playerCount = playerCount;
	gSession.visiblePlayer = visiblePlayer;
	gSession.audioPlayer = visiblePlayer == RENDER_ALL_PLAYERS ? 0 : visiblePlayer;

	for (int i = 0; i < playerCount; ++i) {
		gSession.players[i].rom = gPending[i].rom;
		gSession.players[i].romSize = gPending[i].romSize;
	}

	if (platform == mPLATFORM_GB) {
		_gbLockstepInit();
	} else {
		GBASIOLockstepCoordinatorInit(&gSession.coordinator);
		gSession.coordinatorReady = true;
	}

	for (int i = 0; i < playerCount; ++i) {
		if (!_initPlayer(i, gPending[i].sram, (int) gPending[i].sramSize)) {
			_destroySession();
			return false;
		}
	}

	for (int i = 0; i < playerCount; ++i) {
		_applyRtcEpoch(&gSession.players[i]);
		gSession.players[i].core->reset(gSession.players[i].core);
	}
	gSession.loaded = true;
	return true;
}

static void _rollbackSetError(enum RebitRollbackError error) {
	gRollback.lastError = (uint32_t) error;
	gRollback.lastErrorDetail = RECORE_LINK_DETAIL_NONE;
}

static void _rollbackSetSnapshotError(uint32_t detail) {
	_rollbackSetError(REBIT_ROLLBACK_INVALID_SNAPSHOT);
	gRollback.lastErrorDetail = detail;
}

static void _rollbackResetRing(void) {
	free(gRollback.data);
	gRollback.data = NULL;
	gRollback.stateSize = 0;
	gRollback.slotCount = 0;
	for (size_t i = 0; i < REBIT_ROLLBACK_MAX_SLOTS; ++i) {
		gRollback.frameTags[i] = REBIT_ROLLBACK_FRAME_INVALID;
	}
	gRollback.lastError = REBIT_ROLLBACK_OK;
	gRollback.outputFlags = REBIT_ROLLBACK_OUTPUT_VIDEO | REBIT_ROLLBACK_OUTPUT_AUDIO;
	gRollback.replay = 0;
	gRollback.logicalFrame = 0;
	gRollback.lastSliceCount = 0;
}

static bool _rollbackStateGeometry(
		uint32_t* coreStateSize, uint32_t* driverStateSize,
		uint32_t savedataCapacities[DEMO_MAX_PLAYERS], uint32_t* totalSize) {
	if (!gSession.loaded || gSession.platform != mPLATFORM_GBA || !gSession.coordinatorReady) {
		_rollbackSetError(REBIT_ROLLBACK_NOT_LOADED);
		return false;
	}
	const int playerCount = _activePlayerCount();
	if (playerCount < DEMO_MIN_PLAYERS || playerCount > DEMO_MAX_PLAYERS) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SNAPSHOT);
		return false;
	}

	uint32_t coreSize = 0;
	uint64_t savedataSize = 0;
	for (int i = 0; i < playerCount; ++i) {
		if (!_isAttachedPlayer(i)) {
			/* a seat that left keeps its (zeroed) place in the layout and has no save data */
			savedataCapacities[i] = 0;
			continue;
		}
		struct mCore* core = gSession.players[i].core;
		if (!core || !core->stateSize || !core->saveState || !core->loadState) {
			_rollbackSetError(REBIT_ROLLBACK_SERIALIZE_FAILED);
			return false;
		}
		const size_t candidate = core->stateSize(core);
		if (!candidate || candidate > UINT32_MAX || (coreSize && candidate != coreSize)) {
			_rollbackSetError(REBIT_ROLLBACK_INVALID_SNAPSHOT);
			return false;
		}
		coreSize = (uint32_t) candidate;
		savedataCapacities[i] = gSession.players[i].savedataCapacity;
		savedataSize += savedataCapacities[i];
	}
	for (int i = playerCount; i < DEMO_MAX_PLAYERS; ++i) {
		savedataCapacities[i] = 0;
	}
	if (!coreSize) {
		_rollbackSetError(REBIT_ROLLBACK_NOT_LOADED);
		return false;
	}

	const size_t driverSizeValue = GBASIOLockstepDriverSerializedStateSize();
	if (!driverSizeValue || driverSizeValue > UINT32_MAX) {
		_rollbackSetError(REBIT_ROLLBACK_SERIALIZE_FAILED);
		return false;
	}
	const uint32_t driverSize = (uint32_t) driverSizeValue;
	const uint64_t total = sizeof(struct RebitRollbackSnapshotHeader) + sizeof(struct RebitRollbackCoordinatorAux)
		+ (uint64_t) playerCount * coreSize + (uint64_t) playerCount * driverSize
		+ (uint64_t) playerCount * sizeof(struct RebitRollbackPlayerAux) + savedataSize;
	if (total > UINT32_MAX) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SNAPSHOT);
		return false;
	}
	*coreStateSize = coreSize;
	*driverStateSize = driverSize;
	*totalSize = (uint32_t) total;
	return true;
}

static struct RebitRollbackSnapshotHeader* _rollbackHeader(uint8_t* data) {
	return (struct RebitRollbackSnapshotHeader*) data;
}

static const struct RebitRollbackSnapshotHeader* _rollbackConstHeader(const uint8_t* data) {
	return (const struct RebitRollbackSnapshotHeader*) data;
}

static uint8_t* _rollbackCoordinatorData(uint8_t* data) {
	return data + sizeof(struct RebitRollbackSnapshotHeader);
}

static const uint8_t* _rollbackConstCoordinatorData(const uint8_t* data) {
	return data + sizeof(struct RebitRollbackSnapshotHeader);
}

static uint8_t* _rollbackCoreData(uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return _rollbackCoordinatorData(data) + sizeof(struct RebitRollbackCoordinatorAux) + (size_t) player * header->coreStateSize;
}

static const uint8_t* _rollbackConstCoreData(const uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return _rollbackConstCoordinatorData(data) + sizeof(struct RebitRollbackCoordinatorAux) + (size_t) player * header->coreStateSize;
}

static uint8_t* _rollbackDriverData(uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return _rollbackCoreData(data, header, (int) header->playerCount) + (size_t) player * header->driverStateSize;
}

static const uint8_t* _rollbackConstDriverData(const uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return _rollbackConstCoreData(data, header, (int) header->playerCount) + (size_t) player * header->driverStateSize;
}

static struct RebitRollbackPlayerAux* _rollbackPlayerAux(uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return (struct RebitRollbackPlayerAux*) (
		_rollbackDriverData(data, header, (int) header->playerCount) + (size_t) player * sizeof(struct RebitRollbackPlayerAux));
}

static const struct RebitRollbackPlayerAux* _rollbackConstPlayerAux(
		const uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	return (const struct RebitRollbackPlayerAux*) (
		_rollbackConstDriverData(data, header, (int) header->playerCount) + (size_t) player * sizeof(struct RebitRollbackPlayerAux));
}

static uint8_t* _rollbackSavedataData(uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	uint8_t* result = (uint8_t*) _rollbackPlayerAux(data, header, (int) header->playerCount);
	for (int i = 0; i < player; ++i) {
		result += header->savedataCapacities[i];
	}
	return result;
}

static const uint8_t* _rollbackConstSavedataData(
		const uint8_t* data, const struct RebitRollbackSnapshotHeader* header, int player) {
	const uint8_t* result = (const uint8_t*) _rollbackConstPlayerAux(data, header, (int) header->playerCount);
	for (int i = 0; i < player; ++i) {
		result += header->savedataCapacities[i];
	}
	return result;
}

static bool _rollbackCaptureSavedata(uint8_t* target, uint32_t capacity, const struct DemoPlayer* player) {
	struct GBASavedata* savedata = &((struct GBA*) player->core->board)->memory.savedata;
	const size_t size = GBASavedataSize(savedata);
	memset(target, 0, capacity);
	if (!size) {
		return true;
	}
	if (size > capacity) {
		return false;
	}
	if (savedata->data) {
		memcpy(target, savedata->data, size);
		return true;
	}
	if (!savedata->vf) {
		return false;
	}
	const off_t position = savedata->vf->seek(savedata->vf, 0, SEEK_CUR);
	savedata->vf->seek(savedata->vf, 0, SEEK_SET);
	const bool success = savedata->vf->read(savedata->vf, target, size) == (ssize_t) size;
	savedata->vf->seek(savedata->vf, position, SEEK_SET);
	return success;
}

static bool _rollbackRestoreSavedata(
		struct DemoPlayer* player, const uint8_t* source, uint32_t capacity) {
	struct GBASavedata* savedata = &((struct GBA*) player->core->board)->memory.savedata;
	const size_t size = GBASavedataSize(savedata);
	if (!size) {
		return true;
	}
	if (size > capacity) {
		return false;
	}
	if (savedata->data) {
		memcpy(savedata->data, source, size);
		return true;
	}
	if (!savedata->vf) {
		return false;
	}
	const off_t position = savedata->vf->seek(savedata->vf, 0, SEEK_CUR);
	savedata->vf->seek(savedata->vf, 0, SEEK_SET);
	const bool success = savedata->vf->write(savedata->vf, source, size) == (ssize_t) size;
	savedata->vf->seek(savedata->vf, position, SEEK_SET);
	return success;
}

static void _rollbackCaptureFifo(struct RebitRollbackFifoLane* target, const struct GBAAudioFIFO* source) {
	memcpy(target->fifo, source->fifo, sizeof(target->fifo));
	target->fifoWrite = source->fifoWrite;
	target->fifoRead = source->fifoRead;
	target->internalSample = source->internalSample;
	target->internalRemaining = source->internalRemaining;
	target->dmaSource = source->dmaSource;
	memcpy(target->samples, source->samples, sizeof(target->samples));
}

static void _rollbackRestoreFifo(struct GBAAudioFIFO* target, const struct RebitRollbackFifoLane* source) {
	memcpy(target->fifo, source->fifo, sizeof(source->fifo));
	target->fifoWrite = source->fifoWrite;
	target->fifoRead = source->fifoRead;
	target->internalSample = source->internalSample;
	target->internalRemaining = source->internalRemaining;
	target->dmaSource = source->dmaSource;
	memcpy(target->samples, source->samples, sizeof(source->samples));
}

static void _rollbackCaptureDma(struct RebitRollbackDmaLane* target, const struct GBADMA* source) {
	target->reg = source->reg;
	target->source = source->source;
	target->dest = source->dest;
	target->count = source->count;
	target->nextSource = source->nextSource;
	target->nextDest = source->nextDest;
	target->nextCount = source->nextCount;
	target->when = source->when;
	target->cycles = source->cycles;
}

static void _rollbackRestoreDma(struct GBADMA* target, const struct RebitRollbackDmaLane* source) {
	target->reg = source->reg;
	target->source = source->source;
	target->dest = source->dest;
	target->count = source->count;
	target->nextSource = source->nextSource;
	target->nextDest = source->nextDest;
	target->nextCount = source->nextCount;
	target->when = source->when;
	target->cycles = source->cycles;
}

static void _rollbackCapturePsg(struct RebitRollbackPsgAux* target, const struct GBAudio* source) {
	target->ch1SweepStep = source->ch1.sweep.step;
	target->ch1Frequency = source->ch1.control.frequency;
	target->ch2Frequency = source->ch2.control.frequency;
	target->ch3Rate = source->ch3.rate;
	target->ch3Window = source->ch3.window;
	target->ch4NSamples = source->ch4.nSamples;
	target->ch4Samples = source->ch4.samples;
	target->capLeft = source->capLeft;
	target->capRight = source->capRight;
	target->ch1Sample = source->ch1.sample;
	target->ch2Sample = source->ch2.sample;
	target->ch3Sample = source->ch3.sample;
	target->ch4Sample = source->ch4.sample;
}

static void _rollbackRestorePsg(struct GBAudio* target, const struct RebitRollbackPsgAux* source) {
	target->ch1.sweep.step = source->ch1SweepStep;
	target->ch1.control.frequency = source->ch1Frequency;
	target->ch2.control.frequency = source->ch2Frequency;
	target->ch3.rate = source->ch3Rate;
	target->ch3.window = source->ch3Window;
	target->ch4.nSamples = source->ch4NSamples;
	target->ch4.samples = source->ch4Samples;
	target->capLeft = source->capLeft;
	target->capRight = source->capRight;
	target->ch1.sample = source->ch1Sample;
	target->ch2.sample = source->ch2Sample;
	target->ch3.sample = source->ch3Sample;
	target->ch4.sample = source->ch4Sample;
}

static void _rollbackCapturePlayerAux(struct RebitRollbackPlayerAux* target, const struct DemoPlayer* player) {
	const struct GBA* gba = (const struct GBA*) player->core->board;
	_rollbackCaptureFifo(&target->fifo[0], &gba->audio.chA);
	_rollbackCaptureFifo(&target->fifo[1], &gba->audio.chB);
	_rollbackCapturePsg(&target->psg, &gba->audio.psg);
	for (int dma = 0; dma < 4; ++dma) {
		_rollbackCaptureDma(&target->dma[dma], &gba->memory.dma[dma]);
	}
	target->requestedId = player->user.requestedId;
	target->sleeping = player->user.sleeping ? 1U : 0U;
	target->sioSiocnt = gba->sio.siocnt;
	target->sioRcnt = gba->sio.rcnt;
	target->sioMode = gba->sio.mode;
	target->ioSiocnt = gba->memory.io[GBA_REG(SIOCNT)];
	target->ioRcnt = gba->memory.io[GBA_REG(RCNT)];
	target->ioMultiSend = gba->memory.io[GBA_REG(SIOMLT_SEND)];
}

static void _rollbackRestorePlayerAux(struct DemoPlayer* player, const struct RebitRollbackPlayerAux* source) {
	struct GBA* gba = (struct GBA*) player->core->board;
	_rollbackRestoreFifo(&gba->audio.chA, &source->fifo[0]);
	_rollbackRestoreFifo(&gba->audio.chB, &source->fifo[1]);
	_rollbackRestorePsg(&gba->audio.psg, &source->psg);
	for (int dma = 0; dma < 4; ++dma) {
		_rollbackRestoreDma(&gba->memory.dma[dma], &source->dma[dma]);
	}
	player->user.requestedId = source->requestedId;
	gba->sio.siocnt = source->sioSiocnt;
	gba->sio.rcnt = source->sioRcnt;
	gba->sio.mode = source->sioMode;
	gba->memory.io[GBA_REG(SIOCNT)] = source->ioSiocnt;
	gba->memory.io[GBA_REG(RCNT)] = source->ioRcnt;
	gba->memory.io[GBA_REG(SIOMLT_SEND)] = source->ioMultiSend;
}

static void _rollbackCaptureCoordinator(struct RebitRollbackCoordinatorAux* target) {
	target->nextId = gSession.coordinator.nextId;
	for (int i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		target->attachedPlayers[i] = gSession.coordinator.attachedPlayers[i];
	}
	target->nAttached = gSession.coordinator.nAttached;
	target->pendingTransferStart = gSession.coordinator.pendingTransferStart ? 1U : 0U;
	target->pendingTransferMode = gSession.coordinator.pendingTransferMode;
	target->pendingTransferCycles = gSession.coordinator.pendingTransferCycles;
}

static void _rollbackRestoreCoordinator(const struct RebitRollbackCoordinatorAux* source) {
	gSession.coordinator.nextId = source->nextId;
	for (int i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		gSession.coordinator.attachedPlayers[i] = source->attachedPlayers[i];
	}
	gSession.coordinator.nAttached = source->nAttached;
	gSession.coordinator.pendingTransferStart = source->pendingTransferStart != 0;
	gSession.coordinator.pendingTransferMode = source->pendingTransferMode;
	gSession.coordinator.pendingTransferCycles = source->pendingTransferCycles;
}

static uint32_t _rollbackRotateLeft32(uint32_t value, unsigned bits) {
	return (value << bits) | (value >> (32U - bits));
}

static uint32_t _rollbackRead32(const uint8_t* data) {
	uint32_t value;
	memcpy(&value, data, sizeof(value));
	return value;
}

static uint32_t _rollbackFastHash32(const void* input, size_t length, uint32_t seed) {
	// xxHash32's four independent lanes are substantially faster in WebAssembly
	// than the dependency-chained generic hash32 used elsewhere in mGBA. This is
	// a build-local deterministic state identity, not a cryptographic MAC.
	static const uint32_t prime1 = 0x9E3779B1U;
	static const uint32_t prime2 = 0x85EBCA77U;
	static const uint32_t prime3 = 0xC2B2AE3DU;
	static const uint32_t prime4 = 0x27D4EB2FU;
	static const uint32_t prime5 = 0x165667B1U;
	const uint8_t* cursor = input;
	const uint8_t* const end = cursor + length;
	uint32_t result;

	if (length >= 16) {
		uint32_t lane1 = seed + prime1 + prime2;
		uint32_t lane2 = seed + prime2;
		uint32_t lane3 = seed;
		uint32_t lane4 = seed - prime1;
		const uint8_t* const limit = end - 16;
		do {
			lane1 += _rollbackRead32(cursor) * prime2;
			lane1 = _rollbackRotateLeft32(lane1, 13) * prime1;
			cursor += 4;
			lane2 += _rollbackRead32(cursor) * prime2;
			lane2 = _rollbackRotateLeft32(lane2, 13) * prime1;
			cursor += 4;
			lane3 += _rollbackRead32(cursor) * prime2;
			lane3 = _rollbackRotateLeft32(lane3, 13) * prime1;
			cursor += 4;
			lane4 += _rollbackRead32(cursor) * prime2;
			lane4 = _rollbackRotateLeft32(lane4, 13) * prime1;
			cursor += 4;
		} while (cursor <= limit);
		result = _rollbackRotateLeft32(lane1, 1)
			+ _rollbackRotateLeft32(lane2, 7)
			+ _rollbackRotateLeft32(lane3, 12)
			+ _rollbackRotateLeft32(lane4, 18);
	} else {
		result = seed + prime5;
	}

	result += (uint32_t) length;
	while ((size_t) (end - cursor) >= 4) {
		result += _rollbackRead32(cursor) * prime3;
		result = _rollbackRotateLeft32(result, 17) * prime4;
		cursor += 4;
	}
	while (cursor < end) {
		result += *cursor++ * prime5;
		result = _rollbackRotateLeft32(result, 11) * prime1;
	}
	result ^= result >> 15;
	result *= prime2;
	result ^= result >> 13;
	result *= prime3;
	result ^= result >> 16;
	return result;
}

static uint32_t _rollbackCanonicalHash(const uint8_t* data, const struct RebitRollbackSnapshotHeader* header, uint32_t seed) {
	uint32_t result = _rollbackFastHash32(data, offsetof(struct RebitRollbackSnapshotHeader, canonicalHash), seed ^ 0x52424741U);
	result = _rollbackFastHash32(data + header->headerSize, header->totalSize - header->headerSize, result);
	return result;
}

static uint32_t _rollbackIntegrityHash(const uint8_t* data, const struct RebitRollbackSnapshotHeader* header) {
	(void) data;
	// canonicalHash already scans every identity/header byte before the hash
	// fields plus the complete coordinator/core/driver/aux payload. Bind that
	// result to a distinct seed instead of scanning the same 1.6 MiB 4P state a
	// second time. Validation still rejects mutations to the payload, either
	// stored hash, and all geometry/frame fields.
	return hash32(&header->canonicalHash, sizeof(header->canonicalHash), 0x5242494EU);
}

static bool _rollbackSnapshotHashesReady(const struct RebitRollbackSnapshotHeader* header) {
	return header->canonicalHash != 0 || header->integrityHash != 0;
}

static void _rollbackFinalizeSnapshotHashes(uint8_t* data, struct RebitRollbackSnapshotHeader* header) {
	if (_rollbackSnapshotHashesReady(header)) {
		return;
	}
	header->canonicalHash = _rollbackCanonicalHash(data, header, 0);
	header->integrityHash = _rollbackIntegrityHash(data, header);
}

static bool _rollbackValidatePsgAux(const struct RebitRollbackPsgAux* psg) {
	/* No lower bound on the sweep step: when a rising sweep overflows, mGBA's _updateSweep returns
	 * before reloading the step, and the frame sequencer then counts it below zero for as long as the
	 * sweep stays enabled. Game sound effects do this; rejecting it ended rollback rooms. */
	return psg->ch1SweepStep <= 8
		&& psg->ch1Frequency >= 0 && psg->ch1Frequency < 0x800
		&& psg->ch2Frequency >= 0 && psg->ch2Frequency < 0x800
		&& psg->ch3Rate >= 0 && psg->ch3Rate < 0x800
		&& psg->ch3Window >= 0 && psg->ch3Window < 0x40;
}

static bool _rollbackValidateSnapshot(const uint8_t* data, uint32_t size, uint32_t expectedFrame, bool requireHashes) {
	if (!data || size < sizeof(struct RebitRollbackSnapshotHeader)) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_SIZE);
		return false;
	}
	const struct RebitRollbackSnapshotHeader* header = _rollbackConstHeader(data);
	uint32_t coreSize = 0;
	uint32_t driverSize = 0;
	uint32_t savedataCapacities[DEMO_MAX_PLAYERS];
	uint32_t expectedSize = 0;
	if (!_rollbackStateGeometry(&coreSize, &driverSize, savedataCapacities, &expectedSize)) {
		gRollback.lastErrorDetail = RECORE_LINK_DETAIL_GEOMETRY;
		return false;
	}
	if (header->magic != REBIT_ROLLBACK_MAGIC
			|| header->abiVersion != REBIT_ROLLBACK_ABI
			|| header->headerSize != sizeof(*header)
			|| header->playerAuxSize != sizeof(struct RebitRollbackPlayerAux)
			|| header->coordinatorAuxSize != sizeof(struct RebitRollbackCoordinatorAux)) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_HEADER);
		return false;
	}
	if (header->totalSize != size
			|| header->totalSize != expectedSize
			|| header->coreStateSize != coreSize
			|| header->driverStateSize != driverSize) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_SIZE);
		return false;
	}
	if (header->playerCount != (uint32_t) _activePlayerCount() || header->attachedMask != _attachedMask()) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_ROSTER);
		return false;
	}
	if (header->frame != expectedFrame) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_FRAME);
		return false;
	}
	for (uint32_t i = 0; i < header->playerCount; ++i) {
		if (header->savedataCapacities[i] != savedataCapacities[i]) {
			_rollbackSetSnapshotError(RECORE_LINK_DETAIL_SAVEDATA);
			return false;
		}
	}
	if (requireHashes && (!_rollbackSnapshotHashesReady(header)
			|| _rollbackCanonicalHash(data, header, 0) != header->canonicalHash
			|| _rollbackIntegrityHash(data, header) != header->integrityHash)) {
		_rollbackSetSnapshotError(RECORE_LINK_DETAIL_HASH);
		return false;
	}
	for (uint32_t i = 0; i < header->playerCount; ++i) {
		if (!(header->attachedMask & (1U << i))) {
			continue;
		}
		if (!_rollbackValidatePsgAux(&_rollbackConstPlayerAux(data, header, (int) i)->psg)) {
			_rollbackSetSnapshotError(RECORE_LINK_DETAIL_PSG);
			return false;
		}
	}
	return true;
}

static bool _rollbackLoadSnapshot(const uint8_t* data, uint32_t size, uint32_t expectedFrame, bool requireHashes) {
	if (!_rollbackValidateSnapshot(data, size, expectedFrame, requireHashes)) {
		return false;
	}
	const struct RebitRollbackSnapshotHeader* header = _rollbackConstHeader(data);
	for (uint32_t i = 0; i < header->playerCount; ++i) {
		if (!(header->attachedMask & (1U << i))) {
			continue;
		}
		struct DemoPlayer* player = &gSession.players[i];
		if (!player->core->loadState(player->core, _rollbackConstCoreData(data, header, (int) i))) {
			_rollbackSetError(REBIT_ROLLBACK_DESERIALIZE_FAILED);
			return false;
		}
		if (!_rollbackRestoreSavedata(
				player, _rollbackConstSavedataData(data, header, (int) i), header->savedataCapacities[i])) {
			_rollbackSetError(REBIT_ROLLBACK_DESERIALIZE_FAILED);
			return false;
		}
		_rollbackRestorePlayerAux(player, _rollbackConstPlayerAux(data, header, (int) i));
	}
	for (uint32_t i = 0; i < header->playerCount; ++i) {
		if (!(header->attachedMask & (1U << i))) {
			continue;
		}
		if (!GBASIOLockstepDriverDeserialize(
				&gSession.players[i].link, _rollbackConstDriverData(data, header, (int) i), header->driverStateSize)) {
			_rollbackSetError(REBIT_ROLLBACK_DESERIALIZE_FAILED);
			return false;
		}
	}
	_rollbackRestoreCoordinator((const struct RebitRollbackCoordinatorAux*) _rollbackConstCoordinatorData(data));
	for (uint32_t i = 0; i < header->playerCount; ++i) {
		if (!(header->attachedMask & (1U << i))) {
			continue;
		}
		const struct RebitRollbackPlayerAux* aux = _rollbackConstPlayerAux(data, header, (int) i);
		gSession.players[i].user.sleeping = aux->sleeping != 0;
		if (gSession.players[i].core->frameCounter(gSession.players[i].core) != header->coreFrames[i]) {
			_rollbackSetError(REBIT_ROLLBACK_FRAME_MISMATCH);
			return false;
		}
		struct mAudioBuffer* buffer = gSession.players[i].core->getAudioBuffer(gSession.players[i].core);
		if (buffer) {
			mAudioBufferClear(buffer);
		}
	}
	gRtcEpochMs = (int64_t) (((uint64_t) header->rtcEpochHigh << 32) | header->rtcEpochLow);
	gRollback.logicalFrame = header->frame;
	/* Recore: audio queued for the host belongs to the timeline that was just replaced */
	recore_audio_reset();
	_rollbackSetError(REBIT_ROLLBACK_OK);
	return true;
}

static uint8_t* _rollbackSlot(uint32_t slot) {
	if (!gRollback.data || slot >= gRollback.slotCount) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SLOT);
		return NULL;
	}
	return gRollback.data + (size_t) slot * gRollback.stateSize;
}

/*
 * Build 13's mgba_link_rollback_save_slot body: writes the whole-link snapshot of the current
 * logical frame into `data` (gRollback.stateSize bytes, from _rollbackStateGeometry), with the
 * hashes left for lazy finalization.
 */
static bool _rollbackWriteSnapshot(uint8_t* data, uint32_t stateSize, uint32_t frame) {
	const uint32_t playerCount = (uint32_t) _activePlayerCount();
	const int firstPlayer = _firstAttachedPlayer();
	if (firstPlayer < 0) {
		_rollbackSetError(REBIT_ROLLBACK_NOT_LOADED);
		return false;
	}

	// GBASerialize overwrites PRAM, OAM, VRAM, IWRAM, and EWRAM completely.
	// Clear only the header/metadata and each core's prefix through I/O so
	// reserved and conditionally written fields stay canonical without filling
	// roughly 1.5 MiB of memory that the serializers immediately overwrite.
	memset(data, 0, sizeof(struct RebitRollbackSnapshotHeader) + sizeof(struct RebitRollbackCoordinatorAux));
	struct RebitRollbackSnapshotHeader* header = _rollbackHeader(data);
	header->magic = REBIT_ROLLBACK_MAGIC;
	header->abiVersion = REBIT_ROLLBACK_ABI;
	header->headerSize = sizeof(*header);
	header->totalSize = stateSize;
	header->playerCount = playerCount;
	header->attachedMask = _attachedMask();
	header->frame = frame;
	header->flags = 0;
	header->rtcEpochLow = (uint32_t) (uint64_t) gRtcEpochMs;
	header->rtcEpochHigh = (uint32_t) ((uint64_t) gRtcEpochMs >> 32);
	header->coreStateSize = (uint32_t) gSession.players[firstPlayer].core->stateSize(gSession.players[firstPlayer].core);
	header->driverStateSize = (uint32_t) GBASIOLockstepDriverSerializedStateSize();
	header->playerAuxSize = sizeof(struct RebitRollbackPlayerAux);
	header->coordinatorAuxSize = sizeof(struct RebitRollbackCoordinatorAux);
	for (uint32_t i = 0; i < playerCount; ++i) {
		header->savedataCapacities[i] = gSession.players[i].savedataCapacity;
	}
	_rollbackCaptureCoordinator((struct RebitRollbackCoordinatorAux*) _rollbackCoordinatorData(data));

	for (uint32_t i = 0; i < playerCount; ++i) {
		struct DemoPlayer* player = &gSession.players[i];
		uint8_t* coreData = _rollbackCoreData(data, header, (int) i);
		uint8_t* driverData = _rollbackDriverData(data, header, (int) i);
		struct RebitRollbackPlayerAux* playerAux = _rollbackPlayerAux(data, header, (int) i);
		uint8_t* savedataData = _rollbackSavedataData(data, header, (int) i);
		if (!_isAttachedPlayer((int) i)) {
			memset(coreData, 0, header->coreStateSize);
			memset(driverData, 0, header->driverStateSize);
			memset(playerAux, 0, sizeof(*playerAux));
			header->coreFrames[i] = 0;
			continue;
		}
		memset(coreData, 0, offsetof(struct GBASerializedState, pram));
		memset(driverData, 0, header->driverStateSize);
		memset(playerAux, 0, sizeof(*playerAux));
		header->coreFrames[i] = player->core->frameCounter(player->core);
		if (!player->core->saveState(player->core, coreData)
				|| !GBASIOLockstepDriverSerialize(
					&player->link, driverData, header->driverStateSize)
				|| !_rollbackCaptureSavedata(savedataData, header->savedataCapacities[i], player)) {
			_rollbackSetError(REBIT_ROLLBACK_SERIALIZE_FAILED);
			return false;
		}
		_rollbackCapturePlayerAux(playerAux, player);
	}
	_rollbackSetError(REBIT_ROLLBACK_OK);
	return true;
}

static void _rollbackFinalizeFrameOutput(void) {
	/* GB audio has no output switch: every console mixes, and only the audio seat's is kept */
	const bool gb = _isGbSession();
	const int audioPlayer = _audioPlayer();
	if (gb || !(gRollback.outputFlags & REBIT_ROLLBACK_OUTPUT_AUDIO)) {
		for (int i = 0; i < _activePlayerCount(); ++i) {
			if (!_isAttachedPlayer(i)) {
				continue;
			}
			if (gb && (gRollback.outputFlags & REBIT_ROLLBACK_OUTPUT_AUDIO) && i == audioPlayer) {
				continue;
			}
			struct mAudioBuffer* buffer = gSession.players[i].core->getAudioBuffer(gSession.players[i].core);
			if (buffer) {
				mAudioBufferClear(buffer);
			}
		}
	}
}

static bool _renderSeat(int i) {
	return gSession.visiblePlayer == RENDER_ALL_PLAYERS || gSession.visiblePlayer == i || (gRenderMask & (1u << i)) != 0u;
}

static void _rollbackPrepareFrameOutput(void) {
	// frameskipCounter controls only software-renderer presentation and is not
	// part of GBASerializedState. The assigned visible player's renderer has
	// history that some games update while changing scenes, so it must rasterize
	// every normal and replay frame. Each browser permanently displays only that
	// assigned player; the other linked players' framebuffers are disposable and
	// can be skipped without changing emulation, SIO, snapshots, or the visible
	// trajectory. This avoids multiplying rasterization cost by player count.
	// (Recore: seats in recore_ext_link_render_mask are rasterized too.)
	const int audioPlayer = _audioPlayer();
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (!_isAttachedPlayer(i)) {
			continue;
		}
		const bool renderPlayer = _renderSeat(i);
		const int frameskipCounter = renderPlayer ? 0 : 1;
		if (_isGbSession()) {
			/* GB's frameskip gates only the renderer (scanlines and frame finish), not emulation */
			((struct GB*) gSession.players[i].core->board)->video.frameskipCounter = frameskipCounter;
			continue;
		}
		struct GBA* gba = (struct GBA*) gSession.players[i].core->board;
		gba->video.frameskipCounter = frameskipCounter;
		gba->audio.outputBufferDisabled = !(gRollback.outputFlags & REBIT_ROLLBACK_OUTPUT_AUDIO) || i != audioPlayer;
	}
}

/* Build 13's mgba_demo_run_frame: one pass of every console to its next frame boundary. */
static int _runFrameSlices(void) {
	if (!gSession.loaded) {
		gRollback.lastSliceCount = 0;
		return 0;
	}

	if (_isGbSession()) {
		_gbHealNodes();
	}

	const int playerCount = _activePlayerCount();
	const int firstPlayer = _firstAttachedPlayer();
	if (firstPlayer < 0) {
		return 0;
	}
	uint32_t startFrames[DEMO_MAX_PLAYERS];
	bool done[DEMO_MAX_PLAYERS];
	for (int i = 0; i < playerCount; ++i) {
		if (!_isAttachedPlayer(i)) {
			startFrames[i] = 0;
			done[i] = true;
			continue;
		}
		startFrames[i] = gSession.players[i].core->frameCounter(gSession.players[i].core);
		done[i] = false;
	}

	int loops = 0;
	int transferAssistPasses = 0;
	int maxLoops = MAX_RUN_LOOPS_PER_FRAME;
	int maxAssistPasses = TRANSFER_ASSIST_PASSES;
	if (_isGbSession()) {
		// GB transfer phases can need far more fine-grained scheduler passes than GBA. The parity
		// cap in _linkPlayerCanDrainTransfer bounds runaway instead of these counters.
		maxLoops = MAX_RUN_LOOPS_PER_FRAME * 4;
		maxAssistPasses = maxLoops;
	}
	while (loops < maxLoops) {
		bool ran = false;
		if (_isGbSession()) {
			_gbWakeStarvedSlaves();
		}
		for (int i = 0; i < playerCount; ++i) {
			if (!_isAttachedPlayer(i)) {
				continue;
			}
			struct DemoPlayer* player = &gSession.players[i];
			bool canDrainTransfer = done[i] && _linkPlayerCanDrainTransfer(i);
			if (player->user.sleeping) {
				continue;
			}
			if (done[i] && !canDrainTransfer) {
				continue;
			}
			if (canDrainTransfer) {
				if (transferAssistPasses >= maxAssistPasses) {
					continue;
				}
				++transferAssistPasses;
			}

			player->core->runLoop(player->core);
			done[i] = player->core->frameCounter(player->core) != startFrames[i];
			ran = true;
		}
		bool allDone = true;
		for (int i = 0; i < playerCount; ++i) {
			if (!_isAttachedPlayer(i)) {
				continue;
			}
			allDone = allDone && done[i];
		}
		if (allDone) {
			if (_linkTransferPending() && ran) {
				++loops;
				continue;
			}
			gRollback.lastSliceCount = (uint32_t) loops + 1U;
			_rollbackFinalizeFrameOutput();
			return 1;
		}
		bool allSleeping = true;
		for (int i = 0; i < playerCount; ++i) {
			if (!_isAttachedPlayer(i)) {
				continue;
			}
			allSleeping = allSleeping && gSession.players[i].user.sleeping;
		}
		if (!allDone && !ran && allSleeping) {
			gSession.players[firstPlayer].core->runLoop(gSession.players[firstPlayer].core);
			done[firstPlayer] = gSession.players[firstPlayer].core->frameCounter(gSession.players[firstPlayer].core) != startFrames[firstPlayer];
			ran = true;
		}
		if (!ran) {
			gRollback.lastSliceCount = (uint32_t) loops;
			_rollbackFinalizeFrameOutput();
			return allSleeping ? 0 : 2;
		}
		++loops;
	}
	gRollback.lastSliceCount = (uint32_t) loops;
	_rollbackFinalizeFrameOutput();
	return 0;
}

/* Build 13's mgba_link_rollback_run_frame without the ring requirement (nothing in it uses the ring). */
static bool _runLogicalFrame(void) {
	_rollbackPrepareFrameOutput();
	uint32_t before = UINT32_MAX;
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (_isAttachedPlayer(i)) {
			uint32_t frame = gSession.players[i].core->frameCounter(gSession.players[i].core);
			if (frame < before) {
				before = frame;
			}
		}
	}
	if (before == UINT32_MAX) {
		_rollbackSetError(REBIT_ROLLBACK_NOT_LOADED);
		return false;
	}

	uint32_t totalSlices = 0;
	for (int attempt = 0; attempt < 8; ++attempt) {
		const int result = _runFrameSlices();
		totalSlices += gRollback.lastSliceCount;
		uint32_t minimum = UINT32_MAX;
		for (int i = 0; i < _activePlayerCount(); ++i) {
			if (_isAttachedPlayer(i)) {
				uint32_t frame = gSession.players[i].core->frameCounter(gSession.players[i].core);
				if (frame < minimum) {
					minimum = frame;
				}
			}
		}
		if (minimum > before) {
			++gRollback.logicalFrame;
			gRollback.lastSliceCount = totalSlices;
			_rollbackSetError(REBIT_ROLLBACK_OK);
			return true;
		}
		if (result == 0) {
			break;
		}
	}
	gRollback.lastSliceCount = totalSlices;
	_rollbackSetError(REBIT_ROLLBACK_NO_PROGRESS);
	return false;
}

/* ---- Recore entry points ---- */

static void _freePending(void) {
	for (uint32_t i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		if (gPending[i].rom) {
			/* a ROM given for several seats is freed once */
			for (uint32_t j = i + 1u; j < DEMO_MAX_PLAYERS; ++j) {
				if (gPending[j].rom == gPending[i].rom) {
					gPending[j].rom = NULL;
				}
			}
			free(gPending[i].rom);
		}
		free(gPending[i].sram);
	}
	memset(gPending, 0, sizeof(gPending));
}

static void _resetFrames(void) {
	for (uint32_t i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		memset(&gFrames[i], 0, sizeof(gFrames[i]));
		gFrames[i].struct_size = (uint32_t) sizeof(gFrames[i]);
		gFrames[i].width = GBA_WIDTH;
		gFrames[i].height = GBA_HEIGHT;
		gFrames[i].pitch = VIDEO_STRIDE * (uint32_t) sizeof(mColor);
		gFrames[i].pixel_format = LINK_PIXEL_FORMAT;
	}
}

static void _publishAv(void) {
	struct mCore* core = gSession.players[0].core;
	const uint32_t width = (uint32_t) gSession.width;
	const uint32_t height = (uint32_t) gSession.height;
	R.av.struct_size = (uint32_t) sizeof(R.av);
	R.av.fps = (double) core->frequency(core) / (double) core->frameCycles(core);
	R.av.sample_rate = (double) core->audioSampleRate(core);
	R.av.base_width = width;
	R.av.base_height = height;
	R.av.max_width = width;
	R.av.max_height = height;
	R.av.aspect = (float) width / (float) height;
	R.av.rotation = 0;
	R.av.changed = RECORE_AV_CHANGED_GEOMETRY | RECORE_AV_CHANGED_TIMING;
}

bool recore_ext_link_active(void) {
	return gOpen;
}

uint64_t recore_ext_link_capabilities(void) {
	return RECORE_CAP_EXT_MULTI | RECORE_CAP_EXT_LINK_MGBA;
}

void recore_ext_link_info(recore_json *json) {
	recore_json_key(json, "link");
	recore_json_raw(json, "{");
	recore_json_key(json, "version");
	recore_json_string(json, RECORE_LINK_VERSION);
	recore_json_key(json, "snapshotAbi");
	recore_json_uint(json, RECORE_LINK_SNAPSHOT_ABI);
	recore_json_key(json, "minPlayers");
	recore_json_uint(json, RECORE_LINK_MIN_PLAYERS);
	recore_json_key(json, "maxPlayers");
	recore_json_uint(json, RECORE_LINK_MAX_PLAYERS);
	recore_json_raw(json, "}");
}

RECORE_API const char *recore_ext_link_version(void) {
	return RECORE_LINK_VERSION;
}

RECORE_API int recore_ext_link_open(uint32_t players, uint32_t local_seat) {
	if (gOpen || R.loaded) {
		return RECORE_E_STATE;
	}
	if (players < RECORE_LINK_MIN_PLAYERS || players > RECORE_LINK_MAX_PLAYERS
			|| (local_seat != RECORE_LINK_NO_SEAT && local_seat >= players)) {
		return RECORE_E_ARGUMENT;
	}
	gPreviousLogger = mLogGetContext();
	gOpen = true;
	gPlayers = players;
	gLocalSeat = local_seat;
	gRenderMask = 0;
	gRtcEpochMs = DEFAULT_RTC_EPOCH_MS;
	memset(gPending, 0, sizeof(gPending));
	_resetFrames();
	_rollbackResetRing();
	recore_audio_reset();
	return RECORE_OK;
}

/* rcheevos console ids */
#define RA_CONSOLE_GB 4u
#define RA_CONSOLE_GBA 5u
#define RA_CONSOLE_GBC 6u

static uint32_t _raConsole(enum mPlatform platform, uint32_t seat) {
	if (platform != mPLATFORM_GB) {
		return RA_CONSOLE_GBA;
	}
	const struct GB* gb = (const struct GB*) gSession.players[seat].core->board;
	return (gb->model & GB_MODEL_CGB) ? RA_CONSOLE_GBC : RA_CONSOLE_GB;
}

/* One byte at an rcheevos GB/GBC real address. The banked regions are fixed banks, as rcheevos
 * defines them (not whatever bank the game has paged in): $A000 cartridge RAM bank 0, $D000 work
 * RAM bank 1, $10000-$15FFF work RAM banks 2-7 (GBC), $16000-$33FFF cartridge RAM banks 1-15. */
static uint8_t _readGbByte(struct mCore* core, uint32_t address) {
	const struct GB* gb = (const struct GB*) core->board;
	uint32_t offset;
	if (address >= 0xA000u && address < 0xC000u) {
		offset = address - 0xA000u;
		return gb->memory.sram && offset < gb->sramSize ? gb->memory.sram[offset] : 0;
	}
	if (address >= 0xC000u && address < 0xE000u) {
		return gb->memory.wram[address - 0xC000u];
	}
	if (address >= 0x10000u && address < 0x16000u) {
		offset = 0x2000u + (address - 0x10000u);
		return offset < GB_SIZE_WORKING_RAM ? gb->memory.wram[offset] : 0;
	}
	if (address >= 0x16000u && address < 0x34000u) {
		offset = 0x2000u + (address - 0x16000u);
		return gb->memory.sram && offset < gb->sramSize ? gb->memory.sram[offset] : 0;
	}
	if (address <= 0xFFFFu && core->rawRead8) {
		return (uint8_t) core->rawRead8(core, address, -1);
	}
	return 0;
}

/* RetroAchievements' reads of the local seat (GBA: its bus) */
static uint32_t _readLocalSeat(uint32_t address, uint8_t *buffer, uint32_t size) {
	if (gLocalSeat == RECORE_LINK_NO_SEAT || !_isAttachedPlayer((int) gLocalSeat)) {
		return 0;
	}
	struct mCore* core = gSession.players[gLocalSeat].core;
	if (_isGbSession()) {
		for (uint32_t i = 0; i < size; ++i) {
			buffer[i] = _readGbByte(core, address + i);
		}
		return size;
	}
	if (!core->rawRead8) {
		return 0;
	}
	for (uint32_t i = 0; i < size; ++i) {
		buffer[i] = (uint8_t) core->rawRead8(core, address + i, -1);
	}
	return size;
}

RECORE_API int recore_ext_link_load(uint32_t seat, void *rom, uint32_t rom_size, const void *sram, uint32_t sram_size) {
	bool shared = false;
	for (uint32_t i = 0; i < DEMO_MAX_PLAYERS && rom; ++i) {
		shared = shared || (i != seat && gPending[i].rom == rom);
	}
	/* Recore owns `rom` from here on, also on failure (unless another seat already holds it) */
	if (!gOpen || gSession.loaded) {
		if (!shared) {
			free(rom);
		}
		return RECORE_E_STATE;
	}
	/* GBA rooms take 2-4 seats; GB/GBC rooms two (GB's link and mGBA's GB lockstep are 2-player).
	   Every seat runs the same platform. */
	const enum mPlatform platform = rom && rom_size ? _detectPlatform(rom, rom_size) : mPLATFORM_NONE;
	bool platformOk = platform == mPLATFORM_GBA || (platform == mPLATFORM_GB && gPlayers <= MAX_GBS);
	for (uint32_t i = 0; i < gPlayers && platformOk; ++i) {
		platformOk = i == seat || !gPending[i].given || gPending[i].platform == platform;
	}
	if (seat >= gPlayers || !rom || rom_size == 0 || (sram_size > 0 && !sram) || !platformOk) {
		if (!shared) {
			free(rom);
		}
		return RECORE_E_ARGUMENT;
	}
	uint8_t *sram_copy = NULL;
	if (sram_size > 0) {
		sram_copy = malloc(sram_size);
		if (!sram_copy) {
			if (!shared) {
				free(rom);
			}
			return RECORE_E_MEMORY;
		}
		memcpy(sram_copy, sram, sram_size);
	}
	if (gPending[seat].given) {
		/* replacing this seat's content before the session started */
		bool used = false;
		for (uint32_t i = 0; i < DEMO_MAX_PLAYERS; ++i) {
			used = used || (i != seat && gPending[i].rom == gPending[seat].rom);
		}
		if (!used && gPending[seat].rom != rom) {
			free(gPending[seat].rom);
		}
		free(gPending[seat].sram);
	}
	gPending[seat].rom = rom;
	gPending[seat].romSize = rom_size;
	gPending[seat].sram = sram_copy;
	gPending[seat].sramSize = sram_size;
	gPending[seat].platform = platform;
	gPending[seat].given = true;
	for (uint32_t i = 0; i < gPlayers; ++i) {
		if (!gPending[i].given) {
			return RECORE_OK;
		}
	}
	/* every seat has its cartridge: start the linked consoles together, as build 13 does */
	const int visible = gLocalSeat == RECORE_LINK_NO_SEAT ? RENDER_ALL_PLAYERS : (int) gLocalSeat;
	if (!_startSession(platform, (int) gPlayers, visible)) {
		_freePending();
		mLogSetDefaultLogger(gPreviousLogger);
		mLogSetThreadLogger(NULL);
		return RECORE_E_CORE;
	}
	/* the SRAM copies are in the cores now */
	for (uint32_t i = 0; i < DEMO_MAX_PLAYERS; ++i) {
		free(gPending[i].sram);
		gPending[i].sram = NULL;
		gPending[i].sramSize = 0;
	}
	for (uint32_t i = 0; i < gPlayers; ++i) {
		gFrames[i].data = (uint32_t) (uintptr_t) gSession.players[i].video;
		gFrames[i].width = (uint32_t) gSession.width;
		gFrames[i].height = (uint32_t) gSession.height;
		gFrames[i].pitch = (uint32_t) ((platform == mPLATFORM_GB ? GB_VIDEO_STRIDE : VIDEO_STRIDE) * sizeof(mColor));
	}
	_publishAv();
	recore_audio_reset();
	/* RetroAchievements follow the local seat's cartridge (the ROM stays in gPending until close) */
	if (gLocalSeat != RECORE_LINK_NO_SEAT) {
		recore_ra_link_begin(gPending[gLocalSeat].rom, gPending[gLocalSeat].romSize, _raConsole(platform, gLocalSeat), _readLocalSeat);
	}
	return RECORE_OK;
}

RECORE_API int recore_ext_link_close(void) {
	if (!gOpen) {
		return RECORE_E_STATE;
	}
	bool started = gSession.loaded;
	recore_ra_link_end();
	_destroySession();
	_freePending();
	free(gStateScratch);
	gStateScratch = NULL;
	gStateScratchSize = 0;
	_resetFrames();
	gOpen = false;
	gPlayers = 0;
	gLocalSeat = 0;
	gRenderMask = 0;
	gRtcEpochMs = DEFAULT_RTC_EPOCH_MS;
	mLogSetDefaultLogger(gPreviousLogger);
	mLogSetThreadLogger(NULL);
	gPreviousLogger = NULL;
	if (started) {
		uint32_t size = R.av.struct_size;
		memset(&R.av, 0, sizeof(R.av));
		R.av.struct_size = size;
	}
	recore_audio_reset();
	return RECORE_OK;
}

RECORE_API int recore_ext_link_set_rtc_epoch(uint64_t epoch_ms) {
	if (!gOpen) {
		return RECORE_E_STATE;
	}
	gRtcEpochMs = (int64_t) epoch_ms;
	if (gRtcEpochMs <= 0) {
		gRtcEpochMs = DEFAULT_RTC_EPOCH_MS;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		_applyRtcEpoch(&gSession.players[i]);
	}
	return RECORE_OK;
}

RECORE_API int recore_ext_link_render_mask(uint32_t mask) {
	if (!gOpen) {
		return RECORE_E_STATE;
	}
	if (mask >> gPlayers) {
		return RECORE_E_ARGUMENT;
	}
	gRenderMask = mask;
	return RECORE_OK;
}

RECORE_API int recore_ext_link_input(uint32_t seat, uint32_t frame, uint32_t held) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	if (seat >= gPlayers || frame != gRollback.logicalFrame || (held & ~RECORE_LINK_KEY_MASK)) {
		return RECORE_E_ARGUMENT;
	}
	if (!_isAttachedPlayer((int) seat)) {
		return RECORE_E_ARGUMENT;
	}
	struct mCore* core = gSession.players[seat].core;
	core->setKeys(core, held);
	return RECORE_OK;
}

/* A GBA game sets its own audio rate (SOUNDBIAS resolution: 32768 Hz at power-on, 65536 Hz in
 * FireRed and others), so the published rate follows the audio seat's console; the host plays the
 * samples at recore_av()'s rate. */
static void _refreshAudioRate(void) {
	const int player = _audioPlayer();
	if (!_isAttachedPlayer(player)) {
		return;
	}
	struct mCore* core = gSession.players[player].core;
	const double rate = (double) core->audioSampleRate(core);
	if (rate > 0.0 && rate != R.av.sample_rate) {
		R.av.sample_rate = rate;
		R.av.changed |= RECORE_AV_CHANGED_TIMING;
	}
}

/* Classic lockstep: a seat leaves a running room and the others keep playing (mgba_dual's
 * mgba_demo_detach_player). Snapshots after this keep the seat's place, zeroed, and the ring is
 * released because its geometry changed. */
RECORE_API int recore_ext_link_detach(uint32_t seat) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	if (seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return RECORE_E_ARGUMENT;
	}
	int attached = 0;
	for (int i = 0; i < _activePlayerCount(); ++i) {
		attached += _isAttachedPlayer(i) ? 1 : 0;
	}
	if (attached <= 1) {
		return RECORE_E_STATE;
	}
	struct DemoPlayer* detached = &gSession.players[seat];
	if (!_isGbSession() && detached->link.coordinator != &gSession.coordinator) {
		return RECORE_E_CORE;
	}
	/* mgba_dual detached the driver from the coordinator first; removing the link port then ran
	 * the driver's deinit on the cleared coordinator pointer (a NULL read WebAssembly tolerates).
	 * The deinit removes the player from the coordinator and deschedules its event itself, so
	 * _clearPlayer does it while the driver still has its coordinator, as _destroySession does. */
	_clearPlayer(detached);
	gFrames[seat].data = 0; /* the seat's framebuffer is gone */
	gRenderMask &= ~(1U << seat);
	if (!_isAttachedPlayer(gSession.visiblePlayer) && gSession.visiblePlayer != RENDER_ALL_PLAYERS) {
		gSession.visiblePlayer = _firstAttachedPlayer();
	}
	if (!_isAttachedPlayer(gSession.audioPlayer)) {
		gSession.audioPlayer = gSession.visiblePlayer == RENDER_ALL_PLAYERS ? _firstAttachedPlayer() : gSession.visiblePlayer;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (_isAttachedPlayer(i)) {
			gSession.players[i].user.sleeping = false;
		}
	}
	/* the ring's geometry changed, but the room's frames keep counting (as mgba_dual's did) */
	const uint32_t frame = gRollback.logicalFrame;
	_rollbackResetRing();
	gRollback.logicalFrame = frame;
	return RECORE_OK;
}

/* The seats still in the session, one bit per seat */
RECORE_API uint32_t recore_ext_link_attached(void) {
	return gOpen && gSession.loaded ? _attachedMask() : 0;
}

/* A seat's bus read (RetroAchievements, link-battle detection); 0 for a missing seat or width */
RECORE_API uint32_t recore_ext_link_read_memory(uint32_t seat, uint32_t address, uint32_t width) {
	if (!gOpen || !gSession.loaded || seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return 0;
	}
	struct mCore* core = gSession.players[seat].core;
	switch (width) {
	case 1:
		return core->rawRead8 ? core->rawRead8(core, address, -1) & 0xFFU : 0;
	case 2:
		return core->rawRead16 ? core->rawRead16(core, address, -1) & 0xFFFFU : 0;
	case 4:
		return core->rawRead32 ? core->rawRead32(core, address, -1) : 0;
	default:
		return 0;
	}
}

/* Classic lockstep's room reset (mgba_demo_reset): every seat's console restarts with the room's
 * RTC epoch; the logical frame keeps counting and the ring is released. */
RECORE_API int recore_ext_link_reset(void) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	for (int i = 0; i < _activePlayerCount(); ++i) {
		if (!_isAttachedPlayer(i)) {
			continue;
		}
		gSession.players[i].user.sleeping = false;
		_applyRtcEpoch(&gSession.players[i]);
		gSession.players[i].core->reset(gSession.players[i].core);
	}
	if (_isGbSession()) {
		_gbResetLedger();
	}
	_rollbackResetRing();
	recore_audio_reset();
	recore_ra_on_reset();
	return RECORE_OK;
}

/* Whose audio the session produces (a spectator choosing a seat); the local seat by default */
RECORE_API int recore_ext_link_audio_seat(uint32_t seat) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	if (seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return RECORE_E_ARGUMENT;
	}
	gSession.audioPlayer = (int) seat;
	recore_audio_reset();
	_refreshAudioRate();
	return RECORE_OK;
}

RECORE_API uint32_t recore_ext_link_audio_seat_get(void) {
	return gOpen && gSession.loaded ? (uint32_t) _audioPlayer() : 0;
}

/* One seat's console state hash (where a desync started); the whole-link hash is the authority */
RECORE_API uint32_t recore_ext_link_seat_hash(uint32_t seat, uint32_t seed) {
	if (!gOpen || !gSession.loaded || seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return 0;
	}
	struct mCore* core = gSession.players[seat].core;
	const size_t size = core->stateSize(core);
	if (!size || size > UINT32_MAX) {
		return 0;
	}
	if (gStateScratchSize < size) {
		uint8_t* scratch = realloc(gStateScratch, size);
		if (!scratch) {
			return 0;
		}
		gStateScratch = scratch;
		gStateScratchSize = (uint32_t) size;
	}
	memset(gStateScratch, 0, size);
	if (!core->saveState(core, gStateScratch)) {
		return 0;
	}
	return _rollbackFastHash32(gStateScratch, size, seed);
}

static void _drainLocalAudio(void) {
	const int player = _audioPlayer();
	if (!_isAttachedPlayer(player)) {
		return;
	}
	struct mAudioBuffer* buffer = gSession.players[player].core->getAudioBuffer(gSession.players[player].core);
	if (!buffer) {
		return;
	}
	for (;;) {
		size_t frames = mAudioBufferRead(buffer, gAudioScratch, AUDIO_READ_MAX_SAMPLES);
		if (!frames) {
			break;
		}
		recore_audio_push_frames(gAudioScratch, frames);
	}
}

RECORE_API int recore_ext_link_run(uint32_t flags) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	gRollback.outputFlags = ((flags & RECORE_LINK_RUN_VIDEO) ? REBIT_ROLLBACK_OUTPUT_VIDEO : 0u)
		| ((flags & RECORE_LINK_RUN_AUDIO) ? REBIT_ROLLBACK_OUTPUT_AUDIO : 0u);
	gRollback.replay = (flags & RECORE_LINK_RUN_REPLAY) ? 1u : 0u;
	if (!_runLogicalFrame()) {
		return RECORE_E_CORE;
	}
	if (flags & RECORE_LINK_RUN_AUDIO) {
		_drainLocalAudio();
	}
	_refreshAudioRate();
	/* achievements evaluate the frames the player sees, never a rollback replay */
	if ((flags & RECORE_LINK_RUN_ACHIEVEMENTS) && !(flags & RECORE_LINK_RUN_REPLAY)) {
		recore_ra_do_frame();
	}
	if (flags & RECORE_LINK_RUN_VIDEO) {
		for (int i = 0; i < _activePlayerCount(); ++i) {
			if (_renderSeat(i)) {
				gFrames[i].serial += 1u;
				gFrames[i].frame = gRollback.logicalFrame;
			}
		}
	}
	return RECORE_OK;
}

RECORE_API uint32_t recore_ext_link_logical_frame(void) {
	return gOpen && gSession.loaded ? gRollback.logicalFrame : RECORE_LINK_FRAME_NONE;
}

RECORE_API recore_frame_info *recore_ext_link_frame(uint32_t seat) {
	if (!gOpen || !gSession.loaded || seat >= gPlayers) {
		return NULL;
	}
	return &gFrames[seat];
}

RECORE_API uint32_t recore_ext_link_state_size(void) {
	if (!gOpen || !gSession.loaded) {
		return 0;
	}
	uint32_t coreSize = 0;
	uint32_t driverSize = 0;
	uint32_t capacities[DEMO_MAX_PLAYERS];
	uint32_t total = 0;
	return _rollbackStateGeometry(&coreSize, &driverSize, capacities, &total) ? total : 0u;
}

RECORE_API uint32_t recore_ext_link_state_save(void *out, uint32_t size) {
	const uint32_t total = recore_ext_link_state_size();
	if (!total || !out || size < total) {
		return 0;
	}
	uint8_t *data = out;
	if (!_rollbackWriteSnapshot(data, total, gRollback.logicalFrame)) {
		return 0;
	}
	_rollbackFinalizeSnapshotHashes(data, _rollbackHeader(data));
	return total;
}

RECORE_API int recore_ext_link_state_load(const void *in, uint32_t size, uint32_t frame) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	if (_isGbSession()) {
		return RECORE_E_UNSUPPORTED; /* GB rooms have no whole-link snapshots */
	}
	if (!in || (gRollback.data && size != gRollback.stateSize)) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SNAPSHOT);
		return RECORE_E_ARGUMENT;
	}
	if (!_rollbackLoadSnapshot(in, size, frame, true)) {
		return RECORE_E_CORE;
	}
	if (gRollback.data) {
		/* build 13's import: the snapshot becomes slot 0, the other slots are emptied */
		uint8_t* slot = _rollbackSlot(0);
		memmove(slot, in, size);
		for (uint32_t i = 0; i < gRollback.slotCount; ++i) {
			gRollback.frameTags[i] = REBIT_ROLLBACK_FRAME_INVALID;
		}
		gRollback.frameTags[0] = frame;
	}
	_rollbackSetError(REBIT_ROLLBACK_OK);
	return RECORE_OK;
}

RECORE_API uint64_t recore_ext_link_state_hash(uint64_t seed) {
	const uint32_t total = recore_ext_link_state_size();
	if (!total) {
		return 0;
	}
	if (gStateScratchSize != total) {
		uint8_t* scratch = realloc(gStateScratch, total);
		if (!scratch) {
			_rollbackSetError(REBIT_ROLLBACK_ALLOCATION_FAILED);
			return 0;
		}
		gStateScratch = scratch;
		gStateScratchSize = total;
	}
	if (!_rollbackWriteSnapshot(gStateScratch, total, gRollback.logicalFrame)) {
		return 0;
	}
	return _rollbackCanonicalHash(gStateScratch, _rollbackConstHeader(gStateScratch), (uint32_t) seed);
}

RECORE_API int recore_ext_link_slots_configure(uint32_t count) {
	if (!gOpen || !gSession.loaded) {
		return RECORE_E_STATE;
	}
	if (_isGbSession()) {
		return RECORE_E_UNSUPPORTED; /* GB rooms have no whole-link snapshots */
	}
	if (count == 0) {
		/* releases the ring; the logical frame and output state stay */
		free(gRollback.data);
		gRollback.data = NULL;
		gRollback.stateSize = 0;
		gRollback.slotCount = 0;
		for (uint32_t i = 0; i < REBIT_ROLLBACK_MAX_SLOTS; ++i) {
			gRollback.frameTags[i] = REBIT_ROLLBACK_FRAME_INVALID;
		}
		return RECORE_OK;
	}
	if (gRollback.data) {
		// Ring geometry is part of the running session identity. Callers must
		// explicitly release the ring before negotiating a different one.
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SLOT_COUNT);
		return RECORE_E_STATE;
	}
	if (count < REBIT_ROLLBACK_MIN_SLOTS || count > REBIT_ROLLBACK_MAX_SLOTS) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SLOT_COUNT);
		return RECORE_E_ARGUMENT;
	}
	uint32_t coreSize = 0;
	uint32_t driverSize = 0;
	uint32_t savedataCapacities[DEMO_MAX_PLAYERS];
	uint32_t stateSize = 0;
	if (!_rollbackStateGeometry(&coreSize, &driverSize, savedataCapacities, &stateSize)) {
		return RECORE_E_CORE;
	}
	const uint64_t ringBytes = (uint64_t) stateSize * count;
	if (ringBytes > REBIT_ROLLBACK_MAX_RING_BYTES || ringBytes > SIZE_MAX) {
		_rollbackSetError(REBIT_ROLLBACK_INVALID_SLOT_COUNT);
		return RECORE_E_ARGUMENT;
	}
	gRollback.data = calloc(1, (size_t) ringBytes);
	if (!gRollback.data) {
		_rollbackSetError(REBIT_ROLLBACK_ALLOCATION_FAILED);
		return RECORE_E_MEMORY;
	}
	gRollback.stateSize = stateSize;
	gRollback.slotCount = count;
	for (uint32_t i = 0; i < REBIT_ROLLBACK_MAX_SLOTS; ++i) {
		gRollback.frameTags[i] = REBIT_ROLLBACK_FRAME_INVALID;
	}
	_rollbackSetError(REBIT_ROLLBACK_OK);
	return RECORE_OK;
}

RECORE_API int recore_ext_link_slot_save(uint32_t slot) {
	if (!gOpen || !gSession.loaded || !gRollback.data) {
		return RECORE_E_STATE;
	}
	uint8_t* data = _rollbackSlot(slot);
	if (!data) {
		return RECORE_E_ARGUMENT;
	}
	if (!_rollbackWriteSnapshot(data, gRollback.stateSize, gRollback.logicalFrame)) {
		gRollback.frameTags[slot] = REBIT_ROLLBACK_FRAME_INVALID;
		return RECORE_E_CORE;
	}
	gRollback.frameTags[slot] = gRollback.logicalFrame;
	return RECORE_OK;
}

RECORE_API int recore_ext_link_slot_load(uint32_t slot) {
	if (!gOpen || !gSession.loaded || !gRollback.data) {
		return RECORE_E_STATE;
	}
	uint8_t* data = _rollbackSlot(slot);
	if (!data) {
		return RECORE_E_ARGUMENT;
	}
	if (gRollback.frameTags[slot] == REBIT_ROLLBACK_FRAME_INVALID) {
		_rollbackSetError(REBIT_ROLLBACK_STATE_UNAVAILABLE);
		return RECORE_E_STATE;
	}
	const struct RebitRollbackSnapshotHeader* header = _rollbackConstHeader(data);
	if (!_rollbackLoadSnapshot(data, gRollback.stateSize, gRollback.frameTags[slot], _rollbackSnapshotHashesReady(header))) {
		return RECORE_E_CORE;
	}
	return RECORE_OK;
}

RECORE_API uint64_t recore_ext_link_slot_hash(uint32_t slot, uint64_t seed) {
	if (!gOpen || !gSession.loaded) {
		return 0;
	}
	uint8_t* data = _rollbackSlot(slot);
	if (!data || gRollback.frameTags[slot] == REBIT_ROLLBACK_FRAME_INVALID) {
		_rollbackSetError(REBIT_ROLLBACK_STATE_UNAVAILABLE);
		return 0;
	}
	struct RebitRollbackSnapshotHeader* header = _rollbackHeader(data);
	_rollbackSetError(REBIT_ROLLBACK_OK);
	if ((uint32_t) seed == 0) {
		_rollbackFinalizeSnapshotHashes(data, header);
		return header->canonicalHash;
	}
	return _rollbackCanonicalHash(data, header, (uint32_t) seed);
}

RECORE_API void *recore_ext_link_slot_data(uint32_t slot) {
	if (!gOpen || !gSession.loaded) {
		return NULL;
	}
	uint8_t* data = _rollbackSlot(slot);
	if (!data || gRollback.frameTags[slot] == REBIT_ROLLBACK_FRAME_INVALID) {
		_rollbackSetError(REBIT_ROLLBACK_STATE_UNAVAILABLE);
		return NULL;
	}
	_rollbackFinalizeSnapshotHashes(data, _rollbackHeader(data));
	_rollbackSetError(REBIT_ROLLBACK_OK);
	return data;
}

RECORE_API uint32_t recore_ext_link_slot_frame(uint32_t slot) {
	if (!gOpen || slot >= gRollback.slotCount) {
		return RECORE_LINK_FRAME_NONE;
	}
	return gRollback.frameTags[slot];
}

RECORE_API uint32_t recore_ext_link_save_size(uint32_t seat) {
	if (!gOpen || !gSession.loaded || seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return 0;
	}
	if (_isGbSession()) {
		/* the battery RAM and, after it, a cartridge clock's state (mGBA's savedataClone layout) */
		const struct GB* gb = (const struct GB*) gSession.players[seat].core->board;
		size_t size = gb->sramSize;
		if (gb->sramVf) {
			const size_t vfSize = (size_t) gb->sramVf->size(gb->sramVf);
			if (vfSize > size) {
				size = vfSize;
			}
		}
		return (uint32_t) size;
	}
	const struct GBA* gba = (const struct GBA*) gSession.players[seat].core->board;
	return (uint32_t) GBASavedataSize(&gba->memory.savedata);
}

RECORE_API void *recore_ext_link_save_data(uint32_t seat) {
	if (!gOpen || !gSession.loaded || seat >= gPlayers || !_isAttachedPlayer((int) seat)) {
		return NULL;
	}
	struct mCore* core = gSession.players[seat].core;
	_clearExportedSave();
	void* save = NULL;
	size_t size = core->savedataClone(core, &save);
	if (!save || !size) {
		free(save);
		return NULL;
	}
	gSession.exportedSave = save;
	gSession.exportedSaveSize = size;
	return save;
}

RECORE_API uint32_t recore_ext_link_last_error(void) {
	return gRollback.lastError;
}

RECORE_API uint32_t recore_ext_link_last_error_detail(void) {
	return gRollback.lastErrorDetail;
}

RECORE_API uint32_t recore_ext_link_sio_transfers(void) {
	return gOpen && gSession.coordinatorReady ? (uint32_t) GBASIOLockstepCoordinatorTransferCount(&gSession.coordinator) : 0u;
}

RECORE_API uint32_t recore_ext_link_slices(void) {
	return gRollback.lastSliceCount;
}

#else /* artifacts without the extension */

bool recore_ext_link_active(void) {
	return false;
}

uint64_t recore_ext_link_capabilities(void) {
	return 0;
}

void recore_ext_link_info(recore_json *json) {
	(void) json;
}

RECORE_API const char *recore_ext_link_version(void) {
	return "";
}

RECORE_API int recore_ext_link_open(uint32_t players, uint32_t local_seat) {
	(void) players;
	(void) local_seat;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_load(uint32_t seat, void *rom, uint32_t rom_size, const void *sram, uint32_t sram_size) {
	(void) seat;
	(void) rom_size;
	(void) sram;
	(void) sram_size;
	recore_free(rom);
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_close(void) {
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_set_rtc_epoch(uint64_t epoch_ms) {
	(void) epoch_ms;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_render_mask(uint32_t mask) {
	(void) mask;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_input(uint32_t seat, uint32_t frame, uint32_t held) {
	(void) seat;
	(void) frame;
	(void) held;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_run(uint32_t flags) {
	(void) flags;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint32_t recore_ext_link_logical_frame(void) {
	return RECORE_LINK_FRAME_NONE;
}

RECORE_API recore_frame_info *recore_ext_link_frame(uint32_t seat) {
	(void) seat;
	return NULL;
}

RECORE_API uint32_t recore_ext_link_state_size(void) {
	return 0;
}

RECORE_API uint32_t recore_ext_link_state_save(void *out, uint32_t size) {
	(void) out;
	(void) size;
	return 0;
}

RECORE_API int recore_ext_link_state_load(const void *in, uint32_t size, uint32_t frame) {
	(void) in;
	(void) size;
	(void) frame;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint64_t recore_ext_link_state_hash(uint64_t seed) {
	(void) seed;
	return 0;
}

RECORE_API int recore_ext_link_slots_configure(uint32_t count) {
	(void) count;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_slot_save(uint32_t slot) {
	(void) slot;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_ext_link_slot_load(uint32_t slot) {
	(void) slot;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint64_t recore_ext_link_slot_hash(uint32_t slot, uint64_t seed) {
	(void) slot;
	(void) seed;
	return 0;
}

RECORE_API void *recore_ext_link_slot_data(uint32_t slot) {
	(void) slot;
	return NULL;
}

RECORE_API uint32_t recore_ext_link_slot_frame(uint32_t slot) {
	(void) slot;
	return RECORE_LINK_FRAME_NONE;
}

RECORE_API uint32_t recore_ext_link_save_size(uint32_t seat) {
	(void) seat;
	return 0;
}

RECORE_API void *recore_ext_link_save_data(uint32_t seat) {
	(void) seat;
	return NULL;
}

RECORE_API uint32_t recore_ext_link_last_error(void) {
	return RECORE_LINK_ERROR_UNSUPPORTED;
}

RECORE_API uint32_t recore_ext_link_last_error_detail(void) {
	return 0;
}

RECORE_API uint32_t recore_ext_link_sio_transfers(void) {
	return 0;
}

RECORE_API uint32_t recore_ext_link_slices(void) {
	return 0;
}

RECORE_API int recore_ext_link_detach(uint32_t seat) {
	(void) seat;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint32_t recore_ext_link_attached(void) {
	return 0;
}

RECORE_API uint32_t recore_ext_link_read_memory(uint32_t seat, uint32_t address, uint32_t width) {
	(void) seat;
	(void) address;
	(void) width;
	return 0;
}

RECORE_API int recore_ext_link_reset(void) {
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint32_t recore_ext_link_seat_hash(uint32_t seat, uint32_t seed) {
	(void) seat;
	(void) seed;
	return 0;
}

RECORE_API int recore_ext_link_audio_seat(uint32_t seat) {
	(void) seat;
	return RECORE_E_UNSUPPORTED;
}

RECORE_API uint32_t recore_ext_link_audio_seat_get(void) {
	return 0;
}

#endif
