import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as shots from '../../server/frames/builder_step_shots.ts';
import { REFERENCE_SHOT_SIZE, ROLE_TINT_LEGEND, ROLE_TINT_PALETTE, captureReferenceFrameJs, roleTintForStep, shotModeFields } from '../../server/frames/shot_frame.ts';

type Json = Record<string, any>;

const realShotHooks = { ...shots.shotHooks };
beforeEach(() => {
  let now = 0;
  Object.assign(shots.shotHooks, { now: () => now, sleep: async (seconds: number) => { now += seconds; } });
});
afterEach(() => { Object.assign(shots.shotHooks, realShotHooks); });

function visibleResult(expression: string, booted = true, covered = false): boolean {
  const overlay = (id: string): object | null => {
    assert.equal(id, 'loadOverlay', 'unsupported visibility element');
    return covered ? {} : null;
  };
  const document = new Proxy({
    body: { classList: { contains: (name: string) => { assert.equal(name, 'booted'); return booted; } } },
    getElementById: overlay,
    querySelector: (selector: string) => { assert.equal(selector, '#loadOverlay'); return overlay(selector.slice(1)); },
  }, { get: (target, name: string) => {
    assert.ok(Object.hasOwn(target, name), 'unsupported visibility property: ' + name);
    return Reflect.get(target, name) as unknown;
  } });
  const value: unknown = runInNewContext(expression, { document }, { timeout: 100 });
  assert.equal(typeof value, 'boolean', 'unsupported visibility expression: ' + expression);
  return value as boolean;
}

test('step ranges and lists', () => {
  assert.deepEqual(shots.parseSteps('1-3'), [1, 2, 3]);
  assert.deepEqual(shots.parseSteps('4,7,9-10'), [4, 7, 9, 10]);
  assert.deepEqual(shots.parseSteps(' 2 , 5-6 ,'), [2, 5, 6]);
  assert.deepEqual(shots.parseSteps(''), []);
});

test('the code is upper-cased in an address', () => {
  assert.equal(shots.addressCode('opt_001-opt_001'), 'OPT_001-OPT_001');
  assert.equal(shots.addressCode(' 1-p '), '1-P');
});

test('a single field is a code, and a malformed code is refused', () => {
  assert.equal(shots.addressCode('F2_250'), 'F2_250');
  assert.equal(shots.addressCode('f2_250'), 'F2_250');
  assert.equal(shots.addressCode('M-FL-2-9-0-H-S-FT-NP-N-N'), 'M-FL-2-9-0-H-S-FT-NP-N-N');
  assert.throws(() => shots.addressCode('250'), shots.SystemExit, 'an all-digit single field is not a code');
  assert.throws(() => shots.addressCode(''), shots.SystemExit);
  assert.throws(() => shots.addressCode('-FL'), shots.SystemExit);
  assert.throws(() => shots.addressCode('FL-'), shots.SystemExit);
  assert.throws(() => shots.addressCode('FL--1'), shots.SystemExit);
  assert.throws(() => shots.addressCode('FL+A'), shots.SystemExit);
});

test('the one build of a project with no options is addressed as ALL', () => {
  assert.equal(shots.addressCode('ALL'), 'ALL');
  assert.equal(shots.addressCode('all'), 'ALL');
  assert.equal(shots.addressCode('ALL-250'), 'ALL-250');
  assert.equal(shots.builderHash('single', 'ALL', 'base-plate', 2), '#single/ALL/base-plate/2');
  assert.throws(() => shots.addressCode(''), (error: Error) => error instanceof shots.SystemExit && /--code "" /.test(error.message) && /\bALL\b/.test(error.message), 'an empty code is refused and the refusal names ALL');
});

test('builder hash grammar', () => {
  assert.equal(shots.builderHash('beta-module', '5-fi', 'prepare', 3), '#beta-module/5-FI/prepare/3');
  assert.throws(() => shots.builderHash('Beta Module', '5-FI', 'prepare', 1), shots.SystemExit);
});

const DOC: Json = {
  base: 'http://127.0.0.1:8790', project: 'beta-module', width: 1500, height: 900,
  settle: 1.5, end: true,
  jobs: [
    { code: '1-P', stage: 'prepare', steps: '1-2', out: 'shots/1-P/prepare' },
    { code: '5-fi', stage: 'prepare', steps: '3', out: 'shots/5-FI/prepare', end: false, width: 800, settle: 0.3,
      base: 'http://127.0.0.1:8790/', project: 'beta-module' },
  ],
};

test('job file: defaults then overrides', () => {
  const jobs = shots.expandJobs(DOC);
  assert.equal(jobs.length, 2);
  const [a, b] = jobs as [Json, Json];
  assert.equal(a.base, 'http://127.0.0.1:8790/');
  assert.deepEqual([a.project, a.code, a.stage, a.steps], ['beta-module', '1-P', 'prepare', [1, 2]]);
  assert.deepEqual([a.width, a.height, a.settle, a.end], [1500, 900, 1.5, true]);
  assert.equal(a.timeout, shots.DEFAULTS.timeout);
  assert.deepEqual([b.width, b.height, b.settle, b.end, b.steps], [800, 900, 0.3, false, [3]]);
});

