#!/usr/bin/env node
/*
 * Builds the PC-98 character ROM image Neko Project II kai reads as /system/np2kai/font.bmp (a
 * 2048x2048 1-bit BMP) from freely distributable bitmap fonts, the way the emulator's own
 * makepc98bmp() does on a desktop with a system font:
 *
 *   node tools/make-pc98-font.mjs <NP2kai checkout> <8x16rk.bdf> <jiskan16.bdf> <font.bmp>
 *
 * - 8x16rk.bdf (X.Org font-sony-misc, JIS X 0201, Copyright 1987, 1988 Sony Corp., free to use
 *   and distribute with its notice): the half-width letters, digits and katakana;
 * - jiskan16.bdf (X.Org font-jis-misc, JIS X 0208-1983, "from JIS X 9051-1984, by permission to
 *   use"): kana, symbols and kanji;
 * - the emulator's own tables (font/fontdata.res, NP2kai's licence): the PC-98 specific half-width
 *   graphics, control pictures and the NEC rows 29 to 2C.
 *
 * Layout (image coordinates, top-down): a half-width character c is at x = c * 8, y = 0; the JIS
 * character (h, l) at x = (h - 0x20) * 16, y = l * 16. Ink is 0.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [checkout, ankPath, kanjiPath, outPath] = process.argv.slice(2);
if (!outPath) {
    console.error('usage: make-pc98-font.mjs <NP2kai checkout> <8x16rk.bdf> <jiskan16.bdf> <font.bmp>');
    process.exit(1);
}

const SIZE = 2048;
const LINE = SIZE / 8;
const image = new Uint8Array(LINE * SIZE).fill(0xff); // top-down, 0 is ink

/** Glyphs of a BDF font by encoding: 16 rows of row bytes (1 is ink), aligned on the font's baseline. */
function readBdf(file) {
    const glyphs = new Map();
    const lines = readFileSync(file, 'latin1').split(/\r?\n/);
    let ascent = 14;
    let encoding = -1;
    let box = null;
    for (let i = 0; i < lines.length; i += 1) {
        const [keyword, ...rest] = lines[i].split(/\s+/);
        if (keyword === 'FONT_ASCENT') ascent = Number(rest[0]);
        else if (keyword === 'ENCODING') encoding = Number(rest[0]);
        else if (keyword === 'BBX') box = rest.map(Number);
        else if (keyword === 'BITMAP') {
            const [width, height, , yOffset] = box;
            const bytes = Math.ceil(width / 8);
            const rows = Array.from({ length: 16 }, () => new Uint8Array(2));
            const top = ascent - (yOffset + height);
            for (let y = 0; y < height; y += 1) {
                const row = lines[i + 1 + y];
                if (top + y < 0 || top + y > 15) continue;
                for (let b = 0; b < Math.min(bytes, 2); b += 1) rows[top + y][b] = parseInt(row.slice(b * 2, b * 2 + 2), 16);
            }
            glyphs.set(encoding, rows);
            i += height;
        }
    }
    return glyphs;
}

/** A table of the emulator's fontdata.res as bytes. */
function fontdata(name) {
    const source = readFileSync(path.join(checkout, 'font/fontdata.res'), 'latin1');
    const start = source.indexOf(`const UINT8 ${name}[`);
    if (start < 0) throw new Error(`${name} is not in fontdata.res`);
    const body = source.slice(source.indexOf('{', start) + 1, source.indexOf('};', start));
    return Uint8Array.from(body.match(/0x[0-9a-fA-F]{2}/g).map((value) => parseInt(value, 16)));
}

const put = (xByte, y, value) => {
    image[y * LINE + xByte] = ~value & 0xff;
};

// half-width: the font's letters, digits and katakana, then the emulator's own graphics
const ank = readBdf(ankPath);
for (const [from, to] of [
    [0x20, 0x7f],
    [0xa1, 0xe0],
]) {
    for (let code = from; code < to; code += 1) {
        const glyph = ank.get(code);
        if (!glyph) throw new Error(`the half-width font has no character ${code.toString(16)}`);
        for (let y = 0; y < 16; y += 1) put(code, y, glyph[y][0]);
    }
}
const data16 = fontdata('fontdata_16');
[0x00, 0x80, 0xe0].forEach((from, block) => {
    for (let index = 0; index < 32; index += 1) {
        for (let y = 0; y < 16; y += 1) put(from + index, y, data16[block * 32 * 16 + index * 16 + y]);
    }
});

