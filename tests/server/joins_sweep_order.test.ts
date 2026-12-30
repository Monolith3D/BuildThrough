// A sweep ends its operation at the first collision it meets, taking its pairs in the order the operation lists its
// parts: two blockers met at once are named by that order. An answer kept by one family is read by another only when
// that family takes the same pairs in the same order, so every family's findings are the ones its own sweep finds.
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
import { checkJoins, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-sweep-order-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// The insert arrives along -x into its seat on the plate. Two stops stand side by side in its way, the same distance out.
// Family ab names them stopA and stopB, family ba names the same solids at the same places stopY and stopX: the
// operation lists its present parts by their names, so ab takes the lower stop first and ba the upper one.
const low: Box = { min: [30, 40, 120], max: [31, 45, 130] }, high: Box = { min: [30, 45, 120], max: [31, 50, 130] };
const boxes: Record<string, Box> = {
  plate: { min: [10, 20, 100], max: [12, 120, 200] },
  insert: { min: [12, 40, 120], max: [14, 50, 130] },
  stopA: low, stopB: high, stopY: low, stopX: high,
};
const solidOf: Record<string, string> = { plate: 'plate', insert: 'insert', stopA: 'low', stopY: 'low', stopB: 'high', stopX: 'high' };
/** One family per entry, each with its own parts. */
function project(dataset: string, families: Record<string, string[]>): Project {
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const samples: Sample[] = Object.entries(families).map(([f, ids]) => ({ key: f, params: {}, family: f, label: f, code: f, evaluation: f, occIds: new Set(ids), seatsHash: f, seat: id => occ.get(id) }));
  return { dataset, root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', background: new Set() } as unknown as Project;
}
function graph(dataset: string, stops: string[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = [
    { id: 'bench', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [
      { part: { occ: stops.filter(id => solidOf[id] === 'low') }, how: { kind: 'place', dir: '-z', distance: 40 } },
      { part: { occ: stops.filter(id => solidOf[id] === 'high') }, how: { kind: 'place', dir: '-z', distance: 40 } },
      { part: { occ: ['insert'] }, how: { kind: 'place', dir: '+x', distance: 40 } },
    ], rests: { face: 'LEFT', reason: 'The plate rests on its sheet face' } },
  ].map(join => { const n = normalizeJoin(join, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  return g;
}
const catalogOf = (p: Project): Catalog => ({ key: 'bench', solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: solidOf[id] as string, world: o.world, box: o.box }]])), missing: new Map() });
const onLanes = (engine: GeometryEngine, n: number): GeometryEngine => ({ ...engine, laneCount: () => n, lanesFor: (k: number) => Array.from({ length: Math.max(1, Math.min(k, n)) }, (_, id) => ({ id, state: {} })), inLane: (_lane, work) => work() });
type Result = { family: string; join: string; status: string; arrivals: { status: string; findings: { blocker: string }[]; reused?: boolean }[] };
const blockers = (r: Result): string[] => r.arrivals.flatMap(a => a.findings.map(f => f.blocker));

test('each family names the first blocker its own sweep meets, whichever family swept first', async () => {
  const families = { ab: ['plate', 'insert', 'stopA', 'stopB'], ba: ['plate', 'insert', 'stopX', 'stopY'] };
  const stops = ['stopA', 'stopB', 'stopX', 'stopY'];
  const alone = async (family: keyof typeof families): Promise<Result> => {
    const p = project(`order-alone-${family}`, { [family]: families[family] });
    const r = await withGeometryEngine(onLanes(memoryEngine(catalogOf(p)), 1), () => checkJoins(p, buildModel(p, graph(p.dataset, stops)), ['bench'], [family], { timeoutMs: 60000 }));
    return (r['results'] as Result[]).find(x => x.join === 'bench') as Result;
  };
  const ab = await alone('ab'), ba = await alone('ba');
  // The two stops are met at once: alone, each family names the one it lists first.
  assert.deepEqual(blockers(ab), ['stopA']);
  assert.deepEqual(blockers(ba), ['stopX']);
  const both = project('order-both', families);
  const r = await withGeometryEngine(onLanes(memoryEngine(catalogOf(both)), 1), () => checkJoins(both, buildModel(both, graph(both.dataset, stops)), ['bench'], ['ab', 'ba'], { timeoutMs: 60000 }));
  const results = (r['results'] as Result[]).filter(x => x.join === 'bench');
  assert.deepEqual(results.map(x => [x.family, blockers(x)]), [['ab', ['stopA']], ['ba', ['stopX']]], 'checked together, each family has the findings it has alone');
});

test('a clear answer is read whatever order a sweep takes its pairs in, a collision kept by its content alone is swept again', async () => {
  // The stops stand beside the insert's path: no order meets them.
  const aside = { ...boxes };
  Object.assign(boxes, { stopA: { min: [30, 60, 120], max: [31, 65, 130] }, stopY: { min: [30, 60, 120], max: [31, 65, 130] }, stopB: { min: [30, 65, 120], max: [31, 70, 130] }, stopX: { min: [30, 65, 120], max: [31, 70, 130] } });
  try {
    const families = { ab: ['plate', 'insert', 'stopA', 'stopB'], ba: ['plate', 'insert', 'stopX', 'stopY'] };
    const stops = ['stopA', 'stopB', 'stopX', 'stopY'];
    const both = project('order-clear', families);
    const r = await withGeometryEngine(onLanes(memoryEngine(catalogOf(both)), 1), () => checkJoins(both, buildModel(both, graph(both.dataset, stops)), ['bench'], ['ab', 'ba'], { timeoutMs: 60000 }));
    const results = (r['results'] as Result[]).filter(x => x.join === 'bench');
    const insert = (x: Result) => x.arrivals[x.arrivals.length - 1] as Result['arrivals'][number];
    assert.deepEqual(results.map(x => insert(x).status), ['clear', 'clear']);
    assert.ok(!insert(results[0] as Result).reused && insert(results[1] as Result).reused, 'the second family reads the first one\'s clear answer for the insert');
    // One order met a collision. Another order that sweeps the same motion clear does not take it away, the first time or later.
    const one = project('order-disagrees', { ab: families.ab }), model = buildModel(one, graph(one.dataset, ['stopA', 'stopB'])), sm = model.samples[0] as NonNullable<typeof model.samples[0]>;
    const piece = testing.guidedPieces(sm, 'bench').find(x => x.movers.includes('insert')) as NonNullable<ReturnType<typeof testing.guidedPieces>[number]>;
    const k = testing.pieceKey(one, sm, catalogOf(one), piece) as NonNullable<ReturnType<typeof testing.pieceKey>>;
    writeAnswer(one.dataset, k.key, { status: 'collision', order: 'another', probes: 0, findings: [{ m: 0, p: 0, phase: 0, at: 1 }], seat: [], deflection: [], thread: [], excusedNames: [] });
    const again = async (force = false): Promise<unknown[]> => {
      const seen = insert(((await withGeometryEngine(onLanes(memoryEngine(catalogOf(one)), 1), () => checkJoins(one, model, ['bench'], ['ab'], { timeoutMs: 60000, force })))['results'] as Result[]).find(x => x.join === 'bench') as Result);
      return [seen.status, seen.reused ?? false, seen.findings.length];
    };
    const met = { status: 'collision' as const, order: 'another', probes: 0, findings: [{ m: 0, p: 0, phase: 0, at: 1 }], seat: [], deflection: [], thread: [], excusedNames: [] };
    assert.deepEqual([await again(), await again()], [['collision', false, 1], ['collision', true, 1]]);
    assert.deepEqual([await again(true), await again()], [['clear', false, 0], ['clear', true, 0]], 'a forced check puts its own answer in the place of every kept one');
    // Two processes at once: the clear comes after a collision this one has not seen yet, and never takes its place.
    const here = testing.keptOf(one.dataset), clear = { ...met, status: 'clear' as const, findings: [], order: 'mine' };
    assert.equal(here.read('ab-two-processes'), null);
    fs.mkdirSync(path.dirname(testing.answerFile(one.dataset, 'ab-two-processes')), { recursive: true });
    fs.writeFileSync(testing.answerFile(one.dataset, 'ab-two-processes'), JSON.stringify(met));
    assert.deepEqual([here.keep('ab-two-processes', clear).status, here.keep('ab-two-processes', { ...met, order: 'third' }).order], ['collision', 'third']);
    const all = here.read('ab-two-processes');
    assert.deepEqual([all?.order, all?.others?.map(({ order }) => order)], ['another', ['mine', 'third']]);
    // What a record gives for one order holds nothing of the others, so it can be kept under another key.
    const mine = here.keep('ab-two-processes', { ...met, order: 'another', probes: 1 });
    here.keep('ab-of-another-motion', testing.keptAnswer(one.dataset, { key: 'ab-two-processes', order: 'another', bare: 'ab-bare' }) as never);
    assert.deepEqual([mine.others, here.read('ab-of-another-motion')?.others, here.read('ab-two-processes')?.others?.length], [undefined, undefined, 2]);
    fs.writeFileSync(testing.answerFile(one.dataset, 'ab-of-another-motion'), 'broken');
    assert.deepEqual([here.keep('ab-of-another-motion', clear).status, testing.keptOf(one.dataset).read('ab-of-another-motion')?.status], ['clear', 'clear'], 'a file that cannot be read is replaced');
    // What another order met is no reason to take the clear of the same motion without its declared deflections.
    writeAnswer(one.dataset, 'ab-bare', { ...clear });
    assert.equal(testing.keptAnswer(one.dataset, { key: 'ab-two-processes', order: 'fourth', bare: 'ab-bare' }), null);
    // The same motion without its declared deflections gets a clear only when no order has met a collision with them.
    here.keep('ab-declared', met);
    assert.deepEqual([testing.keepSwept(here, { key: 'ab-declared', bare: 'ab-undeclared' }, clear).status, here.read('ab-undeclared')], ['collision', null]);
    here.keep('ab-undeclared', met);
    assert.deepEqual([testing.keepSwept(here, { key: 'ab-declared-later', bare: 'ab-undeclared' }, clear).status, here.read('ab-declared-later')?.status], ['collision', 'collision']);
    assert.deepEqual([testing.keepSwept(here, { key: 'ab-free', bare: 'ab-free-undeclared' }, clear).status, here.read('ab-free')?.status, here.read('ab-free-undeclared')?.status], ['clear', 'clear', 'clear']);
  } finally { Object.assign(boxes, aside); }
  // A collision kept by the content key alone, as answers were kept before: it is not read, the sweep is made again.
  const p = project('order-legacy', { ab: ['plate', 'insert', 'stopA', 'stopB'] });
  const model = buildModel(p, graph(p.dataset, ['stopA', 'stopB'])), sm = model.samples[0] as NonNullable<typeof model.samples[0]>;
  const piece = testing.guidedPieces(sm, 'bench').find(x => x.movers.includes('insert')) as NonNullable<ReturnType<typeof testing.guidedPieces>[number]>;
  const k = testing.pieceKey(p, sm, catalogOf(p), piece) as NonNullable<ReturnType<typeof testing.pieceKey>>;
  writeAnswer(p.dataset, k.key, { status: 'collision', probes: 0, findings: [{ m: 0, p: k.partners.indexOf('stopB'), phase: 0, at: 1 }], seat: [], deflection: [], thread: [], contact: [], excusedNames: [] });
  const r = await withGeometryEngine(onLanes(memoryEngine(catalogOf(p)), 1), () => checkJoins(p, model, ['bench'], ['ab'], { timeoutMs: 60000 }));
  const bench = (r['results'] as Result[]).find(x => x.join === 'bench') as Result;
  assert.deepEqual(blockers(bench), ['stopA'], 'swept again, it meets the stop its own order takes first');
});
