/*
 * A recording fake of the GL entry points the native layer uses, for the hardware-rendering tests
 * (tests/native/test_hw.c). Objects are names in small tables; textures keep RGBA8 storage so
 * readback can be checked. Bindings and pack parameters are real state, so the tests can prove
 * Recore restores what it changes.
 */
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#include "libretro.h"
#include "../../native/src/recore_gl.h"

#define FAKE_MAX 64u

typedef struct fake_texture {
    bool live;
    GLint internal_format;
    GLsizei width, height;
    uint8_t *pixels; /* RGBA8, row 0 at the bottom (GL convention) */
    GLint min_filter;
} fake_texture;

typedef struct fake_renderbuffer {
    bool live;
    GLenum format;
    GLsizei width, height;
} fake_renderbuffer;

typedef struct fake_framebuffer {
    bool live;
    GLuint color_texture;
    GLenum depth_attachment; /* GL_DEPTH_ATTACHMENT or GL_DEPTH_STENCIL_ATTACHMENT, 0 if none */
    GLuint depth_renderbuffer;
} fake_framebuffer;

static GLuint g_next = 1;
static fake_texture g_textures[FAKE_MAX];
static fake_renderbuffer g_renderbuffers[FAKE_MAX];
static fake_framebuffer g_framebuffers[FAKE_MAX];
static GLuint g_bound_texture, g_bound_renderbuffer, g_draw_fb, g_read_fb, g_pack_buffer, g_unpack_buffer;
static GLint g_pack[4] = {4, 0, 0, 0};
static bool g_attach_ok;
int fake_gl_attaches;
int fake_gl_tex_images;

static GLuint fake_new_name(void) {
    GLuint name = g_next;
    g_next += 1u;
    return name < FAKE_MAX ? name : 0u;
}

void fake_gl_set_attach(bool ok) { g_attach_ok = ok; }

bool recore_test_gl_attach(void) {
    fake_gl_attaches += 1;
    return g_attach_ok;
}

static void RETRO_CALLCONV fake_gl_named(void) {}

retro_proc_address_t recore_test_gl_proc(const char *symbol) {
    return strcmp(symbol, "glFake") == 0 ? fake_gl_named : NULL;
}

/* A lost context: every object is gone, bindings are back to zero. */
void fake_gl_lose(void) {
    for (unsigned i = 0; i < FAKE_MAX; i += 1u) {
        free(g_textures[i].pixels);
    }
    memset(g_textures, 0, sizeof(g_textures));
    memset(g_renderbuffers, 0, sizeof(g_renderbuffers));
    memset(g_framebuffers, 0, sizeof(g_framebuffers));
    g_bound_texture = g_bound_renderbuffer = g_draw_fb = g_read_fb = g_pack_buffer = g_unpack_buffer = 0;
}

void fake_gl_reset(void) {
    fake_gl_lose();
    g_next = 1;
    g_pack[0] = 4;
    g_pack[1] = g_pack[2] = g_pack[3] = 0;
    fake_gl_attaches = 0;
    fake_gl_tex_images = 0;
}

/* Draws into the bound draw framebuffer: pixel (x, y from the top) = (x, y, value, 0x80). */
bool fake_gl_draw_pattern(uint8_t value, GLsizei width, GLsizei height) {
    if (!g_draw_fb || !g_framebuffers[g_draw_fb].live) {
        return false;
    }
    fake_texture *texture = &g_textures[g_framebuffers[g_draw_fb].color_texture];
    if (!texture->live || !texture->pixels || width > texture->width || height > texture->height) {
        return false;
    }
    for (GLsizei y = 0; y < height; y += 1) {
        /* GL rows go up from the bottom; the picture's top row is at height - 1 */
        uint8_t *row = texture->pixels + (size_t)(height - 1 - y) * (size_t)texture->width * 4u;
        for (GLsizei x = 0; x < width; x += 1) {
            row[x * 4 + 0] = (uint8_t)x;
            row[x * 4 + 1] = (uint8_t)y;
            row[x * 4 + 2] = value;
            row[x * 4 + 3] = 0x80u;
        }
    }
    return true;
}

