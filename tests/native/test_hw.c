/*
 * Native tests of Recore's hardware rendering (recore_hw.c) against tests/native/stub_hw_core.c and
 * the recording fake GL (fake_gl.c). Built with RECORE_HW_RENDER by tools/test-native.sh.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "libretro.h"
#include "recore.h"
#include "../../native/src/recore_gl.h"

extern enum retro_hw_context_type stub_hw_type;
extern unsigned stub_hw_major, stub_hw_minor;
extern bool stub_hw_stencil;
extern unsigned stub_hw_grow_to;
extern bool stub_hw_request_again, stub_hw_request_again_ok;
extern bool stub_hw_shared_context_ok;
extern unsigned stub_hw_preferred;
extern char stub_hw_log[512];
extern uintptr_t stub_hw_framebuffer_at_reset;
extern bool stub_hw_proc_ok;
extern GLuint stub_hw_own_texture;
extern bool stub_hw_texture_kept;

void fake_gl_set_attach(bool ok);
void fake_gl_lose(void);
void fake_gl_reset(void);
extern int fake_gl_attaches;
extern int fake_gl_tex_images;
GLuint fake_gl_create_texture(void);
GLuint fake_gl_bound_texture(void);
GLuint fake_gl_draw_framebuffer(void);
GLuint fake_gl_read_framebuffer(void);
GLuint fake_gl_renderbuffer_binding(void);
GLint fake_gl_pack(unsigned index);
bool fake_gl_framebuffer_live(GLuint name);
bool fake_gl_texture_live(GLuint name);
GLuint fake_gl_framebuffer_color(GLuint name);
GLenum fake_gl_framebuffer_depth_point(GLuint name);
GLuint fake_gl_framebuffer_depth(GLuint name);
GLenum fake_gl_renderbuffer_format(GLuint name);
GLsizei fake_gl_texture_width(GLuint name);
GLsizei fake_gl_texture_height(GLuint name);
GLint fake_gl_texture_format(GLuint name);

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

static int load(void) {
    void *content = recore_alloc(4);
    memset(content, 1, 4);
    return recore_load_game("/content/test.gl", content, 4);
}

static void fresh(void) {
    recore_deinit();
    fake_gl_reset();
    fake_gl_set_attach(true);
    stub_hw_type = RETRO_HW_CONTEXT_OPENGLES2;
    stub_hw_major = 0;
    stub_hw_minor = 0;
    stub_hw_stencil = false;
    stub_hw_grow_to = 0;
    stub_hw_log[0] = '\0';
    stub_hw_texture_kept = true;
}

static void test_refused_without_context(void) {
    fresh();
    fake_gl_set_attach(false);
    CHECK(recore_init() == RECORE_OK);
    CHECK(recore_hw_attach() == RECORE_E_ARGUMENT);
    CHECK(stub_hw_preferred == RETRO_HW_CONTEXT_OPENGLES3); /* answered from retro_set_environment on */
    CHECK(load() == RECORE_E_CORE);
    CHECK(strcmp(stub_hw_log, "load,refused") == 0);
    CHECK(recore_hw()->state == RECORE_HW_NONE);
    CHECK(recore_is_loaded() == 0);
}

