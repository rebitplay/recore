#!/usr/bin/env node
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const client = path.resolve(root, process.env.REBIT_CLIENT_DIR ?? '../rebit-client');
const fixtures = path.resolve(process.env.REBIT_FIXTURES ?? path.join(client, 'dist/rt-fixtures'));
const artifact = path.resolve(process.argv[2] ?? path.join(root, '../build-cores/build/melonds-android-20260906/retroarch'));
const games = [
    { id: '1043', state: 'state-956053-melonds@1.22.2.bin' },
    { id: '5341', state: 'state-732425-melonds@1.22.2.bin' },
];
const nostalgist = path.join(client, 'node_modules/.pnpm/nostalgist@0.21.1/node_modules/nostalgist/dist/nostalgist.umd.js');
if (!existsSync(path.join(artifact, 'melonds_libretro.js')) || !existsSync(path.join(artifact, 'melonds_libretro.wasm')))
    throw new Error(`RetroArch artifact not found in ${artifact}`);
if (!existsSync(nostalgist)) throw new Error(`Nostalgist UMD not found at ${nostalgist}`);

const files = new Map([
    ['/nostalgist.umd.js', nostalgist],
    ['/core.js', path.join(artifact, 'melonds_libretro.js')],
    ['/core.wasm', path.join(artifact, 'melonds_libretro.wasm')],
]);
for (const name of ['biosnds7.rom', 'biosnds9.rom', 'firmware.bin', 'BIOSGBA.ROM', 'key.cfg'])
    files.set(`/bios/${name}`, path.join(fixtures, 'bios/nds', name));
for (const game of games) {
    const meta = JSON.parse(readFileSync(path.join(fixtures, 'melonds', game.id, 'meta.json'), 'utf8'));
    game.rom = meta.rom;
    files.set(`/rom/${game.id}`, path.join(fixtures, 'melonds', game.id, meta.rom));
    files.set(`/state/${game.id}`, path.join(fixtures, 'melonds', game.id, game.state));
}

const html = `<!doctype html><meta charset="utf-8"><canvas id="screen" width="256" height="384"></canvas><script src="/nostalgist.umd.js"></script><script>
window.runRetroarchBench = async ({ game, frames }) => {
  const errors = [];
  const canvas = document.querySelector('#screen');
  let count = 0, start = 0, frameStart = 0, samples = [];
  const logs = [];
  const module = {
    canvas,
    print: (...args) => { logs.push(args.join(' ')); console.log(...args); },
    printErr: (...args) => { logs.push(args.join(' ')); console.warn(...args); },
    onAbort: (reason) => errors.push(String(reason)),
    preMainLoop: () => { frameStart = performance.now(); },
    postMainLoop: () => { if (start) { count += 1; samples.push(performance.now() - frameStart); } },
  };
  const n = await Nostalgist.prepare({
    core: { name: 'melonds', js: '/core.js', wasm: '/core.wasm' },
    rom: { fileName: game + '.nds', fileContent: await (await fetch('/rom/' + game)).blob() },
    bios: ['biosnds7.rom','biosnds9.rom','firmware.bin','BIOSGBA.ROM','key.cfg'].map((name) => ({ fileName: name, fileContent: '/bios/' + name })),
    element: canvas,
    cache: false,
    sramType: 'sav',
    runEmulatorManually: true,
    respondToGlobalEvents: false,
    style: { width: '100%', height: '100%', position: 'static' },
    retroarchCoreConfig: { melonds_touch_mode: 'Touch', melonds_screen_layout: 'Top/Bottom', melonds_screen_gap: '0', melonds_opengl_renderer: 'enabled' },
    retroarchConfig: {
      audio_enable: true, savestate_thumbnail_enable: false, savestate_auto_load: false, savestate_auto_save: false,
      video_vsync: true, video_smooth: false, video_shader_enable: false, video_hard_sync: false, video_scale: 1,
      video_gpu_screenshot: false, audio_latency: 64, fastforward_ratio: 2, fastforward_frameskip: true,
      input_player1_analog_dpad_mode: 0, input_toggle_fast_forward: 'nul', input_hold_fast_forward: 'nul',
      input_toggle_slowmotion: 'nul', input_hold_slowmotion: 'nul',
    },
    emscriptenModule: module,
  });
  await n.start();
  await n.loadState(await (await fetch('/state/' + game)).blob());
  await new Promise((resolve) => setTimeout(resolve, 2000));
  count = 0; samples = []; start = performance.now();
  await new Promise((resolve) => {
    const tick = () => count >= frames ? resolve() : setTimeout(tick, 10);
    tick();
  });
  const elapsed = performance.now() - start;
  n.pause();
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    game, count, elapsedMs: elapsed, fps: count * 1000 / elapsed,
    frameAvgMs: samples.reduce((a, b) => a + b, 0) / samples.length,
    frameP95Ms: samples.slice().sort((a, b) => a - b)[Math.floor(samples.length * .95)],
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
    coreLogs: logs.filter((line) => /OpenGL|software|renderer|WebGL|melonDS/i.test(line)).slice(0, 12),
    errors,
  };
};
</script>`;

const server = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end(html);
    }
    const file = files.get(pathname);
    if (!file || !existsSync(file)) {
        response.writeHead(404);
        return response.end();
    }
    response.writeHead(200, {
        'content-type': pathname.endsWith('.wasm') ? 'application/wasm' : pathname.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
        'content-length': String(readFileSync(file).length),
    });
    createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const { chromium } = createRequire(path.join(client, 'package.json'))('@playwright/test');
const browser = await chromium.launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan', '--enable-features=Vulkan'] });
try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.goto(base);
    for (const game of games) {
        const result = await page.evaluate((input) => window.runRetroarchBench(input), { game: game.id, frames: 600 });
        console.log(JSON.stringify(result));
        await page.reload();
    }
} finally {
    await browser.close();
    server.close();
}
