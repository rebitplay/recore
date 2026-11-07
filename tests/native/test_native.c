/* Native tests of the Recore layer against tests/native/stub_core.c. Run with tools/test-native.sh. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "libretro.h"
#include "recore.h"

const char *stub_speed(void);
uint32_t stub_counter(void);
int16_t stub_last_buttons(void);
int16_t stub_last_analog_x(void);
int16_t stub_last_pointer_x(void);
int16_t stub_last_mouse_dx(void);
int16_t stub_last_key_a(void);
void stub_set_dupe_next(bool dupe);
void stub_set_audio(double sample_rate, unsigned frames_per_run);
int stub_cheats_set(void);
const char *stub_disk_path(unsigned index);
int stub_mic_frames(void);
int16_t stub_mic_last(void);
extern unsigned stub_last_port_device[8];
extern int stub_keyboard_events;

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

static void load_stub(void) {
    void *content = recore_alloc(16);
    memset(content, 1, 16);
    CHECK(recore_load_game("/content/My Game.STUB", content, 16) == RECORE_OK);
}

static void test_lifecycle_and_info(void) {
    CHECK(strcmp(recore_abi_version(), "recore-abi-1") == 0);
    CHECK(recore_init() == RECORE_OK);
    CHECK(recore_init() == RECORE_OK); /* idempotent */
    CHECK(recore_needs_file("/content/game.stub") == 0);
    CHECK(recore_needs_file("/content/disc.BIN") == 1); /* override, case-insensitive */
    CHECK(recore_needs_file("/content/noext") == 0);
    CHECK(recore_is_loaded() == 0);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_E_STATE);
    CHECK(recore_load_game("", NULL, 0) == RECORE_E_ARGUMENT);
    CHECK(recore_load_game("/content/x.stub", NULL, 0) == RECORE_E_ARGUMENT); /* data needed */

    /* a value set before the core registers it is applied at registration; invalid ones are not */
    CHECK(recore_option_set("stub_speed", "fast") == RECORE_OK);
    CHECK(strcmp(recore_option_get("stub_speed"), "fast") == 0);
    CHECK(recore_option_set("stub_speed", "warp") == RECORE_E_ARGUMENT);
    CHECK(strcmp(recore_option_get("stub_speed"), "fast") == 0);

    load_stub();
    CHECK(recore_is_loaded() == 1);
    CHECK(strcmp(stub_speed(), "fast") == 0);

    const recore_av_info *av = recore_av();
    CHECK(av->struct_size == sizeof(recore_av_info));
    CHECK(av->base_width == 4 && av->base_height == 3);
    CHECK(av->fps > 60.09 && av->fps < 60.1);
    CHECK(av->sample_rate == 44100.0);
    CHECK(av->changed == 0);

    const char *info = recore_info_json();
    CHECK(strstr(info, "\"abi\":\"recore-abi-1\"") != NULL);
    CHECK(strstr(info, "\"libraryName\":\"Stub\"") != NULL);
    CHECK(strstr(info, "\"needFullpath\":false") != NULL);
    CHECK(strstr(info, "\"keyboard\":true") != NULL);
    CHECK(strstr(info, "\"pixelFormat\":2") != NULL);
    CHECK(strstr(info, "{\"port\":1,\"types\":[{\"id\":1,\"desc\":\"Pad\"},{\"id\":2,\"desc\":\"Mouse\"}]}") != NULL);
    CHECK(strstr(info, "\"description\":\"A \\\"quoted\\\"\"") != NULL);
    CHECK((recore_capabilities() & RECORE_CAP_SERIALIZE) != 0);
    CHECK((recore_capabilities() & RECORE_CAP_KEYBOARD) != 0);
    CHECK(stub_last_port_device[0] == RETRO_DEVICE_JOYPAD);
}

