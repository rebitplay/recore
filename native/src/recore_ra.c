/*
 * RetroAchievements through rcheevos' rc_client, against the emulator core's memory maps.
 *
 * rc_client queues HTTP requests here; the host sends them through Rebit's RA proxy and passes
 * the responses back. Login is by token only. Hardcore stays off (see docs/architecture.md §12).
 * Ported from build-cores/src/retro_lockstep/retro_lockstep.c (rl_ra_*).
 */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

#ifdef RECORE_ENABLE_RCHEEVOS
#include "rc_client.h"
#include "rc_consoles.h"
#include "rc_error.h"
#include "rc_libretro.h"

#define RECORE_RA_MAX_REQUESTS 16u
#define RECORE_RA_MAX_EVENTS 16u
#define RECORE_RA_TEXT_MAX 256u

typedef struct recore_ra_request {
    uint32_t id;
    bool active;
    bool dispatched;
    char *url;
    char *post;
    char *content_type;
    rc_client_server_callback_t callback;
    void *callback_data;
} recore_ra_request;

typedef struct recore_ra_event_entry {
    uint32_t type;
    uint32_t achievement_id;
    uint32_t points;
    char title[RECORE_RA_TEXT_MAX];
    char description[RECORE_RA_TEXT_MAX];
    char badge_url[RECORE_RA_TEXT_MAX];
} recore_ra_event_entry;

static rc_client_t *g_client;
static bool g_enabled;
static bool g_encore;
static bool g_logged_in;
static bool g_login_pending;
static bool g_game_loaded;
static bool g_game_load_pending;
static bool g_memory_ready;
static int g_last_result;
static char g_status[RECORE_RA_TEXT_MAX] = "RetroAchievements idle.";
static rc_libretro_memory_regions_t g_memory;
static recore_ra_request g_requests[RECORE_RA_MAX_REQUESTS];
static uint32_t g_next_request_id = 1;
static recore_ra_event_entry g_events[RECORE_RA_MAX_EVENTS];
static uint32_t g_event_read;
static uint32_t g_event_count;
/* A link session (link-mgba) instead of the libretro single-player game: the local seat's
 * cartridge and a bus reader for its console */
static recore_ra_link_reader g_link_reader;
static const uint8_t *g_link_rom;
static uint32_t g_link_rom_size;
static uint32_t g_link_console;

static void recore_ra_set_result(int result, const char *message) {
    g_last_result = result;
    recore_copy_string(g_status, sizeof(g_status), message && message[0] ? message : rc_error_str(result));
}

static void recore_ra_clear_request(recore_ra_request *request) {
    free(request->url);
    free(request->post);
    free(request->content_type);
    memset(request, 0, sizeof(*request));
}

static void recore_ra_clear_requests(void) {
    for (uint32_t i = 0; i < RECORE_RA_MAX_REQUESTS; i += 1u) {
        recore_ra_clear_request(&g_requests[i]);
    }
}

static void recore_ra_clear_events(void) {
    memset(g_events, 0, sizeof(g_events));
    g_event_read = 0;
    g_event_count = 0;
}

static void recore_ra_destroy_memory(void) {
    if (g_memory_ready) {
        rc_libretro_memory_destroy(&g_memory);
    }
    memset(&g_memory, 0, sizeof(g_memory));
    g_memory_ready = false;
}

static void RC_CCONV recore_ra_event_handler(const rc_client_event_t *event, rc_client_t *client) {
    (void)client;
    if (!event) {
        return;
    }
    if (g_event_count == RECORE_RA_MAX_EVENTS) {
        g_event_read = (g_event_read + 1u) % RECORE_RA_MAX_EVENTS;
        g_event_count -= 1u;
    }
    recore_ra_event_entry *entry = &g_events[(g_event_read + g_event_count) % RECORE_RA_MAX_EVENTS];
    memset(entry, 0, sizeof(*entry));
    entry->type = event->type;
    if (event->achievement) {
        entry->achievement_id = event->achievement->id;
        entry->points = event->achievement->points;
        recore_copy_string(entry->title, sizeof(entry->title), event->achievement->title);
        recore_copy_string(entry->description, sizeof(entry->description), event->achievement->description);
        recore_copy_string(entry->badge_url, sizeof(entry->badge_url), event->achievement->badge_url);
    }
    g_event_count += 1u;
}

