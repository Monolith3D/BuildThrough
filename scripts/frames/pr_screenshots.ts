import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILDER_ROOT } from '../../server/frames/studio_checkout.ts';
import { TRUNK } from '../trunk.ts';
import { decodePng, encodePng, toRgb } from '../../server/frames/raster_image.ts';
import type { Raster } from '../../server/frames/raster_image.ts';

type Json = Record<string, unknown>;

export const FORMAT = 'monolith-pr-screenshots-v1';
export const DEFAULT_SIZE = { width: 1600, height: 900 };
export const SHOTS_PREFIX = 'docs/screenshots/';
export const SHOTS_DIR = 'docs/screenshots';
export const CHECKOUT_ENV = ['MONOLITH_STUDIO_ROOT', 'MONOLITH_STUDIO_EXTENSIONS', 'JOINS_STORE_DIR', 'JOINS_SEQUENCE_DIR'];

export class UsageError extends Error {}

export type Moment = 'start' | 'end';
export type View =
  | { kind: 'step'; key: string; project: string; code: string; stage: string; step: number; moment: Moment }
  | { kind: 'join'; key: string; dataset: string; id: string; moment: Moment };

export interface Side { label: 'before' | 'after'; ref: string; sha: string }

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const JOIN_RE = /^[A-Za-z0-9_-]+$/;

export function parseView(text: string): View {
  const raw = String(text).trim();
  const at = raw.lastIndexOf('@');
  const body = at > 0 ? raw.slice(0, at) : raw;
  const moment = at > 0 ? raw.slice(at + 1) : 'start';
  if (moment !== 'start' && moment !== 'end') throw new UsageError(`view ${raw}: the moment is @start or @end, not @${moment}`);
  const colon = body.indexOf(':');
  const kind = colon > 0 ? body.slice(0, colon) : '';
  const parts = body.slice(colon + 1).split('/');
  if (kind === 'step') {
    const [project = '', code = '', stage = '', step = ''] = parts;
    if (parts.length !== 4 || !SLUG_RE.test(project) || !code || !SLUG_RE.test(stage) || !/^[1-9][0-9]*$/.test(step)) {
      throw new UsageError(`view ${raw}: a step view is step:<project>/<code>/<stage slug>/<step number>[@end]`);
    }
    const spelled = code.toUpperCase();
    return { kind, key: `step:${project}/${spelled}/${stage}/${Number(step)}@${moment}`, project, code: spelled, stage, step: Number(step), moment };
  }
  if (kind === 'join') {
    const [dataset = '', id = ''] = parts;
    if (parts.length !== 2 || !SLUG_RE.test(dataset) || !JOIN_RE.test(id)) throw new UsageError(`view ${raw}: a join view is join:<dataset>/<join id>[@end]`);
    return { kind, key: `join:${dataset}/${id}@${moment}`, dataset, id, moment };
  }
  throw new UsageError(`view ${raw}: a view starts with step: or join:`);
}

export function viewSlug(view: View): string {
  return view.key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function parseViews(texts: readonly string[]): View[] {
  const views = texts.map(parseView);
  if (!views.length) throw new UsageError('name at least one --view');
  const seen = new Set<string>();
  const files = new Map<string, string>();
  for (const view of views) {
    if (seen.has(view.key)) throw new UsageError(`view ${view.key} is named twice`);
    seen.add(view.key);
    const slug = viewSlug(view), other = files.get(slug);
    if (other !== undefined) throw new UsageError(`views ${other} and ${view.key} would share the file name ${slug}.png. Compare them in separate runs`);
    files.set(slug, view.key);
  }
  return views;
}

const GLYPHS: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};
export const LABEL_SCALE = 4;
export const HEADER = 7 * LABEL_SCALE + 20;
export const GAP = 8;
export const BAND: Record<Side['label'], [number, number, number]> = { before: [120, 52, 40], after: [36, 96, 60] };
const INK: [number, number, number] = [245, 245, 245];
const BACKGROUND: [number, number, number] = [24, 24, 24];

export function labelText(side: Side): string {
  return `${side.label.toUpperCase()} ${side.sha.slice(0, 7).toUpperCase()}`;
}

