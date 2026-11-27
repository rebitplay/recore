# Descrambles a CD-R self-boot 1ST_READ.BIN (Marcus Comstedt's algorithm, as in Flycast's descrambl.cpp).
import sys
src = open(sys.argv[1], 'rb').read()
size = len(src)
out = bytearray(size)
seed = size & 0xffff
def rand():
    global seed
    seed = (seed * 2109 + 9273) & 0x7fff
    return (seed + 0xc000) & 0xffff
s = 0; d = 0; left = size; chunk = 2 * 1024 * 1024
while chunk >= 32:
    while left >= chunk:
        n = chunk // 32
        idx = list(range(n))
        for i in range(n - 1, -1, -1):
            x = (rand() * i) >> 16
            idx[i], idx[x] = idx[x], idx[i]
            out[d + 32 * idx[i]: d + 32 * idx[i] + 32] = src[s:s + 32]
            s += 32
        left -= chunk; d += chunk
    chunk >>= 1
if left:
    out[d:d + left] = src[s:s + left]
open(sys.argv[2], 'wb').write(out)
