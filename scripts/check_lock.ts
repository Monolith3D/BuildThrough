import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export interface Holder { pid: number; born: string; group: number; groupBorn: string; token: string; kind: string; tree: string; writes: boolean; started: number }
export interface Outcome { code: number; output: string; finished: number }
export interface Run { code: number; output: string; cacheable: boolean }
export interface Guard {
  dir: string;
  kind: string;
  external: boolean;
  writes?: boolean;
  tree: () => Promise<string>;
  start: (tree: string, started: (group: number) => void) => Promise<Run>;
  print: (text: string) => void;
  pollMs?: number;
  lookMs?: number;
  graceMs?: number;
  stopMs?: number;
}

const WINDOWS = process.platform === 'win32';
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');
const now = (): number => performance.timeOrigin + performance.now();
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

function git(root: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env });
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('error', reject);
    child.on('close', code => { if (code === 0) resolve(Buffer.concat(out).toString('utf8').trim()); else reject(new Error(`git ${args.join(' ')} exited with ${String(code)}`)); });
  });
}
export async function checkoutFolder(root: string): Promise<string | null> {
  try { return path.resolve(root, await git(root, ['rev-parse', '--git-path', 'buildthrough-check'])); } catch { return null; }
}
export async function treeOf(root: string, dir: string): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const index = path.resolve(root, await git(root, ['rev-parse', '--git-path', 'index'])), copy = path.join(dir, `index-${String(process.pid)}-${crypto.randomUUID()}`);
  try {
    if (fs.existsSync(index)) fs.copyFileSync(index, copy);
    const env = { ...process.env, GIT_INDEX_FILE: copy };
    await git(root, ['add', '--all', '--', '.'], env);
    const tree = await git(root, ['write-tree'], env), head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '');
    return sha256(`${head} ${tree}`).slice(0, 40);
  } finally { fs.rmSync(copy, { force: true }); fs.rmSync(`${copy}.lock`, { force: true }); }
}

export const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const readProc = (file: string): string => { try { return fs.readFileSync(`/proc/${file}`, 'utf8').trim(); } catch { return ''; } };
const BOOT = readProc('sys/kernel/random/boot_id');
// The boot and the clock tick a process started at, so a lock never points at a later process with the same number. '' off Linux.
export function bornAt(pid: number): string {
  const stat = readProc(`${String(pid)}/stat`);
  return BOOT && stat ? `${BOOT} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? ''}` : '';
}
function same(pid: number, born: string, started: number): boolean {
  if (!born) return started >= Date.now() - os.uptime() * 1000 - 5000;
  const current = bornAt(pid);
  return current ? current === born : born.startsWith(`${BOOT} `);
}
const guardRuns = (holder: Holder): boolean => alive(holder.pid) && same(holder.pid, holder.born, holder.started);
const groupRuns = (holder: Holder): boolean => holder.group > 0 && alive(WINDOWS ? holder.group : -holder.group) && same(holder.group, holder.groupBorn, holder.started);
const running = (holder: Holder): boolean => guardRuns(holder) || groupRuns(holder);
const ageOf = (file: string): number => {
  try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return 0; }
};

export function readHolder(file: string): Holder | null {
  try {
    const held = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Holder>;
    const whole = (value: unknown, least: number): boolean => Number.isInteger(value) && (value as number) >= least;
    return whole(held.pid, 1) && whole(held.group, 0) && typeof held.token === 'string' && typeof held.kind === 'string' && typeof held.tree === 'string'
      && typeof held.born === 'string' && typeof held.groupBorn === 'string' && typeof held.writes === 'boolean' && Number.isFinite(held.started) ? held as Holder : null;
  } catch { return null; }
}
const sameHolder = (lock: string, holder: Holder): boolean => readHolder(lock)?.token === holder.token;