static void test_lifecycle(void) {
    fresh();
    CHECK(recore_init() == RECORE_OK);
    /* state the host had bound before loading stays bound */
    GLuint host_texture = fake_gl_create_texture();
    glBindTexture(GL_TEXTURE_2D, host_texture);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    CHECK(recore_hw_attach() == RECORE_OK);
    CHECK(load() == RECORE_OK);
    CHECK((recore_capabilities() & RECORE_CAP_HW_RENDER) != 0);

    const recore_hw_info *hw = recore_hw();
    CHECK(hw->struct_size == sizeof(recore_hw_info));
    CHECK(hw->state == RECORE_HW_READY);
    CHECK(hw->context_type == RETRO_HW_CONTEXT_OPENGLES2);
    CHECK(hw->bottom_left_origin == 1 && hw->depth == 1 && hw->stencil == 0);
    CHECK(hw->context_resets == 1);
    CHECK(hw->framebuffer != 0 && hw->texture != 0);
    /* context_reset comes after retro_load_game, before any frame, with the target ready */
    CHECK(strcmp(stub_hw_log, "load,reset") == 0);
    CHECK(stub_hw_framebuffer_at_reset == hw->framebuffer);
    CHECK(stub_hw_proc_ok);
    CHECK(stub_hw_shared_context_ok);

    /* RetroArch's render target: RGBA8 color, DEPTH_COMPONENT16 depth, at the max geometry */
    CHECK(fake_gl_framebuffer_color(hw->framebuffer) == hw->texture);
    CHECK(fake_gl_texture_format(hw->texture) == GL_RGBA8);
    CHECK(hw->texture_width == 8 && hw->texture_height == 6);
    CHECK(fake_gl_texture_width(hw->texture) == 8 && fake_gl_texture_height(hw->texture) == 6);
    CHECK(fake_gl_framebuffer_depth_point(hw->framebuffer) == GL_DEPTH_ATTACHMENT);
    GLuint depth = fake_gl_framebuffer_depth(hw->framebuffer);
    CHECK(depth != 0 && fake_gl_renderbuffer_format(depth) == GL_DEPTH_COMPONENT16);

    /* the core's own binding from context_reset is what Recore leaves, not the host's: Recore
       restored everything it changed while creating the target */
    CHECK(fake_gl_bound_texture() == stub_hw_own_texture);
    CHECK(fake_gl_pack(0) == 1);
    CHECK(fake_gl_draw_framebuffer() == 0 && fake_gl_renderbuffer_binding() == 0);

    /* frames: marked as hardware-rendered, nothing copied */
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    const recore_frame_info *frame = recore_frame();
    CHECK(frame->hw_rendered == 1 && frame->data == 0 && frame->pitch == 0);
    CHECK(frame->width == 8 && frame->height == 6);
    uint32_t serial = frame->serial;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(frame->serial == serial + 1u);


    /* capture: XRGB8888, top row first (the core draws bottom-up), bindings restored */
    glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 2);
    const recore_frame_info *copy = recore_hw_capture();
    CHECK(copy != NULL);
    if (copy) {
        CHECK(copy->hw_rendered == 0 && copy->pixel_format == RETRO_PIXEL_FORMAT_XRGB8888);
        CHECK(copy->width == 8 && copy->height == 6 && copy->pitch == 32);
        const uint8_t *pixels = (const uint8_t *)(uintptr_t)copy->data;
        /* pattern pixel (x, y from the top) = R x, G y, B frame counter; X is opaque */
        const uint8_t *top_left = pixels;
        CHECK(top_left[0] == 2 && top_left[1] == 0 && top_left[2] == 0 && top_left[3] == 0xff);
        const uint8_t *p = pixels + 5 * 32 + 7 * 4; /* x 7, y 5 */
        CHECK(p[0] == 2 && p[1] == 5 && p[2] == 7);
    }
    CHECK(fake_gl_read_framebuffer() == 0 && fake_gl_pack(0) == 2);
    CHECK(fake_gl_bound_texture() == stub_hw_own_texture);

    /* a bigger max geometry grows the target in place: same framebuffer, no context reset */
    GLuint framebuffer = hw->framebuffer;
    stub_hw_grow_to = 12;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(hw->framebuffer == framebuffer && hw->context_resets == 1);
    CHECK(hw->texture_width == 12 && hw->texture_height == 6);
    CHECK(fake_gl_texture_width(hw->texture) == 12);
    CHECK(frame->width == 12);
    CHECK(stub_hw_texture_kept);

    /* states work as for any core */
    uint32_t size = recore_state_size();
    void *state = recore_alloc(size);
    CHECK(recore_state_save(state, size) == size);
    CHECK(recore_state_load(state, size) == RECORE_OK);
    recore_free(state);

    /* context loss: context_destroy now; restore re-attaches, new target, context_reset */
    CHECK(recore_hw_context_restored() == RECORE_E_STATE);
    stub_hw_log[0] = '\0';
    fake_gl_lose();
    CHECK(recore_hw_context_lost() == RECORE_OK);
    CHECK(hw->state == RECORE_HW_LOST);
    CHECK(recore_hw_capture() == NULL);
    CHECK(strcmp(stub_hw_log, "destroy") == 0);
    int attaches = fake_gl_attaches;
    CHECK(recore_hw_context_restored() == RECORE_OK);
    CHECK(fake_gl_attaches == attaches + 1);
    CHECK(hw->state == RECORE_HW_READY && hw->context_resets == 2);
    CHECK(fake_gl_framebuffer_live(hw->framebuffer) && fake_gl_texture_live(hw->texture));
    CHECK(hw->texture_width == 12); /* the target keeps the grown size */
    CHECK(strcmp(stub_hw_log, "destroy,reset") == 0);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(recore_hw_capture() != NULL);

    /* a second SET_HW_RENDER from a running core (melonDS's first frame) only updates the
       callbacks, as in RetroArch: same context and target, no destroy or reset */
    GLuint target = hw->framebuffer;
    stub_hw_log[0] = '\0';
    stub_hw_request_again = true;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(stub_hw_request_again_ok);
    CHECK(hw->state == RECORE_HW_READY && hw->context_resets == 2 && hw->framebuffer == target);
    CHECK(strcmp(stub_hw_log, "run") == 0);
    CHECK(frame->hw_rendered == 1);

    /* unload: context_destroy before retro_unload_game, as RetroArch; the target is deleted */
    framebuffer = hw->framebuffer;
    GLuint texture = hw->texture;
    stub_hw_log[0] = '\0';
    recore_unload();
    CHECK(strcmp(stub_hw_log, "destroy,unload") == 0);
    CHECK(!fake_gl_framebuffer_live(framebuffer) && !fake_gl_texture_live(texture));
    CHECK(hw->state == RECORE_HW_NONE);
    CHECK(recore_hw_capture() == NULL);
    CHECK(recore_hw_context_lost() == RECORE_E_STATE);

    /* the same instance loads again on the attached context */
    stub_hw_log[0] = '\0';
    CHECK(load() == RECORE_OK);
    CHECK(strcmp(stub_hw_log, "load,reset") == 0);
    CHECK(hw->state == RECORE_HW_READY);
    recore_deinit();
    CHECK(recore_hw()->state == RECORE_HW_NONE);
}

