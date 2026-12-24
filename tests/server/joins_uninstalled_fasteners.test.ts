import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
const root = process.cwd();
type Json = Record<string, unknown>;
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
function design(dataset: string, bodies: Record<string, Box>, connections: Connection[] = []): Project {
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds),
    fastener: id.startsWith('screw') ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    evaluator: null, factsHash: dataset, contentHash: dataset, deflectionFile: '', background: new Set() } as unknown as Project;
}
const connection = (screws = ['screw']): Connection => ({ id: 'joint', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
  ...screws.map(occId => ({ occId, role: 'fastener' as const })), { occId: 'body', role: 'clamped' }, { occId: 'receiver', role: 'threaded-into' },
] });
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}

for (const mode of ['absent', 'one held', 'one tight', 'both held', 'both tight', 'implicit rest', 'direct connection'] as const) test(`mechanism cargo before fastening: ${mode}`, () => {
  const screws = ['screw1', 'screw2'];
  const c = connection(screws);
  if (mode === 'direct connection') c.members = c.members.filter(m => !screws.includes(m.occId));
  const p = design(`uninstalled-${mode}`, { body: box([-5, -5, 0], [5, 5, 3]), receiver: box([-10, -10, -5], [10, 10, 0]), screw1: box([-3, -1, -3], [-1, 1, 5]), screw2: box([1, -1, -3], [3, 1, 5]) }, [c]);
  const early = mode.startsWith('one') ? ['screw1'] : mode.startsWith('both') ? screws : [];
  const later = mode === 'implicit rest' ? [] : screws.filter(q => !early.includes(q));
  const joins: Json[] = [
    { id: 'body', base: { result: 'rest' }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], rests: { face: 'BOTTOM', reason: 'The receiver rests on the bench.' } },
    ...(early.length ? [{ id: 'early', base: { result: 'body' }, inputs: [{ part: { occ: early }, ...(mode.endsWith('held') ? { held: true } : {}), how: { kind: mode.endsWith('held') ? 'place' : 'screw', dir: '+z', distance: 10 } }] }] : []),
    { id: 'move', verb: 'actuate', base: { result: early.length ? 'early' : 'body' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+x', distance: 2 } },
    { id: 'return', verb: 'actuate', base: { result: 'move' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '-x', distance: 2 } },
    ...(later.length ? [{ id: 'later', base: { result: 'return' }, inputs: [{ part: { occ: later }, how: { kind: 'screw', dir: '+z', distance: 10 } }] }] : []),
    ...(mode.endsWith('held') ? [{ id: 'tighten', verb: 'retighten', base: { result: later.length ? 'later' : 'return' }, parts: [{ occ: early }], distance: 10 }] : []),
  ];
  const sm = buildModel(p, graph(p.dataset, joins)).samples[0];
  assert.ok(sm);
  const blocked = sm.problems.some(x => x.code === 'PARTIAL_MOVER' && x.join === 'move');
  if (['one tight', 'both tight', 'implicit rest', 'direct connection'].includes(mode)) assert.equal(blocked, true, 'an installed tight or implicit-rest fastener, and direct rigid connections, still lock the mechanism');
  else {
    assert.deepEqual(sm.problems.filter(x => !x.warning), []);
    assert.deepEqual(sm.operations.get('move')?.flatMap(o => o.movers), ['body']);
  }
});
