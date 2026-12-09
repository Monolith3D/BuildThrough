import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { FlattenWorker } from '../../server/joins/solidcraft.ts';

const python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'];
const scripts = path.resolve(import.meta.dirname, '../../scripts');
function bytecode(): string[] {
  const cache = path.join(scripts, '__pycache__');
  return fs.existsSync(cache) ? fs.readdirSync(cache).filter(file => file.endsWith('.pyc')).sort() : [];
}

test('the default native joins worker completes a request without adding repository bytecode', {
  skip: !python || !fs.existsSync(python) ? 'requires a configured local OpenCascade Python' : false,
  timeout: 30000,
}, async () => {
  const before = bytecode();
  assert.deepEqual(before.filter(file => file.startsWith('joins_')), [],
    'clean_repository_transients.ts must remove stale joins bytecode before this regression runs');
  const worker = new FlattenWorker();
  try {
    // Missing source is a normal protocol refusal, after native imports have completed.
    const answer = await worker.request({}, 20000);
    assert.equal(answer['ok'], false);
    assert.match(String(answer['error']), /source/);
    assert.deepEqual(bytecode(), before, 'native imports must not add forbidden repository transients');
  } finally { worker.kill(); }
});
