/*
 * Input: answer the emulator core's input_state calls from the input block the host writes before
 * each frame. Nothing crosses from WASM to JavaScript during a frame.
 */
#include <string.h>

#include "recore_internal.h"

void RETRO_CALLCONV recore_input_poll(void) {
}

static int16_t recore_button(const recore_port_input *port, unsigned id) {
    return id < 16u && (port->buttons & (1u << id)) ? 1 : 0;
}

static int16_t recore_analog_state(const recore_port_input *port, unsigned index, unsigned id) {
    if (index == RETRO_DEVICE_INDEX_ANALOG_LEFT || index == RETRO_DEVICE_INDEX_ANALOG_RIGHT) {
        unsigned axis = (index == RETRO_DEVICE_INDEX_ANALOG_LEFT ? RECORE_AXIS_LEFT_X : RECORE_AXIS_RIGHT_X) + (id ? 1u : 0u);
        return id <= RETRO_DEVICE_ID_ANALOG_Y ? port->analog[axis] : 0;
    }
    if (index == RETRO_DEVICE_INDEX_ANALOG_BUTTON) {
        /* analog buttons: real triggers for L2/R2, full press for every other held button */
        if (id == RETRO_DEVICE_ID_JOYPAD_L2 && port->analog[RECORE_AXIS_L2]) {
            return port->analog[RECORE_AXIS_L2];
        }
        if (id == RETRO_DEVICE_ID_JOYPAD_R2 && port->analog[RECORE_AXIS_R2]) {
            return port->analog[RECORE_AXIS_R2];
        }
        return recore_button(port, id) ? 0x7fff : 0;
    }
    return 0;
}

static int16_t recore_mouse_state(const recore_port_input *port, unsigned id) {
    switch (id) {
    case RETRO_DEVICE_ID_MOUSE_X:
        return port->mouse_dx;
    case RETRO_DEVICE_ID_MOUSE_Y:
        return port->mouse_dy;
    case RETRO_DEVICE_ID_MOUSE_LEFT:
        return (port->mouse_buttons & RECORE_MOUSE_LEFT) ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_RIGHT:
        return (port->mouse_buttons & RECORE_MOUSE_RIGHT) ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_MIDDLE:
        return (port->mouse_buttons & RECORE_MOUSE_MIDDLE) ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_BUTTON_4:
        return (port->mouse_buttons & RECORE_MOUSE_BUTTON_4) ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_BUTTON_5:
        return (port->mouse_buttons & RECORE_MOUSE_BUTTON_5) ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_WHEELUP:
        return port->mouse_wheel > 0 ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_WHEELDOWN:
        return port->mouse_wheel < 0 ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_HORIZ_WHEELUP:
        return port->mouse_hwheel > 0 ? 1 : 0;
    case RETRO_DEVICE_ID_MOUSE_HORIZ_WHEELDOWN:
        return port->mouse_hwheel < 0 ? 1 : 0;
    default:
        return 0;
    }
}

static int16_t recore_pointer_state(const recore_port_input *port, unsigned index, unsigned id) {
    if (index != 0u) {
        return 0; /* one touch point per port */
    }
    switch (id) {
    case RETRO_DEVICE_ID_POINTER_X:
        return port->pointer_x;
    case RETRO_DEVICE_ID_POINTER_Y:
        return port->pointer_y;
    case RETRO_DEVICE_ID_POINTER_PRESSED:
        return port->pointer_pressed ? 1 : 0;
    case RETRO_DEVICE_ID_POINTER_COUNT:
        return port->pointer_pressed ? 1 : 0;
    default:
        return 0;
    }
}

static int16_t recore_lightgun_state(const recore_port_input *port, unsigned id) {
    uint16_t buttons = port->lightgun_buttons;
    switch (id) {
    case RETRO_DEVICE_ID_LIGHTGUN_SCREEN_X:
        return port->lightgun_x;
    case RETRO_DEVICE_ID_LIGHTGUN_SCREEN_Y:
        return port->lightgun_y;
    case RETRO_DEVICE_ID_LIGHTGUN_IS_OFFSCREEN:
        return (buttons & RECORE_LIGHTGUN_OFFSCREEN) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_TRIGGER:
        return (buttons & RECORE_LIGHTGUN_TRIGGER) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_RELOAD:
        return (buttons & RECORE_LIGHTGUN_RELOAD) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_AUX_A:
        return (buttons & RECORE_LIGHTGUN_AUX_A) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_AUX_B:
        return (buttons & RECORE_LIGHTGUN_AUX_B) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_START:
        return (buttons & RECORE_LIGHTGUN_START) ? 1 : 0;
    case RETRO_DEVICE_ID_LIGHTGUN_SELECT:
        return (buttons & RECORE_LIGHTGUN_SELECT) ? 1 : 0;
    default:
        return 0;
    }
}

