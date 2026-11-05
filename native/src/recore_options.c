/*
 * Core options: definitions from SET_VARIABLES (v0), SET_CORE_OPTIONS (v1) and SET_CORE_OPTIONS_V2,
 * all normalized into one table. Values come from the host and are validated like RetroArch does:
 * an unknown value falls back to the default.
 */
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

typedef struct recore_option_value {
    char *value;
    char *label;
} recore_option_value;

typedef struct recore_option {
    char *key;
    char *desc;
    char *info;
    char *category;
    recore_option_value *values;
    uint32_t value_count;
    uint32_t default_index;
    uint32_t current_index;
    bool visible;
} recore_option;

typedef struct recore_option_category {
    char *key;
    char *desc;
    char *info;
} recore_option_category;

typedef struct recore_pending_value {
    char *key;
    char *value;
} recore_pending_value;

static recore_option *g_options;
static uint32_t g_option_count;
static recore_option_category *g_categories;
static uint32_t g_category_count;
static recore_pending_value *g_pending;
static uint32_t g_pending_count;
static bool g_updated;
static retro_core_options_update_display_callback_t g_update_display;
static char *g_options_json;

static void recore_option_free_one(recore_option *option) {
    free(option->key);
    free(option->desc);
    free(option->info);
    free(option->category);
    for (uint32_t i = 0; i < option->value_count; i += 1u) {
        free(option->values[i].value);
        free(option->values[i].label);
    }
    free(option->values);
    memset(option, 0, sizeof(*option));
}

static void recore_options_clear_definitions(void) {
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        recore_option_free_one(&g_options[i]);
    }
    free(g_options);
    g_options = NULL;
    g_option_count = 0;
    for (uint32_t i = 0; i < g_category_count; i += 1u) {
        free(g_categories[i].key);
        free(g_categories[i].desc);
        free(g_categories[i].info);
    }
    free(g_categories);
    g_categories = NULL;
    g_category_count = 0;
}

void recore_options_free(void) {
    recore_options_clear_definitions();
    for (uint32_t i = 0; i < g_pending_count; i += 1u) {
        free(g_pending[i].key);
        free(g_pending[i].value);
    }
    free(g_pending);
    g_pending = NULL;
    g_pending_count = 0;
    g_updated = false;
    g_update_display = NULL;
    free(g_options_json);
    g_options_json = NULL;
}

static recore_option *recore_option_find(const char *key) {
    if (!key) {
        return NULL;
    }
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        if (strcmp(g_options[i].key, key) == 0) {
            return &g_options[i];
        }
    }
    return NULL;
}

