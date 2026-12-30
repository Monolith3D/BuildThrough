// Pictures of the pages of a build, taken from a running Builder: what is asked for, what is waited for, and what is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as shots from '../../server/frames/builder_step_shots.ts';
import { captureReferenceFrameJs, REFERENCE_SHOT_SIZE, ROLE_TINT_LEGEND, ROLE_TINT_PALETTE, roleTint, shotModeFields } from '../../server/frames/shot_frame.ts';

type Json = Record<string, unknown>;
const hooks = { ...shots.shotHooks };
let now = 0, folder = '', printed: string[] = [];
beforeEach(() => {
  now = 0; printed = []; folder = fs.mkdtempSync(path.join(os.tmpdir(), 'step-shots-'));
  Object.assign(shots.shotHooks, { now: () => now, sleep: (seconds: number) => { now += seconds; return Promise.resolve(); }, print: (text: string) => { printed.push(text); } });
});
afterEach(() => { Object.assign(shots.shotHooks, hooks); fs.rmSync(folder, { recursive: true, force: true }); });

/** Runs what is sent to the page against these modules. */
const inPage = (expression: string, modules: (name: string) => unknown, world: object = {}): unknown => runInNewContext(expression.replaceAll('await import(', 'await loadModule('), { loadModule: (name: string) => Promise.resolve(modules(name)), ...world }, { timeout: 1000 });
interface Page { id: string; stage: { id: string }; follows?: boolean; spans?: number[] }
const PAGES: Page[] = [{ id: 'first', spans: [0, 500, 500] }, { id: 'more', follows: true }, { id: 'still more', follows: true }, { id: 'second' }, { id: 'last' }].map(page => ({ ...page, stage: { id: 'prepare' } }));