int16_t RETRO_CALLCONV recore_input_state(unsigned port_index, unsigned device, unsigned index, unsigned id) {
    unsigned base = device & RETRO_DEVICE_MASK;
    if (base == RETRO_DEVICE_KEYBOARD) {
        return id < RETROK_LAST && (R.key_state[id / 32u] & (1u << (id % 32u))) ? 1 : 0;
    }
    if (port_index >= RECORE_MAX_PORTS) {
        return 0;
    }
    const recore_port_input *port = &R.ports[port_index];
    switch (base) {
    case RETRO_DEVICE_JOYPAD:
        if (id == RETRO_DEVICE_ID_JOYPAD_MASK) {
            return (int16_t)(port->buttons & 0xffffu);
        }
        return recore_button(port, id);
    case RETRO_DEVICE_ANALOG:
        return recore_analog_state(port, index, id);
    case RETRO_DEVICE_MOUSE:
        return recore_mouse_state(port, id);
    case RETRO_DEVICE_POINTER:
        return recore_pointer_state(port, index, id);
    case RETRO_DEVICE_LIGHTGUN:
        return recore_lightgun_state(port, id);
    default:
        return 0;
    }
}

void recore_input_reset(void) {
    memset(R.ports, 0, sizeof(R.ports));
    for (uint32_t i = 0; i < RECORE_MAX_PORTS; i += 1u) {
        R.ports[i].struct_size = (uint32_t)sizeof(R.ports[i]);
        R.port_devices[i] = RETRO_DEVICE_JOYPAD;
    }
    memset(R.key_state, 0, sizeof(R.key_state));
    R.key_queue_count = 0;
    R.keyboard_callback = NULL;
}

/* Keyboard events are applied at frame start, in order, so every peer sees the same sequence. */
void recore_input_apply_queued_keys(void) {
    for (uint32_t i = 0; i < R.key_queue_count; i += 1u) {
        const recore_key_queued *key = &R.key_queue[i];
        if (key->keycode < RETROK_LAST) {
            uint32_t bit = 1u << (key->keycode % 32u);
            if (key->down) {
                R.key_state[key->keycode / 32u] |= bit;
            } else {
                R.key_state[key->keycode / 32u] &= ~bit;
            }
        }
        if (R.keyboard_callback && !(key->flags & RECORE_KEY_STATE_ONLY)) {
            R.keyboard_callback(key->down, key->keycode, key->character, key->modifiers);
        }
    }
    R.key_queue_count = 0;
}

void recore_input_apply_controllers(void) {
    for (uint32_t port = 0; port < RECORE_MAX_PORTS; port += 1u) {
        retro_set_controller_port_device(port, R.port_devices[port]);
    }
}

RECORE_API recore_port_input *recore_input_block(void) {
    return R.ports;
}

RECORE_API int recore_controller_set(uint32_t port, uint32_t device) {
    if (port >= RECORE_MAX_PORTS) {
        return RECORE_E_ARGUMENT;
    }
    R.port_devices[port] = device;
    if (R.loaded) {
        retro_set_controller_port_device(port, device);
    }
    return RECORE_OK;
}

RECORE_API int recore_key_event(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers) {
    return recore_key_event_ex(down, keycode, character, modifiers, 0);
}

RECORE_API int recore_key_event_ex(uint32_t down, uint32_t keycode, uint32_t character, uint32_t modifiers, uint32_t flags) {
    if (keycode >= RETROK_LAST || modifiers > UINT16_MAX || (flags & ~RECORE_KEY_STATE_ONLY)) {
        return RECORE_E_ARGUMENT;
    }
    if (R.key_queue_count == RECORE_KEY_QUEUE) {
        return RECORE_E_MEMORY;
    }
    recore_key_queued *key = &R.key_queue[R.key_queue_count++];
    key->down = down != 0u;
    key->keycode = keycode;
    key->character = character;
    key->modifiers = (uint16_t)modifiers;
    key->flags = flags;
    return RECORE_OK;
}
