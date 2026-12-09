// A packaging child that dies by a signal, cannot run, or exits without a status is a failure named as one, never an
// empty success whose output is then parsed (the runtime closure's "invalid JSON at line 1, column 1").
// Run from the repository root: node --test tests/pipeline/package_child_failures.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { childFailure } from '../../pipeline/package_builder_deploy.ts';

test('a killed, unrunnable or statusless child is a failure that says why', () => {
  const ok = { status: 0, signal: null, stderr: '' };
  assert.equal(childFailure(ok, 'the closure'), null);
  assert.match(childFailure({ ...ok, status: null, signal: 'SIGKILL', stderr: 'partial' }, 'the closure') ?? '', /the closure was killed by SIGKILL: partial/);
  const buffer = Object.assign(new Error('spawnSync node ENOBUFS'), { code: 'ENOBUFS' });
  assert.match(childFailure({ ...ok, status: null, error: buffer }, 'the closure') ?? '', /could not finish \(ENOBUFS: spawnSync node ENOBUFS\) \(nothing on stderr\)/);
  assert.match(childFailure({ ...ok, status: null }, 'the closure') ?? '', /ended without an exit status/);
  assert.match(childFailure({ ...ok, status: 2, stderr: 'boom' }, 'the closure') ?? '', /exited with status 2: boom/);
});

// The callers, through the packaging spawn seam: each refuses a killed, failed or silent child before reading it.
type Spawned = { status: number | null; signal?: NodeJS.Signals | null; error?: Error; stdout?: string; stderr?: string };
const played = (r: Spawned) => ({ pid: 0, output: [], stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status, signal: r.signal ?? null, ...(r.error ? { error: r.error } : {}) });

test('the runtime closure refuses a killed, unrunnable or silent child, and reads a clean one', async () => {
  const pkg = await import('../../pipeline/package_builder_deploy.ts');
  const original = pkg.packagingHooks.spawn;
  const closure = (r: Spawned) => {
    pkg.packagingHooks.spawn = (file, args, options) => args.includes(pkg.RUNTIME_CLOSURE) ? played(r) : original(file, args, options);
    try { return pkg.runtimeClosure(pkg.packagerConfig.ROOT); } finally { pkg.packagingHooks.spawn = original; }
  };
  assert.throws(() => closure({ status: null, signal: 'SIGKILL', stderr: 'closure killed' }), /runtime closure failed: the Builder runtime closure was killed by SIGKILL: closure killed/);
  assert.throws(() => closure({ status: 0, stdout: '  ' }), /exited 0 and printed nothing/);
  assert.deepEqual(closure({ status: 0, stdout: '{"files":[]}' }), { files: [] });
});

test('a killed TypeScript probe is no missing dependency: nothing is installed and the probe says why', async () => {
  const pkg = await import('../../pipeline/package_builder_deploy.ts');
  const original = pkg.packagingHooks.spawn;
  const spawned: string[] = [];
  pkg.packagingHooks.spawn = (file, args, options) => {
    spawned.push(String(args[0] ?? file));
    return args[0] === '-e' ? played({ status: null, signal: 'SIGKILL', stderr: 'probe killed' }) : original(file, args, options);
  };
  try {
    assert.throws(() => pkg.runtimeClosure(pkg.packagerConfig.ROOT), /dependency probe failed: the TypeScript probe was killed by SIGKILL: probe killed/);
  } finally { pkg.packagingHooks.spawn = original; }
  assert.deepEqual(spawned, ['-e'], 'no install was attempted');
});
