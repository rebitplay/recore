# Gen 3 Link (`gen3-link`)

A latency-tolerant GBA multiplayer cable for rooms where every player runs **only their own GBA**,
their own cartridge and their own save. It exists for link play that exchanges messages rather than
per-frame inputs: the gen 3 Pokémon family and fan games built on it (Quetzal), where it plays at full
speed with no stalls at 100-300 ms round trip. Real-time link games that simulate both consoles from
each other's per-frame words (Mario Kart: Super Circuit and the like) are not for this cable; they stay
on whole-link lockstep or rollback (`link-mgba`).

The extension is in `native/src/recore_ext_gen3_link.c`; the ABI is in `native/include/recore.h`.

## How the cable works

- **Seat 0 is the host** and clocks multiplayer transfers. Transfer `slot` of host frame F pairs the
  host's word with each guest's reply to transfer `slot` of host frame F − K (0 if that frame had
  fewer transfers).
- The host **starts frame F only when** every guest reply of frame F − K is in and every guest has
  finished frame F − K + D. A frame never stalls in the middle, every word of a transfer is known
  when it starts, and the host is never more than K − D frames ahead of a guest.
- At the end of every frame the host publishes a **bundle**: the frame's transfers (cycle offset in
  the frame, length, words, aborted flag) and its serial mode.
- A guest **replays host frame F during its own frame F + D**, at the same cycle offsets, answering
  each transfer with its own word. It starts frame G only when the bundle of host frame G − D is in.
  A transfer still pending when its frame ended is replayed at once in the next one, so every
  transfer is answered.
- When the network stalls, both consoles pause together (never a link error) and continue when
  messages arrive; consoles with slightly different clocks stay paired the same way.
- **Gen 3 checksum repair** (`RECORE_GEN3_LINK_FLAG_GEN3`): gen 3 link code sends a checksum of every
  9-transfer block over the words each console received, and every console compares the others'
  checksums with its own. Under the skew the consoles received different pairs, so each side
  replaces the others' slot-0 checksum with its own sum, only between two full blocks (the handshake
  passes untouched). It needs no ROM addresses. A block is exactly 9 transfers in one host frame with
  no gap or abort. A guest repairs only when it holds two such consecutive frames in the host's
  bundles, so a handshake or single-word exchange right after a block keeps its words. The host
  repairs after its own full block: the guests' words it pairs are K frames older, still from the
  handshake when its game starts checking blocks (build 8).
- **Aborts**: a transfer the game cancels (a serial mode switch) is aborted as on hardware; the host
  still publishes it and guests still answer it, so pairing never waits on it. The switch cancels the
  completion too, so returning to multiplayer before it was due never finishes a stale exchange. A
  host transfer cancelled after its frame was published already completed on the guests (they
  replay whole frames).
- **Unplugging** (`recore_ext_gen3_link_close`) mid-transfer ends that transfer with nobody on the other
  end (0xFFFF from every other seat) and restores the lines of a console without a cable (slave, ID
  0), so a game polling the busy bit sees its link error instead of hanging (build 8).

D and K come from the room's measured latency: with L = ⌈(one-way latency + jitter) / frame⌉,
D = L + 2 and K = D + L + 2.

## Frame protocol for the host application

Per frame on every device: `recore_ext_gen3_link_begin_frame()` (0: do not run, ask again next tick),
`recore_run_frame`, `recore_ext_gen3_link_end_frame()`, then send `recore_ext_gen3_link_outgoing`'s message
(host: to every guest; guest: to the host) on an ordered, reliable channel. Deliver every message that
arrives with `recore_ext_gen3_link_incoming`. Messages are sent every frame, also when they carry no
transfers. `recore_ext_gen3_link_close` restores the console's own serial port; until a room opens the
extension, nothing in single player reaches this code.

Message layouts (little endian):

| Message | Layout |
|---|---|
| Bundle (host → guests) | u8 1, i8 host serial mode, u16 count, u32 host frame, count × {u32 offset, u16 cycles (bits 0-15), u8 flags, u8 cycles (bits 16-23), u16 words[4]} |
| Replies (guest → host) | u8 2, u8 seat, i8 guest serial mode, u8 0, u32 guest frame, u16 count, u16 0, count × {u32 host frame, u16 slot, u16 word} |

## Evidence (2026-11-29)

Standalone harness (two to four native mGBA consoles on a simulated network, research only), every
scenario with the ideal zero-latency cable as reference and at 100 ms, 200 ± 20 ms and 300 ± 40 ms
round trip; battles compared every party HP state across consoles, trades compared the in-game saves
with the ideal cable's:

| Games | Passed |
|---|---|
| Emerald | trade, single, double, 4-player multi battle |
| FireRed, LeafGreen | trade, single, double (FR), 4-player multi (FR), FireRed ↔ LeafGreen trade and battle |
| Ruby ↔ Sapphire | trade, battle, record mixing with 2 and 4 players (byte-identical to the ideal cable) |
| Emerald ↔ Sapphire | trade |
| Unbound | single and double battle (the hack itself disables cable trading) |
| Quetzal 9.1 | 2- and 4-player sessions, Colosseum 6v6 battle, Trade Center, saving during a session |

Also: 0.5 s and 2 s network freezes and guest clocks 0.5 % fast, 0.5 % slow and 2 % slow (pauses only,
no desync), and the real `mgba_recore_7` (and build 8) artifact in Node (`gen3-link` between Recore instances):
Emerald trade at 100, 200 ± 20 and 300 ± 40 ms with correct saves, Quetzal 2- and 4-player sessions.
Radical Red disables its link rooms, so it has nothing for a cable to carry.

Not covered yet: Battle Tower link, contests, Berry Blender; Quetzal multi battles were only partly
scripted; other Quetzal releases than 9.1 English.

## Build 8 (2026-11-30)

Review fixes, same protocol `gen3-link-1` (build 7 and build 8 read each other's messages):

- Slow 3-4 player transfers keep their full length: build 7 sent `cycles` in 16 bits, so a
  9,600-baud transfer of three or four GBAs (94,884 and 125,829 cycles) finished 65,536 cycles
  early. Build 8 sends bits 16-23 in the byte build 7 left 0.
- A guest rejects a bundle with an offset beyond two frames, a length of 0 or over 131,072 cycles, or
  an unknown flag, before storing it; the host rejects a reply count over its limit.
- `recore_unload` (a new game, a reload) closes the cable before the core frees its board.
- Unplugging, aborts and the checksum repair as above. Emerald, FireRed, LeafGreen and Quetzal saves
  from the proof scripts are byte-identical to build 7's.