static void recore_ra_core_memory(uint32_t id, rc_libretro_core_memory_info_t *info) {
    info->data = (uint8_t *)retro_get_memory_data(id);
    info->size = retro_get_memory_size(id);
}

/* rcheevos addresses to the local seat's console: GBA regions (IWRAM, EWRAM, ...) map to bus
 * addresses, as gba-link-rollback-13's bridge does; GB/GBC regions map to their real addresses,
 * which the link reader resolves (banked RAM included) */
static uint32_t recore_ra_read_link(uint32_t address, uint8_t *buffer, uint32_t size) {
    const rc_memory_regions_t *regions = rc_console_memory_regions(g_link_console);
    uint32_t total = 0;
    while (regions && total < size) {
        const uint32_t at = address + total;
        const rc_memory_region_t *region = NULL;
        for (uint32_t i = 0; i < regions->num_regions && !region; i += 1u) {
            if (at >= regions->region[i].start_address && at <= regions->region[i].end_address) {
                region = &regions->region[i];
            }
        }
        if (!region || region->type == RC_MEMORY_TYPE_UNUSED) {
            break;
        }
        uint32_t count = region->end_address - at + 1u;
        if (count > size - total) {
            count = size - total;
        }
        const uint32_t read = g_link_reader(region->real_address + (at - region->start_address), buffer + total, count);
        total += read;
        if (read < count) {
            break;
        }
    }
    return total;
}

static uint32_t RC_CCONV recore_ra_read_memory(uint32_t address, uint8_t *buffer, uint32_t size, rc_client_t *client) {
    (void)client;
    if (!g_memory_ready || !buffer || size == 0) {
        return 0;
    }
    if (g_link_reader) {
        return recore_ra_read_link(address, buffer, size);
    }
    return rc_libretro_memory_read(&g_memory, address, buffer, size);
}

static void recore_ra_fail_now(rc_client_server_callback_t callback, void *callback_data, const char *message) {
    rc_api_server_response_t response;
    memset(&response, 0, sizeof(response));
    response.body = message;
    response.body_length = strlen(message);
    response.http_status_code = RC_API_SERVER_RESPONSE_RETRYABLE_CLIENT_ERROR;
    callback(&response, callback_data);
}

static void RC_CCONV recore_ra_server_call(const rc_api_request_t *request, rc_client_server_callback_t callback,
                                           void *callback_data, rc_client_t *client) {
    (void)client;
    if (!request || !callback) {
        return;
    }
    recore_ra_request *slot = NULL;
    for (uint32_t i = 0; i < RECORE_RA_MAX_REQUESTS && !slot; i += 1u) {
        if (!g_requests[i].active) {
            slot = &g_requests[i];
        }
    }
    if (!slot) {
        recore_ra_fail_now(callback, callback_data, "RetroAchievements request queue is full.");
        return;
    }
    memset(slot, 0, sizeof(*slot));
    slot->id = g_next_request_id++;
    if (g_next_request_id == 0) {
        g_next_request_id = 1;
    }
    slot->url = recore_strdup(request->url);
    slot->post = recore_strdup(request->post_data);
    slot->content_type = recore_strdup(request->content_type);
    slot->callback = callback;
    slot->callback_data = callback_data;
    if (!slot->url || !slot->post || !slot->content_type) {
        recore_ra_clear_request(slot);
        recore_ra_fail_now(callback, callback_data, "RetroAchievements request allocation failed.");
        return;
    }
    slot->active = true;
}

static bool recore_ra_init_memory(void) {
    recore_ra_destroy_memory();
    if (g_link_reader) {
        g_memory_ready = true; /* reads go to the local seat's console */
        return true;
    }
    if (!R.loaded) {
        return false;
    }
    if (!rc_libretro_memory_init(&g_memory, &R.memory_map, recore_ra_core_memory, recore_ra_game_console_id())) {
        recore_ra_set_result(RC_INVALID_STATE, "RetroAchievements could not map emulator memory.");
        return false;
    }
    g_memory_ready = true;
    return true;
}

