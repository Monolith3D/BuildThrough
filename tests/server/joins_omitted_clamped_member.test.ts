import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-omitted-clamped-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
function design(omitted: string[]): Project {
  const bodies: Record<string, Box> = { frame: box([-10, -10, -10], [10, 10, 0]), helper: box([-4, -4, 0], [4, 4, 2]), panel: box([-8, -8, 2], [8, 8, 3]), screw: box([-1, -1, -5], [1, 1, 4]) };
  const connections: Connection[] = [{ id: 'mount', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw', role: 'fastener' }, { occId: 'frame', role: 'threaded-into' }, { occId: 'helper', role: 'clamped' }, { occId: 'panel', role: 'clamped' },
  ] }];
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds),
    fastener: id === 'screw' ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'omitted', stored: true, seat: id => occ.get(id) };
  return { dataset: `omitted-${omitted.length}`, projectId: 'omitted', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    evaluator: null, factsHash: 'omitted', contentHash: 'omitted', deflectionFile: '', background: new Set(omitted) } as unknown as Project;
}
function graph(dataset: string, helperLater: boolean): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  const joins: Record<string, unknown>[] = [{ id: 'panel', base: { result: 'rest' }, inputs: [{ part: { occ: ['panel'] }, how: { kind: 'place', dir: '+z', distance: 20 } }, { part: { occ: ['screw'] }, how: { kind: 'screw', dir: '+z', distance: 20 } }] }];
  if (helperLater) joins.push({ id: 'helper', base: { result: 'panel' }, inputs: [{ part: { occ: ['helper'] }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: { panel: { title: 'Fit the panel' }, helper: { title: 'Fit the helper' } } };
  return g;
}
const orderProblems = (omitted: string[]): Problem[] => {
  const p = design(omitted), model = buildModel(p, graph(p.dataset, !omitted.length)), sm = model.samples[0];
  assert.ok(sm);
  return [...model.problems, ...sm.problems].filter(x => x.code === 'CONNECTION_ORDER');
};

test('a clamped member that is background is not required before the screw', () => {
  assert.deepEqual(orderProblems(['helper']), []);
});

test('a clamped member that is joined only later still refuses the screw', () => {
  const problems = orderProblems([]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]?.message ?? '', /clamps helper/);
});