static int32_t recore_option_value_index(const recore_option *option, const char *value) {
    if (!value) {
        return -1;
    }
    for (uint32_t i = 0; i < option->value_count; i += 1u) {
        if (strcmp(option->values[i].value, value) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

static const char *recore_pending_find(const char *key) {
    for (uint32_t i = 0; i < g_pending_count; i += 1u) {
        if (strcmp(g_pending[i].key, key) == 0) {
            return g_pending[i].value;
        }
    }
    return NULL;
}

/* Values chosen earlier (by the host, or before a re-registration) survive new definitions. */
typedef struct recore_previous_value {
    char *key;
    char *value;
} recore_previous_value;

static recore_previous_value *recore_options_snapshot(uint32_t *count) {
    *count = 0;
    if (g_option_count == 0) {
        return NULL;
    }
    recore_previous_value *values = (recore_previous_value *)calloc(g_option_count, sizeof(*values));
    if (!values) {
        return NULL;
    }
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        values[i].key = recore_strdup(g_options[i].key);
        values[i].value = recore_strdup(g_options[i].values[g_options[i].current_index].value);
    }
    *count = g_option_count;
    return values;
}

static void recore_options_finish_definitions(recore_previous_value *previous, uint32_t previous_count) {
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        recore_option *option = &g_options[i];
        option->current_index = option->default_index;
        const char *chosen = recore_pending_find(option->key);
        for (uint32_t p = 0; !chosen && p < previous_count; p += 1u) {
            if (previous[p].key && strcmp(previous[p].key, option->key) == 0) {
                chosen = previous[p].value;
            }
        }
        int32_t index = recore_option_value_index(option, chosen);
        if (index >= 0) {
            option->current_index = (uint32_t)index;
        }
    }
    for (uint32_t p = 0; p < previous_count; p += 1u) {
        free(previous[p].key);
        free(previous[p].value);
    }
    free(previous);
    g_updated = true;
    recore_event_push(RECORE_EVENT_OPTIONS_CHANGED, 0, 0, 0, NULL);
}

static bool recore_option_add_value(recore_option *option, const char *value, const char *label) {
    recore_option_value *next = (recore_option_value *)realloc(option->values, (option->value_count + 1u) * sizeof(*next));
    if (!next) {
        return false;
    }
    option->values = next;
    option->values[option->value_count].value = recore_strdup(value);
    option->values[option->value_count].label = label ? recore_strdup(label) : NULL;
    if (!option->values[option->value_count].value) {
        return false;
    }
    option->value_count += 1u;
    return true;
}

static recore_option *recore_option_append(void) {
    recore_option *next = (recore_option *)realloc(g_options, (g_option_count + 1u) * sizeof(*next));
    if (!next) {
        return NULL;
    }
    g_options = next;
    recore_option *option = &g_options[g_option_count++];
    memset(option, 0, sizeof(*option));
    option->visible = true;
    return option;
}

bool recore_options_set_v0(const struct retro_variable *variables) {
    uint32_t previous_count;
    recore_previous_value *previous = recore_options_snapshot(&previous_count);
    recore_options_clear_definitions();
    for (const struct retro_variable *variable = variables; variable && variable->key; variable += 1) {
        const char *separator = variable->value ? strchr(variable->value, ';') : NULL;
        if (!separator) {
            continue;
        }
        recore_option *option = recore_option_append();
        if (!option) {
            return false;
        }
        option->key = recore_strdup(variable->key);
        size_t desc_length = (size_t)(separator - variable->value);
        option->desc = (char *)malloc(desc_length + 1u);
        if (option->desc) {
            memcpy(option->desc, variable->value, desc_length);
            option->desc[desc_length] = '\0';
        }
        const char *cursor = separator + 1;
        while (*cursor == ' ') {
            cursor += 1;
        }
        while (*cursor) {
            const char *end = strchr(cursor, '|');
            size_t length = end ? (size_t)(end - cursor) : strlen(cursor);
            char *value = (char *)malloc(length + 1u);
            if (!value) {
                return false;
            }
            memcpy(value, cursor, length);
            value[length] = '\0';
            bool added = recore_option_add_value(option, value, NULL);
            free(value);
            if (!added) {
                return false;
            }
            if (!end) {
                break;
            }
            cursor = end + 1;
        }
        if (option->value_count == 0) {
            recore_option_free_one(option);
            g_option_count -= 1u;
        }
    }
    recore_options_finish_definitions(previous, previous_count);
    return true;
}

static bool recore_option_from_v1(recore_option *option, const char *key, const char *desc, const char *info,
                                  const char *category, const struct retro_core_option_value *values, const char *default_value) {
    option->key = recore_strdup(key);
    option->desc = recore_strdup(desc);
    option->info = info ? recore_strdup(info) : NULL;
    option->category = category ? recore_strdup(category) : NULL;
    if (!option->key) {
        return false;
    }
    for (uint32_t i = 0; i < RETRO_NUM_CORE_OPTION_VALUES_MAX && values[i].value; i += 1u) {
        if (!recore_option_add_value(option, values[i].value, values[i].label)) {
            return false;
        }
    }
    int32_t index = recore_option_value_index(option, default_value);
    option->default_index = index >= 0 ? (uint32_t)index : 0u;
    return option->value_count > 0;
}

bool recore_options_set_v1(const struct retro_core_option_definition *definitions) {
    uint32_t previous_count;
    recore_previous_value *previous = recore_options_snapshot(&previous_count);
    recore_options_clear_definitions();
    for (const struct retro_core_option_definition *definition = definitions; definition && definition->key; definition += 1) {
        recore_option *option = recore_option_append();
        if (!option) {
            return false;
        }
        if (!recore_option_from_v1(option, definition->key, definition->desc, definition->info, NULL, definition->values,
                                   definition->default_value)) {
            recore_option_free_one(option);
            g_option_count -= 1u;
        }
    }
    recore_options_finish_definitions(previous, previous_count);
    return true;
}

bool recore_options_set_v2(const struct retro_core_options_v2 *options) {
    if (!options) {
        return false;
    }
    uint32_t previous_count;
    recore_previous_value *previous = recore_options_snapshot(&previous_count);
    recore_options_clear_definitions();
    for (const struct retro_core_option_v2_category *category = options->categories; category && category->key; category += 1) {
        recore_option_category *next = (recore_option_category *)realloc(g_categories, (g_category_count + 1u) * sizeof(*next));
        if (!next) {
            return false;
        }
        g_categories = next;
        g_categories[g_category_count].key = recore_strdup(category->key);
        g_categories[g_category_count].desc = recore_strdup(category->desc);
        g_categories[g_category_count].info = category->info ? recore_strdup(category->info) : NULL;
        g_category_count += 1u;
    }
    for (const struct retro_core_option_v2_definition *definition = options->definitions; definition && definition->key; definition += 1) {
        recore_option *option = recore_option_append();
        if (!option) {
            return false;
        }
        /* prefer the categorized wording when the option sits in a category, as RetroArch does */
        bool categorized = definition->category_key && definition->desc_categorized;
        const char *desc = categorized ? definition->desc_categorized : definition->desc;
        const char *info = categorized && definition->info_categorized ? definition->info_categorized : definition->info;
        if (!recore_option_from_v1(option, definition->key, desc, info, definition->category_key, definition->values,
                                   definition->default_value)) {
            recore_option_free_one(option);
            g_option_count -= 1u;
        }
    }
    recore_options_finish_definitions(previous, previous_count);
    return true;
}

bool recore_options_get(struct retro_variable *variable) {
    if (!variable) {
        return false;
    }
    recore_option *option = recore_option_find(variable->key);
    if (!option) {
        variable->value = NULL;
        return false;
    }
    variable->value = option->values[option->current_index].value;
    return true;
}

bool recore_options_take_update(void) {
    bool updated = g_updated;
    g_updated = false;
    return updated;
}

bool recore_options_set_visible(const struct retro_core_option_display *display) {
    if (!display) {
        return false;
    }
    recore_option *option = recore_option_find(display->key);
    if (option && option->visible != display->visible) {
        option->visible = display->visible;
        recore_event_push(RECORE_EVENT_OPTIONS_CHANGED, 0, 0, 0, NULL);
    }
    return true;
}

void recore_options_set_update_display_callback(retro_core_options_update_display_callback_t callback) {
    g_update_display = callback;
}

static bool recore_pending_store(const char *key, const char *value) {
    for (uint32_t i = 0; i < g_pending_count; i += 1u) {
        if (strcmp(g_pending[i].key, key) == 0) {
            char *copy = recore_strdup(value);
            if (!copy) {
                return false;
            }
            free(g_pending[i].value);
            g_pending[i].value = copy;
            return true;
        }
    }
    recore_pending_value *next = (recore_pending_value *)realloc(g_pending, (g_pending_count + 1u) * sizeof(*next));
    if (!next) {
        return false;
    }
    g_pending = next;
    g_pending[g_pending_count].key = recore_strdup(key);
    g_pending[g_pending_count].value = recore_strdup(value);
    if (!g_pending[g_pending_count].key || !g_pending[g_pending_count].value) {
        free(g_pending[g_pending_count].key);
        free(g_pending[g_pending_count].value);
        return false;
    }
    g_pending_count += 1u;
    return true;
}

bool recore_options_set_value(const char *key, const char *value) {
    if (!key || !value) {
        return false;
    }
    /* remembered either way, so the value also applies if the core re-registers its options */
    if (!recore_pending_store(key, value)) {
        return false;
    }
    recore_option *option = recore_option_find(key);
    if (!option) {
        return true;
    }
    int32_t index = recore_option_value_index(option, value);
    if (index < 0) {
        return false;
    }
    if ((uint32_t)index != option->current_index) {
        option->current_index = (uint32_t)index;
        g_updated = true;
        if (g_update_display) {
            g_update_display();
        }
    }
    return true;
}

RECORE_API int recore_option_set(const char *key, const char *value) {
    return recore_options_set_value(key, value) ? RECORE_OK : RECORE_E_ARGUMENT;
}

RECORE_API const char *recore_option_get(const char *key) {
    recore_option *option = recore_option_find(key);
    return option ? option->values[option->current_index].value : NULL;
}

RECORE_API const char *recore_options_json(void) {
    recore_json json;
    recore_json_init(&json);
    recore_json_raw(&json, "{");
    recore_json_key(&json, "categories");
    recore_json_raw(&json, "[");
    for (uint32_t i = 0; i < g_category_count; i += 1u) {
        recore_json_item(&json);
        recore_json_raw(&json, "{");
        recore_json_key(&json, "key");
        recore_json_string(&json, g_categories[i].key);
        recore_json_key(&json, "desc");
        recore_json_string(&json, g_categories[i].desc);
        recore_json_key(&json, "info");
        recore_json_string(&json, g_categories[i].info);
        recore_json_raw(&json, "}");
    }
    recore_json_raw(&json, "]");
    recore_json_key(&json, "options");
    recore_json_raw(&json, "[");
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        const recore_option *option = &g_options[i];
        recore_json_item(&json);
        recore_json_raw(&json, "{");
        recore_json_key(&json, "key");
        recore_json_string(&json, option->key);
        recore_json_key(&json, "desc");
        recore_json_string(&json, option->desc);
        recore_json_key(&json, "info");
        recore_json_string(&json, option->info);
        recore_json_key(&json, "category");
        recore_json_string(&json, option->category);
        recore_json_key(&json, "default");
        recore_json_string(&json, option->values[option->default_index].value);
        recore_json_key(&json, "value");
        recore_json_string(&json, option->values[option->current_index].value);
        recore_json_key(&json, "visible");
        recore_json_bool(&json, option->visible);
        recore_json_key(&json, "values");
        recore_json_raw(&json, "[");
        for (uint32_t v = 0; v < option->value_count; v += 1u) {
            recore_json_item(&json);
            recore_json_raw(&json, "{");
            recore_json_key(&json, "value");
            recore_json_string(&json, option->values[v].value);
            recore_json_key(&json, "label");
            recore_json_string(&json, option->values[v].label);
            recore_json_raw(&json, "}");
        }
        recore_json_raw(&json, "]}");
    }
    recore_json_raw(&json, "]}");
    return recore_json_finish(&json, &g_options_json);
}

RECORE_API uint64_t recore_options_hash(void) {
    uint64_t hash = 0;
    for (uint32_t i = 0; i < g_option_count; i += 1u) {
        const recore_option *option = &g_options[i];
        const char *value = option->values[option->current_index].value;
        hash = recore_hash(hash, option->key, strlen(option->key) + 1u);
        hash = recore_hash(hash, value, strlen(value) + 1u);
    }
    return hash;
}
