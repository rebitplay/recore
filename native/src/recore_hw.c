/*
 * Hardware rendering: SET_HW_RENDER on the host's WebGL2 context (docs/architecture.md §6.4).
 *
 * One context, two users. The host creates the WebGL2 context it presents from and hands it to
 * the artifact (recore_hw_attach); Emscripten's GL layer then issues the emulator core's GL calls
 * on that same context. Recore owns a framebuffer object (RGBA8 color texture, plus the depth or
 * depth-stencil renderbuffer the core asked for) and returns it from get_current_framebuffer; the
 * host samples its color texture to present the picture through its own shader chain. The host
 * saves and restores every piece of GL state it touches, so the core keeps its own state from one
 * retro_run to the next. Recore's own GL work here restores what it changes as well.
 *
 * Like RetroArch's GLES build, Recore accepts OpenGL ES 2 and 3.0 contexts (WebGL2 runs both), and
 * refuses desktop OpenGL and newer ES versions so cores can fall back. The render target follows
 * RetroArch's: RGBA8 color, DEPTH_COMPONENT16 depth, DEPTH24_STENCIL8 when stencil is asked for.
 *
 * Built without RECORE_HW_RENDER, every entry point reports "unsupported" and no GL is linked.
 */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

static recore_hw_info g_hw = {.struct_size = sizeof(recore_hw_info)};

RECORE_API recore_hw_info *recore_hw(void) {
    g_hw.struct_size = (uint32_t)sizeof(g_hw);
    return &g_hw;
}

#ifdef RECORE_HW_RENDER

#include "recore_gl.h"

#if defined(__EMSCRIPTEN__) && !defined(RECORE_HW_TEST_PLATFORM)
#include <emscripten/html5_webgl.h>
/* native/js/recore_hw.js: registers Module.recoreWebGL with Emscripten's GL layer; 0 on failure */
extern int recore_js_gl_attach(void);
static bool recore_platform_attach(void) {
    return recore_js_gl_attach() != 0;
}
static retro_proc_address_t recore_platform_proc(const char *symbol) {
    return (retro_proc_address_t)emscripten_webgl_get_proc_address(symbol);
}
#else
/* the native tests provide the platform (tests/native/fake_gl.c) */
bool recore_test_gl_attach(void);
retro_proc_address_t recore_test_gl_proc(const char *symbol);
static bool recore_platform_attach(void) {
    return recore_test_gl_attach();
}
static retro_proc_address_t recore_platform_proc(const char *symbol) {
    return recore_test_gl_proc(symbol);
}
#endif

static bool g_attached;
static struct retro_hw_render_callback g_callback;
static GLuint g_depth;
static uint8_t *g_capture;
static size_t g_capture_capacity;
static recore_frame_info g_capture_frame;

static uintptr_t RETRO_CALLCONV recore_hw_current_framebuffer(void) {
    return g_hw.state == RECORE_HW_READY ? (uintptr_t)g_hw.framebuffer : 0u;
}

static retro_proc_address_t RETRO_CALLCONV recore_hw_proc_address(const char *symbol) {
    return symbol ? recore_platform_proc(symbol) : NULL;
}

/* The bindings Recore's own GL work changes, restored afterwards so the core's state stays as it was. */
typedef struct recore_gl_saved {
    GLint texture;
    GLint renderbuffer;
    GLint draw_framebuffer;
    GLint read_framebuffer;
    GLint pack_buffer;
    GLint unpack_buffer;
    GLint pack[4];
} recore_gl_saved;

static void recore_gl_save(recore_gl_saved *saved) {
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &saved->texture);
    glGetIntegerv(GL_RENDERBUFFER_BINDING, &saved->renderbuffer);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &saved->draw_framebuffer);
    glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &saved->read_framebuffer);
    glGetIntegerv(GL_PIXEL_PACK_BUFFER_BINDING, &saved->pack_buffer);
    glGetIntegerv(GL_PIXEL_UNPACK_BUFFER_BINDING, &saved->unpack_buffer);
    glGetIntegerv(GL_PACK_ALIGNMENT, &saved->pack[0]);
    glGetIntegerv(GL_PACK_ROW_LENGTH, &saved->pack[1]);
    glGetIntegerv(GL_PACK_SKIP_ROWS, &saved->pack[2]);
    glGetIntegerv(GL_PACK_SKIP_PIXELS, &saved->pack[3]);
}

