import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { launchFrameBrowser, openFramePage } from './browser.ts';
import { builderImport } from './studio_checkout.ts';
import { integerFrom as pyInt, isFilled as truthy, isObject as isDict, jsonEquals as pyEq, numberFrom as pyFloat, show, storedText as pyStr } from '../json_value.ts';
import { splitLines as splitlines, trimText as strip } from '../text.ts';
const { CliParser } = await builderImport<typeof import('../cli_args.ts')>('server/cli_args.ts');
const strOr = (value: unknown, fallback = ''): string => (truthy(value) ? pyStr(value) : fallback);
const { dumps, parse } = await builderImport<typeof import('../storage_json.ts')>('server/storage_json.ts');
import { decodePng, encodePng, thumbnail } from './raster_image.ts';
import { captureReferenceFrameJs } from './shot_frame.ts';
import type { RoleTintSpec } from './shot_frame.ts';

type Json = Record<string, unknown>;

export const DEFAULTS: Json = { base: 'http://127.0.0.1:8790/', width: 1600, height: 900, settle: 1.2, timeout: 60.0, end: false, motion: false };
const JOB_KEYS = ['base', 'project', 'code', 'stage', 'steps', 'out', 'width', 'height', 'settle', 'timeout', 'end', 'motion'] as const;
export const ERROR_CAP = 20;
const ERROR_TEXT_MAX = 600;

export class SystemExit extends Error {}

const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*$/;
const CODE_RE = /^(?:[A-Z0-9_]+(?:-[A-Z0-9_]+)+|[A-Z0-9_]*[A-Z][A-Z0-9_]*)$/;

export function addressCode(code: unknown): string {
  const spelled = strip(strOr(code, '')).toUpperCase();
  if (!CODE_RE.test(spelled)) {
    throw new SystemExit(`--code ${show(code)} is not a configuration code (one or more hyphen-joined fields, e.g. BUILD_250, A-1-2 or OPT_001-OPT_001, or ALL for a project with no configuration options)`);
  }
  return spelled;
}

function resolvedAddressCode(code: unknown): string {
  if (typeof code !== 'string' || !code.trim()) throw new Error('Builder resolved configuration is unavailable');
  const spelled = code.trim().toUpperCase();
  if (!CODE_RE.test(spelled)) throw new Error(`Builder resolved configuration ${show(code)} is not a valid address code`);
  return spelled;
}

export async function readResolvedCode(c: Pick<Cdp, 'eval'>): Promise<string> {
  return resolvedAddressCode(await c.eval("(async()=>{const {cfgCode}=await import('./core/util.js');return cfgCode();})()", true));
}

export function builderHash(project: unknown, code: unknown, stage: unknown, step: unknown): string {
  if (!PROJECT_RE.test(strOr(project, ''))) {
    throw new SystemExit(`--project ${show(project)} must be a registered dataset id (lower-case slug such as my-project)`);
  }
  return `#${pyStr(project)}/${addressCode(code)}/${pyStr(stage)}/${pyInt(step)}`;
}

export function parseSteps(text: unknown): number[] {
  const out: number[] = [];
  for (const raw of pyStr(text).split(',')) {
    const part = strip(raw);
    if (!part) continue;
    if (part.includes('-')) {
      const pieces = part.split('-');
      if (pieces.length !== 2) throw new Error(`too many values to unpack (expected 2, got ${pieces.length})`);
      const a = pyInt(pieces[0]), b = pyInt(pieces[1]);
      for (let n = a; n < b + 1; n++) out.push(n);
    } else out.push(pyInt(part));
  }
  return out;
}

function normalizeJob(job: Json): Json {
  const out: Json = { ...job };
  out.base = pyStr(out.base).replace(/\/+$/, '') + '/';
  out.width = pyInt(out.width); out.height = pyInt(out.height);
  out.settle = pyFloat(out.settle); out.timeout = pyFloat(out.timeout); out.end = truthy(out.end); out.motion = truthy(out.motion);
  out.out = truthy(out.out) ? pyStr(out.out) : ''; out.stage = strip(pyStr(out.stage)); out.code = strip(pyStr(out.code));
  return out;
}

