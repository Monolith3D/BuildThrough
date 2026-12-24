// An arrival starts outside every part it goes into. A screw whose approach is shorter than its length starts in the
// clearance bores it passes through: its travel through them touches nothing, so only where it starts can show it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import type { Catalog, GeometryEngine } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter, shiftBox } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import type { Pose } from '../../server/joins/operations.ts';
import { checkJoins, physicalIssues, proofOf, testing } from '../../server/joins/geometry.ts';
import type { StartSpec, SweepSpec } from '../../server/joins/sweep.ts';
import { answersDir } from '../../server/joins/geometry.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-start-clear-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** A square tube along z through [lo, hi]: `outer` and `hole` half widths about the z axis. */
const tube = (outer: number, hole: number, lo: number, hi: number): Box[] => [
  { min: [-outer, -outer, lo], max: [-hole, outer, hi] }, { min: [hole, -outer, lo], max: [outer, outer, hi] },
  { min: [-hole, -outer, lo], max: [hole, -hole, hi] }, { min: [-hole, hole, lo], max: [hole, outer, hi] },
];
const hull = (list: Box[]): Box => ({ min: [0, 1, 2].map(i => Math.min(...list.map(b => b.min[i] as number))) as Vec3, max: [0, 1, 2].map(i => Math.max(...list.map(b => b.max[i] as number))) as Vec3 });
// A 5 mm plate with a 3.4 mm clearance hole, a 25 mm spacer under it with the same bore, and a 32 mm screw through
// both (a 3 mm shank, its head on the plate) going in along -z. Seated, the shank touches neither bore.
const plate = tube(10, 1.7, 0, 5), spacer = tube(3, 1.7, -25, 0);
const screw: Box[] = [{ min: [-1.5, -1.5, -25], max: [1.5, 1.5, 5] }, { min: [-2.75, -2.75, 5], max: [2.75, 2.75, 7] }];
const hollow = new Map<string, Box[]>([['plate', plate], ['spacer', spacer], ['screw', screw]]);
const boxes: Record<string, Box> = { plate: hull(plate), spacer: hull(spacer), screw: hull(screw) };