static void test_context_types(void) {
    struct {
        enum retro_hw_context_type type;
        unsigned major, minor;
        bool accepted;
    } cases[] = {
        {RETRO_HW_CONTEXT_OPENGLES2, 0, 0, true},
        {RETRO_HW_CONTEXT_OPENGLES3, 0, 0, true},
        {RETRO_HW_CONTEXT_OPENGLES_VERSION, 3, 0, true},
        {RETRO_HW_CONTEXT_OPENGLES_VERSION, 2, 0, true},
        {RETRO_HW_CONTEXT_OPENGLES_VERSION, 3, 1, false},
        {RETRO_HW_CONTEXT_OPENGL, 2, 1, false},
        {RETRO_HW_CONTEXT_OPENGL_CORE, 3, 3, false},
        {RETRO_HW_CONTEXT_VULKAN, 0, 0, false},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i += 1) {
        fresh();
        stub_hw_type = cases[i].type;
        stub_hw_major = cases[i].major;
        stub_hw_minor = cases[i].minor;
        CHECK(recore_init() == RECORE_OK);
        CHECK(recore_hw_attach() == RECORE_OK);
        CHECK(stub_hw_preferred == RETRO_HW_CONTEXT_OPENGLES3);
        int result = load();
        if (cases[i].accepted) {
            CHECK(result == RECORE_OK);
            CHECK(recore_hw()->context_type == (uint32_t)cases[i].type);
            CHECK(recore_hw()->version_major == cases[i].major);
        } else {
            CHECK(result == RECORE_E_CORE);
            CHECK(recore_hw()->state == RECORE_HW_NONE);
        }
    }

    /* stencil: one DEPTH24_STENCIL8 renderbuffer on the depth-stencil attachment */
    fresh();
    stub_hw_stencil = true;
    CHECK(recore_init() == RECORE_OK);
    CHECK(recore_hw_attach() == RECORE_OK);
    CHECK(load() == RECORE_OK);
    const recore_hw_info *hw = recore_hw();
    CHECK(hw->stencil == 1);
    CHECK(fake_gl_framebuffer_depth_point(hw->framebuffer) == GL_DEPTH_STENCIL_ATTACHMENT);
    CHECK(fake_gl_renderbuffer_format(fake_gl_framebuffer_depth(hw->framebuffer)) == GL_DEPTH24_STENCIL8);
    recore_deinit();
}

uint64_t recore_hash_state(uint64_t seed, const uint8_t *state, size_t size);

/* mupen64plus states: the event queue buffer past its terminator is stack garbage, hashed as zeros */
static void test_mupen64plus_hash(void) {
    enum { SIZE = 8 + 64 + 1024 + 4 };
    static uint8_t a[SIZE], b[SIZE];
    memcpy(a, "M64+SAVE", 8);
    for (int i = 8; i < SIZE; i += 1) {
        a[i] = (uint8_t)(i * 7);
    }
    size_t queue = SIZE - 4 - 1024;
    memset(a + queue + 16, 0xff, 4); /* two (type, count) entries, then the terminator */
    memcpy(b, a, SIZE);
    for (size_t i = queue + 20; i < SIZE - 4; i += 1) {
        b[i] = (uint8_t)(b[i] ^ 0x5a);
    }
    CHECK(recore_hash_state(1, a, SIZE) == recore_hash_state(1, b, SIZE));
    b[queue + 3] ^= 1; /* a real queue entry */
    CHECK(recore_hash_state(1, a, SIZE) != recore_hash_state(1, b, SIZE));
    b[queue + 3] ^= 1;
    b[SIZE - 1] ^= 1; /* the trailing word */
    CHECK(recore_hash_state(1, a, SIZE) != recore_hash_state(1, b, SIZE));
    b[SIZE - 1] ^= 1;
    b[40] ^= 1; /* emulation data, before the queue */
    CHECK(recore_hash_state(1, a, SIZE) != recore_hash_state(1, b, SIZE));
    b[40] ^= 1;
    b[0] = 'X'; /* not a mupen64plus state: every byte counts */
    a[0] = 'X';
    b[SIZE - 10] ^= 1;
    CHECK(recore_hash_state(1, a, SIZE) != recore_hash_state(1, b, SIZE));
}

int main(void) {
    test_mupen64plus_hash();
    test_refused_without_context();
    test_lifecycle();
    test_context_types();
    recore_deinit();
    if (g_failures) {
        fprintf(stderr, "native hw: %d of %d checks failed\n", g_failures, g_checks);
        return 1;
    }
    printf("native hw: %d checks passed\n", g_checks);
    return 0;
}