export function expandJobs(doc: unknown): Json[] {
  if (!isDict(doc) || !Array.isArray(doc.jobs) || !doc.jobs.length) throw new SystemExit('--jobs file needs a non-empty "jobs" list');
  const top: Json = {};
  for (const key of JOB_KEYS) if (Object.hasOwn(doc, key)) top[key] = doc[key];
  const jobs: Json[] = [];
  (doc.jobs as unknown[]).forEach((raw, i) => {
    if (!isDict(raw)) throw new SystemExit(`jobs[${i}] must be an object`);
    let job: Json = { ...DEFAULTS, ...top };
    for (const key of JOB_KEYS) if (Object.hasOwn(raw, key)) job[key] = raw[key];
    const missing = ['project', 'code', 'stage', 'steps'].filter(key => !truthy(job[key]));
    if (missing.length) throw new SystemExit(`jobs[${i}] is missing ${missing.join(', ')}`);
    job = normalizeJob(job);
    const steps = parseSteps(job.steps);
    if (!steps.length) throw new SystemExit(`jobs[${i}] has no steps`);
    job.steps = steps;
    builderHash(job.project, job.code, job.stage, steps[0]);
    jobs.push(job);
  });
  return jobs;
}

export function jobFromArgs(args: Json): Json {
  const raw: Json = {};
  for (const key of JOB_KEYS) raw[key] = args[key] ?? null;
  const job = normalizeJob(raw);
  const steps = parseSteps(args.steps);
  if (!steps.length) throw new SystemExit('--steps selects no step');
  job.steps = steps;
  return job;
}

export function loadKey(job: Json): unknown[] {
  return [job.base, job.project, addressCode(job.code), job.reuseStage ? null : job.stage];
}

function sameKey(a: unknown[] | null, b: unknown[]): boolean {
  return a !== null && a.length === b.length && a.every((value, i) => pyEq(value, b[i]));
}

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function get(object: unknown, key: string): unknown {
  return isDict(object) && Object.hasOwn(object, key) ? object[key] : null;
}

export function eventErrorText(method: unknown, params: unknown): string | null {
  const p = truthy(params) ? params : {};
  if (method === 'Runtime.exceptionThrown') {
    const d = truthy(get(p, 'exceptionDetails')) ? get(p, 'exceptionDetails') : {};
    const exc = truthy(get(d, 'exception')) ? get(d, 'exception') : {};
    const desc = strip(strOr(truthy(get(exc, 'description')) ? get(exc, 'description') : get(exc, 'value'), ''));
    const head = strip(strOr(get(d, 'text'), ''));
    const first = desc ? strip(splitlines(desc)[0] ?? '') : '';
    let text = first && (!head || first.includes(head) || first.startsWith(head)) ? first : [head, first].filter(Boolean).join(' ');
    if (!text) text = 'exception';
    let urlValue = get(d, 'url');
    if (!truthy(urlValue)) {
      const trace = truthy(get(d, 'stackTrace')) ? get(d, 'stackTrace') : {};
      const frames = isDict(trace) && Object.hasOwn(trace, 'callFrames') ? trace.callFrames : [{}];
      if (!Array.isArray(frames) || !frames.length) throw new Error('list index out of range');
      urlValue = get(frames[0], 'url');
    }
    const url = strOr(urlValue, '');
    if (url) {
      const line = get(d, 'lineNumber');
      const isInt = (typeof line === 'number' && Number.isInteger(line)) || typeof line === 'boolean';
      text += ` (${url.slice(url.lastIndexOf('/') + 1)}${isInt ? ':' + (pyInt(line) + 1) : ''})`;
    }
    return clip(text, ERROR_TEXT_MAX);
  }
  if (method === 'Runtime.consoleAPICalled' && get(p, 'type') === 'error') {
    const parts: string[] = [];
    const args = get(p, 'args');
    for (const a of (truthy(args) ? args : []) as unknown[]) {
      if (isDict(a) && Object.hasOwn(a, 'value')) parts.push(pyStr(a.value));
      else if (truthy(get(a, 'description'))) parts.push(splitlines(pyStr(get(a, 'description')))[0] ?? '');
      else if (truthy(get(a, 'type'))) parts.push(pyStr(get(a, 'type')));
    }
    const text = strip(parts.filter(part => part && strip(part)).map(strip).join(' ')) || 'console.error';
    return clip('console.error: ' + text, ERROR_TEXT_MAX);
  }
  return null;
}