// JIS X 0208, as the PC-98 has it: the cells the machine leaves empty stay empty, and the
// characters JIS moved in 1983 go back to their 1978 places
const DELETED = [
    [0x0f, 0x5f],
    [0x01, 0x10, 0x1a, 0x21, 0x3b, 0x41, 0x5b, 0x5f],
    [0x54, 0x5f],
    [0x57, 0x5f],
    [0x19, 0x21, 0x39, 0x5f],
    [0x22, 0x31, 0x52, 0x5f],
    [0x01, 0x5f],
    [0x01, 0x5f],
    [0x01, 0x5f],
    [0x01, 0x5f],
    [0x01, 0x5f],
    [0x1f, 0x20, 0x37, 0x3f, 0x5d, 0x5f],
];
function isPc98Jis(jis) {
    const high = jis >> 8;
    const low = jis & 0xff;
    if (high >= 0x22 && high <= 0x2d) {
        const ranges = DELETED[high - 0x22];
        for (let i = 0; i < ranges.length; i += 2) {
            if (low - 0x20 >= ranges[i] && low - 0x20 < ranges[i + 1]) return false;
        }
        return true;
    }
    if (high === 0x4f) return low < 0x54;
    if (high === 0x7c) return low !== 0x6f && low !== 0x70;
    return ![0x2e, 0x2f, 0x74, 0x75, 0x76, 0x77, 0x78, 0x7d, 0x7e, 0x7f].includes(high);
}
const SWAPPED = [
    [0x3646, 0x7421], [0x4b6a, 0x7422], [0x4d5a, 0x7423], [0x596a, 0x7424],
    [0x724d, 0x3033], [0x7274, 0x3229], [0x695a, 0x3342], [0x5978, 0x3349], [0x635e, 0x3376], [0x5e75, 0x3443],
    [0x6b5d, 0x3452], [0x7074, 0x375b], [0x6268, 0x395c], [0x6922, 0x3c49], [0x7057, 0x3f59], [0x6c4d, 0x4128],
    [0x5464, 0x445b], [0x626a, 0x4557], [0x5b6d, 0x456e], [0x5e39, 0x4573], [0x6d6e, 0x4676], [0x6a24, 0x4768],
    [0x5b58, 0x4930], [0x5056, 0x4b79], [0x692e, 0x4c79], [0x6446, 0x4f36],
];
const swap = new Map(SWAPPED.flatMap(([a, b]) => [[a, b], [b, a]]));

const kanji = readBdf(kanjiPath);
let placed = 0;
for (let high = 0x21; high < 0x80; high += 1) {
    for (let low = 0x21; low < 0x7f; low += 1) {
        const jis = (high << 8) | low;
        if (!isPc98Jis(jis)) continue;
        const glyph = kanji.get(swap.get(jis) ?? jis);
        if (!glyph) continue;
        for (let y = 0; y < 16; y += 1) {
            put((high - 0x20) * 2, low * 16 + y, glyph[y][0]);
            put((high - 0x20) * 2 + 1, low * 16 + y, glyph[y][1]);
        }
        placed += 1;
    }
}

// the NEC rows: half-width characters in rows 29, 2A and 2B, box drawing in row 2C
for (const [name, column] of [
    ['fontdata_29', 0x09],
    ['fontdata_2a', 0x0a],
    ['fontdata_2b', 0x0b],
]) {
    const data = fontdata(name);
    for (let index = 0; index < 0x5e; index += 1) {
        for (let y = 0; y < 16; y += 1) put(column * 2, (0x21 + index) * 16 + y, data[index * 16 + y]);
    }
}
const data2c = fontdata('fontdata_2c');
for (let index = 0; index < 0x4c; index += 1) {
    for (let y = 0; y < 16; y += 1) {
        put(0x0c * 2, (0x24 + index) * 16 + y, data2c[(index * 16 + y) * 2]);
        put(0x0c * 2 + 1, (0x24 + index) * 16 + y, data2c[(index * 16 + y) * 2 + 1]);
    }
}

// a 1-bit BMP: black and white palette, rows bottom-up
const header = new Uint8Array(62);
const view = new DataView(header.buffer);
header.set([0x42, 0x4d]);
view.setUint32(2, header.length + image.length, true);
view.setUint32(10, header.length, true);
view.setUint32(14, 40, true);
view.setInt32(18, SIZE, true);
view.setInt32(22, SIZE, true);
view.setUint16(26, 1, true);
view.setUint16(28, 1, true);
view.setUint32(34, image.length, true);
view.setUint32(46, 2, true);
header.set([0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00], 54);
const out = new Uint8Array(header.length + image.length);
out.set(header);
for (let y = 0; y < SIZE; y += 1) out.set(image.subarray(y * LINE, (y + 1) * LINE), header.length + (SIZE - 1 - y) * LINE);
writeFileSync(outPath, out);
console.log(`${outPath}: ${out.length} bytes, ${placed} JIS characters`);
