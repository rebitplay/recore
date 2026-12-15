/* Lifecycle: init, load, run one frame, reset, unload, deinit; capabilities and cheats. */
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "recore_internal.h"

recore_context R;

void recore_log(enum retro_log_level level, const char *format, ...) {
    char message[RECORE_EVENT_TEXT_MAX];
    va_list args;
    va_start(args, format);
    vsnprintf(message, sizeof(message), format, args);
    va_end(args);
    recore_event_push(RECORE_EVENT_LOG, (int32_t)level, 0, 0, message);
}

static void recore_make_directory(const char *path) {
    /* an existing directory is fine; anything else surfaces when the core opens a file */
    mkdir(path, 0777);
}

static void recore_split_path(const char *path) {
    recore_copy_string(R.content_path, sizeof(R.content_path), path);
    const char *slash = strrchr(path, '/');
    const char *base = slash ? slash + 1 : path;
    if (slash) {
        size_t length = (size_t)(slash - path);
        if (length >= sizeof(R.content_dir)) {
            length = sizeof(R.content_dir) - 1u;
        }
        memcpy(R.content_dir, path, length);
        R.content_dir[length] = '\0';
        if (length == 0) {
            recore_copy_string(R.content_dir, sizeof(R.content_dir), "/");
        }
    } else {
        recore_copy_string(R.content_dir, sizeof(R.content_dir), RECORE_DIR_CONTENT);
    }
    const char *dot = strrchr(base, '.');
    size_t name_length = dot ? (size_t)(dot - base) : strlen(base);
    if (name_length >= sizeof(R.content_name)) {
        name_length = sizeof(R.content_name) - 1u;
    }
    memcpy(R.content_name, base, name_length);
    R.content_name[name_length] = '\0';
    recore_copy_string(R.content_ext, sizeof(R.content_ext), dot ? dot + 1 : "");
    for (char *c = R.content_ext; *c; c += 1) {
        *c = (char)tolower((unsigned char)*c);
    }
}

static void recore_free_content(void) {
    free(R.content_data);
    R.content_data = NULL;
    R.content_size = 0;
    memset(&R.game_info_ext, 0, sizeof(R.game_info_ext));
    memset(&R.game_info, 0, sizeof(R.game_info));
    R.content_path[0] = '\0';
    R.content_dir[0] = '\0';
    R.content_name[0] = '\0';
    R.content_ext[0] = '\0';
}

/* For cores, during retro_load_game: hands the in-memory content (from malloc) to the core, which then
 * owns and frees it. Recore forgets it, so a core that keeps its own ROM buffer (melonDS's cartridge)
 * needs one copy instead of two: a 512 MB DS ROM needed over 1 GB of Wasm memory and old Android
 * WebViews refused it. Content readers after load (RetroAchievements) see no data, so a core with
 * achievements must not take it. NULL when there is none (need_fullpath content). */
void *recore_core_take_content(uint32_t *size) {
    void *data = R.content_data;
    if (size) {
        *size = data ? R.content_size : 0u;
    }
    R.content_data = NULL;
    R.content_size = 0u;
    R.game_info_ext.data = NULL;
    R.game_info_ext.size = 0u;
    R.game_info_ext.persistent_data = false;
    return data;
}

RECORE_API const char *recore_abi_version(void) {
    return RECORE_ABI_VERSION;
}

RECORE_API uint64_t recore_capabilities(void) {
    uint64_t capabilities = 0;
#ifdef RECORE_ENABLE_RCHEEVOS
    capabilities |= RECORE_CAP_ACHIEVEMENTS;
#endif
#ifdef RECORE_THREADS
    capabilities |= RECORE_CAP_THREADS;
#endif
#ifdef RECORE_HW_RENDER
    capabilities |= RECORE_CAP_HW_RENDER;
#endif
    if (R.loaded && retro_serialize_size() > 0) {
        capabilities |= RECORE_CAP_SERIALIZE;
    }
    if (R.system_info.need_fullpath) {
        capabilities |= RECORE_CAP_NEED_FULLPATH;
    }
    if (R.keyboard_used) {
        capabilities |= RECORE_CAP_KEYBOARD;
    }
    if (R.support_no_game) {
        capabilities |= RECORE_CAP_NO_GAME;
    }
    if (R.rumble_requested) {
        capabilities |= RECORE_CAP_RUMBLE;
    }
    if (R.disk_control_used) {
        capabilities |= RECORE_CAP_DISK_CONTROL;
    }
    if (recore_ext_mic_sample_rate() > 0) {
        capabilities |= RECORE_CAP_EXT_MIC;
    }
    capabilities |= recore_ext_link_capabilities();
    capabilities |= recore_ext_vice_capabilities();
    capabilities |= recore_ext_gen3_link_capabilities();
    capabilities |= recore_ext_arm9_capabilities();
    return capabilities;
}

