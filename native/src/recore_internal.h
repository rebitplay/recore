/* State shared by the native layer's source files. Not part of the ABI. */
#ifndef RECORE_INTERNAL_H
#define RECORE_INTERNAL_H

#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "libretro.h"
#include "recore.h"

/* Newer than the frozen libretro.h: the frontend's output rate, so the core can skip resampling. */
#ifndef RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE
#define RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE (81 | RETRO_ENVIRONMENT_EXPERIMENTAL)
#endif

#ifndef RECORE_RA_CONSOLE_ID
#define RECORE_RA_CONSOLE_ID 0
#endif

#define RECORE_AUDIO_RING_FRAMES 32768u
/* upper bound for cores with very high output rates (see recore_audio.c) */
#define RECORE_AUDIO_RING_MAX_FRAMES (1u << 20)
#define RECORE_AUDIO_READ_MAX_FRAMES 8192u
#define RECORE_MAX_SLOTS 64u
#define RECORE_EVENT_QUEUE 64u
#define RECORE_KEY_WORDS ((RETROK_LAST + 31u) / 32u)
#define RECORE_KEY_QUEUE 64u

#define RECORE_DIR_SYSTEM "/system"
#define RECORE_DIR_SAVES "/saves"
#define RECORE_DIR_CONTENT "/content"
#define RECORE_DIR_ASSETS "/assets"

typedef struct recore_key_queued {
    bool down;
    uint32_t keycode;
    uint32_t character;
    uint16_t modifiers;
    uint32_t flags;
} recore_key_queued;

typedef struct recore_context {
    bool initialized;
    bool loaded;
    bool no_game;

    /* content */
    void *content_data;
    uint32_t content_size;
    char content_path[512];
    char content_dir[512];
    char content_name[256];
    char content_ext[32];
    struct retro_game_info_ext game_info_ext;
    /* What retro_load_game received. Cores may keep the pointer for the whole session
       (melonDS reloads the ROM through it on retro_reset), as RetroArch's lives that long. */
    struct retro_game_info game_info;
    struct retro_system_info system_info;

    /* video */
    enum retro_pixel_format pixel_format;
    uint8_t *frame_buffer;
    size_t frame_capacity;
    recore_frame_info frame;
    recore_av_info av;

    /* input */
    recore_port_input ports[RECORE_MAX_PORTS];
    uint32_t port_devices[RECORE_MAX_PORTS];
    uint32_t key_state[RECORE_KEY_WORDS];
    recore_key_queued key_queue[RECORE_KEY_QUEUE];
    uint32_t key_queue_count;
    retro_keyboard_event_t keyboard_callback;

    /* run */
    uint32_t run_flags;
    double target_refresh_rate;
    unsigned target_sample_rate;
    float fast_forward_ratio;
    retro_frame_time_callback_t frame_time_callback;
    retro_usec_t frame_time_reference;
    retro_audio_buffer_status_callback_t audio_status_callback;
    int savestate_context;

    /* frontend values */
    char username[64];
    unsigned language;

    /* features the core declared */
    bool support_no_game;
    bool support_achievements;
    uint64_t serialization_quirks;
    bool keyboard_used;
    bool disk_control_used;
    bool rumble_requested;
    struct retro_memory_map memory_map;
    struct retro_memory_descriptor *memory_descriptors;
    struct retro_system_content_info_override *content_overrides;
    uint32_t content_override_count;
} recore_context;

extern recore_context R;

/* recore_core.c */
void recore_log(enum retro_log_level level, const char *format, ...);

/* recore_env.c */
bool RETRO_CALLCONV recore_environment(unsigned cmd, void *data);
void recore_env_reset(void);
/* need_fullpath and persistent_data for one content extension, after SET_CONTENT_INFO_OVERRIDE */
void recore_content_rules(const char *extension, bool *need_fullpath, bool *persistent_data);

/* recore_video.c */
void RETRO_CALLCONV recore_video_refresh(const void *data, unsigned width, unsigned height, size_t pitch);
void recore_video_reset(void);
void recore_video_free(void);
void recore_av_from_core(const struct retro_system_av_info *info, uint32_t changed);
void recore_av_set_geometry(const struct retro_game_geometry *geometry);

/* recore_hw.c */
bool recore_hw_set_render(struct retro_hw_render_callback *callback);
bool recore_hw_preferred(unsigned *type);
bool recore_hw_available(void);
int recore_hw_after_load(void);
void recore_hw_before_unload(void);
void recore_hw_fit(uint32_t width, uint32_t height);
void recore_hw_free(void);