function project(dataset: string): Project {
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: id === 'screw' ? { axis: [0, 0, -1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(Object.keys(boxes)), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graph(dataset: string, approach: number): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = [
    { id: 'mount', chapter: 'Mount', base: { part: { occ: ['plate'] } }, inputs: [
      { part: { occ: ['spacer'] }, how: { kind: 'place', dir: '-z', distance: 40 } },
      { part: { occ: ['screw'] }, how: { kind: 'screw', dir: 'axis', distance: approach } },
    ], rests: { face: 'LEFT', reason: 'The plate stands on its edge, clear of the screw and the spacer' } },
  ].map(join => { const n = normalizeJoin(join, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  return g;
}
const catalogOf = (p: Project): Catalog => ({ key: 'mount', solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() });
const engineOf = (p: Project): GeometryEngine => memoryEngine(catalogOf(p), new Map(), hollow);
type Arrival = { parts: string; status: string; findings: { blocker: string; phase: string; atMm: number; reason?: string }[] };
const screwOf = (r: Record<string, unknown>): Arrival => ((r['results'] as { arrivals: Arrival[] }[])[0]?.arrivals ?? []).find(a => a.parts === 'screw') as Arrival;

test('a screw whose approach is shorter than its length starts inside the bores it passes, by how much and what it needs', async () => {
  const p = project('start-short'), model = buildModel(p, graph(p.dataset, 12));
  const r = await withGeometryEngine(engineOf(p), () => checkJoins(p, model, ['mount'], ['one'], { timeoutMs: 60000 }));
  const a = screwOf(r);
  assert.equal(a.status, 'collision', JSON.stringify(a));
  assert.deepEqual(a.findings.map(f => f.blocker).sort(), ['plate', 'spacer']);
  // Its tip is 18 mm past the plate's top face where it starts: 12 mm out, a 32 mm screw needs at least its length.
  for (const f of a.findings) {
    assert.equal(f.atMm, 12);
    assert.match(f.reason ?? '', /^starts 18(\.0)? mm inside plate and spacer: its approach of 12 mm must be at least 32 mm, its length, plus clearance$/);
  }
  // The proof reads the same findings from the kept answers.
  const issues = physicalIssues(proofOf(p, model, new Map(), () => catalogOf(p)));
  const sweep = issues.filter(i => i.code === 'SWEEP_COLLISION');
  assert.deepEqual(sweep.map(i => i.parts[1]).sort(), ['plate', 'spacer']);
  assert.ok(sweep.every(i => i.contactReason === a.findings[0]?.reason));
  // Without its start answer the piece has no current proof: it is never proven unread.
  for (const shard of fs.readdirSync(answersDir(p.dataset))) for (const name of fs.readdirSync(path.join(answersDir(p.dataset), shard))) {
    const file = path.join(answersDir(p.dataset), shard, name);
    if ('inside' in JSON.parse(fs.readFileSync(file, 'utf8'))) fs.rmSync(file);
  }
  const join = proofOf(p, model, new Map(), () => catalogOf(p))[0]?.joins.find(j => j.join === 'mount');
  assert.equal(join?.status, 'pending');
});

test('the same screw with an approach longer than its length starts clear and goes in clear', async () => {
  const p = project('start-long'), model = buildModel(p, graph(p.dataset, 35));
  const r = await withGeometryEngine(engineOf(p), () => checkJoins(p, model, ['mount'], ['one'], { timeoutMs: 60000 }));
  const a = screwOf(r);
  assert.equal(a.status, 'clear', JSON.stringify(a));
  const join = proofOf(p, model, new Map(), () => catalogOf(p))[0]?.joins.find(j => j.join === 'mount');
  assert.notEqual(join?.status, 'collision');
});

/** A probe over box unions: the common volume of the movers and each part, at poses. */
function boxProbe(parts: Map<string, Box[]>) {
  const at = (id: string, poses: Map<string, Pose>): Box[] => (parts.get(id) ?? []).map(b => shiftBox(b, poses.get(id)?.offset ?? [0, 0, 0]));
  const overlap = (a: Box, b: Box): number => [0, 1, 2].reduce((v, i) => v * Math.max(0, Math.min(a.max[i] as number, b.max[i] as number) - Math.max(a.min[i] as number, b.min[i] as number)), 1);
  return {
    measure: async () => new Map<string, number>(),
    common: async (poses: Map<string, Pose>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, { volume: at(m, poses).reduce((t, a) => t + at(c, poses).reduce((u, b) => u + overlap(a, b), 0), 0), small: 1 }])),
  };
}
const specFor = (parts: Map<string, Box[]>, movers: string[], present: string[]): SweepSpec => ({
  movers, present, displaced: new Map(), phases: [], hinge: null, box: id => { const list = parts.get(id); return list ? hull(list) : undefined; },
  turnsInto: new Set(), deflects: () => false,
});

test('a part that starts sliding on a face it is modelled a hair into does not start inside it', async () => {
  // A block on a plate, its bottom 0.05 mm into the plate's top, slid in along +x: across, the overlap only shifts.
  const parts = new Map<string, Box[]>([['block', [{ min: [0, 0, -0.05], max: [10, 10, 10] }]], ['plate', [{ min: [-50, -50, -5], max: [50, 50, 0] }]]]);
  const start: StartSpec = { pose: { offset: [20, 0, 0], angle: 0 }, phase: 0, at: 20, along: [1, 0, 0], approachMm: 20, lengthMm: null };
  const spec = specFor(parts, ['block'], ['plate']);
  const pairs = testing.startPairs(spec, start, new Set());
  assert.deepEqual(pairs, [['block', 'plate']]);
  const s = await testing.startInside(spec, start, pairs, boxProbe(parts));
  assert.equal(s.status, 'clear', JSON.stringify(s));
});

test('a pin that starts in a slot open on one side starts inside it, and the depth is measured along its way out', async () => {
  // A slot 3 mm wide through a 10 mm block along z, open toward +x: a 2.4 mm pin 4 mm into it, coming in along -z.
  const block: Box[] = [{ min: [-10, -10, 0], max: [10, -1.5, 10] }, { min: [-10, 1.5, 0], max: [10, 10, 10] }, { min: [-10, -1.5, 0], max: [-1.5, 1.5, 10] }];
  const parts = new Map<string, Box[]>([['pin', [{ min: [-1.2, -1.2, 0], max: [1.2, 1.2, 20] }]], ['block', block]]);
  const start: StartSpec = { pose: { offset: [0, 0, 6], angle: 0 }, phase: 0, at: 6, along: [0, 0, 1], approachMm: 6, lengthMm: null };
  const spec = specFor(parts, ['pin'], ['block']);
  const s = await testing.startInside(spec, start, testing.startPairs(spec, start, new Set()), boxProbe(parts));
  assert.equal(s.status, 'collision', JSON.stringify(s));
  assert.ok(Math.abs((s.inside[0]?.mm ?? 0) - 4) <= 0.11, JSON.stringify(s));
  assert.equal(testing.startReason(start, s.inside, (id: string) => id), 'starts 4 mm inside block: its approach of 6 mm must be at least 10 mm plus clearance');
  // Copies of one part are counted, the deepest named first.
  assert.equal(testing.startReason(start, [{ partner: 'a', mm: 2 }, { partner: 'b', mm: 3 }, { partner: 'c', mm: 3 }], (id: string) => id === 'a' ? 'washer' : 'screw'),
    'starts 3 mm inside 2x screw and washer: its approach of 6 mm must be at least 9 mm plus clearance');
  // A part it is not between both ways is skipped as the stack's carrier would be, and nothing else is asked.
  assert.deepEqual(testing.startPairs(spec, start, new Set(['block'])), []);
});
