#!/usr/bin/env bash
# Builds the free Dreamcast test discs tests/local/flycast-real.mjs plays, into $REBIT_FIXTURES/flycast:
#   240pSuite.cdi      the 240p Test Suite 1.25 (GPL, Artemio Urbina), a CD-R self-boot image
#   nuquake/disc.gdi   nuQuake enhanced alpha 0.3.0 (GPL) with id Software's freely redistributable Quake
#                      shareware data, as a GD-ROM image: a real KallistiOS 3D game whose demos play alone
# and $REBIT_FIXTURES/bios/dc (dc_boot.bin, dc_flash.bin: the libretro reference dumps, optional: without
# them Flycast boots games with its HLE BIOS). Downloads go to a scratch directory; nothing runs from them.
# Needs curl, unzip, 7z (the shareware's LHA archive), genisoimage and python3.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${REBIT_FIXTURES:?set REBIT_FIXTURES}/flycast
dl=$(mktemp -d)
trap 'rm -rf "$dl"' EXIT
mkdir -p "$out"

curl -sfL -o "$dl/240p.zip" 'https://sourceforge.net/projects/testsuite240p/files/OldFiles/Dreamcast/240p-DC-PVR-1.25.zip/download'
unzip -o -q -d "$out" "$dl/240p.zip" 240pSuite.cdi

curl -sfL -o "$dl/nq.zip" 'https://github.com/dreameatergames/nuquake_enhanced/releases/download/alpha_0.3.0/nuquake_enhanced_alpha_0.3.0.zip'
curl -sfL -o "$dl/quake106.zip" 'https://ftp.gwdg.de/pub/misc/ftp.idsoftware.com/idstuff/quake/quake106.zip'
unzip -o -q -d "$dl" "$dl/nq.zip"
unzip -o -q -d "$dl" "$dl/quake106.zip" resource.1
mkdir -p "$dl/sw" && 7z x -y -o"$dl/sw" "$dl/resource.1" >/dev/null
echo "5906e5998fc3d896ddaf5e6a62e03abb  $dl/sw/ID1/PAK0.PAK" | md5sum -c --quiet
nq="$dl/nuquake_enhanced_alpha_0.3.0"
data="$dl/data"
mkdir -p "$data/id1"
# the release's 1ST_READ.BIN is scrambled for CD-R self-boot; a GD-ROM boots it as is
python3 -I "$here/descramble.py" "$nq/1ST_READ.BIN" "$data/1ST_READ.BIN"
cp "$nq"/id1/* "$data/id1/"
cp "$dl/sw/ID1/PAK0.PAK" "$data/id1/pak0.pak"
python3 -I -c 'import sys; d=bytearray(open(sys.argv[1],"rb").read()); i=d.find(b"CD-ROM1/1"); d[i:i+9]=b"GD-ROM1/1"; open(sys.argv[2],"wb").write(d)' "$nq/IP.BIN" "$dl/ip.bin"
"$here/mkgdi.sh" "$data" "$dl/ip.bin" "$out/nuquake"

bios=${REBIT_FIXTURES}/bios/dc
mkdir -p "$bios"
curl -sfL -o "$bios/dc_boot.bin" 'https://raw.githubusercontent.com/Abdess/retrobios/main/bios/Sega/Dreamcast/dc_bios.bin'
curl -sfL -o "$bios/dc_flash.bin" 'https://raw.githubusercontent.com/Abdess/retrobios/main/bios/Sega/Dreamcast/dc_flash.bin'
md5sum -c --quiet <<SUMS
e10c53c2f8b90bab96ead2d368858623  $bios/dc_boot.bin
0a93f7940c455905bea6e392dfde92a4  $bios/dc_flash.bin
SUMS
echo "fixtures in $out and $bios"