static void test_options(void) {
    const char *json = recore_options_json();
    CHECK(strstr(json, "\"categories\":[{\"key\":\"video\",\"desc\":\"Video\",\"info\":\"Video settings\"}]") != NULL);
    /* categorized wording is used for options in a category */
    CHECK(strstr(json, "\"key\":\"stub_speed\",\"desc\":\"Video > Speed\"") != NULL);
    CHECK(strstr(json, "\"default\":\"normal\",\"value\":\"fast\",\"visible\":true") != NULL);
    CHECK(strstr(json, "\"key\":\"stub_hidden\"") != NULL);
    CHECK(strstr(json, "\"visible\":false") != NULL);
    CHECK(strstr(json, "{\"value\":\"normal\",\"label\":null}") != NULL);

    uint64_t before = recore_options_hash();
    CHECK(recore_option_set("stub_speed", "slow") == RECORE_OK);
    CHECK(recore_options_hash() != before);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(strcmp(stub_speed(), "slow") == 0); /* GET_VARIABLE_UPDATE reported the change */
}

static void test_video_and_dupes(void) {
    recore_frame_info *frame = recore_frame();
    CHECK(frame->struct_size == sizeof(recore_frame_info));
    uint32_t serial = frame->serial;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(frame->serial == serial + 1u);
    CHECK(frame->width == 4 && frame->height == 3);
    CHECK(frame->pitch == 8); /* tight copy of a 16-byte core pitch */
    CHECK(frame->pixel_format == RETRO_PIXEL_FORMAT_RGB565);
    const uint16_t *pixels = (const uint16_t *)(uintptr_t)frame->data;
    uint32_t counter = stub_counter();
    CHECK(pixels[0] == (uint16_t)(counter * 100u));
    CHECK(pixels[1 * 4 + 3] == (uint16_t)(counter * 100u + 13u)); /* row 1, x 3: padding skipped */

    stub_set_dupe_next(true);
    serial = frame->serial;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(frame->serial == serial); /* dupe: nothing copied */
    stub_set_dupe_next(false);

    serial = frame->serial;
    CHECK(recore_run_frame(RECORE_RUN_AUDIO) == RECORE_OK); /* video off */
    CHECK(frame->serial == serial);
    CHECK(frame->frame == stub_counter());
}

static void test_audio(void) {
    recore_audio_clear();
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(recore_audio_available() == 735);
    CHECK(recore_audio_read(100) == 100);
    int16_t *buffer = recore_audio_buffer();
    CHECK(buffer[0] == 0 && buffer[1] == 0 && buffer[2] == 1 && buffer[3] == -1);
    CHECK(recore_audio_available() == 635);

    recore_audio_clear();
    CHECK(recore_run_frame(RECORE_RUN_VIDEO) == RECORE_OK); /* audio off */
    CHECK(recore_audio_available() == 0);

    /* overflow keeps the newest frames */
    for (int i = 0; i < 60; i += 1) {
        recore_run_frame(RECORE_RUN_ALL);
    }
    CHECK(recore_audio_available() == 32768);
    CHECK(recore_audio_read(8192) == 8192);
    buffer = recore_audio_buffer();
    int16_t first = buffer[0];
    CHECK(first == (int16_t)((60 * 735 - 32768) % 735));
    recore_audio_clear();

    /* a core at half the Game Boy clock (SameBoy) outputs more than the default ring per frame:
     * the ring grows to two video frames of audio, keeping what was queued, and loses nothing */
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(recore_audio_read(5) == 5);
    stub_set_audio(2097152.0, 35112u);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(recore_audio_available() == 730u + 35112u);
    CHECK(recore_audio_read(8192) == 8192);
    buffer = recore_audio_buffer();
    CHECK(buffer[0] == 5 && buffer[1] == -5);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(recore_audio_available() == 730u + 2u * 35112u - 8192u);
    uint32_t total = 0;
    int16_t last = 0;
    for (uint32_t read = recore_audio_read(8192); read; read = recore_audio_read(8192)) {
        total += read;
        last = recore_audio_buffer()[(read - 1u) * 2u];
    }
    CHECK(total == 730u + 2u * 35112u - 8192u);
    CHECK(last == (int16_t)35111);
    stub_set_audio(44100.0, 735u);
    recore_audio_clear();
}