export function dedupErrors(texts: readonly (string | null | undefined)[], cap = ERROR_CAP): string[] {
  const seen: string[] = [];
  const have = new Set<string>();
  for (const text of texts) {
    if (!text || have.has(text)) continue;
    have.add(text);
    seen.push(text);
    if (seen.length >= cap) break;
  }
  return seen;
}

export function buildIndex<const T extends readonly [Json, ...Json[]]>(project: unknown, code: unknown, stage: unknown, shots: T, resolvedCode: unknown): { project: unknown; code: string; resolvedCode: string; stage: unknown; shots: T };
export function buildIndex<T extends Json>(project: unknown, code: unknown, stage: unknown, shots: Iterable<T>, resolvedCode: unknown): { project: unknown; code: string; resolvedCode: string; stage: unknown; shots: T[] };
export function buildIndex<T extends Json>(project: unknown, code: unknown, stage: unknown, shots: Iterable<T>, resolvedCode: unknown): { project: unknown; code: string; resolvedCode: string; stage: unknown; shots: T[] } {
  return { project, code: addressCode(code), resolvedCode: resolvedAddressCode(resolvedCode), stage, shots: [...shots] };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export interface DevToolsSocket {
  send(data: string): void | Promise<void>;
  recv(timeoutMs?: number): Promise<string | undefined>;
}

export class Cdp {
  readonly ws: DevToolsSocket;
  n = 0;
  events: Json[] = [];

  constructor(ws: DevToolsSocket) {
    this.ws = ws;
  }

  private keep(message: Json): void {
    if (truthy(message.method)) this.events.push(message);
  }

  async send(method: string, params: Json | null = null): Promise<Json> {
    const id = ++this.n;
    try { await this.ws.send(JSON.stringify({ id, method, params: params ?? {} })); }
    catch (error) {
      await this.drain(0).catch(() => {});
      throw error;
    }
    for (;;) {
      const text = await this.ws.recv();
      if (text === undefined) continue;
      const message = JSON.parse(text) as Json;
      if (message.id === id) {
        if (truthy(message.error)) throw new Error(pyStr(message.error));
        return truthy(message.result) ? message.result as Json : {};
      }
      this.keep(message);
    }
  }

  async eval(expression: string, awaitPromise = false): Promise<unknown> {
    const reply = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (truthy(reply.exceptionDetails)) throw new Error(clip(dumps(reply.exceptionDetails), 500));
    return get(truthy(reply.result) ? reply.result : {}, 'value');
  }

  async drain(wait = 0.05): Promise<void> {
    for (;;) {
      const text = await this.ws.recv(wait * 1000);
      if (text === undefined) return;
      this.keep(JSON.parse(text) as Json);
    }
  }

  takeErrors(): string[] {
    const texts = this.events.map(event => eventErrorText(event.method, event.params));
    this.events = [];
    return texts.filter((text): text is string => Boolean(text));
  }
}

const BUILDER_READY_JS = "(async()=>{try{const {ST}=await import('./core/state.js');const {MODEL_STATE}=await import('./core/state-model.js');const {SEQUENCE_STATE}=await import('./core/state-sequence.js');return !!(SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps.length&&MODEL_STATE.registry&&MODEL_STATE.registry.size&&document.querySelector('#pvStep')&&document.querySelector('#pvStep').textContent.trim());}catch(_){return false;}})()";
const ANIM_OFF_JS = "(async()=>{const {PLAYER_STATE,setPlayer}=await import('./core/state-player.js');if(PLAYER_STATE.animOn){const t=document.getElementById('animTgl');if(t)t.click();else setPlayer('animOn',false);}return !!PLAYER_STATE.animOn;})()";
const STEP_LABEL_JS = "(document.querySelector('#pvStep')||{}).textContent||''";
const CALLOUT_JS = "(document.querySelector('#pvPart')||{}).textContent||Array.from(document.querySelectorAll('#pvInstalls .pvInstalls-row')).map(el=>(el.querySelector('.pvtrack-n')?.textContent||'')+' '+(el.querySelector('.pvPart')?.textContent||'')).join(' | ')";

export function configuredStepsJs(stageId: string, keys: string[]): string {
  return `(async()=>{
    const {SEQUENCE_STATE}=await import('./core/state-sequence.js');
    const {playbackVariant,stepAffectsBuildVariants}=await import('./core/sequence.js');
    const {displayedStepIndexes}=await import('./core/step-chain.js');
    const rows=SEQUENCE_STATE.SEQ.steps,vi=playbackVariant();
    const admitted=rows.flatMap((step,i)=>step.stageId===${JSON.stringify(stageId)}&&stepAffectsBuildVariants(step,[vi])?[i]:[]);
    const heads=displayedStepIndexes(rows,admitted);
    return ${JSON.stringify(keys)}.map(key=>{const at=heads.findIndex(i=>rows[i].key===key);if(at<0)throw Error('Step not admitted in this configured Builder: '+key);return at+1;});
  })()`;
}

export const END_BOUNDARY_JS = "(async()=>{const nav=await import('./builder/app-stage-nav.js');const {CURSOR_STATE}=await import('./core/state-cursor.js');let last=CURSOR_STATE.cur;for(let next=nav.chainNext(last);next!=null;next=nav.chainNext(last))last=next;if(last===CURSOR_STATE.cur)nav.setProgress(1);else nav.go(last,1);return +CURSOR_STATE.t;})()";

export async function finishCaptureStep(c: Pick<Cdp, 'eval'>): Promise<number> {
  const progress = await c.eval(END_BOUNDARY_JS, true);
  if (typeof progress !== 'number' || progress < 0.999) throw new Error('Builder did not reach the requested end boundary');
  return progress;
}

export const shotHooks = {
  now: (): number => Date.now() / 1000,
  sleep: (seconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, seconds * 1000)),
  print: (text: string): void => { process.stdout.write(text + '\n'); },
};

