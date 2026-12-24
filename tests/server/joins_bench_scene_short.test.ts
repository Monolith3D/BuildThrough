// A move in a scene on the bench leaves construction's mechanism records as it found them (R478-B1). A part fitted short
// keeps its offset from its seat in a record the shared actuate path updates. A borrowed move restored the poses but not
// that record, so the later installation of the fitted unit read a short offset its own construction never had, met
// MIXED_POSE and emitted no operations. The scene now carries its own copy of the records through its chain of moves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
type Json = Record<string, unknown>;
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
function design(dataset: string, bodies: Record<string, Box>): Project {
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds), fastener: null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root: process.cwd(), occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map([...occ.keys()].map(id => [id, []])),
    evaluator: null, factsHash: dataset, contentHash: dataset, deflectionFile: '', background: new Set() } as unknown as Project;
}
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}
const bodies = { receiver: box([-20, -20, -5], [20, 20, 0]), body: box([-2, -2, 0], [2, 2, 10]), fixture: box([-30, -30, -15], [30, 30, -5]) };
const fit = { id: 'fit', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['body'] }, short: 5, how: { kind: 'place', dir: '+z', distance: 20 } }] };
const look = { id: 'look', verb: 'inspect', parts: [{ occ: ['receiver', 'body'] }], walk: { after: 'fit' } };
const move = { id: 'move', verb: 'actuate', base: { result: 'look' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+x', distance: 10 }, returns: false };
const install = { id: 'install', base: { part: { occ: ['fixture'] } }, inputs: [{ result: 'fit', how: { kind: 'place', dir: '+z', distance: 30 } }], walk: { after: 'move' } };

function installed(joins: Json[], label: string) {
  const p = design('bench-short-' + label, bodies);
  const sm = buildModel(p, graph(p.dataset, joins)).samples[0];
  assert.ok(sm);
  const ops = sm.operations.get('install') ?? [];
  return { problems: sm.problems.filter(x => !x.warning && x.join === 'install'), ops: ops.map(o => [o.movers, o.start.offset, o.end.offset]) };
}

test('a borrowed move of a part fitted short leaves its later installation as it is without the move', () => {
  const control = installed([fit, look, { ...install, walk: { after: 'look' } }], 'control');
  assert.deepEqual(control.problems, [], 'the installation is sound without the move');
  assert.ok(control.ops.length >= 1, 'and it plays its operations');
  const moved = installed([fit, look, move, install], 'moved');
  assert.deepEqual(moved.problems, [], 'the borrowed move adds no MIXED_POSE to the installation');
  assert.deepEqual(moved.ops, control.ops, 'and the installation plays exactly what it plays without it');
});

test('a borrowed move reads the earlier joins of its own build', () => {
  const p = design('bench-builds', { body: box([0, 0, 0], [10, 10, 10]), cap: box([0, 0, 11], [10, 10, 12]), cover: box([0, 0, 12], [10, 10, 20]) }), covered = p.samples[0];
  assert.ok(covered);
  const open: Sample = { ...covered, key: 'two', label: 'two', code: 'two', evaluation: 'two', seatsHash: 'two', occIds: new Set(['body', 'cap']) };
  const g = graph(p.dataset, [
    { id: 'fit', base: { part: { occ: ['body', 'cover'] } }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'scene', verb: 'inspect', parts: [{ occ: ['body', 'cap'] }], walk: { after: 'fit' } },
    { id: 'slide', verb: 'actuate', base: { result: 'scene' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+x', distance: 10 }, returns: false },
  ]);
  for (const samples of [[open, covered], [covered, open]]) {
    const left = (sample: Sample): string[] => buildModel(p, g, samples).samples.find(sm => sm.sample === sample)?.problems.filter(x => x.code === 'PARTIAL_MOVER').map(x => x.join ?? '') ?? [];
    assert.deepEqual(left(open), ['slide'], 'the cap was joined onto the body it leaves');
    assert.deepEqual(left(covered), [], 'the cap was joined onto the cover');
  }
});