static void recore_gl_restore(const recore_gl_saved *saved) {
    glBindTexture(GL_TEXTURE_2D, (GLuint)saved->texture);
    glBindRenderbuffer(GL_RENDERBUFFER, (GLuint)saved->renderbuffer);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (GLuint)saved->draw_framebuffer);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, (GLuint)saved->read_framebuffer);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, (GLuint)saved->pack_buffer);
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, (GLuint)saved->unpack_buffer);
    glPixelStorei(GL_PACK_ALIGNMENT, saved->pack[0]);
    glPixelStorei(GL_PACK_ROW_LENGTH, saved->pack[1]);
    glPixelStorei(GL_PACK_SKIP_ROWS, saved->pack[2]);
    glPixelStorei(GL_PACK_SKIP_PIXELS, saved->pack[3]);
}

/* Allocates (or reallocates) the attachments' storage at width x height. */
static void recore_hw_storage(uint32_t width, uint32_t height) {
    glBindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
    glBindTexture(GL_TEXTURE_2D, g_hw.texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, (GLsizei)width, (GLsizei)height, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    if (g_depth) {
        glBindRenderbuffer(GL_RENDERBUFFER, g_depth);
        glRenderbufferStorage(GL_RENDERBUFFER, g_hw.stencil ? GL_DEPTH24_STENCIL8 : GL_DEPTH_COMPONENT16, (GLsizei)width,
                              (GLsizei)height);
    }
    g_hw.texture_width = width;
    g_hw.texture_height = height;
}

static void recore_hw_delete_target(void) {
    if (g_hw.framebuffer) {
        glDeleteFramebuffers(1, &g_hw.framebuffer);
    }
    if (g_hw.texture) {
        glDeleteTextures(1, &g_hw.texture);
    }
    if (g_depth) {
        glDeleteRenderbuffers(1, &g_depth);
    }
    g_hw.framebuffer = 0;
    g_hw.texture = 0;
    g_depth = 0;
    g_hw.texture_width = 0;
    g_hw.texture_height = 0;
}

static bool recore_hw_create_target(void) {
    uint32_t width = R.av.max_width > R.av.base_width ? R.av.max_width : R.av.base_width;
    uint32_t height = R.av.max_height > R.av.base_height ? R.av.max_height : R.av.base_height;
    if (width == 0 || height == 0) {
        recore_log(RETRO_LOG_ERROR, "[HW] the core reported no geometry for its render target");
        return false;
    }
    recore_gl_saved saved;
    recore_gl_save(&saved);
    glGenFramebuffers(1, &g_hw.framebuffer);
    glGenTextures(1, &g_hw.texture);
    if (g_hw.depth || g_hw.stencil) {
        glGenRenderbuffers(1, &g_depth);
    }
    glBindTexture(GL_TEXTURE_2D, g_hw.texture);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    recore_hw_storage(width, height);
    glBindFramebuffer(GL_FRAMEBUFFER, g_hw.framebuffer);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, g_hw.texture, 0);
    if (g_depth) {
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, g_hw.stencil ? GL_DEPTH_STENCIL_ATTACHMENT : GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER,
                                  g_depth);
    }
    GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    recore_gl_restore(&saved);
    if (status != GL_FRAMEBUFFER_COMPLETE) {
        recore_log(RETRO_LOG_ERROR, "[HW] render target %ux%u is incomplete (0x%04x)", width, height, status);
        recore_hw_delete_target();
        return false;
    }
    recore_log(RETRO_LOG_INFO, "[HW] render target %ux%u, depth %u, stencil %u", width, height, g_hw.depth, g_hw.stencil);
    return true;
}

/* Delivers context_reset on a fresh render target. */
static bool recore_hw_reset_context(void) {
    if (!recore_hw_create_target()) {
        return false;
    }
    g_hw.state = RECORE_HW_READY;
    g_hw.context_resets += 1u;
    if (g_callback.context_reset) {
        g_callback.context_reset();
    }
    return true;
}