const two = (n: number): string => String(n).padStart(2, '0');

function textOf(value: unknown): string {
  return strip(strOr(value, ''));
}

function writeShot(file: string, small: string, base64: string, job: Json): void {
  const bytes = Buffer.from(base64, 'base64');
  fs.writeFileSync(file, bytes);
  if (job.thumbnails !== false) fs.writeFileSync(small, encodePng(thumbnail(decodePng(bytes), Math.floor(pyInt(job.width) / 2), Math.floor(pyInt(job.height) / 2))));
}

async function captureShotPng(c: Pick<Cdp, 'eval' | 'send'>, job: Json, optimizeForSpeed = false): Promise<string> {
  if (job.frameOnly === true) {
    const roleTint = job.roleTint && typeof job.roleTint === 'object' ? job.roleTint as RoleTintSpec : null;
    const data = await c.eval(captureReferenceFrameJs({ width: pyInt(job.width), height: pyInt(job.height), tint: job.tint !== false, roleTint }), true);
    if (typeof data !== 'string' || !data) throw new Error('Reference frame capture returned empty PNG data');
    return data;
  }
  const shot = await c.send('Page.captureScreenshot', optimizeForSpeed ? { format: 'png', optimizeForSpeed: true } : { format: 'png' });
  return String(shot.data);
}

export const MOTION_SAMPLES_JS = `(async()=>{
  const nav=await import('./builder/app-stage-nav.js');
  const {CURSOR_STATE}=await import('./core/state-cursor.js');
  const {consumerStepTiming,applyConsumerState}=await import('./core/consumer-player.js');
  const samples=[];
  for(let index=CURSOR_STATE.cur;index!=null;index=nav.chainNext(index)){
    const timing=consumerStepTiming(index), plan=applyConsumerState(index,0), mids=new Set();
    for(const row of plan?.dynamicRecords||[]) mids.add(Math.min(1,(row.start+row.duration/2)/timing.span));
    if(!mids.size) mids.add(0.5);
    for(const progress of [...mids].sort((a,b)=>a-b)) if(progress>0&&progress<1) samples.push({index,progress});
  }
  return samples;
})()`;

