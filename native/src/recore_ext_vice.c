/*
 * The `vice-trailer` extension: VICE's frontend clock for C64 rooms.
 *
 * VICE's libretro frontend keeps its own microsecond clock, `retro_now`, outside the machine
 * snapshot: it advances a frame's worth on each retro_run and drives autostart timing. A room peer
 * that loads another peer's snapshot must also take that clock, or the two machines part ways at the
 * next timed event. retro_lockstep carried it in a 32-byte state trailer ("RV64": the clock, the
 * frame counter and both held key masks); the room runtime does the same with these two calls.
 * Built only into artifacts whose recipe defines RECORE_EXT_VICE_TRAILER (vice_x64); elsewhere they
 * answer 0 and RECORE_E_UNSUPPORTED.
 */
#include "recore_internal.h"

#ifdef RECORE_EXT_VICE_TRAILER
extern long retro_now;
#endif

uint64_t recore_ext_vice_capabilities(void) {
#ifdef RECORE_EXT_VICE_TRAILER
    return RECORE_CAP_EXT_VICE_TRAILER;
#else
    return 0;
#endif
}

RECORE_API int64_t recore_ext_vice_now(void) {
#ifdef RECORE_EXT_VICE_TRAILER
    return (int64_t)retro_now;
#else
    return 0;
#endif
}

RECORE_API int recore_ext_vice_set_now(int64_t now) {
#ifdef RECORE_EXT_VICE_TRAILER
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    retro_now = (long)now;
    return RECORE_OK;
#else
    (void)now;
    return RECORE_E_UNSUPPORTED;
#endif
}
