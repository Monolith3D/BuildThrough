// Families whose parts and placements are the same share one sweep, however many lanes ask for it at once: the
// families after the first read its kept answer, as they would had they been checked one after the other.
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
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box } from '../../server/joins/vec.ts';
import { checkJoins } from '../../server/joins/geometry.ts';
import { answersDir } from '../../server/joins/geometry.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-shared-sweeps-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const boxes: Record<string, Box> = {
  plate: { min: [10, 20, 100], max: [12, 120, 200] },
  insert: { min: [12, 40, 120], max: [14, 50, 130] },
  pin: { min: [30, 42, 122], max: [40, 48, 128] },
};
/** `families` configurations of the same parts at the same seats, each its own family. `seats` moves parts. */
function project(dataset: string, families: string[], seats: Record<string, Box> = {}): Project {
  const occ = new Map<string, Occurrence>(Object.entries({ ...boxes, ...seats }).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const samples: Sample[] = families.map(f => ({ key: f, params: {}, family: f, label: f, code: f, evaluation: f, occIds: new Set(occ.keys()), seatsHash: f, stored: true, seat: id => occ.get(id) }));
  return { dataset, projectId: dataset, root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graph(dataset: string): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = [
    { id: 'frame', verb: 'reference', parts: [{ occ: ['pin'] }], chapter: 'Bench' },
    { id: 'bench', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: '+x', distance: 40 } }], rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
  ].map(join => { const n = normalizeJoin(join, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  return g;
}
const catalogOf = (p: Project): Catalog => ({ key: 'bench', solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() });
/** The portable engine on several lanes at once. */
const onLanes = (engine: GeometryEngine, n: number, used = new Set<number>()): GeometryEngine => ({ ...engine, laneCount: () => n, lanesFor: (k: number) => Array.from({ length: Math.max(1, Math.min(k, n)) }, (_, id) => ({ id, state: {} })), inLane: (lane, work) => { used.add(lane.id); return work(); } });
type Result = { family: string; join: string; status: string; cached: boolean; arrivals: { status: string; findings: unknown[]; probes: number; reused?: boolean }[] };

test('identical families checked on parallel lanes sweep once', async () => {
  const one = project('shared-one', ['one']);
  const alone = memoryEngine(catalogOf(one));
  const single = await withGeometryEngine(onLanes(alone, 4), () => checkJoins(one, buildModel(one, graph(one.dataset)), ['bench'], ['one'], { timeoutMs: 60000 }));
  const sweptAlone = { ...alone.calls };
  assert.ok(sweptAlone.bounds > 0, 'the sweep reads the geometry');

  const many = project('shared-many', ['one', 'two', 'three', 'four']);
  const shared = memoryEngine(catalogOf(many));
  const result = await withGeometryEngine(onLanes(shared, 4), () => checkJoins(many, buildModel(many, graph(many.dataset)), ['bench'], ['one', 'two', 'three', 'four'], { timeoutMs: 60000 }));
  assert.deepEqual(shared.calls, sweptAlone, 'four families on four lanes read the geometry as often as one family');
  const results = result['results'] as Result[], first = (single['results'] as Result[])[0] as Result;
  assert.deepEqual(results.map(r => r.family).sort(), ['four', 'one', 'three', 'two']);
  const verdict = (r: Result) => ({ status: r.status, arrivals: r.arrivals.map(a => ({ status: a.status, findings: a.findings, probes: a.probes })) });
  for (const r of results) assert.deepEqual(verdict(r), verdict(first), `${r.family} has the answer the family checked alone has`);
  assert.equal(results.filter(r => !r.cached).length, 1, 'one family swept, the others read its kept answer');
  assert.ok(results.filter(r => r.cached).every(r => r.arrivals.every(a => a.reused)));
});

// Kept answers the author knows are stale: the catalog (and so every sweep key) is the one they were kept by, while
// the engine now measures a stop in the way of each arrival. Forced, a check measures again what it is asked.
test('a forced check measures the joins it names again and keeps their new answers, other joins keep theirs', async () => {
  // One stop in the insert's way and one, set later, in the pin's. The pin is thinner than the insert and misses the first.
  const seats: Record<string, Box> = { pin: { min: [14, 44, 124], max: [24, 46, 126] }, stopInsert: { min: [30, 40, 120], max: [31, 41.5, 121.5] }, stopPin: { min: [40, 44, 124], max: [41, 46, 126] } };
  const p = project('forced', ['one', 'two'], seats), problems: Problem[] = [];
  const g = emptyGraph(p.dataset), set = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: id.startsWith('stop') ? '-z' : '+x', distance: 40 } });
  g.joins = [
    { id: 'bench', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [set('stopInsert'), set('insert'), set('stopPin')], rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
    { id: 'pinned', chapter: 'Bench', base: { result: 'bench' }, inputs: [set('pin')] },
  ].map(join => normalizeJoin(join, problems) as Graph['joins'][number]);
  assert.deepEqual(problems, []);
  const model = buildModel(p, g), both = ['bench', 'pinned'];
  const check = async (engine: GeometryEngine, joins: string[], force?: boolean, lanes = 2, onProgress?: () => void): Promise<string[]> =>
    ((await withGeometryEngine(onLanes(engine, lanes), () => checkJoins(p, model, joins, ['one', 'two'], { timeoutMs: 60000, ...(force ? { force } : {}), ...(onProgress ? { onProgress } : {}) })))['results'] as Result[]).map(r => `${r.join} ${r.family} ${r.status}${r.cached ? ' kept' : ''}`);
  // The answers were kept while the stops stood far above both paths.
  const away = (id: string): [string, Box] => { const b = seats[id] as Box; return [id, { min: [b.min[0], b.min[1], b.min[2] + 300], max: [b.max[0], b.max[1], b.max[2] + 300] }]; };
  const before = memoryEngine(catalogOf(p), new Map([away('stopInsert'), away('stopPin')]));
  assert.deepEqual(await check(before, both), ['bench one clear', 'pinned one clear', 'bench two clear kept', 'pinned two clear kept']);
  assert.ok(before.calls.bounds > 0);
  const now = memoryEngine(catalogOf(p));
  assert.deepEqual(await check(now, both), ['bench one clear kept', 'pinned one clear kept', 'bench two clear kept', 'pinned two clear kept']);
  assert.equal(now.calls.bounds, 0, 'an ordinary check reads the kept answers');
  // Forced, the join asked is measured once for the two families.
  assert.deepEqual(await check(now, ['pinned'], true), ['pinned one collision', 'pinned two collision kept']);
  const forced = now.calls.bounds;
  assert.ok(forced > 0, 'the forced check reads the geometry');
  // Its new answer is the kept one. The join not asked keeps the answer it had, which a check of it would now find wrong.
  assert.deepEqual(await check(now, both), ['bench one clear kept', 'pinned one collision kept', 'bench two clear kept', 'pinned two collision kept']);
  assert.equal(now.calls.bounds, forced, 'and both are read without measuring again');
  // Another check keeping a clear answer for every sweep while this one runs does not reach it: the second family,
  // checked after the first, has what this check measured.
  const dir = answersDir(p.dataset), clear = JSON.stringify({ status: 'clear', probes: 0, findings: [], seat: [], deflection: [], thread: [], excusedNames: [] });
  const others = (): void => { for (const shard of fs.readdirSync(dir)) for (const name of fs.readdirSync(path.join(dir, shard))) fs.writeFileSync(path.join(dir, shard, name), clear); };
  assert.deepEqual(await check(now, ['bench'], true, 1, others), ['bench one collision', 'bench two collision kept']);
});

// A slider arriving along the plate's face, in contact all the way (followed a look at a time, as a graze and as a seat
// partner), with or without a stop in its way. A 0.001 mm graze keeps this on the native contact path rather than the
// independent exact-boundary certificate. On four lanes the looks after the current one are asked of the other
// lanes at once, and what the sweep reads, counts and decides is what it reads on one lane.
const slides: Record<string, Box> = {
  plate: { min: [10, 20, 100], max: [12, 120, 200] },
  slider: { min: [11.999, 25, 150], max: [14, 35, 160] },
  stop: { min: [12.5, 60, 152], max: [13.5, 62, 158] },
};
function slideProject(dataset: string, withStop: boolean): Project {
  const parts = Object.entries(slides).filter(([id]) => withStop || id !== 'stop');
  const occ = new Map<string, Occurrence>(parts.map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function slideGraph(dataset: string, withStop: boolean): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = [
    { id: 'frame', verb: 'reference', parts: [{ occ: withStop ? ['plate', 'stop'] : ['plate'] }], chapter: 'Fit' },
    { id: 'slide', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { occ: ['slider'] }, how: { kind: 'place', dir: '+y', distance: 60 } }], rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
  ].map(join => { const n = normalizeJoin(join, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  return g;
}
for (const withStop of [false, true]) test(`a sweep of contact followed look by look answers the same on four lanes as on one${withStop ? ', a stop in the way' : ''}`, async () => {
  const answers: Result[][] = [], calls: { bounds: number }[] = [], used: Set<number>[] = [];
  for (const lanes of [1, 4]) {
    const p = slideProject(`slide-${withStop ? 'stop' : 'free'}-${lanes}`, withStop);
    const engine = memoryEngine(catalogOf(p));
    used.push(new Set());
    const result = await withGeometryEngine(onLanes(engine, lanes, used[used.length - 1]), () => checkJoins(p, buildModel(p, slideGraph(p.dataset, withStop)), ['slide'], ['one'], { timeoutMs: 60000 }));
    answers.push((result['results'] as Result[]).map(r => ({ ...r, ms: 0 })));
    calls.push({ ...engine.calls });
  }
  const [one, four] = answers as [Result[], Result[]];
  assert.ok(((one[0]?.arrivals[0] as { boundProbes?: number } | undefined)?.boundProbes ?? 0) > 20, 'the contact is followed over many looks');
  assert.equal(one[0]?.status, withStop ? 'collision' : 'clear');
  assert.deepEqual(four, one);
  assert.ok((calls[1]?.bounds ?? 0) >= (calls[0]?.bounds ?? 0), 'the other lanes answer looks ahead, never fewer than one lane asks');
  assert.deepEqual([...(used[0] ?? [])], [0]);
  assert.ok((used[1]?.size ?? 0) > 1, 'the looks ahead were asked of other lanes');
});