export async function captureMotionFrames(c: Pick<Cdp, 'eval' | 'send'>, job: Json, n: number): Promise<Json[]> {
  const samples = await c.eval(MOTION_SAMPLES_JS, true) as { index: number; progress: number }[];
  const frames: Json[] = [];
  for (const [i, sample] of samples.entries()) {
    await c.eval(`(async()=>{const nav=await import('./builder/app-stage-nav.js');const {SEQUENCE_STATE}=await import('./core/state-sequence.js');const {CURSOR_STATE}=await import('./core/state-cursor.js');const step=SEQUENCE_STATE.SEQ.steps[${sample.index}];const keyed=Object.prototype.hasOwnProperty.call(step,'focus')||!!step.views;nav.go(${sample.index},${sample.progress},{fit:CURSOR_STATE.cur!==${sample.index}&&keyed});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`, true);
    await waitForVisibleBuilder(c, job);
    const shotData = await captureShotPng(c, job, true);
    const file = `step_${two(n)}_mid_${two(i + 1)}.png`;
    writeShot(path.join(String(job.out), file), path.join(String(job.out), file.replace('.png', '_s.png')), shotData, job);
    const part = textOf(await c.eval(CALLOUT_JS));
    frames.push({ ...sample, file, part });
  }
  return frames;
}

const VISIBLE_READY_JS = "document.body.classList.contains('booted')&&!document.getElementById('loadOverlay')";

export async function waitForVisibleBuilder(c: Pick<Cdp, 'eval'>, job: Json): Promise<void> {
  const deadline = shotHooks.now() + pyFloat(job.timeout);
  for (;;) {
    let ready: unknown;
    try { ready = await c.eval(VISIBLE_READY_JS); }
    catch (cause) {
      throw new Error('Builder visible readiness poll interrupted: ' + (cause instanceof Error ? cause.message : String(cause)), { cause });
    }
    if (truthy(ready)) return;
    if (shotHooks.now() >= deadline) throw new Error('Builder loading cover did not close or boot did not complete');
    await shotHooks.sleep(0.1);
  }
}

export async function loadBuild(c: Cdp, job: Json, firstStep: number): Promise<void> {
  const url = `${pyStr(job.base)}builder.html${builderHash(job.project, job.code, job.stage, firstStep)}`;
  await c.send('Page.navigate', { url: 'about:blank' });
  await c.send('Page.navigate', { url });
  let ready = false;
  const deadline = shotHooks.now() + pyFloat(job.timeout);
  while (shotHooks.now() < deadline) {
    try { ready = truthy(await c.eval(BUILDER_READY_JS, true));
      if (ready) ready = truthy(await c.eval(VISIBLE_READY_JS));
    } catch { ready = false; }
    if (ready) break;
    await shotHooks.sleep(0.25);
  }
  if (!ready) {
    const detail = await c.eval("({url:location.href,text:(document.body&&document.body.innerText||'').slice(0,300)})");
    throw new Error('Builder not ready: ' + dumps(detail));
  }
  await shotHooks.sleep(pyFloat(job.settle));
  await c.eval(ANIM_OFF_JS, true);
}

export async function landOnStep(c: Pick<Cdp, 'eval'>, job: Json, resolvedCode: string, n: number): Promise<string> {
  await c.eval(`location.hash=${JSON.stringify(builderHash(job.project, resolvedCode, job.stage, n))}`);
  let label = '';
  const deadline = shotHooks.now() + pyFloat(job.timeout);
  const landed = new RegExp(`^(step\\s+)?${n}\\s*/`);
  while (shotHooks.now() < deadline) {
    label = textOf(await c.eval(STEP_LABEL_JS));
    if (landed.test(label.toLowerCase())) break;
    const total = Number(/\/\s*(\d+)/.exec(label)?.[1] ?? NaN);
    if (total < n) throw new Error(`step ${n} is past the last step of this stage: the Builder shows ${label.trim()}`);
    await shotHooks.sleep(0.2);
  }
  if (!landed.test(label.toLowerCase())) throw new Error('Builder did not reach requested step ' + n + ': ' + label);
  await c.eval("(async()=>{const nav=await import('./builder/app-stage-nav.js');const {CURSOR_STATE}=await import('./core/state-cursor.js');nav.go(nav.displayedStep(CURSOR_STATE.cur),0);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()", true);
  await shotHooks.sleep(Math.max(pyFloat(job.settle), truthy(job.motion) ? 0.2 : 0));
  await waitForVisibleBuilder(c, job);
  return label;
}