/** A Builder that shows three steps, the first of three pages. `log` says what was done to it, `went` where it was sent anew, and it takes `polls` looks until it can be seen. */
class Builder extends shots.Cdp {
  at = { cur: 0, t: 0.7 }; log: string[] = []; went: string[] = []; hash = ''; loads = 0; reads = 0; polls = 0; left = 0; code: unknown = '1-P'; missing: 'cover' | 'boot' = 'cover'; break = false;
  constructor() { super({ send() { throw new Error('nothing is sent'); }, recv: () => Promise.resolve(undefined) }); }
  private heads = () => PAGES.flatMap(({ follows }, i) => follows ? [] : [i]);
  private shown = (i: number) => Math.max(...this.heads().filter(head => head <= i));
  private go(cur: number, t: number) { Object.assign(this.at, { cur, t }); this.left = this.polls; }
  /** As in a browser, the address it already has changes nothing. */
  private open(address: string) {
    const hash = address.replace(/^.*#/, '#');
    if (hash === this.hash) return;
    this.hash = hash; this.log.push(hash); this.go(this.heads()[Number(hash.split('/').at(-1)) - 1] ?? 4, 0.7);
  }
  private player = { animOn: true };
  private modules: Record<string, object> = {
    'core/util.js': { cfgCode: () => { this.reads++; return Array.isArray(this.code) ? this.code.shift() as unknown : this.code; } },
    'core/state-model.js': { MODEL_STATE: { registry: new Map([['part', {}]]) } }, 'core/state-guide.js': { pages: () => PAGES.map(page => ({ ...page, page: {} })) },
    'core/state-player.js': { PLAYER_STATE: this.player }, 'core/state-cursor.js': { CURSOR_STATE: this.at },
    'core/page-player.js': { showPage: (i: number) => ({ plan: { span: 1000 }, moving: (PAGES[i]?.spans ?? []).map(start => ({ plan: { start, ms: 500 } })) }) },
    'builder/app-stage-nav.js': { displayedStep: this.shown, chainNext: (i: number) => PAGES[i + 1]?.follows ? i + 1 : null, setProgress: (t: number) => { this.go(this.at.cur, t); }, go: (cur: number, t: number) => { this.went.push(`${String(cur)}@${String(t)}`); this.go(cur, t); } },
  };
  private find = (id: string): object | null => ({ pvStep: { textContent: `${String(this.heads().indexOf(this.shown(this.at.cur)) + 1)}/3` }, pvTitle: { textContent: 'Title' }, pvPart: { textContent: 'Part' }, animTgl: { click: () => { this.log.push('still'); this.player.animOn = false; } }, loadOverlay: this.left > 0 && this.missing === 'cover' ? {} : null } as Record<string, object | null>)[id] ?? null;
  override send(method: string, params: Json | null = {}): Promise<Json> {
    if (method === 'Page.bringToFront') this.log.push('front');
    if (method === 'Page.navigate') { if (params?.url === 'about:blank') { this.hash = ''; this.log.push('blank'); } else { this.loads++; this.open(String(params?.url)); } }
    if (method !== 'Page.captureScreenshot') return Promise.resolve({});
    assert.equal(this.left, 0, 'nothing is taken before the page can be seen');
    this.log.push(`${String(this.at.cur)}@${String(this.at.t)}`);
    return Promise.resolve({ data: Buffer.from('picture').toString('base64') });
  }
  override async eval(expression: string, waits = false): Promise<unknown> {
    const frame = /const cfg=(\{.*?\}), imp=/.exec(expression);
    if (frame) {
      const { width, height, tint, movers } = JSON.parse(frame[1] ?? '') as Json;
      assert.equal(waits, true, 'the drawing is waited for');
      this.log.push(JSON.stringify([width, height, tint, movers]));
      return Buffer.from(`${String(tint)} ${String(this.at.cur)}@${String(this.at.t)}`).toString('base64');
    }
    if (expression.includes('booted')) { if (this.break && this.log.length > 2) throw new Error('Execution context was destroyed'); this.left = Math.max(0, this.left - 1); }
    const open = this.open.bind(this);
    const answer = inPage(expression, name => this.modules[name.replace('./', '')], { location: { set hash(to: string) { open(to); }, href: 'the page' }, requestAnimationFrame: (then: () => void) => { then(); },
      document: { body: { innerText: 'Loading', classList: { contains: (name: string) => name === 'booted' && !(this.left > 0 && this.missing === 'boot') } }, getElementById: this.find, querySelector: (one: string) => this.find(one.slice(1)), querySelectorAll: () => [] } });
    assert.equal(waits, typeof (answer as { then?: unknown } | undefined)?.then === 'function', 'what the page only promises is waited for');
    return answer;
  }
  override drain(): Promise<void> { return Promise.resolve(); }
}
const job = (more: Json = {}): Json => ({ ...shots.expandJobs({ project: 'demo', jobs: [{ code: '1-p', stage: 'prepare', steps: '1', out: folder, settle: 0 }] })[0], quiet: true, thumbnails: false, ...more });
const index = (out = folder) => JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as { code: string; resolvedCode: string; shots: [{ step: number; motionFrames: unknown }] };

test('steps, codes and addresses', () => {
  assert.deepEqual(['1-3', '4,7,9-10', ' 2 , 5-6 ,', ''].map(shots.parseSteps), [[1, 2, 3], [4, 7, 9, 10], [2, 5, 6], []]);
  assert.deepEqual(['opt_001-opt_001', ' 1-p ', 'f2_250', 'm-fl-2-9-0', 'all', 'ALL-250'].map(shots.addressCode), ['OPT_001-OPT_001', '1-P', 'F2_250', 'M-FL-2-9-0', 'ALL', 'ALL-250']);
  for (const bad of ['250', '', '-FL', 'FL-', 'FL--1', 'FL+A']) assert.throws(() => shots.addressCode(bad), (error: Error) => error instanceof shots.SystemExit && error.message.startsWith(`--code "${bad}" `) && /\bALL\b/.test(error.message), bad);
  assert.equal(shots.builderHash('demo-part', '5-fi', 'prepare', 3), '#demo-part/5-FI/prepare/3');
  assert.throws(() => shots.builderHash('Demo Part', '5-FI', 'prepare', 1), shots.SystemExit);
});
test('a file of jobs gives what all share and what one changes, and a job that lacks something is refused at once', () => {
  const more = { width: 800, settle: 0.3, end: false, motion: true }, [first, second] = shots.expandJobs({ base: 'http://127.0.0.1:8790', project: 'demo', width: 1500, height: 900, settle: 1.5, end: true, jobs: [{ code: '1-P', stage: 'prepare', steps: '1-2', out: 'a' }, { code: '5-fi', stage: 'prepare', steps: '3', ...more }] }) as [Json, Json];
  assert.deepEqual(first, { base: 'http://127.0.0.1:8790/', project: 'demo', code: '1-P', stage: 'prepare', steps: [1, 2], out: 'a', width: 1500, height: 900, settle: 1.5, timeout: shots.DEFAULTS.timeout, end: true, motion: false });
  assert.deepEqual(second, { ...first, ...more, code: '5-fi', steps: [3], out: '' });
  assert.deepEqual([shots.loadKey(first), shots.loadKey({ ...first, steps: [5] }), shots.loadKey(second)], [...[0, 1].map(() => ['http://127.0.0.1:8790/', 'demo', '1-P', 'prepare']), ['http://127.0.0.1:8790/', 'demo', '5-FI', 'prepare']]);
  for (const bad of [{ jobs: [{ code: '1-P', stage: 'prepare', steps: '1' }] }, { project: 'demo', jobs: [] }, { project: 'demo', jobs: [{ code: 'FL-', stage: 'x', steps: '1' }] }, { project: 'demo', jobs: [{ code: '1-P', stage: 'x', steps: ',' }] }]) assert.throws(() => shots.expandJobs(bad), shots.SystemExit);
  const flags = ['--project', 'demo', '--code', '1-p', '--stage', 'prepare', '--steps', '1,3'], { jobs: [one], keep } = shots.parseArgv(flags);
  assert.deepEqual([one?.steps, one && shots.loadKey(one), one?.out, keep, shots.parseArgv([...flags, '--keep']).keep], [[1, 3], [shots.DEFAULTS.base, 'demo', '1-P', 'prepare'], '', false, true]);
});
test('what went wrong in the page is one short line each', () => {
  const thrown = (exceptionDetails: object) => shots.eventErrorText('Runtime.exceptionThrown', { exceptionDetails }), said = (type: string, ...args: object[]) => shots.eventErrorText('Runtime.consoleAPICalled', { type, args });
  assert.equal(thrown({ text: 'Uncaught', lineNumber: 41, url: 'http://127.0.0.1:8790/core/state.js', exception: { description: 'TypeError: x is undefined\n    at f (state.js:42:3)' } }), 'Uncaught TypeError: x is undefined (state.js:42)');
  assert.equal(thrown({ text: 'Uncaught SyntaxError: bad' }), 'Uncaught SyntaxError: bad');
  assert.deepEqual([said('error', { value: 'sequence' }, { value: 3 }, { type: 'object', description: 'Error: boom\n at x' }), said('warning', { value: 'w' }), shots.eventErrorText('Page.frameNavigated', {})], ['console.error: sequence 3 Error: boom', null, null]);
  const many = Array.from({ length: 200 }, (_, i) => `e${String(i % 30)}`);
  assert.deepEqual([shots.dedupErrors(['a', 'b', 'a', '', null, 'c', 'b']), shots.dedupErrors(many).length, shots.dedupErrors(many, 3)], [['a', 'b', 'c'], shots.ERROR_CAP, ['e0', 'e1', 'e2']]);
});
test('an answer is waited for, and what the page says meanwhile is kept', async () => {
  const error = (value: string) => ({ method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value }] } }), frames = [error('first'), { method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ value: 'noise' }] } }, { id: 1, result: { ok: true } }, error('second')];
  const page = new shots.Cdp({ send() { /* answered below */ }, recv: () => Promise.resolve(frames.length ? JSON.stringify(frames.shift()) : undefined) });
  assert.deepEqual(await page.send('Page.enable'), { ok: true });
  await page.drain(0.01);
  assert.deepEqual([page.takeErrors(), page.takeErrors()], [['console.error: first', 'console.error: second'], []]);
});