static void test_input(void) {
    recore_port_input *ports = recore_input_block();
    CHECK(ports[0].struct_size == sizeof(recore_port_input));
    ports[0].buttons = (1u << RETRO_DEVICE_ID_JOYPAD_A) | (1u << RETRO_DEVICE_ID_JOYPAD_R3);
    ports[0].analog[0] = -12345;
    ports[1].pointer_x = 777;
    ports[2].mouse_dx = -5;
    CHECK(recore_key_event(1, RETROK_a, 'a', 0) == RECORE_OK);
    CHECK(recore_key_event(1, RETROK_LAST, 0, 0) == RECORE_E_ARGUMENT);
    int events_before = stub_keyboard_events;
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(stub_last_buttons() == (int16_t)((1u << RETRO_DEVICE_ID_JOYPAD_A) | (1u << RETRO_DEVICE_ID_JOYPAD_R3)));
    CHECK(stub_last_analog_x() == -12345);
    CHECK(stub_last_pointer_x() == 777);
    CHECK(stub_last_mouse_dx() == -5);
    CHECK(stub_last_key_a() == 1);
    CHECK(stub_keyboard_events == events_before + 1);
    CHECK(recore_key_event(0, RETROK_a, 'a', 0) == RECORE_OK);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(stub_last_key_a() == 0);
    /* state only: polling sees the key, the keyboard callback does not run (RetroArch outside game focus) */
    events_before = stub_keyboard_events;
    CHECK(recore_key_event_ex(1, RETROK_a, 'a', 0, RECORE_KEY_STATE_ONLY) == RECORE_OK);
    CHECK(recore_key_event_ex(1, RETROK_a, 'a', 0, 2) == RECORE_E_ARGUMENT);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(stub_last_key_a() == 1);
    CHECK(stub_keyboard_events == events_before);
    CHECK(recore_key_event_ex(0, RETROK_a, 'a', 0, 0) == RECORE_OK);
    CHECK(recore_run_frame(RECORE_RUN_ALL) == RECORE_OK);
    CHECK(stub_last_key_a() == 0);
    CHECK(stub_keyboard_events == events_before + 1);
    CHECK(recore_controller_set(1, RETRO_DEVICE_MOUSE) == RECORE_OK);
    CHECK(stub_last_port_device[1] == RETRO_DEVICE_MOUSE);
    CHECK(recore_controller_set(8, RETRO_DEVICE_MOUSE) == RECORE_E_ARGUMENT);
    memset(ports, 0, sizeof(recore_port_input) * 3);
    ports[0].struct_size = ports[1].struct_size = ports[2].struct_size = sizeof(recore_port_input);
}

static void test_states_and_slots(void) {
    uint32_t size = recore_state_size();
    CHECK(size > 0);
    uint8_t *state = (uint8_t *)malloc(size);
    CHECK(recore_state_save(state, size) == size);
    CHECK(recore_state_save(state, size - 1u) == 0);
    uint64_t hash = recore_state_hash(0);
    CHECK(hash != 0);
    /* the slack the core leaves unwritten never changes the hash or the state bytes */
    uint8_t *dirty = (uint8_t *)malloc(size);
    memset(dirty, 0xab, size);
    CHECK(recore_state_save(dirty, size) == size);
    CHECK(dirty[size - 1] == 0);
    CHECK(memcmp(dirty, state, size) == 0);
    free(dirty);
    CHECK(recore_state_hash(0) == hash);
    CHECK(recore_state_hash(1) != hash); /* seeded */
    uint32_t counter = stub_counter();
    recore_run_frame(RECORE_RUN_ALL);
    CHECK(recore_state_hash(0) != hash);
    CHECK(recore_state_load(state, size) == RECORE_OK);
    CHECK(stub_counter() == counter);
    CHECK(recore_state_hash(0) == hash);
    CHECK(recore_state_load(state, size - 1u) == RECORE_E_CORE);
    free(state);

    CHECK(recore_slots_configure(0) == RECORE_E_ARGUMENT);
    CHECK(recore_slots_configure(65) == RECORE_E_ARGUMENT);
    CHECK(recore_slots_configure(4) == RECORE_OK);
    CHECK(recore_slot_size() == size);
    CHECK(recore_slot_load(0) == RECORE_E_ARGUMENT); /* empty */
    CHECK(recore_slot_save(0) == RECORE_OK);
    uint64_t frame = recore_frame()->frame;
    CHECK(recore_slot_frame(0) == frame);
    uint64_t slot_hash = recore_slot_hash(0, 0);
    CHECK(slot_hash != 0);
    CHECK(recore_slot_data(0) != NULL);
    CHECK(recore_slot_data(1) == NULL);
    recore_run_frame(RECORE_RUN_ALL);
    recore_run_frame(RECORE_RUN_ALL);
    CHECK(recore_frame()->frame == frame + 2u);
    CHECK(recore_slot_load(0) == RECORE_OK);
    CHECK(recore_frame()->frame == frame);
    CHECK(recore_slot_save(1) == RECORE_OK);
    CHECK(recore_slot_hash(1, 0) == slot_hash);
}

