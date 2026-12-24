// A lane with no check task left takes the next sweeps of a join still checking on another lane: a long join that
// started while every other lane had a task of its own is not left to sweep alone, and its answer is the one it
// has on one lane.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-help-lanes-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// A short join first, one pin into a plate. Then a long one: six pins into another plate, one after the other.
const boxes: Record<string, Box> = {
  plate: { min: [10, 0, 100], max: [12, 200, 200] },
  shortPlate: { min: [10, 300, 100], max: [12, 400, 200] },
  shortPin: { min: [12, 340, 140], max: [20, 344, 144] },
};
for (let k = 0; k < 6; k++) boxes[`pin${k}`] = { min: [12, 10 + 30 * k, 140], max: [20 + k, 14 + 30 * k, 144] };
function project(dataset: string): Project {
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const samples: Sample[] = [{ key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) }];
  return { dataset, projectId: dataset, root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graph(dataset: string): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  const into = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: '+x', distance: 40 } });
  g.joins = [
    { id: 'short', chapter: 'Bench', base: { part: { occ: ['shortPlate'] } }, inputs: [into('shortPin')], rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
    { id: 'long', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [0, 1, 2, 3, 4, 5].map(k => into(`pin${k}`)), rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
  ].map(join => { const n = normalizeJoin(join, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  return g;
}
const catalogOf = (p: Project): Catalog => ({ key: 'bench', solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() });
/** The portable engine on n lanes, each bound answer taking a few milliseconds, recording the lane each sweep runs on. */
function slowOnLanes(p: Project, n: number, sweptOn: number[]): GeometryEngine {
  const engine = memoryEngine(catalogOf(p)), lane = new AsyncLocalStorage<number>();
  return {
    ...engine, laneCount: () => n,
    lanesFor: (k: number) => Array.from({ length: Math.max(1, Math.min(k, n)) }, (_, id) => ({ id, state: {} })),
    inLane: (l, work) => lane.run(l.id, work),
    withGeometry: (project, sample, catalog, work, deadline) => { sweptOn.push(lane.getStore() ?? -1); return engine.withGeometry(project, sample, catalog, work, deadline); },
    distanceBounds: async (...args) => { await new Promise(resolve => setImmediate(resolve)); return engine.distanceBounds(...args); },
  };
}
type Result = { join: string; status: string; arrivals: { status: string; findings: unknown[]; probes: number }[] };
const verdicts = (r: { results: Result[] }) => r.results.map(x => ({ join: x.join, status: x.status, arrivals: x.arrivals.map(a => ({ status: a.status, findings: a.findings, probes: a.probes })) }));

test('a lane done with its task sweeps the next pieces of a join another lane is checking', async () => {
  const one = project('help-one'), alone: number[] = [];
  const single = await withGeometryEngine(slowOnLanes(one, 1, alone), () => checkJoins(one, buildModel(one, graph(one.dataset)), ['short', 'long'], ['one'], { timeoutMs: 60000 }));
  assert.equal(alone.length, 7, 'seven sweeps: six pins and one');
  const two = project('help-two'), sweptOn: number[] = [];
  const both = await withGeometryEngine(slowOnLanes(two, 2, sweptOn), () => checkJoins(two, buildModel(two, graph(two.dataset)), ['short', 'long'], ['one'], { timeoutMs: 60000 }));
  // Lane 0 checks the short join, lane 1 starts the long one while lane 0 has its task. Done with it, lane 0 takes
  // pins of the long join.
  assert.equal(sweptOn[0], 0, 'the short join is swept on lane 0');
  assert.ok(sweptOn.filter(id => id === 0).length >= 2, `lane 0 sweeps its own pin and some of the long join's: ${JSON.stringify(sweptOn)}`);
  assert.ok(sweptOn.filter(id => id === 1).length >= 1);
  assert.deepEqual(verdicts(both as unknown as { results: Result[] }), verdicts(single as unknown as { results: Result[] }), 'the answers are the ones of one lane');
});
