import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { appModuleUrl } from '../../server/builder_contexts.ts';

test('the shared focus resolver loads with the compiler under an app reload tag', async () => {
  const file = path.resolve(import.meta.dirname, '../../server/joins/compile.ts');
  const compiler = await import(appModuleUrl(file, 'camera-compiler-probe')) as Record<string, unknown>;
  assert.equal(typeof compiler.compileGraph, 'function');
});