GLuint fake_gl_bound_texture(void) { return g_bound_texture; }
GLuint fake_gl_draw_framebuffer(void) { return g_draw_fb; }
GLuint fake_gl_read_framebuffer(void) { return g_read_fb; }
GLuint fake_gl_renderbuffer_binding(void) { return g_bound_renderbuffer; }
GLint fake_gl_pack(unsigned index) { return g_pack[index]; }
GLuint fake_gl_unpack_buffer(void) { return g_unpack_buffer; }
bool fake_gl_framebuffer_live(GLuint name) { return name < FAKE_MAX && g_framebuffers[name].live; }
bool fake_gl_texture_live(GLuint name) { return name < FAKE_MAX && g_textures[name].live; }
GLuint fake_gl_framebuffer_color(GLuint name) { return name < FAKE_MAX ? g_framebuffers[name].color_texture : 0u; }
GLenum fake_gl_framebuffer_depth_point(GLuint name) { return name < FAKE_MAX ? g_framebuffers[name].depth_attachment : 0u; }
GLuint fake_gl_framebuffer_depth(GLuint name) { return name < FAKE_MAX ? g_framebuffers[name].depth_renderbuffer : 0u; }
GLenum fake_gl_renderbuffer_format(GLuint name) { return name < FAKE_MAX ? g_renderbuffers[name].format : 0u; }
GLsizei fake_gl_texture_width(GLuint name) { return name < FAKE_MAX ? g_textures[name].width : 0; }
GLsizei fake_gl_texture_height(GLuint name) { return name < FAKE_MAX ? g_textures[name].height : 0; }
GLint fake_gl_texture_format(GLuint name) { return name < FAKE_MAX ? g_textures[name].internal_format : 0; }
GLuint fake_gl_create_texture(void) {
    GLuint name = fake_new_name();
    g_textures[name].live = true;
    return name;
}

