import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { Track } from '../../server/joins/compile.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Occurrence, Project } from '../../server/joins/project.ts';

type Part = { id: string; at?: number[]; size?: number[]; head?: number[] };
const design = (parts: Part[]): Project => {
  const occ = new Map(parts.map(({ id, at = [0, 0, 0], size = [2, 2, 2], head }) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY, center: at,
    box: { min: at.map((v, k) => v - (size[k] ?? 0) / 2), max: at.map((v, k) => v + (size[k] ?? 0) / 2) }, local: { min: size.map(v => -v / 2), max: size.map(v => v / 2) }, fastener: head ? { axis: head, head } : null, deflection: null } as unknown as Occurrence]));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: (id: string) => occ.get(id) };
  return { dataset: 'push', projectId: 'push', root: '.', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
};
const round = (v: readonly number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
const minus = (a: readonly number[], b: readonly number[]): number[] => round(a.map((x, i) => x - (b[i] ?? 0)));

// A body with its screw standing out (put in held, or backed out), installed whole 10 mm short of its seat, pushed home,
// then the screw retightened: the push carries the screw where it stands, and the retighten drives it the rest of the way.
for (const state of ['held', 'backed out'] as const) test(`a whole unit pushed home carries a ${state} screw where it stands`, () => {
  const project = design([{ id: 'body', size: [20, 20, 10] }, { id: 'screw', at: [0, 0, -3], head: [0, 0, -1] }, { id: 'frame', at: [0, 0, -30], size: [100, 100, 10] }]);
  const held = state === 'held';
  const joins = [
    { id: 'prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: held ? 'place' : 'screw', dir: '-z', distance: 40 }, ...(held ? { held: true } : {}) }] },
    ...(held ? [] : [{ id: 'loosen', verb: 'unscrew', base: { result: 'prepare' }, parts: [{ occ: ['screw'] }], distance: 2.5 }]),
    { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ result: held ? 'prepare' : 'loosen', how: { kind: 'place', dir: '+z', distance: 40 }, short: 10 }] },
    { id: 'push', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['body'] }] },
    { id: 'tighten', verb: 'retighten', base: { result: 'push' }, parts: [{ occ: ['screw'] }], distance: 2.5 },
  ];
  const graph = emptyGraph('push'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(j => [j.id, { title: j.id }])) };
  const model = buildModel(project, graph), sm = model.samples[0];
  assert.ok(sm);
  assert.deepEqual(sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.message}`), [], 'the retighten finds the screw standing out');
  // Installed short, the unit arrives nowhere: its screw keeps its pose in the unit through every phase of the install,
  // at the stand-off it then keeps until the retighten, never sliding through the unit while it travels.
  const install = sm.operations.get('install') ?? [];
  const iBody = install.find(o => o.movers.includes('body')), iScrew = install.find(o => o.movers.includes('screw'));
  assert.ok(iBody && iScrew);
  assert.equal(iScrew.phases.length, iBody.phases.length);
  for (const [k, ph] of iScrew.phases.entries()) {
    const unitPhase: typeof ph | undefined = iBody.phases[k];
    assert.ok(unitPhase);
    assert.deepEqual(minus(ph.from.offset, unitPhase.from.offset), [0, 0, -2.5], `phase ${k} starts with the screw standing out in its unit`);
    assert.deepEqual(minus(ph.to.offset, unitPhase.to.offset), [0, 0, -2.5], `phase ${k} ends with the screw standing out in its unit`);
  }
  const push = sm.operations.get('push') ?? [];
  const body = push.find(o => o.movers.includes('body')), screw = push.find(o => o.movers.includes('screw'));
  assert.ok(body && screw);
  assert.deepEqual(minus(screw.start.offset, body.start.offset), [0, 0, -2.5]);
  assert.deepEqual(minus(screw.end.offset, body.end.offset), [0, 0, -2.5], 'the push leaves the screw standing out');
  assert.equal(screw.phases.some(p => p.screwIn), false, 'a push never drives the screw');
  const tighten = sm.operations.get('tighten')?.[0];
  assert.ok(tighten);
  assert.deepEqual(minus(tighten.end.offset, tighten.start.offset), [0, 0, 2.5], 'the retighten drives it home');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const tracks = (key: string): Track[] => Object.values((compiled.doc as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; tracks: Track[] }[] }> } }).seq.stageTimelines)
    .flatMap(t => t.segments).filter(s => s.stepKey === 'js_' + key).flatMap(s => s.tracks).filter(t => t.channel === 'translation');
  const carried = tracks('push'), tBody = carried.find(t => t.target === 'occ|body'), tScrew = carried.find(t => t.target === 'occ|screw');
  assert.ok(tBody && tScrew);
  assert.deepEqual(minus(tScrew.from, tBody.from), [0, 0, -2.5]);
  assert.deepEqual(minus(tScrew.to, tBody.to), [0, 0, -2.5]);
  const lowered = tracks('install'), lBody = lowered.find(t => t.target === 'occ|body'), lScrew = lowered.find(t => t.target === 'occ|screw');
  assert.ok(lBody && lScrew);
  assert.deepEqual(minus(lScrew.from, lBody.from), minus(lScrew.to, lBody.to), 'the Builder plays the screw rigid with its unit while the unit is lowered');
});

test('a single part pushed home still goes home, and a seated screw still refuses a retighten', () => {
  const project = design([{ id: 'body', size: [20, 20, 10] }, { id: 'screw', at: [0, 0, -3], head: [0, 0, -1] }, { id: 'frame', at: [0, 0, -30], size: [100, 100, 10] }]);
  const joins = [
    { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 40 }, short: 10 }, { part: { occ: ['screw'] }, how: { kind: 'screw', dir: '-z', distance: 40 } }] },
    { id: 'push', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['body'] }] },
    { id: 'tighten', verb: 'retighten', base: { result: 'push' }, parts: [{ occ: ['screw'] }], distance: 2.5 },
  ];
  const graph = emptyGraph('push'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  graph.presentation = { steps: Object.fromEntries(joins.map(j => [j.id, { title: j.id }])) };
  const model = buildModel(project, graph), sm = model.samples[0];
  assert.ok(sm);
  const body = sm.operations.get('push')?.find(o => o.movers.includes('body'));
  assert.ok(body);
  assert.deepEqual(round(body.end.offset), [0, 0, 0], 'the part goes home');
  assert.ok(sm.problems.some(p => p.code === 'NOT_LOOSE' && p.join === 'tighten'), 'a seated screw is not retightened');
});

// A belt clamp put in 2 mm short of its seat under a carriage, its screw put in held from above into the clamp's thread,
// the clamp drawn home 2 mm (the tension) carrying its screw, then the screw driven home once: the screw goes in where
// the clamp is, rides it home, and is driven from where it stands.
test('a screw put into a part short of its seat seats on that part where it is, and rides it home', () => {
  const parts: Part[] = [{ id: 'carriage', size: [20, 20, 6] }, { id: 'clamp', at: [0, 0, -5], size: [10, 10, 4] }, { id: 'screw', at: [0, 0, 5], head: [0, 0, 1] }];
  const project = design(parts);
  project.connections = [{ id: 'k', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'carriage', role: 'clamped' }, { occId: 'clamp', role: 'threaded-into' }] }];
  project.connectionsOf = new Map(['screw', 'carriage', 'clamp'].map(id => [id, project.connections]));
  const joins = [
    { id: 'fit', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['clamp'] }, how: { kind: 'place', dir: '+y', distance: 20 }, short: 2 }, { part: { occ: ['screw'] }, how: { kind: 'place', dir: '+z', distance: 20 }, held: true }] },
    { id: 'tension', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['clamp', 'screw'] }], motion: { kind: 'translate', dir: '-y', distance: 2 } },
    { id: 'secure', verb: 'retighten', base: { result: 'tension' }, parts: [{ occ: ['screw'] }], distance: 2.5 },
  ];
  const graph = emptyGraph('push'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(j => [j.id, { title: j.id }])) };
  const sm = buildModel(project, graph).samples[0];
  assert.ok(sm);
  assert.deepEqual(sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.message}`), []);
  const ops = (id: string) => sm.operations.get(id) ?? [];
  const screwIn = ops('fit').find(op => op.movers.includes('screw'));
  assert.ok(screwIn);
  assert.deepEqual(round(screwIn.end.offset), [0, 2, 2.5], 'held out of its thread, on the clamp 2 mm short');
  // The clamp moves, and its screw rides it standing out (its own held operation, at its stand-off).
  assert.deepEqual(ops('tension').flatMap(op => op.movers).sort(), ['clamp', 'screw']);
  const riding = ops('tension').find(op => op.movers.includes('screw'));
  assert.ok(riding);
  assert.deepEqual([round(riding.start.offset), round(riding.end.offset)], [[0, 2, 2.5], [0, 0, 2.5]]);
  const secure = ops('secure')[0];
  assert.ok(secure);
  assert.deepEqual(round(secure.start.offset), [0, 0, 2.5], 'it rode the clamp home, still out');
  assert.deepEqual(round(secure.end.offset), [0, 0, 0], 'and is driven home once');
  // Threaded into the clamp, the screw goes where the clamp goes: drawing the clamp home without it is refused.
  const alone = joins.map(j => j.id === 'tension' ? { ...j, parts: [{ occ: ['clamp'] }] } : j);
  const aloneGraph = emptyGraph('push');
  aloneGraph.joins = alone.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  aloneGraph.presentation = graph.presentation;
  assert.match(buildModel(project, aloneGraph).samples.flatMap(m => m.problems).map(p => p.message).join(' '), /screw is joined onto what tension moves/);
  // Once the mechanism seats the clamp, its old short offset must not survive a later rigid transfer.
  const carried = design([...parts, { id: 'frame', at: [60, 0, 0], size: [30, 30, 6] }]);
  carried.connections = project.connections;
  carried.connectionsOf = project.connectionsOf;
  const carriedGraph = emptyGraph('push');
  carriedGraph.joins = [...joins, { id: 'transport', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'secure', how: { kind: 'place', dir: '+z', distance: 40 } }] }]
    .map(j => normalizeJoin(j, problems)).filter(j => !!j);
  carriedGraph.presentation = { steps: { ...graph.presentation.steps, transport: { title: 'Transport the seated clamp' } } };
  assert.deepEqual(buildModel(carried, carriedGraph).samples.flatMap(m => m.problems.filter(p => !p.warning)), [], 'the completed adjustment leaves no stale staged offset');
});
