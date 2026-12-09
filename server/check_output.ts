import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_FULL_OUTPUT_CAP_MB = 200;
export const EXAMPLE_LIMIT = 20;
export const STEP_LIMIT = 200;

export class FullOutputError extends Error {}
export class FullOutputCapExceeded extends FullOutputError {}

export function ephemeralRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env['MONOLITH_EPHEMERAL_DIR'] ?? '').trim();
  return path.resolve(configured || path.join(os.tmpdir(), 'builder-check-output'));
}

export function ephemeralRunDir(tool: string, env: NodeJS.ProcessEnv = process.env): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const dir = path.join(ephemeralRoot(env), `${tool.replace(/[^A-Za-z0-9_-]/g, '-')}-${stamp}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function realish(file: string): string {
  let at = path.resolve(file);
  const rest: string[] = [];
  for (;;) {
    try { return path.join(fs.realpathSync(at), ...rest.reverse()); }
    catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(file);
      rest.push(path.basename(at));
      at = parent;
    }
  }
}

function inside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function graphStoreOf(file: string): string | null {
  for (let at = path.dirname(file); ; at = path.dirname(at)) {
    try {
      if (fs.readdirSync(path.join(at, '.state')).some(name => name.endsWith('.history.jsonl'))) return at;
    } catch { }
    if (path.dirname(at) === at) return null;
  }
}

export function refusedFullOutput(file: string, env: NodeJS.ProcessEnv = process.env, forbidden: readonly string[] = []): string | null {
  const target = realish(file);
  const store = String(env['JOINS_STORE_DIR'] ?? '').trim();
  if (store && inside(target, realish(store))) return `${file} is under the join store JOINS_STORE_DIR (${store}): a graph store keeps graphs, never check output`;
  const workspace = String(env['MONOLITH_ROOT'] ?? '').trim();
  for (const dir of [String(env['MONOLITH_PROJECTS_DIR'] ?? '').trim(), workspace && path.join(workspace, 'projects')].filter(Boolean)) {
    if (inside(target, realish(dir))) return `${file} is under ${dir}: project folders keep project data, never check output`;
  }
  const graphStore = graphStoreOf(target);
  if (graphStore) return `${file} is inside the join graph store ${graphStore}: a graph store keeps graphs, never check output`;
  if (workspace && inside(target, realish(workspace))) return `${file} is inside the workspace ${workspace}: single-use check output never goes there`;
  for (const dir of forbidden) if (inside(target, realish(dir))) return `${file} is inside ${dir}: the repository keeps no check output`;
  if (/\.finite-json$|\.compact\.json/i.test(path.basename(target))) return `${file} names a second format: a full output is written once, as plain JSON`;
  const root = ephemeralRoot(env);
  if (!inside(target, realish(root))) return `${file} is outside the ephemeral root ${root} (MONOLITH_EPHEMERAL_DIR): full check output is single-use and lives only there`;
  return null;
}

export function fullOutputPath(requested: string | null, tool: string, name: string, env: NodeJS.ProcessEnv = process.env, forbidden: readonly string[] = []): string {
  const file = requested ? path.resolve(requested) : path.join(ephemeralRunDir(tool, env), name);
  const refused = refusedFullOutput(file, env, forbidden);
  if (refused) throw new FullOutputError(`full output refused: ${refused}`);
  return file;
}

export function fullOutputCap(megabytes: unknown = null, env: NodeJS.ProcessEnv = process.env): number {
  const raw = megabytes ?? env['MONOLITH_FULL_OUTPUT_CAP_MB'];
  const value = raw === undefined || raw === null || String(raw).trim() === '' ? DEFAULT_FULL_OUTPUT_CAP_MB : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new FullOutputError(`the full output cap must be a positive number of megabytes, not ${String(raw)}`);
  return Math.floor(value * 1024 * 1024);
}

export function writeCappedOutput(file: string, cap: number, produce: (write: (chunk: string | Buffer) => void) => void): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.partial`;
  let fd: number;
  try { fd = fs.openSync(partial, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || (error as NodeJS.ErrnoException).code === 'ELOOP') throw new FullOutputError(`full output refused: ${partial} already exists, so nothing was written through it`);
    throw error;
  }
  let bytes = 0, done = false;
  try {
    produce(chunk => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      if (bytes + buffer.length > cap) {
        throw new FullOutputCapExceeded(`full output passed its ${(cap / 1048576).toFixed(0)} MB cap after ${(bytes / 1048576).toFixed(1)} MB, so it was stopped and removed: `
          + 'narrow the run (one chapter, one step or one configuration) or raise the cap deliberately');
      }
      fs.writeSync(fd, buffer);
      bytes += buffer.length;
    });
    done = true;
  } finally {
    fs.closeSync(fd);
    if (done) fs.renameSync(partial, file);
    else fs.rmSync(partial, { force: true });
  }
  return bytes;
}

export function writeCappedJson(file: string, cap: number, value: unknown, chunks?: (value: unknown, write: (chunk: string) => void) => void): number {
  return writeCappedOutput(file, cap, write => {
    if (chunks) chunks(value, write);
    else write(JSON.stringify(value));
    write('\n');
  });
}

export function bounded<T>(items: readonly T[], limit = EXAMPLE_LIMIT): { items: T[]; more: number } {
  return { items: items.slice(0, limit), more: Math.max(0, items.length - limit) };
}

export function exampleOf(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) out[key] = item;
    else if (Array.isArray(item)) out[`${key}Count`] = item.length;
    else if (typeof item === 'object' && 'value' in item && typeof item.value === 'number') out[key] = item.value;
  }
  return out;
}

export function fullOutputNote(full: { path: string; bytes: number } | null, how: string): Record<string, unknown> {
  return full ? { full: { path: full.path, bytes: full.bytes, note: 'single-use: read it, then delete it; the ephemeral root is emptied after 24 idle hours' } }
    : { full: null, fullOutput: `${how} writes the complete per-part result once, under the ephemeral root ${ephemeralRoot()}` };
}
