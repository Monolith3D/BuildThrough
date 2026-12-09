import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { acceptanceHistoryDigest, acceptanceWitnesses } from '../../server/joins/acceptance_history.ts';
import type { PhysicalIssue } from '../../server/joins/geometry.ts';
import { commitGraph, physicalAcceptanceEvidence, storePaths } from '../../server/joins/store.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-history-'));
process.env['JOINS_STORE_DIR'] = root;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const evidence: PhysicalIssue = { code: 'SWEEP_COLLISION', join: 'fit', sample: 'small', identity: 'old',
  proofIdentity: 'whole-route', operationIdentity: 'own-motion', motionKeys: ['fit:0'], message: 'synthetic contact',
  parts: ['plate', 'frame'], operation: 'fit', phase: 'seat', at: 0.5 };
const row = (e: unknown = evidence) => ({ physical: { accepted: [{ acceptanceEvidence: e }] } });
const digest = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('ordinary commits store one identical witness and extend the index without rereading history', () => {
  const file = storePaths('writes').history;
  let rev = 0;
  const original = structuredClone(row());
  for (let i = 0; i < 100; i++) {
    const reads = test.mock.method(fs, 'readSync', fs.readSync);
    try {
      rev = commitGraph('writes', rev, graph => graph, original).rev;
      assert.deepEqual(physicalAcceptanceEvidence('writes'), [evidence]);
      if (i > 1) assert.equal(reads.mock.calls.filter(call => (call.arguments as readonly unknown[])[3] === 64 * 1024).length, 0, 'normal appends reuse the derived index');
      assert.equal(acceptanceHistoryDigest(file), digest(file));
    } finally { reads.mock.restore(); }
  }
  assert.deepEqual(original, row(), 'deduplication never mutates the preflight record');
  const callerWitness = original.physical.accepted[0]?.acceptanceEvidence;
  assert.ok(callerWitness && typeof callerWitness === 'object');
  Object.assign(callerWitness, { message: 'mutated caller value' });
  assert.deepEqual(physicalAcceptanceEvidence('writes'), [evidence], 'cached authority is detached from caller-owned objects');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split('"acceptanceEvidence"').length - 1, 1);
  assert.equal(text.trim().split('\n').length, 100, 'every commit still has its audit line');
});

test('replacement, same-size rewrite, truncation, deletion and malformed rows invalidate cached evidence', () => {
  const file = path.join(root, 'replacement.jsonl');
  fs.writeFileSync(file, JSON.stringify(row()) + '\n');
  assert.deepEqual(acceptanceWitnesses(file), [evidence]);
  const next = { ...evidence, identity: 'new' };
  fs.writeFileSync(file, JSON.stringify(row(next)) + '\n');
  assert.deepEqual(acceptanceWitnesses(file), [next]);
  const replacement = file + '.new';
  fs.writeFileSync(replacement, JSON.stringify(row()) + '\n');
  fs.renameSync(replacement, file);
  assert.deepEqual(acceptanceWitnesses(file), [evidence]);
  fs.truncateSync(file, 5);
  assert.deepEqual(acceptanceWitnesses(file), []);
  fs.writeFileSync(file, ['not json', JSON.stringify(row({ ...evidence, motionKeys: [0] })),
    JSON.stringify({ physical: { accepted: {} } }), JSON.stringify(row({ ...evidence, operationIdentity: null }))].join('\n') + '\n');
  assert.deepEqual(acceptanceWitnesses(file), []);
  assert.equal(acceptanceHistoryDigest(file), digest(file), 'malformed bytes still affect freshness');
  fs.rmSync(file);
  assert.deepEqual(acceptanceWitnesses(file), []);
  assert.equal(acceptanceHistoryDigest(file), 'missing');
});

test('an incomplete tail cannot become evidence when a later commit appends', () => {
  const file = storePaths('partial').history;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(row()));
  assert.deepEqual(acceptanceWitnesses(file), []);
  commitGraph('partial', 0, graph => graph, {});
  // Force a fresh read of the exact file in a separate process.
  const module = new URL('../../server/joins/acceptance_history.ts', import.meta.url).href;
  const script = `import {acceptanceWitnesses} from ${JSON.stringify(module)}; console.log(JSON.stringify(acceptanceWitnesses(process.argv[1])));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, file], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), []);
});

test('a fresh process reads a large history in fixed-size chunks without readFileSync', () => {
  const file = path.join(root, 'large.jsonl');
  const fd = fs.openSync(file, 'w');
  try {
    const padding = JSON.stringify({ description: 'x'.repeat(4096) }) + '\r\n';
    for (let i = 0; i < 4096; i++) fs.writeSync(fd, padding);
    fs.writeSync(fd, JSON.stringify(row()) + '\n');
    fs.writeSync(fd, JSON.stringify(row({ ...evidence, identity: 'second', message: 'contact \u2603' })) + '\n');
  } finally { fs.closeSync(fd); }
  const module = new URL('../../server/joins/acceptance_history.ts', import.meta.url).href;
  const script = `import fs from 'node:fs';
    const {acceptanceWitnesses,acceptanceHistoryDigest}=await import(${JSON.stringify(module)});
    fs.readFileSync=()=>{throw new Error('whole-history read refused')};
    const original=fs.readSync; fs.readSync=(fd,buffer,offset,length,position)=>{
      if(length>65536)throw new Error('unbounded read'); return original(fd,buffer,offset,length,position);
    };
    console.log(JSON.stringify({evidence:acceptanceWitnesses(process.argv[1]),digest:acceptanceHistoryDigest(process.argv[1])}));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, file], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const result: unknown = JSON.parse(child.stdout);
  assert.deepEqual(result, { evidence: [evidence, { ...evidence, identity: 'second', message: 'contact \u2603' }], digest: digest(file) });
});
