import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { Cdp, expandJobs, runJobs } from '../../server/frames/builder_step_shots.ts';
import { frameLaunchOptions, openFramePage } from '../../server/frames/browser.ts';
import { decodePng } from '../../server/frames/raster_image.ts';

type CaptureJob = { out: string; width: number; height: number; steps: number[]; stage: string };
type CaptureIndex = { code: string; resolvedCode: string; stage: string; shots: {
  step: number; errors: string[]; title: string; part: string; endSameStep: boolean; file: string; endFile: string;
}[] };

function framePageDouble(): { browser: Browser; session: EventEmitter; page: EventEmitter } {
  class Session extends EventEmitter {
    async send(method: string): Promise<Record<string, never>> {
      if (method === 'fail') {
        this.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'before rejection' }] });
        throw new Error('command rejected');
      }
      return {};
    }
  }
  const session = new Session();
  const page = Object.assign(new EventEmitter(), { context: () => ({ newCDPSession: async () => session }) });
  const browser = { newPage: async () => page } as unknown as Browser;
  return { browser, session, page };
}

test('the browser bridge waits for late events and clears its receive timeouts', async () => {
  const { browser, session, page } = framePageDouble();
  const { socket } = await openFramePage(browser, { width: 320, height: 240 });
  const c = new Cdp(socket);
  const drained = c.drain(0.02);
  session.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'late event' }] });
  try {
    await drained;
    assert.deepEqual(c.takeErrors(), ['console.error: late event']);
    assert.equal(await socket.recv(1), undefined);
    session.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'after timeout' }] });
    assert.match(String(await socket.recv(0)), /after timeout/);
    const pending = socket.recv(1000);
    page.emit('close');
    await assert.rejects(pending, /frame page closed/);
  } finally {
    page.emit('close');
  }
});

test('a rejected CDP command retains queued runtime events for diagnostics', async () => {
  const { browser, page } = framePageDouble();
  const { socket } = await openFramePage(browser, { width: 320, height: 240 });
  const c = new Cdp(socket);
  try {
    await assert.rejects(c.send('fail'), /command rejected/);
    assert.deepEqual(c.takeErrors(), ['console.error: before rejection']);
  } finally {
    page.emit('close');
  }
});

