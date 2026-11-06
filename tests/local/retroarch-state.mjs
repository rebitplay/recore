/* Reads RetroArch save states in Node (RZIP, RASTATE, raw), for the local real-game checks. */
import { inflateSync } from 'node:zlib';

const ascii = (bytes, offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));

export function decodeRetroArchState(input) {
    let bytes = input;
    let format = 'raw';
    if (bytes.length >= 20 && ascii(bytes, 0, 6) === '#RZIPv' && bytes[6] === 1 && bytes[7] === 0x23) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const total = Number(view.getBigUint64(12, true));
        const out = Buffer.alloc(total);
        let offset = 20;
        let written = 0;
        while (offset < bytes.length && written < total) {
            const size = view.getUint32(offset, true);
            const chunk = inflateSync(bytes.subarray(offset + 4, offset + 4 + size));
            chunk.copy(out, written);
            written += chunk.length;
            offset += 4 + size;
        }
        if (written !== total) throw new Error(`RZIP: ${written} of ${total} bytes`);
        bytes = new Uint8Array(out.buffer, out.byteOffset, out.length);
        format = 'rzip';
    }
    if (bytes.length < 8 || ascii(bytes, 0, 7) !== 'RASTATE') return { core: bytes, format };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset + 8 <= bytes.length; ) {
        const marker = ascii(bytes, offset, 4);
        const size = view.getUint32(offset + 4, true);
        if (marker === 'END ') break;
        if (marker === 'MEM ') return { core: bytes.subarray(offset + 8, offset + 8 + size), format: format === 'rzip' ? 'rzip' : 'rastate' };
        offset += 8 + ((size + 7) & ~7);
    }
    throw new Error('RASTATE without a MEM block');
}