export function createOnce(file: string, text: string): boolean {
  const part = `${file}.${String(process.pid)}.${crypto.randomUUID()}`;
  fs.writeFileSync(part, text);
  try {
    fs.linkSync(part, file);
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    try { fs.writeFileSync(file, text, { flag: 'wx' }); return true; } catch (again) { if (codeOf(again) === 'EEXIST') return false; throw again; }
  } finally { fs.rmSync(part, { force: true }); }
}

export function writeWhole(file: string, text: string): void {
  const part = `${file}.${String(process.pid)}`;
  try {
    fs.writeFileSync(part, text);
    fs.renameSync(part, file);
  } finally { fs.rmSync(part, { force: true }); }
}

async function underReap<T>(dir: string, graceMs: number, pollMs: number, work: () => T): Promise<T> {
  const reap = path.join(dir, 'reap');
  for (;;) {
    if (createOnce(reap, String(process.pid))) {
      try { return work(); } finally { fs.rmSync(reap, { force: true }); }
    }
    if (ageOf(reap) > graceMs) fs.rmSync(reap, { force: true });
    else await sleep(pollMs);
  }
}
const freeIf = (guard: Required<Pick<Guard, 'dir' | 'graceMs' | 'pollMs'>>, lock: string, ours: (held: Holder | null) => boolean): Promise<void> =>
  underReap(guard.dir, guard.graceMs, guard.pollMs, () => { if (ours(readHolder(lock))) fs.rmSync(lock, { force: true }); });
const rewrite = (guard: Required<Pick<Guard, 'dir' | 'graceMs' | 'pollMs'>>, lock: string, holder: Holder): Promise<void> =>
  underReap(guard.dir, guard.graceMs, guard.pollMs, () => {
    if (!sameHolder(lock, holder)) return;
    writeWhole(lock, JSON.stringify(holder));
  });

