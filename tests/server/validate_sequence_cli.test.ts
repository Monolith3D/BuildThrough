// scripts/validate_sequence_doc.ts as the guide check-in calls it. Exit 0: the guide is fine. 1: `problems` says what is wrong. 2: it could not tell.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
function check(input: string, args = ['-']): { status: number | null; answer: { ok?: boolean; problems?: string[]; error?: string } } {
  const run = spawnSync(process.execPath, ['scripts/validate_sequence_doc.ts', ...args], { cwd: ROOT, input, encoding: 'utf8' });
  return { status: run.status, answer: run.stdout ? JSON.parse(run.stdout) as never : {} };
}
const doc = (more = {}): string => JSON.stringify({ version: 2, _rev: 0, format: 'monolith-sequence-doc-v2', dataset: '', seq: { steps: [], groups: [], timelineVersion: 1, stageOrder: [], stageTimelines: {} }, ...more });

test('a good guide, a wrong one and one that cannot be read', () => {
  assert.deepEqual(check(doc()), { status: 0, answer: { ok: true, problems: [] } });
  assert.deepEqual(check(doc({ _rev: -1 })), { status: 1, answer: { ok: true, problems: ['sequence doc _rev must be a non-negative integer'] } });
  const broken = check('{');
  assert.equal(broken.status, 2);
  assert.equal(broken.answer.ok, false);
  assert.equal(check('', []).status, 2);
});