static bool recore_ra_ensure_client(void) {
    if (g_client) {
        return true;
    }
    g_client = rc_client_create(recore_ra_read_memory, recore_ra_server_call);
    if (!g_client) {
        recore_ra_set_result(RC_OUT_OF_MEMORY, "Could not create RetroAchievements client.");
        return false;
    }
    rc_client_set_hardcore_enabled(g_client, 0);
    rc_client_set_encore_mode_enabled(g_client, g_encore ? 1 : 0);
    rc_client_set_allow_background_memory_reads(g_client, 1);
    rc_client_set_event_handler(g_client, recore_ra_event_handler);
    return true;
}

static void RC_CCONV recore_ra_load_game_callback(int result, const char *error_message, rc_client_t *client, void *userdata) {
    (void)userdata;
    g_game_load_pending = false;
    g_game_loaded = result == RC_OK && client && rc_client_is_game_loaded(client);
    if (g_game_loaded) {
        const rc_client_game_t *game = rc_client_get_game_info(client);
        recore_ra_set_result(result, game && game->title ? game->title : "RetroAchievements game loaded.");
    } else {
        recore_ra_set_result(result, error_message);
    }
}

static void recore_ra_start_load_game(void) {
    if (!g_enabled || !g_logged_in || !(R.loaded || g_link_reader) || g_game_load_pending || g_game_loaded) {
        return;
    }
    if (!recore_ra_ensure_client() || (!g_memory_ready && !recore_ra_init_memory())) {
        return;
    }
    g_game_load_pending = true;
    recore_copy_string(g_status, sizeof(g_status), "RetroAchievements loading game.");
    /* in-memory content is hashed directly; need_fullpath content is hashed from its file */
    if (g_link_reader) {
        rc_client_begin_identify_and_load_game(g_client, g_link_console, NULL, g_link_rom, g_link_rom_size,
                                               recore_ra_load_game_callback, NULL);
        return;
    }
    rc_client_begin_identify_and_load_game(g_client, recore_ra_game_console_id(), R.content_path, (const uint8_t *)R.content_data,
                                           R.content_size, recore_ra_load_game_callback, NULL);
}

void recore_ra_link_begin(const uint8_t *rom, uint32_t size, uint32_t console, recore_ra_link_reader reader) {
    recore_ra_unload();
    g_link_reader = reader;
    g_link_rom = rom;
    g_link_rom_size = size;
    g_link_console = console;
    recore_ra_after_load();
}

void recore_ra_link_end(void) {
    if (!g_link_reader) {
        return;
    }
    recore_ra_unload();
    g_link_reader = NULL;
    g_link_rom = NULL;
    g_link_rom_size = 0;
    g_link_console = 0;
}

static void RC_CCONV recore_ra_login_callback(int result, const char *error_message, rc_client_t *client, void *userdata) {
    (void)client;
    (void)userdata;
    g_login_pending = false;
    g_logged_in = result == RC_OK;
    recore_ra_set_result(result, g_logged_in ? "RetroAchievements login complete." : error_message);
    if (g_logged_in) {
        recore_ra_start_load_game();
    }
}

void recore_ra_after_load(void) {
    g_game_loaded = false;
    g_game_load_pending = false;
    recore_ra_clear_events();
    recore_ra_start_load_game();
}

void recore_ra_unload(void) {
    if (g_client) {
        rc_client_unload_game(g_client);
    }
    g_game_loaded = false;
    g_game_load_pending = false;
    recore_ra_destroy_memory();
    recore_ra_clear_requests();
    recore_ra_clear_events();
}

void recore_ra_on_reset(void) {
    if (g_client && g_game_loaded) {
        rc_client_reset(g_client);
    }
}

void recore_ra_do_frame(void) {
    if (g_enabled && g_logged_in && g_game_loaded && g_memory_ready && g_client && rc_client_is_processing_required(g_client)) {
        rc_client_do_frame(g_client);
    }
}

