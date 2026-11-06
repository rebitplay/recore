/*
 * A tiny libretro core for native tests of the Recore layer. It exercises options v2, RGB565
 * frames with a padded pitch, audio batches, every input device, serialization and events.
 */
#include <stdio.h>
#include <string.h>

#include "libretro.h"

static retro_environment_t environ_cb;
static retro_video_refresh_t video_cb;
static retro_audio_sample_batch_t audio_batch_cb;
static retro_input_state_t input_cb;
static retro_log_printf_t log_cb;

#define STUB_W 4u
#define STUB_H 3u
#define STUB_PITCH 16u /* 8 bytes of pixels + 8 bytes of padding per row */

typedef struct stub_state {
    uint32_t counter;
    int16_t last_buttons;
    int16_t last_analog_x;
    int16_t last_pointer_x;
    int16_t last_mouse_dx;
    int16_t last_key_a;
    char speed[16];
} stub_state;

static stub_state g_state;
static uint16_t g_pixels[STUB_H][STUB_PITCH / 2u];
static bool g_dupe_next;
unsigned stub_last_port_device[8];
int stub_keyboard_events;

static struct retro_core_option_v2_category categories[] = {
    {"video", "Video", "Video settings"},
    {NULL, NULL, NULL},
};

static struct retro_core_option_v2_definition definitions[] = {
    {"stub_speed", "Speed", "Video > Speed", "How fast", NULL, "video",
     {{"slow", "Slow"}, {"normal", NULL}, {"fast", "Fast"}, {NULL, NULL}}, "normal"},
    {"stub_hidden", "Hidden", NULL, NULL, NULL, NULL, {{"a", NULL}, {"b", NULL}, {NULL, NULL}}, "a"},
    {NULL, NULL, NULL, NULL, NULL, NULL, {{NULL, NULL}}, NULL},
};

static struct retro_core_options_v2 options_v2 = {categories, definitions};

static void stub_keyboard(bool down, unsigned keycode, uint32_t character, uint16_t modifiers) {
    (void)down;
    (void)keycode;
    (void)character;
    (void)modifiers;
    stub_keyboard_events += 1;
}

void retro_set_environment(retro_environment_t cb) {
    environ_cb = cb;
    environ_cb(RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2, &options_v2);
    /* .bin is read from the file system; everything else stays in memory */
    static const struct retro_system_content_info_override overrides[] = {{"bin|BIG", true, false}, {NULL, false, false}};
    environ_cb(RETRO_ENVIRONMENT_SET_CONTENT_INFO_OVERRIDE, (void *)overrides);
}
void retro_set_video_refresh(retro_video_refresh_t cb) { video_cb = cb; }
void retro_set_audio_sample(retro_audio_sample_t cb) { (void)cb; }
void retro_set_audio_sample_batch(retro_audio_sample_batch_t cb) { audio_batch_cb = cb; }
void retro_set_input_poll(retro_input_poll_t cb) { (void)cb; }
void retro_set_input_state(retro_input_state_t cb) { input_cb = cb; }

/* disk control like pcsx_rearmed's: a fixed table of images, the ext interface when offered */
#define STUB_DISKS 4u
static char g_disk_paths[STUB_DISKS][64];
static unsigned g_disk_count;
static unsigned g_disk_index;
static bool g_disk_ejected;

static bool stub_disk_set_eject(bool ejected) {
    g_disk_ejected = ejected;
    return true;
}
static bool stub_disk_get_eject(void) { return g_disk_ejected; }
static unsigned stub_disk_get_index(void) { return g_disk_index; }
static bool stub_disk_set_index(unsigned index) {
    if (index > g_disk_count) {
        return false;
    }
    g_disk_index = index;
    return true;
}
static unsigned stub_disk_get_count(void) { return g_disk_count; }
static bool stub_disk_replace(unsigned index, const struct retro_game_info *info) {
    if (index >= STUB_DISKS) {
        return false;
    }
    snprintf(g_disk_paths[index], sizeof(g_disk_paths[index]), "%s", info && info->path ? info->path : "");
    return true;
}
static bool stub_disk_add(void) {
    if (g_disk_count >= STUB_DISKS) {
        return false;
    }
    g_disk_paths[g_disk_count++][0] = '\0';
    return true;
}
static bool stub_disk_label(unsigned index, char *label, size_t length) {
    if (index >= g_disk_count || !g_disk_paths[index][0]) {
        return false;
    }
    const char *slash = strrchr(g_disk_paths[index], '/');
    snprintf(label, length, "%s", slash ? slash + 1 : g_disk_paths[index]);
    return true;
}
const char *stub_disk_path(unsigned index) { return index < STUB_DISKS ? g_disk_paths[index] : ""; }

