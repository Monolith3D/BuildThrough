// scripts/validate_sequence_doc.ts as the guide check-in calls it. Exit 0: the guide is fine. 1: `problems` says what is wrong. 2: it could not tell.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Guide } from '../../core/guide.ts';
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-check-'));
after(() => { fs.rmSync(root, { recursive: true, force: true }); });
const write = (file: string, doc: unknown): string => { const at = path.join(root, file); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, JSON.stringify(doc)); return at; };

test('the guide of a project folder is played in every build of the project, and a file outside one cannot be judged', () => {
  const at = (mm: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, mm / 10, 0, 0, 0, 1], kinds = ['A', 'B'], parts = [{ occId: 'plate', geomId: 'plate', z: -5 }, { occId: 'ring', geomId: 'ring', z: 0 }, ...kinds.map(kind => ({ occId: 'cap' + kind, geomId: 'cap', z: 1 }))];
  write('machine/project.json', { format: 'builder-project-v1', id: 'machine', registry: { project: 'machine', projectLabel: 'Machine', label: 'Machine', seq: 'machine', instanced: true }, settings: {} });
  write('machine/model/manifest.json', { all: { parts: parts.map(({ occId, geomId, z }) => ({ occId, geomId, name: occId, comp: occId, path: `Tree:1+${occId}:1`, m: at(z) })) } });
  write('machine/model/derived/bbox_index.json', { geometries: { plate: { bounds: [[-40, -40, 0], [40, 40, 5]] }, ring: { bounds: [[-4, -4, 0], [4, 4, 1]] }, cap: { bounds: [[-3, -3, 0], [3, 3, 5]] } } });
  write('machine/model/decision_matrix.json', { version: 1, sections: [{ id: 's', label: 'S' }], axes: [{ id: 'mode', values: kinds.map(code => ({ code })) }], rows: kinds.map(mode => ({ id: mode, section: 's', kind: 'part', occurrences: ['cap' + mode], cells: { mode: { [mode]: 'need' } } })) });
  const guide = (order?: number[]): Guide => ({ ...NO_GUIDE, rev: 1, parts: parts.map(({ occId }) => 'occ|' + occId), lists: [[0], [0, -3], [1, -2], [1], [1, -1], [3]], stages: [{ id: 's', label: 'S' }], pages: [
    { id: 'plate', stage: 0, title: 'Place the plate', ms: 500, lead: 0, shows: 0, moving: 0, lay: [{ of: 0, at: [0, 0, 30] }], moves: [{ of: 0, start: 0, ms: 500, from: [0, 0, 30], to: [0, 0, 0] }] },
    { id: 'cap', stage: 0, title: 'Fit the cap', ms: 500, lead: 0, shows: 1, moving: 2, lay: [{ of: 2, at: [0, 0, 30] }], moves: [{ of: 2, start: 0, ms: 500, from: [0, 0, 30], to: [0, 0, 0] }], ...(order ? { order } : {}) },
  ] }), judged = (order?: number[]) => { const { status, answer } = check('', [write('machine/guide/sequence.json', guide(order))]); return [status, answer.ok, (answer.problems ?? []).map(problem => /^\S+ on \S+ "[^"]+" in \d+ of \d+ builds, such as \S+:/.exec(problem)?.[0] ?? problem)]; };
  assert.deepEqual([judged(), judged([4, 5])], [[0, true, []], [1, true, ['GOES_IN_TOGETHER on cap "Fit the cap" in 1 of 2 builds, such as A:']]]);
  const loose = check('', [write('loose.json', guide())]);
  assert.deepEqual([loose.status, loose.answer.ok], [2, false]);
});