static void test_memory_cheats_events(void) {
    CHECK(recore_memory_size(RETRO_MEMORY_SAVE_RAM) == 64);
    const uint8_t *sram = (const uint8_t *)recore_memory_data(RETRO_MEMORY_SAVE_RAM);
    CHECK(sram && sram[0] == 0x5a && sram[63] == 0x5a);
    CHECK(recore_memory_data(RETRO_MEMORY_VIDEO_RAM) == NULL);

    CHECK(recore_cheat_set(0, 1, "") == RECORE_E_ARGUMENT);
    CHECK(recore_cheat_set(0, 1, "CODE") == RECORE_OK);
    CHECK(stub_cheats_set() == 1);
    CHECK(recore_cheat_reset() == RECORE_OK);
    CHECK(stub_cheats_set() == 0);

    bool saw_message = false;
    bool saw_log = false;
    for (const recore_event *event; (event = recore_event_next()) != NULL; recore_event_pop()) {
        CHECK(event->struct_size == sizeof(recore_event));
        if (event->type == RECORE_EVENT_MESSAGE && strcmp(event->text, "hello") == 0) {
            saw_message = event->a == 2000;
        }
        if (event->type == RECORE_EVENT_LOG && strcmp(event->text, "stub warning 7") == 0) {
            saw_log = event->a == RETRO_LOG_WARN;
        }
    }
    CHECK(saw_message);
    CHECK(saw_log);
    CHECK(recore_event_next() == NULL);
}

/* Buffered stdio writes (PUAE's redirected floppies) reach the file only after recore_saves_flush. */
static void test_saves_flush(void) {
    const char *path = "/tmp/recore-saves-flush-test.bin";
    remove(path);
    FILE *file = fopen(path, "wb");
    CHECK(file != NULL);
    if (!file) {
        return;
    }
    static char buffer[4096];
    CHECK(setvbuf(file, buffer, _IOFBF, sizeof(buffer)) == 0);
    CHECK(fwrite("disk", 1, 4, file) == 4);
    struct stat info;
    CHECK(stat(path, &info) == 0 && info.st_size == 0);
    CHECK(recore_saves_flush() == RECORE_OK);
    CHECK(stat(path, &info) == 0 && info.st_size == 4);
    FILE *probe = fopen(path, "rb");
    char read_back[4] = {0};
    CHECK(probe && fread(read_back, 1, 4, probe) == 4 && memcmp(read_back, "disk", 4) == 0);
    if (probe) {
        fclose(probe);
    }
    fclose(file);
    remove(path);
}

/* tools/test-native.sh builds with RECORE_RA_CONSOLE_ID=4, the content rule "0x3&0x80:6" and the
 * extension rule "color:7" */
