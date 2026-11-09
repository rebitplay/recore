#!/usr/bin/env node
/*
 * A private playground for the melonDS 1.x experiment, outside Rebit's app: one page that runs a
 * melondsjit Recore artifact with the JIT and the WebGL2 renderer switchable, real-game fixtures
 * and the 1.x benchmark scenes, touch controls for phones and a stats overlay.
 *
 *   REBIT_FIXTURES=/tmp/rt-fixtures node tools/melonds-playground/serve.mjs [host] [port]
 *
 * Binds to the NetBird address (wt0) by default, never 0.0.0.0: the fixtures are private.
 * Artifacts come from build/out (melondsjit_*.js/.wasm); ?artifact=<name> picks one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(root, 'build/out');
const fixtures = process.env.REBIT_FIXTURES ?? '/tmp/rt-fixtures';

function netbirdAddress() {
    try {
        const text = execFileSync('ip', ['-4', 'addr', 'show', 'wt0'], { encoding: 'utf8' });
        return text.match(/inet (\d+\.\d+\.\d+\.\d+)/)?.[1];
    } catch {
        return null;
    }
}
const host = process.argv[2] ?? netbirdAddress();
const port = Number(process.argv[3] ?? 8790);
if (!host || host === '0.0.0.0') {
    console.error('no NetBird address (wt0); pass the host to bind, e.g. 127.0.0.1');
    process.exit(1);
}

function games() {
    const dir = path.join(fixtures, 'melonds');
    if (!existsSync(dir)) return [];
    const scenesDir = path.join(fixtures, 'melonds-1x');
    const scenes = existsSync(scenesDir) ? readdirSync(scenesDir) : [];
    return readdirSync(dir)
        .filter((id) => existsSync(path.join(dir, id, 'meta.json')))
        .sort()
        .map((id) => {
            const meta = JSON.parse(readFileSync(path.join(dir, id, 'meta.json'), 'utf8'));
            return {
                id,
                name: meta.name,
                rom: meta.rom,
                romSize: statSync(path.join(dir, id, meta.rom)).size,
                sram: !!meta.saves.find((s) => s.type === 'sram'),
                scenes: scenes.filter((f) => f.startsWith(`${id}-`) && f.endsWith('.state')).map((f) => f.slice(id.length + 1, -6)),
            };
        });
}

function artifacts() {
    return readdirSync(out)
        .filter((f) => /^melonds(1x|jit)_.*\.js$/.test(f))
        .map((f) => ({ name: f.slice(0, -3), time: statSync(path.join(out, f)).mtimeMs }))
        // released builds first (newest first), then development builds
        .sort((a, b) => a.name.endsWith('_dev') - b.name.endsWith('_dev') || b.time - a.time)
        .map((a) => a.name);
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };

// PLAYGROUND_CERT/PLAYGROUND_KEY: https, which the client runtime's AudioWorklet needs off localhost
const tls = process.env.PLAYGROUND_CERT && process.env.PLAYGROUND_KEY
    ? { cert: readFileSync(process.env.PLAYGROUND_CERT), key: readFileSync(process.env.PLAYGROUND_KEY) }
    : null;
const handler = (request, response) => {
    const url = new URL(request.url, `http://${host}`);
    if (url.pathname === '/api/log') {
        // the page reports what happened on the device (errors, the core's log)
        let body = '';
        request.on('data', (c) => (body += c));
        request.on('end', () => console.log(`[device ${request.socket.remoteAddress}] ${body.slice(0, 4000)}`));
        response.writeHead(204);
        return response.end();
    }
    console.log(`${new Date().toISOString().slice(11, 19)} ${request.socket.remoteAddress} ${request.method} ${url.pathname} ${request.headers['user-agent']?.slice(0, 120) ?? ''}`);
    const send = (status, body, type = 'application/octet-stream') => {
        response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
        response.end(body);
    };
    const file = (p) => {
        if (!existsSync(p)) return send(404, 'not found');
        const body = readFileSync(p);
        response.on('finish', () => console.log(`   sent ${url.pathname} (${body.length} bytes)`));
        send(200, body, types[path.extname(p)] ?? 'application/octet-stream');
    };
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/') return file(path.join(here, 'index.html'));
    // the same game on rebit-client's Recore runtime (built into ./client, see .playground-recore)
    if (url.pathname === '/client' || url.pathname === '/client/') return file(path.join(here, 'client/index.html'));
    if (parts[0] === 'client' && parts[1] === 'assets' && /^[\w.-]+\.(js|css|wasm)$/.test(parts[2] ?? '')) return file(path.join(here, 'client/assets', parts[2]));
    if (url.pathname === '/api/list') return send(200, JSON.stringify({ games: games(), artifacts: artifacts() }), 'application/json');
    if (parts[0] === 'out' && /^melonds(1x|jit)_[\w.]+\.(js|wasm)$/.test(parts[1] ?? '')) return file(path.join(out, parts[1]));
    const game = games().find((g) => g.id === parts[1]);
    if (parts[0] === 'rom' && game) return file(path.join(fixtures, 'melonds', game.id, game.rom));
    if (parts[0] === 'sram' && game) {
        const meta = JSON.parse(readFileSync(path.join(fixtures, 'melonds', game.id, 'meta.json'), 'utf8'));
        const sram = meta.saves.find((s) => s.type === 'sram');
        return sram ? file(path.join(fixtures, 'melonds', game.id, sram.file)) : send(404, 'no save');
    }
    if (parts[0] === 'state' && game && game.scenes.includes(parts[2])) return file(path.join(fixtures, 'melonds-1x', `${game.id}-${parts[2]}.state`));
    if (parts[0] === 'bios' && ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin'].includes(parts[1])) return file(path.join(fixtures, 'bios/nds', parts[1]));
    send(404, 'not found');
};
const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
server.listen(port, host, () => console.log(`melonDS 1.x playground: ${tls ? 'https' : 'http'}://${host}:${port}/`));
