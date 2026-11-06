/*
 * The libretro environment callback. Every call a supported emulator core uses is answered here;
 * anything else returns false, as libretro expects. See docs/architecture.md §4.2.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#include <time.h>
#endif

#include "recore_internal.h"

static const char *g_system_dir = RECORE_DIR_SYSTEM;
static const char *g_save_dir = RECORE_DIR_SAVES;
static const char *g_assets_dir = RECORE_DIR_ASSETS;

static void RETRO_CALLCONV recore_core_log(enum retro_log_level level, const char *format, ...) {
    char message[RECORE_EVENT_TEXT_MAX];
    va_list args;
    va_start(args, format);
    vsnprintf(message, sizeof(message), format, args);
    va_end(args);
    size_t length = strlen(message);
    while (length > 0 && (message[length - 1u] == '\n' || message[length - 1u] == '\r')) {
        message[--length] = '\0';
    }
    recore_event_push(RECORE_EVENT_LOG, (int32_t)level, 0, 0, message);
}

static retro_time_t RETRO_CALLCONV recore_perf_time_usec(void) {
#ifdef __EMSCRIPTEN__
    return (retro_time_t)(emscripten_get_now() * 1000.0);
#else
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (retro_time_t)now.tv_sec * 1000000 + now.tv_nsec / 1000;
#endif
}

static uint64_t RETRO_CALLCONV recore_perf_cpu_features(void) {
    return 0;
}

static retro_perf_tick_t RETRO_CALLCONV recore_perf_counter(void) {
    return (retro_perf_tick_t)recore_perf_time_usec();
}

static void RETRO_CALLCONV recore_perf_noop(struct retro_perf_counter *counter) {
    (void)counter;
}

static void RETRO_CALLCONV recore_perf_log(void) {
}

static bool recore_store_memory_map(const struct retro_memory_map *map) {
    free(R.memory_descriptors);
    R.memory_descriptors = NULL;
    R.memory_map.descriptors = NULL;
    R.memory_map.num_descriptors = 0;
    if (!map || !map->descriptors || map->num_descriptors == 0) {
        return true;
    }
    size_t bytes = (size_t)map->num_descriptors * sizeof(struct retro_memory_descriptor);
    R.memory_descriptors = (struct retro_memory_descriptor *)malloc(bytes);
    if (!R.memory_descriptors) {
        return false;
    }
    memcpy(R.memory_descriptors, map->descriptors, bytes);
    R.memory_map.descriptors = R.memory_descriptors;
    R.memory_map.num_descriptors = map->num_descriptors;
    return true;
}

static void recore_free_content_overrides(void) {
    for (uint32_t i = 0; i < R.content_override_count; i += 1u) {
        free((void *)R.content_overrides[i].extensions);
    }
    free(R.content_overrides);
    R.content_overrides = NULL;
    R.content_override_count = 0;
}

/* Copied, so the rules hold after the core's array goes out of scope. NULL asks for support. */
static bool recore_store_content_overrides(const struct retro_system_content_info_override *overrides) {
    if (!overrides) {
        return true;
    }
    recore_free_content_overrides();
    uint32_t count = 0;
    while (overrides[count].extensions) {
        count += 1u;
    }
    if (count == 0) {
        return true;
    }
    R.content_overrides = (struct retro_system_content_info_override *)calloc(count, sizeof(*R.content_overrides));
    if (!R.content_overrides) {
        return false;
    }
    for (uint32_t i = 0; i < count; i += 1u) {
        R.content_overrides[i].extensions = recore_strdup(overrides[i].extensions);
        R.content_overrides[i].need_fullpath = overrides[i].need_fullpath;
        R.content_overrides[i].persistent_data = overrides[i].persistent_data;
    }
    R.content_override_count = count;
    return true;
}

static bool recore_extension_listed(const char *list, const char *extension) {
    size_t length = strlen(extension);
    for (const char *cursor = list; cursor && *cursor;) {
        const char *end = strchr(cursor, '|');
        size_t item = end ? (size_t)(end - cursor) : strlen(cursor);
        if (item == length && strncasecmp(cursor, extension, length) == 0) {
            return true;
        }
        cursor = end ? end + 1 : NULL;
    }
    return false;
}