static void test_ra_console_by_content(void) {
    CHECK(strstr(recore_info_json(), "\"raConsoleId\":4") != NULL);
    CHECK(strstr(recore_info_json(), "\"raGameConsoleId\":4") != NULL); /* byte 3 is 0x01 */
    recore_unload();
    CHECK(strstr(recore_info_json(), "\"raGameConsoleId\":0") != NULL);

    uint8_t *content = recore_alloc(16);
    memset(content, 1, 16);
    content[3] = 0x80;
    CHECK(recore_load_game("/content/Color.stub", content, 16) == RECORE_OK);
    CHECK(strstr(recore_info_json(), "\"raGameConsoleId\":6") != NULL);
    recore_unload();

    content = recore_alloc(16);
    memset(content, 1, 16);
    CHECK(recore_load_game("/content/Game.COLOR", content, 16) == RECORE_OK);
    CHECK(strstr(recore_info_json(), "\"raGameConsoleId\":7") != NULL);
    recore_unload();

    content = recore_alloc(3); /* shorter than the rule's offset */
    memset(content, 0x80, 3);
    CHECK(recore_load_game("/content/Short.stub", content, 3) == RECORE_OK);
    CHECK(strstr(recore_info_json(), "\"raGameConsoleId\":4") != NULL);
    recore_unload();
    load_stub();
}

static void test_disk_control(void) {
    CHECK((recore_capabilities() & RECORE_CAP_DISK_CONTROL) != 0);
    CHECK(recore_disk_count() == 2);
    CHECK(recore_disk_index() == 0);
    CHECK(recore_disk_ejected() == 0);
    CHECK(strcmp(recore_disk_label(1), "disc-b.bin") == 0);
    CHECK(strcmp(recore_disk_label(9), "") == 0);

    /* RetroArch's rule: the index changes only with the tray open */
    CHECK(recore_disk_set_index(1) == RECORE_E_STATE);
    CHECK(recore_disk_index() == 0);
    CHECK(recore_disk_eject(1) == RECORE_OK);
    CHECK(recore_disk_ejected() == 1);
    CHECK(recore_disk_set_index(3) == RECORE_E_ARGUMENT);
    CHECK(recore_disk_set_index(2) == RECORE_OK); /* count = no disk */
    CHECK(recore_disk_set_index(1) == RECORE_OK);
    CHECK(recore_disk_eject(0) == RECORE_OK);
    CHECK(recore_disk_ejected() == 0);
    CHECK(recore_disk_index() == 1);

    CHECK(recore_disk_add() == RECORE_OK);
    CHECK(recore_disk_count() == 3);
    CHECK(strcmp(recore_disk_label(2), "") == 0);
    CHECK(recore_disk_replace(2, "/content/disc-c.cue") == RECORE_OK);
    CHECK(strcmp(stub_disk_path(2), "/content/disc-c.cue") == 0);
    CHECK(strcmp(recore_disk_label(2), "disc-c.cue") == 0);
    CHECK(recore_disk_replace(3, "/content/x.bin") == RECORE_E_ARGUMENT);
    CHECK(recore_disk_replace(2, NULL) == RECORE_OK);
    CHECK(strcmp(stub_disk_path(2), "") == 0);
    CHECK(recore_disk_add() == RECORE_OK);
    CHECK(recore_disk_add() == RECORE_E_CORE); /* the core's table is full */
}

bool recore_environment(unsigned cmd, void *data);

/* Software artifacts (built without RECORE_HW_RENDER) refuse hardware rendering and link no GL. */
static void test_no_hw_render(void) {
    CHECK((recore_capabilities() & RECORE_CAP_HW_RENDER) == 0);
    CHECK(recore_hw_attach() == RECORE_E_UNSUPPORTED);
    CHECK(recore_hw_context_lost() == RECORE_E_UNSUPPORTED);
    CHECK(recore_hw_context_restored() == RECORE_E_UNSUPPORTED);
    CHECK(recore_hw_capture() == NULL);
    CHECK(recore_hw()->struct_size == sizeof(recore_hw_info));
    CHECK(recore_hw()->state == RECORE_HW_NONE);
    struct retro_hw_render_callback hw;
    memset(&hw, 0, sizeof(hw));
    hw.context_type = RETRO_HW_CONTEXT_OPENGLES3;
    CHECK(!recore_environment(RETRO_ENVIRONMENT_SET_HW_RENDER, &hw));
    CHECK(hw.get_current_framebuffer == NULL);
    unsigned preferred = 0;
    CHECK(!recore_environment(RETRO_ENVIRONMENT_GET_PREFERRED_HW_RENDER, &preferred));
    CHECK(!recore_environment(RETRO_ENVIRONMENT_SET_HW_SHARED_CONTEXT, NULL));
    CHECK(recore_frame()->hw_rendered == 0);
}

