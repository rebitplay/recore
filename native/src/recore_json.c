/* A small growable string builder for the JSON the native layer hands to the host. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "recore_internal.h"

void recore_copy_string(char *destination, size_t capacity, const char *source) {
    if (!destination || capacity == 0) {
        return;
    }
    if (!source) {
        destination[0] = '\0';
        return;
    }
    size_t length = strlen(source);
    if (length >= capacity) {
        length = capacity - 1u;
    }
    memcpy(destination, source, length);
    destination[length] = '\0';
}

char *recore_strdup(const char *source) {
    size_t length = source ? strlen(source) : 0;
    char *copy = (char *)malloc(length + 1u);
    if (!copy) {
        return NULL;
    }
    if (length > 0) {
        memcpy(copy, source, length);
    }
    copy[length] = '\0';
    return copy;
}

void recore_json_init(recore_json *json) {
    memset(json, 0, sizeof(*json));
}

void recore_json_free(recore_json *json) {
    free(json->data);
    memset(json, 0, sizeof(*json));
}

static bool recore_json_reserve(recore_json *json, size_t extra) {
    if (json->failed) {
        return false;
    }
    size_t needed = json->length + extra + 1u;
    if (needed <= json->capacity) {
        return true;
    }
    size_t capacity = json->capacity ? json->capacity : 256u;
    while (capacity < needed) {
        capacity *= 2u;
    }
    char *next = (char *)realloc(json->data, capacity);
    if (!next) {
        json->failed = true;
        return false;
    }
    json->data = next;
    json->capacity = capacity;
    return true;
}

static void recore_json_append(recore_json *json, const char *text, size_t length) {
    if (!recore_json_reserve(json, length)) {
        return;
    }
    memcpy(json->data + json->length, text, length);
    json->length += length;
    json->data[json->length] = '\0';
}

void recore_json_raw(recore_json *json, const char *text) {
    if (text) {
        recore_json_append(json, text, strlen(text));
    }
}

void recore_json_string(recore_json *json, const char *text) {
    if (!text) {
        recore_json_raw(json, "null");
        return;
    }
    recore_json_append(json, "\"", 1u);
    for (const unsigned char *cursor = (const unsigned char *)text; *cursor; cursor += 1) {
        unsigned char value = *cursor;
        switch (value) {
        case '"':
            recore_json_append(json, "\\\"", 2u);
            break;
        case '\\':
            recore_json_append(json, "\\\\", 2u);
            break;
        case '\n':
            recore_json_append(json, "\\n", 2u);
            break;
        case '\r':
            recore_json_append(json, "\\r", 2u);
            break;
        case '\t':
            recore_json_append(json, "\\t", 2u);
            break;
        default:
            if (value < 0x20u) {
                char escaped[8];
                snprintf(escaped, sizeof(escaped), "\\u%04x", value);
                recore_json_append(json, escaped, 6u);
            } else {
                /* UTF-8 passes through unchanged */
                recore_json_append(json, (const char *)cursor, 1u);
            }
        }
    }
    recore_json_append(json, "\"", 1u);
}

void recore_json_key(recore_json *json, const char *key) {
    if (json->length > 0) {
        char last = json->data[json->length - 1u];
        if (last != '{' && last != '[' && last != ',') {
            recore_json_append(json, ",", 1u);
        }
    }
    recore_json_string(json, key);
    recore_json_append(json, ":", 1u);
}

void recore_json_item(recore_json *json) {
    if (json->length > 0) {
        char last = json->data[json->length - 1u];
        if (last != '[' && last != ',') {
            recore_json_append(json, ",", 1u);
        }
    }
}

void recore_json_uint(recore_json *json, uint64_t value) {
    char text[32];
    snprintf(text, sizeof(text), "%llu", (unsigned long long)value);
    recore_json_raw(json, text);
}

void recore_json_int(recore_json *json, int64_t value) {
    char text[32];
    snprintf(text, sizeof(text), "%lld", (long long)value);
    recore_json_raw(json, text);
}

void recore_json_double(recore_json *json, double value) {
    char text[48];
    if (value != value) {
        recore_json_raw(json, "null");
        return;
    }
    snprintf(text, sizeof(text), "%.17g", value);
    recore_json_raw(json, text);
}

void recore_json_bool(recore_json *json, bool value) {
    recore_json_raw(json, value ? "true" : "false");
}

const char *recore_json_finish(recore_json *json, char **owner) {
    if (json->failed || !json->data) {
        recore_json_free(json);
        return "";
    }
    free(*owner);
    *owner = json->data;
    json->data = NULL;
    json->length = 0;
    json->capacity = 0;
    return *owner;
}
