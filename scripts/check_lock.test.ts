// One check at a time in a checkout (scripts/check_lock.ts): what names the files a check runs on, and how
// a second run of the same check, of another check, or of a check of files since edited, waits, reuses or stops.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { alive, guarded, treeOf, type Guard, type Holder } from './check_lock.ts';

function withTemp<T>(action: (root: string) => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-check-lock-'));
  return action(root).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}
const git = (root: string, ...args: string[]): void => { assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0, args.join(' ')); };
const later = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
/** Wakes the test whenever a guard prints or starts a run, so it waits for that event and not on a timer. */
const waiters: Array<() => void> = [];
const poke = (): void => { for (const wake of waiters.splice(0)) wake(); };
const until = async (ready: () => boolean): Promise<void> => { while (!ready()) await new Promise<void>(resolve => waiters.push(resolve)); };
const printer = (lines: string[]) => (text: string): void => { lines.push(text); poke(); };

/** A guard on `dir` whose files are `tree.now`, counting the runs it starts. */
function guardOn(dir: string, tree: { now: string }, more: Partial<Guard> & { runs?: string[]; gate?: Promise<void>; code?: number } = {}): Guard {
  const { runs = [], gate, code = 0, ...rest } = more;
  return {
    dir, kind: 'quick', external: false, pollMs: 5, lookMs: 60_000, print: poke, tree: () => Promise.resolve(tree.now),
    start: async (at, started) => {
      runs.push(at);
      started(0);
      poke();
      await gate;
      return { code, output: `checked ${at}\n` };
    },
    ...rest,
  };
}

test('the files of a check are HEAD and every file Git keeps, tracked or not, without touching the index', { timeout: 20_000 }, () => withTemp(async root => {
  git(root, 'init', '-q');
  fs.writeFileSync(path.join(root, '.gitignore'), 'out.js\n');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\n');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  const dir = path.join(root, '.git', 'buildthrough-check'), index = path.join(root, '.git', 'index'), before = fs.readFileSync(index);
  const first = await treeOf(root, dir);
  assert.equal(await treeOf(root, dir), first, 'the same files, the same name');
  fs.writeFileSync(path.join(root, 'out.js'), 'generated\n');
  assert.equal(await treeOf(root, dir), first, 'an ignored file, such as compiled output, is not part of it');
  fs.writeFileSync(path.join(root, 'b.ts'), 'new\n');
  const untracked = await treeOf(root, dir);
  assert.notEqual(untracked, first, 'an untracked file is');
  fs.writeFileSync(path.join(root, 'a.ts'), 'two\n');
  assert.notEqual(await treeOf(root, dir), untracked, 'and so is an edit');
  assert.deepEqual(fs.readFileSync(index), before, 'the checkout index is left as it was');
  assert.deepEqual(fs.readdirSync(dir), [], 'and the copy of it is gone');
}));

test('the same check started twice on the same files runs once, and the second reuses its result', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: 't1' }, runs: string[] = [], gate = later(), printed: string[] = [];
  const first = guarded(guardOn(dir, tree, { runs, gate: gate.promise, code: 1 }));
  await until(() => runs.length === 1);
  const second = guarded(guardOn(dir, tree, { runs, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for the same check')));
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 1], 'both report the one result');
  assert.deepEqual(runs, ['t1'], 'one run');
  assert.ok(printed.includes('checked t1') && printed.some(line => line.includes('Reused the result')), 'the second prints the output of the first');
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 1, 'a finished run is reused at once');
  assert.deepEqual(runs, ['t1']);
  tree.now = 't2';
  assert.equal(await guarded(guardOn(dir, tree, { runs })), 0, 'other files are checked again');
  assert.deepEqual(runs, ['t1', 't2']);
}));