static recore_ra_request *recore_ra_find(uint32_t id) {
    for (uint32_t i = 0; id && i < RECORE_RA_MAX_REQUESTS; i += 1u) {
        if (g_requests[i].active && g_requests[i].id == id) {
            return &g_requests[i];
        }
    }
    return NULL;
}

static const recore_ra_event_entry *recore_ra_peek(void) {
    return g_event_count ? &g_events[g_event_read] : NULL;
}

RECORE_API int recore_ra_set_enabled(int enabled) {
    g_enabled = enabled != 0;
    if (!g_enabled) {
        recore_ra_unload();
        recore_copy_string(g_status, sizeof(g_status), "RetroAchievements disabled.");
        return RECORE_OK;
    }
    if (!recore_ra_ensure_client()) {
        g_enabled = false;
        return RECORE_E_MEMORY;
    }
    recore_ra_start_load_game();
    return RECORE_OK;
}

RECORE_API int recore_ra_set_encore(int enabled) {
    g_encore = enabled != 0;
    if (g_client) {
        rc_client_set_encore_mode_enabled(g_client, g_encore ? 1 : 0);
    }
    return RECORE_OK;
}

RECORE_API int recore_ra_login_token(const char *username, const char *token) {
    if (!username || !username[0] || !token || !token[0]) {
        recore_ra_set_result(RC_INVALID_STATE, "RetroAchievements username or token missing.");
        return RECORE_E_ARGUMENT;
    }
    if (!recore_ra_ensure_client()) {
        return RECORE_E_MEMORY;
    }
    if (g_logged_in) {
        rc_client_logout(g_client);
        g_logged_in = false;
    }
    recore_ra_clear_requests();
    g_login_pending = true;
    recore_copy_string(g_status, sizeof(g_status), "RetroAchievements logging in.");
    rc_client_begin_login_with_token(g_client, username, token, recore_ra_login_callback, NULL);
    return RECORE_OK;
}

RECORE_API uint32_t recore_ra_next_request(void) {
    for (uint32_t i = 0; i < RECORE_RA_MAX_REQUESTS; i += 1u) {
        if (g_requests[i].active && !g_requests[i].dispatched) {
            g_requests[i].dispatched = true;
            return g_requests[i].id;
        }
    }
    return 0;
}

RECORE_API const char *recore_ra_request_url(uint32_t id) {
    recore_ra_request *request = recore_ra_find(id);
    return request ? request->url : "";
}

RECORE_API const char *recore_ra_request_post(uint32_t id) {
    recore_ra_request *request = recore_ra_find(id);
    return request ? request->post : "";
}

RECORE_API const char *recore_ra_request_content_type(uint32_t id) {
    recore_ra_request *request = recore_ra_find(id);
    return request ? request->content_type : "";
}

RECORE_API int recore_ra_http_response(uint32_t id, const uint8_t *body, uint32_t size, int status) {
    recore_ra_request *request = recore_ra_find(id);
    if (!request || !request->callback) {
        return RECORE_E_ARGUMENT;
    }
    char *copy = (char *)malloc((size_t)size + 1u);
    if (!copy) {
        return RECORE_E_MEMORY;
    }
    if (body && size) {
        memcpy(copy, body, size);
    }
    copy[size] = '\0';
    rc_api_server_response_t response;
    memset(&response, 0, sizeof(response));
    response.body = copy;
    response.body_length = size;
    response.http_status_code = status;
    rc_client_server_callback_t callback = request->callback;
    void *callback_data = request->callback_data;
    /* cleared first: the callback may queue the next request into this slot */
    recore_ra_clear_request(request);
    callback(&response, callback_data);
    free(copy);
    return RECORE_OK;
}

RECORE_API uint32_t recore_ra_event_type(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->type : 0u;
}

RECORE_API uint32_t recore_ra_event_achievement_id(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->achievement_id : 0u;
}

RECORE_API uint32_t recore_ra_event_points(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->points : 0u;
}

RECORE_API const char *recore_ra_event_title(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->title : "";
}

RECORE_API const char *recore_ra_event_description(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->description : "";
}

RECORE_API const char *recore_ra_event_badge_url(void) {
    const recore_ra_event_entry *event = recore_ra_peek();
    return event ? event->badge_url : "";
}

