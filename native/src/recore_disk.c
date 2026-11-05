/*
 * Disk control: the emulator core's SET_DISK_CONTROL_INTERFACE / SET_DISK_CONTROL_EXT_INTERFACE
 * callbacks, exposed to the host as recore_disk_*. The rules follow RetroArch's disk control
 * (disk_control_interface.c), so multi-disc games behave the same on both frontends: the disk index
 * changes only while the tray is open, and index == count means "no disk".
 */
#include <string.h>

#include "recore_internal.h"

static struct retro_disk_control_ext_callback g_disk;
static char g_label[256];

void recore_disk_reset(void) {
    memset(&g_disk, 0, sizeof(g_disk));
    g_label[0] = '\0';
    R.disk_control_used = false;
}

bool recore_disk_set_interface(const struct retro_disk_control_callback *callback) {
    recore_disk_reset();
    if (!callback) {
        return true;
    }
    g_disk.set_eject_state = callback->set_eject_state;
    g_disk.get_eject_state = callback->get_eject_state;
    g_disk.get_image_index = callback->get_image_index;
    g_disk.set_image_index = callback->set_image_index;
    g_disk.get_num_images = callback->get_num_images;
    g_disk.replace_image_index = callback->replace_image_index;
    g_disk.add_image_index = callback->add_image_index;
    R.disk_control_used = g_disk.get_num_images != NULL;
    return true;
}

bool recore_disk_set_ext_interface(const struct retro_disk_control_ext_callback *callback) {
    recore_disk_reset();
    if (!callback) {
        return true;
    }
    g_disk = *callback;
    R.disk_control_used = g_disk.get_num_images != NULL;
    return true;
}

RECORE_API uint32_t recore_disk_count(void) {
    return R.initialized && g_disk.get_num_images ? g_disk.get_num_images() : 0u;
}

RECORE_API uint32_t recore_disk_index(void) {
    return R.initialized && g_disk.get_image_index ? g_disk.get_image_index() : 0u;
}

RECORE_API int recore_disk_ejected(void) {
    if (!R.initialized || !g_disk.get_eject_state) {
        return RECORE_E_UNSUPPORTED;
    }
    return g_disk.get_eject_state() ? 1 : 0;
}

RECORE_API int recore_disk_eject(uint32_t ejected) {
    if (!R.initialized || !g_disk.set_eject_state) {
        return RECORE_E_UNSUPPORTED;
    }
    return g_disk.set_eject_state(ejected != 0u) ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API int recore_disk_set_index(uint32_t index) {
    if (!R.initialized || !g_disk.set_image_index || !g_disk.get_eject_state || !g_disk.get_num_images) {
        return RECORE_E_UNSUPPORTED;
    }
    /* like RetroArch: only with the tray open */
    if (!g_disk.get_eject_state()) {
        return RECORE_E_STATE;
    }
    if (index > g_disk.get_num_images()) {
        return RECORE_E_ARGUMENT;
    }
    return g_disk.set_image_index(index) ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API int recore_disk_add(void) {
    if (!R.initialized || !g_disk.add_image_index) {
        return RECORE_E_UNSUPPORTED;
    }
    return g_disk.add_image_index() ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API int recore_disk_replace(uint32_t index, const char *path) {
    if (!R.initialized || !g_disk.replace_image_index) {
        return RECORE_E_UNSUPPORTED;
    }
    if (index >= recore_disk_count()) {
        return RECORE_E_ARGUMENT;
    }
    /* the core reads the image from the file system (as RetroArch passes need_fullpath content);
       no path removes the image */
    struct retro_game_info info;
    memset(&info, 0, sizeof(info));
    info.path = path;
    bool ok = path && path[0] ? g_disk.replace_image_index(index, &info) : g_disk.replace_image_index(index, NULL);
    return ok ? RECORE_OK : RECORE_E_CORE;
}

RECORE_API const char *recore_disk_label(uint32_t index) {
    g_label[0] = '\0';
    if (R.initialized && g_disk.get_image_label && index < recore_disk_count() &&
        !g_disk.get_image_label(index, g_label, sizeof(g_label))) {
        g_label[0] = '\0';
    }
    return g_label;
}
