/* recore_info_json: what the host needs to know about the artifact and the loaded content. */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

#ifndef RECORE_EXTENSIONS
#define RECORE_EXTENSIONS ""
#endif
#ifndef RECORE_EMULATOR_CORE
#define RECORE_EMULATOR_CORE ""
#endif

typedef struct recore_controller_type {
    char *desc;
    uint32_t id;
} recore_controller_type;

typedef struct recore_port_types {
    recore_controller_type *types;
    uint32_t count;
} recore_port_types;

typedef struct recore_descriptor {
    uint32_t port, device, index, id;
    char *description;
} recore_descriptor;

static recore_port_types g_ports[RECORE_MAX_PORTS];
static recore_descriptor *g_descriptors;
static uint32_t g_descriptor_count;
static char *g_info_json;

static void recore_controllers_free(void) {
    for (uint32_t port = 0; port < RECORE_MAX_PORTS; port += 1u) {
        for (uint32_t i = 0; i < g_ports[port].count; i += 1u) {
            free(g_ports[port].types[i].desc);
        }
        free(g_ports[port].types);
        g_ports[port].types = NULL;
        g_ports[port].count = 0;
    }
}

static void recore_descriptors_free(void) {
    for (uint32_t i = 0; i < g_descriptor_count; i += 1u) {
        free(g_descriptors[i].description);
    }
    free(g_descriptors);
    g_descriptors = NULL;
    g_descriptor_count = 0;
}

void recore_info_free(void) {
    recore_controllers_free();
    recore_descriptors_free();
    free(g_info_json);
    g_info_json = NULL;
}

void recore_info_invalidate(void) {
}

bool recore_info_set_controllers(const struct retro_controller_info *info) {
    recore_controllers_free();
    for (uint32_t port = 0; info && port < RECORE_MAX_PORTS && (info[port].types || info[port].num_types); port += 1u) {
        if (!info[port].types || info[port].num_types == 0) {
            continue;
        }
        g_ports[port].types = (recore_controller_type *)calloc(info[port].num_types, sizeof(recore_controller_type));
        if (!g_ports[port].types) {
            return false;
        }
        g_ports[port].count = info[port].num_types;
        for (uint32_t i = 0; i < info[port].num_types; i += 1u) {
            g_ports[port].types[i].desc = recore_strdup(info[port].types[i].desc);
            g_ports[port].types[i].id = info[port].types[i].id;
        }
    }
    return true;
}

bool recore_info_set_input_descriptors(const struct retro_input_descriptor *descriptors) {
    recore_descriptors_free();
    uint32_t count = 0;
    for (const struct retro_input_descriptor *d = descriptors; d && d->description; d += 1) {
        count += 1u;
    }
    if (count == 0) {
        return true;
    }
    g_descriptors = (recore_descriptor *)calloc(count, sizeof(*g_descriptors));
    if (!g_descriptors) {
        return false;
    }
    for (uint32_t i = 0; i < count; i += 1u) {
        g_descriptors[i].port = descriptors[i].port;
        g_descriptors[i].device = descriptors[i].device;
        g_descriptors[i].index = descriptors[i].index;
        g_descriptors[i].id = descriptors[i].id;
        g_descriptors[i].description = recore_strdup(descriptors[i].description);
    }
    g_descriptor_count = count;
    return true;
}

static void recore_json_extensions(recore_json *json) {
    recore_json_raw(json, "[");
    const char *cursor = RECORE_EXTENSIONS;
    while (*cursor) {
        const char *end = strchr(cursor, ',');
        size_t length = end ? (size_t)(end - cursor) : strlen(cursor);
        char name[64];
        if (length > 0 && length < sizeof(name)) {
            memcpy(name, cursor, length);
            name[length] = '\0';
            recore_json_item(json);
            recore_json_string(json, name);
        }
        if (!end) {
            break;
        }
        cursor = end + 1;
    }
    recore_json_raw(json, "]");
}

/* Optional per-extension console ids, e.g. "sms:11,gg:15,md:1,gen:1" (genesis_plus_gx). */
#ifndef RECORE_RA_EXTENSION_CONSOLES
#define RECORE_RA_EXTENSION_CONSOLES ""
#endif

/* Optional console ids by a content byte, "offset&mask:console" rules separated by commas, checked
 * before the extension rules. E.g. "0x143&0x80:6" (SameBoy: Game Boy Color when the cartridge
 * header's CGB flag is set, otherwise the default Game Boy). */
#ifndef RECORE_RA_CONTENT_CONSOLES
#define RECORE_RA_CONTENT_CONSOLES ""
#endif

static uint32_t recore_ra_console_by_content(void) {
    const char *cursor = RECORE_RA_CONTENT_CONSOLES;
    const uint8_t *data = (const uint8_t *)R.content_data;
    while (*cursor && data) {
        char *end = NULL;
        unsigned long offset = strtoul(cursor, &end, 0);
        if (!end || *end != '&') {
            break;
        }
        unsigned long mask = strtoul(end + 1, &end, 0);
        if (!end || *end != ':') {
            break;
        }
        unsigned long console = strtoul(end + 1, &end, 10);
        if (offset < R.content_size && (data[offset] & mask) != 0u) {
            return (uint32_t)console;
        }
        if (!end || *end != ',') {
            break;
        }
        cursor = end + 1;
    }
    return 0;
}