test('a result finished before a check that also reads files outside the checkout began is not reused, one in progress is', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: 't1' }, runs: string[] = [];
  await guarded(guardOn(dir, tree, { runs, external: true }));
  await guarded(guardOn(dir, tree, { runs, external: true }));
  assert.deepEqual(runs, ['t1', 't1'], 'the outside files may have changed in between');
  const gate = later(), first = guarded(guardOn(dir, tree, { runs, external: true, gate: gate.promise }));
  await until(() => runs.length === 3);
  const second = guarded(guardOn(dir, tree, { runs, external: true }));
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(runs.length, 3, 'a run in progress when it began is waited for and reused');
}));

test('another check on the same files waits for the one running, then runs', { timeout: 20_000 }, () => withTemp(async dir => {
  const tree = { now: 't1' }, events: string[] = [], gate = later(), printed: string[] = [];
  const lint = guarded(guardOn(dir, tree, { kind: 'lower-lint-baseline', gate: gate.promise, start: async (_at, started) => { events.push('lint start'); started(0); poke(); await gate.promise; events.push('lint end'); return { code: 0, output: '' }; } }));
  await until(() => events.length === 1);
  const affected = guarded(guardOn(dir, tree, { kind: 'affected', print: printer(printed), start: async () => { events.push('affected'); poke(); return { code: 0, output: '' }; } }));
  await until(() => printed.some(line => line.startsWith('Waiting for another check')));
  assert.deepEqual(events, ['lint start'], 'never side by side');
  gate.resolve();
  await Promise.all([lint, affected]);
  assert.deepEqual(events, ['lint start', 'lint end', 'affected']);
}));

test('a check of files that have changed since it started is stopped with its process group', { timeout: 20_000, skip: process.platform === 'win32'  }, () => withTemp(async dir => {
  const stale = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  const ended = new Promise<NodeJS.Signals | null>(resolve => stale.once('exit', (_code, signal) => resolve(signal)));
  const pid = stale.pid ?? 0;
  const holder: Holder = { pid, group: pid, kind: 'affected', tree: 'old', started: 1 };
  fs.writeFileSync(path.join(dir, 'lock'), JSON.stringify(holder));
  const runs: string[] = [], printed: string[] = [];
  assert.equal(await guarded(guardOn(dir, { now: 'new' }, { runs, print: printer(printed) })), 0);
  assert.equal(await ended, 'SIGTERM', 'the stale run was told to stop');
  assert.equal(alive(pid), false);
  assert.deepEqual(runs, ['new'], 'and the current files were checked');
  assert.ok(printed.some(line => line.startsWith('Stopping the check of an earlier state')));
}));

test('a waiting check looks again for edits and stops the run it waits for once the files change', { timeout: 20_000, skip: process.platform === 'win32'  }, () => withTemp(async dir => {
  const stale = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  const ended = new Promise<void>(resolve => stale.once('exit', () => resolve()));
  const pid = stale.pid ?? 0, tree = { now: 't1' }, printed: string[] = [];
  fs.writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid, group: pid, kind: 'quick', tree: 't1', started: 1 } satisfies Holder));
  const waiting = guarded(guardOn(dir, tree, { lookMs: 20, print: printer(printed) }));
  await until(() => printed.some(line => line.startsWith('Waiting for the same check')));
  tree.now = 't2';
  await ended;
  assert.equal(await waiting, 0);
}));

test('a lock left by a process that is gone is freed, and no result is kept for files that changed during the run', { timeout: 20_000 }, () => withTemp(async dir => {
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }), pid = Number(gone.stdout);
  fs.writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid, group: 0, kind: 'quick', tree: 't1', started: 1 } satisfies Holder));
  const tree = { now: 't1' }, runs: string[] = [], printed: string[] = [];
  await guarded(guardOn(dir, tree, { runs, print: printer(printed), start: async (at, started) => { runs.push(at); started(0); tree.now = 't2'; return { code: 0, output: '' }; } }));
  assert.deepEqual(runs, ['t1'], 'it ran despite the old lock');
  assert.ok(printed.some(line => line.includes('files changed while this check ran')));
  assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('result-')), 'nothing to reuse');
  assert.ok(!fs.existsSync(path.join(dir, 'lock')), 'and the lock is free');
}));