void retro_init(void) {
    struct retro_log_callback log;
    if (environ_cb(RETRO_ENVIRONMENT_GET_LOG_INTERFACE, &log)) {
        log_cb = log.log;
    }
    static struct retro_disk_control_ext_callback disk = {
        stub_disk_set_eject, stub_disk_get_eject, stub_disk_get_index, stub_disk_set_index, stub_disk_get_count,
        stub_disk_replace, stub_disk_add, NULL, NULL, stub_disk_label,
    };
    unsigned version = 0;
    if (environ_cb(RETRO_ENVIRONMENT_GET_DISK_CONTROL_INTERFACE_VERSION, &version) && version >= 1u) {
        environ_cb(RETRO_ENVIRONMENT_SET_DISK_CONTROL_EXT_INTERFACE, &disk);
    }
    g_disk_count = 2;
    g_disk_index = 0;
    g_disk_ejected = false;
    snprintf(g_disk_paths[0], sizeof(g_disk_paths[0]), "/content/disc-a.bin");
    snprintf(g_disk_paths[1], sizeof(g_disk_paths[1]), "/content/disc-b.bin");
}
void retro_deinit(void) {}
unsigned retro_api_version(void) { return RETRO_API_VERSION; }

void retro_get_system_info(struct retro_system_info *info) {
    memset(info, 0, sizeof(*info));
    info->library_name = "Stub";
    info->library_version = "1.0";
    info->valid_extensions = "stub|bin";
    info->need_fullpath = false;
}

static double g_sample_rate = 44100.0;
static unsigned g_audio_frames = 735u;
#define STUB_AUDIO_MAX 40000u
static int16_t g_audio[2u * STUB_AUDIO_MAX];

void retro_get_system_av_info(struct retro_system_av_info *info) {
    memset(info, 0, sizeof(*info));
    info->geometry.base_width = STUB_W;
    info->geometry.base_height = STUB_H;
    info->geometry.max_width = STUB_W;
    info->geometry.max_height = STUB_H;
    info->geometry.aspect_ratio = 4.0f / 3.0f;
    info->timing.fps = 60.0988;
    info->timing.sample_rate = g_sample_rate;
}

/* Switches the output rate the way a core does at run time (SET_SYSTEM_AV_INFO). */
void stub_set_audio(double sample_rate, unsigned frames_per_run) {
    g_sample_rate = sample_rate;
    g_audio_frames = frames_per_run;
    struct retro_system_av_info info;
    retro_get_system_av_info(&info);
    environ_cb(RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO, &info);
}

void retro_set_controller_port_device(unsigned port, unsigned device) {
    if (port < 8) {
        stub_last_port_device[port] = device;
    }
}

void retro_reset(void) { g_state.counter = 0; }

static void stub_read_option(void) {
    struct retro_variable variable = {"stub_speed", NULL};
    if (environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE, &variable) && variable.value) {
        snprintf(g_state.speed, sizeof(g_state.speed), "%s", variable.value);
    }
}

void retro_run(void) {
    bool updated = false;
    if (environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE, &updated) && updated) {
        stub_read_option();
    }
    g_state.counter += 1u;
    g_state.last_buttons = input_cb(0, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_MASK);
    g_state.last_analog_x = input_cb(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_LEFT, RETRO_DEVICE_ID_ANALOG_X);
    g_state.last_pointer_x = input_cb(1, RETRO_DEVICE_POINTER, 0, RETRO_DEVICE_ID_POINTER_X);
    g_state.last_mouse_dx = input_cb(2, RETRO_DEVICE_MOUSE, 0, RETRO_DEVICE_ID_MOUSE_X);
    g_state.last_key_a = input_cb(0, RETRO_DEVICE_KEYBOARD, 0, RETROK_a);

    for (unsigned y = 0; y < STUB_H; y += 1u) {
        for (unsigned x = 0; x < STUB_PITCH / 2u; x += 1u) {
            g_pixels[y][x] = x < STUB_W ? (uint16_t)(g_state.counter * 100u + y * 10u + x) : 0xdeadu;
        }
    }
    if (g_dupe_next) {
        video_cb(NULL, STUB_W, STUB_H, STUB_PITCH);
    } else {
        video_cb(g_pixels, STUB_W, STUB_H, STUB_PITCH);
    }

    unsigned frames = g_audio_frames < STUB_AUDIO_MAX ? g_audio_frames : STUB_AUDIO_MAX;
    for (unsigned i = 0; i < frames; i += 1u) {
        g_audio[i * 2u] = (int16_t)i;
        g_audio[i * 2u + 1u] = (int16_t)-i;
    }
    audio_batch_cb(g_audio, frames);

    if (g_state.counter == 2u) {
        struct retro_message_ext message = {"hello", 2000, 1, RETRO_LOG_INFO, RETRO_MESSAGE_TARGET_OSD, RETRO_MESSAGE_TYPE_NOTIFICATION, -1};
        environ_cb(RETRO_ENVIRONMENT_SET_MESSAGE_EXT, &message);
        if (log_cb) {
            log_cb(RETRO_LOG_WARN, "stub warning %d\n", 7);
        }
    }
}