test('load key decides between reload and hash change', () => {
  const [a, b] = shots.expandJobs(DOC) as [Json, Json];
  assert.notDeepEqual(shots.loadKey(a), shots.loadKey(b));
  const same = { ...a, steps: [5] };
  assert.deepEqual(shots.loadKey(a), shots.loadKey(same));
  assert.deepEqual(shots.loadKey(b), ['http://127.0.0.1:8790/', 'beta-module', '5-FI', 'prepare']);
});

test('missing fields fail before the browser starts', () => {
  assert.throws(() => shots.expandJobs({ jobs: [{ code: '1-P', stage: 'prepare', steps: '1' }] }), shots.SystemExit);
  assert.throws(() => shots.expandJobs({ project: 'alpha', jobs: [] }), shots.SystemExit);
  assert.throws(() => shots.expandJobs({ project: 'alpha', jobs: [{ code: 'FL-', stage: 'x', steps: '1', out: 'o' }] }), shots.SystemExit);
});

test('single job from command-line arguments', () => {
  const ns = { project: 'alpha', code: 'm-fl-2-9-0-h-s-ft-np-n-n', stage: 'belts', steps: '1,3', out: 'o',
    base: 'http://127.0.0.1:8790/', width: 1600, height: 900, settle: 1.2, timeout: 60.0, end: false };
  const job = shots.jobFromArgs(ns);
  assert.deepEqual(job.steps, [1, 3]);
  assert.deepEqual(shots.loadKey(job), ['http://127.0.0.1:8790/', 'alpha', 'M-FL-2-9-0-H-S-FT-NP-N-N', 'belts']);
});

test('exception thrown text', () => {
  const t = shots.eventErrorText('Runtime.exceptionThrown', { exceptionDetails: {
    text: 'Uncaught', lineNumber: 41, url: 'http://127.0.0.1:8790/core/state.js',
    exception: { description: 'TypeError: x is undefined\n    at f (state.js:42:3)' } } });
  assert.equal(t, 'Uncaught TypeError: x is undefined (state.js:42)');
});

test('exception without an exception object', () => {
  const t = shots.eventErrorText('Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught SyntaxError: bad' } });
  assert.equal(t, 'Uncaught SyntaxError: bad');
});

test('console.error only', () => {
  const p = { type: 'error', args: [{ type: 'string', value: 'sequence' }, { type: 'number', value: 3 },
    { type: 'object', description: 'Error: boom\n at x' }] };
  assert.equal(shots.eventErrorText('Runtime.consoleAPICalled', p), 'console.error: sequence 3 Error: boom');
  assert.equal(shots.eventErrorText('Runtime.consoleAPICalled', { type: 'warning', args: [{ value: 'w' }] }), null);
  assert.equal(shots.eventErrorText('Page.frameNavigated', {}), null);
});

test('dedup and cap', () => {
  assert.deepEqual(shots.dedupErrors(['a', 'b', 'a', '', null, 'c', 'b']), ['a', 'b', 'c']);
  const many = Array.from({ length: 200 }, (_, i) => `e${i % 30}`);
  const out = shots.dedupErrors(many);
  assert.equal(out.length, shots.ERROR_CAP);
  assert.deepEqual(out.slice(0, 3), ['e0', 'e1', 'e2']);
  assert.deepEqual(shots.dedupErrors(many, 5), ['e0', 'e1', 'e2', 'e3', 'e4']);
});

test('Cdp keeps events and hands out error texts', async () => {
  class FakeWs implements shots.DevToolsSocket {
    frames: Json[];
    sent: Json[] = [];
    constructor(frames: Json[]) { this.frames = [...frames]; }
    send(data: string): void { this.sent.push(JSON.parse(data) as Json); }
    async recv(timeoutMs?: number): Promise<string | undefined> {
      if (!this.frames.length) {
        await new Promise(resolve => setTimeout(resolve, Math.min(timeoutMs ?? 1000, 1000)));
        if (!this.frames.length) return undefined;
      }
      return JSON.stringify(this.frames.shift());
    }
  }
  const ws = new FakeWs([
    { method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: 'first' }] } },
    { method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ value: 'noise' }] } },
    { id: 1, result: { ok: true } },
    { method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: 'Uncaught Error: second' } } },
  ]);
  const c = new shots.Cdp(ws);
  const reply = await c.send('Page.enable');
  await c.drain(0.01);
  assert.deepEqual(reply, { ok: true });
  assert.deepEqual(c.takeErrors(), ['console.error: first', 'Uncaught Error: second']);
  assert.deepEqual(c.takeErrors(), []);
});

test('index shape', () => {
  const entry = { step: 1, label: '1/12', title: 'T', part: 'P', file: 'step_01.png',
    endFile: 'step_01_end.png', endProgress: 1.0, endLabel: '1/12', endSameStep: true, errors: [] };
  const idx = shots.buildIndex('beta-module', '1-p', 'prepare', [entry], '5-fi');
  assert.equal(idx.code, '1-P');
  assert.equal(idx.resolvedCode, '5-FI');
  assert.equal(idx.project, 'beta-module');
  assert.equal(idx.stage, 'prepare');
  assert.deepEqual(idx.shots[0].errors, []);
  assert.equal(idx.shots[0].endSameStep, true);
});

