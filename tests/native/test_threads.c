/*
 * Native test of a threaded (RECORE_THREADS, worker-mt) build of the Recore layer: an emulator core
 * thread logs while the host drains the event queue, as DOSBox Pure's DOS thread does. Every event
 * arrives whole and in order, and the artifact reports RECORE_CAP_THREADS. Run with
 * tools/test-native.sh (with ThreadSanitizer when the toolchain has it).
 */
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "libretro.h"
#include "recore.h"
#include "recore_internal.h"

#define EVENTS 20000

static int g_failures;
static int g_checks;

#define CHECK(condition)                                                                   \
    do {                                                                                   \
        g_checks += 1;                                                                     \
        if (!(condition)) {                                                                \
            g_failures += 1;                                                               \
            fprintf(stderr, "%s:%d: check failed: %s\n", __FILE__, __LINE__, #condition); \
        }                                                                                  \
    } while (0)

static retro_log_printf_t g_log;
static int g_finished;

static void *core_thread(void *arg) {
    (void)arg;
    for (int i = 0; i < EVENTS; i += 1) {
        g_log(RETRO_LOG_WARN, "dos thread %d\n", i);
    }
    __atomic_store_n(&g_finished, 1, __ATOMIC_SEQ_CST);
    return NULL;
}

static void drain(int *seen, int *last, int *torn, int *out_of_order) {
    for (const recore_event *event; (event = recore_event_next()) != NULL; recore_event_pop()) {
        int value = -1;
        if (event->type != RECORE_EVENT_LOG || event->a != RETRO_LOG_WARN ||
            sscanf(event->text, "dos thread %d", &value) != 1 || strchr(event->text, '\n')) {
            *torn += 1;
            continue;
        }
        if (value <= *last) {
            *out_of_order += 1;
        }
        *last = value;
        *seen += 1;
    }
}

int main(void) {
    CHECK(recore_init() == RECORE_OK);
    CHECK((recore_capabilities() & RECORE_CAP_THREADS) != 0);
    void *content = recore_alloc(16);
    memset(content, 1, 16);
    CHECK(recore_load_game("/content/Threads.STUB", content, 16) == RECORE_OK);
    while (recore_event_next()) {
        recore_event_pop();
    }

    struct retro_log_callback log = {0};
    CHECK(recore_environment(RETRO_ENVIRONMENT_GET_LOG_INTERFACE, &log) && log.log);
    g_log = log.log;

    pthread_t thread;
    CHECK(pthread_create(&thread, NULL, core_thread, NULL) == 0);
    /* drain while the thread logs: the queue keeps the newest events when it overflows, so some are
     * dropped, but each one read is whole and they arrive in order */
    int seen = 0;
    int last = -1;
    int torn = 0;
    int out_of_order = 0;
    while (!__atomic_load_n(&g_finished, __ATOMIC_SEQ_CST)) {
        drain(&seen, &last, &torn, &out_of_order);
    }
    CHECK(pthread_join(thread, NULL) == 0);
    drain(&seen, &last, &torn, &out_of_order);
    CHECK(torn == 0);
    CHECK(out_of_order == 0);
    CHECK(last == EVENTS - 1);
    CHECK(seen > 0);

    recore_unload();
    recore_deinit();
    if (g_failures) {
        fprintf(stderr, "%d of %d checks failed\n", g_failures, g_checks);
        return 1;
    }
    printf("native threads: %d checks passed (%d of %d events drained while logging)\n", g_checks, seen, EVENTS);
    return 0;
}
