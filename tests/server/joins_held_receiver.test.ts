import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-fastener-lifecycle-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
const round = (v: readonly number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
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
const sample = (p: Project, g: Graph): SampleModel => {
  const sm = buildModel(p, g).samples[0];
  assert.ok(sm);
  assert.deepEqual(sm.problems.filter(x => !x.warning).map(x => `${x.code}: ${x.message}`), []);
  return sm;
};

for (const { local, known } of [{ local: false, known: true }, { local: true, known: true }, { local: false, known: false }]) test(`held screw ${local ? 'already in its thread' : 'awaiting its thread'} (${known ? 'declared mate' : 'unknown mate'}) keeps its displacement through a bench merge`, () => {
  const p = design(`receiver-${local}`, {
    body: box([-5, -5, 0], [5, 5, 3]), screw: box([-1, -1, -6], [1, 1, 5]),
    receiver: box([-10, -10, -10], [10, 10, -6]), housing: box([20, 20, 0], [30, 30, 5]),
  }, known ? [connection()] : []);
  const g = graph(p.dataset, [
    { id: 'put', base: { part: { occ: [local ? 'receiver' : 'body'] } }, inputs: [{ part: { occ: ['screw'] }, held: true, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'bench', base: { part: { occ: ['housing'] } }, inputs: [{ result: 'put', how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'install', base: { part: { occ: [local ? 'body' : 'receiver'] } }, inputs: [{ result: 'bench', how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'drive', verb: 'retighten', base: { result: 'install' }, parts: [{ occ: ['screw'] }], distance: 2 },
  ]);
  const sm = sample(p, g);
  const offset = (id: string) => {
    const ops = sm.operations.get(id) ?? [], screw = ops.find(o => o.movers.includes('screw'));
    assert.ok(screw);
    const body = ops.find(o => o.movers.includes(local ? 'receiver' : 'body'));
    return round(screw.end.offset.map((v,i) => v - (body?.end.offset[i] ?? 0)));
  };
  // At put the base's frame can be displaced; use the recorded part poses instead.
  const put = sm.operations.get('put')?.find(o => o.movers.includes('screw'));
  assert.ok(put);
  const bench = sm.operations.get('bench')?.find(o => o.movers.includes(local ? 'receiver' : 'body'));
  assert.ok(bench);
  assert.deepEqual(round(put.end.offset.map((v,i) => v - (bench.start.offset[i] ?? 0))), [0,0,local ? 2 : 0]);
  assert.deepEqual(offset('bench'), [0,0,local || !known ? 2 : 0]);
  assert.deepEqual(offset('install'), [0,0,2]);
});