static uint32_t recore_ra_console_by_extension(void) {
    const char *cursor = RECORE_RA_EXTENSION_CONSOLES;
    size_t ext_length = strlen(R.content_ext);
    while (*cursor && ext_length > 0) {
        const char *colon = strchr(cursor, ':');
        if (!colon) {
            break;
        }
        if ((size_t)(colon - cursor) == ext_length && strncmp(cursor, R.content_ext, ext_length) == 0) {
            return (uint32_t)strtoul(colon + 1, NULL, 10);
        }
        const char *comma = strchr(colon, ',');
        if (!comma) {
            break;
        }
        cursor = comma + 1;
    }
    return 0;
}

uint32_t recore_ra_game_console_id(void) {
    uint32_t console = recore_ra_console_by_content();
    if (!console) {
        console = recore_ra_console_by_extension();
    }
    return console ? console : (uint32_t)RECORE_RA_CONSOLE_ID;
}

RECORE_API const char *recore_info_json(void) {
    const struct retro_system_info *system = &R.system_info;
    recore_json json;
    recore_json_init(&json);
    recore_json_raw(&json, "{");
    recore_json_key(&json, "abi");
    recore_json_string(&json, RECORE_ABI_VERSION);
    recore_json_key(&json, "emulatorCore");
    recore_json_string(&json, RECORE_EMULATOR_CORE);
    recore_json_key(&json, "libraryName");
    recore_json_string(&json, system->library_name);
    recore_json_key(&json, "libraryVersion");
    recore_json_string(&json, system->library_version);
    recore_json_key(&json, "validExtensions");
    recore_json_string(&json, system->valid_extensions);
    recore_json_key(&json, "needFullpath");
    recore_json_bool(&json, system->need_fullpath);
    recore_json_key(&json, "blockExtract");
    recore_json_bool(&json, system->block_extract);
    recore_json_key(&json, "capabilities");
    recore_json_uint(&json, recore_capabilities());
    recore_json_key(&json, "extensions");
    recore_json_extensions(&json);
    recore_json_key(&json, "micSampleRate");
    recore_json_uint(&json, recore_ext_mic_sample_rate());
    /* "link": version, snapshot ABI and player counts, only in link-mgba artifacts */
    recore_ext_link_info(&json);
    recore_json_key(&json, "raConsoleId");
    recore_json_uint(&json, (uint64_t)RECORE_RA_CONSOLE_ID);
    /* the console the loaded content is identified as (content and extension rules), 0 before load */
    recore_json_key(&json, "raGameConsoleId");
    recore_json_uint(&json, R.loaded ? (uint64_t)recore_ra_game_console_id() : 0u);
    recore_json_key(&json, "supportNoGame");
    recore_json_bool(&json, R.support_no_game);
    recore_json_key(&json, "supportAchievements");
    recore_json_bool(&json, R.support_achievements);
    recore_json_key(&json, "serializationQuirks");
    recore_json_uint(&json, R.serialization_quirks);
    recore_json_key(&json, "keyboard");
    recore_json_bool(&json, R.keyboard_used);
    recore_json_key(&json, "pixelFormat");
    recore_json_uint(&json, (uint64_t)R.pixel_format);
    recore_json_key(&json, "av");
    recore_json_raw(&json, "{");
    recore_json_key(&json, "fps");
    recore_json_double(&json, R.av.fps);
    recore_json_key(&json, "sampleRate");
    recore_json_double(&json, R.av.sample_rate);
    recore_json_key(&json, "baseWidth");
    recore_json_uint(&json, R.av.base_width);
    recore_json_key(&json, "baseHeight");
    recore_json_uint(&json, R.av.base_height);
    recore_json_key(&json, "maxWidth");
    recore_json_uint(&json, R.av.max_width);
    recore_json_key(&json, "maxHeight");
    recore_json_uint(&json, R.av.max_height);
    recore_json_key(&json, "aspect");
    recore_json_double(&json, R.av.aspect);
    recore_json_raw(&json, "}");
    recore_json_key(&json, "controllers");
    recore_json_raw(&json, "[");
    for (uint32_t port = 0; port < RECORE_MAX_PORTS; port += 1u) {
        if (g_ports[port].count == 0) {
            continue;
        }
        recore_json_item(&json);
        recore_json_raw(&json, "{");
        recore_json_key(&json, "port");
        recore_json_uint(&json, port);
        recore_json_key(&json, "types");
        recore_json_raw(&json, "[");
        for (uint32_t i = 0; i < g_ports[port].count; i += 1u) {
            recore_json_item(&json);
            recore_json_raw(&json, "{");
            recore_json_key(&json, "id");
            recore_json_uint(&json, g_ports[port].types[i].id);
            recore_json_key(&json, "desc");
            recore_json_string(&json, g_ports[port].types[i].desc);
            recore_json_raw(&json, "}");
        }
        recore_json_raw(&json, "]}");
    }
    recore_json_raw(&json, "]");
    recore_json_key(&json, "inputDescriptors");
    recore_json_raw(&json, "[");
    for (uint32_t i = 0; i < g_descriptor_count; i += 1u) {
        const recore_descriptor *d = &g_descriptors[i];
        recore_json_item(&json);
        recore_json_raw(&json, "{");
        recore_json_key(&json, "port");
        recore_json_uint(&json, d->port);
        recore_json_key(&json, "device");
        recore_json_uint(&json, d->device);
        recore_json_key(&json, "index");
        recore_json_uint(&json, d->index);
        recore_json_key(&json, "id");
        recore_json_uint(&json, d->id);
        recore_json_key(&json, "description");
        recore_json_string(&json, d->description);
        recore_json_raw(&json, "}");
    }
    recore_json_raw(&json, "]}");
    return recore_json_finish(&json, &g_info_json);
}