export async function captureJob(c: Cdp, job: Json, loaded: unknown[] | null): Promise<unknown[]> {
  const out = String(job.out);
  fs.mkdirSync(out, { recursive: true });
  const index: Json[] = [];
  let steps = job.steps as number[];
  if (!steps.length) throw new Error('Capture job has no steps');
  const key = loadKey(job);
  if (job.motion) await c.send('Page.bringToFront');
  await c.send('Emulation.setDeviceMetricsOverride', { width: pyInt(job.width), height: pyInt(job.height), deviceScaleFactor: 1, mobile: false });
  if (!sameKey(loaded, key)) {
    c.takeErrors();
    await loadBuild(c, job, steps[0] as number);
  }
  if (job.stepKeys) steps = await c.eval(configuredStepsJs(String(job.stageId), job.stepKeys as string[]), true) as number[];
  if (!steps.length) throw new Error('Capture job has no effective steps');
  const resolvedCode = await readResolvedCode(c);
  for (const n of steps) {
    const label = await landOnStep(c, job, resolvedCode, n);
    const loadedCode = await readResolvedCode(c);
    if (loadedCode !== resolvedCode) throw new Error('Builder resolved configuration changed during capture');
    const title = textOf(await c.eval("(document.querySelector('#pvTitle')||{}).textContent||''"));
    const part = textOf(await c.eval(CALLOUT_JS));
    const startPngData = await captureShotPng(c, job);
    const png = `step_${two(n)}.png`;
    writeShot(path.join(out, png), path.join(out, `step_${two(n)}_s.png`), startPngData, job);
    const entry: Json = { step: n, label, title, part, file: png };
    if (job.motion) entry.motionFrames = await captureMotionFrames(c, job, n);
    if (job.end) {
      const t = await finishCaptureStep(c);
      await shotHooks.sleep(pyFloat(job.settle));
      await waitForVisibleBuilder(c, job);
      const after = textOf(await c.eval(STEP_LABEL_JS));
      if (after !== label) throw new Error('End capture advanced from '+label+' to '+after);
      const endPngData = await captureShotPng(c, job);
      const endPng = `step_${two(n)}_end.png`;
      writeShot(path.join(out, endPng), path.join(out, `step_${two(n)}_end_s.png`), endPngData, job);
      Object.assign(entry, { endFile: endPng, endProgress: t, endLabel: after, endSameStep: after === label });
    }
    await c.drain();
    const errors = dedupErrors(c.takeErrors());
    entry.errors = errors;
    index.push(entry);
    if (!job.quiet) shotHooks.print(`${label.padEnd(14)} ${title} [${part}]`);
    if (errors.length && !job.quiet) shotHooks.print(`  errors: ${errors.length}`);
  }
  fs.writeFileSync(path.join(out, 'index.json'), dumps(buildIndex(job.project, job.code, job.stage, index, resolvedCode), { indent: 1 }), 'utf8');
  return key;
}

export function temporaryOutputs(jobs: Json[], tmpRoot: string = os.tmpdir()): string | null {
  const open = jobs.filter(job => !truthy(job.out));
  if (!open.length) return null;
  const root = fs.mkdtempSync(path.join(tmpRoot, 'builder-step-shots-'));
  jobs.forEach((job, i) => {
    if (truthy(job.out)) return;
    job.out = jobs.length === 1 ? root : path.join(root, `${i + 1}-${addressCode(job.code)}-${pyStr(job.stage)}`.replace(/[^A-Za-z0-9_.-]+/g, '_'));
  });
  return root;
}

