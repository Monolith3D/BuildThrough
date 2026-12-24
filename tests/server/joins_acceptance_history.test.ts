import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readReceipts } from '../../server/joins/history.ts';
import { commitGraph, storePaths } from '../../server/joins/store.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-history-'));
process.env['JOINS_STORE_DIR'] = root;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('every write adds its own line to the history without reading the lines before it', () => {
  const record = { physical: { accepted: [{ code: 'SWEEP_COLLISION', join: 'fit', identity: 'one', accepted: { reason: 'The snap bends.' } }] } }, file = storePaths('writes').history;
  for (let i = 0, rev = 0; i < 20; i++) {
    const reads = test.mock.method(fs, 'readSync', fs.readSync);
    try {
      rev = commitGraph('writes', rev, graph => graph, record).rev;
      if (i > 1) assert.equal(reads.mock.calls.filter(call => (call.arguments as readonly unknown[])[3] === 64 * 1024).length, 0);
    } finally { reads.mock.restore(); }
  }
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as typeof record);
  assert.equal(lines.length, 20);
  for (const line of lines) assert.deepEqual(line.physical.accepted, record.physical.accepted, 'the accepted findings stay in the line');
});

test('a write after an interrupted line closes that line off, so it never counts as one', () => {
  const file = storePaths('partial').history;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ rev: 40, reason: 'cut off' }));
  commitGraph('partial', 0, graph => graph, { reason: 'the next write' });
  assert.deepEqual(readReceipts(file).map(line => [line.malformed, line.receipt?.reason ?? null]), [[true, null], [false, 'the next write']]);
});
