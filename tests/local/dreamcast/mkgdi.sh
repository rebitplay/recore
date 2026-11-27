#!/usr/bin/env bash
# mkgdi.sh <data dir with 1ST_READ.BIN> <IP.BIN> <out dir>: a homebrew GD-ROM image (disc.gdi). The files are
# on track 1 (KallistiOS mounts the last data track of the single-density area) and on track 3 at LBA
# 45000, whose system area holds IP.BIN (the BIOS boots the high-density area); track 2 is silence.
set -euo pipefail
data=$1; ip=$2; out=$3
mkdir -p "$out"
genisoimage -quiet -V GAME -l -J -r -o "$out/track01.iso" "$data"
size=$(stat -c %s "$out/track01.iso")
sectors=$(( (size + 2047) / 2048 ))
truncate -s $((sectors * 2048)) "$out/track01.iso"
head -c $((300 * 2352)) /dev/zero > "$out/track02.raw"
genisoimage -quiet -C 0,45000 -V GAME -G "$ip" -l -J -r -o "$out/track03.iso" "$data" 2>/dev/null
cat > "$out/disc.gdi" <<GDI
3
1 0 4 2048 track01.iso 0
2 $((sectors + 150)) 0 2352 track02.raw 0
3 45000 4 2048 track03.iso 0
GDI
