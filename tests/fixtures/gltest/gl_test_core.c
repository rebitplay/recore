/*
 * A tiny hardware-rendering libretro core for testing Recore hosts in a browser (built as the test
 * artifact gltest_recore_1 by recipes/gltest.json; never published). It asks for SET_HW_RENDER
 * like mupen64plus (OpenGL ES 2, depth, bottom-left origin; option gltest_context = gles3 asks for
 * ES 3 instead), resolves its GL functions through get_proc_address, and draws a known picture
 * into the frontend's framebuffer:
 *
 *   background  clear color (0, 51, 153), set once at context_reset
 *   top-left    red quadrant      (VBO, program and attribute state set once at context_reset)
 *   bottom-right green quadrant
 *   center      48x48 square from a client-side vertex array (Emscripten's FULL_ES2 path):
 *               white while A is held, yellow otherwise
 *
 * Because most GL state is set only once, a host that disturbs the core's state between frames
 * breaks the picture. It plays a 440 Hz square wave and keeps an 8-byte battery save:
 * [0..3] frame counter (LE), [4] A held, [5] context_reset calls, [6] context_destroy calls,
 * [7] left stick X (high byte + 128).
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "libretro.h"

#define WIDTH 320u
#define HEIGHT 240u
#define RATE 48000u

typedef unsigned int GLenum;
typedef unsigned int GLuint;
typedef int GLint;
typedef int GLsizei;
typedef float GLfloat;
typedef unsigned char GLboolean;
typedef char GLchar;
typedef intptr_t GLsizeiptr;

#define GL_COLOR_BUFFER_BIT 0x4000
#define GL_DEPTH_BUFFER_BIT 0x0100
#define GL_FRAMEBUFFER 0x8D40
#define GL_ARRAY_BUFFER 0x8892
#define GL_STATIC_DRAW 0x88E4
#define GL_FLOAT 0x1406
#define GL_TRIANGLE_STRIP 0x0005
#define GL_VERTEX_SHADER 0x8B31
#define GL_FRAGMENT_SHADER 0x8B30
#define GL_SCISSOR_TEST 0x0C11
#define GL_BLEND 0x0BE2
#define GL_DEPTH_TEST 0x0B71
#define GL_CULL_FACE 0x0B44
#define GL_LINK_STATUS 0x8B82

#define GL_FUNCTIONS(X)                                                                              \
    X(void, glBindFramebuffer, (GLenum, GLuint))                                                     \
    X(void, glViewport, (GLint, GLint, GLsizei, GLsizei))                                            \
    X(void, glClearColor, (GLfloat, GLfloat, GLfloat, GLfloat))                                      \
    X(void, glClear, (GLenum))                                                                       \
    X(void, glEnable, (GLenum))                                                                      \
    X(void, glDisable, (GLenum))                                                                     \
    X(GLuint, glCreateShader, (GLenum))                                                              \
    X(void, glShaderSource, (GLuint, GLsizei, const GLchar *const *, const GLint *))                 \
    X(void, glCompileShader, (GLuint))                                                               \
    X(GLuint, glCreateProgram, (void))                                                               \
    X(void, glAttachShader, (GLuint, GLuint))                                                        \
    X(void, glBindAttribLocation, (GLuint, GLuint, const GLchar *))                                  \
    X(void, glLinkProgram, (GLuint))                                                                 \
    X(void, glUseProgram, (GLuint))                                                                  \
    X(GLint, glGetUniformLocation, (GLuint, const GLchar *))                                         \
    X(void, glUniform4f, (GLint, GLfloat, GLfloat, GLfloat, GLfloat))                                \
    X(void, glUniform1f, (GLint, GLfloat))                                                           \
    X(void, glGetProgramiv, (GLuint, GLenum, GLint *))                                               \
    X(void, glGenBuffers, (GLsizei, GLuint *))                                                       \
    X(void, glBindBuffer, (GLenum, GLuint))                                                          \
    X(void, glBufferData, (GLenum, GLsizeiptr, const void *, GLenum))                                \
    X(void, glVertexAttribPointer, (GLuint, GLint, GLenum, GLboolean, GLsizei, const void *))        \
    X(void, glEnableVertexAttribArray, (GLuint))                                                     \
    X(void, glDisableVertexAttribArray, (GLuint))                                                    \
    X(void, glDrawArrays, (GLenum, GLint, GLsizei))

#define DECLARE(ret, name, args) static ret(*p_##name) args;
GL_FUNCTIONS(DECLARE)

static retro_environment_t environ_cb;
static retro_video_refresh_t video_cb;
static retro_audio_sample_batch_t audio_batch_cb;
static retro_input_poll_t input_poll_cb;
static retro_input_state_t input_state_cb;
static retro_log_printf_t log_cb;
static struct retro_hw_render_callback hw;

static uint8_t g_save[8];
static uint32_t g_counter;
static uint32_t g_phase;
static GLuint g_program, g_vbo;
static GLint g_rect, g_color, g_client;
static bool g_ready;

static const char *VERTEX =
    "attribute vec2 a_quad;\n"
    "attribute vec2 a_client;\n"
    "uniform vec4 u_rect;\n"
    "uniform float u_client;\n"
    "void main() {\n"
    "  vec2 p = u_client > 0.5 ? a_client : u_rect.xy + a_quad * u_rect.zw;\n"
    "  gl_Position = vec4(p, 0.0, 1.0);\n"
    "}\n";
static const char *FRAGMENT =
    "precision mediump float;\n"
    "uniform vec4 u_color;\n"
    "void main() { gl_FragColor = vec4(u_color.rgb, 1.0); }\n";

static GLuint compile(GLenum type, const char *source) {
    GLuint shader = p_glCreateShader(type);
    p_glShaderSource(shader, 1, &source, NULL);
    p_glCompileShader(shader);
    return shader;
}

static void context_reset(void) {
    bool resolved = true;
#define RESOLVE(ret, name, args)                                                    \
    p_##name = (ret(*) args)hw.get_proc_address(#name);                             \
    resolved = resolved && p_##name != NULL;
    GL_FUNCTIONS(RESOLVE)
    g_save[5] += 1u;
    g_ready = resolved;
    if (!resolved) {
        return;
    }
    GLint linked = 0;
    g_program = p_glCreateProgram();
    p_glAttachShader(g_program, compile(GL_VERTEX_SHADER, VERTEX));
    p_glAttachShader(g_program, compile(GL_FRAGMENT_SHADER, FRAGMENT));
    p_glBindAttribLocation(g_program, 0, "a_quad");
    p_glBindAttribLocation(g_program, 1, "a_client");
    p_glLinkProgram(g_program);
    g_rect = p_glGetUniformLocation(g_program, "u_rect");
    g_color = p_glGetUniformLocation(g_program, "u_color");
    g_client = p_glGetUniformLocation(g_program, "u_client");
    p_glGetProgramiv(g_program, GL_LINK_STATUS, &linked);
    if (!linked && log_cb) {
        log_cb(RETRO_LOG_ERROR, "gltest: the program did not link\n");
    }

    /* state set once: the core relies on it for every frame that follows */
    static const GLfloat quad[] = {0, 0, 1, 0, 0, 1, 1, 1};
    p_glGenBuffers(1, &g_vbo);
    p_glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
    p_glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)sizeof(quad), quad, GL_STATIC_DRAW);
    p_glVertexAttribPointer(0, 2, GL_FLOAT, 0, 0, NULL);
    p_glEnableVertexAttribArray(0);
    p_glUseProgram(g_program);
    p_glClearColor(0.0f, 0.2f, 0.6f, 1.0f);
    p_glDisable(GL_BLEND);
    p_glDisable(GL_DEPTH_TEST);
    p_glDisable(GL_CULL_FACE);
}

