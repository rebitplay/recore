/*
 * The `mic` extension: microphone PCM from the host to the emulator core.
 *
 * libretro's own microphone interface is newer than the cores Rebit ships, so the recipe names the
 * emulator core's microphone entry points instead:
 *   RECORE_MIC_PUSH(const int16_t *pcm, int frames)   queue mono S16 PCM
 *   RECORE_MIC_SET_ACTIVE(int active)                  start or stop (stopping drops the queue)
 *   RECORE_MIC_SAMPLE_RATE                             the rate the core expects
 * Artifacts built without them answer RECORE_E_UNSUPPORTED.
 */
#include <limits.h>

#include "recore_internal.h"

#ifdef RECORE_MIC_PUSH
void RECORE_MIC_PUSH(const int16_t *pcm, int frames);
void RECORE_MIC_SET_ACTIVE(int active);
#endif

uint32_t recore_ext_mic_sample_rate(void) {
#if defined(RECORE_MIC_PUSH) && defined(RECORE_MIC_SAMPLE_RATE)
    return RECORE_MIC_SAMPLE_RATE;
#else
    return 0;
#endif
}

RECORE_API int recore_ext_mic_push(const int16_t *pcm, uint32_t frames) {
#ifdef RECORE_MIC_PUSH
    if (!R.initialized) {
        return RECORE_E_STATE;
    }
    if (!pcm || frames > (uint32_t)INT_MAX) {
        return RECORE_E_ARGUMENT;
    }
    if (frames > 0) {
        RECORE_MIC_PUSH(pcm, (int)frames);
    }
    return RECORE_OK;
#else
    (void)pcm;
    (void)frames;
    return RECORE_E_UNSUPPORTED;
#endif
}

RECORE_API int recore_ext_mic_set_active(uint32_t active) {
#ifdef RECORE_MIC_PUSH
    if (!R.initialized) {
        return RECORE_E_STATE;
    }
    RECORE_MIC_SET_ACTIVE(active ? 1 : 0);
    return RECORE_OK;
#else
    (void)active;
    return RECORE_E_UNSUPPORTED;
#endif
}