function fill(image: Raster, x0: number, y0: number, w: number, h: number, rgb: readonly number[]): void {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) image.data.set(rgb, (y * image.width + x) * 3);
}

export function drawLabel(image: Raster, x0: number, width: number, side: Side): void {
  fill(image, x0, 0, width, HEADER, BAND[side.label]);
  let x = x0 + 12;
  const y0 = Math.floor((HEADER - 7 * LABEL_SCALE) / 2);
  for (const char of labelText(side)) {
    const glyph = GLYPHS[char];
    if (!glyph) throw new Error(`no glyph for ${JSON.stringify(char)}`);
    glyph.forEach((row, gy) => [...row].forEach((bit, gx) => {
      if (bit === '1') fill(image, x + gx * LABEL_SCALE, y0 + gy * LABEL_SCALE, LABEL_SCALE, LABEL_SCALE, INK);
    }));
    x += 6 * LABEL_SCALE;
  }
}

export function sideBySide(before: Raster, after: Raster, sides: readonly [Side, Side]): Raster {
  if (sides[0].label !== 'before' || sides[1].label !== 'after') throw new Error('the left image is the before, the right image the after');
  if (before.width !== after.width || before.height !== after.height) {
    throw new Error(`the before (${before.width}x${before.height}) and after (${after.width}x${after.height}) captures differ in size`);
  }
  const a = toRgb(before), b = toRgb(after);
  const width = a.width * 2 + GAP, height = a.height + HEADER;
  const out: Raster = { width, height, channels: 3, data: new Uint8Array(width * height * 3) };
  fill(out, 0, 0, width, height, BACKGROUND);
  drawLabel(out, 0, a.width, sides[0]);
  drawLabel(out, a.width + GAP, b.width, sides[1]);
  const row = a.width * 3;
  for (let y = 0; y < a.height; y++) {
    out.data.set(a.data.subarray(y * row, (y + 1) * row), ((y + HEADER) * width) * 3);
    out.data.set(b.data.subarray(y * row, (y + 1) * row), ((y + HEADER) * width + a.width + GAP) * 3);
  }
  return out;
}

export interface Shot { png: string; identity?: string }
export type Capture = (side: Side, views: readonly View[], dir: string, pins: ReadonlyMap<string, string>) => Promise<Map<string, Shot>>;

export interface IndexRow { view: string; shows?: string; file: string; before: string; after: string; width: number; height: number }
export interface Index { format: string; base: { ref: string; sha: string }; head: { ref: string; sha: string }; size: { width: number; height: number }; views: IndexRow[] }

export interface CompareOptions { base: string; head: string; views: readonly View[]; out?: string; width?: number; height?: number }
export interface CompareHooks { resolve: (ref: string) => string; capture: Capture; print: (text: string) => void }

export function outputRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env['STUDIO_RENDER_DIR'] ?? '').trim();
  return path.join(configured ? path.resolve(configured) : path.join(os.tmpdir(), 'monolith-studio'), 'pr-screenshots');
}

function matched(side: Side, views: readonly View[], shots: Map<string, Shot>): Map<string, Shot> {
  const wanted = new Set(views.map(view => view.key));
  const extra = [...shots.keys()].filter(key => !wanted.has(key));
  const missing = views.filter(view => !shots.has(view.key)).map(view => view.key);
  if (extra.length || missing.length) {
    throw new Error(`the ${side.label} capture of ${side.ref} does not match the views` + (missing.length ? `, missing ${missing.join(', ')}` : '') + (extra.length ? `, unexpected ${extra.join(', ')}` : ''));
  }
  return shots;
}

