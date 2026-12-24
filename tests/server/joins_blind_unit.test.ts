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
for (const scenario of ['part', 'unit', 'same join', 'unmarked', 'unrelated', 'thread receiver'] as const) test(`blind installation: ${scenario}`, () => {
  const con: Connection = { id: 'mount', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw', role: 'fastener' },
    { occId: 'frame', role: scenario === 'thread receiver' ? 'clamped' : 'threaded-into' },
    { occId: 'hanger', role: scenario === 'thread receiver' ? 'threaded-into' : 'clamped' },
  ] };
  const p = design(`blind-${scenario}`, { frame: box([-10,-10,-10],[10,10,0]), hanger: box([-5,-5,0],[5,5,2]), cargo: box([10,0,0],[15,5,5]), other: box([30,0,0],[40,10,5]), screw: box([-1,-1,-5],[1,1,3]) }, [con]);
  const direct = scenario === 'part' || scenario === 'thread receiver';
  const screw = { part: { occ: ['screw'] }, how: { kind: 'screw', dir: '+z', distance: 20 } };
  const arriving = { ...(direct ? { part: { occ: ['hanger'] } } : { result: 'bench' }), ...(scenario === 'unmarked' ? {} : { blind: true }), how: { kind: 'place', dir: '+y', distance: 20 } };
  const joins: Json[] = direct ? [] : [{ id: 'bench', base: { part: { occ: ['hanger'] } }, inputs: [{ part: { occ: ['cargo'] }, how: { kind: 'place', dir: '+y', distance: 10 } }] }];
  if (scenario === 'same join') joins.push({ id: 'hang', base: { result: 'rest' }, inputs: [screw, arriving] });
  else {
    joins.push({ id: 'heads', base: { result: 'rest' }, inputs: [screw] });
    joins.push({ id: 'hang', base: scenario === 'unrelated' ? { part: { occ: ['other'] } } : { result: 'heads' }, inputs: [arriving] });
    if (scenario === 'unrelated') joins.push({ id: 'finish', base: { result: 'heads' }, inputs: [{ result: 'hang', how: { kind: 'place', dir: '+y', distance: 30 } }] });
  }
  const g = graph(p.dataset, joins), model = buildModel(p,g), sm = model.samples[0];assert.ok(sm);
  const errors = [...model.problems,...sm.problems].filter(p=>!p.warning);
  const refused = scenario === 'unmarked' || scenario === 'unrelated' || scenario === 'thread receiver';
  assert.deepEqual(errors.filter(p=>p.code!=='CONNECTION_ORDER'),[]);
  if (refused) {
    assert.ok(errors.some(p=>p.code==='CONNECTION_ORDER'), 'A blind arrival must not waive an unrelated receiver, missing thread or unmarked unit');
    return;
  }
  assert.deepEqual(errors,[]);
  assert.ok(sm.nodes.get('hang')?.instances.some(i=>i.arrivals.some(a=>a.blind&&a.occ.includes('hanger'))),'The resolved part or unit arrival retains its authored blind declaration');
  assert.deepEqual(compileGraph(model).errors,[]);
});