for (const scenario of ['static', 'staggered', 'chain']) {
  test(`end capture finishes a ${scenario} instruction without entering the next one`, async () => {
    const cursor = {cur: 5, t: 0}, reached: number[] = [];
    const nav = {
      chainNext: (index: number) => scenario === 'chain' && index < 7 ? index + 1 : null,
      setProgress: (progress: number) => { cursor.t = progress; },
      go: (index: number, progress: number) => { reached.push(index); cursor.cur = index; cursor.t = progress; },
    };

    const evaluate = new Function('loadModule', 'return '+shots.END_BOUNDARY_JS.replaceAll('await import(', 'await loadModule('));
    const progress = await shots.finishCaptureStep({eval: async (expression, awaitPromise) => {
      assert.equal(expression, shots.END_BOUNDARY_JS); assert.equal(awaitPromise, true);
      return evaluate(async (module: string) => module.endsWith('app-stage-nav.js') ? nav : {CURSOR_STATE: cursor});
    }});
    assert.equal(progress, 1); assert.equal(cursor.t, 1);
    assert.equal(cursor.cur, scenario === 'chain' ? 7 : 5);
    assert.deepEqual(reached, scenario === 'chain' ? [7] : []);
  });
}
test('an incomplete native endpoint is refused before writing an end frame', async () => {
  await assert.rejects(shots.finishCaptureStep({eval: async () => 0.2}), /end boundary/);
});

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shots-policy-test-'));
}

class CaptureCdp extends shots.Cdp {
  resolvedCode: unknown;
  navigations: string[] = [];
  hashes: string[] = [];
  screenshots = 0;
  readbacks = 0;
  private step = 1;
  log: string[] = [];
  visible = (expression: string): boolean => visibleResult(expression);

  constructor(resolvedCode: unknown) {
    super({ send: () => { throw new Error('Unexpected socket send'); }, recv: async () => undefined });
    this.resolvedCode = resolvedCode;
  }

  override async send(method: string, params: Record<string, unknown> = {}): Promise<Json> {
    if (method === 'Page.navigate') this.navigations.push(String(params.url));
    else if (method === 'Page.captureScreenshot') {
      this.screenshots++;
      this.log.push('shot');
      return { data: Buffer.from('screenshot').toString('base64') };
    } else assert.equal(method, 'Emulation.setDeviceMetricsOverride');
    return {};
  }

  override async eval(expression: string, awaitPromise = false): Promise<unknown> {
    if (expression.includes("import('./core/util.js')")) {
      assert.equal(awaitPromise, true);
      // The first readback precedes step navigation, later reads guard each capture.
      this.readbacks++;
      return runInNewContext(expression.replaceAll('await import(', 'await loadModule('), {
        loadModule: async (module: string) => {
          assert.equal(module, './core/util.js');
          return { cfgCode: (): unknown => Array.isArray(this.resolvedCode) ? this.resolvedCode.shift() : this.resolvedCode };
        },
      }) as unknown;
    }
    if (expression.includes('MODEL_STATE.registry')) return true;
    if (expression.includes('PLAYER_STATE.animOn')) return false;
    if (expression.includes('nav.go(nav.displayedStep(CURSOR_STATE.cur),0)')) { this.log.push('reset'); return undefined; }
    if (expression.startsWith('location.hash=')) {
      this.log.push('hash');
      const hash: unknown = JSON.parse(expression.slice('location.hash='.length));
      assert.ok(typeof hash === 'string');
      this.hashes.push(hash);
      // A step past the stage's last leaves the Builder on its last step.
      this.step = Math.min(12, Number(hash.split('/').at(-1)));
      return undefined;
    }
    if (expression === "(document.querySelector('#pvStep')||{}).textContent||''") return `${this.step}/12`;
    if (expression.includes('url:location.href')) return { url: 'fixture', text: 'Loading' };
    if (expression.includes('#pvTitle')) return 'Title';
    if (expression.includes('#pvPart')) return 'Part';
    return this.visible(expression);
  }

  override async drain(): Promise<void> {}
}

test('every START is taken at progress 0, also on a page reused from a job that left it moved', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp('1-P');
    await shots.captureJob(c, { ...captureFixture(out), steps: [1, 3] }, null);
    assert.deepEqual(c.log, ['hash', 'reset', 'shot', 'hash', 'reset', 'shot']);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a job can ask for frames during the motion, off unless asked', () => {
  const [plain, moving] = shots.expandJobs({ project: 'beta-module', jobs: [{ code: '1-P', stage: 'prepare', steps: '1', out: 'o' }, { code: '1-P', stage: 'prepare', steps: '1', out: 'o', motion: true }] });
  assert.equal(plain?.motion, false);
  assert.equal(moving?.motion, true);
});