void recore_content_rules(const char *extension, bool *need_fullpath, bool *persistent_data) {
    *need_fullpath = R.system_info.need_fullpath;
    *persistent_data = false;
    for (uint32_t i = 0; extension && extension[0] && i < R.content_override_count; i += 1u) {
        if (recore_extension_listed(R.content_overrides[i].extensions, extension)) {
            *need_fullpath = R.content_overrides[i].need_fullpath;
            *persistent_data = R.content_overrides[i].persistent_data;
            return;
        }
    }
}

static bool recore_set_message_ext(const struct retro_message_ext *message) {
    if (!message || !message->msg) {
        return false;
    }
    if (message->target == RETRO_MESSAGE_TARGET_LOG) {
        recore_event_push(RECORE_EVENT_LOG, (int32_t)message->level, 0, 0, message->msg);
    } else {
        recore_event_push(RECORE_EVENT_MESSAGE, (int32_t)message->duration, (int32_t)message->priority, (int32_t)message->level,
                          message->msg);
    }
    return true;
}

bool RETRO_CALLCONV recore_environment(unsigned cmd, void *data) {
    switch (cmd) {
    /* video */
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
        if (!data) {
            return false;
        }
        enum retro_pixel_format format = *(const enum retro_pixel_format *)data;
        if (format != RETRO_PIXEL_FORMAT_0RGB1555 && format != RETRO_PIXEL_FORMAT_RGB565 && format != RETRO_PIXEL_FORMAT_XRGB8888) {
            return false;
        }
        R.pixel_format = format;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_CAN_DUPE:
        if (data) {
            *(bool *)data = true;
        }
        return true;
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
        recore_av_from_core((const struct retro_system_av_info *)data, RECORE_AV_CHANGED_GEOMETRY);
        return data != NULL;
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
        if (!data) {
            return false;
        }
        recore_av_set_geometry((const struct retro_game_geometry *)data);
        R.av.changed |= RECORE_AV_CHANGED_GEOMETRY;
        recore_event_push(RECORE_EVENT_AV_CHANGED, (int32_t)RECORE_AV_CHANGED_GEOMETRY, 0, 0, NULL);
        return true;
    case RETRO_ENVIRONMENT_SET_ROTATION:
        if (!data) {
            return false;
        }
        R.av.rotation = *(const unsigned *)data & 3u;
        R.av.changed |= RECORE_AV_CHANGED_ROTATION;
        recore_event_push(RECORE_EVENT_AV_CHANGED, (int32_t)RECORE_AV_CHANGED_ROTATION, 0, 0, NULL);
        return true;
    case RETRO_ENVIRONMENT_SET_HW_RENDER:
        return recore_hw_set_render((struct retro_hw_render_callback *)data);
    case RETRO_ENVIRONMENT_GET_PREFERRED_HW_RENDER:
        return recore_hw_preferred((unsigned *)data);
    case RETRO_ENVIRONMENT_SET_HW_SHARED_CONTEXT:
        /* there is one context, and the host restores its state around presentation anyway */
        return recore_hw_available();
    case RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE:
        if (data) {
            int value = 0;
            if (R.run_flags & RECORE_RUN_VIDEO) {
                value |= 1;
            }
            if (R.run_flags & RECORE_RUN_AUDIO) {
                value |= 2;
            }
            *(int *)data = value;
        }
        return true;

    /* frontend info */
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
        if (data) {
            ((struct retro_log_callback *)data)->log = recore_core_log;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
        if (data) {
            *(const char **)data = g_system_dir;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
        if (data) {
            *(const char **)data = g_save_dir;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_CORE_ASSETS_DIRECTORY: /* same value as the old GET_CONTENT_DIRECTORY */
        if (data) {
            *(const char **)data = g_assets_dir;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_LANGUAGE:
        if (data) {
            *(unsigned *)data = R.language;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_USERNAME:
        if (data) {
            *(const char **)data = R.username[0] ? R.username : NULL;
        }
        return R.username[0] != '\0';
    case RETRO_ENVIRONMENT_GET_MESSAGE_INTERFACE_VERSION:
        if (data) {
            *(unsigned *)data = 1u;
        }
        return true;
    case RETRO_ENVIRONMENT_SET_MESSAGE: {
        const struct retro_message *message = (const struct retro_message *)data;
        if (!message || !message->msg) {
            return false;
        }
        /* frames at the core's rate → milliseconds */
        double fps = R.av.fps > 0.0 ? R.av.fps : 60.0;
        recore_event_push(RECORE_EVENT_MESSAGE, (int32_t)(message->frames * 1000.0 / fps), 0, RETRO_LOG_INFO, message->msg);
        return true;
    }
    case RETRO_ENVIRONMENT_SET_MESSAGE_EXT:
        return recore_set_message_ext((const struct retro_message_ext *)data);
    case RETRO_ENVIRONMENT_GET_PERF_INTERFACE:
        if (data) {
            struct retro_perf_callback *perf = (struct retro_perf_callback *)data;
            perf->get_time_usec = recore_perf_time_usec;
            perf->get_cpu_features = recore_perf_cpu_features;
            perf->get_perf_counter = recore_perf_counter;
            perf->perf_register = recore_perf_noop;
            perf->perf_start = recore_perf_noop;
            perf->perf_stop = recore_perf_noop;
            perf->perf_log = recore_perf_log;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_FASTFORWARDING:
        if (data) {
            *(bool *)data = (R.run_flags & RECORE_RUN_FAST_FORWARD) != 0u;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_THROTTLE_STATE:
        if (data) {
            struct retro_throttle_state *throttle = (struct retro_throttle_state *)data;
            bool fast = (R.run_flags & RECORE_RUN_FAST_FORWARD) != 0u;
            float ratio = R.fast_forward_ratio > 0.0f ? R.fast_forward_ratio : 2.0f;
            throttle->mode = fast ? RETRO_THROTTLE_FAST_FORWARD : RETRO_THROTTLE_VSYNC;
            throttle->rate = (float)(fast ? R.av.fps * ratio : R.av.fps);
        }
        return true;
    case RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE:
        /* the device rate, so cores like mgba skip their own resampler (the AudioWorklet runs at it) */
        if (data) {
            *(unsigned *)data = R.target_sample_rate ? R.target_sample_rate : 48000u;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_TARGET_REFRESH_RATE:
        if (data) {
            *(float *)data = (float)(R.target_refresh_rate > 0.0 ? R.target_refresh_rate : 60.0);
        }
        return true;
    case RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT:
        if (data) {
            *(int *)data = R.savestate_context;
        }
        return true;
    case RETRO_ENVIRONMENT_GET_INPUT_MAX_USERS:
        if (data) {
            *(unsigned *)data = RECORE_MAX_PORTS;
        }
        return true;

    /* options */
    case RETRO_ENVIRONMENT_GET_VARIABLE:
        return recore_options_get((struct retro_variable *)data);
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
        if (data) {
            *(bool *)data = recore_options_take_update();
        }
        return true;
    case RETRO_ENVIRONMENT_SET_VARIABLES:
        return recore_options_set_v0((const struct retro_variable *)data);
    case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
        if (data) {
            *(unsigned *)data = 2u;
        }
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS:
        return recore_options_set_v1((const struct retro_core_option_definition *)data);
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_INTL: {
        const struct retro_core_options_intl *intl = (const struct retro_core_options_intl *)data;
        return intl && recore_options_set_v1(intl->us);
    }
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2:
        return recore_options_set_v2((const struct retro_core_options_v2 *)data);
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2_INTL: {
        const struct retro_core_options_v2_intl *intl = (const struct retro_core_options_v2_intl *)data;
        return intl && recore_options_set_v2(intl->us);
    }
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY:
        return recore_options_set_visible((const struct retro_core_option_display *)data);
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK: {
        const struct retro_core_options_update_display_callback *callback =
            (const struct retro_core_options_update_display_callback *)data;
        recore_options_set_update_display_callback(callback ? callback->callback : NULL);
        return true;
    }
    case RETRO_ENVIRONMENT_SET_VARIABLE: {
        /* NULL asks whether the frontend supports this call */
        const struct retro_variable *variable = (const struct retro_variable *)data;
        return !variable || recore_options_set_value(variable->key, variable->value);
    }

    /* input */
    case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
        return true;
    case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
        return recore_info_set_input_descriptors((const struct retro_input_descriptor *)data);
    case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
        return recore_info_set_controllers((const struct retro_controller_info *)data);
    case RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK:
        if (!data) {
            return false;
        }
        R.keyboard_callback = ((const struct retro_keyboard_callback *)data)->callback;
        R.keyboard_used = R.keyboard_callback != NULL;
        return true;
    case RETRO_ENVIRONMENT_GET_RUMBLE_INTERFACE:
        if (!data) {
            return false;
        }
        ((struct retro_rumble_interface *)data)->set_rumble_state = recore_rumble_set;
        R.rumble_requested = true;
        return true;
    case RETRO_ENVIRONMENT_GET_LED_INTERFACE:
        if (data) {
            ((struct retro_led_interface *)data)->set_led_state = recore_led_set;
        }
        return true;

    /* content */
    case RETRO_ENVIRONMENT_GET_GAME_INFO_EXT:
        if (!data || !R.game_info_ext.full_path) {
            return false;
        }
        *(const struct retro_game_info_ext **)data = &R.game_info_ext;
        return true;
    case RETRO_ENVIRONMENT_GET_DISK_CONTROL_INTERFACE_VERSION:
        if (data) {
            *(unsigned *)data = 1u;
        }
        return true;
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_INTERFACE:
        return recore_disk_set_interface((const struct retro_disk_control_callback *)data);
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_EXT_INTERFACE:
        return recore_disk_set_ext_interface((const struct retro_disk_control_ext_callback *)data);
    case RETRO_ENVIRONMENT_SET_CONTENT_INFO_OVERRIDE:
        return recore_store_content_overrides((const struct retro_system_content_info_override *)data);
    case RETRO_ENVIRONMENT_SET_SUPPORT_NO_GAME:
        R.support_no_game = data && *(const bool *)data;
        return true;
    case RETRO_ENVIRONMENT_SET_SUPPORT_ACHIEVEMENTS:
        R.support_achievements = data && *(const bool *)data;
        return true;
    case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
        return recore_store_memory_map((const struct retro_memory_map *)data);
    case RETRO_ENVIRONMENT_SET_SERIALIZATION_QUIRKS:
        if (data) {
            R.serialization_quirks = *(const uint64_t *)data;
        }
        return true;
    case RETRO_ENVIRONMENT_SHUTDOWN:
        recore_event_push(RECORE_EVENT_SHUTDOWN, 0, 0, 0, NULL);
        return true;

    /* timing and audio */
    case RETRO_ENVIRONMENT_SET_FRAME_TIME_CALLBACK: {
        const struct retro_frame_time_callback *callback = (const struct retro_frame_time_callback *)data;
        R.frame_time_callback = callback ? callback->callback : NULL;
        R.frame_time_reference = callback ? callback->reference : 0;
        return true;
    }
    case RETRO_ENVIRONMENT_SET_AUDIO_BUFFER_STATUS_CALLBACK: {
        const struct retro_audio_buffer_status_callback *callback = (const struct retro_audio_buffer_status_callback *)data;
        R.audio_status_callback = callback ? callback->callback : NULL;
        return true;
    }
    case RETRO_ENVIRONMENT_SET_MINIMUM_AUDIO_LATENCY:
    case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
    case RETRO_ENVIRONMENT_SET_SUBSYSTEM_INFO:
    case RETRO_ENVIRONMENT_SET_FASTFORWARDING_OVERRIDE:
        return true;

    default:
        return false;
    }
}

void recore_env_reset(void) {
    R.support_no_game = false;
    R.support_achievements = false;
    R.serialization_quirks = 0;
    R.keyboard_used = false;
    R.rumble_requested = false;
    R.frame_time_callback = NULL;
    R.frame_time_reference = 0;
    R.audio_status_callback = NULL;
    free(R.memory_descriptors);
    R.memory_descriptors = NULL;
    R.memory_map.descriptors = NULL;
    R.memory_map.num_descriptors = 0;
    recore_free_content_overrides();
    recore_disk_reset();
}

#ifdef __EMSCRIPTEN__
#include <emscripten/threading.h>

/*
 * libretro-common's retro_timers.h leaves retro_sleep to the frontend under Emscripten, and some
 * emulator cores call it (PUAE's CD and SCSI paths). Like RetroArch's web build without Asyncify, it
 * waits on the spot. Weak, so an emulator core that brings its own keeps it.
 */
__attribute__((weak)) void retro_sleep(unsigned msec) {
    emscripten_thread_sleep((double)msec);
}
#endif
