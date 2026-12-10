# RetroArch features rebit-client relies on

Wave 0 inventory (2026-11-06): every RetroArch config key and input path the client uses today,
and what owns it on Recore. Sources: `rebit-client/src/console/hooks/use-emulator.ts`
(`defaultRetroarchConfig`, `buildRetroarchCoreConfig`), `use-settings-store.ts`,
`gamepad-profiles.ts`, `keyboard-controls.ts`, `gamepad-controls.ts`, `emulator.ts`.

## Input

| Today | On Recore |
| --- | --- |
| Keyboard binds `input_player1_*` (W/A/S/D, K, J…) | Read by the client's `keyboard-controls` → `ControlsManager` → `ControlsBridge` → `RecoreEmulator.pressDown/Up`. RetroArch never needed its own copy. |
| Gamepad binds `input_player1_*_btn` / `_axis` | Read by the client's `gamepad-controls` (Gamepad API) → same path. RetroArch's copies were redundant (autodetect off). Verified with a virtual gamepad. |
| Gamepad hotkeys `input_gamepad_quick_save_btn`, `_quick_load_btn`, `_fast_forward_btn`, `_slow_motion_btn` | Handled by `gamepad-controls` through the console store, not by RetroArch. Same on Recore. |
| Quick actions `input_quick_save`, `input_quick_load`, `input_slow_motion`, `input_chat` | Console store / `keyboard-controls`. Same on Recore. |
| Netplay player 2–4 binds (`buildNetplayPlayerBindings`) | RetroArch-only (netplay keyboard pool). Recore takes ports directly (`player` → port). |
| `input_player1_analog_dpad_mode`, N64 d-pad→stick binds | Wave 3/5: Recore writes real analog values into the input block. |
| `input_auto_game_focus`, `setGameFocus` (computer keyboard mode) | Not needed: Recore receives keys only where the console sends them (`keyboardDown/Up`). |
| Right-stick ids `r_x_plus`… (N64 C-buttons) | `RecoreEmulator` maps them to the right analog axes. |

## Speed, pause, audio

| Today | On Recore |
| --- | --- |
| `fastforward_ratio`, `FAST_FORWARD` toggle | `RecoreEmulator.setFastForwardRatio` / `toggleFastForward` → runner speed. Same toggle semantics. |
| `slowmotion_ratio`, `SLOWMOTION` toggle | Same, `sendCommand('SLOWMOTION')`. |
| `input_toggle/hold_*` set to `nul` | Not needed (the store owns speed). |
| `_cmd_pause/_cmd_unpause`, `PAUSE_TOGGLE` | `cmdPause/cmdUnpause`. |
| `_cmd_set_volume`, `audio_volume` | `setVolume` → AudioWorklet gain. |
| `video_hard_sync`, `vrr_runloop_enable` | Not needed: the runner paces frames itself (vsync lock or accumulator). |

## Video

| Today | On Recore |
| --- | --- |
| Shader presets (`.glslp`, 35 presets) | `ShaderChain` on WebGL2; switches in place (RetroArch relaunched). All 35 compile and draw. |
| `video_smooth` | Renderer `smooth` (nearest by default, as today). |
| `video_crop_overscan: false`, `video_scale` | Core options decide cropping (fceumm crops 8 lines by default on both runtimes); the renderer fits the core's aspect ratio. |
| `preserveDrawingBuffer` patch for thumbnails | Not needed: thumbnails and screenshots come from the frame in WASM memory. |
| `video_gpu_screenshot: false` | Same behaviour: screenshots are the raw frame. |
| Stream capture (`_rebit_set_video_capture_enabled`, `rebitOnVideoFrame`) | `RecoreEmulator.rawVideoModule()`, the same interface; frames come from the Worker. |

## Saves and states