bool recore_hw_set_render(struct retro_hw_render_callback *callback) {
    if (!callback || !g_attached) {
        return false;
    }
    switch (callback->context_type) {
    case RETRO_HW_CONTEXT_OPENGLES2:
    case RETRO_HW_CONTEXT_OPENGLES3:
        break;
    case RETRO_HW_CONTEXT_OPENGLES_VERSION:
        /* WebGL2 is OpenGL ES 3.0 */
        if (callback->version_major > 3u || (callback->version_major == 3u && callback->version_minor > 0u)) {
            recore_log(RETRO_LOG_WARN, "[HW] OpenGL ES %u.%u is not available on WebGL2", callback->version_major,
                       callback->version_minor);
            return false;
        }
        break;
    default:
        /* desktop OpenGL, Vulkan, Direct3D: refused, as RetroArch's GLES build does */
        recore_log(RETRO_LOG_WARN, "[HW] context type %u is not available on WebGL2", (unsigned)callback->context_type);
        return false;
    }
    callback->get_current_framebuffer = recore_hw_current_framebuffer;
    callback->get_proc_address = recore_hw_proc_address;
    if (g_hw.state == RECORE_HW_READY || g_hw.state == RECORE_HW_LOST) {
        /* a request once the context runs (melonDS asks again on its first frame) only replaces the
         * callbacks, as RetroArch's SET_HW_RENDER does: the context, the render target and the
         * state stay, and no context_destroy or context_reset follows */
        g_callback = *callback;
        g_hw.bottom_left_origin = callback->bottom_left_origin ? 1u : 0u;
        return true;
    }
    g_callback = *callback;
    g_hw.state = RECORE_HW_REQUESTED;
    g_hw.context_type = (uint32_t)callback->context_type;
    g_hw.version_major = callback->version_major;
    g_hw.version_minor = callback->version_minor;
    g_hw.bottom_left_origin = callback->bottom_left_origin ? 1u : 0u;
    g_hw.depth = callback->depth ? 1u : 0u;
    g_hw.stencil = callback->stencil ? 1u : 0u;
    return true;
}

bool recore_hw_preferred(unsigned *type) {
    /* asked during retro_set_environment, before the host attaches its context */
    if (type) {
        *type = RETRO_HW_CONTEXT_OPENGLES3;
    }
    return true;
}

bool recore_hw_available(void) {
    return g_attached;
}

int recore_hw_after_load(void) {
    if (g_hw.state != RECORE_HW_REQUESTED) {
        return RECORE_OK;
    }
    return recore_hw_reset_context() ? RECORE_OK : RECORE_E_CORE;
}

void recore_hw_before_unload(void) {
    /* RetroArch frees the hardware context (context_destroy) before retro_unload_game */
    if (g_hw.state == RECORE_HW_READY && g_callback.context_destroy) {
        g_callback.context_destroy();
    }
    if (g_hw.state == RECORE_HW_READY) {
        recore_gl_saved saved;
        recore_gl_save(&saved);
        recore_hw_delete_target();
        recore_gl_restore(&saved);
    }
    memset(&g_callback, 0, sizeof(g_callback));
    uint32_t resets = g_hw.context_resets;
    memset(&g_hw, 0, sizeof(g_hw));
    g_hw.struct_size = (uint32_t)sizeof(g_hw);
    g_hw.context_resets = resets;
}

void recore_hw_fit(uint32_t width, uint32_t height) {
    if (g_hw.state != RECORE_HW_READY || (width <= g_hw.texture_width && height <= g_hw.texture_height)) {
        return;
    }
    /* grows in place: the framebuffer keeps its name, so the core needs no context reset */
    recore_gl_saved saved;
    recore_gl_save(&saved);
    recore_hw_storage(width > g_hw.texture_width ? width : g_hw.texture_width,
                      height > g_hw.texture_height ? height : g_hw.texture_height);
    recore_gl_restore(&saved);
}

void recore_hw_free(void) {
    free(g_capture);
    g_capture = NULL;
    g_capture_capacity = 0;
    memset(&g_capture_frame, 0, sizeof(g_capture_frame));
    memset(&g_callback, 0, sizeof(g_callback));
    memset(&g_hw, 0, sizeof(g_hw));
    g_hw.struct_size = (uint32_t)sizeof(g_hw);
    g_attached = false;
}

RECORE_API int recore_hw_attach(void) {
    if (!recore_platform_attach()) {
        g_attached = false;
        recore_log(RETRO_LOG_ERROR, "[HW] the host gave no WebGL2 context");
        return RECORE_E_ARGUMENT;
    }
    g_attached = true;
    return RECORE_OK;
}

