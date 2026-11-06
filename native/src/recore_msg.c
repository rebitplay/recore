/*
 * Output events: logs, messages, rumble, LED, shutdown and AV changes, drained by the host.
 *
 * Threaded artifacts (RECORE_THREADS): emulator cores that run on threads of their own log from
 * them (DOSBox Pure's DOS thread), while the host drains the queue between frames, so the queue is
 * locked and the host reads a copy of the oldest event.
 */
#include <string.h>

#ifdef RECORE_THREADS
#include <pthread.h>
static pthread_mutex_t g_event_lock = PTHREAD_MUTEX_INITIALIZER;
#define EVENTS_LOCK() pthread_mutex_lock(&g_event_lock)
#define EVENTS_UNLOCK() pthread_mutex_unlock(&g_event_lock)
#else
#define EVENTS_LOCK() ((void)0)
#define EVENTS_UNLOCK() ((void)0)
#endif

#include "recore_internal.h"

static recore_event g_events[RECORE_EVENT_QUEUE];
static uint32_t g_event_read;
static uint32_t g_event_count;
#ifdef RECORE_THREADS
static recore_event g_event_current;
#endif

void recore_event_push(uint32_t type, int32_t a, int32_t b, int32_t c, const char *text) {
    EVENTS_LOCK();
    if (g_event_count == RECORE_EVENT_QUEUE) {
        /* full: drop the oldest so the newest state (rumble, LED) always reaches the host */
        g_event_read = (g_event_read + 1u) % RECORE_EVENT_QUEUE;
        g_event_count -= 1u;
    }
    recore_event *event = &g_events[(g_event_read + g_event_count) % RECORE_EVENT_QUEUE];
    memset(event, 0, sizeof(*event));
    event->struct_size = (uint32_t)sizeof(*event);
    event->type = type;
    event->a = a;
    event->b = b;
    event->c = c;
    recore_copy_string(event->text, sizeof(event->text), text);
    g_event_count += 1u;
    EVENTS_UNLOCK();
}

void recore_events_clear(void) {
    EVENTS_LOCK();
    g_event_read = 0;
    g_event_count = 0;
    EVENTS_UNLOCK();
}

RECORE_API const recore_event *recore_event_next(void) {
#ifdef RECORE_THREADS
    /* a copy: another thread may push (and drop the oldest event) while the host reads it */
    const recore_event *next = NULL;
    EVENTS_LOCK();
    if (g_event_count) {
        g_event_current = g_events[g_event_read];
        next = &g_event_current;
    }
    EVENTS_UNLOCK();
    return next;
#else
    return g_event_count ? &g_events[g_event_read] : NULL;
#endif
}

RECORE_API void recore_event_pop(void) {
    EVENTS_LOCK();
    if (g_event_count > 0) {
        g_event_read = (g_event_read + 1u) % RECORE_EVENT_QUEUE;
        g_event_count -= 1u;
    }
    EVENTS_UNLOCK();
}

bool RETRO_CALLCONV recore_rumble_set(unsigned port, enum retro_rumble_effect effect, uint16_t strength) {
    if (port >= RECORE_MAX_PORTS) {
        return false;
    }
    recore_event_push(RECORE_EVENT_RUMBLE, (int32_t)port, (int32_t)effect, (int32_t)strength, NULL);
    return true;
}

void RETRO_CALLCONV recore_led_set(int led, int state) {
    recore_event_push(RECORE_EVENT_LED, led, state, 0, NULL);
}