/* recore_audio.c */
void RETRO_CALLCONV recore_audio_sample(int16_t left, int16_t right);
size_t RETRO_CALLCONV recore_audio_sample_batch(const int16_t *data, size_t frames);
void recore_audio_reset(void);
void recore_audio_free(void);

/* recore_input.c */
void RETRO_CALLCONV recore_input_poll(void);
int16_t RETRO_CALLCONV recore_input_state(unsigned port, unsigned device, unsigned index, unsigned id);
void recore_input_reset(void);
void recore_input_apply_queued_keys(void);
void recore_input_apply_controllers(void);

/* recore_state.c */
void recore_state_reset(void);
void recore_state_free(void);
uint64_t recore_hash(uint64_t seed, const void *data, size_t size);
uint64_t recore_hash_state(uint64_t seed, const uint8_t *state, size_t size);

/* recore_options.c */
bool recore_options_set_v0(const struct retro_variable *variables);
bool recore_options_set_v1(const struct retro_core_option_definition *definitions);
bool recore_options_set_v2(const struct retro_core_options_v2 *options);
bool recore_options_get(struct retro_variable *variable);
bool recore_options_take_update(void);
bool recore_options_set_visible(const struct retro_core_option_display *display);
void recore_options_set_update_display_callback(retro_core_options_update_display_callback_t callback);
bool recore_options_set_value(const char *key, const char *value);
void recore_options_free(void);

/* recore_msg.c */
void recore_event_push(uint32_t type, int32_t a, int32_t b, int32_t c, const char *text);
void recore_events_clear(void);
bool RETRO_CALLCONV recore_rumble_set(unsigned port, enum retro_rumble_effect effect, uint16_t strength);
void RETRO_CALLCONV recore_led_set(int led, int state);

/* recore_disk.c */
bool recore_disk_set_interface(const struct retro_disk_control_callback *callback);
bool recore_disk_set_ext_interface(const struct retro_disk_control_ext_callback *callback);
void recore_disk_reset(void);

/* recore_info.c */
void recore_info_invalidate(void);
bool recore_info_set_controllers(const struct retro_controller_info *info);
bool recore_info_set_input_descriptors(const struct retro_input_descriptor *descriptors);
void recore_info_free(void);
/* RetroAchievements console id for the loaded content: content rules, extension rules, default */
uint32_t recore_ra_game_console_id(void);

/* recore_ra.c */
void recore_ra_after_load(void);
void recore_ra_unload(void);
void recore_ra_on_reset(void);
void recore_ra_do_frame(void);
/* RetroAchievements for the local seat of a link session (link-mgba): `rom` stays valid until
 * recore_ra_link_end; `console` is the rcheevos console id (GBA 5, GB 4, GBC 6); `reader` reads
 * the local console at an rcheevos region's real address (bytes read). */
typedef uint32_t (*recore_ra_link_reader)(uint32_t address, uint8_t *buffer, uint32_t size);
void recore_ra_link_begin(const uint8_t *rom, uint32_t size, uint32_t console, recore_ra_link_reader reader);
void recore_ra_link_end(void);

/* recore_ext_mic.c: 0 when the artifact has no microphone */
uint32_t recore_ext_mic_sample_rate(void);

/* recore_audio.c: queues stereo frames for the host (extensions that produce audio themselves) */
void recore_audio_push_frames(const int16_t *frames, size_t count);

/* recore_json.c: a growable string with JSON helpers */
typedef struct recore_json {
    char *data;
    size_t length;
    size_t capacity;
    bool failed;
} recore_json;

void recore_json_init(recore_json *json);
void recore_json_free(recore_json *json);
void recore_json_raw(recore_json *json, const char *text);
void recore_json_string(recore_json *json, const char *text);
void recore_json_key(recore_json *json, const char *key);
/* Adds the separator before an array element. */
void recore_json_item(recore_json *json);
void recore_json_uint(recore_json *json, uint64_t value);
void recore_json_int(recore_json *json, int64_t value);
void recore_json_double(recore_json *json, double value);
void recore_json_bool(recore_json *json, bool value);
/* Takes ownership of the text; returns "" (static) if building failed. */
const char *recore_json_finish(recore_json *json, char **owner);

/* recore_ext_link_mgba.c: false / 0 / nothing in artifacts without the extension */
bool recore_ext_link_active(void);
uint64_t recore_ext_link_capabilities(void);
/* the vice-trailer extension's bit, or 0 (recore_ext_vice.c) */
uint64_t recore_ext_vice_capabilities(void);
uint64_t recore_ext_gen3_link_capabilities(void);
uint64_t recore_ext_arm9_capabilities(void);
void recore_ext_link_info(recore_json *json);

/* small helpers */
void recore_copy_string(char *destination, size_t capacity, const char *source);
char *recore_strdup(const char *source);

#endif