RECORE_API int recore_hw_context_lost(void) {
    if (g_hw.state != RECORE_HW_READY) {
        return g_hw.state == RECORE_HW_LOST ? RECORE_OK : RECORE_E_STATE;
    }
    if (g_callback.context_destroy) {
        g_callback.context_destroy();
    }
    /* the GL objects died with the context; deleting them is a no-op but keeps names tidy */
    recore_hw_delete_target();
    g_hw.state = RECORE_HW_LOST;
    return RECORE_OK;
}

RECORE_API int recore_hw_context_restored(void) {
    if (g_hw.state != RECORE_HW_LOST) {
        return RECORE_E_STATE;
    }
    if (recore_hw_attach() != RECORE_OK) {
        return RECORE_E_ARGUMENT;
    }
    if (!recore_hw_reset_context()) {
        g_hw.state = RECORE_HW_LOST;
        return RECORE_E_CORE;
    }
    return RECORE_OK;
}

RECORE_API recore_frame_info *recore_hw_capture(void) {
    if (g_hw.state != RECORE_HW_READY || !R.frame.hw_rendered || R.frame.width == 0 || R.frame.height == 0) {
        return NULL;
    }
    uint32_t width = R.frame.width < g_hw.texture_width ? R.frame.width : g_hw.texture_width;
    uint32_t height = R.frame.height < g_hw.texture_height ? R.frame.height : g_hw.texture_height;
    size_t row = (size_t)width * 4u;
    size_t bytes = row * height;
    if (bytes > g_capture_capacity) {
        uint8_t *next = (uint8_t *)realloc(g_capture, bytes);
        if (!next) {
            return NULL;
        }
        g_capture = next;
        g_capture_capacity = bytes;
    }
    recore_gl_saved saved;
    recore_gl_save(&saved);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, g_hw.framebuffer);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glPixelStorei(GL_PACK_ROW_LENGTH, 0);
    glPixelStorei(GL_PACK_SKIP_ROWS, 0);
    glPixelStorei(GL_PACK_SKIP_PIXELS, 0);
    glReadPixels(0, 0, (GLsizei)width, (GLsizei)height, GL_RGBA, GL_UNSIGNED_BYTE, g_capture);
    recore_gl_restore(&saved);

    /* RGBA bytes → XRGB8888 (B, G, R, X in memory), top row first */
    for (uint32_t y = 0; y < height; y += 1u) {
        uint8_t *line = g_capture + (size_t)y * row;
        for (uint32_t x = 0; x < width; x += 1u) {
            uint8_t *pixel = line + (size_t)x * 4u;
            uint8_t red = pixel[0];
            pixel[0] = pixel[2];
            pixel[2] = red;
            pixel[3] = 0xffu;
        }
    }
    if (g_hw.bottom_left_origin) {
        for (uint32_t top = 0, bottom = height ? height - 1u : 0u; top < bottom; top += 1u, bottom -= 1u) {
            uint8_t *a = g_capture + (size_t)top * row;
            uint8_t *b = g_capture + (size_t)bottom * row;
            for (size_t i = 0; i < row; i += 1u) {
                uint8_t swap = a[i];
                a[i] = b[i];
                b[i] = swap;
            }
        }
    }
    g_capture_frame = R.frame;
    g_capture_frame.struct_size = (uint32_t)sizeof(g_capture_frame);
    g_capture_frame.data = (uint32_t)(uintptr_t)g_capture;
    g_capture_frame.width = width;
    g_capture_frame.height = height;
    g_capture_frame.pitch = (uint32_t)row;
    g_capture_frame.pixel_format = (uint32_t)RETRO_PIXEL_FORMAT_XRGB8888;
    g_capture_frame.hw_rendered = 0u;
    return &g_capture_frame;
}

#else /* !RECORE_HW_RENDER */

bool recore_hw_set_render(struct retro_hw_render_callback *callback) {
    (void)callback;
    return false;
}

bool recore_hw_preferred(unsigned *type) {
    (void)type;
    return false;
}

bool recore_hw_available(void) {
    return false;
}

int recore_hw_after_load(void) {
    return RECORE_OK;
}

void recore_hw_before_unload(void) {
}

void recore_hw_fit(uint32_t width, uint32_t height) {
    (void)width;
    (void)height;
}

void recore_hw_free(void) {
}

RECORE_API int recore_hw_attach(void) {
    return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_hw_context_lost(void) {
    return RECORE_E_UNSUPPORTED;
}

RECORE_API int recore_hw_context_restored(void) {
    return RECORE_E_UNSUPPORTED;
}

RECORE_API recore_frame_info *recore_hw_capture(void) {
    return NULL;
}

#endif
