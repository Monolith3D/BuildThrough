import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-fastener-lifecycle-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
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
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}
for (const scenario of ['marked', 'unmarked', 'unrelated', 'missing thread'] as const) test(`carried blind head: ${scenario}`, () => {
  const con: Connection = { id: 'mount', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw', role: 'fastener' }, { occId: 'frame', role: 'threaded-into' }, { occId: 'hanger', role: 'clamped' },
  ] };
  const p = design(`carried-${scenario}`, { anchor: box([-40,-40,-40],[-30,-30,-30]), frame: box([-10,-10,-10],[10,10,0]), hanger: box([-5,-5,0],[5,5,2]), other: box([30,0,0],[40,10,5]), screw: box([-1,-1,-5],[1,1,3]) }, [con]);
  const joins: Json[] = [{ id: 'heads', base: { part: { occ: [scenario === 'missing thread' ? 'other' : 'frame'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', dir: '+z', distance: 20 } }] },
    { id: 'hang', base: { result: 'rest' }, inputs: [{ result: 'heads', ...(scenario === 'unmarked' ? {} : { blind: true }), how: { kind: 'place', dir: '+y', distance: 20 } }] }];
  if (scenario === 'unrelated') {
    // The clamped member is in another unit, absent from this actual receiving remainder.
    joins.unshift({ id: 'separate', base: { part: { occ: ['hanger'] } }, inputs: [{ part: { occ: ['other'] }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
    joins.push({ id: 'finish', base: { result: 'hang' }, inputs: [{ result: 'separate', how: { kind: 'place', dir: '+y', distance: 20 } }] });
  }
  const model = buildModel(p, graph(p.dataset, joins)), sm = model.samples[0]; assert.ok(sm);
  const errors = [...model.problems, ...sm.problems].filter(p => !p.warning);
  assert.deepEqual(errors.filter(p => p.code !== 'CONNECTION_ORDER'), []);
  if (scenario !== 'marked') {
    assert.ok(errors.some(p => p.code === 'CONNECTION_ORDER'), 'Unmarked, unrelated or missing-thread arrangements remain refused');
    return;
  }
  assert.deepEqual(errors, []);
  assert.ok(sm.nodes.get('hang')?.instances.some(i => i.arrivals.some(a => a.blind && a.occ.includes('screw'))));
  assert.deepEqual(compileGraph(model).errors, []);
});
