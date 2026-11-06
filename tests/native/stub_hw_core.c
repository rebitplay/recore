/*
 * A tiny hardware-rendering libretro core for the native tests (tests/native/test_hw.c), over the
 * recording fake GL (fake_gl.c). It asks for SET_HW_RENDER like mupen64plus (GLES2, depth, bottom-
 * left origin, unless a test asks otherwise), draws a known pattern into the frontend's framebuffer
 * and keeps a log of the callbacks it received, in order.
 */
#include <stdio.h>
#include <string.h>

#include "libretro.h"
#include "../../native/src/recore_gl.h"

bool fake_gl_draw_pattern(uint8_t value, GLsizei width, GLsizei height);

static retro_environment_t environ_cb;
static retro_video_refresh_t video_cb;
static struct retro_hw_render_callback hw;

enum retro_hw_context_type stub_hw_type = RETRO_HW_CONTEXT_OPENGLES2;
unsigned stub_hw_major, stub_hw_minor;
bool stub_hw_stencil;
unsigned stub_hw_grow_to; /* > 0: the next frame announces this max width/height via SET_SYSTEM_AV_INFO */
bool stub_hw_request_again; /* the next frame asks for SET_HW_RENDER again, as melonDS does */
bool stub_hw_request_again_ok;
bool stub_hw_shared_context_ok;
unsigned stub_hw_preferred = 99;
char stub_hw_log[512];
uintptr_t stub_hw_framebuffer_at_reset;
bool stub_hw_proc_ok;
GLuint stub_hw_own_texture; /* bound by the core at context_reset; must still be bound at each frame */
bool stub_hw_texture_kept = true;

GLuint fake_gl_create_texture(void);
GLuint fake_gl_bound_texture(void);

static uint32_t g_counter;
static unsigned g_size = 8u;

static void stub_log(const char *event) {
    size_t used = strlen(stub_hw_log);
    snprintf(stub_hw_log + used, sizeof(stub_hw_log) - used, "%s%s", used ? "," : "", event);
}

static void stub_context_reset(void) {
    stub_log("reset");
    stub_hw_framebuffer_at_reset = hw.get_current_framebuffer();
    stub_hw_proc_ok = hw.get_proc_address("glFake") != NULL && hw.get_proc_address("glMissing") == NULL;
    stub_hw_own_texture = fake_gl_create_texture();
    glBindTexture(GL_TEXTURE_2D, stub_hw_own_texture);
}

static void stub_context_destroy(void) { stub_log("destroy"); }

void retro_set_environment(retro_environment_t cb) {
    environ_cb = cb;
    unsigned preferred = 99;
    if (environ_cb(RETRO_ENVIRONMENT_GET_PREFERRED_HW_RENDER, &preferred)) {
        stub_hw_preferred = preferred;
    }
}
void retro_set_video_refresh(retro_video_refresh_t cb) { video_cb = cb; }
void retro_set_audio_sample(retro_audio_sample_t cb) { (void)cb; }
void retro_set_audio_sample_batch(retro_audio_sample_batch_t cb) { (void)cb; }
void retro_set_input_poll(retro_input_poll_t cb) { (void)cb; }
void retro_set_input_state(retro_input_state_t cb) { (void)cb; }
void retro_init(void) {}
void retro_deinit(void) {}
unsigned retro_api_version(void) { return RETRO_API_VERSION; }

void retro_get_system_info(struct retro_system_info *info) {
    memset(info, 0, sizeof(*info));
    info->library_name = "StubGL";
    info->library_version = "1.0";
    info->valid_extensions = "gl";
}

void retro_get_system_av_info(struct retro_system_av_info *info) {
    memset(info, 0, sizeof(*info));
    info->geometry.base_width = g_size;
    info->geometry.base_height = 6u;
    info->geometry.max_width = g_size;
    info->geometry.max_height = 6u;
    info->timing.fps = 60.0;
    info->timing.sample_rate = 48000.0;
}

void retro_set_controller_port_device(unsigned port, unsigned device) {
    (void)port;
    (void)device;
}
void retro_reset(void) { g_counter = 0; }

void retro_run(void) {
    stub_log("run");
    if (stub_hw_grow_to) {
        g_size = stub_hw_grow_to;
        stub_hw_grow_to = 0;
        struct retro_system_av_info av;
        retro_get_system_av_info(&av);
        environ_cb(RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO, &av);
    }
    if (stub_hw_request_again) {
        stub_hw_request_again = false;
        stub_hw_request_again_ok = environ_cb(RETRO_ENVIRONMENT_SET_HW_RENDER, &hw);
    }
    /* the core's own binding survives the host's and Recore's work between frames */
    if (fake_gl_bound_texture() != stub_hw_own_texture) {
        stub_hw_texture_kept = false;
    }
    g_counter += 1u;
    glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)hw.get_current_framebuffer());
    fake_gl_draw_pattern((uint8_t)g_counter, (GLsizei)g_size, 6);
    video_cb(RETRO_HW_FRAME_BUFFER_VALID, g_size, 6u, 0);
}

size_t retro_serialize_size(void) { return sizeof(g_counter); }
bool retro_serialize(void *data, size_t size) {
    if (size < sizeof(g_counter)) {
        return false;
    }
    memcpy(data, &g_counter, sizeof(g_counter));
    return true;
}
bool retro_unserialize(const void *data, size_t size) {
    if (size < sizeof(g_counter)) {
        return false;
    }
    memcpy(&g_counter, data, sizeof(g_counter));
    return true;
}
void retro_cheat_reset(void) {}
void retro_cheat_set(unsigned index, bool enabled, const char *code) {
    (void)index;
    (void)enabled;
    (void)code;
}

bool retro_load_game(const struct retro_game_info *game) {
    (void)game;
    stub_log("load");
    g_size = 8u;
    g_counter = 0;
    enum retro_pixel_format format = RETRO_PIXEL_FORMAT_XRGB8888;
    environ_cb(RETRO_ENVIRONMENT_SET_PIXEL_FORMAT, &format);
    memset(&hw, 0, sizeof(hw));
    hw.context_type = stub_hw_type;
    hw.version_major = stub_hw_major;
    hw.version_minor = stub_hw_minor;
    hw.context_reset = stub_context_reset;
    hw.context_destroy = stub_context_destroy;
    hw.depth = true;
    hw.stencil = stub_hw_stencil;
    hw.bottom_left_origin = true;
    if (!environ_cb(RETRO_ENVIRONMENT_SET_HW_RENDER, &hw)) {
        stub_log("refused");
        return false;
    }
    stub_hw_shared_context_ok = environ_cb(RETRO_ENVIRONMENT_SET_HW_SHARED_CONTEXT, NULL);
    return true;
}

bool retro_load_game_special(unsigned type, const struct retro_game_info *info, size_t num) {
    (void)type;
    (void)info;
    (void)num;
    return false;
}
void retro_unload_game(void) { stub_log("unload"); }
unsigned retro_get_region(void) { return RETRO_REGION_NTSC; }
void *retro_get_memory_data(unsigned id) {
    (void)id;
    return NULL;
}
size_t retro_get_memory_size(unsigned id) {
    (void)id;
    return 0;
}
