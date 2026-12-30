// One check at a time in a checkout (scripts/check_lock.ts): what names the files a check runs on, and how
// a second run of the same check, of another check, or of a check of files since edited, waits, reuses or stops.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { alive, bornAt, checkoutFolder, createOnce, guarded, prune, readHolder, treeOf, type Guard, type Holder } from './check_lock.ts';

function withTemp<T>(action: (root: string) => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-check-lock-'));
  return action(root).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}
const git = (root: string, ...args: string[]): void => { assert.equal(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).status, 0, args.join(' ')); };
const later = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
const T1 = '1'.repeat(40), T2 = '2'.repeat(40), OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);

/** Wakes the test whenever a guard prints or starts a run, so it waits for that event and not on a timer. */
const waiters: Array<() => void> = [];
const poke = (): void => { for (const wake of waiters.splice(0)) wake(); };
const until = async (ready: () => boolean): Promise<void> => { while (!ready()) await new Promise<void>(resolve => waiters.push(resolve)); };
const printer = (lines: string[]) => (text: string): void => { lines.push(text); poke(); };
const holderOf = (fields: Partial<Holder> & Pick<Holder, 'pid' | 'tree'>): string => JSON.stringify({ born: bornAt(fields.pid), group: 0, groupBorn: fields.group ? bornAt(fields.group) : '', token: `t-${String(fields.pid)}`, kind: 'quick', writes: false, started: Date.now(), ...fields } satisfies Holder);