export async function compare(options: CompareOptions, hooks: CompareHooks): Promise<Index & { out: string }> {
  const before: Side = { label: 'before', ref: options.base, sha: hooks.resolve(options.base) };
  const after: Side = { label: 'after', ref: options.head, sha: hooks.resolve(options.head) };
  const out = options.out ? path.resolve(options.out) : path.join(outputRoot(), `${before.sha.slice(0, 7)}-${after.sha.slice(0, 7)}`);
  fs.mkdirSync(out, { recursive: true });
  const captured: Record<Side['label'], Map<string, string>> = { before: new Map(), after: new Map() };
  const pins = new Map<string, string>();
  for (const side of [before, after]) {
    const dir = path.join(out, side.label);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    hooks.print(`${side.label}: ${side.ref} ${side.sha.slice(0, 12)}`);
    const shots = matched(side, options.views, await hooks.capture(side, options.views, dir, side.label === 'before' ? new Map() : pins));
    for (const view of options.views) {
      const kept = path.join(dir, `${viewSlug(view)}.png`);
      const shot = shots.get(view.key) as Shot, source = shot.png;
      if (side.label === 'before') { if (shot.identity !== undefined) pins.set(view.key, shot.identity); }
      else if (shot.identity !== pins.get(view.key)) {
        throw new Error(`${view.key} shows ${pins.get(view.key) ?? 'nothing pinned'} before but ${shot.identity ?? 'nothing pinned'} after. A view compares one sample, configuration and step`);
      }
      if (path.resolve(source) !== path.resolve(kept)) fs.copyFileSync(source, kept);
      captured[side.label].set(view.key, kept);
    }
  }
  const rows: IndexRow[] = [];
  for (const view of options.views) {
    const left = captured.before.get(view.key) as string, right = captured.after.get(view.key) as string;
    const image = sideBySide(decodePng(fs.readFileSync(left)), decodePng(fs.readFileSync(right)), [before, after]);
    const file = `${viewSlug(view)}.png`;
    fs.writeFileSync(path.join(out, file), encodePng(image));
    const shows = pins.get(view.key);
    rows.push({ view: view.key, ...(shows !== undefined ? { shows } : {}), file, before: path.relative(out, left).split(path.sep).join('/'), after: path.relative(out, right).split(path.sep).join('/'), width: image.width, height: image.height });
    hooks.print(`  ${file}`);
  }
  const index: Index = { format: FORMAT, base: { ref: before.ref, sha: before.sha }, head: { ref: after.ref, sha: after.sha },
    size: { width: options.width ?? DEFAULT_SIZE.width, height: options.height ?? DEFAULT_SIZE.height }, views: rows };
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  hooks.print(`index: ${path.join(out, 'index.json')}`);
  return { ...index, out };
}