RECORE_API void *recore_alloc(uint32_t size) {
    return malloc(size ? size : 1u);
}

RECORE_API void recore_free(void *pointer) {
    free(pointer);
}

RECORE_API int recore_init(void) {
    if (R.initialized) {
        return RECORE_OK;
    }
    recore_make_directory(RECORE_DIR_SYSTEM);
    recore_make_directory(RECORE_DIR_SAVES);
    recore_make_directory(RECORE_DIR_CONTENT);
    recore_make_directory(RECORE_DIR_ASSETS);

    recore_video_reset();
    recore_input_reset();
    recore_audio_reset();
    R.run_flags = RECORE_RUN_ALL;
    R.savestate_context = RETRO_SAVESTATE_CONTEXT_NORMAL;
    R.language = RETRO_LANGUAGE_ENGLISH;

    memset(&R.system_info, 0, sizeof(R.system_info));
    retro_get_system_info(&R.system_info);

    retro_set_environment(recore_environment);
    retro_set_video_refresh(recore_video_refresh);
    retro_set_audio_sample(recore_audio_sample);
    retro_set_audio_sample_batch(recore_audio_sample_batch);
    retro_set_input_poll(recore_input_poll);
    retro_set_input_state(recore_input_state);
    retro_init();
    R.initialized = true;
    return RECORE_OK;
}

static int recore_after_load(void) {
    struct retro_system_av_info av;
    memset(&av, 0, sizeof(av));
    retro_get_system_av_info(&av);
    recore_av_from_core(&av, 0);
    R.av.changed = 0;
    recore_input_apply_controllers();
    /* hardware-rendering cores get their render target and context_reset now, before the first
       frame, as RetroArch does when its video driver starts after retro_load_game */
    int hw = recore_hw_after_load();
    if (hw != RECORE_OK) {
        recore_unload();
        return hw;
    }
    R.frame.frame = 0;
    recore_audio_reset();
    recore_state_reset();
#ifdef RECORE_ENABLE_RCHEEVOS
    recore_ra_after_load();
#endif
    return RECORE_OK;
}

RECORE_API int recore_load_game(const char *path, void *data, uint32_t size) {
    if (!path || !path[0]) {
        recore_free(data);
        return RECORE_E_ARGUMENT;
    }
    if (recore_ext_link_active()) {
        /* single player and a link session never share an instance at the same time */
        recore_free(data);
        return RECORE_E_STATE;
    }
    if (!R.initialized && recore_init() != RECORE_OK) {
        recore_free(data);
        return RECORE_E_STATE;
    }
    if (R.loaded) {
        recore_unload();
    }

    recore_split_path(path);
    R.content_data = data;
    R.content_size = data ? size : 0u;

    R.game_info_ext.full_path = R.content_path;
    R.game_info_ext.archive_path = NULL;
    R.game_info_ext.archive_file = NULL;
    R.game_info_ext.dir = R.content_dir;
    R.game_info_ext.name = R.content_name;
    R.game_info_ext.ext = R.content_ext;
    R.game_info_ext.meta = NULL;
    R.game_info_ext.data = R.content_data;
    R.game_info_ext.size = R.content_size;
    R.game_info_ext.file_in_archive = false;
    R.game_info_ext.persistent_data = R.content_data != NULL;

    bool need_fullpath = false;
    bool persistent_data = false;
    recore_content_rules(R.content_ext, &need_fullpath, &persistent_data);

    struct retro_game_info *game = &R.game_info;
    memset(game, 0, sizeof(*game));
    game->path = R.content_path;
    game->data = need_fullpath ? NULL : R.content_data;
    game->size = need_fullpath ? 0u : R.content_size;
    if (!need_fullpath && !R.content_data) {
        recore_free_content();
        return RECORE_E_ARGUMENT;
    }

    if (!retro_load_game(game)) {
        recore_free_content();
        return RECORE_E_CORE;
    }
    R.loaded = true;
    R.no_game = false;
    return recore_after_load();
}