test('every step is taken from its start, and at its end once all its pages are done', async () => {
  const page = new Builder(), asked = job({ code: 'invalid', steps: [1, 3], end: true });
  page.code = '5-fi';
  assert.deepEqual(await shots.captureJob(page, asked, null), shots.loadKey(asked));
  assert.deepEqual(page.log, ['blank', '#demo/INVALID/prepare/1', 'still', '#demo/5-FI/prepare/1', '0@0', '2@1', '#demo/5-FI/prepare/3', '4@0', '4@1'], 'on the build the Builder opened');
  assert.deepEqual(page.went, ['0@0', '2@1', '4@0'], 'straight to the last page of the step, and a step of one page only plays to its end');
  const shot = (step: number) => ({ step, label: `${String(step)}/3`, title: 'Title', part: 'Part', file: `step_0${String(step)}.png`, endFile: `step_0${String(step)}_end.png`, endProgress: 1, endLabel: `${String(step)}/3`, endSameStep: true, errors: [] });
  assert.deepEqual(index(), { project: 'demo', code: 'INVALID', resolvedCode: '5-FI', stage: 'prepare', shots: [shot(1), shot(3)] });
  assert.deepEqual([fs.readdirSync(folder).length, fs.readFileSync(path.join(folder, 'step_01.png'), 'utf8'), page.reads], [5, 'picture', 3]);
  await assert.rejects(shots.finishCaptureStep({ eval: () => Promise.resolve(0.2) }), /end boundary/);
});
test('the next job of the same page does not load it again, but asks which build it is', async () => {
  const page = new Builder(), out = path.join(folder, 'second'), loaded = await shots.captureJob(page, job({ end: true }), null);
  await shots.captureJob(page, job({ out }), loaded);
  assert.deepEqual(page.log.slice(-2), ['2@1', '0@0'], 'a step left at its end starts again from its first page, though the address stays the same');
  page.code = '5-FI';
  await shots.captureJob(page, job({ out }), loaded);
  assert.deepEqual([page.loads, index().resolvedCode, index(out).code, index(out).resolvedCode], [1, '1-P', '1-P', '5-FI']);
  await shots.captureJob(page, job({ stageId: 'prepare', stepKeys: ['second'], out }), loaded);
  assert.deepEqual(index(out).shots.map(({ step }) => step), [2], 'a step can be named, and is numbered as the reader sees it');
  await assert.rejects(shots.captureJob(page, job({ stageId: 'prepare', stepKeys: ['more'] }), loaded), /not admitted/);
  await assert.rejects(shots.captureJob(page, job({ stageId: 'other', stepKeys: ['first'] }), loaded), /not admitted/);
});
test('a job that cannot give the pictures it was asked for writes no list', async () => {
  const refused: [RegExp, Json, unknown, number][] = [[/step 13 is past the last step of this stage: the Builder shows 3\/3/, { steps: [13] }, '1-P', 0], [/no steps/, { steps: [] }, '1-P', 0], [/no effective steps/, { stageId: 'prepare', stepKeys: [] }, '1-P', 0], [/resolved configuration changed/, { steps: [1, 2] }, ['1-P', '1-P', '5-FI'], 1],
    ...['', null, 5, '123', 'BAD CODE', 'FL+A'].map((code): [RegExp, Json, unknown, number] => [/resolved configuration/, {}, code, 0])];
  for (const [says, more, code, taken] of refused) {
    const page = new Builder(), out = fs.mkdtempSync(path.join(folder, 'job-'));
    page.code = code;
    await assert.rejects(shots.captureJob(page, job({ ...more, out }), null), says);
    assert.deepEqual([fs.readdirSync(out).length, now < 1], [taken, true], String(says) + ': at once');
  }
});
test('nothing is taken before the Builder has started and its cover is gone', async () => {
  for (const missing of ['cover', 'boot'] as const) for (const polls of [3, Infinity]) {
    const page = Object.assign(new Builder(), { missing, polls }), out = path.join(folder, missing + String(polls)), run = shots.captureJob(page, job({ end: true, motion: true, timeout: 1, out }), null);
    if (polls === 3) { await run; assert.equal(fs.readdirSync(out).length, 7); } else await assert.rejects(run, /Builder not ready.*Loading/);
  }
  await assert.rejects(shots.waitForVisibleBuilder({ eval: () => Promise.resolve(false) }, { timeout: 1 }), /loading cover did not close/, 'a cover that comes back is not a picture');
  const page = Object.assign(new Builder(), { break: true });
  await assert.rejects(shots.captureJob(page, job(), null), (error: Error) => /Builder visible readiness poll interrupted.*Execution context was destroyed/.test(error.message) && error.cause instanceof Error);
  assert.deepEqual(fs.readdirSync(folder).filter(name => name.endsWith('.png')), []);
});
test('during the motion a picture is taken in the middle of each move, on every page of the step', async () => {
  const page = new Builder();
  await shots.captureJob(page, job({ motion: true }), null);
  assert.equal(page.log[0], 'front', 'a page in the background does not move');
  assert.deepEqual(page.log.slice(4), ['0@0', '0@0.25', '0@0.75', '1@0.5', '2@0.5']);
  assert.deepEqual(index().shots[0].motionFrames, [[0, 0.25], [0, 0.75], [1, 0.5], [2, 0.5]].map(([i, progress], n) => ({ index: i, progress, file: `step_01_mid_0${String(n + 1)}.png`, part: 'Part' })));
});
test('a picture of the frame alone is drawn by the page, with or without the colours of the parts', async () => {
  for (const tint of [true, false]) {
    const page = new Builder(), out = path.join(folder, String(tint));
    await shots.captureJob(page, job({ out, width: 1200, height: 900, end: true, frameOnly: true, tint, roleTint: { movers: ['occ|a'], receivers: [] } }), null);
    assert.deepEqual([page.log.slice(3), ['step_01.png', 'step_01_end.png'].map(name => fs.readFileSync(path.join(out, name), 'utf8'))], [Array(2).fill(`[1200,900,${String(tint)},["occ|a"]]`), ['0@0', '2@1'].map(at => `${String(tint)} ${at}`)]);
  }
});
test('without a folder the pictures go to one that is thrown away, unless it is to be kept', async () => {
  const bare = (more = {}) => job({ out: '', ...more }), own = path.join(folder, 'own'), jobs = [bare(), bare({ code: '5-fi', stage: 'b c' }), bare({ out: own })], root = shots.temporaryOutputs(jobs, folder) ?? '';
  assert.deepEqual([path.dirname(root), jobs.map(({ out }) => out as string)], [folder, [path.join(root, '1-1-P-prepare'), path.join(root, '2-5-FI-b_c'), own]]);
  const single = bare();
  assert.deepEqual([shots.temporaryOutputs([bare({ out: own })], folder), shots.temporaryOutputs([single], folder)], [null, single.out]);
  const write = (all: Json[]) => { for (const { out } of all) { fs.mkdirSync(String(out), { recursive: true }); fs.writeFileSync(path.join(String(out), 'step_01.png'), 'png'); } return Promise.resolve(); }, there = (at: string | null) => fs.existsSync(path.join(at ?? '', 'step_01.png'));
  assert.deepEqual([there(await shots.runWithOutputs([bare()], false, write, folder)), await shots.runWithOutputs([bare({ out: own })], false, write, folder), there(own)], [false, null, true]);
  const kept = await shots.runWithOutputs([bare()], true, write, folder), before = fs.readdirSync(folder);
  assert.ok(there(kept) && printed.some(line => line.includes(String(kept)) && line.includes('delete')));
  await assert.rejects(shots.runWithOutputs([bare()], false, async all => { await write(all); throw new Error('the browser died'); }, folder), /the browser died/);
  assert.deepEqual(fs.readdirSync(folder), before);
});