test('capture doubles accept alternate visibility spelling and reject unsupported DOM expressions', async () => {
  const c = new CaptureCdp('1-P');
  assert.equal(await c.eval('document.body.classList.contains("booted") && !document.querySelector("#loadOverlay")'), true);
  await assert.rejects(c.eval('document.readyState === "complete"'), /unsupported visibility property/);
  assert.throws(() => visibleResult('document.body'), /unsupported visibility expression/);
});

test('an interrupted per-frame visibility poll identifies readiness and preserves its cause', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp('1-P');
    const interrupted = new Error('Execution context was destroyed');
    let queries = 0;
    c.visible = expression => {
      if (++queries === 2) throw interrupted;
      return visibleResult(expression);
    };
    await assert.rejects(shots.captureJob(c, captureFixture(out), null), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Builder visible readiness poll interrupted.*Execution context was destroyed/);
      assert.equal(error.cause, interrupted);
      return true;
    });
    assert.equal(queries, 2, 'do not retry after per-frame context loss');
    assert.equal(c.screenshots, 0);
    assert.deepEqual(fs.readdirSync(out), []);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

function captureFixture(out: string, code = '1-p'): Json {
  return { ...shots.expandJobs({ project: 'beta-module', jobs: [{ code, stage: 'prepare', steps: '1', out, settle: 0 }] })[0],
    quiet: true, thumbnails: false };
}

function captureIndex(out: string): { code: string; resolvedCode: string; shots: { step: number }[] } {
  return JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as ReturnType<typeof captureIndex>;
}

