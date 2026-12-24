import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

function fixture() {
  const parts: { id: string; name: string; at: Vec3; size: Vec3 }[] = [
    { id: 'frame', name: 'Frame', at: [0, 100, 0], size: [100, 10, 10] },
    { id: 'plate', name: 'Plate', at: [0, 0, 0], size: [20, 20, 2] },
    { id: 'nut', name: 'Nut', at: [0, 0, 6], size: [4, 4, 2] },
  ];
  const occ = new Map<string, Occurrence>(parts.map((p): [string, Occurrence] => {
    const half = p.size.map(x => x / 2) as Vec3;
    const box = { min: p.at.map((x, i) => x - (half[i] ?? 0)) as Vec3, max: p.at.map((x, i) => x + (half[i] ?? 0)) as Vec3 };
    return [p.id, { key: 'occ|' + p.id, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [],
      world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box, local: { min: half.map(x => -x) as Vec3, max: half }, center: p.at, fastener: null, deflection: null }];
  }));
  const samples: Sample[] = ['on', 'off'].map(addon => {
    const ids = new Set([...occ.keys()].filter(id => id !== 'nut' || addon === 'on'));
    return { key: addon, params: { addon }, family: addon, label: addon, code: addon, evaluation: 'addon=' + addon, occIds: ids, seatsHash: addon, stored: true, seat: id => ids.has(id) ? occ.get(id) : undefined };
  });
  const project = { dataset: 'optional-inventory', projectId: 'optional-inventory', root: process.cwd(), occ, samples, checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(),
    space: { axes: [{ id: 'addon', values: ['on', 'off'] }], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'optional', chapter: 'Prepare', base: { part: { name: 'Plate' } }, inputs: [{ part: { name: 'Nut' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'optional', how: { kind: 'place', dir: '+y', distance: 30 } }] },
  ].map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { optional: { title: 'Fit the nut' }, fit: { title: 'Install the plate unit' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  return { model, graph };
}

test('an optional join adds no instruction when no part arrives in that build', () => {
  const { graph, model } = fixture();
  const off = model.samples.find(s => s.sample.key === 'off');
  assert.ok(off);
  assert.ok(off.nodes.get('optional')?.instances.every(i => !i.arrivals.length));
  assert.equal(off.states.get('js_optional')?.active, false);
  assert.deepEqual(checkInvariants(model, graph).violations.filter(v => v.code === 'STEP_MISSING' && v.join === 'optional' && v.sample === 'off'), []);
});

test('the optional join still needs an instruction where its part arrives', () => {
  const { graph, model } = fixture();
  model.steps = model.steps.filter(s => s.join !== 'optional');
  assert.ok(checkInvariants(model, graph).violations.some(v => v.code === 'STEP_MISSING' && v.join === 'optional' && v.sample === 'on'));
});

test('a join whose inputs arrive in no build is still held to its instruction', () => {
  const { graph, model } = fixture();
  for (const sm of model.samples) for (const inst of sm.nodes.get('optional')?.instances ?? []) inst.arrivals = [];
  model.steps = model.steps.filter(s => s.join !== 'optional');
  assert.ok(checkInvariants(model, graph).violations.some(v => v.code === 'STEP_MISSING' && v.join === 'optional'));
});
