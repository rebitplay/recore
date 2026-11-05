/*
 * Recore shared memory layouts.
 *
 * The host reads and writes these structs directly in WASM memory. Every struct starts with
 * `struct_size`, set by the native layer, so fields can be appended without an ABI bump; the
 * host reads only the fields that fit. Removing or reordering fields needs a new ABI version.
 *
 * All multi-byte values are little-endian (WASM). Pointers are 32-bit WASM addresses.
 */
#ifndef RECORE_STRUCTS_H
#define RECORE_STRUCTS_H

#include <stdint.h>

#define RECORE_MAX_PORTS 8u
#define RECORE_ANALOG_AXES 6u

/* Analog axis order in recore_port_input.analog */
#define RECORE_AXIS_LEFT_X 0u
#define RECORE_AXIS_LEFT_Y 1u
#define RECORE_AXIS_RIGHT_X 2u
#define RECORE_AXIS_RIGHT_Y 3u
#define RECORE_AXIS_L2 4u
#define RECORE_AXIS_R2 5u

/* Bits of recore_port_input.lightgun_buttons */
#define RECORE_LIGHTGUN_TRIGGER (1u << 0)
#define RECORE_LIGHTGUN_RELOAD (1u << 1)
#define RECORE_LIGHTGUN_AUX_A (1u << 2)
#define RECORE_LIGHTGUN_AUX_B (1u << 3)
#define RECORE_LIGHTGUN_START (1u << 4)
#define RECORE_LIGHTGUN_SELECT (1u << 5)
#define RECORE_LIGHTGUN_OFFSCREEN (1u << 6)

/* Bits of recore_port_input.mouse_buttons */
#define RECORE_MOUSE_LEFT (1u << 0)
#define RECORE_MOUSE_RIGHT (1u << 1)
#define RECORE_MOUSE_MIDDLE (1u << 2)
#define RECORE_MOUSE_BUTTON_4 (1u << 3)
#define RECORE_MOUSE_BUTTON_5 (1u << 4)

/* One controller port. The host writes it before each frame. */
typedef struct recore_port_input {
    uint32_t struct_size;
    uint32_t buttons;                     /* bit n = RETRO_DEVICE_ID_JOYPAD_n (16 used) */
    int16_t analog[RECORE_ANALOG_AXES];   /* LX, LY, RX, RY (-0x8000..0x7fff), L2, R2 (0..0x7fff) */
    int16_t pointer_x, pointer_y;         /* -0x7fff..0x7fff over the content area */
    uint16_t pointer_pressed;
    uint16_t mouse_buttons;
    int16_t mouse_dx, mouse_dy;           /* relative motion since the previous frame */
    int16_t mouse_wheel, mouse_hwheel;
    int16_t lightgun_x, lightgun_y;       /* -0x7fff..0x7fff over the content area */
    uint16_t lightgun_buttons;
    uint16_t reserved;
} recore_port_input;

/* The latest video frame, in the emulator core's own pixel format (never converted). */
typedef struct recore_frame_info {
    uint32_t struct_size;
    uint32_t data;            /* address of the copied frame; 0 before the first frame */
    uint32_t width, height;
    uint32_t pitch;           /* bytes per row of `data` (tight: width * bytes per pixel) */
    uint32_t pixel_format;    /* RETRO_PIXEL_FORMAT_* */
    uint32_t serial;          /* increases each time a new (non-dupe) frame is copied */
    uint32_t hw_rendered;     /* 1 = the frame is in the hardware-render target (recore_hw); data is 0 */
    uint64_t frame;           /* frames run since load (retro_run calls) */
} recore_frame_info;

/* Bits of recore_av_info.changed. The native layer sets them; the host clears them. */
#define RECORE_AV_CHANGED_GEOMETRY (1u << 0)
#define RECORE_AV_CHANGED_TIMING (1u << 1)
#define RECORE_AV_CHANGED_ROTATION (1u << 2)

typedef struct recore_av_info {
    uint32_t struct_size;
    uint32_t changed;
    double fps;
    double sample_rate;
    uint32_t base_width, base_height;
    uint32_t max_width, max_height;
    float aspect;             /* display aspect ratio; 0 = width / height */
    uint32_t rotation;        /* SET_ROTATION: 0..3, counter-clockwise quarter turns */
} recore_av_info;

/* recore_hw_info.state */
#define RECORE_HW_NONE 0u      /* the emulator core renders in software */
#define RECORE_HW_REQUESTED 1u /* SET_HW_RENDER accepted; the render target comes after load */
#define RECORE_HW_READY 2u     /* render target allocated and context_reset delivered */
#define RECORE_HW_LOST 3u      /* the WebGL context is lost; context_destroy delivered */

/*
 * Hardware rendering (artifacts with RECORE_CAP_HW_RENDER). The emulator core draws with WebGL2
 * into a framebuffer object Recore owns, in the host's own WebGL2 context (docs/architecture.md
 * §6.4). A frame drawn there is reported in recore_frame_info with hw_rendered = 1; its picture is
 * the width x height rectangle at the origin of `texture`.
 */
typedef struct recore_hw_info {
    uint32_t struct_size;
    uint32_t state;              /* RECORE_HW_* */
    uint32_t context_type;       /* retro_hw_context_type the emulator core asked for */
    uint32_t version_major, version_minor;
    uint32_t framebuffer;        /* GL name of the render target, as returned by get_current_framebuffer */
    uint32_t texture;            /* GL name of its RGBA8 color texture (the host samples it) */
    uint32_t texture_width, texture_height; /* allocated size */
    uint32_t bottom_left_origin; /* 1 = the picture's first row is at the bottom (OpenGL convention) */
    uint32_t depth, stencil;     /* attachments the emulator core asked for */
    uint32_t context_resets;     /* context_reset calls delivered so far */
} recore_hw_info;

/* Event types returned by recore_event_next */
#define RECORE_EVENT_LOG 1u          /* a = retro_log_level; text = message */
#define RECORE_EVENT_MESSAGE 2u      /* a = duration (ms), b = priority, c = level; text */
#define RECORE_EVENT_RUMBLE 3u       /* a = port, b = effect (0 strong, 1 weak), c = strength 0..65535 */
#define RECORE_EVENT_LED 4u          /* a = led index, b = state */
#define RECORE_EVENT_SHUTDOWN 5u
#define RECORE_EVENT_AV_CHANGED 6u   /* a = RECORE_AV_CHANGED_* bits */
#define RECORE_EVENT_OPTIONS_CHANGED 7u /* option definitions or visibility changed */

#define RECORE_EVENT_TEXT_MAX 256u

typedef struct recore_event {
    uint32_t struct_size;
    uint32_t type;
    int32_t a, b, c;
    char text[RECORE_EVENT_TEXT_MAX];
} recore_event;

#endif