test('frameLaunchOptions selects hardware EGL, then Mesa llvmpipe, then SwiftShader on Linux and preserves non-Linux overrides', () => {
  const gpu = frameLaunchOptions({ platform: 'linux', env: {}, hasGpu: true, hasMesa: true });
  assert.deepEqual(gpu.args, ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu']);
  assert.equal(gpu.env, undefined);

  const forcedGpu = frameLaunchOptions({ platform: 'linux', env: { MONOLITH_FRAMES_GPU: '1' }, hasGpu: false, hasMesa: true });
  assert.deepEqual(forcedGpu.args, ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu']);

  const mesa = frameLaunchOptions({ platform: 'linux', env: { KEEP: 'yes', DROP: undefined }, hasGpu: false, hasMesa: true });
  assert.deepEqual(mesa.args, ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--disable-gpu-compositing']);
  assert.deepEqual(mesa.env, {
    KEEP: 'yes',
    LIBGL_ALWAYS_SOFTWARE: '1',
    GALLIUM_DRIVER: 'llvmpipe',
    EGL_PLATFORM: 'surfaceless',
    __EGL_VENDOR_LIBRARY_FILENAMES: '/usr/share/glvnd/egl_vendor.d/50_mesa.json',
    __GLX_VENDOR_LIBRARY_NAME: 'mesa',
  });

  const gpuZeroMesa = frameLaunchOptions({ platform: 'linux', env: { MONOLITH_FRAMES_GPU: '0' }, hasGpu: true, hasMesa: true });
  assert.deepEqual(gpuZeroMesa.args, mesa.args);
  assert.equal(gpuZeroMesa.env?.['GALLIUM_DRIVER'], 'llvmpipe');

  const gpuZeroSwift = frameLaunchOptions({ platform: 'linux', env: { MONOLITH_FRAMES_GPU: '0' }, hasGpu: true, hasMesa: false });
  assert.deepEqual(gpuZeroSwift.args, ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
  assert.equal(gpuZeroSwift.env, undefined);

  const swift = frameLaunchOptions({ platform: 'linux', env: {}, hasGpu: false, hasMesa: false });
  assert.deepEqual(swift.args, ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
  assert.equal(swift.env, undefined);

  const macDefault = frameLaunchOptions({ platform: 'darwin', env: {}, hasGpu: true, hasMesa: true });
  assert.deepEqual(macDefault.args, ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
  assert.equal(macDefault.env, undefined);

  const macGpu = frameLaunchOptions({ platform: 'darwin', env: { MONOLITH_FRAMES_GPU: '1' }, hasGpu: false, hasMesa: false });
  assert.deepEqual(macGpu.args, ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']);
  assert.equal(macGpu.env, undefined);

  const win = frameLaunchOptions({ platform: 'win32', env: {}, hasGpu: false, hasMesa: false });
  assert.deepEqual(win.args, ['--use-angle=d3d11', '--ignore-gpu-blocklist']);
});

test('runJobs captures through Playwright and closes its browser on success and failure', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'frames-browser-'));
  const browsers: Browser[] = [];
  const launch = chromium.launch.bind(chromium);
  const expected = frameLaunchOptions();
  t.mock.method(chromium, 'launch', async (options: Parameters<typeof chromium.launch>[0]) => {
    assert.equal(options?.headless, true);
    assert.deepEqual(options?.args, expected.args);
    assert.deepEqual(options?.env, expected.env);
    const browser = await launch(options);
    browsers.push(browser);
    return browser;
  });
  const modules: Record<string, string> = {
    '/core/util.js': 'export const cfgCode = () => "B"',
    '/core/state.js': 'export const ST = {}',
    '/core/state-model.js': 'export const MODEL_STATE = { registry: new Map([["part", {}]]) }',
    '/core/state-guide.js': 'export const pages = () => [{ page: {} }]',
    '/core/state-player.js': 'export const PLAYER_STATE = { animOn: false }',
    '/core/state-cursor.js': 'export const CURSOR_STATE = { cur: 0, t: 0 }',
    '/builder/app-stage-nav.js': `import { CURSOR_STATE } from '../core/state-cursor.js'
      export const chainNext = () => null
      export const setProgress = t => { CURSOR_STATE.t = t }
      export const displayedStep = index => index
      export const go = (index, t) => { CURSOR_STATE.cur = index; CURSOR_STATE.t = t }`,
  };
  const server = http.createServer((request, response) => {
    const module = modules[request.url ?? ''];
    response.setHeader('Content-Type', module ? 'text/javascript' : 'text/html');
    response.end(module ?? (request.url === '/builder.html' ? `<body class="booted"><div id="pvStep"></div><div id="pvTitle">Fixture</div><div id="pvPart">Part</div><script>
      function step() { document.querySelector('#pvStep').textContent = location.hash.split('/').at(-1) + '/2' }
      step()
      addEventListener('hashchange', step)
      console.error('capture fixture event')
    </script></body>` : '<body>not ready</body>'));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/`;
    // Let Chromium draw the first compositor frame after navigation.
    const jobs = expandJobs({ base, project: 'fixture', settle: 0.2, timeout: 5, end: true, jobs: [
      { code: 'A', stage: 'one', steps: '1-2', width: 320, height: 240, out: path.join(directory, 'one') },
      { code: 'A', stage: 'two', steps: '1', width: 400, height: 300, out: path.join(directory, 'two') },
    ] }) as CaptureJob[];
    await runJobs(jobs);
    assert.equal(browsers.length, 1, 'one browser serves every job');
    const firstBrowser = browsers[0];
    assert.ok(firstBrowser);
    assert.equal(firstBrowser.isConnected(), false);
    for (const job of jobs) {
      const index = JSON.parse(fs.readFileSync(path.join(job.out, 'index.json'), 'utf8')) as CaptureIndex;
      assert.equal(index.code, 'A');
      assert.equal(index.resolvedCode, 'B');
      assert.equal(index.stage, job.stage);
      assert.deepEqual(index.shots.map((shot: { step: number }) => shot.step), job.steps);
      const firstShot = index.shots[0];
      assert.ok(firstShot);
      assert.ok(firstShot.errors.includes('console.error: capture fixture event'));
      for (const shot of index.shots) {
        assert.equal(shot.title, 'Fixture');
        assert.equal(shot.part, 'Part');
        assert.equal(shot.endSameStep, true);
        for (const file of [shot.file, shot.endFile]) {
          const png = decodePng(fs.readFileSync(path.join(job.out, file)));
          assert.deepEqual([png.width, png.height], [job.width, job.height]);
        }
        assert.ok(fs.existsSync(path.join(job.out, shot.file.replace('.png', '_s.png'))));
      }
    }
    await assert.rejects(runJobs([{ ...jobs[0], base: base + 'missing/', timeout: 0.1 }]), /Builder not ready/);
    assert.equal(browsers.length, 2);
    const failedBrowser = browsers[1];
    assert.ok(failedBrowser);
    assert.equal(failedBrowser.isConnected(), false, 'capture errors still close the browser');
  } finally {
    for (const browser of browsers) await browser.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