export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(run.stderr || run.stdout || '').trim()}`);
  return run.stdout.trim();
}

export function resolveRef(ref: string, root: string = BUILDER_ROOT): string {
  return git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
}

export function checkoutEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  for (const name of CHECKOUT_ENV) delete copy[name];
  return copy;
}

export function addWorktree(sha: string, parent: string, name: string, env: NodeJS.ProcessEnv = process.env, root: string = BUILDER_ROOT): { dir: string; remove: () => void } {
  const dir = path.join(parent, name);
  git(root, ['worktree', 'add', '--detach', dir, sha], env);
  const modules = path.join(root, 'node_modules');
  const link = path.join(dir, 'node_modules');
  if (fs.existsSync(modules)) fs.symlinkSync(fs.realpathSync(modules), link, 'junction');
  return {
    dir,
    remove: () => {
      try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch { /* no link */ }
      try { git(root, ['worktree', 'remove', '--force', dir], env); } catch { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); git(root, ['worktree', 'prune'], env); }
    },
  };
}

async function waitForServer(base: string, child: { exitCode: number | null }, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the server of ${base} exited with ${child.exitCode}`);
    try { if ((await fetch(base + 'builder.html', { signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`the server of ${base} did not answer within ${timeoutMs / 1000} s`);
}

export async function serveCheckout(dir: string, env: NodeJS.ProcessEnv): Promise<{ base: string; stop: () => Promise<void> }> {
  const shots = await import('../../server/frames/builder_step_shots.ts');
  const port = await shots.freePort();
  const serveScript = fs.existsSync(path.join(dir, 'scripts', 'serve.ts')) ? 'scripts/serve.ts' : 'serve.ts';
  const child = spawn(process.execPath, [serveScript, '--host', '127.0.0.1', '--port', String(port), '--readonly', '--lan-readonly-port', '0'],
    { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
  const base = `http://127.0.0.1:${port}/`;
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
  };
  try { await waitForServer(base, child, 180_000); } catch (error) { await stop(); throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`); }
  return { base, stop };
}

export function stepJobs(views: readonly View[], base: string, dir: string, size: { width: number; height: number }): Json[] {
  return views.flatMap(view => view.kind !== 'step' ? [] : [{
    base, project: view.project, code: view.code, stage: view.stage, steps: String(view.step), out: path.join(dir, 'steps', viewSlug(view)),
    width: size.width, height: size.height, end: view.moment === 'end',
  }]);
}

export function stepShotFile(view: Extract<View, { kind: 'step' }>, out: string): string {
  const n = String(view.step).padStart(2, '0');
  return path.join(out, view.moment === 'end' ? `step_${n}_end.png` : `step_${n}.png`);
}

export function joinRequest(view: Extract<View, { kind: 'join' }>): Json {
  return { op: 'render', dataset: view.dataset, id: view.id };
}

export function frameIdentity(frame: Json): string {
  return `sample ${String(frame['sample'])}, configuration ${String(frame['code'])}, step ${String(frame['step'])}`;
}

export function joinFrame(view: Extract<View, { kind: 'join' }>, answer: Json, pin?: string): Shot {
  if (!answer || answer['ok'] === false) throw new Error(`the join render of ${view.key} was refused: ${JSON.stringify(answer?.['refusals'] ?? answer).slice(0, 600)}`);
  const frames = (Array.isArray(answer['frames']) ? answer['frames'] : []) as Json[];
  const identity = pin ?? (frames[0] ? frameIdentity(frames[0]) : undefined);
  const frame = identity === undefined ? undefined : frames.find(f => frameIdentity(f) === identity && f['moment'] === view.moment);
  if (!frame) throw new Error(pin === undefined ? `the join render of ${view.key} has no ${view.moment} frame` : `the join render of ${view.key} has no ${view.moment} frame of ${pin}, which the before side shows`);
  return { png: String(frame['png']), identity: frameIdentity(frame) };
}

function runNode(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8000); });
    child.once('error', reject);
    child.once('exit', status => resolve({ status, stdout, stderr }));
  });
}

export type CheckoutCapture = (checkout: string, views: readonly View[], dir: string, pins: ReadonlyMap<string, string>, env: NodeJS.ProcessEnv) => Promise<Map<string, Shot>>;

export function frameToolsCapture(size: { width: number; height: number }): CheckoutCapture {
  return async (checkout, views, dir, pins, env) => {
    const shots = await import('../../server/frames/builder_step_shots.ts');
    const found = new Map<string, Shot>();
    const steps = views.filter((view): view is Extract<View, { kind: 'step' }> => view.kind === 'step');
    if (steps.length) {
      const server = await serveCheckout(checkout, env);
      try {
        const jobs = shots.expandJobs({ jobs: stepJobs(steps, server.base, dir, size) });
        for (const job of jobs) { job.thumbnails = false; job.quiet = true; }
        await shots.runJobs(jobs);
        steps.forEach((view, i) => found.set(view.key, { png: stepShotFile(view, String(jobs[i]?.out)) }));
      } finally { await server.stop(); }
    }
    for (const view of views) {
      if (view.kind !== 'join') continue;
      const renderDir = path.join(dir, 'joins', viewSlug(view));
      const run = await runNode(checkout, ['scripts/joins.ts', JSON.stringify(joinRequest(view))], { ...env, STUDIO_RENDER_DIR: renderDir });
      let answer: Json;
      try { answer = JSON.parse(run.stdout) as Json; } catch { throw new Error(`the join render of ${view.key} gave no answer (exit ${run.status}): ${run.stderr.slice(-1200)}`); }
      found.set(view.key, joinFrame(view, answer, pins.get(view.key)));
    }
    return found;
  };
}

export interface WorktreeCaptureOptions {
  keepWorktrees?: boolean;
  root?: string;
  checkout?: CheckoutCapture;
}

export function worktreeCapture(size: { width: number; height: number }, options: WorktreeCaptureOptions = {}): Capture {
  const root = options.root ?? BUILDER_ROOT;
  const capture = options.checkout ?? frameToolsCapture(size);
  return async (side, views, dir, pins) => {
    const env = checkoutEnv();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-screenshots-'));
    const tree = addWorktree(side.sha, parent, side.label, env, root);
    try {
      const found = await capture(tree.dir, views, dir, pins, env);
      for (const [key, shot] of found) if (!fs.existsSync(shot.png)) throw new Error(`the ${side.label} capture of ${key} wrote no ${shot.png}`);
      return found;
    } finally {
      if (options.keepWorktrees) process.stdout.write(`worktree kept: ${tree.dir}\n`);
      else { tree.remove(); fs.rmSync(parent, { recursive: true, force: true }); }
    }
  };
}

export function shotsBranch(prBranch: string): string {
  const branch = prBranch.trim().replace(/^refs\/heads\//, '');
  if (!/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/.test(branch)) throw new UsageError(`${prBranch} is not a pull-request branch name`);
  if (branch.startsWith(SHOTS_PREFIX)) throw new UsageError(`${prBranch} is already a screenshots branch`);
  return SHOTS_PREFIX + branch;
}

export function githubRepo(remoteUrl: string): string {
  const match = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  if (!match) throw new Error(`${remoteUrl} is not a GitHub remote`);
  return `${match[1]}/${match[2]}`;
}

export function imageUrl(repo: string, sha: string, file: string): string {
  return `https://github.com/${repo}/blob/${sha}/${file.split('/').map(encodeURIComponent).join('/')}?raw=true`;
}

export function screenshotsMarkdown(index: Pick<Index, 'base' | 'head'> & { views: readonly Pick<IndexRow, 'view' | 'file'>[] }, repo: string, sha: string, folder: string): string {
  const lines = [`Before \`${index.base.sha.slice(0, 7)}\` (${index.base.ref}), after \`${index.head.sha.slice(0, 7)}\` (${index.head.ref}). Captured with \`node scripts/frames/pr_screenshots.ts\`.`, ''];
  for (const row of index.views) lines.push(`**${row.view}**`, '', `![${row.view}](${imageUrl(repo, sha, `${folder}/${row.file}`)})`, '');
  return lines.join('\n').trimEnd() + '\n';
}

export interface PublishOptions { from: string; branch: string; remote: string; message?: string; trailers: string[] }

export function publish(options: PublishOptions, print: (text: string) => void = text => process.stdout.write(text + '\n')): { sha: string; markdown: string } {
  const index = JSON.parse(fs.readFileSync(path.join(options.from, 'index.json'), 'utf8')) as Index;
  if (index.format !== FORMAT) throw new Error(`${options.from} holds no ${FORMAT} index`);
  const remote = options.remote;
  const repo = githubRepo(git(BUILDER_ROOT, ['remote', 'get-url', remote]));
  git(BUILDER_ROOT, ['fetch', remote, TRUNK]);
  const trunk = git(BUILDER_ROOT, ['rev-parse', '--verify', `refs/remotes/${remote}/${TRUNK}^{commit}`]);
  let start = trunk, exists = false;
  if (git(BUILDER_ROOT, ['ls-remote', '--heads', remote, options.branch])) {
    git(BUILDER_ROOT, ['fetch', remote, `+refs/heads/${options.branch}:refs/remotes/${remote}/${options.branch}`]);
    start = git(BUILDER_ROOT, ['rev-parse', '--verify', `refs/remotes/${remote}/${options.branch}^{commit}`]);
    exists = true;
  }
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-screenshots-publish-'));
  const tree = addWorktree(start, parent, 'shots', { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' });
  try {
    if (exists && spawnSync('git', ['merge-base', '--is-ancestor', trunk, 'HEAD'], { cwd: tree.dir, windowsHide: true }).status !== 0) {
      git(tree.dir, ['merge', '--no-ff', '--no-edit', '-m', `Bring ${options.branch} up to ${TRUNK}`, trunk]);
    }
    const folder = `${SHOTS_DIR}/${index.base.sha.slice(0, 7)}-${index.head.sha.slice(0, 7)}`;
    fs.mkdirSync(path.join(tree.dir, folder), { recursive: true });
    for (const row of index.views) fs.copyFileSync(path.join(options.from, row.file), path.join(tree.dir, folder, row.file));
    git(tree.dir, ['add', '--', folder]);
    if (spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: tree.dir, windowsHide: true }).status !== 0) {
      const message = options.message ?? `Before and after screenshots, ${index.base.sha.slice(0, 7)} to ${index.head.sha.slice(0, 7)}`;
      git(tree.dir, ['commit', '-m', message, ...options.trailers.flatMap(trailer => ['--trailer', trailer])]);
    }
    const sha = git(tree.dir, ['rev-parse', 'HEAD']);
    if (sha !== start) git(tree.dir, ['push', remote, `HEAD:refs/heads/${options.branch}`]);
    const markdown = screenshotsMarkdown(index, repo, sha, folder);
    fs.writeFileSync(path.join(options.from, 'pull-request.md'), markdown);
    print(sha !== start ? `pushed ${sha.slice(0, 12)} to ${remote}/${options.branch}` : `${remote}/${options.branch} already holds these images at ${sha.slice(0, 12)}`);
    print(`Markdown for the pull request body: ${path.join(options.from, 'pull-request.md')}\n`);
    print(markdown);
    return { sha, markdown };
  } finally {
    tree.remove();
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

export interface Flags {
  view: string[]; trailer: string[]; width: number; height: number; remote: string; keep_worktrees: boolean;
  base?: string; head?: string; out?: string; publish?: string; branch?: string; message?: string;
}
type TextFlag = 'base' | 'head' | 'out' | 'publish' | 'branch' | 'remote' | 'message';

export function parseFlags(argv: string[]): { values: Flags } {
  const values: Flags = { view: [], trailer: [], width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height, remote: 'origin', keep_worktrees: false };
  const valued = new Set(['--base', '--head', '--view', '--out', '--width', '--height', '--publish', '--branch', '--remote', '--message', '--trailer']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const eq = arg.indexOf('=');
    const flag = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (flag === '--keep-worktrees') { values.keep_worktrees = true; continue; }
    if (!valued.has(flag)) throw new UsageError(`unknown argument ${arg}`);
    const value = eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    const name = flag.slice(2).replace(/-/g, '_');
    if (name === 'view' || name === 'trailer') values[name].push(value);
    else if (name === 'width' || name === 'height') {
      if (!/^[1-9][0-9]*$/.test(value)) throw new UsageError(`${flag} is a whole number of pixels`);
      values[name] = Number(value);
    } else values[name as TextFlag] = value;
  }
  return { values };
}

export const USAGE = `usage:
  node scripts/frames/pr_screenshots.ts --base <ref> --head <ref> --view <view> [--view <view> ...] [--out <folder>] [--width 1600] [--height 900] [--keep-worktrees]
  node scripts/frames/pr_screenshots.ts --publish <output folder> [--branch docs/screenshots/<pr branch>] [--remote origin] [--message <text>] [--trailer <trailer> ...]
views:
  step:<project>/<code>/<stage slug>/<step number>[@start|@end]
  join:<dataset>/<join id>[@start|@end]`;

export async function main(argv: string[]): Promise<number> {
  try {
    const args = parseFlags(argv).values;
    if (args.publish) {
      const branch = args.branch ? args.branch : shotsBranch(git(process.cwd(), ['branch', '--show-current']));
      if (!branch.startsWith(SHOTS_PREFIX)) throw new UsageError(`--branch must start with ${SHOTS_PREFIX}`);
      publish({ from: path.resolve(args.publish), branch, remote: args.remote, ...(args.message !== undefined ? { message: args.message } : {}), trailers: args.trailer });
      return 0;
    }
    if (!args.base || !args.head) throw new UsageError('--base and --head are required');
    const views = parseViews(args.view);
    const size = { width: args.width, height: args.height };
    await compare({ base: args.base, head: args.head, views, ...(args.out !== undefined ? { out: args.out } : {}), ...size },
      { resolve: ref => resolveRef(ref), capture: worktreeCapture(size, { keepWorktrees: args.keep_worktrees }), print: text => process.stdout.write(text + '\n') });
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${USAGE}\npr_screenshots.ts: error: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`pr_screenshots.ts: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