RECORE_API int recore_needs_file(const char *path) {
    if (!path) {
        return 1;
    }
    const char *slash = strrchr(path, '/');
    const char *dot = strrchr(slash ? slash + 1 : path, '.');
    char extension[32];
    recore_copy_string(extension, sizeof(extension), dot ? dot + 1 : "");
    bool need_fullpath = false;
    bool persistent_data = false;
    recore_content_rules(extension, &need_fullpath, &persistent_data);
    return need_fullpath ? 1 : 0;
}

RECORE_API int recore_load_no_game(void) {
    if (recore_ext_link_active()) {
        return RECORE_E_STATE;
    }
    if (!R.initialized && recore_init() != RECORE_OK) {
        return RECORE_E_STATE;
    }
    if (!R.support_no_game) {
        return RECORE_E_UNSUPPORTED;
    }
    if (R.loaded) {
        recore_unload();
    }
    if (!retro_load_game(NULL)) {
        return RECORE_E_CORE;
    }
    R.loaded = true;
    R.no_game = true;
    return recore_after_load();
}

RECORE_API void recore_reset(void) {
    if (!R.loaded) {
        return;
    }
    retro_reset();
    recore_audio_reset();
    recore_state_reset();
#ifdef RECORE_ENABLE_RCHEEVOS
    recore_ra_on_reset();
#endif
}

RECORE_API int recore_run_frame(uint32_t flags) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    R.run_flags = flags;
    recore_input_apply_queued_keys();
    if (R.frame_time_callback) {
        /* emulated time, never wall time, so runs stay deterministic */
        retro_usec_t frame_time = R.frame_time_reference > 0
            ? R.frame_time_reference
            : (retro_usec_t)(1000000.0 / (R.av.fps > 0.0 ? R.av.fps : 60.0));
        R.frame_time_callback(frame_time);
    }
    retro_run();
    R.frame.frame += 1u;
#ifdef RECORE_ENABLE_RCHEEVOS
    if (flags & RECORE_RUN_ACHIEVEMENTS) {
        recore_ra_do_frame();
    }
#endif
    R.run_flags = RECORE_RUN_ALL;
    return RECORE_OK;
}

RECORE_API void recore_unload(void) {
    if (!R.loaded) {
        return;
    }
#ifdef RECORE_ENABLE_RCHEEVOS
    recore_ra_unload();
#endif
    /* as RetroArch: the hardware context goes (context_destroy) before retro_unload_game */
    recore_hw_before_unload();
    /* a Gen 3 Link cable holds this game's board: unplug it first */
    recore_ext_gen3_link_close();
    retro_unload_game();
    R.loaded = false;
    R.no_game = false;
    recore_free_content();
    recore_state_free();
    recore_audio_reset();
    recore_events_clear();
    R.key_queue_count = 0;
    memset(R.key_state, 0, sizeof(R.key_state));
}

RECORE_API void recore_deinit(void) {
    if (recore_ext_link_active()) {
        recore_ext_link_close();
    }
    recore_unload();
    if (R.initialized) {
        retro_deinit();
    }
    recore_options_free();
    recore_info_free();
    recore_video_free();
    recore_audio_free();
    recore_state_free();
    recore_env_reset();
    recore_events_clear();
    recore_hw_free();
    memset(&R, 0, sizeof(R));
}

RECORE_API int recore_is_loaded(void) {
    return R.loaded ? 1 : 0;
}

RECORE_API void recore_set_target_refresh_rate(double hz) {
    R.target_refresh_rate = hz;
}

RECORE_API void recore_set_target_sample_rate(uint32_t rate) {
    R.target_sample_rate = rate;
}

RECORE_API void recore_set_fast_forward_ratio(float ratio) {
    R.fast_forward_ratio = ratio;
}

RECORE_API int recore_cheat_set(uint32_t index, uint32_t enabled, const char *code) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    if (!code || !code[0]) {
        return RECORE_E_ARGUMENT;
    }
    retro_cheat_set(index, enabled != 0u, code);
    return RECORE_OK;
}

RECORE_API int recore_cheat_reset(void) {
    if (!R.loaded) {
        return RECORE_E_STATE;
    }
    retro_cheat_reset();
    return RECORE_OK;
}

RECORE_API void recore_set_username(const char *name) {
    recore_copy_string(R.username, sizeof(R.username), name);
}

RECORE_API void recore_set_language(uint32_t language) {
    R.language = language;
}
