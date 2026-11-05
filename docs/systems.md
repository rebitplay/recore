# Systems

What each system Rebit runs today needs from Recore. RA ID = `RC_CONSOLE_*` value from
rcheevos.

| System | Emulator core | RA ID | Today | Needs beyond a basic joypad | Video | Threads | Wave |
| --- | --- | --- | --- | --- | --- | --- | --- |
| NES | fceumm | 7 | RetroArch + lockstep/rollback | Zapper | SW | – | 1 |
| SNES | snes9x | 3 | RetroArch + lockstep/rollback | Multitap (4 ports), Super Scope, mouse | SW | – | 1 |
| Genesis / SMS / GG | genesis_plus_gx | 1 / 11 / 15 | RetroArch + lockstep/rollback | `SET_SYSTEM_AV_INFO`, lightgun, per-extension RA ID | SW | – | 1 |
| GB / GBC | sameboy (mgba for link) | 4 / 6 | RetroArch; link cable via `mgba_gb_link` | Audit pending | SW | – | 2 |
| GBA | mgba or gpsp | 5 | RetroArch; link cable and link rollback via mGBA builds | Audit pending; `multi` + `link-mgba` | SW | – | 2 (link: 5) |
| Atari 2600 | stella2014 | 25 | RetroArch | Paddles (analog) | SW | – | 2 |
| Atari 5200 | a5200 | 50 | RetroArch | Analog stick | SW | – | 2 |
| Atari 7800 | prosystem | 51 | RetroArch | – | SW | – | 2 |
| Atari Lynx | handy | 13 | RetroArch | Rotation, AV changes | SW | – | 2 |
| C64 | vice_x64 | 30 | RetroArch + lockstep | Keyboard, mouse, disk control, real paths, `vice-trailer` | SW | – | 3 |
| Amstrad CPC | cap32 | 37 | RetroArch | Keyboard, mouse, disk control | SW | – | 3 |
| ZX Spectrum | fuse | 59 (off) | RetroArch | Keyboard, tape/disk control | SW | – | 3 |
| Amiga | puae | 35 | RetroArch | Keyboard + mouse, disk control, user Kickstart, save zip, flush hook; 20 MB WASM | SW | – | 3 |
| PS1 | pcsx_rearmed | 12 | RetroArch | Multi-disc (M3U), analog, BIOS, rumble | SW | optional | 4 |
| MS-DOS | dosbox_pure | 26 | RetroArch | Keyboard, mouse, VFS v3, save zip, no-game boot | SW (GL optional) | **required** | 4 |
| NDS | melonds / melondsds | 18 (off today) | RetroArch; 4 dual builds for wireless/rollback/Download Play; cloud stream | Touch, layouts, mic, WFC, BIOS/firmware, `multi`, `wireless-melonds` | **WebGL2** (SW possible) | yes | 5 |
| N64 | mupen64plus | 2 (off today) | RetroArch | Analog, rumble, libco | **GL required** | libco | 5 |
| PSP | ppsspp | 41 | RetroArch | Not audited (source not checked out) | GL | yes | later |
| 3DS | azahar | 62 | RetroArch | Not audited (source not checked out) | GL | yes | later |

## Audit gaps

- **Not checked out:** mgba, sameboy, gpsp, ppsspp, azahar. Wave 2 starts with an
  environment-call audit of these.
- **RA off today:** melonDS and N64 builds have cheevos compiled out; fuse has no RA.
- **ppsspp** still builds with `ASSERTIONS=1` and `STACK_OVERFLOW_CHECK=2`.

## Netplay modes per system today

| Mode | Systems |
| --- | --- |
| Retro lockstep | NES, SNES, Genesis/SMS/GG, C64 |
| Retro rollback | NES, SNES, Genesis/SMS/GG |
| Link cable | GB, GBC, GBA |
| GBA link rollback | GBA (backend also allows GB/GBC; client does not) |
| NDS local wireless, rollback, Download Play | NDS |
| Stream rooms | All |
