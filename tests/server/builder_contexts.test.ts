import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BuilderContext, appModuleUrl } from '../../server/builder_contexts.ts';

test('the shared focus resolver loads with the compiler under an app reload tag', async () => {
  const file = path.resolve(import.meta.dirname, '../../server/joins/compile.ts');
  const compiler = await import(appModuleUrl(file, 'camera-compiler-probe'));
  assert.equal(typeof compiler.compileGraph, 'function');
});

test('concurrent BuilderContext loads serialize globalThis.location and restore it cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ctx-race-'));
  const scope = globalThis as unknown as { location?: unknown };
  const hadLocation = Object.prototype.hasOwnProperty.call(scope, 'location');
  const originalLocation = scope.location;
  const sentinel = { pathname: '/outer-caller', search: '?keep=1' };
  scope.location = sentinel;
  try {
    fs.writeFileSync(path.join(root, 'mod_a.mjs'), [
      'export const before = globalThis.location?.pathname;',
      'await new Promise(resolve => setTimeout(resolve, 25));',
      'export const after = globalThis.location?.pathname;',
    ].join('\n'));
    fs.writeFileSync(path.join(root, 'mod_b.mjs'), [
      'export const before = globalThis.location?.pathname;',
      'await new Promise(resolve => setTimeout(resolve, 25));',
      'export const after = globalThis.location?.pathname;',
    ].join('\n'));

    const ctxA = new BuilderContext({
      name: 'race-a',
      root,
      loadLocation: { pathname: '/build-a', search: '?a=1' },
      callLocation: { pathname: '/call-a', search: '' },
      entries: ['mod_a.mjs'],
    });
    const ctxB = new BuilderContext({
      name: 'race-b',
      root,
      loadLocation: { pathname: '/build-b', search: '?b=2' },
      callLocation: { pathname: '/call-b', search: '' },
      entries: ['mod_b.mjs'],
    });

    await Promise.all([ctxA.ready(), ctxB.ready()]);
    const modA = ctxA.module<{ before: string; after: string }>('mod_a.mjs');
    const modB = ctxB.module<{ before: string; after: string }>('mod_b.mjs');
    assert.equal(modA.before, '/build-a');
    assert.equal(modA.after, '/build-a');
    assert.equal(modB.before, '/build-b');
    assert.equal(modB.after, '/build-b');
    assert.equal(scope.location, sentinel, 'outer globalThis.location is restored');

    // Concurrent refresh() calls on a stale context share one reload cleanly.
    const modAPath = path.join(root, 'mod_a.mjs');
    fs.writeFileSync(modAPath, 'export const version = 2;\n');
    const [r1, r2] = await Promise.all([ctxA.refresh(), ctxA.refresh()]);
    assert.equal(Number(r1) + Number(r2), 1, 'only one reload runs for concurrent refresh() calls');
    assert.equal(ctxA.module<{ version: number }>('mod_a.mjs').version, 2);

    ctxA.close();
    ctxB.close();
  } finally {
    if (hadLocation) scope.location = originalLocation;
    else delete scope.location;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
