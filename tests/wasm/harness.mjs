/* A minimal Node host over the recore_* ABI, for headless artifact tests. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RETRO_PIXEL_FORMAT_0RGB1555 = 0;
const RETRO_PIXEL_FORMAT_XRGB8888 = 1;
const RETRO_PIXEL_FORMAT_RGB565 = 2;

export async function loadArtifact(jsPath) {
    const { default: createRecoreModule } = await import(pathToFileURL(jsPath).href);
    const wasmBinary = readFileSync(jsPath.replace(/\.js$/, '.wasm'));
    const logs = [];
    const module = await createRecoreModule({
        wasmBinary,
        print: (line) => logs.push(line),
        printErr: (line) => logs.push(line),
    });

    const call = (name, ...args) => module[`_${name}`](...args);
    const text = (pointer) => (pointer ? module.UTF8ToString(pointer) : null);
    const view = () => new DataView(module.HEAPU8.buffer);
    const withString = (value, fn) => {
        const bytes = module.lengthBytesUTF8(value) + 1;
        const pointer = call('recore_alloc', bytes);
        module.stringToUTF8(value, pointer, bytes);
        try {
            return fn(pointer);
        } finally {
            call('recore_free', pointer);
        }
    };

    return {
        module,
        logs,
        call,
        abi: () => text(call('recore_abi_version')),
        info: () => JSON.parse(text(call('recore_info_json'))),
        options: () => JSON.parse(text(call('recore_options_json'))),
        needsFile: (path) => withString(path, (pointer) => call('recore_needs_file', pointer)) === 1,
        loadContent(path, bytes) {
            const pointer = call('recore_alloc', bytes.length);
            module.HEAPU8.set(bytes, pointer);
            const result = withString(path, (pathPointer) => call('recore_load_game', pathPointer, pointer, bytes.length));
            if (result !== 0) throw new Error(`recore_load_game failed: ${result}\n${logs.join('\n')}`);
        },
        /** Writes a file into the module's file system (content the core reads by path, BIOS files). */
        writeFile(path, bytes) {
            module.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
            module.FS.writeFile(path, bytes);
        },
        /** Loads content the core reads from the file system (need_fullpath), already written there. */
        loadPath(path) {
            const result = withString(path, (pathPointer) => call('recore_load_game', pathPointer, 0, 0));
            if (result !== 0) throw new Error(`recore_load_game failed: ${result}\n${logs.join('\n')}`);
        },
        withString,
        text,
        runFrame(flags = 7) {
            const result = call('recore_run_frame', flags);
            if (result !== 0) throw new Error(`recore_run_frame failed: ${result}`);
        },
        av() {
            const base = call('recore_av');
            const v = view();
            return {
                changed: v.getUint32(base + 4, true),
                fps: v.getFloat64(base + 8, true),
                sampleRate: v.getFloat64(base + 16, true),
                baseWidth: v.getUint32(base + 24, true),
                baseHeight: v.getUint32(base + 28, true),
                maxWidth: v.getUint32(base + 32, true),
                maxHeight: v.getUint32(base + 36, true),
                aspect: v.getFloat32(base + 40, true),
                rotation: v.getUint32(base + 44, true),
            };
        },
        frame() {
            const base = call('recore_frame');
            const v = view();
            return {
                data: v.getUint32(base + 4, true),
                width: v.getUint32(base + 8, true),
                height: v.getUint32(base + 12, true),
                pitch: v.getUint32(base + 16, true),
                pixelFormat: v.getUint32(base + 20, true),
                serial: v.getUint32(base + 24, true),
                frame: v.getBigUint64(base + 32, true),
            };
        },
        /** [r, g, b] of one pixel of a frame, whatever the core's pixel format. */
        pixel(frame, x, y) {
            const v = view();
            const offset = frame.data + y * frame.pitch;
            if (frame.pixelFormat === RETRO_PIXEL_FORMAT_XRGB8888) {
                const value = v.getUint32(offset + x * 4, true);
                return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
            }
            const value = v.getUint16(offset + x * 2, true);
            if (frame.pixelFormat === RETRO_PIXEL_FORMAT_RGB565) {
                return [((value >> 11) & 0x1f) << 3, ((value >> 5) & 0x3f) << 2, (value & 0x1f) << 3];
            }
            if (frame.pixelFormat === RETRO_PIXEL_FORMAT_0RGB1555) {
                return [((value >> 10) & 0x1f) << 3, ((value >> 5) & 0x1f) << 3, (value & 0x1f) << 3];
            }
            throw new Error(`unknown pixel format ${frame.pixelFormat}`);
        },
        setButtons(port, buttons) {
            const base = call('recore_input_block');
            view().setUint32(base + port * 44 + 4, buttons, true);
        },
        /** A port's mouse for the next frame: movement, RECORE_MOUSE_* buttons, wheel. */
        setMouse(port, { dx = 0, dy = 0, buttons = 0, wheel = 0 } = {}) {
            const base = call('recore_input_block') + port * 44;
            const v = view();
            v.setUint16(base + 26, buttons, true);
            v.setInt16(base + 28, dx, true);
            v.setInt16(base + 30, dy, true);
            v.setInt16(base + 32, wheel, true);
        },
        /** Queues a keyboard event (RETROK_* code) for the next frame. */
        key(down, keycode, character = 0) {
            const result = call('recore_key_event', down ? 1 : 0, keycode, character, 0);
            if (result !== 0) throw new Error(`recore_key_event failed: ${result}`);
        },
        /** Sets a core option (before recore_init, or later as an update). */
        option(key, value) {
            return withString(key, (k) => withString(value, (v) => call('recore_option_set', k, v)));
        },
        /** Every file under a directory of the module's file system, relative paths to bytes. */
        files(directory) {
            const out = new Map();
            const visit = (relative) => {
                const at = relative ? `${directory}/${relative}` : directory;
                if (!module.FS.analyzePath(at).exists) return;
                for (const name of module.FS.readdir(at)) {
                    if (name === '.' || name === '..') continue;
                    const path = relative ? `${relative}/${name}` : name;
                    const stat = module.FS.lstat(`${directory}/${path}`);
                    if (module.FS.isDir(stat.mode)) visit(path);
                    else out.set(path, module.FS.readFile(`${directory}/${path}`).slice());
                }
            };
            visit('');
            return out;
        },
        memory(id) {
            const pointer = call('recore_memory_data', id);
            const size = call('recore_memory_size', id);
            return pointer ? module.HEAPU8.slice(pointer, pointer + size) : new Uint8Array();
        },
        /** Writes bytes into a core memory region (e.g. SAVE_RAM before the first frame). */
        writeMemory(id, bytes) {
            const pointer = call('recore_memory_data', id);
            const size = call('recore_memory_size', id);
            if (!pointer || !size) throw new Error(`memory ${id} is not available`);
            module.HEAPU8.set(bytes.subarray(0, size), pointer);
        },
        /** Replaces the active cheats with these codes (core format), like a frontend's cheat list. */
        cheats(codes) {
            call('recore_cheat_reset');
            codes.forEach((code, index) => withString(code, (pointer) => call('recore_cheat_set', index, 1, pointer)));
        },
        audioPeak(maxFrames = 8192) {
            const frames = call('recore_audio_read', maxFrames);
            const pcm = new Int16Array(module.HEAPU8.buffer, call('recore_audio_buffer'), frames * 2);
            let peak = 0;
            for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
            return peak;
        },
        saveState() {
            const size = call('recore_state_size');
            const pointer = call('recore_alloc', size);
            try {
                const written = call('recore_state_save', pointer, size);
                if (written !== size) throw new Error('recore_state_save failed');
                return module.HEAPU8.slice(pointer, pointer + size);
            } finally {
                call('recore_free', pointer);
            }
        },
        loadState(bytes) {
            const pointer = call('recore_alloc', bytes.length);
            module.HEAPU8.set(bytes, pointer);
            try {
                const result = call('recore_state_load', pointer, bytes.length);
                if (result !== 0) throw new Error(`recore_state_load failed: ${result}`);
            } finally {
                call('recore_free', pointer);
            }
        },
        stateHash: (seed = 0n) => call('recore_state_hash', seed),
        drainEvents() {
            const events = [];
            for (let pointer = call('recore_event_next'); pointer; pointer = call('recore_event_next')) {
                const v = view();
                events.push({ type: v.getUint32(pointer + 4, true), a: v.getInt32(pointer + 8, true), text: text(pointer + 20) });
                call('recore_event_pop');
            }
            return events;
        },
    };
}
