import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

function fixture(held: unknown = 'threaded', receiverPresent = true) {
  const parts: { id: string; name: string; at: Vec3; size: Vec3 }[] = [
    { id: 'pin', name: 'Pin', at: [0, 0, 0], size: [8, 8, 8] },
    { id: 'plate', name: 'Plate', at: [0, 0, -10], size: [20, 20, 2] },
    { id: 'screw', name: 'Screw', at: [0, 0, 4], size: [3, 3, 12] },
  ];
  const occ = new Map<string, Occurrence>(parts.map((p): [string, Occurrence] => {
    const half = p.size.map(x => x / 2) as Vec3;
    const box = { min: p.at.map((x, i) => x - (half[i] ?? 0)) as Vec3, max: p.at.map((x, i) => x + (half[i] ?? 0)) as Vec3 };
    return [p.id, { key: 'occ|' + p.id, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [],
      world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box, local: { min: half.map(x => -x) as Vec3, max: half }, center: p.at, fastener: p.id === 'screw' ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null }];
  }));
  const samples: Sample[] = [{ key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) }];
  const connection = { id: 'joint', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'pin', role: 'threaded-into' }, { occId: 'plate', role: 'clamped' }] };
  const project = { dataset: 'optional-inventory', projectId: 'optional-inventory', root: process.cwd(), occ, samples, checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [connection], connectionsOf: new Map([...occ.keys()].map(id => [id, [connection]])), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  const joins = [
    { id: 'prepare', chapter: 'Prepare', base: { part: { occ: [receiverPresent ? 'pin' : 'plate'] } }, inputs: [{ part: { occ: ['screw'] }, ...(held === false ? {} : { held }), how: { kind: 'screw', distance: 15 } }] },
    { id: 'install', chapter: 'Install', base: { part: { occ: [receiverPresent ? 'plate' : 'pin'] } }, inputs: [{ result: 'prepare', how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ];
  graph.joins = joins.map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { prepare: { title: 'Thread the pin screw' }, install: { title: 'Install the pin unit' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph);
  return { model, graph };
}

test('thread preparation drives the screw before the future clamped body arrives', () => {
  const { model } = fixture();
  assert.deepEqual(model.samples.flatMap(s => s.problems).filter(p => !p.warning), []);
  const op = model.samples[0]?.operations.get('prepare')?.find(o => o.movers.includes('screw'));
  assert.ok(op);
  assert.equal(op.screw, true, 'the threaded preparation retains its axial driver motion');
  assert.equal(op.fastenerState, 'held', 'thread engagement is not yet clamping');
});

test('thread preparation still requires its threaded receiver', () => {
  const { model } = fixture('threaded', false);
  assert.ok(model.samples.flatMap(s => s.problems).some(p => p.code === 'CONNECTION_ORDER'));
});

test('ordinary screw installation still requires its clamped body', () => {
  const { model } = fixture(false);
  assert.ok(model.samples.flatMap(s => s.problems).some(p => p.code === 'CONNECTION_ORDER'));
});