for (const [scenario, requested, resolved] of [
  ['matching build', '1-p', '1-P'],
  ['silent fallback', 'INVALID', '5-FI'],
  ['canonical dimension defaults', 'FL', 'FL-250-250-250'],
] as const) {
  test(`capture index records the loaded configuration for a ${scenario}`, async () => {
    const out = scratch();
    try {
      const c = new CaptureCdp(resolved);
      const job = captureFixture(out, requested);
      assert.deepEqual(await shots.captureJob(c, job, null), shots.loadKey(job));
      const index = captureIndex(out);
      assert.equal(index.code, requested.toUpperCase());
      assert.equal(index.resolvedCode, resolved);
      assert.equal(c.readbacks, 2);
      assert.equal(c.navigations.length, 2);
      assert.deepEqual(c.hashes, [shots.builderHash(job.project, resolved, job.stage, 1)]);
      assert.deepEqual(index.shots, [{ step: 1, label: '1/12', title: 'Title', part: 'Part', file: 'step_01.png', errors: [] }]);
      assert.equal(fs.readFileSync(path.join(out, 'step_01.png'), 'utf8'), 'screenshot');
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });
}

test('a reused capture session reads the live configuration again without reloading', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp('1-P');
    const first = captureFixture(path.join(out, 'first'));
    const loaded = await shots.captureJob(c, first, null);
    c.resolvedCode = '5-FI';
    const second = captureFixture(path.join(out, 'second'));
    await shots.captureJob(c, second, loaded);
    assert.equal(c.navigations.length, 2);
    assert.equal(c.readbacks, 4);
    assert.equal(captureIndex(String(first.out)).resolvedCode, '1-P');
    const index = captureIndex(String(second.out));
    assert.equal(index.code, '1-P');
    assert.equal(index.resolvedCode, '5-FI');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a step past the last step of the stage is refused at once, not waited for', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp('1-P');
    const start = shots.shotHooks.now();
    await assert.rejects(shots.captureJob(c, { ...captureFixture(out), steps: [13] }, null), /step 13 is past the last step of this stage: the Builder shows 12\/12/);
    assert.ok(shots.shotHooks.now() - start < 1, 'no timeout is waited out');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('every selected step reads the settled configuration before its screenshot', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp('5-FI');
    await shots.captureJob(c, { ...captureFixture(out), steps: [1, 3] }, null);
    const index = captureIndex(out);
    assert.equal(c.readbacks, 3);
    assert.equal(index.resolvedCode, '5-FI');
    assert.deepEqual(index.shots.map(shot => shot.step), [1, 3]);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a configuration change between shots refuses an index covering different builds', async () => {
  const out = scratch();
  try {
    const c = new CaptureCdp(['1-P', '1-P', '5-FI']);
    await assert.rejects(shots.captureJob(c, { ...captureFixture(out), steps: [1, 2] }, null), /resolved configuration changed/);
    assert.equal(c.readbacks, 3);
    assert.equal(c.screenshots, 1);
    assert.equal(fs.existsSync(path.join(out, 'index.json')), false);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

for (const resolved of ['', null, 5, '123', 'BAD CODE', 'FL+A']) {
  test(`an unavailable loaded configuration (${String(resolved)}) fails before capture`, async () => {
    const out = scratch();
    try {
      const c = new CaptureCdp(resolved);
      await assert.rejects(shots.captureJob(c, captureFixture(out), null), /resolved configuration/);
      assert.equal(c.screenshots, 0);
      assert.equal(fs.existsSync(path.join(out, 'index.json')), false);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });
}

test('empty effective capture steps refuse before screenshots', async () => {
  const out = scratch();
  try {
    for (const job of [{ ...captureFixture(out), steps: [] }, { ...captureFixture(out), stepKeys: [], stageId: 'stage' }]) {
      const c = new CaptureCdp('1-P');
      const original = c.eval.bind(c);
      c.eval = (expression, wait) => expression.includes('displayedStepIndexes') ? Promise.resolve([]) : original(expression, wait);
      await assert.rejects(shots.captureJob(c, job, null), /no (?:effective )?steps/);
      assert.equal(c.screenshots, 0);
      assert.equal(fs.existsSync(path.join(out, 'index.json')), false);
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('ordinary start and end captures wait for boot and the loading cover', async () => {
  const out = scratch();
  try {
    for (const [blocker, refused] of [['cover', false], ['cover', true], ['boot', false], ['boot', true]] as const) {
      let ready = false;
      let phaseQueries = 0;
      const c = new CaptureCdp('1-P');
      const evaluate = c.eval.bind(c), send = c.send.bind(c);
      c.visible = expression => {
        ready = !refused && ++phaseQueries >= 3;
        return visibleResult(expression, blocker === 'cover' || ready, blocker === 'cover' && !ready);
      };
      c.eval = async (expression, wait) => {
        if (expression.startsWith('location.hash=')) { ready = false; phaseQueries = 0; }
        if (expression === shots.END_BOUNDARY_JS) { ready = false; phaseQueries = 0; return 1; }
        return evaluate(expression, wait);
      };
      c.send = async (method, params) => {
        if (method === 'Page.captureScreenshot') assert.equal(ready, true, 'a ready sequence and label do not prove visible readiness');
        return send(method, params);
      };
      const job = { ...captureFixture(path.join(out, `${blocker}-${refused}`)), end: true, timeout: 1 };
      if (refused) {
        await assert.rejects(shots.captureJob(c, job, null), /Builder (?:not ready|loading cover)/);
        assert.equal(c.screenshots, 0);
      } else {
        await shots.captureJob(c, job, null);
        assert.equal(c.screenshots, 2);
      }
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('motion mid-frames wait for visibility after each native go and refuse a returning cover', async () => {
  const out = scratch();
  try {
    for (const blocked of [false, true]) {
      const folder = path.join(out, String(blocked));
      fs.mkdirSync(folder);
      const samples = [{ index: 2, progress: 0.25 }, { index: 3, progress: 0.5 }];
      const reached: { index: number; progress: number }[] = [];
      let ready = false, queries = 0;
      const c: Pick<shots.Cdp, 'eval' | 'send'> = {
        eval: async (expression, wait) => {
          if (expression === shots.MOTION_SAMPLES_JS) return samples;
          if (expression.includes('nav.go(')) {
            assert.equal(wait, true);
            ready = false; queries = 0;
            return runInNewContext(expression.replaceAll('await import(', 'await loadModule('), {
              loadModule: async (module: string) => module.endsWith('app-stage-nav.js') ? {
                go: (index: number, progress: number) => { reached.push({ index, progress }); },
              } : module.endsWith('state-sequence.js') ? { SEQUENCE_STATE: { SEQ: { steps: Array.from({ length: 4 }, () => ({})) } } } : { CURSOR_STATE: { cur: 2 } },
              requestAnimationFrame: (callback: (time: number) => void) => { callback(0); },
            }) as unknown;
          }
          if (expression.includes('#pvPart')) return 'Part';
          ready = !(blocked && reached.length === 2) && ++queries >= 3;
          return visibleResult(expression, true, !ready);
        },
        send: async (method) => {
          assert.equal(method, 'Page.captureScreenshot');
          assert.equal(ready, true, 'a native go and two animation frames do not prove visible readiness');
          return { data: Buffer.from('visible frame').toString('base64') };
        },
      };
      const result = shots.captureMotionFrames(c, { ...captureFixture(folder), timeout: 1 }, 4);
      if (blocked) {
        await assert.rejects(result, /Builder loading cover/);
        assert.deepEqual(fs.readdirSync(folder), ['step_04_mid_01.png']);
      } else {
        assert.deepEqual(await result, samples.map((sample, i) => ({ ...sample, file: `step_04_mid_0${i + 1}.png`, part: 'Part' })));
        assert.deepEqual(fs.readdirSync(folder), ['step_04_mid_01.png', 'step_04_mid_02.png']);
      }
      assert.deepEqual(reached, samples);
      for (const file of fs.readdirSync(folder)) assert.equal(fs.readFileSync(path.join(folder, file), 'utf8'), 'visible frame');
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('without an out the frames go to a temporary folder under the OS temp folder', () => {
  const tmp = scratch();
  try {
    const jobs = shots.expandJobs({ project: 'alpha', jobs: [{ code: '1-P', stage: 'prepare', steps: '1' }, { code: '5-fi', stage: 'b', steps: '2', out: 'explicit' }] });
    assert.equal(jobs[0]?.out, '', 'a job without out has none until the run gives it one');
    const root = shots.temporaryOutputs(jobs, tmp);
    assert.ok(root !== null && path.dirname(root) === tmp && path.basename(root).startsWith('builder-step-shots-'));
    assert.equal(jobs[0]?.out, path.join(root, '1-1-P-prepare'));
    assert.equal(jobs[1]?.out, 'explicit', 'an explicit out is kept as given');
    assert.equal(shots.temporaryOutputs([{ ...jobs[1] }], tmp), null, 'every out explicit: no temporary folder');
    const single = [shots.jobFromArgs({ project: 'alpha', code: '1-p', stage: 'prepare', steps: '1', base: 'http://127.0.0.1:8790/', width: 10, height: 10, settle: 0, timeout: 1, end: false })];
    assert.equal(shots.temporaryOutputs(single, tmp), single[0]?.out, 'a single job writes into the temporary folder itself');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the temporary frames are deleted when the run ends, kept with --keep, and an explicit out is never deleted', async () => {
  const tmp = scratch();
  const printed: string[] = [];
  const savedPrint = shots.shotHooks.print;
  shots.shotHooks.print = (text: string): void => { printed.push(text); };
  const write = async (jobs: Record<string, any>[]): Promise<void> => {
    for (const job of jobs) {
      fs.mkdirSync(String(job.out), { recursive: true });
      fs.writeFileSync(path.join(String(job.out), 'step_01.png'), 'png');
    }
  };
  try {
    const job = (): Record<string, any> => shots.expandJobs({ project: 'alpha', jobs: [{ code: '1-P', stage: 'prepare', steps: '1' }] })[0] as Record<string, any>;
    const deleted = await shots.runWithOutputs([job()], false, write, tmp);
    assert.ok(deleted !== null && !fs.existsSync(deleted), 'deleted at the end');
    const kept = await shots.runWithOutputs([job()], true, write, tmp);
    assert.ok(kept !== null && fs.existsSync(path.join(kept, 'step_01.png')), 'kept with --keep');
    assert.ok(printed.some(line => line.includes(kept) && line.includes('delete')), printed.join(' | '));
    const failed = shots.runWithOutputs([job()], false, async jobs => { await write(jobs); throw new Error('browser died'); }, tmp);
    await assert.rejects(failed, /browser died/);
    assert.deepEqual(fs.readdirSync(tmp).filter(name => name !== path.basename(kept)), [], 'a failed run deletes its frames too');
    const explicit = path.join(tmp, 'explicit');
    assert.equal(await shots.runWithOutputs([{ ...job(), out: explicit }], false, write, tmp), null);
    assert.ok(fs.existsSync(path.join(explicit, 'step_01.png')), 'an explicit out belongs to the caller and is never deleted');
  } finally {
    shots.shotHooks.print = savedPrint;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the command line needs no --out, and --keep is a flag', () => {
  const plain = shots.parseArgv(['--project', 'alpha', '--code', '1-P', '--stage', 'prepare', '--steps', '1-2']);
  assert.equal(plain.keep, false);
  assert.equal(plain.jobs[0]?.out, '');
  assert.equal(shots.parseArgv(['--project', 'alpha', '--code', '1-P', '--stage', 'prepare', '--steps', '1', '--keep']).keep, true);
});

test('motion capture samples each native stagger window and each chain member', async () => {
  const cursor={cur:2};
  const nav={chainNext:(index:number)=>index===2?3:null};
  const evaluate=new Function('loadModule','return '+shots.MOTION_SAMPLES_JS.replaceAll('await import(','await loadModule('));
  const result=await evaluate(async(module:string)=>module.endsWith('app-stage-nav.js')?nav:module.endsWith('state-cursor.js')?{CURSOR_STATE:cursor}:{
    consumerStepTiming:()=>({span:1000}),
    applyConsumerState:(index:number)=>({dynamicRecords:index===2?[{start:0,duration:500},{start:500,duration:500},{start:500,duration:500}]:[]}),
  });
  assert.deepEqual(result,[{index:2,progress:0.25},{index:2,progress:0.75},{index:3,progress:0.5}]);
});

test('step keys use native configured admission before reader numbering', async()=>{
  const rows=[{key:'inactive',stageId:'stage'},{key:'first',stageId:'stage'},{key:'target',stageId:'stage'},{key:'elsewhere',stageId:'other'}];
  const evaluate=new Function('loadModule','return '+shots.configuredStepsJs('stage',['target']).replaceAll('await import(','await loadModule('));
  const result=await evaluate(async(module:string)=>module.endsWith('state-sequence.js')?{SEQUENCE_STATE:{SEQ:{steps:rows}}}:module.endsWith('sequence.js')?{playbackVariant:()=>7,stepAffectsBuildVariants:(step:{key:string},variants:number[])=>{assert.deepEqual(variants,[7]);return step.key!=='inactive';}}:{displayedStepIndexes:(_rows:unknown,admitted:number[])=>admitted});
  assert.deepEqual(result,[2]);
});

test('shotModeFields and roleTintForStep classify movers, receivers, and diagnostic legend', () => {
  assert.deepEqual(REFERENCE_SHOT_SIZE, { width: 1200, height: 900 });
  assert.deepEqual(shotModeFields(true), { frame: '4:3', mode: 'diagnostic', legend: ROLE_TINT_LEGEND });
  assert.deepEqual(shotModeFields(false), { frame: '4:3', mode: 'appearance' });
  const project = {
    connectionsOf: new Map([
      ['screw_a', [{ members: [{ occId: 'screw_a' }, { occId: 'bracket_b' }, { occId: 'nut_c' }] }]],
      ['bracket_b', [{ members: [{ occId: 'bracket_b' }, { occId: 'rail_d' }] }]],
    ]),
    occ: new Map([
      ['screw_a', { fastener: { diameter: 3 } }],
      ['bracket_b', { fastener: null }],
      ['nut_c', { fastener: { diameter: 3 } }],
      ['rail_d', { fastener: null }],
    ]),
  };
  const seq = {
    steps: [
      { key: 'head_step', stageId: 's1' },
      { key: 'cont_step', stageId: 's1', continues: true },
    ],
    stageTimelines: {
      s1: {
        segments: [
          { stepKey: 'head_step', tracks: [{ target: 'occ|screw_a', from: { t: [0, 0, 10] }, to: { t: [0, 0, 0] } }] },
          { stepKey: 'cont_step', tracks: [{ target: 'occ|bracket_b', from: { t: [0, 5, 0] }, to: { t: [0, 0, 0] } }] },
        ],
      },
    },
  };
  const roles = roleTintForStep(project, seq, 'head_step');
  assert.deepEqual(roles.movers, ['occ|screw_a', 'occ|bracket_b']);
  assert.deepEqual(roles.receivers, ['occ|rail_d']);
  assert.deepEqual(roles.receiversByMover?.['occ|bracket_b'], ['occ|rail_d']);
  const scoped = roleTintForStep(project, seq, 'head_step', new Set(['head_step']));
  assert.deepEqual(scoped.movers, ['occ|screw_a']);
  assert.deepEqual(scoped.receivers, ['occ|bracket_b']);
  assert.deepEqual(roleTintForStep(project, seq, 'missing_step'), { movers: [], receivers: [], receiversByMover: {} });
});

test('diagnostic tint skips hidden belt end markers and scopes movers/receivers to the active variant', async () => {
  const seenDuringRender = new Map<string, unknown>();
  class FakeColor { r = 0; }
  class FakeMaterial {
    color: string;
    visible = true;
    colorWrite = true;
    disposed = false;
    constructor(init: { color?: string; visible?: boolean; colorWrite?: boolean } = {}) {
      this.color = init.color ?? '#ffffff';
      if (init.visible !== undefined) this.visible = init.visible;
      if (init.colorWrite !== undefined) this.colorWrite = init.colorWrite;
    }
    dispose(): void { this.disposed = true; }
  }
  class FakeOrtho { isOrthographicCamera = true; }
  const moverMat = new FakeMaterial({ color: '#111111' });
  const hiddenMarkerMat = new FakeMaterial({ visible: false });
  const beltEndMat = new FakeMaterial({ color: '#222222' });
  const noColorMat = new FakeMaterial({ colorWrite: false });
  const activeRecvMat = new FakeMaterial({ color: '#333333' });
  const otherMoverMat = new FakeMaterial({ color: '#444444' });
  const otherRecvMat = new FakeMaterial({ color: '#555555' });
  const moverMesh = { isMesh: true, material: moverMat, userData: {} };
  const hiddenMarkerMesh = { isMesh: true, material: hiddenMarkerMat, userData: {} };
  const beltEndMesh = { isMesh: true, material: beltEndMat, userData: { beltEnd: true } };
  const noColorMesh = { isMesh: true, material: noColorMat, userData: {} };
  const activeRecvMesh = { isMesh: true, material: activeRecvMat, userData: {} };
  const otherMoverMesh = { isMesh: true, material: otherMoverMat, userData: {} };
  const otherRecvMesh = { isMesh: true, material: otherRecvMat, userData: {} };
  const registry = new Map([
    ['occ|mover_a', { meshes: [moverMesh, hiddenMarkerMesh, beltEndMesh, noColorMesh] }],
    ['occ|recv_a', { meshes: [activeRecvMesh] }],
    ['occ|mover_other', { meshes: [otherMoverMesh] }],
    ['occ|recv_other', { meshes: [otherRecvMesh] }],
  ]);
  const camP = { aspect: 1.6, fov: 35, view: null, clearViewOffset: () => {}, setViewOffset: () => {}, updateProjectionMatrix: () => {} };
  const ST = {
    cameraP: camP, camera: camP, fitAspect: undefined as number | undefined,
    scene: { background: null },
    renderer: { getRenderTarget: () => null, setRenderTarget: () => {}, getClearColor: () => {}, getClearAlpha: () => 1, setClearColor: () => {} },
  };
  const expr = captureReferenceFrameJs({
    width: 4, height: 3, tint: true,
    roleTint: {
      movers: ['occ|mover_a', 'occ|mover_other'],
      receivers: ['occ|recv_a', 'occ|recv_other'],
      receiversByMover: { 'occ|mover_a': ['occ|recv_a'], 'occ|mover_other': ['occ|recv_other'] },
    },
  });
  const modules: Record<string, unknown> = {
    three: { Color: FakeColor, MeshStandardMaterial: FakeMaterial, OrthographicCamera: FakeOrtho, FrontSide: 0 },
    './core/state.js': { ST },
    './core/state-model.js': { MODEL_STATE: { registry } },
    './core/state-cursor.js': { CURSOR_STATE: { cur: 0, previewVariant: 0 } },
    './core/state-sequence.js': { SEQUENCE_STATE: { SEQ: { steps: [{ key: 's1' }] } } },
    './core/reference-frame.js': { applyReferenceFov: () => {} },
    './core/viewport-safe.js': { matchOrthographic: () => {} },
    './core/thumb-target.js': {
      createThumbCaptureTarget: () => ({
        capture: () => {
          seenDuringRender.set('mover', moverMesh.material);
          seenDuringRender.set('hiddenMarker', hiddenMarkerMesh.material);
          seenDuringRender.set('beltEnd', beltEndMesh.material);
          seenDuringRender.set('noColor', noColorMesh.material);
          seenDuringRender.set('activeRecv', activeRecvMesh.material);
          seenDuringRender.set('otherMover', otherMoverMesh.material);
          seenDuringRender.set('otherRecv', otherRecvMesh.material);
          return new Uint8Array(4 * 3 * 4);
        },
        dispose: () => {},
      }),
    },
    './core/thumb-backdrop.js': { paintRenderOverThumbnailBackdrop: () => {} },
    './core/frame-scene.js': { syncFrameLayer: () => {} },
    './core/appearance.js': { applyLight: () => {} },
    './core/sequence.js': { stepMotionInvolved: () => ['occ|mover_a'] },
    './core/instance.js': { invalidate: () => {} },
    './builder/app-stage-nav.js': { displayedStep: () => 0, chainNext: () => null },
    './builder/app-highlight.js': { clearMoveHighlight: () => {}, updateMoveHighlight: () => {} },
  };
  const fakeCanvas = () => ({
    width: 0, height: 0,
    getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8Array(w * h * 4) }), putImageData: () => {}, fillRect: () => {}, drawImage: () => {} }),
    toDataURL: () => 'data:image/png;base64,ZmFrZQ==',
  });
  const encoded = await runInNewContext(expr.replaceAll('await import(', 'await loadModule('), {
    loadModule: async (spec: string) => modules[spec],
    document: { createElement: fakeCanvas },
  }) as Promise<string>;
  assert.equal(encoded, 'ZmFrZQ==');
  assert.equal((seenDuringRender.get('mover') as FakeMaterial).color, ROLE_TINT_PALETTE.mover);
  assert.equal(seenDuringRender.get('hiddenMarker'), hiddenMarkerMat, 'visible:false material is left untouched');
  assert.equal(seenDuringRender.get('beltEnd'), beltEndMat, 'beltEnd helper cube is left untouched');
  assert.equal(seenDuringRender.get('noColor'), noColorMat, 'colorWrite:false material is left untouched');
  assert.equal((seenDuringRender.get('activeRecv') as FakeMaterial).color, ROLE_TINT_PALETTE.receiver);
  assert.equal((seenDuringRender.get('otherMover') as FakeMaterial).color, ROLE_TINT_PALETTE.context, 'other-variant mover stays context');
  assert.equal((seenDuringRender.get('otherRecv') as FakeMaterial).color, ROLE_TINT_PALETTE.context, 'other-variant receiver stays context');
  assert.equal(moverMesh.material, moverMat, 'materials restore after render');
  assert.equal(activeRecvMesh.material, activeRecvMat);
});

test('frameOnly jobs capture via reference-frame expression instead of Page.captureScreenshot', async () => {
  const out = scratch();
  try {
    for (const tint of [true, false]) {
      const folder = path.join(out, tint ? 'diagnostic' : 'appearance');
      const captured: string[] = [];
      const c = new CaptureCdp('1-P');
      const baseEval = c.eval.bind(c);
      c.eval = async (expression: string, wait?: boolean) => {
        if (expression.includes('createThumbCaptureTarget')) {
          captured.push(expression);
          return Buffer.from(tint ? 'diagnostic-png' : 'appearance-png').toString('base64');
        }
        if (expression === shots.END_BOUNDARY_JS) return 1;
        return baseEval(expression, wait);
      };
      const job = {
        ...captureFixture(folder, '1-P'),
        width: 1200, height: 900, end: true, frameOnly: true, tint,
        roleTint: { movers: ['occ|m1'], receivers: ['occ|r1'] },
      };
      await shots.captureJob(c, job, shots.loadKey(job));
      assert.equal(c.screenshots, 0);
      assert.equal(captured.length, 2);
      assert.ok(captured[0]?.includes(`"tint":${tint}`));
      assert.ok(captured[0]?.includes('"width":1200,"height":900'));
      assert.equal(fs.readFileSync(path.join(folder, 'step_01.png'), 'utf8'), tint ? 'diagnostic-png' : 'appearance-png');
      assert.equal(fs.readFileSync(path.join(folder, 'step_01_end.png'), 'utf8'), tint ? 'diagnostic-png' : 'appearance-png');
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
