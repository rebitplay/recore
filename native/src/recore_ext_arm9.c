/*
 * The `arm9` extension: the host calls the running game's own ARM9 functions (The World on DS).
 *
 * The recipe names the emulator core's entry points (melonDS 1.x: rebit/recore/arm9_call.cpp):
 *   RECORE_ARM9_IDLE()                                 1 while the ARM9 waits for an interrupt
 *   RECORE_ARM9_CALL(func, args, count, stack, result) run func(args) to its return, between frames
 *   RECORE_ARM9_WRITTEN(address, length)               the host wrote code there: drop compiled code
 * No game knowledge: what to call, with what and on which stack is the host's. Artifacts built without
 * them answer RECORE_E_UNSUPPORTED.
 */
#include "recore_internal.h"

#ifdef RECORE_ARM9_CALL
int RECORE_ARM9_IDLE(void);
int RECORE_ARM9_CALL(uint32_t func, const uint32_t *args, uint32_t count, uint32_t stack_top, uint32_t *result);
void RECORE_ARM9_WRITTEN(uint32_t address, uint32_t length);
#endif

uint64_t recore_ext_arm9_capabilities(void) {
#ifdef RECORE_ARM9_CALL
    return RECORE_CAP_EXT_ARM9;
#else
    return 0;
#endif
}

RECORE_API int recore_ext_arm9_idle(void) {
#ifdef RECORE_ARM9_CALL
    return R.loaded && RECORE_ARM9_IDLE() ? 1 : 0;
#else
    return 0;
#endif
}

RECORE_API int recore_ext_arm9_call(uint32_t func, const uint32_t *args, uint32_t count, uint32_t stack_top, uint32_t *result) {
#ifdef RECORE_ARM9_CALL
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (count > RECORE_ARM9_MAX_ARGS || (count && !args) || !result) {
        return RECORE_E_ARGUMENT;
    }
    *result = 0;
    switch (RECORE_ARM9_CALL(func, args, count, stack_top, result)) {
    case 0:
        return RECORE_OK;
    case 1:
        return RECORE_ARM9_NOT_IDLE;
    case 2:
        return RECORE_E_ARGUMENT;
    case 3:
        return RECORE_ARM9_HALTED;
    case 4:
        return RECORE_ARM9_TIMEOUT;
    default:
        return RECORE_E_STATE;
    }
#else
    (void)func;
    (void)args;
    (void)count;
    (void)stack_top;
    (void)result;
    return RECORE_E_UNSUPPORTED;
#endif
}

RECORE_API int recore_ext_arm9_code_written(uint32_t address, uint32_t length) {
#ifdef RECORE_ARM9_CALL
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    RECORE_ARM9_WRITTEN(address, length);
    return RECORE_OK;
#else
    (void)address;
    (void)length;
    return RECORE_E_UNSUPPORTED;
#endif
}
