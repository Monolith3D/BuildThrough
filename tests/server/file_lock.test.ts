import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { withFileLock } from '../../server/files.ts';

const moduleUrl = pathToFileURL(path.resolve(import.meta.dirname, '../../server/files.ts')).href;
const linux = process.platform === 'linux';
const prelude = `import fs from 'node:fs'; import { withFileLock, sleepSync } from ${JSON.stringify(moduleUrl)}; const file = process.argv[1];`;

function folder(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-file-lock-')); }

test('a killed holder releases the lock and concurrent successors serialize their writes', { skip: !linux, timeout: 30000 }, async t => {
  const root = folder(), file = path.join(root, 'store.lock');
  const children: ReturnType<typeof spawn>[] = [];
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  });
  const holder = spawn(process.execPath, ['--input-type=module', '-e', prelude + `withFileLock(file, () => { fs.writeSync(1, 'held'); sleepSync(20000); });`, file]);
  children.push(holder);
  const exited = once(holder, 'exit');
  await once(holder.stdout, 'data');
  holder.kill('SIGKILL');
  await exited;
  fs.writeFileSync(path.join(root, 'count'), '0');
  const script = prelude + `withFileLock(file, () => {
    const sentinel = file + '.critical'; fs.closeSync(fs.openSync(sentinel, 'wx'));
    const count = process.argv[2]; const n = Number(fs.readFileSync(count, 'utf8')); sleepSync(40);
    fs.writeFileSync(count, String(n + 1)); fs.unlinkSync(sentinel);
  });`;
  const successors = Array.from({ length: 5 }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, path.join(root, 'count')]);
    children.push(child);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    return once(child, 'exit').then(([code, signal]) => assert.equal(code, 0, `${signal}: ${stderr}`));
  });
  await Promise.all(successors);
  assert.equal(fs.readFileSync(path.join(root, 'count'), 'utf8'), '5');
});

test('the lock stays held throughout the callback and releases after it throws', { skip: !linux }, () => {
  const root = folder(), file = path.join(root, 'store.lock');
  try {
    assert.throws(() => withFileLock(file, () => {
      const result = spawnSync('flock', ['--nonblock', file, 'true']);
      assert.equal(result.status, 1, String(result.stderr));
      throw new Error('callback failed');
    }), /callback failed/);
    assert.equal(withFileLock(file, () => 42), 42);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a wait for a lock survives its release and what stands in the file, and lets one in at a time', { skip: !linux, timeout: 30000 }, async () => {
  const root = folder(), file = path.join(root, 'cache.lock'), locks = pathToFileURL(path.resolve(import.meta.dirname, '../../server/joins/locks.ts')).href;
  try {
    fs.writeFileSync(file, 'not-a-pid');
    const script = `import fs from 'node:fs'; import { withLock } from ${JSON.stringify(locks)}; const [, file] = process.argv;
      for (let n = 0; n < 25; n++) await withLock(file, async () => { fs.closeSync(fs.openSync(file + '.critical', 'wx')); await new Promise(done => setImmediate(done)); fs.unlinkSync(file + '.critical'); }, 20000);`;
    await Promise.all(Array.from({ length: 3 }, async () => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, file]);
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      const [code] = await once(child, 'exit') as [number | null];
      assert.equal(code, 0, stderr);
    }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a missing Linux lock helper refuses without running the callback', { skip: !linux }, () => {
  const root = folder(), file = path.join(root, 'store.lock');
  const saved = process.env['PATH'];
  try {
    process.env['PATH'] = root;
    let called = false;
    assert.throws(() => withFileLock(file, () => { called = true; }), /flock/);
    assert.equal(called, false);
  } finally {
    if (saved === undefined) delete process.env['PATH']; else process.env['PATH'] = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