RECORE_API void recore_ra_event_pop(void) {
    if (g_event_count == 0) {
        return;
    }
    g_event_read = (g_event_read + 1u) % RECORE_RA_MAX_EVENTS;
    g_event_count -= 1u;
}

RECORE_API uint32_t recore_ra_flags(void) {
    return (g_enabled ? 1u : 0u) | (g_logged_in ? 2u : 0u) | (g_login_pending ? 4u : 0u) | (g_game_loaded ? 8u : 0u) |
        (g_game_load_pending ? 16u : 0u);
}

RECORE_API int recore_ra_last_result(void) {
    return g_last_result;
}

RECORE_API const char *recore_ra_status(void) {
    return g_status;
}

RECORE_API uint32_t recore_ra_progress_size(void) {
    return g_client && g_game_loaded ? (uint32_t)rc_client_progress_size(g_client) : 0u;
}

RECORE_API int recore_ra_progress_save(void *out, uint32_t size) {
    if (!g_client || !g_game_loaded || !out) {
        return RECORE_E_STATE;
    }
    return rc_client_serialize_progress_sized(g_client, (uint8_t *)out, size) == RC_OK ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API int recore_ra_progress_load(const void *in, uint32_t size) {
    if (!g_client || !g_game_loaded) {
        return RECORE_E_STATE;
    }
    return rc_client_deserialize_progress_sized(g_client, (const uint8_t *)in, size) == RC_OK ? RECORE_OK : RECORE_E_CORE;
}

#else /* artifacts without RetroAchievements keep the same exports */

void recore_ra_after_load(void) {}
void recore_ra_link_begin(const uint8_t *rom, uint32_t size, uint32_t console, recore_ra_link_reader reader) {
    (void)rom;
    (void)size;
    (void)console;
    (void)reader;
}
void recore_ra_link_end(void) {}
void recore_ra_unload(void) {}
void recore_ra_on_reset(void) {}
void recore_ra_do_frame(void) {}
RECORE_API int recore_ra_set_enabled(int enabled) { (void)enabled; return RECORE_E_UNSUPPORTED; }
RECORE_API int recore_ra_set_encore(int enabled) { (void)enabled; return RECORE_E_UNSUPPORTED; }
RECORE_API int recore_ra_login_token(const char *username, const char *token) { (void)username; (void)token; return RECORE_E_UNSUPPORTED; }
RECORE_API uint32_t recore_ra_next_request(void) { return 0; }
RECORE_API const char *recore_ra_request_url(uint32_t id) { (void)id; return ""; }
RECORE_API const char *recore_ra_request_post(uint32_t id) { (void)id; return ""; }
RECORE_API const char *recore_ra_request_content_type(uint32_t id) { (void)id; return ""; }
RECORE_API int recore_ra_http_response(uint32_t id, const uint8_t *body, uint32_t size, int status) { (void)id; (void)body; (void)size; (void)status; return RECORE_E_UNSUPPORTED; }
RECORE_API uint32_t recore_ra_event_type(void) { return 0; }
RECORE_API uint32_t recore_ra_event_achievement_id(void) { return 0; }
RECORE_API uint32_t recore_ra_event_points(void) { return 0; }
RECORE_API const char *recore_ra_event_title(void) { return ""; }
RECORE_API const char *recore_ra_event_description(void) { return ""; }
RECORE_API const char *recore_ra_event_badge_url(void) { return ""; }
RECORE_API void recore_ra_event_pop(void) {}
RECORE_API uint32_t recore_ra_flags(void) { return 0; }
RECORE_API int recore_ra_last_result(void) { return 0; }
RECORE_API const char *recore_ra_status(void) { return "RetroAchievements is not built into this artifact."; }
RECORE_API uint32_t recore_ra_progress_size(void) { return 0; }
RECORE_API int recore_ra_progress_save(void *out, uint32_t size) { (void)out; (void)size; return RECORE_E_UNSUPPORTED; }
RECORE_API int recore_ra_progress_load(const void *in, uint32_t size) { (void)in; (void)size; return RECORE_E_UNSUPPORTED; }

#endif