static void context_destroy(void) {
    g_save[6] += 1u;
    g_ready = false;
}

void retro_set_environment(retro_environment_t cb) {
    environ_cb = cb;
    static const struct retro_variable variables[] = {
        {"gltest_context", "Context; gles2|gles3"},
        {NULL, NULL},
    };
    environ_cb(RETRO_ENVIRONMENT_SET_VARIABLES, (void *)variables);
}
void retro_set_video_refresh(retro_video_refresh_t cb) { video_cb = cb; }
void retro_set_audio_sample(retro_audio_sample_t cb) { (void)cb; }
void retro_set_audio_sample_batch(retro_audio_sample_batch_t cb) { audio_batch_cb = cb; }
void retro_set_input_poll(retro_input_poll_t cb) { input_poll_cb = cb; }
void retro_set_input_state(retro_input_state_t cb) { input_state_cb = cb; }
void retro_init(void) {
    struct retro_log_callback log;
    if (environ_cb(RETRO_ENVIRONMENT_GET_LOG_INTERFACE, &log)) {
        log_cb = log.log;
    }
}
void retro_deinit(void) {}
unsigned retro_api_version(void) { return RETRO_API_VERSION; }

void retro_get_system_info(struct retro_system_info *info) {
    memset(info, 0, sizeof(*info));
    info->library_name = "GL test";
    info->library_version = "1";
    info->valid_extensions = "gltest";
}

void retro_get_system_av_info(struct retro_system_av_info *info) {
    memset(info, 0, sizeof(*info));
    info->geometry.base_width = WIDTH;
    info->geometry.base_height = HEIGHT;
    info->geometry.max_width = WIDTH;
    info->geometry.max_height = HEIGHT;
    info->geometry.aspect_ratio = 4.0f / 3.0f;
    info->timing.fps = 60.0;
    info->timing.sample_rate = RATE;
}

void retro_set_controller_port_device(unsigned port, unsigned device) {
    (void)port;
    (void)device;
}

void retro_reset(void) { g_counter = 0; }

