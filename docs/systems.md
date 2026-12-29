# Systems

What each system Rebit runs today needs from Recore. RA ID = `RC_CONSOLE_*` value from
rcheevos.

| System | Emulator core | RA ID | Today | Needs beyond a basic joypad | Video | Threads | Wave |
| --- | --- | --- | --- | --- | --- | --- | --- |
| NES | fceumm | 7 | RetroArch + lockstep/rollback | Zapper | SW | – | 0 (+4 netplay) |
| Famicom Disk System | fceumm | 81 (RA off) | Recore (`fceumm_recore_1`, the NES build) | BIOS `/system/disksys.rom` (f.rebit.cc/bios/fds/, MD5 ca30b50f…); `.fds` in memory; L flips the disk side, R ejects/inserts; SAVE_RAM is the whole disk (FDSROM, header-less), so a saved disk is restored before boot; FDS audio counters are outside the state (the sound's clock divider drifts after a load, the game does not): no lockstep or rollback | SW | – | 6 |
| SNES | snes9x | 3 | RetroArch + lockstep/rollback | Multitap (4 ports), Super Scope, mouse | SW | – | 4 |
| Genesis / SMS / GG / SG-1000 | genesis_plus_gx | 1 / 11 / 15 / 33 | RetroArch + lockstep/rollback | `SET_SYSTEM_AV_INFO`, lightgun, per-extension RA ID | SW | – | 4 |
| Sega 32X | picodrive | 10 | Recore (`picodrive_recore_1`), no BIOS (built-in boot) | Six-button pad (`picodrive_input1/2`); SH-2 interpreter; states carry no SRAM; not lockstep-ready (pad I/O timing survives a state load) | SW | – | 6 |
| Pokémon Mini | pokemini | 24 | Recore (`pokemini_recore_1`), built-in free BIOS | 8 KiB EEPROM as SAVE_RAM (Recore patch; no `.eep` file); RTC set from host time at boot; A, B, C (R), Shake (L), Power (Select) | SW | – | 6 |
| WonderSwan / Color | mednafen_wswan | 53 | Recore (`mednafen_wswan_recore_1`), no BIOS | SAVE_RAM is the cartridge EEPROM or SRAM; Select rotates tall games in the core (Recore patch: software rotation, 144x224 at 9:14), D-pad/face buttons follow with `wswan_rotate_keymap=auto` | SW | – | 6 |
| Virtual Boy | mednafen_vb | 28 | Recore (`mednafen_vb_recore_1`), no BIOS | 50.27 Hz; 2D black & red (anaglyph mode, preset off); right D-pad via the right stick (`vb_right_analog_to_digital=enabled`); SAVE_RAM is the 64 KiB cartridge RAM | SW | – | 6 |
| ColecoVision | gearcoleco | 44 | Recore (`gearcoleco_recore_1`) | OS-7 BIOS `/system/colecovision.rom` (f.rebit.cc/bios/coleco/, MD5 2c66f591…); keypad: Y X L R L2 R2 = 1–6, Start `*`, Select `#`, right stick ◀▶▲▼ = 7 8 9 0 (Recore patch); fire = B (left/yellow), A (right/red) | SW | – | 6 |
| Intellivision | freeintv | 45 | Recore (`freeintv_recore_1`) | Executive ROM and GROM `/system/exec.bin`, `/system/grom.bin` (f.rebit.cc/bios/intv/), read while the core initializes; cartridges read by path; side buttons A (left), B (right), Y (top); keypad 1-6 on X L R L2 R2 L3, 7 8 9 0 on the right stick, Clear on Select, Enter on Start (Recore patch; FreeIntv's own pause and controller swap are off); 352x224 at 60 Hz; no battery saves; the core's global `R` is renamed at compile time (Recore's context is `R`) | SW | – | 6 |
| Vectrex | vecx | 46 | Recore (`vecx_recore_1`) | System ROM built in (no BIOS file); state size patched (the upstream formula is 8 bytes short on wasm32); cartridges in memory; vectors drawn in software (the emscripten target has no GL path); 330x410 portrait at 50 Hz; buttons 1-4 on A B X Y; no battery saves | SW | – | 6 |
| MSX / MSX2 | bluemsx | 29 | Recore (`bluemsx_recore_1`) | `/system/Databases/msx{rom,sysrom}db.xml` and `/system/Machines/{MSX,MSX2,MSX2+} - C-BIOS/` (free C-BIOS, f.rebit.cc/bios/msx/); Auto picks MSX2+ and falls back to C-BIOS; cartridges only (C-BIOS has no disk ROM); Select toggles the core's on-screen keyboard; states are a fixed 4 MiB (Recore patch: board saveState signature) | SW | – | 6 |
| GB / GBC | sameboy (mgba for link) | 4 / 6 | RetroArch; link cable via `mgba_gb_link` | Audit pending | SW | – | 4 (link: 2) |
| GBA | mgba or gpsp | 5 | RetroArch; link cable and link rollback via mGBA builds | Audit pending; `multi` + `link-mgba` | SW | – | 1 (link: 2) |
| Atari 2600 | stella2014 | 25 | RetroArch | Paddles (analog) | SW | – | 6 |
| Atari 5200 | a5200 | 50 | RetroArch | Analog stick | SW | – | 6 |
| Atari 7800 | prosystem | 51 | RetroArch | – | SW | – | 6 |
| Atari Lynx | handy | 13 | RetroArch | Rotation, AV changes | SW | – | 6 |
| Atari Jaguar | virtualjaguar | 17 | Recore (`virtualjaguar_recore_1`), cartridges (j64/jag/rom/abs/cof/bin/prg) | Built-in HLE cartridge boot (both boot ROMs are built in, no BIOS file); patched so SAVE_RAM (128-byte EEPROM) follows a state load; A/B/C on RetroPad A/B/Y, Option on Start, Pause on Select, keypad 0-6 on X L R L2 R2 L3 R3 (Rebit binds L3/R3 to quick save/load by default; 7-9, *, # need the keyboard); ~7.8 ms/frame for JagNICCC2000 in Node on the desktop, so heavy 3D titles are tight on phones; Jaguar CD not wired | SW | – | 6 |
| Atari 8-bit (400/800/XL/XE/XEGS) | atari800 | – | Recore (`atari800_recore_1`), xex/atr/car/cas/com | Atari800 7.0.0 with the built-in AltirraOS (no BIOS file); content read by path; RetroPad: B Fire, Y Space, X Return, L Option, Select/Start, L2 Esc, R2 Help (R opens the emulator menu: keep it off screen; L3 the core's virtual keyboard); a computer keyboard types straight in; SYSTEM_RAM is the 64 KiB address space; no SAVE_RAM | SW | – | 6 |
| NEC PC-9801 / PC-9821 | np2kai | – | Recore (`np2kai_recore_2`), d88/fdi/hdm/xdf/nfd/d98 floppies, hdi/nhd/thd hard disks, m3u | Neko Project II kai with its built-in BIOS (no BIOS file); the character ROM image `/system/np2kai/font.bmp` (built from free fonts by `tools/make-pc98-font.mjs`; without it text is blank) and the folder itself (the core keeps a state's temporary file there: no folder, no states); set up in the first frame, so no state before it; content read by path and games write their saves into the image file; `np2kai_joymode` Arrows: D-pad arrows, A X, B Z, X Space, Y Ctrl, L Backspace, R Shift, Select Esc, Start Return, and the keyboard at the same time (Recore patch; upstream reads one or the other); key states are polled (no keyboard callback); M3U disk sets (Recore patch: compiled out upstream), disks 1 and 2 in drives 1 and 2, swaps on drive 2; the core's own menu stays off the pad (`np2kai_joynp2menu` OFF; Recore patch: upstream OFF left RetroPad B opening it), F12 and the middle mouse button still open it; 640x400 at 56.4 Hz; states 10.8 MB raw with 3 MB of extended memory, not byte-identical once loaded (sound streams and event clocks rebuilt) though the run from a loaded state is deterministic, so no lockstep or rollback; SYSTEM_RAM is the extended memory only | SW | – | 6 |
| Magnavox Odyssey 2 / Videopac | o2em | 23 | Recore (`o2em_recore_1`), bin | BIOS `/system/o2rom.bin` (MD5 562d5ebf…) read while the game loads; B Action, X L R L2 R2 L3 R3 keys 0-6, Select the core's virtual keyboard; SYSTEM_RAM 64 + 256 bytes; no SAVE_RAM | SW | – | 6 |
| Fairchild Channel F | freechaf | 57 | Recore (`freechaf_recore_1`), bin/rom/chf | BIOS `/system/sl31253.bin` + `sl31254.bin`; with no cartridge the BIOS's Hockey and Tennis run; Recore patch: L R L2 R2 are the console's 1 TIME, 2 MODE, 3 HOLD, 4 START and Start is START (no cursor overlay), and states load the 32-bit cursor fields they save; controller: B push, X pull, Y/A twist | SW | – | 6 |
| Watara Supervision | potator | 63 | Recore (`potator_recore_1`), sv/bin | No BIOS; 160x160 4-shade LCD; no SYSTEM_RAM region (memory maps only) or SAVE_RAM | SW | – | 6 |
| Mega Duck / Cougar Boy | sameduck | 69 | Recore (`sameduck_recore_1`), bin | SameBoy for the Duck: no boot ROM, Duck register map and LCDC bit order; content read by path; 384 kHz audio | SW | – | 6 |
| Arduboy | arduous | 71 | Recore (`arduous_recore_1`), hex | simavr ATmega32U4; Recore patch adds a make build (upstream is CMake); SAVE_RAM is the 1 KiB EEPROM; quirk: states miss simavr's pending timers, so a loaded state resumes close to but not bit-exactly like the saver | SW | – | 6 |
| Neo Geo Pocket / Color | mednafen_ngp | 14 | Recore (`mednafen_ngp_recore_1`) | Cartridge `.flash` file, committed after 30 quiet frames | SW | – | 6 |
| PC Engine / TurboGrafx-16 + CD | mednafen_pce_fast | 8 | Recore (`mednafen_pce_fast_recore_1`), HuCards and CD (`pc-engine-cd`: cue/CHD/M3U) | 2 KiB backup RAM as SAVE_RAM (Populous: 32 KiB cartridge RAM); CD needs `/system/syscard3.pce` (System Card 3.00, headerless, MD5 38179df8…, f.rebit.cc/bios/pce/); the same artifact already reads CUE and CHD | SW | – | 6 |
| PC Engine SuperGrafx | mednafen_supergrafx | 8 | Recore (`mednafen_supergrafx_recore_1`), `.sgx` HuCards | Beetle SuperGrafx (pce_fast with the second VDC and VPC); SuperGrafx mode comes from the `.sgx` extension (patched to reach the core for in-memory content) or the core's CRC table; plain `.pce` cards run as a PC Engine with 8 KiB RAM; 2 KiB backup RAM as SAVE_RAM; Rebit keeps PC Engine CD on pce_fast | SW | – | 6 |
| Arcade (CPS1/CPS2, Neo Geo) | fbneo_cps12, fbneo_neogeo | 27 | Recore (`fbneo_cps12_recore_1`, `fbneo_neogeo_recore_1`) | Set zips read by path (`<set>.zip`, need_fullpath); Neo Geo needs `neogeo.zip` in `/system`; one subset per artifact (the full core is 40 MB WASM and needs 75 MB initial memory) | SW | – | 6 |
| Arcade (FBNeo families) | fbneo_sega, fbneo_konami, fbneo_taito, fbneo_shmup, fbneo_pre90s, fbneo_misc | 27 | Recore (`fbneo_<family>_recore_1`) | Recore patch `fbneo-family-subsets.patch` adds one subset per driver family: Sega (661 sets), Konami (412), Taito (625), Toaplan + Cave + Psikyo (299), pre90s + Galaxian (2736) and pst90s + Irem + Data East + Midway + Atari (3008, with Capcom's kabuki.cpp). 7-14 MB WASM (3.4-5 MB gzip); pre90s and misc need `INITIAL_MEMORY` 64 MiB for their driver tables. Smoke-tested by set name; pre90s plays MAME's free Gridlee and Robby Roto. Quirk: Robby Roto (Astrocade) keeps state outside the save, so the saver drifts from consoles that load its state (loaders agree). Heavy boards (Sega System 32 and Y-Board, Midway T-Unit) are unmeasured | SW | – | 6 |
| Neo Geo CD | fbneo_neogeo | 56 (RA off) | Recore (`fbneo_neogeo_recore_2`, the Neo Geo subset's neocdz driver) | CDZ BIOS `/system/neocdz.zip` (neocd.bin CRC df9de490 + 000-lo.lo; f.rebit.cc/bios/neocd/); the disc read by path from a parent folder named `neocd` (`/content/neocd/<game>.chd`); FBNeo's cue reader takes BINARY tracks only, so the app sends CHDs (cue/ISO/WAV compressed with chdman createcd); the 16 KiB memory card is SAVE_RAM (Recore patch); deterministic across a shared state | SW | – | 6 |
| C64 | vice_x64 | 30 | RetroArch + lockstep | Keyboard, mouse, disk control, real paths, `vice-trailer` | SW | – | 6 |
| Amstrad CPC | cap32 | 37 | RetroArch | Keyboard, mouse, disk control | SW | – | 6 |
| ZX Spectrum | fuse | 59 (off) | RetroArch | Keyboard, tape/disk control | SW | – | 6 |
| Amiga | puae | 35 | RetroArch | Keyboard + mouse, disk control, user Kickstart, save zip, flush hook; 20 MB WASM | SW | – | 6 |
| PS1 | pcsx_rearmed | 12 | RetroArch | Multi-disc (M3U), analog, BIOS, rumble | SW | – | 4 |
| MS-DOS | dosbox_pure | 26 | Recore (`dosbox_pure_recore_1`, wave 6) | Keyboard, mouse, save zip (VFS v3 only for the system-folder scan and case-insensitive paths, unused by Rebit), no-game boot | SW (GL optional) | **required** (`worker-mt`, as production) | 6 |
| NDS | melonds | 18 (off today) | RetroArch; WASM dual builds for wireless (cooperative), Download Play (replicated) and rollback; cloud stream | Touch, layouts, mic, WFC, BIOS/firmware, `multi`, `wireless-melonds` | **WebGL2** (SW possible) | – | 3 |
| N64 | mupen64plus | 2 (off today) | Recore (`mupen64plus_recore_8`) | GLideN64 on GLES2, HLE RSP, pure interpreter; the fork runs to each VI without libco; Recore patch: glsm caches uniforms per program in a map keyed by the GL name (Emscripten never reuses GL names, so the old fixed 1024-row table overflowed after minutes of play: heap corruption, then "memory access out of bounds"); built with `-DNDEBUG` on rcheevos and native layer (Harbor #1538); Recore patch: an instruction fetched where there is no memory (past the end of the ROM) is the CPU's instruction bus error, not a read outside the emulator's memory; Recore patch: playing sound leaves RDRAM alone (left and right were swapped in the game's own buffer, which crashed Mario Party 2, Harbor #2701) (`tests/local/mupen-fetch.mjs` for both); Recore patches: an SP DMA wraps around in its own 4 KB bank (DMEM or IMEM), and past the end of RDRAM it reads 0 and writes nothing, as on the hardware, instead of reaching the emulator's own memory (`tools/test-n64-sp-dma.sh`); Recore patch: a BREAK, reserved or unimplemented instruction raises the CPU's exception instead of stopping the CPU for good, and the crash, the game going on after it and a finished Reset are logged for the client's automatic saves (`tests/local/mupen-fetch.mjs`) | **GL required** | – | 5 |
| PSP | ppsspp | 41 | Recore (`ppsspp_recore_3`, beta): ISO, CSO, CHD read by path (need_fullpath) | IR interpreter (Recore patch; the port forced the plain one, half the speed); PPSSPP system files in `/system/PPSSPP/` (fonts, atlases, `compat.ini`, f.rebit.cc/bios/psp/); memory stick in `/saves` (`PSP/SAVEDATA`, a save folder like PUAE's); 40 MB raw states (~10 MB RZIP); PPSSPP's vendored FFmpeg for movies (H.264); not deterministic across a state load (emu and GPU threads), so no lockstep or rollback | **WebGL2 required** | **required** (`mt`, 8 pool Workers) | 7 |
| Dreamcast | flycast | 40 (RA off) | Recore (`flycast_recore_1`): CHD, GDI, CDI read by path (need_fullpath) | **rec-wasm**, an SH4 dynarec emitting WebAssembly (Recore patch; Flycast's interpreter runs the SH4 at 1/8 of its clock): regions of blocks per module, tail-call chaining (feature-detected), registers in locals, inline main RAM, page locks as a bitmap checked by every RAM/VRAM writer (no mprotect); ARM7 and AICA DSP on their interpreters; BIOS `/system/dc/dc_boot.bin` + `dc_flash.bin` (f.rebit.cc/bios/dreamcast/; without them the HLE BIOS boots games); SAVE_RAM is VMU A1 (128 KiB, Recore patch); single-threaded with vblank pacing (both pinned); states 37.7 MB raw (~5 MB RZIP), deterministic across a state load (replays the same frames); Quake demo (SH4 fully busy) ~7 ms/frame on the desktop | **WebGL2 required** | – | 7 |
| 3DS | azahar | 62 | RetroArch | Not audited (source not checked out) | GL | yes | 7 (retire or freeze) |

Threads and shared memory today:

- dosbox_pure and ppsspp are built with threads (flycast is not: it runs in the phone apps' WebViews). The published single-player melonDS,
  pcsx_rearmed and mupen64plus builds are single-threaded.
- NDS local wireless (`cooperative-v1`) and Download Play (`download-replicated-v1`)
  need no SharedArrayBuffer.
- **NDS rollback (`rollback-v1`) and the deterministic profile need SharedArrayBuffer**
  and cross-origin isolation. The multiplayer menus offer NDS rollback and show "rollback
  unavailable" where the page is not isolated, so on phones it works only if the WebView
  happens to be isolated. Recore's NDS rollback must run without shared memory.
- `parallel-v1` also needs SharedArrayBuffer; the app no longer starts it.

## SNES multitap in rooms

Rooms of three or four SNES players put the multitap (device 257) on port 2: libretro ports 1-3
become players 2-4. snes9x's state keeps the multitap's first two pad assignments per port
(`SControlSnapshot` internal bytes 56-59), so a state saved with plain controllers sends players 2
and 3 to pad 0 once loaded with the multitap. Setting the device again fixes the map but rewinds
port 2's read position, which changes the state's bytes (peers would disagree). The client instead
writes pads 1 and 2 into the state's `CTL` block before loading it (`snes-multitap.ts`): the same
bytes on every peer, no change for a state saved with the multitap. `tests/wasm/snes9x.test.mjs`
covers the quirk, the rewrite, and four-player determinism.

## Audit gaps

- **Not checked out:** mgba, sameboy, gpsp, azahar. Waves 1 (mgba) and 4 (sameboy) start with an
  environment-call audit of these.
- **RA off today:** melonDS and N64 builds have cheevos compiled out; fuse has no RA.

## Netplay modes per system today

| Mode | Systems |
| --- | --- |
| Retro lockstep | NES, SNES, Genesis/SMS/GG, C64 (SNES: 3–4 players over Edge Link through the multitap) |
| Retro rollback | NES, SNES, Genesis/SMS/GG |
| Link cable | GB, GBC, GBA |
| GBA link rollback | GBA (backend also allows GB/GBC; client does not) |
| NDS local wireless, rollback, Download Play | NDS |
| Stream rooms | All |