| Today | On Recore |
| --- | --- |
| `_rebit_save_state_info` / `_rebit_load_state` (RASTATE) | `recore_state_save/load` + RASTATE codec in the host (MEM, ACHV). Reads RZIP, RASTATE, raw. Verified both ways with RetroArch and with `fceumm_lockstep`. |
| `savestate_thumbnail_enable: false` | Thumbnails from the frame. |
| `savestate_auto_load` | Not used by the client on either runtime (launch states are passed explicitly). |
| `block_sram_overwrite: false`, `.srm` files, `_cmd_savefiles` | SRAM is `SAVE_RAM` memory, raw; written at load, read on export. Verified both ways. |
| Neo Geo Pocket / Color (`mednafen_ngp_recore_1`) | Raw Beetle NeoPop `.flash` file in `/saves`, read before load and exported during play. The core commits after 30 quiet frames; loading a state updates flash. No SAVE_RAM region. Trimmed images retain erased backing through the low 2 MiB cartridge bank for homebrew high-score saves. |
| PC Engine / TurboGrafx-16 (`mednafen_pce_fast_recore_1`) | SAVE_RAM is the 2 KiB backup RAM (32 KiB cartridge RAM for Populous), the same bytes RetroArch writes to `.srm`. The core pre-formats backup RAM with the `HUBM` header, so every game has a non-empty region; export it only once the game has changed it. HuCards load from memory. |
| PC Engine SuperGrafx (`mednafen_supergrafx_recore_1`) | Same backup RAM as PC Engine: SAVE_RAM is the 2 KiB `HUBM`-formatted backup RAM `.srm`. SYSTEM_RAM is 32 KiB in SuperGrafx mode, 8 KiB for plain HuCards. |
| Arcade (`fbneo_cps12_recore_1`, `fbneo_neogeo_recore_1`, the `fbneo_<family>_recore_1` subsets) | No SAVE_RAM region; FBNeo keeps NVRAM/EEPROM itself. Save states only. |
| Sega 32X (`picodrive_recore_1`) | SAVE_RAM is the cartridge SRAM window from the header (16 KiB for the test cartridge), the bytes RetroArch writes to `.srm`; odd-byte SRAM keeps its odd offsets. PicoDrive states have no SRAM chunk, so loading a state leaves the battery save as it was. |
| Pokémon Mini (`pokemini_recore_1`) | SAVE_RAM is the 8 KiB EEPROM (Recore patch `pokemini-eeprom-save-ram.patch`; upstream only writes a `.eep` file when the game unloads). The core stamps host time into the EEPROM's RTC bytes at boot. |
| WonderSwan / Color (`mednafen_wswan_recore_1`) | SAVE_RAM is the cartridge's EEPROM or SRAM (size from the header; none for carts without a save). |
| Virtual Boy (`mednafen_vb_recore_1`) | SAVE_RAM is the 64 KiB cartridge RAM (GPRAM), reported for every game; export it only once the game has changed it. |
| ColecoVision (`gearcoleco_recore_1`) | No battery saves on plain cartridges (SAVE_RAM is the mapper's save data when a cartridge has one). The OS-7 BIOS must be in `/system` or the game does not load. |
| MSX (`bluemsx_recore_1`) | No SAVE_RAM (cartridge SRAM games are rare); states are a fixed 4 MiB buffer. System files must be in /system or the game does not load. |
| Neo Geo CD (`fbneo_neogeo_recore_2`) | SAVE_RAM is the console's 16 KiB built-in memory card (Recore patch `fbneo-neocd-memory-card.patch`; FBNeo itself only writes it to its .fs file when the game unloads). Cartridge Neo Geo games still have no SAVE_RAM. |
| Vectrex (`vecx_recore_1`) | No SAVE_RAM (Vectrex cartridges have none); states only. |
| Atari Jaguar (`virtualjaguar_recore_1`) | SAVE_RAM is the 128-byte cartridge serial EEPROM, packed big-endian as RetroArch's `.srm`. Every cart exposes it (0xFF when blank). States carry the EEPROM; patched so SAVE_RAM is repacked on a state load and a state loaded before the first frame wins over the save written at load. |
| Atari 8-bit (`atari800_recore_1`) | No SAVE_RAM (disk writes stay in the session); states only. |
| PC-98 (`np2kai_recore_1`) | No SAVE_RAM: games write their saves into the floppy or hard disk image, and the core writes the image file under `/content` at once. The host keeps the changed images as the game's save and puts them back before the next boot. |
| Odyssey 2 (`o2em_recore_1`), Channel F (`freechaf_recore_1`), Supervision (`potator_recore_1`), Mega Duck (`sameduck_recore_1`) | No SAVE_RAM; states only. |
| Arduboy (`arduous_recore_1`) | SAVE_RAM is the 1 KiB EEPROM games save to. |
| Intellivision (`freeintv_recore_1`) | No SAVE_RAM (Intellivision cartridges have no battery saves); states only. The BIOS must be in /system before `recore_init`. |
| Famicom Disk System (`fceumm_recore_1`) | SAVE_RAM is the whole disk image (every side, without the fwNES header): FDS games save by writing their disk. Written before boot like SRAM, it restores the saved disk; its size is fixed per game. |
| PSP (`ppsspp_recore_3`) | No SAVE_RAM: the game's saves are files on the memory stick, `/saves/PSP/SAVEDATA/<game id><slot>/`, written through PPSSPP's savedata dialog. The host keeps the folder (list and replace under `/saves`, as PUAE's). States are 40 MB raw (about 10 MB RZIP); saving and loading pause the emu thread at a frame boundary. |
| Dreamcast (`flycast_recore_1`) | SAVE_RAM is VMU A1, 128 KiB (Recore patch `flycast-rebit.patch`): a formatted VMU from load until the frontend restores the game's save, which the A1 device takes when it is created and writes back on every block write and state load (the save follows the state). Other VMUs are files in `/system/dc` for the session. States are 37.7 MB raw (~5 MB RZIP). |
| Amiga/DOS save zips, PUAE flush, NDS firmware | Waves 3 and 6. |

## Other

| Today | On Recore |
| --- | --- |
| `cheevos_*` with username + password | Token from `/retro-achievements/session`; no password. Encore from the session or `cheevos_start_active`. Hardcore stays off. |
| Cheats `_cmd_cheat_*` | `ConsoleEmulator.applyCheats` → `retro_cheat_reset/set`. |
| `MENU_TOGGLE`, RetroArch menu | Not on Recore (the React UI owns menus). |
| `DISK_*` commands | Wave 4 (`recore_disk_*`). |
| `netplay_nickname`, RetroArch netplay | Not used. |