static void quad(GLfloat x, GLfloat y, GLfloat w, GLfloat h, GLfloat r, GLfloat g, GLfloat b) {
    p_glUniform1f(g_client, 0.0f);
    p_glUniform4f(g_rect, x, y, w, h);
    p_glUniform4f(g_color, r, g, b, 1.0f);
    p_glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
}

void retro_run(void) {
    input_poll_cb();
    bool a = input_state_cb(0, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_A) != 0;
    int16_t lx = input_state_cb(0, RETRO_DEVICE_ANALOG, RETRO_DEVICE_INDEX_ANALOG_LEFT, RETRO_DEVICE_ID_ANALOG_X);
    g_counter += 1u;
    memcpy(g_save, &g_counter, 4u);
    g_save[4] = a ? 1u : 0u;
    g_save[7] = (uint8_t)((lx >> 8) + 128);

    if (g_ready) {
        p_glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)hw.get_current_framebuffer());
        p_glViewport(0, 0, (GLsizei)WIDTH, (GLsizei)HEIGHT);
        p_glDisable(GL_SCISSOR_TEST);
        p_glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        /* clip space: bottom-left origin, so the top-left quadrant is x -1..0, y 0..1 */
        quad(-1.0f, 0.0f, 1.0f, 1.0f, 1.0f, 0.0f, 0.0f);
        quad(0.0f, -1.0f, 1.0f, 1.0f, 0.0f, 1.0f, 0.0f);

        /* the center square from client memory, then the core's own VBO state back */
        static GLfloat client[8];
        const GLfloat hx = 24.0f / (WIDTH / 2.0f);
        const GLfloat hy = 24.0f / (HEIGHT / 2.0f);
        const GLfloat corners[8] = {-hx, -hy, hx, -hy, -hx, hy, hx, hy};
        memcpy(client, corners, sizeof(client));
        p_glBindBuffer(GL_ARRAY_BUFFER, 0);
        p_glVertexAttribPointer(1, 2, GL_FLOAT, 0, 0, client);
        p_glEnableVertexAttribArray(1);
        p_glUniform1f(g_client, 1.0f);
        p_glUniform4f(g_color, 1.0f, 1.0f, a ? 1.0f : 0.0f, 1.0f);
        p_glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
        p_glDisableVertexAttribArray(1);
        p_glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
        video_cb(RETRO_HW_FRAME_BUFFER_VALID, WIDTH, HEIGHT, 0);
    }

    int16_t audio[2u * (RATE / 60u)];
    for (unsigned i = 0; i < RATE / 60u; i += 1u) {
        int16_t value = ((g_phase / (RATE / 880u)) & 1u) ? 8000 : -8000;
        g_phase = (g_phase + 1u) % RATE;
        audio[i * 2u] = value;
        audio[i * 2u + 1u] = value;
    }
    audio_batch_cb(audio, RATE / 60u);
}

typedef struct gltest_state {
    uint32_t counter;
    uint32_t phase;
} gltest_state;

size_t retro_serialize_size(void) { return sizeof(gltest_state); }
bool retro_serialize(void *data, size_t size) {
    if (size < sizeof(gltest_state)) {
        return false;
    }
    gltest_state state = {g_counter, g_phase};
    memcpy(data, &state, sizeof(state));
    return true;
}
bool retro_unserialize(const void *data, size_t size) {
    if (size < sizeof(gltest_state)) {
        return false;
    }
    gltest_state state;
    memcpy(&state, data, sizeof(state));
    g_counter = state.counter;
    g_phase = state.phase;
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
    enum retro_pixel_format format = RETRO_PIXEL_FORMAT_XRGB8888;
    environ_cb(RETRO_ENVIRONMENT_SET_PIXEL_FORMAT, &format);
    struct retro_variable variable = {"gltest_context", NULL};
    bool gles3 = environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE, &variable) && variable.value && strcmp(variable.value, "gles3") == 0;
    memset(&hw, 0, sizeof(hw));
    hw.context_type = gles3 ? RETRO_HW_CONTEXT_OPENGLES3 : RETRO_HW_CONTEXT_OPENGLES2;
    hw.context_reset = context_reset;
    hw.context_destroy = context_destroy;
    hw.depth = true;
    hw.stencil = false;
    hw.bottom_left_origin = true;
    g_counter = 0;
    g_phase = 0;
    memset(g_save, 0, sizeof(g_save));
    return environ_cb(RETRO_ENVIRONMENT_SET_HW_RENDER, &hw);
}

bool retro_load_game_special(unsigned type, const struct retro_game_info *info, size_t num) {
    (void)type;
    (void)info;
    (void)num;
    return false;
}
void retro_unload_game(void) {}
unsigned retro_get_region(void) { return RETRO_REGION_NTSC; }
void *retro_get_memory_data(unsigned id) { return id == RETRO_MEMORY_SAVE_RAM ? g_save : NULL; }
size_t retro_get_memory_size(unsigned id) { return id == RETRO_MEMORY_SAVE_RAM ? sizeof(g_save) : 0; }