static void test_mic_extension(void) {
    CHECK((recore_capabilities() & RECORE_CAP_EXT_MIC) != 0);
    CHECK(strstr(recore_info_json(), "\"micSampleRate\":44100") != NULL);
    const int16_t pcm[3] = {100, -200, 300};
    CHECK(recore_ext_mic_push(NULL, 3) == RECORE_E_ARGUMENT);
    CHECK(recore_ext_mic_push(pcm, 3) == RECORE_OK);
    CHECK(stub_mic_frames() == 0); /* inactive: the core drops it */
    CHECK(recore_ext_mic_set_active(1) == RECORE_OK);
    CHECK(recore_ext_mic_push(pcm, 3) == RECORE_OK);
    CHECK(recore_ext_mic_push(pcm, 0) == RECORE_OK);
    CHECK(stub_mic_frames() == 3 && stub_mic_last() == 300);
    CHECK(recore_ext_mic_set_active(0) == RECORE_OK);
    CHECK(stub_mic_frames() == 0);
}

/* Artifacts without link-mgba: every link export answers "unsupported", and the ROM is still freed. */
static void test_no_link_extension(void) {
    CHECK((recore_capabilities() & (RECORE_CAP_EXT_LINK_MGBA | RECORE_CAP_EXT_MULTI)) == 0);
    CHECK(strstr(recore_info_json(), "\"link\"") == NULL);
    CHECK(strcmp(recore_ext_link_version(), "") == 0);
    CHECK(recore_ext_link_open(2, 0) == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_load(0, recore_alloc(64), 64, NULL, 0) == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_run(RECORE_LINK_RUN_VIDEO) == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_close() == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_logical_frame() == RECORE_LINK_FRAME_NONE);
    CHECK(recore_ext_link_frame(0) == NULL);
    CHECK(recore_ext_link_state_size() == 0);
    CHECK(recore_ext_link_slots_configure(8) == RECORE_E_UNSUPPORTED);
    CHECK(recore_ext_link_slot_data(0) == NULL);
    CHECK(recore_ext_link_save_data(0) == NULL);
    CHECK(recore_ext_link_last_error() == RECORE_LINK_ERROR_UNSUPPORTED);
    CHECK(recore_is_loaded() == 1); /* single player is untouched */
}

static void test_reload_and_deinit(void) {
    recore_unload();
    CHECK(recore_is_loaded() == 0);
    CHECK(recore_state_size() == 0);
    CHECK(recore_slot_data(0) == NULL);
    load_stub();
    CHECK(strcmp(stub_speed(), "slow") == 0); /* values survive a reload */
    recore_deinit();
    CHECK(recore_is_loaded() == 0);
    CHECK(recore_disk_count() == 0);
    CHECK(recore_disk_ejected() == RECORE_E_UNSUPPORTED);
    CHECK(recore_disk_set_index(0) == RECORE_E_UNSUPPORTED);
    CHECK(recore_init() == RECORE_OK);
    CHECK(recore_disk_count() == 2); /* registered again by retro_init */
    load_stub();
    recore_deinit();
}

int main(void) {
    test_lifecycle_and_info();
    test_options();
    test_video_and_dupes();
    test_audio();
    test_input();
    test_states_and_slots();
    test_memory_cheats_events();
    test_saves_flush();
    test_ra_console_by_content();
    test_disk_control();
    test_no_hw_render();
    test_mic_extension();
    test_no_link_extension();
    test_reload_and_deinit();
    CHECK(recore_ext_mic_push((const int16_t *)"\0\0", 1) == RECORE_E_STATE); /* after deinit */
    if (g_failures) {
        fprintf(stderr, "%d of %d checks failed\n", g_failures, g_checks);
        return 1;
    }
    printf("native: %d checks passed\n", g_checks);
    return 0;
}
