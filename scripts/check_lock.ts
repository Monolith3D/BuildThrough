import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export interface Holder { pid: number; group: number; kind: string; tree: string; started: number }
export interface Outcome { code: number; output: string; finished: number }
export interface Guard {
  dir: string;
  kind: string;
  external: boolean;
  writes?: boolean;
  tree: () => Promise<string>;
  start: (tree: string, started: (group: number) => void) => Promise<{ code: number; output: string }>;
  print: (text: string) => void;
  pollMs?: number;
  lookMs?: number;
}

const WINDOWS = process.platform === 'win32';
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');
const now = (): number => performance.timeOrigin + performance.now();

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
  } finally { fs.rmSync(copy, { force: true }); }
}

export const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

function readHolder(lock: string): Holder | null {
  try { return JSON.parse(fs.readFileSync(lock, 'utf8')) as Holder; } catch { return null; }
}
const sameHolder = (lock: string, holder: Holder): boolean => {
  const now = readHolder(lock);
  return !!now && now.pid === holder.pid && now.started === holder.started;
};
const freeIfHeldBy = (lock: string, holder: Holder): void => { if (sameHolder(lock, holder)) fs.rmSync(lock, { force: true }); };

function signal(holder: Holder, name: NodeJS.Signals): void {
  for (const pid of [...(holder.group > 0 ? [WINDOWS ? holder.group : -holder.group] : []), holder.pid]) {
    try { process.kill(pid, name); } catch { continue; }
  }
}
async function stopStale(lock: string, holder: Holder, pollMs: number): Promise<void> {
  signal(holder, 'SIGTERM');
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && sameHolder(lock, holder) && alive(holder.pid)) await sleep(pollMs);
  if (!sameHolder(lock, holder)) return;
  signal(holder, 'SIGKILL');
  freeIfHeldBy(lock, holder);
}

const resultFile = (dir: string, kind: string, tree: string): string => path.join(dir, `result-${sha256(kind).slice(0, 16)}-${tree}.json`);
export const lintReportFile = (dir: string, inputs: string, tree: string): string => path.join(dir, `eslint-${sha256(inputs).slice(0, 16)}-${tree}.json`);
function prune(dir: string, keep: string | null, drop: string | null = null): void {
  for (const name of fs.readdirSync(dir)) {
    const tree = /^(?:result|eslint)-[0-9a-f]{16}-([0-9a-f]{40})\.json$/.exec(name)?.[1];
    if (tree && (tree === drop || (keep !== null && tree !== keep))) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function reusable(guard: Guard, tree: string, began: number): Outcome | null {
  try {
    const outcome = JSON.parse(fs.readFileSync(resultFile(guard.dir, guard.kind, tree), 'utf8')) as Outcome;
    return !guard.external || outcome.finished > began ? outcome : null;
  } catch { return null; }
}

function replay(guard: Guard, outcome: Outcome): number {
  if (outcome.output) guard.print(outcome.output.replace(/\n$/, ''));
  guard.print(`\nReused the result of the same check on these exact files, finished at ${new Date(Math.floor(outcome.finished)).toISOString()}.`);
  return outcome.code;
}

async function hold(guard: Guard, lock: string, holder: Holder): Promise<number> {
  prune(guard.dir, holder.tree);
  const { code, output } = await guard.start(holder.tree, group => {
    holder.group = group;
    if (sameHolder(lock, holder)) fs.writeFileSync(lock, JSON.stringify(holder));
  });
  const finished = now(), after = await guard.tree().catch(() => '');
  if (after !== holder.tree) {
    prune(guard.dir, null, holder.tree);
    if (!guard.writes) guard.print('\nThe files changed while this check ran, so no other run reuses its result.');
  } else if ((code === 0 || code === 1) && sameHolder(lock, holder)) {
    const file = resultFile(guard.dir, guard.kind, holder.tree), part = `${file}.${String(process.pid)}`;
    fs.writeFileSync(part, JSON.stringify({ code, output, finished } satisfies Outcome));
    fs.renameSync(part, file);
  }
  return code;
}
export async function guarded(guard: Guard): Promise<number> {
  fs.mkdirSync(guard.dir, { recursive: true });
  const lock = path.join(guard.dir, 'lock'), began = now(), pollMs = guard.pollMs ?? 250, lookMs = guard.lookMs ?? 2000;
  let tree = await guard.tree(), looked = Date.now(), told = '';
  for (;;) {
    const done = reusable(guard, tree, began);
    if (done) return replay(guard, done);
    let fd: number | null = null;
    try { fd = fs.openSync(lock, 'wx'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (fd !== null) {
      const holder: Holder = { pid: process.pid, group: 0, kind: guard.kind, tree, started: now() };
      fs.writeSync(fd, JSON.stringify(holder));
      fs.closeSync(fd);
      try {
        const finished = reusable(guard, tree, began);
        return finished ? replay(guard, finished) : await hold(guard, lock, holder);
      } finally { freeIfHeldBy(lock, holder); }
    }
    const holder = readHolder(lock);
    if (!holder) { await sleep(pollMs); continue; }
    if (!alive(holder.pid)) { freeIfHeldBy(lock, holder); continue; }
    if (holder.tree !== tree || Date.now() - looked >= lookMs) {
      tree = await guard.tree();
      looked = Date.now();
      if (holder.tree !== tree) {
        guard.print(`Stopping the check of an earlier state of this checkout (process ${String(holder.pid)}).`);
        await stopStale(lock, holder, pollMs);
        continue;
      }
    }
    const seen = `${String(holder.pid)}@${String(holder.started)}`;
    if (told !== seen) {
      guard.print(holder.kind === guard.kind ? `Waiting for the same check already running on these files (process ${String(holder.pid)}), to reuse its result.`
        : `Waiting for another check on these files (process ${String(holder.pid)}) to finish.`);
      told = seen;
    }
    await sleep(pollMs);
  }
}