export async function runWithOutputs(jobs: Json[], keep: boolean, run: (jobs: Json[]) => Promise<void> = runJobs, tmpRoot?: string): Promise<string | null> {
  const temporary = temporaryOutputs(jobs, tmpRoot);
  try {
    await run(jobs);
  } finally {
    if (temporary !== null && !keep) {
      try {
        fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch { /* a locked file: the OS temp folder clears it */ }
    }
  }
  if (temporary !== null) {
    shotHooks.print(keep ? `frames kept in ${temporary}: read them, then delete the folder` : 'frames deleted (temporary output, --keep keeps them)');
  }
  return temporary;
}

export async function runJobs(jobs: Json[]): Promise<void> {
  const width = Math.max(...jobs.map(job => job.width as number));
  const height = Math.max(...jobs.map(job => job.height as number));
  const browser = await launchFrameBrowser();
  try {
    const { socket } = await openFramePage(browser, { width, height });
    const c = new Cdp(socket);
    let loaded: unknown[] | null = null;
    for (const [i, job] of jobs.entries()) {
      if (jobs.length > 1) shotHooks.print(`job ${i + 1}/${jobs.length}: ${pyStr(job.project)} ${addressCode(job.code)} ${pyStr(job.stage)} -> ${pyStr(job.out)}`);
      loaded = await captureJob(c, job, loaded);
    }
  } finally {
    await browser.close();
  }
}

function parser(): InstanceType<typeof CliParser> {
  const cli = new CliParser('builder_step_shots.ts');
  cli.option('--jobs', { help: 'JSON job file: top-level defaults + "jobs" list, one headless Chromium session for all of them' });
  cli.option('--project', { help: 'registered dataset id (lower-case slug), no default' });
  cli.option('--code');
  cli.option('--stage');
  cli.option('--steps');
  cli.option('--out', { help: 'frame folder, kept. Without it the frames go to a temporary folder deleted at the end' });
  cli.option('--keep', { action: 'store_true', help: 'keep the temporary frame folder (printed) for reading, then delete it' });
  cli.option('--base', { default: DEFAULTS.base, help: 'URL of the running Builder server, defaults to the local Builder on port 8790' });
  cli.option('--width', { type: 'int', default: DEFAULTS.width });
  cli.option('--height', { type: 'int', default: DEFAULTS.height });
  cli.option('--end', { action: 'store_true', help: 'also capture the finished pose, retaining the selected displayed step' });
  cli.option('--motion', { action: 'store_true', help: 'also capture frames during the step\'s motion (step_NN_mid_KK.png), as the joins render does' });
  cli.option('--timeout', { type: 'float', default: DEFAULTS.timeout });
  cli.option('--settle', { type: 'float', default: DEFAULTS.settle });
  return cli;
}

export function parseArgv(argv: string[]): { jobs: Json[]; keep: boolean } {
  const cli = parser();
  const args = cli.parse(argv);
  const keep = truthy(args.keep);
  const usageError = (message: string): never => {
    process.stderr.write(`${cli.usage()}\nbuilder_step_shots.ts: error: ${message}\n`);
    process.exit(2);
  };
  if (truthy(args.jobs)) {
    if (['project', 'code', 'stage', 'steps', 'out'].some(key => truthy(args[key]))) {
      usageError('--jobs takes its jobs from the file; --project/--code/--stage/--steps/--out belong in it');
    }
    return { jobs: expandJobs(parse(fs.readFileSync(String(args.jobs), 'utf8'))), keep };
  }
  const missing = ['project', 'code', 'stage', 'steps'].filter(key => !truthy(args[key]));
  if (missing.length) usageError('missing required arguments: ' + missing.map(key => '--' + key).join(', '));
  builderHash(args.project, args.code, args.stage, 1);
  return { jobs: [jobFromArgs(args)], keep };
}

export async function main(argv: string[]): Promise<number> {
  try {
    const { jobs, keep } = parseArgv(argv);
    await runWithOutputs(jobs, keep);
  } catch (error) {
    if (error instanceof SystemExit) {
      process.stderr.write(error.message + '\n');
      return 1;
    }
    throw error;
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