void stub_set_dupe_next(bool dupe) { g_dupe_next = dupe; }
const char *stub_speed(void) { return g_state.speed; }
uint32_t stub_counter(void) { return g_state.counter; }
int16_t stub_last_buttons(void) { return g_state.last_buttons; }
int16_t stub_last_analog_x(void) { return g_state.last_analog_x; }
int16_t stub_last_pointer_x(void) { return g_state.last_pointer_x; }
int16_t stub_last_mouse_dx(void) { return g_state.last_mouse_dx; }
int16_t stub_last_key_a(void) { return g_state.last_key_a; }

/* like mgba, ask for more than is written, so frontends must not hash uninitialized bytes */
#define STUB_STATE_SLACK 64u
size_t retro_serialize_size(void) { return sizeof(g_state) + STUB_STATE_SLACK; }
bool retro_serialize(void *data, size_t size) {
    if (size < sizeof(g_state)) {
        return false;
    }
    memcpy(data, &g_state, sizeof(g_state));
    return true;
}
bool retro_unserialize(const void *data, size_t size) {
    if (size != sizeof(g_state) + STUB_STATE_SLACK) {
        return false;
    }
    memcpy(&g_state, data, sizeof(g_state));
    return true;
}

static int g_cheats_set;
int stub_cheats_set(void) { return g_cheats_set; }
void retro_cheat_reset(void) { g_cheats_set = 0; }
void retro_cheat_set(unsigned index, bool enabled, const char *code) {
    (void)index;
    (void)code;
    if (enabled) {
        g_cheats_set += 1;
    }
}

static uint8_t g_sram[64];

bool retro_load_game(const struct retro_game_info *game) {
    if (!game || !game->data || game->size == 0) {
        return false;
    }
    enum retro_pixel_format format = RETRO_PIXEL_FORMAT_RGB565;
    environ_cb(RETRO_ENVIRONMENT_SET_PIXEL_FORMAT, &format);
    struct retro_keyboard_callback keyboard = {stub_keyboard};
    environ_cb(RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK, &keyboard);
    struct retro_core_option_display hide = {"stub_hidden", false};
    environ_cb(RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY, &hide);
    static const struct retro_controller_description pads[] = {{"Pad", RETRO_DEVICE_JOYPAD}, {"Mouse", RETRO_DEVICE_MOUSE}};
    static const struct retro_controller_info controllers[] = {{pads, 2}, {pads, 2}, {NULL, 0}};
    environ_cb(RETRO_ENVIRONMENT_SET_CONTROLLER_INFO, (void *)controllers);
    struct retro_input_descriptor descriptors[] = {
        {0, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_A, "A \"quoted\""},
        {0, 0, 0, 0, NULL},
    };
    environ_cb(RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS, descriptors);
    memset(g_sram, 0x5a, sizeof(g_sram));
    memset(&g_state, 0, sizeof(g_state));
    stub_read_option();
    return true;
}

bool retro_load_game_special(unsigned type, const struct retro_game_info *info, size_t num) {
    (void)type;
    (void)info;
    (void)num;
    return false;
}
void retro_unload_game(void) {}
unsigned retro_get_region(void) { return RETRO_REGION_NTSC; }
void *retro_get_memory_data(unsigned id) { return id == RETRO_MEMORY_SAVE_RAM ? g_sram : NULL; }
size_t retro_get_memory_size(unsigned id) { return id == RETRO_MEMORY_SAVE_RAM ? sizeof(g_sram) : 0; }

/* The stub's microphone (the `mic` extension; tools/test-native.sh names these in RECORE_MIC_*) */
static int g_mic_active;
static int g_mic_frames;
static int16_t g_mic_last;

void stub_mic_push(const int16_t *pcm, int frames) {
    if (!g_mic_active) {
        return;
    }
    g_mic_frames += frames;
    g_mic_last = pcm[frames - 1];
}

void stub_mic_set_active(int active) {
    g_mic_active = active;
    if (!active) {
        g_mic_frames = 0;
    }
}

int stub_mic_frames(void) { return g_mic_frames; }
int16_t stub_mic_last(void) { return g_mic_last; }
