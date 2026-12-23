// scripts/validate_sequence_doc.ts as the guide check-in calls it. Exit 0: the guide is fine. 1: `problems` says what is wrong. 2: it could not tell.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { NO_GUIDE } from '../../server/guide_file.ts';

function check(input: string, args = ['-']): { status: number | null; answer: { ok?: boolean; problems?: string[] } } {
  const run = spawnSync(process.execPath, ['scripts/validate_sequence_doc.ts', ...args], { cwd: path.resolve(import.meta.dirname, '../..'), input, encoding: 'utf8' });
  return { status: run.status, answer: run.stdout ? JSON.parse(run.stdout) as never : {} };
}

test('a good guide, a wrong one and one that cannot be read', () => {
  assert.deepEqual(check(JSON.stringify(NO_GUIDE)), { status: 0, answer: { ok: true, problems: [] } });
  assert.deepEqual(check(JSON.stringify({ ...NO_GUIDE, pages: null })), { status: 1, answer: { ok: true, problems: ['pages must be a list'] } });
  const broken = check('{');
  assert.deepEqual([broken.status, broken.answer.ok], [2, false]);
  assert.equal(check('', []).status, 2);
});