void glGenFramebuffers(GLsizei n, GLuint *framebuffers) {
    for (GLsizei i = 0; i < n; i += 1) {
        framebuffers[i] = fake_new_name();
        g_framebuffers[framebuffers[i]].live = true;
    }
}
void glDeleteFramebuffers(GLsizei n, const GLuint *framebuffers) {
    for (GLsizei i = 0; i < n; i += 1) {
        if (framebuffers[i] < FAKE_MAX) {
            memset(&g_framebuffers[framebuffers[i]], 0, sizeof(fake_framebuffer));
        }
    }
}
void glBindFramebuffer(GLenum target, GLuint framebuffer) {
    if (target == GL_FRAMEBUFFER || target == GL_DRAW_FRAMEBUFFER) {
        g_draw_fb = framebuffer;
    }
    if (target == GL_FRAMEBUFFER || target == GL_READ_FRAMEBUFFER) {
        g_read_fb = framebuffer;
    }
}
void glFramebufferTexture2D(GLenum target, GLenum attachment, GLenum textarget, GLuint texture, GLint level) {
    (void)target;
    (void)textarget;
    (void)level;
    if (attachment == GL_COLOR_ATTACHMENT0) {
        g_framebuffers[g_draw_fb].color_texture = texture;
    }
}
void glFramebufferRenderbuffer(GLenum target, GLenum attachment, GLenum renderbuffertarget, GLuint renderbuffer) {
    (void)target;
    (void)renderbuffertarget;
    g_framebuffers[g_draw_fb].depth_attachment = attachment;
    g_framebuffers[g_draw_fb].depth_renderbuffer = renderbuffer;
}
GLenum glCheckFramebufferStatus(GLenum target) {
    (void)target;
    const fake_framebuffer *fb = &g_framebuffers[g_draw_fb];
    return fb->live && fb->color_texture && g_textures[fb->color_texture].live ? GL_FRAMEBUFFER_COMPLETE : 0x8CD6u;
}
void glGenTextures(GLsizei n, GLuint *textures) {
    for (GLsizei i = 0; i < n; i += 1) {
        textures[i] = fake_gl_create_texture();
    }
}
void glDeleteTextures(GLsizei n, const GLuint *textures) {
    for (GLsizei i = 0; i < n; i += 1) {
        if (textures[i] < FAKE_MAX) {
            free(g_textures[textures[i]].pixels);
            memset(&g_textures[textures[i]], 0, sizeof(fake_texture));
        }
    }
}
void glBindTexture(GLenum target, GLuint texture) {
    (void)target;
    g_bound_texture = texture;
}
void glTexImage2D(GLenum target, GLint level, GLint internalformat, GLsizei width, GLsizei height, GLint border, GLenum format,
                  GLenum type, const GLvoid *pixels) {
    (void)target;
    (void)level;
    (void)border;
    (void)format;
    (void)type;
    (void)pixels;
    fake_texture *texture = &g_textures[g_bound_texture];
    free(texture->pixels);
    texture->internal_format = internalformat;
    texture->width = width;
    texture->height = height;
    texture->pixels = (uint8_t *)calloc((size_t)width * (size_t)height, 4u);
    fake_gl_tex_images += 1;
}
void glTexParameteri(GLenum target, GLenum pname, GLint param) {
    (void)target;
    if (pname == GL_TEXTURE_MIN_FILTER) {
        g_textures[g_bound_texture].min_filter = param;
    }
}
void glGenRenderbuffers(GLsizei n, GLuint *renderbuffers) {
    for (GLsizei i = 0; i < n; i += 1) {
        renderbuffers[i] = fake_new_name();
        g_renderbuffers[renderbuffers[i]].live = true;
    }
}
void glDeleteRenderbuffers(GLsizei n, const GLuint *renderbuffers) {
    for (GLsizei i = 0; i < n; i += 1) {
        if (renderbuffers[i] < FAKE_MAX) {
            memset(&g_renderbuffers[renderbuffers[i]], 0, sizeof(fake_renderbuffer));
        }
    }
}
void glBindRenderbuffer(GLenum target, GLuint renderbuffer) {
    (void)target;
    g_bound_renderbuffer = renderbuffer;
}
void glRenderbufferStorage(GLenum target, GLenum internalformat, GLsizei width, GLsizei height) {
    (void)target;
    g_renderbuffers[g_bound_renderbuffer].format = internalformat;
    g_renderbuffers[g_bound_renderbuffer].width = width;
    g_renderbuffers[g_bound_renderbuffer].height = height;
}
void glGetIntegerv(GLenum pname, GLint *data) {
    switch (pname) {
    case GL_TEXTURE_BINDING_2D: *data = (GLint)g_bound_texture; break;
    case GL_RENDERBUFFER_BINDING: *data = (GLint)g_bound_renderbuffer; break;
    case GL_DRAW_FRAMEBUFFER_BINDING: *data = (GLint)g_draw_fb; break;
    case GL_READ_FRAMEBUFFER_BINDING: *data = (GLint)g_read_fb; break;
    case GL_PIXEL_PACK_BUFFER_BINDING: *data = (GLint)g_pack_buffer; break;
    case GL_PIXEL_UNPACK_BUFFER_BINDING: *data = (GLint)g_unpack_buffer; break;
    case GL_PACK_ALIGNMENT: *data = g_pack[0]; break;
    case GL_PACK_ROW_LENGTH: *data = g_pack[1]; break;
    case GL_PACK_SKIP_ROWS: *data = g_pack[2]; break;
    case GL_PACK_SKIP_PIXELS: *data = g_pack[3]; break;
    default: *data = 0; break;
    }
}
void glPixelStorei(GLenum pname, GLint param) {
    switch (pname) {
    case GL_PACK_ALIGNMENT: g_pack[0] = param; break;
    case GL_PACK_ROW_LENGTH: g_pack[1] = param; break;
    case GL_PACK_SKIP_ROWS: g_pack[2] = param; break;
    case GL_PACK_SKIP_PIXELS: g_pack[3] = param; break;
    default: break;
    }
}
void glBindBuffer(GLenum target, GLuint buffer) {
    if (target == GL_PIXEL_PACK_BUFFER) {
        g_pack_buffer = buffer;
    } else if (target == GL_PIXEL_UNPACK_BUFFER) {
        g_unpack_buffer = buffer;
    }
}
void glReadPixels(GLint x, GLint y, GLsizei width, GLsizei height, GLenum format, GLenum type, GLvoid *pixels) {
    (void)format;
    (void)type;
    /* only the defaults Recore sets are modelled: tight rows, no pack buffer */
    if (g_pack_buffer || g_pack[1] || g_pack[2] || g_pack[3] || !g_read_fb) {
        return;
    }
    const fake_texture *texture = &g_textures[g_framebuffers[g_read_fb].color_texture];
    if (!texture->pixels) {
        return;
    }
    for (GLsizei row = 0; row < height; row += 1) {
        memcpy((uint8_t *)pixels + (size_t)row * (size_t)width * 4u,
               texture->pixels + ((size_t)(y + row) * (size_t)texture->width + (size_t)x) * 4u, (size_t)width * 4u);
    }
}
GLenum glGetError(void) { return GL_NO_ERROR; }