/** A guard on `dir` whose files are `tree.now`, counting the runs it starts. */
function guardOn(dir: string, tree: { now: string }, more: Partial<Guard> & { runs?: string[]; gate?: Promise<void>; code?: number } = {}): Guard {
  const { runs = [], gate, code = 0, ...rest } = more;
  return {
    dir, kind: 'quick', external: false, pollMs: 5, lookMs: 60_000, graceMs: 200, stopMs: 3000, print: poke, tree: () => Promise.resolve(tree.now),
    start: async (at, started) => {
      runs.push(at);
      started(0);
      poke();
      await gate;
      return { code, output: `checked ${at}\n`, cacheable: true };
    },
    ...rest,
  };
}
const sleepers = new Set<number>();
test.after(() => { for (const pid of sleepers) try { process.kill(pid, 'SIGKILL'); } catch { continue; } });
/** A process group: a leader that starts a child and both wait, with the pids of both. */
function group(stubborn = false): { leader: number; child: Promise<number>; ended: Promise<void> } {
  const deaf = stubborn ? "process.on('SIGTERM', () => {}); " : '';
  const leader = spawn(process.execPath, ['-e', deaf + "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)"], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const child = new Promise<number>(resolve => leader.stdout.once('data', (chunk: Buffer) => resolve(Number(String(chunk).trim()))));
  if (leader.pid) {
    const pid = leader.pid;
    sleepers.add(-pid);
  }
  return { leader: leader.pid ?? 0, child, ended: new Promise<void>(resolve => leader.once('exit', () => resolve())) };
}
/** One process that waits, ready once its script has run up to there. */
function sleeper(script = ''): { pid: number; ready: Promise<void>; ended: Promise<void> } {
  const child = spawn(process.execPath, ['-e', `${script}; console.log('ready'); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'ignore'] }), pid = child.pid ?? 0;
  if (pid) sleepers.add(pid);
  return { pid, ready: new Promise(resolve => child.stdout.once('data', () => resolve())), ended: new Promise(resolve => child.once('exit', () => { sleepers.delete(pid); resolve(); })) };
}

test('the files of a check are HEAD and every file Git keeps, tracked or not, without touching the index', { timeout: 20_000 }, () => withTemp(async root => {
  git(root, 'init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), 'out.js\n');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'one');
  const dir = path.join(root, '.git', 'buildthrough-check'), index = path.join(root, '.git', 'index'), before = fs.readFileSync(index);
  const first = await treeOf(root, dir);
  assert.equal(await treeOf(root, dir), first, 'the same files, the same name');
  fs.writeFileSync(path.join(root, 'out.js'), 'generated\n');
  assert.equal(await treeOf(root, dir), first, 'an ignored file, such as compiled output, is not part of it');
  fs.writeFileSync(path.join(root, 'b.ts'), 'new\n');
  const untracked = await treeOf(root, dir);
  assert.notEqual(untracked, first, 'an untracked file is');
  fs.writeFileSync(path.join(root, 'a.ts'), 'two\n');
  const edited = await treeOf(root, dir);
  assert.notEqual(edited, untracked, 'and so is an edit');
  assert.deepEqual(fs.readFileSync(index), before, 'the checkout index is left as it was');
  assert.deepEqual(fs.readdirSync(dir), [], 'and the copy of it is gone');
  fs.rmSync(path.join(root, 'b.ts'));
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\n');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'two');
  assert.notEqual(await treeOf(root, dir), first, 'another HEAD with the same files is another state');
}));

test('each worktree has a lock folder of its own, and a folder outside Git has none', { timeout: 20_000 }, () => withTemp(async root => {
  const main = path.join(root, 'main'), other = path.join(root, 'other'), plain = path.join(root, 'plain');
  fs.mkdirSync(main);
  fs.mkdirSync(plain);
  git(main, 'init', '-q');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(main, 'worktree', 'add', '-q', other);
  const [a, b] = [await checkoutFolder(main), await checkoutFolder(other)];
  assert.ok(a && b && a !== b, 'two folders');
  assert.ok(a.startsWith(path.join(main, '.git')) && b.startsWith(path.join(main, '.git', 'worktrees')));
  assert.equal(await checkoutFolder(plain), null);
}));

test('the same check started twice on the same files runs once, the second reuses its result, and only a pass is reused later', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: T1 }, runs: string[] = [], gate = later(), printed: string[] = [];
  const first = guarded(guardOn(dir, tree, { runs, gate: gate.promise, code: 1 }));
  await until(() => runs.length === 1);
  const second = guarded(guardOn(dir, tree, { runs, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for the same check')));
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 1], 'both report the one result');
  assert.deepEqual(runs, [T1], 'one run');
  assert.ok(printed.includes(`checked ${T1}`) && printed.some(line => line.includes('Reused the result')), 'the second prints the output of the first');
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 0, 'a failure that finished before it began is run again, so a flaky row gets its retry');
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 0, 'and a finished pass is reused at once');
  assert.deepEqual(runs, [T1, T1]);
  fs.writeFileSync(path.join(dir, `eslint-${'c'.repeat(16)}-${T1}.json`), '[]');
  tree.now = T2;
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 0, 'other files are checked again');
  assert.deepEqual(runs, [T1, T1, T2]);
  assert.ok(!fs.readdirSync(dir).some(name => name.includes(T1)), 'and the results and lint reports of the earlier files are gone');
}));

test('a run that was stopped or could not start leaves no result to reuse', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: T1 }, runs: string[] = [], stopped = async (at: string, started: (group: number) => void) => { runs.push(at); started(0); return { code: 1, output: '', cacheable: false }; };
  await guarded(guardOn(dir, tree, { start: stopped }));
  await guarded(guardOn(dir, tree, { start: stopped }));
  assert.deepEqual(runs, [T1, T1]);
}));

test('a result finished before a check that also reads files outside the checkout began is not reused, one in progress is', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: T1 }, runs: string[] = [];
  await guarded(guardOn(dir, tree, { runs, external: true }));
  await guarded(guardOn(dir, tree, { runs, external: true }));
  assert.deepEqual(runs, [T1, T1], 'the outside files may have changed in between');
  const gate = later(), first = guarded(guardOn(dir, tree, { runs, external: true, gate: gate.promise }));
  await until(() => runs.length === 3);
  const second = guarded(guardOn(dir, tree, { runs, external: true }));
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(runs.length, 3, 'a run in progress when it began is waited for and reused');
}));

test('another check on the same files waits for the one running, then runs on the files as they are by then', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: T1 }, events: string[] = [], gate = later(), printed: string[] = [];
  const lint = guarded(guardOn(dir, tree, { kind: 'lower-lint-baseline', writes: true, start: async (_at, started) => { events.push('lint start'); started(0); poke(); await gate.promise; tree.now = T2; events.push('lint end'); return { code: 0, output: '', cacheable: true }; } }));
  await until(() => events.length === 1);
  const affected = guarded(guardOn(dir, tree, { kind: 'affected', print: printer(printed), start: async (at, started) => { events.push(`affected on ${at}`); started(0); poke(); return { code: 0, output: '', cacheable: true }; } }));
  await until(() => printed.some(line => line.startsWith('Waiting for another check')));
  assert.deepEqual(events, ['lint start'], 'never side by side');
  gate.resolve();
  await Promise.all([lint, affected]);
  assert.deepEqual(events, ['lint start', 'lint end', `affected on ${T2}`], 'the baseline the first one lowered is part of what the second checks');
}));

test('a check of files that have changed since it started is stopped with its whole process group', { timeout: 20_000, skip: process.platform === 'win32' }, () => withTemp(async dir => {
  const stale = group(), child = await stale.child, guard = sleeper();
  fs.writeFileSync(path.join(dir, 'lock'), holderOf({ pid: guard.pid, group: stale.leader, kind: 'affected', tree: OLD }));
  const runs: string[] = [], printed: string[] = [];
  assert.equal(await guarded(guardOn(dir, { now: NEW }, { runs, print: printer(printed) })), 0);
  await Promise.all([stale.ended, guard.ended]);
  assert.deepEqual([alive(stale.leader), alive(child), alive(guard.pid)], [false, false, false], 'the check, what it started and its guard are gone');
  assert.deepEqual(runs, [NEW], 'and the current files were checked');
  assert.ok(printed.some(line => line.startsWith('Stopping the check of an earlier state')));
}));

test('a stale run that leaves its lock behind is stopped as soon as its processes end, and a worker recorded meanwhile is stopped too', { timeout: 20_000, skip: process.platform === 'win32' }, () => withTemp(async dir => {
  const lock = path.join(dir, 'lock'), next = path.join(dir, 'next'), worker = group();
  await worker.child;
  // The guard is told to stop just as its worker starts: it records the worker, then ends.
  const stale = sleeper(`process.on('SIGTERM', () => { require('node:fs').renameSync(${JSON.stringify(next)}, ${JSON.stringify(lock)}); process.exit(); })`);
  await stale.ready;
  const held = { pid: stale.pid, tree: OLD, token: 'late' };
  fs.writeFileSync(lock, holderOf(held));
  fs.writeFileSync(next, holderOf({ ...held, group: worker.leader }));
  const tree = { now: NEW }, runs: string[] = [], took = performance.now();
  assert.equal(await guarded(guardOn(dir, tree, { runs, stopMs: 15_000 })), 0);
  await Promise.all([stale.ended, worker.ended]);
  assert.ok(performance.now() - took < 15_000, 'it does not wait out the stop time for a lock nobody is left to free');
  assert.deepEqual(runs, [NEW]);
}));

test('a worker that ignores the first signal is ended before the lock is free', { timeout: 20_000, skip: process.platform === 'win32' }, () => withTemp(async dir => {
  const lock = path.join(dir, 'lock'), stale = sleeper(), worker = group(true);
  await Promise.all([stale.ready, worker.child]);
  fs.writeFileSync(lock, holderOf({ pid: stale.pid, group: worker.leader, tree: OLD }));
  let left = true;
  const start: Guard['start'] = () => { left = alive(-worker.leader); return Promise.resolve({ code: 0, output: '', cacheable: true }); };
  assert.equal(await guarded(guardOn(dir, { now: NEW }, { start, stopMs: 300 })), 0);
  await worker.ended;
  assert.equal(left, false, 'nothing of the old run is left when the next one starts');
}));

test('a lock whose process number now belongs to another process is freed, and that process is left alone', { timeout: 20_000, skip: process.platform !== 'linux' }, () => withTemp(async dir => {
  const other = group(), runs: string[] = [];
  await other.child;
  for (const [tree, born] of [[T1, `${bornAt(other.leader)}0`], [OLD, `${bornAt(other.leader)}0`], [OLD, 'an-earlier-boot 1']] as const) {
    fs.writeFileSync(path.join(dir, 'lock'), holderOf({ pid: other.leader, born, group: other.leader, groupBorn: born, tree }));
    fs.rmSync(path.join(dir, fs.readdirSync(dir).find(name => name.startsWith('result-')) ?? 'none'), { force: true });
    assert.equal(await guarded(guardOn(dir, { now: T1 }, { runs })), 0);
  }
  assert.equal(runs.length, 3, 'neither waited for nor stopped');
  assert.ok(alive(other.leader) && alive(await other.child));
}));

test('a check that writes into the checkout is not stopped for the files it changed itself', { timeout: 20_000, skip: process.platform === 'win32' }, () => withTemp(async dir => {
  const lock = path.join(dir, 'lock'), writer = sleeper(), tree = { now: T1 }, printed: string[] = [], runs: string[] = [];
  await writer.ready;
  fs.writeFileSync(lock, holderOf({ pid: writer.pid, kind: 'lower-lint-baseline', writes: true, tree: T1 }));
  let looks = 0;
  const files = (): Promise<string> => { looks++; poke(); return Promise.resolve(tree.now); };
  const waiting = guarded(guardOn(dir, tree, { runs, lookMs: 5, tree: files, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for another check')));
  tree.now = T2;
  const seen = looks;
  await until(() => looks > seen + 2);
  assert.ok(alive(writer.pid) && !printed.some(line => line.startsWith('Stopping')) && runs.length === 0, 'it is waited for');
  fs.rmSync(lock);
  assert.equal(await waiting, 0);
  assert.deepEqual(runs, [T2], 'and the files it left are checked');
}));

test('a check that waited never names the earlier files in the lock it takes', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: T1 }, gate = later(), printed: string[] = [], named: Array<string | undefined> = [], lock = path.join(dir, 'lock');
  const first = guarded(guardOn(dir, tree, { kind: 'lower-lint-baseline', writes: true, gate: gate.promise }));
  await until(() => fs.existsSync(lock));
  let looks = 0;
  const files = async (): Promise<string> => {
    looks++;
    await new Promise(resolve => setImmediate(resolve));
    const held = readHolder(lock);
    if (looks > 1 && held?.kind === 'affected') named.push(held.tree);
    return tree.now;
  };
  const second = guarded(guardOn(dir, tree, { kind: 'affected', tree: files, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for another check')));
  tree.now = T2;
  gate.resolve();
  await Promise.all([first, second]);
  assert.ok(named.length > 0 && named.every(name => name === T2), `the lock named ${named.join(', ')}`);
}));

test('a waiting check looks again for edits and stops the run it waits for once the files change', { timeout: 20_000, skip: process.platform === 'win32' }, () => withTemp(async dir => {
  const stale = group(), tree = { now: T1 }, printed: string[] = [];
  await stale.child;
  fs.writeFileSync(path.join(dir, 'lock'), holderOf({ pid: stale.leader, group: stale.leader, tree: T1 }));
  const waiting = guarded(guardOn(dir, tree, { lookMs: 20, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for the same check')));
  tree.now = T2;
  await stale.ended;
  assert.equal(await waiting, 0);
}));

test('a lock left by a process that is gone, or left empty, is freed, and no result is kept for files that changed during the run', { timeout: 20_000 }, () => withTemp(async dir => {
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }), pid = Number(gone.stdout);
  fs.writeFileSync(path.join(dir, 'lock'), holderOf({ pid, tree: T1 }));
  const tree = { now: T1 }, runs: string[] = [], printed: string[] = [];
  await guarded(guardOn(dir, tree, { runs, print: printer(printed), start: async (at, started) => { runs.push(at); started(0); tree.now = T2; return { code: 0, output: '', cacheable: true }; } }));
  assert.deepEqual(runs, [T1], 'it ran despite the old lock');
  assert.ok(printed.some(line => line.includes('files changed while this check ran')));
  assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('result-')), 'nothing to reuse');
  assert.ok(!fs.existsSync(path.join(dir, 'lock')), 'and the lock is free');
  fs.writeFileSync(path.join(dir, 'lock'), '');
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 0, 'an empty lock older than the grace time is taken over');
  assert.deepEqual(runs, [T1, T2]);
}));

test('a lock is created whole or not at all, and a holder with impossible process numbers is no holder', () => withTemp(async dir => {
  const lock = path.join(dir, 'lock');
  assert.equal(createOnce(lock, holderOf({ pid: 7, tree: T1 })), true);
  assert.equal(createOnce(lock, holderOf({ pid: 8, tree: T1 })), false, 'the second one finds it taken');
  assert.equal(readHolder(lock)?.pid, 7);
  for (const pid of [0, -1, 1.5]) {
    fs.writeFileSync(lock, holderOf({ pid, tree: T1 }));
    assert.equal(readHolder(lock), null, `pid ${String(pid)}`);
  }
  assert.deepEqual(fs.readdirSync(dir), ['lock'], 'and leaves no part file');
}));

test('pruning keeps the files of the current state and drops those of others and the leftovers of processes that are gone', () => withTemp(async dir => {
  const gone = Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
  const names = [`result-${'c'.repeat(16)}-${T1}.json`, `eslint-${'d'.repeat(16)}-${T1}.json`, `result-${'c'.repeat(16)}-${T2}.json`, `index-${String(gone)}-x`, `lock.${String(gone)}.${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, `index-${String(process.pid)}-y`];
  for (const name of names) fs.writeFileSync(path.join(dir, name), '');
  prune(dir, T1);
  assert.deepEqual(fs.readdirSync(dir).sort(), [names[1], names[0], names[5]].sort());
}));