test('what moves and what it goes into are told apart, screws aside', () => {
  const part = (occId: string) => ({ occId }), joint = (...parts: string[]) => ({ members: parts.map(part) }), screw = { fastener: { diameter: 3 } };
  const project = { connectionsOf: new Map([['screw', [joint('screw', 'bracket', 'nut')]], ['bracket', [joint('bracket', 'rail')]]]), occ: new Map<string, { fastener?: object }>([['screw', screw], ['bracket', {}], ['nut', screw], ['rail', {}]]) };
  assert.deepEqual([['occ|screw', 'occ|bracket'], ['occ|screw'], []].map(movers => roleTint(project, movers)), [{ movers: ['occ|screw', 'occ|bracket'], receivers: ['occ|rail'], receiversByMover: { 'occ|bracket': ['occ|rail'] } }, { movers: ['occ|screw'], receivers: ['occ|bracket'], receiversByMover: { 'occ|screw': ['occ|bracket'] } }, { movers: [], receivers: [], receiversByMover: {} }]);
  assert.deepEqual([REFERENCE_SHOT_SIZE, shotModeFields(true), shotModeFields(false)], [{ width: 1200, height: 900 }, { frame: '4:3', mode: 'diagnostic', legend: ROLE_TINT_LEGEND }, { frame: '4:3', mode: 'appearance' }]);
});
test('the colours follow what moves on this page, leave what is not drawn alone, and are taken off again', async () => {
  class Material { color?: string; constructor(own: object = {}) { Object.assign(this, own); } dispose() { /* nothing is held */ } }
  const mesh = (own: object = {}, userData = {}) => ({ isMesh: true, material: new Material(own), userData }), nothing = () => undefined;
  const meshes = { mover: mesh(), hidden: mesh({ visible: false }), end: mesh({}, { beltEnd: true }), unseen: mesh({ colorWrite: false }), receiver: mesh(), otherMover: mesh(), otherReceiver: mesh() }, before = Object.values(meshes).map(({ material }) => material);
  const { mover, hidden, end, unseen, receiver, otherMover, otherReceiver } = meshes, camera = { clearViewOffset: nothing, updateProjectionMatrix: nothing };
  let seen: unknown[] = [];
  const modules: Json = {
    three: { Color: Material, MeshStandardMaterial: Material, OrthographicCamera: Map, FrontSide: 0 }, './core/state.js': { ST: { cameraP: camera, camera, scene: {}, renderer: { getRenderTarget: nothing, setRenderTarget: nothing, getClearColor: nothing, getClearAlpha: nothing, setClearColor: nothing } } },
    './core/state-model.js': { MODEL_STATE: { registry: new Map([['occ|a', { meshes: [mover, hidden, end, unseen] }], ['occ|b', { meshes: [receiver] }], ['occ|a2', { meshes: [otherMover] }], ['occ|b2', { meshes: [otherReceiver] }]]) } },
    './core/state-cursor.js': { CURSOR_STATE: { cur: 0 } }, './core/state-guide.js': { pages: () => [{ moving: ['occ|a'] }] }, './core/reference-frame.js': { applyReferenceFov: nothing }, './core/viewport-safe.js': {}, './core/thumb-backdrop.js': {},
    './core/thumb-target.js': { createThumbCaptureTarget: () => ({ capture: () => { seen = Object.values(meshes).map(({ material }, i) => material === before[i] ? 'own' : material.color); return new Uint8Array(48); }, dispose: nothing }) },
    './core/project-plugins.js': { syncCameraLayers: nothing }, './core/appearance.js': { applyLight: nothing }, './core/instance.js': { invalidate: nothing }, './builder/app-stage-nav.js': { displayedStep: () => 0, chainNext: () => null }, './builder/app-highlight.js': {},
  };
  const canvas = () => ({ getContext: () => ({ createImageData: () => ({ data: new Uint8Array(48) }), putImageData: nothing, fillRect: nothing, drawImage: nothing }), toDataURL: () => 'data:image/png;base64,ZmFrZQ==' });
  const js = captureReferenceFrameJs({ width: 4, height: 3, tint: true, roleTint: { movers: ['occ|a', 'occ|a2'], receivers: ['occ|b', 'occ|b2'], receiversByMover: { 'occ|a': ['occ|b'], 'occ|a2': ['occ|b2'] } } });
  assert.equal(await inPage(js, name => modules[name], { document: { createElement: canvas } }), 'ZmFrZQ==');
  assert.deepEqual(seen, [ROLE_TINT_PALETTE.mover, 'own', 'own', 'own', ROLE_TINT_PALETTE.receiver, ROLE_TINT_PALETTE.context, ROLE_TINT_PALETTE.context]);
  assert.ok(Object.values(meshes).every(({ material }, i) => material === before[i]));
});