function signal(holder: Holder, name: NodeJS.Signals): void {
  const group = groupRuns(holder), guard = guardRuns(holder);
  if (WINDOWS && group) spawnSync('taskkill', ['/PID', String(holder.group), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  for (const pid of [...(!WINDOWS && group ? [-holder.group] : []), ...(guard ? [holder.pid] : [])]) {
    try { process.kill(pid, name); } catch { continue; }
  }
}
async function stopStale(guard: Required<Pick<Guard, 'dir' | 'graceMs' | 'pollMs' | 'stopMs'>>, lock: string, seen: Holder): Promise<void> {
  let holder = seen;
  const latest = (): Holder => {
    const now = readHolder(lock);
    if (now?.token === seen.token) holder = now;
    return holder;
  };
  for (const name of ['SIGTERM', 'SIGKILL'] as const) {
    let { group } = latest();
    if (!running(holder)) break;
    signal(holder, name);
    for (const deadline = Date.now() + guard.stopMs; Date.now() < deadline && running(latest());) {
      if (holder.group !== group) signal(holder, name);
      ({ group } = holder);
      await sleep(guard.pollMs);
    }
  }
  await freeIf(guard, lock, held => held?.token === seen.token);
}

const resultFile = (dir: string, kind: string, tree: string): string => path.join(dir, `result-${sha256(kind).slice(0, 16)}-${tree}.json`);
export const lintReportFile = (dir: string, inputs: string, tree: string): string => path.join(dir, `eslint-${sha256(inputs).slice(0, 16)}-${tree}.json`);
export function prune(dir: string, keep: string | null, drop: string | null = null): void {
  for (const name of fs.readdirSync(dir)) {
    const tree = /^(?:result|eslint)-[0-9a-f]{16}-([0-9a-f]{40})\.json$/.exec(name)?.[1];
    const owner = /^index-(\d+)-/.exec(name)?.[1] ?? /^(?:lock|reap|result-.+|eslint-.+)\.(\d+)(?:\.[0-9a-f-]{36})?$/.exec(name)?.[1];
    if ((tree && (tree === drop || (keep !== null && tree !== keep))) || (owner && !alive(Number(owner)))) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function reusable(guard: Guard, tree: string, began: number): Outcome | null {
  try {
    const outcome = JSON.parse(fs.readFileSync(resultFile(guard.dir, guard.kind, tree), 'utf8')) as Outcome;
    return outcome.finished > began || (!guard.external && outcome.code === 0) ? outcome : null;
  } catch { return null; }
}

function replay(guard: Guard, outcome: Outcome): number {
  if (outcome.output) guard.print(outcome.output.replace(/\n$/, ''));
  guard.print(`\nReused the result of the same check on these exact files, finished at ${new Date(Math.floor(outcome.finished)).toISOString()}.`);
  return outcome.code;
}

async function hold(guard: Guard & Required<Pick<Guard, 'graceMs' | 'pollMs'>>, lock: string, holder: Holder): Promise<number> {
  prune(guard.dir, holder.tree);
  let recorded: Promise<void> = Promise.resolve();
  const run = await guard.start(holder.tree, group => {
    holder.group = group;
    holder.groupBorn = group > 0 ? bornAt(group) : '';
    // A lock without the group still names this process, which passes a stop on to the group.
    recorded = rewrite(guard, lock, { ...holder }).catch(() => undefined);
  });
  await recorded;
  const finished = now(), after = await guard.tree().catch(() => '');
  if (after !== holder.tree) {
    prune(guard.dir, null, holder.tree);
    if (!guard.writes) guard.print('\nThe files changed while this check ran, so no other run reuses its result.');
  } else if (run.cacheable && (run.code === 0 || run.code === 1) && sameHolder(lock, holder)) {
    writeWhole(resultFile(guard.dir, guard.kind, holder.tree), JSON.stringify({ code: run.code, output: run.output, finished } satisfies Outcome));
  }
  return run.code;
}

export async function guarded(given: Guard): Promise<number> {
  const guard = { pollMs: 250, lookMs: 2000, graceMs: 5000, stopMs: 10_000, ...given };
  fs.mkdirSync(guard.dir, { recursive: true });
  const lock = path.join(guard.dir, 'lock'), began = now();
  let tree = await guard.tree(), looked = Date.now(), told = '', waited = false;
  const look = async (): Promise<void> => { tree = await guard.tree(); looked = Date.now(); };
  for (;;) {
    const done = reusable(guard, tree, began);
    if (done) return replay(guard, done);
    if (!fs.existsSync(lock)) {
      if (waited) await look();
      const holder: Holder = { pid: process.pid, born: bornAt(process.pid), group: 0, groupBorn: '', token: crypto.randomUUID(), kind: guard.kind, tree, writes: guard.writes === true, started: now() };
      if (createOnce(lock, JSON.stringify(holder))) {
        try {
          const finished = reusable(guard, tree, began);
          return finished ? replay(guard, finished) : await hold(guard, lock, holder);
        } finally { await freeIf(guard, lock, held => held?.token === holder.token); }
      }
    }
    waited = true;
    const held = readHolder(lock);
    if (!held) {
      if (ageOf(lock) > guard.graceMs) await freeIf(guard, lock, again => !again && ageOf(lock) > guard.graceMs);
      else await sleep(guard.pollMs);
      continue;
    }
    if (!guardRuns(held)) {
      if (running(held)) await stopStale(guard, lock, held);
      else await freeIf(guard, lock, again => again?.token === held.token);
      continue;
    }
    if ((held.tree !== tree && !held.writes) || Date.now() - looked >= guard.lookMs) {
      await look();
      if (held.tree !== tree && !held.writes) {
        guard.print(`Stopping the check of an earlier state of this checkout (process ${String(held.pid)}).`);
        await stopStale(guard, lock, held);
        continue;
      }
    }
    if (told !== held.token) {
      guard.print(held.kind === guard.kind && held.tree === tree ? `Waiting for the same check already running on these files (process ${String(held.pid)}), to reuse its result.`
        : `Waiting for another check in this checkout (process ${String(held.pid)}) to finish.`);
      told = held.token;
    }
    await sleep(guard.pollMs);
  }
}
