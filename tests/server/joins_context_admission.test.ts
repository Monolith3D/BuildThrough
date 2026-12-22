import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { stepAdmission } from '../../server/joins/guide.ts';

// Part b exists only in build B. The view of part b borrows a shared part, which must not admit the step in build A.
function fixture() {
  const occ = new Map<string, Occurrence>(['frame', 'shared', 'a', 'b'].map((id, i) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], world: [[1, 0, 0, i * 10], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], center: [i * 10, 0, 0], box: { min: [i * 10 - 1, -1, -1], max: [i * 10 + 1, 1, 1] }, local: { min: [-1, -1, -1], max: [1, 1, 1] }, fastener: null, deflection: null }]));
  const samples: Sample[] = ['A', 'B'].map(mode => ({ key: mode, params: { mode }, family: mode, label: mode, code: mode, evaluation: mode, occIds: new Set([...occ.keys()].filter(id => mode === 'B' || id !== 'b')), seatsHash: mode, stored: true, seat: id => mode === 'B' || id !== 'b' ? occ.get(id) : undefined }));
  const project = { dataset: 'context-admission', projectId: 'context-admission', root: process.cwd(), occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), space: { axes: [{ id: 'mode', values: ['A', 'B'] }], dimensions: [] }, references: new Map(), connections: [], connectionsOf: new Map(), omitted: new Set(), contentHash: 'one', factsHash: 'one', evaluator: null } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'first', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['shared', 'a'] }] },
    { id: 'second', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['b'] }], context: { participants: [{ id: 'reference', source: { part: { occ: ['a'] } } }], reason: 'The alternate inspection' } },
    { id: 'fit', chapter: 'Build', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['shared', 'a'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ].map(raw => normalizeJoin(raw, problems)).filter(j => !!j);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { first: { title: 'Inspect the first subjects' }, second: { title: 'Inspect the alternative subject' }, fit: { title: 'Fit the pieces' } } };
  return buildModel(project, graph);
}

test('a borrowed copy cannot admit its step in another build sharing its source', () => {
  const model = fixture();
  const key = model.steps.find(s => s.join === 'second')?.key;
  assert.ok(key);
  assert.deepEqual([...stepAdmission(model).get(key) ?? []], ['B']);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.steps.find(s => s.join === 'second')?.samples, ['B']);
  const steps = (compiled.doc as unknown as { seq: { steps: { key: string; inspectionTargets?: string[] }[] } }).seq.steps;
  assert.deepEqual(steps.find(s => s.key === key)?.inspectionTargets, ['occ|b'], 'the player asks for the part the view is about');
});
