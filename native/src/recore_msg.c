/* Output events: logs, messages, rumble, LED, shutdown and AV changes, drained by the host. */
#include <string.h>

#include "recore_internal.h"

static recore_event g_events[RECORE_EVENT_QUEUE];
static uint32_t g_event_read;
static uint32_t g_event_count;

void recore_event_push(uint32_t type, int32_t a, int32_t b, int32_t c, const char *text) {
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
}

void recore_events_clear(void) {
    g_event_read = 0;
    g_event_count = 0;
}

RECORE_API const recore_event *recore_event_next(void) {
    return g_event_count ? &g_events[g_event_read] : NULL;
}

RECORE_API void recore_event_pop(void) {
    if (g_event_count == 0) {
        return;
    }
    g_event_read = (g_event_read + 1u) % RECORE_EVENT_QUEUE;
    g_event_count -= 1u;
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
