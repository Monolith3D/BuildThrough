// What a change of a graph has to be checked again (server/joins/scope.ts): the joins and builds an edit reaches, the
// verified baseline a full gate leaves for the next one, what stays unproven outside the scope, and the background
// proof queue. Boxes stand in for CAD, no CAD worker is used.
//
// Run from the repository root: node tests/server/joins_scope.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { handle } from '../../server/joins/api.ts';
import { openFailuresOf } from '../../server/joins/build.ts';
import { checkCounters } from '../../server/joins/check.ts';
import { findingOf } from '../../server/joins/findings.ts';
import { appendReportReceipt, reportsFile } from '../../server/joins/history.ts';
import { proofInputIdentity } from '../../server/joins/inputs.ts';
import type { Graph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { enableBackgroundProof, proofIdle, proofQueue, runProof, scheduleProof } from '../../server/joins/proof.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { SCOPE_BASELINE_FORMAT, computeSpatialScope, diffBaselineSamples, graphDiff, parseScope, readScopeBaseline, sampleSig } from '../../server/joins/scope.ts';
import { commitGraph, storePaths } from '../../server/joins/store.ts';
import { usesOf } from '../../server/joins/uses.ts';
import { referencesOf } from '../../server/joins/vars.ts';

test('spatial scoping selects direct, downstream, and motion-envelope overlapping joins and distinct local builds, failing closed on global edits or missing bounds', () => {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const occ = (id: string, name: string, b: ReturnType<typeof box>) => ({ occId: id, name, path: ['Root:1', name + ':1'], box: b, center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2] as [number, number, number], world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] });
  const occs = new Map([
    ['a', occ('a', 'BaseA', box(0, 0, 0, 20, 20, 20))],
    ['b_opt1', occ('b_opt1', 'JointB1', box(0, 0, 20, 20, 20, 40))],
    ['b_opt2', occ('b_opt2', 'JointB2', box(0, 0, 20, 20, 20, 40))],
    ['c_near', occ('c_near', 'NearPlate', box(0, 0, 55, 20, 20, 65))],
    ['d_down', occ('d_down', 'CapD', box(0, 0, 40, 20, 20, 45))],
    ['far_1', occ('far_1', 'FarX1', box(500, 500, 0, 520, 520, 20))],
    ['far_2', occ('far_2', 'FarX2', box(500, 500, 0, 520, 520, 20))],
    ['far_3', occ('far_3', 'FarY1', box(500, 600, 0, 520, 620, 20))],
    ['far_4', occ('far_4', 'FarY2', box(500, 600, 0, 520, 620, 20))],
  ]);
  const makeSample = (zOpt: 'z1' | 'z2', fx: 'x1' | 'x2', fy: 'y1' | 'y2') => {
    const ids = new Set(['a', zOpt === 'z1' ? 'b_opt1' : 'b_opt2', 'c_near', 'd_down', fx === 'x1' ? 'far_1' : 'far_2', fy === 'y1' ? 'far_3' : 'far_4']);
    const key = `fx=${fx},fy=${fy},z=${zOpt}`, label = `${zOpt} ${fx} ${fy}`;
    return { key, label, family: key, code: key, stored: true, params: { z: zOpt, fx, fy }, occIds: ids, seat: (id: string) => ids.has(id) ? occs.get(id) : undefined, seatsHash: key };
  };
  const samples = [
    makeSample('z1', 'x1', 'y1'), makeSample('z1', 'x1', 'y2'), makeSample('z1', 'x2', 'y1'), makeSample('z1', 'x2', 'y2'),
    makeSample('z2', 'x1', 'y1'), makeSample('z2', 'x1', 'y2'), makeSample('z2', 'x2', 'y1'), makeSample('z2', 'x2', 'y2'),
  ];
  const project = {
    dataset: 'scoped-fixture', root: process.cwd(), contentHash: 'c1', directionalHash: 'd1',
    space: { axes: [{ id: 'z', values: ['z1', 'z2'] }, { id: 'fx', values: ['x1', 'x2'] }, { id: 'fy', values: ['y1', 'y2'] }], dimensions: [] },
    occ: occs, samples, checkSamples: new Map(samples.map(s => [s.family, s])), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map(),
  } as unknown as Parameters<typeof computeSpatialScope>[0];
  const before: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'scoped-fixture', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'base_a', verb: 'given', parts: [{ occ: ['a'] }] },
      { id: 'fit_b', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['b_opt1', 'b_opt2'] }, how: { kind: 'place', dir: '+z', distance: 25 } }] },
      { id: 'fit_d', verb: 'join', base: { result: 'fit_b' }, inputs: [{ part: { occ: ['d_down'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'near_j', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['c_near'] }, how: { kind: 'place', dir: '+x', distance: 10 } }] },
      { id: 'far_j', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['far_1', 'far_2', 'far_3', 'far_4'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    ],
  };
  const after = structuredClone(before);
  after.rev = 2;
  must(must(after.joins[1], 'fit_b').inputs?.[0], 'input').how.distance = 30;
  const scoped = computeSpatialScope(project, before, after, { requested: null, seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.joins.has('fit_b'), 'direct edited join is included');
  assert.ok(scoped.joins.has('fit_d'), 'downstream join using fit_b is included');
  assert.ok(scoped.joins.has('near_j'), 'non-participant join inside motion envelope (20..70 overlaps 55..65) is included spatially');
  assert.ok(scoped.spatialJoins.has('near_j'), 'near_j was brought in by spatial overlap');
  assert.ok(!scoped.joins.has('far_j'), 'far-away unrelated join is skipped');
  assert.equal(scoped.samples.length, 2, '8 builds deduplicate to 2 geometrically distinct local Z-joint neighborhoods');
  const full = computeSpatialScope(project, before, after, { requested: 'full', seedJoins: ['fit_b'] });
  assert.equal(full.mode, 'full');
  assert.equal(full.samples.length, 8);
  assert.equal(full.joins.size, 5);
  const configDiff = diffBaselineSamples(project, { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c0', directionalHash: 'd1', samples: Object.fromEntries(samples.slice(0, 4).map(s => [s.key, sampleSig(project, s as never)])) }, samples as never);
  assert.equal(configDiff.newSamples.size, 4);
  assert.deepEqual([...configDiff.newParts], ['b_opt2']);
  const expanded = computeSpatialScope(project, before, before, { requested: null, seedParts: configDiff.newParts, newSampleKeys: configDiff.newSamples });
  assert.equal(expanded.mode, 'scoped');
  assert.ok(expanded.joins.has('fit_b') && expanded.joins.has('near_j') && !expanded.joins.has('far_j'));
  assert.equal(expanded.samples.length, 1, 'only the 1 distinct new z2 geometry is needed among the 4 new builds');
  const globalAfter = { ...after, covers: [{ z: 'z1' }] };
  assert.equal(computeSpatialScope(project, before, globalAfter).mode, 'full', 'global covers change fails closed to full');
  const missingBox = new Map(occs);
  missingBox.set('b_opt1', { ...must(occs.get('b_opt1'), 'b_opt1'), box: undefined as never });
  const missingSamples = samples.map(s => ({ ...s, seat: (id: string) => s.occIds.has(id) ? missingBox.get(id) : undefined }));
  assert.equal(computeSpatialScope({ ...project, occ: missingBox, samples: missingSamples } as never, before, after, { seedJoins: ['fit_b'] }).mode, 'full', 'missing bounds fail closed to full');
  assert.equal(parseScope(undefined), null);
  assert.equal(parseScope('scoped'), 'scoped');
  assert.equal(parseScope('full'), 'full');
  assert.throws(() => parseScope('invalid'));
});

test('graphDiff fails closed on guide-wide presentation, chapter and walk edits and finds every position and var reference', () => {
  const base: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'diff', rev: 1, positions: { 'p"q': { occ: ['a'] } }, vars: { v: { type: 'view', value: 'FRONT', why: 'shared chapter view' } },
    presentation: { title: 'Guide', home: 'FRONT', chapters: { Build: { camera: { view: { var: 'v' } } } }, steps: { two: { camera: { view: 'TOP', focus: [{ part: { position: 'p"q' } }] } } } },
    joins: [{ id: 'one', verb: 'join', chapter: 'Build', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }, { id: 'two', verb: 'join', chapter: 'Build', base: { result: 'one' }, inputs: [{ part: { occ: ['c'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }],
  } as unknown as Graph;
  const after = (change: (g: Graph) => void): Graph => { const g = structuredClone(base); change(g); return g; };
  const second = (g: Graph) => must(g.joins[1], 'second join'), chapters = (g: Graph) => must(g.presentation.chapters, 'chapters');
  for (const [reason, change] of [
    ['presentation-home-changed', (g: Graph) => { g.presentation.home = 'TOP'; }],
    ['presentation-title-changed', (g: Graph) => { g.presentation.title = 'Another'; }],
    ['presentation-chapters-changed', (g: Graph) => { chapters(g)['Build'] = { camera: { view: 'TOP' } }; }],
    ['chapter-or-walk-changed', (g: Graph) => { second(g).chapter = 'Other'; }],
    ['chapter-or-walk-changed', (g: Graph) => { second(g).walk = 'early'; }],
    ['chapter-var-changed', (g: Graph) => { must(g.vars?.['v'], 'var').value = 'TOP'; }],
  ] as [string, (g: Graph) => void][]) {
    const d = graphDiff(base, after(change));
    assert.deepEqual([d.global, d.reason], [true, reason]);
  }
  assert.ok(referencesOf(base).some(r => r.scope === 'chapter' && r.join === 'Build' && r.name === 'v'), 'a chapter camera var is a reference');
  const moved = graphDiff(base, after(g => { g.positions['p"q'] = { occ: ['c'] }; }));
  assert.equal(moved.global, false);
  assert.ok(moved.joins.has('two'), 'a step camera naming a position with escaped characters is found');
  const chapterPos = after(g => { chapters(g)['Build'] = { camera: { view: 'TOP', focus: [{ part: { position: 'p"q' } }] } }; });
  const chapterMoved = structuredClone(chapterPos);
  chapterMoved.positions['p"q'] = { occ: ['c'] };
  assert.equal(graphDiff(chapterPos, chapterMoved).reason, 'chapter-position-changed');
});

test('scoped samples keep distant movers that sweep the change apart and always keep each family check sample', () => {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const occ = (id: string, b: ReturnType<typeof box>, dx = 0) => ({ occId: id, name: id, path: ['Root:1', id + ':1'], box: { min: [b.min[0] + dx, b.min[1], b.min[2]], max: [b.max[0] + dx, b.max[1], b.max[2]] }, center: [0, 0, 0], world: [[1, 0, 0, dx], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] });
  const occs = new Map([['a', occ('a', box(0, 0, 0, 20, 20, 20))], ['b', occ('b', box(0, 0, 20, 20, 20, 40))], ['m', occ('m', box(200, 0, 20, 210, 10, 30))], ['p', occ('p', box(300, 0, 0, 310, 10, 10))], ['far', occ('far', box(900, 900, 0, 910, 910, 10))]]);
  const shiftedM = occ('m', box(200, 0, 20, 210, 10, 30), 15);
  const sample = (key: string, family: string, shift: boolean) => {
    const ids = new Set(occs.keys());
    return { key, label: key, family, code: key, stored: true, params: { k: key }, occIds: ids, seat: (id: string) => id === 'm' && shift ? shiftedM : occs.get(id), seatsHash: key };
  };
  const s1 = sample('s1', 'F', false), s2 = sample('s2', 'F', true), s3 = sample('s3', 'G', false), samples = [s1, s2, s3];
  const project = { dataset: 'mover', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map([['F', s1], ['G', s3]]), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  const before: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'mover', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'fit_b', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
      { id: 'sweep', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '-x', distance: 200 } }] },
      { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
    ],
  } as unknown as Graph;
  const after = structuredClone(before);
  must(must(after.joins[0], 'fit_b').inputs?.[0], 'input').how.distance = 30;
  const scoped = computeSpatialScope(project, before, after, { seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.spatialJoins.has('sweep'), 'the distant mover sweeps the changed region');
  assert.ok(['s1', 's2'].every(k => scoped.samples.some(s => s.key === k)), 'two placements of the distant mover are two configurations');
  const expanded = computeSpatialScope(project, before, before, { seedParts: ['b'], newSampleKeys: new Set(['s2']) });
  assert.equal(expanded.mode, 'scoped');
  assert.ok(expanded.samples.some(s => s.key === 's1'), 'the family check sample stays in scope beside its new member');
});

test('the background proof queue merges joins and families of every queued request and keeps unrelated unchecked rows', async () => {
  const dataset = 'proof-coalesce';
  enableBackgroundProof(true);
  try {
    const hold = (): { release: () => void; done: Promise<void> } => { let release = (): void => {}; const gate = new Promise<void>(r => { release = r; }); return { release: () => release(), done: runProof(dataset, [], () => gate) }; };
    let blocker = hold();
    const calls: { joins: string[] | null; families: string[] | null; which: string }[] = [];
    const work = (which: string, unchecked: [string, string][]) => async (scope: { joins: string[] | null; families: string[] | null }) => { calls.push({ ...scope, which }); return { rev: 1, unchecked: new Map(unchecked) }; };
    scheduleProof(dataset, ['a'], work('full', [['F1|x', 'kept'], ['F2|a', 'stale']]));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    blocker = hold();
    scheduleProof(dataset, ['a'], work('first', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['b'], work('second', []), { joins: ['b'], families: ['F3'] });
    assert.deepEqual(proofQueue(dataset).pending.sort(), ['a', 'b']);
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual(calls.map(c => c.which), ['full', 'second'], 'one run, with the later callback');
    assert.deepEqual([calls[1]?.joins?.sort(), calls[1]?.families?.sort()], [['a', 'b'], ['F2', 'F3']]);
    assert.deepEqual([...proofQueue(dataset).unchecked.keys()], ['F1|x'], 'a partial run replaces only the rows it measured');
    blocker = hold();
    scheduleProof(dataset, ['a'], work('scoped', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['c'], work('whole', []));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual([calls.at(-1)?.which, calls.at(-1)?.joins, calls.at(-1)?.families], ['whole', null, null], 'a full request dominates a scoped one');
  } finally {
    enableBackgroundProof(false);
  }
});

function motionFixture() {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const occ = (id: string, b: ReturnType<typeof box>) => ({ occId: id, name: id, path: ['Root:1', id + ':1'], box: b, center: [0, 0, 0], world: ident });
  const occs = new Map([['a', occ('a', box(0, 0, 0, 20, 20, 10))], ['m', occ('m', box(0, 0, 10, 10, 10, 20))], ['pin', occ('pin', box(50, 0, 10, 52, 2, 20))], ['p', occ('p', box(100, 0, 10, 110, 10, 20))], ['q', occ('q', box(100, 0, 20, 110, 10, 30))], ['far', occ('far', box(900, 900, 0, 910, 910, 10))]]);
  const sample = (key: string, family: string) => ({ key, label: key, family, code: key, stored: true, params: { k: key }, occIds: new Set(occs.keys()), seat: (id: string) => occs.get(id), seatsHash: key });
  const samples = [sample('f1', 'F'), sample('f2', 'F'), sample('g1', 'G')];
  const project = { dataset: 'motion', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map([['F', samples[0]], ['G', samples[2]]]), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  const graph = (motion: object): Graph => ({
    format: 'monolith-join-graph-v2', dataset: 'motion', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m', 'pin'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
      { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], motion },
      { id: 'fit_q', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
      { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
    ],
  } as unknown as Graph);
  const editQ = (g: Graph): Graph => { const out = structuredClone(g); must(must(out.joins[2], 'fit_q').inputs?.[0], 'input').how.distance = 6; return out; };
  return { project, samples, graph, editQ };
}

test('an actuate sweeps the region its motion travels, a translate or a turn about its pivot, and an unbounded motion fails closed', () => {
  const { project, graph, editQ } = motionFixture();
  for (const motion of [{ kind: 'translate', dir: '+x', distance: 100 }, { kind: 'hinge', axis: '+y', through: { occ: ['pin'] }, angle: 180 }, { kind: 'turn', axis: '+y', pivot: { part: { occ: ['pin'] }, at: [0.5, 0.5, 0.5] }, angle: 180 }]) {
    const g = graph(motion), scoped = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
    assert.equal(scoped.mode, 'scoped', motion.kind);
    assert.ok(scoped.spatialJoins.has('slide'), `the ${motion.kind} actuate reaches the edited join`);
    assert.ok(!scoped.joins.has('far_j'));
  }
  const short = graph({ kind: 'translate', dir: '+x', distance: 5 });
  assert.ok(!computeSpatialScope(project, short, editQ(short), { seedJoins: ['fit_q'] }).joins.has('slide'), 'a short travel stays clear of the edit');
  const unbounded = graph({ kind: 'translate', dir: '+x' }), edited = structuredClone(unbounded);
  must(edited.joins[1], 'slide').name = 'Slide';
  assert.deepEqual([computeSpatialScope(project, unbounded, edited, { seedJoins: ['slide'] }).mode, computeSpatialScope(project, unbounded, edited, { seedJoins: ['slide'] }).reason], ['full', 'motion-bounds-missing']);
  assert.ok(computeSpatialScope(project, unbounded, editQ(unbounded), { seedJoins: ['fit_q'] }).spatialJoins.has('slide'), 'an unbounded actuate elsewhere is kept in scope');
});

test('an edit of a move that continues a page is checked in a build that plays the page', () => {
  const box = (x: number) => ({ min: [x, 0, 0] as [number, number, number], max: [x + 10, 10, 10] as [number, number, number] }), world = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const occ = new Map(['frame', 'plate', 'spacer'].map((id, i) => [id, { occId: id, name: id, path: ['Root:1', id + ':1'], box: box(i * 200), center: [0, 0, 0], world }]));
  const samples = ['off,a', 'on,a', 'off,b'].map(key => { const occIds = new Set(['frame', 'plate', ...(key.startsWith('on') ? ['spacer'] : [])]); return { key, label: key, family: key, code: key, stored: true, params: { key }, occIds, seat: (id: string) => occIds.has(id) ? occ.get(id) : undefined, seatsHash: key }; });
  const project = { dataset: 'pages', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  const graph = (distance: number, continues?: string): Graph => ({
    format: 'monolith-join-graph-v2', dataset: 'pages', rev: 1, positions: {}, presentation: { steps: continues ? { move: { continues } } : {} },
    joins: [
      { id: 'unit', verb: 'join', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
      { id: 'look', verb: 'inspect', base: { result: 'unit' }, parts: [{ occ: ['spacer'] }] },
      { id: 'move', verb: 'actuate', base: { result: 'unit' }, parts: [{ occ: ['plate'] }], motion: { kind: 'translate', dir: '+z', distance } },
    ],
  } as unknown as Graph);
  const checked = (continues?: string): string[] => { const scope = computeSpatialScope(project, graph(10, continues), graph(15, continues), { seedJoins: ['move'] }); assert.equal(scope.mode, 'scoped', scope.reason); return scope.samples.map(s => s.key).sort(); };
  assert.deepEqual([checked(), checked('look')], [['off,a'], ['off,a', 'on,a']]);
});

test('an open failure keeps its family in scope through deduplication, and a failure outside any join or build is global', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 }), plain = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  assert.equal(plain.samples.length, 1, 'identical builds deduplicate to one');
  const forced = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceFamilies: ['G', 'F'] });
  assert.deepEqual([...forced.families].sort(), ['F', 'G']);
  assert.ok(forced.samples.some(s => s.key === 'g1'), 'the check sample of the failing family is kept');
  assert.equal(computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceFamilies: ['gone'] }).reason, 'open-failure-family-missing');
  const open = openFailuresOf(project, g, [{ join: 'fit_q', sample: 'g1' }, { join: 'slide', sample: 'f1, f2' }]);
  assert.deepEqual([[...open.joins].sort(), [...open.families].sort(), open.global], [['fit_q', 'slide'], ['F', 'G'], false]);
  assert.equal(openFailuresOf(project, g, [{ join: 'Build' }]).global, true, 'a chapter name is no join');
  assert.equal(openFailuresOf(project, g, [{ join: 'fit_q', sample: 'unknown build' }]).global, true, 'an unknown build is global');
  // A copy offence names a step: its finding names the join that step belongs to.
  const model = { graph: g, steps: [{ key: 'js_fit_q', join: 'fit_q' }] } as unknown as GraphModel, offence = (where: object) => findingOf({ code: 'COPY_INVALID', message: '', where } as Parameters<typeof findingOf>[0], 'copy', model);
  assert.deepEqual([{ path: 'pages[0].title', step: 'js_fit_q_b2' }, { path: 'stages["build"].label' }].map(where => { const { joins, global } = openFailuresOf(project, g, [offence(where)]); return [[...joins], global]; }), [[['fit_q'], false], [[], true]]);
});

test('a sample whose signature changed or a recombination of known parts fails closed, and narration parts count as the build\'s parts', () => {
  const { project, samples } = motionFixture();
  const sig = (list: typeof samples) => Object.fromEntries(list.map(s => [s.key, sampleSig(project, s as never)]));
  const baseline: Parameters<typeof diffBaselineSamples>[1] & object = { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c', directionalHash: 'd', samples: sig(samples), openFailureJoins: [] };
  assert.equal(diffBaselineSamples(project, baseline, samples as never).newSamples.size, 0);
  const relabelled = samples.map(s => s.key === 'f2' ? { ...s, label: 'renamed' } : s);
  assert.deepEqual([...diffBaselineSamples(project, baseline, relabelled as never).changedSamples], ['f2'], 'a relabel is a changed build');
  const recombined = diffBaselineSamples(project, { ...baseline, samples: sig(samples.slice(0, 2)) }, samples as never);
  assert.deepEqual([[...recombined.newSamples], recombined.newParts.size], [['g1'], 0], 'a recombination of seen parts names no new part');
  const narrated = [...samples.slice(0, 2), { ...must(samples[2], 'g1'), narration: new Map([['ghost', {}]]) }];
  assert.deepEqual([...diffBaselineSamples(project, { ...baseline, samples: sig(samples.slice(0, 2)) }, narrated as never).newParts], ['ghost']);
});

test('adding or deleting a join in a chapter that stays stays scoped, a new, emptied or reordered chapter is global', () => {
  const base: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'chapters', rev: 1, positions: {}, presentation: {},
    joins: [{ id: 'one', verb: 'join', chapter: 'Build', base: { part: { occ: ['a'] } }, inputs: [] }, { id: 'two', verb: 'join', chapter: 'Build', base: { result: 'one' }, inputs: [] }, { id: 'three', verb: 'join', chapter: 'Finish', base: { result: 'two' }, inputs: [] }],
  } as unknown as Graph;
  const after = (change: (g: Graph) => void): Graph => { const g = structuredClone(base); change(g); return g; };
  const add = (chapter: string, at = 2, walk?: unknown) => after(g => { g.joins.splice(at, 0, { id: 'new', verb: 'join', chapter, base: { result: 'one' }, inputs: [], ...(walk ? { walk } : {}) } as unknown as Graph['joins'][number]); });
  const kept = graphDiff(base, add('Build'));
  assert.deepEqual([kept.global, [...kept.joins]], [false, ['new']], 'a join added to an existing chapter is a scoped seed');
  const removed = graphDiff(base, after(g => { g.joins.splice(1, 1); }));
  assert.deepEqual([removed.global, [...removed.joins]], [false, ['two']], 'deleting a join its chapter outlives is scoped');
  assert.equal(graphDiff(base, add('Finish', 0)).global, false, 'declaring a join earlier keeps the walk, so the chapters keep their order');
  const dependencyMove = after(g => {
    must(g.joins[2], 'three').base = { part: { occ: ['q'] } };
    must(g.joins[0], 'one').base = { result: 'three' };
  });
  for (const [what, g] of [['new chapter', add('Other')], ['emptied chapter', after(g => { g.joins.splice(2, 1); })], ['chapters reordered in the walk', dependencyMove], ['added walk', add('Build', 2, 'early')]] as [string, Graph][])
    assert.deepEqual([graphDiff(base, g).global, graphDiff(base, g).reason], [true, 'chapter-or-walk-changed'], what);
});

test('view var and orientation link peers of an edited join come into scope without widening its builds', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 });
  g.vars = { shared: { type: 'view', value: 'FRONT', why: 'one stack view' } };
  g.presentation = { steps: { fit_q: { camera: { view: { var: 'shared' } } }, far_j: { camera: { view: { var: 'shared' } } }, slide: { camera: { orientationLink: { join: 'far_j', transform: 'identity' } } } } } as unknown as Graph['presentation'];
  const plain = computeSpatialScope(project, graph({ kind: 'translate', dir: '+x', distance: 5 }), editQ(graph({ kind: 'translate', dir: '+x', distance: 5 })), { seedJoins: ['fit_q'] });
  const linked = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  assert.ok(linked.joins.has('far_j') && linked.joins.has('slide'), 'the view var peer and the join linked to it follow');
  assert.equal(linked.samples.length, plain.samples.length);
  assert.ok(!linked.graphJoins.has('far_j'));
});

type Bounds = [number, number, number, number, number, number];
function boxProject(parts: Record<string, Bounds>, keys: string[] = ['s1', 's2', 's3']) {
  const ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const occs = new Map(Object.entries(parts).map(([id, [x0, y0, z0, x1, y1, z1]]) => [id, { occId: id, name: id, path: ['Root:1', id + ':1'], box: { min: [x0, y0, z0], max: [x1, y1, z1] }, center: [0, 0, 0], world: ident }]));
  const samples = keys.map(key => ({ key, label: key, family: key, code: key, stored: true, params: { k: key }, occIds: new Set(occs.keys()), seat: (id: string) => occs.get(id), seatsHash: key }));
  const project = { dataset: 'boxes', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map(samples.map(s => [s.family, s])), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  return { project, samples };
}
const boxGraph = (joins: unknown[], presentation: unknown = {}): Graph => ({ format: 'monolith-join-graph-v2', dataset: 'boxes', rev: 1, positions: {}, presentation, joins } as unknown as Graph);

test('a camera edit reaches chapter links, inherited followers and the join it links to, and each linked join keeps a build that activates it', () => {
  const { project } = boxProject({ a: [0, 0, 0, 10, 10, 10], b: [0, 0, 10, 10, 10, 20], c: [300, 0, 0, 310, 10, 10], d: [600, 0, 0, 610, 10, 10] });
  const joins = [
    { id: 'fit_b', verb: 'join', chapter: 'Main', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'fit_c', verb: 'join', chapter: 'Main', base: { part: { occ: ['c'] } }, inputs: [] },
    { id: 'fit_d', verb: 'join', chapter: 'Side', base: { part: { occ: ['d'] } }, inputs: [] },
  ];
  const editB = (g: Graph): Graph => {
    const out = structuredClone(g);
    must(must(out.joins[0], 'fit_b').inputs?.[0], 'input').how.distance = 6;
    return out;
  };
  const chapterLinked = boxGraph(joins, { chapters: { Side: { camera: { orientationLink: { join: 'fit_b', transform: 'identity' } } } } });
  assert.ok(computeSpatialScope(project, chapterLinked, editB(chapterLinked), { seedJoins: ['fit_b'] }).joins.has('fit_d'), 'a chapter default link follows its source');

  const inherited = boxGraph(joins, { steps: { fit_b: { camera: { view: 'FRONT', reason: 'front' } } } });
  const turned = structuredClone(inherited);
  must(turned.presentation.steps?.['fit_b']?.camera, 'camera').view = 'TOP';
  const carried = computeSpatialScope(project, inherited, turned);
  assert.equal(carried.mode, 'scoped');
  assert.ok(carried.joins.has('fit_c') && !carried.joins.has('fit_d'), 'the follower that carries the camera on comes in, another chapter does not');

  const linking = boxGraph(joins, { steps: { fit_d: { camera: { orientationLink: { join: 'fit_c', transform: 'identity' } } } } });
  const mirrored = structuredClone(linking);
  must(mirrored.presentation.steps?.['fit_d']?.camera?.orientationLink, 'link').transform = 'mirror-yz';
  assert.ok(computeSpatialScope(project, linking, mirrored).joins.has('fit_c'), 'the link target of a changed linked camera stays in scope');

  const guarded = boxGraph([...joins.slice(0, 2), { ...joins[2], verb: 'actuate', returns: true, motion: { kind: 'translate', dir: '+z', distance: 1 } }], { steps: { fit_d: { camera: { orientationLink: { join: 'fit_b', transform: 'identity' } } } } });
  const scoped = computeSpatialScope(project, guarded, editB(guarded), { seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.joins.has('fit_d'), 'a move whose camera is linked to the edited join comes in');
  assert.ok(scoped.samples.length < scoped.totalBuilds);
});

test('a motion over parts an earlier one-way motion moved fails closed, and the old graph reads its own units', () => {
  const { project } = boxProject({ a: [0, 0, 0, 10, 10, 10], m: [0, 0, 10, 10, 10, 20], p: [200, 0, 0, 210, 10, 10], q: [200, 0, 10, 210, 10, 20], det: [0, 100, 0, 10, 110, 10], far: [900, 900, 0, 910, 910, 10] });
  const joins = (returns: boolean) => [
    { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], ...(returns ? { returns: true } : {}), motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'lift', verb: 'actuate', base: { result: 'slide' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+z', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ];
  const longer = (g: Graph): Graph => {
    const out = structuredClone(g);
    must(must(out.joins[2], 'lift').motion, 'motion').distance = 6;
    return out;
  };
  const oneWay = boxGraph(joins(false));
  assert.deepEqual([computeSpatialScope(project, oneWay, longer(oneWay)).mode, computeSpatialScope(project, oneWay, longer(oneWay)).reason], ['full', 'chained-motion']);
  const returning = boxGraph(joins(true));
  assert.equal(computeSpatialScope(project, returning, longer(returning)).mode, 'scoped', 'a motion that goes back leaves its parts where the next one finds them');

  const units = (liftBase: string) => boxGraph([
    { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'fit_q', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'lift', verb: 'actuate', base: { result: liftBase }, returns: true, motion: { kind: 'translate', dir: '+y', distance: 100 } },
    { id: 'det_j', verb: 'join', base: { part: { occ: ['det'] } }, inputs: [] },
  ]);
  const moved = computeSpatialScope(project, units('fit_m'), units('fit_q'));
  assert.equal(moved.mode, 'scoped');
  assert.ok(moved.joins.has('det_j'), 'the old sweep of the unit lift carried before the edit reaches the detector');
});

test('an exact failing build stays in scope through deduplication, while a family-only failure keeps its family', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 });
  const open = openFailuresOf(project, g, [{ join: 'fit_q', sample: 'g1' }, { join: 'slide', sample: 'f1, f2' }, { join: 'fit_q', sample: 'F' }]);
  assert.deepEqual([[...open.samples].sort(), [...open.families].sort()], [['f1', 'f2', 'g1'], ['F', 'G']]);
  assert.equal(openFailuresOf(project, g, [{ join: 'fit_q', sample: 'F' }]).samples.size, 0, 'a family name names no single build');
  const plain = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  const forced = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceSamples: ['f2'] });
  assert.ok(!plain.samples.some(s => s.key === 'f2') && forced.samples.some(s => s.key === 'f2'), 'the failing f2 survives beside its identical f1');
  assert.equal(computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceSamples: ['gone'] }).reason, 'open-failure-sample-missing');
});

test('a new build names the existing parts it moves, and any new build that adds nothing new fails closed', () => {
  const { project, samples } = motionFixture();
  const sig = (list: readonly { key: string }[]) => Object.fromEntries(list.map(s => [s.key, sampleSig(project, s as never)]));
  const baseline: Parameters<typeof diffBaselineSamples>[1] & object = { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c', directionalHash: 'd', samples: sig(samples.slice(0, 2)), openFailureJoins: [] };
  const g1 = must(samples[2], 'g1');
  const shifted = { ...must(project.occ.get('m'), 'm'), world: [[1, 0, 0, 40], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
  const movedSeat = { ...g1, seat: (id: string) => id === 'm' ? shifted : g1.seat(id) };
  const moved = diffBaselineSamples(project, baseline, [...samples.slice(0, 2), movedSeat] as never);
  assert.deepEqual([[...moved.newParts], moved.hasUnscopedNewSample], [['m'], false], 'a bracket moved in the new size seeds its joints');
  const ghost = { ...g1, narration: new Map([['ghost', {}]]) };
  const recombined = { ...g1, key: 'g2', label: 'g2', code: 'g2', seatsHash: 'g2' };
  const mixed = diffBaselineSamples(project, baseline, [...samples.slice(0, 2), ghost, recombined] as never);
  assert.deepEqual([[...mixed.newParts], mixed.hasUnscopedNewSample], [['ghost'], true], 'one recombined build fails closed beside one that adds a part');
});

test('uses resolves a chapter camera mirror plane var to its plane', () => {
  const authored = boxGraph([{ id: 'one', verb: 'join', chapter: 'Frame', base: { part: { occ: ['a'] } }, inputs: [] }], { chapters: { Frame: { camera: { view: { var: 'side', mirror: { var: 'flip' } } } } } });
  authored.vars = { side: { type: 'view', value: 'FRONT', why: 'the open side' }, flip: { type: 'plane', value: 'YZ', why: 'the far side mirrors it' } };
  const resolved = structuredClone(authored);
  must(resolved.presentation.chapters?.['Frame']?.camera, 'camera').view = 'BACK';
  const model = { graph: resolved, samples: [], project: { checkSamples: new Map() } } as unknown as GraphModel;
  const users = (usesOf(model, authored, { var: 'flip' })['users'] as { items: unknown[] }).items;
  assert.deepEqual(users, [{ chapter: 'Frame', field: 'camera.view.mirror', resolves: 'YZ' }]);
});

test('presentation-only edits stay scoped even when downstream actuates are chained, and zero-angle workingFrame does not trigger chained-motion', () => {
  const { project } = boxProject({ a: [0, 0, 0, 10, 10, 10], m: [0, 0, 10, 10, 10, 20], far: [900, 900, 0, 910, 910, 10] });
  const baseJoins = (wfAngle: number) => [
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: wfAngle }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'lift', verb: 'actuate', base: { result: 'slide' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+z', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ];
  const zeroWf = boxGraph(baseJoins(0), { steps: { fit_m: { title: 'Fit M' } } });
  const titled = structuredClone(zeroWf);
  must(titled.presentation.steps?.['fit_m'], 'step').title = 'Fit M cleanly';
  const presScope = computeSpatialScope(project, zeroWf, titled, { presentationSeeds: ['fit_m'] });
  assert.deepEqual([presScope.mode, presScope.reason, [...presScope.joins]], ['scoped', 'presentation-edit', ['fit_m']]);
  const noopPres = computeSpatialScope(project, zeroWf, zeroWf, { presentationSeeds: ['fit_m'] });
  assert.deepEqual([noopPres.mode, noopPres.reason, [...noopPres.joins]], ['scoped', 'presentation-edit', ['fit_m']]);
  const openSeedScope = computeSpatialScope(project, zeroWf, titled, { seedJoins: ['lift'] });
  assert.deepEqual([openSeedScope.mode, openSeedScope.reason], ['full', 'chained-motion'], 'an open mechanical seed still fails closed on chained motion');

  const mechGraph = boxGraph([
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: 0 }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ]);
  const mechEdit = structuredClone(mechGraph);
  must(must(mechEdit.joins[1], 'slide').motion, 'motion').distance = 8;
  assert.equal(computeSpatialScope(project, mechGraph, mechEdit).mode, 'scoped', 'zero-angle workingFrame leaves parts at their CAD seats');

  const rotatedGraph = boxGraph([
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: 90 }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ]);
  const rotatedEdit = structuredClone(rotatedGraph);
  must(must(rotatedEdit.joins[1], 'slide').motion, 'motion').distance = 8;
  assert.deepEqual([computeSpatialScope(project, rotatedGraph, rotatedEdit).mode, computeSpatialScope(project, rotatedGraph, rotatedEdit).reason], ['full', 'chained-motion']);
});

type Obj = Record<string, unknown>;
interface Harness { dataset: string; root: string; rev: () => number; run: (req: Obj) => Promise<Obj & { ok: boolean }>; close: () => void }
/**
 * A project of its own in a scratch folder: a bracket (one of two, by the side), a cap and a collar on a plate, and far
 * away an insert (one of two) in its housing. Four builds, three joins.
 */
function harness(): Harness {
  const dataset = 'scope-harness', root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-scope-')), model = path.join(root, 'project', 'model');
  const json = (file: string, doc: unknown): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(doc)); };
  const parts: [occ: string, group: string, at: number[], half: number[]][] = [
    ['occ_base', 'Main:1', [0, 0, 0], [10, 10, 5]], ['occ_opt_a', 'OptA:1', [0, 0, 15], [5, 5, 5]], ['occ_opt_b', 'OptB:1', [0, 0, 15], [5, 5, 5]], ['occ_cap', 'Main:1', [0, 0, 26], [5, 5, 3]], ['occ_collar', 'Main:1', [0, 0, 34], [5, 5, 2]],
    ['occ_far_base', 'Far:1', [500, 500, 0], [10, 10, 5]], ['occ_far_x', 'FarX:1', [500, 500, 15], [5, 5, 5]], ['occ_far_y', 'FarY:1', [500, 500, 15], [5, 5, 5]],
  ];
  json(path.join(root, 'project', 'project.json'), { format: 'builder-project-v1', id: dataset, registry: { projectLabel: 'Scope', label: 'Scope', instanced: true }, settings: {} });
  json(path.join(model, 'manifest.json'), { main: { doc: dataset, variant: dataset, objects: {}, parts: parts.map(([occId, group, [x = 0, y = 0, z = 0]]) => ({ occId, geomId: `geo_${occId}`, componentId: `cmp_${occId}`, name: occId, comp: occId, rel: [group, `${occId}:1`], path: `Root:1+${group}+${occId}:1`, m: [1, 0, 0, x / 10, 0, 1, 0, y / 10, 0, 0, 1, z / 10, 0, 0, 0, 1], c: [x, y, z] })) } });
  json(path.join(model, 'appearances.json'), {});
  fs.writeFileSync(path.join(model, 'shared.glb'), '');
  json(path.join(model, 'derived', 'bbox_index.json'), { format: 'monolith-studio-bbox-index-v2', geometries: Object.fromEntries(parts.map(([occ, , , half]) => [`geo_${occ}`, { objects: [], nodes: [], bounds: [half.map(v => -v), half], extentsMm: half.map(v => v * 2), vertices: 8, triangles: 12 }])) });
  const axes = { side: { A: 'occ_opt_a', B: 'occ_opt_b' }, far: { X: 'occ_far_x', Y: 'occ_far_y' } };
  json(path.join(model, 'decision_matrix.json'), {
    version: 1, dimensions: [], sections: [{ id: 'OPT', label: 'Options' }, { id: 'PARTS', label: 'Parts' }],
    axes: Object.entries(axes).map(([id, codes]) => ({ id, label: id, values: Object.keys(codes).map((code, i) => ({ code, label: code, ...(i ? {} : { default: true }) })) })),
    rows: Object.entries(axes).flatMap(([axis, codes]) => Object.entries(codes).flatMap(([code, occ]) => [
      { id: `opt_${axis}_${code}`, name: `option:${axis}.${code}`, section: 'OPT', kind: 'option', optAxis: axis, optCode: code, cells: {} },
      { id: `sub_${axis}_${code}`, name: occ, section: 'PARTS', kind: 'subassembly', occurrences: [occ], cells: { [axis]: Object.fromEntries(Object.keys(codes).map(other => [other, other === code ? 'need' : 'out'])) } },
    ])),
  });
  const env: Record<string, string> = { BUILDER_PROJECTS: 'project', JOINS_STORE_DIR: 'store', JOINS_SEQUENCE_DIR: 'served', MONOLITH_STUDIO_REVISION_DIR: 'revs', MONOLITH_STUDIO_STATE_ROOT: 'state', JOINS_DEFLECTION_FILE: 'deflection.json' };
  const saved = Object.keys(env).map(name => [name, process.env[name]] as const);
  for (const [name, own] of Object.entries(env)) process.env[name] = path.join(root, own);
  const place = (occ: string[], distance: number) => ({ part: { occ }, how: { kind: 'place', dir: '+z', distance } });
  const graph = {
    format: 'monolith-join-graph-v2', dataset, rev: 0, positions: {}, presentation: { steps: { mount: { title: 'Fit the bracket and cap' }, cap_lock: { title: 'Seat the collar' }, far_mount: { title: 'Mount the far insert' } } },
    joins: [
      { id: 'mount', verb: 'join', chapter: 'Main Assembly', base: { part: { occ: ['occ_base'] } }, inputs: [place(['occ_opt_a', 'occ_opt_b'], 20), place(['occ_cap'], 25)] },
      { id: 'cap_lock', verb: 'join', chapter: 'Main Assembly', base: { result: 'mount' }, inputs: [place(['occ_collar'], 15)] },
      { id: 'far_mount', verb: 'join', chapter: 'Far Module', base: { part: { occ: ['occ_far_base'] } }, inputs: [place(['occ_far_x', 'occ_far_y'], 20)] },
    ],
  } as unknown as Graph;
  let { rev } = commitGraph(dataset, 0, () => graph, { op: 'fixture', reason: 'Seed the scope harness.' });
  return {
    dataset, root, rev: () => rev,
    async run(req) {
      const answer = await handle({ dataset, ...req } as Parameters<typeof handle>[0]);
      if (answer.ok && typeof answer['rev'] === 'number') rev = answer['rev'];
      return answer;
    },
    close() {
      for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
/** A test on a harness of its own. */
const onHarness = (name: string, work: (h: Harness) => Promise<void>): void => { void test(name, async () => { const h = harness(); try { await work(h); } finally { h.close(); } }); };
const ran = async (h: Harness, req: Obj): Promise<Obj> => { const answer = await h.run(req); assert.equal(answer.ok, true, JSON.stringify(answer['problems'] ?? answer['error'])); return answer; };
const retitle = (h: Harness, title: string): Promise<Obj> => ran(h, { op: 'set-text', id: 'mount', title, expectedRev: h.rev(), reason: 'An edit of one join' });

const dig = (v: unknown, ...keys: (string | number)[]): unknown => keys.reduce<unknown>((o, k) => o !== null && typeof o === 'object' ? (o as Record<string | number, unknown>)[k] : undefined, v);
const scopeOf = (a: unknown): Obj => dig(a, 'scope') as Obj;
const editBaseline = (dataset: string, change: (b: Obj) => void): void => {
  const file = storePaths(dataset).scope, b = JSON.parse(fs.readFileSync(file, 'utf8')) as Obj;
  change(b);
  fs.writeFileSync(file, JSON.stringify(b));
};
const NO_OPEN_FAILURES = { openFailureJoins: [], openFailureFamilies: [], openFailureSamples: [], hasGlobalFailure: false };
const clearFailures = (b: Obj): void => { Object.assign(b, NO_OPEN_FAILURES); };

onHarness('a full gate checks the graph once, and every physical input is part of the identity of the proof', async h => {
  const savedCadRoot = process.env['JOINS_CAD_SOURCE_ROOT'];
  try {
    const beforeFresh = checkCounters.fresh;
    await ran(h, { op: 'gate', scope: 'full' });
    assert.equal(checkCounters.fresh - beforeFresh, 1, 'one check for the invariants and the guide');

    const project = await loadProject(h.dataset);
    const baseId = proofInputIdentity(project);
    assert.equal(proofInputIdentity(project), baseId, 'memoized proofInputIdentity is stable when inputs are unchanged');

    const omFile = path.join(storePaths(h.dataset).dir, 'omissions.json');
    fs.writeFileSync(omFile, JSON.stringify({ rev: 1, omissions: [] }));
    const afterOmission = proofInputIdentity(project);
    assert.notEqual(afterOmission, baseId, 'omissions change invalidates proofInputIdentity');

    const cadRoot = h.root;
    const stepFile = path.join(cadRoot, 'part.step');
    const stepContent = 'ISO-10303-21;\nEND-ISO-10303-21;\n';
    fs.writeFileSync(stepFile, stepContent);
    const stepSha = crypto.createHash('sha256').update(stepContent).digest('hex');
    const modelDir = path.join(cadRoot, 'project', 'model');
    fs.writeFileSync(path.join(modelDir, 'cad_sources.json'), JSON.stringify({
      schema: 'studio-cad-sources-v1',
      files: { 'part.step': { name: 'part.step', sha256: stepSha } },
      occurrences: { occ_base: { file: 'part.step', path: 'Root:1+BasePlate:1' } },
    }));
    process.env['JOINS_CAD_SOURCE_ROOT'] = cadRoot;
    const withCad = proofInputIdentity(project);
    assert.notEqual(withCad, afterOmission, 'adding cad_sources.json and CAD root invalidates memoized sources');
    assert.equal(proofInputIdentity(project), withCad, 'memoized native CAD sources stay stable');

    fs.writeFileSync(stepFile, stepContent + '/* edited */\n');
    assert.notEqual(proofInputIdentity(project), withCad, 'editing a discovered CAD STEP file invalidates proofInputIdentity');
  } finally {
    if (savedCadRoot === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT']; else process.env['JOINS_CAD_SOURCE_ROOT'] = savedCadRoot;
  }
});

onHarness('only a full gate writes the verified baseline, and open failures, inputs, matrix and samples steer the next scope', async h => {
  await ran(h, { op: 'build', expectedRev: h.rev(), scope: 'full' });
  assert.equal(fs.existsSync(storePaths(h.dataset).scope), false, 'build never writes the gate baseline');
  await ran(h, { op: 'compile', write: true, arrivals: false });
  assert.equal(fs.existsSync(storePaths(h.dataset).scope), false, 'compile never writes the gate baseline');
  const noBaseline = await h.run({ op: 'gate' });
  assert.deepEqual([scopeOf(noBaseline)['mode'], scopeOf(noBaseline)['reason']], ['full', 'no-baseline'], 'a served guide is no verified baseline');
  const written = must(readScopeBaseline(h.dataset), 'baseline');
  assert.ok(written.nonMatrixContentHash && written.proofInputIdentity && Array.isArray(written.openFailureJoins) && Array.isArray(written.openFailureSamples) && typeof written.hasGlobalFailure === 'boolean');
  const before = fs.readFileSync(storePaths(h.dataset).scope, 'utf8');
  await ran(h, { op: 'compile', write: true, arrivals: false });
  assert.equal(fs.readFileSync(storePaths(h.dataset).scope, 'utf8'), before, 'a later compile leaves the baseline as the gate wrote it');

  const gateWith = async (change: (b: Obj) => void): Promise<Obj> => { editBaseline(h.dataset, change); return scopeOf(await h.run({ op: 'gate' })); };
  const clean = NO_OPEN_FAILURES;
  const open = await gateWith(b => { Object.assign(b, clean, { openFailureJoins: ['far_mount'] }); });
  assert.equal(open['mode'], 'scoped', JSON.stringify(open));
  assert.ok((open['joins'] as string[]).includes('far_mount'), 'an open failure of the baseline revision is checked again with no edit');
  await retitle(h, 'Seat the bracket');
  const edited = await gateWith(b => { Object.assign(b, clean); });
  assert.equal(edited['mode'], 'scoped', JSON.stringify(edited));
  assert.ok((edited['joins'] as string[]).includes('mount') && !(edited['joins'] as string[]).includes('far_mount'), 'a clean baseline scopes to the edit');
  const cases: [string, (b: Obj) => void][] = [
    ['open-global-failure', b => { Object.assign(b, clean, { hasGlobalFailure: true }); }],
    ['project-inputs-changed', b => { Object.assign(b, clean, { nonMatrixContentHash: 'other' }); }],
    ['project-inputs-changed', b => { Object.assign(b, clean, { directionalHash: 'other' }); }],
    ['project-inputs-changed', b => { Object.assign(b, clean, { proofInputIdentity: 'other' }); }],
    ['matrix-changed', b => { Object.assign(b, clean, { contentHash: 'other' }); }],
    ['samples-removed', b => { Object.assign(b, clean); (b['samples'] as Obj)['side=Z'] = 'gone'; }],
    ['samples-changed', b => { Object.assign(b, clean); const s = b['samples'] as Obj; s[must(Object.keys(s)[0], 'sample')] = 'other'; }],
    ['new-samples-unscoped', b => { Object.assign(b, clean); const s = b['samples'] as Obj; delete s[must(Object.keys(s)[0], 'sample')]; }],
    ['no-baseline', b => { Object.assign(b, clean, { format: 'monolith-join-scope-v1' }); }],
    ['no-baseline', b => { Object.assign(b, clean); delete b['openFailureJoins']; }],
    ...['openFailureFamilies', 'openFailureSamples', 'hasGlobalFailure', 'proofInputIdentity', 'nonMatrixContentHash'].map((field): [string, (b: Obj) => void] => ['no-baseline', b => { Object.assign(b, clean); delete b[field]; }]),
  ];
  for (const [reason, change] of cases) {
    const fresh = must(readScopeBaseline(h.dataset), 'baseline');
    editBaseline(h.dataset, b => Object.assign(b, fresh, { rev: written.rev, graphSha: written.graphSha }));
    const got = await gateWith(change);
    assert.deepEqual([got['mode'], got['reason']], ['full', reason]);
  }
  fs.rmSync(storePaths(h.dataset).scope);
  assert.equal(scopeOf(await h.run({ op: 'gate' }))['reason'], 'no-baseline');
});

onHarness('a scoped compile marks out-of-scope joins unchecked, never proven, and its receipt never answers a full read', async h => {
  await ran(h, { op: 'gate' });
  editBaseline(h.dataset, clearFailures);
  await retitle(h, 'Seat the bracket');
  const scopedRev = h.rev();
  const report = await ran(h, { op: 'compile', report: 'full', arrivals: false });
  assert.equal(dig(report, 'scope', 'mode'), 'scoped');
  const far = (dig(report, 'steps') as Obj[]).filter(st => st['join'] === 'far_mount');
  assert.ok(far.length && far.every(st => st['check'] === 'unchecked'), 'a join outside the scope is not clear');
  assert.notEqual(dig(report, 'physical', 'status'), 'proven');
  assert.notEqual(dig(report, 'lintScope', 'model'), 'every join');
  const summary = await h.run({ op: 'compile', arrivals: false });
  assert.equal(dig(summary, 'scope', 'mode'), 'scoped');
  assert.notEqual(dig(summary, 'verdict'), 'pass');
  await retitle(h, 'Seat the bracket again');
  const past = await h.run({ op: 'compile', rev: scopedRev, write: false, arrivals: false });
  assert.equal(dig(past, 'kept'), undefined, 'a scoped receipt never satisfies a full read');
  assert.equal(dig(past, 'regenerated'), true);
});

onHarness('a scoped gate reports the same coverage whether the checked graph is warm or cold', async h => {
  await ran(h, { op: 'gate' });
  editBaseline(h.dataset, clearFailures);
  await retitle(h, 'Seat the bracket');
  const pick = (a: Obj) => ['scope', 'steps', 'guideSha', 'findings', 'invariants', 'physical'].map(field => a[field]);
  const cold = await h.run({ op: 'gate' });
  assert.equal(dig(cold, 'scope', 'mode'), 'scoped');
  await ran(h, { op: 'report' });
  const warm = await h.run({ op: 'gate' });
  assert.deepEqual(pick(warm), pick(cold));
  const receipt = JSON.parse(must(fs.readFileSync(reportsFile(storePaths(h.dataset).history), 'utf8').trim().split('\n').at(-1), 'its receipt')) as unknown;
  assert.equal(dig(receipt, 'summary', 'scope', 'mode'), 'scoped');
});

onHarness('check of a proposal measures the joins it changes, every join only when scope full is asked for, and none for words alone', async h => {
  const measured = async (req: Obj): Promise<string[]> => [...new Set(((await ran(h, { op: 'check', timeoutMs: 20000, arrivalTimeoutMs: 20000, ...req }))['results'] as Obj[] | undefined ?? []).map(r => String(r['join'])))].sort();
  const title = [{ op: 'set-text', id: 'mount', title: 'Proposed title' }], every = ['cap_lock', 'far_mount', 'mount'];
  for (const config of [{}, { config: 'all' }]) {
    assert.deepEqual(await measured({ propose: title, ...config }), []);
    assert.deepEqual(await measured({ propose: title, scope: 'full', ...config }), every);
  }
  assert.deepEqual(await measured({ propose: [{ op: 'edit', id: 'mount', set: { chapter: 'Elsewhere' } }] }), ['mount'], 'a fallback to full keeps the touched joins');
});

onHarness('a scoped compile of every join in fewer builds is scoped, never proven or passed', async h => {
  await ran(h, { op: 'delete', id: 'far_mount', expectedRev: h.rev(), reason: 'One module only' });
  await ran(h, { op: 'gate' });
  editBaseline(h.dataset, clearFailures);
  await retitle(h, 'Seat the bracket');
  const report = await ran(h, { op: 'compile', report: 'full', arrivals: false });
  assert.equal(dig(report, 'scope', 'mode'), 'scoped');
  assert.ok((dig(report, 'steps') as Obj[]).every(st => st['join'] === 'mount' || st['join'] === 'cap_lock'));
  assert.ok((dig(report, 'scope', 'impactedBuilds') as number) < (dig(report, 'scope', 'totalBuilds') as number));
  assert.ok(['scoped', 'incomplete'].includes(String(dig(report, 'physical', 'status'))), String(dig(report, 'physical', 'status')));
  assert.notEqual(dig(await h.run({ op: 'compile', arrivals: false }), 'verdict'), 'pass');
});

onHarness('a past compile receipt without a full scope never answers a full read', async h => {
  const pastRev = h.rev(), history = storePaths(h.dataset).history;
  await retitle(h, 'Seat the bracket');
  appendReportReceipt(history, 'compile', pastRev, null, { format: 'monolith-join-compile-summary-v1', graphRev: pastRev, verdict: 'pass', steps: 1 });
  const past = await ran(h, { op: 'compile', rev: pastRev, write: false, arrivals: false });
  assert.deepEqual([dig(past, 'kept'), dig(past, 'regenerated')], [undefined, true]);
});

test('a write tells the same reach whether the checked graph is warm or cold', async () => {
  const collar = (distance: number): Obj => ({ op: 'edit', id: 'cap_lock', set: { inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance } }] } });
  for (const edit of [collar(16), { op: 'set-text', id: 'mount', title: 'Seat the bracket' }]) {
    const write = async (warm: boolean): Promise<Obj[]> => {
      const h = harness();
      try {
        await ran(h, warm ? { op: 'report' } : { op: 'check', propose: [collar(17)], scope: 'full', geometry: false });
        const fresh = checkCounters.fresh, answer = await ran(h, { ...edit, expectedRev: h.rev(), reason: 'One edit' });
        if (warm) assert.equal(checkCounters.fresh, fresh, 'the write reads the warm checked graph');
        return ['scope', 'affectedStages', 'stageContinuity'].map(field => answer[field] as Obj);
      } finally { h.close(); }
    };
    const cold = await write(false), [scope] = cold;
    assert.deepEqual(await write(true), cold);
    assert.equal(scope?.['mode'], 'scoped');
    assert.ok(Number(scope['impactedBuilds']) < Number(scope['totalBuilds']), 'it stays selective');
  }
});

onHarness('a finding of a join outside the scope is left to the full gate', async h => {
  const bogus = [-0.209114, 0.181556, 0.465873, 0.8404] as [number, number, number, number];
  const seeded = commitGraph(h.dataset, h.rev(), g => ({
    ...g,
    presentation: {
      ...g.presentation,
      steps: {
        ...g.presentation.steps,
        far_mount: { ...g.presentation.steps?.['far_mount'], camera: { view: { r: bogus }, reason: 'Legacy stored turn' } },
      },
    },
  }), { op: 'fixture', reason: 'Seed stored off-axis view on far_mount.' });
  const fullFirst = await h.run({ op: 'gate', scope: 'full' });
  assert.equal(scopeOf(fullFirst)['mode'], 'full');
  const turned = (a: Obj): boolean => (dig(a, 'findings', 'first') as Obj[]).some(f => f['code'] === 'VIEW_NOT_GIZMO' && f['join'] === 'far_mount');
  assert.ok(turned(fullFirst));
  editBaseline(h.dataset, clearFailures);
  await ran(h, { op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: seeded.rev, reason: 'Edit unrelated join' });
  const scoped = await h.run({ op: 'gate' });
  assert.equal(scopeOf(scoped)['mode'], 'scoped', JSON.stringify(scopeOf(scoped)));
  assert.ok(!(scopeOf(scoped)['joins'] as string[]).includes('far_mount'));
  assert.ok(!turned(scoped));
  const fullAgain = await h.run({ op: 'gate', scope: 'full' });
  assert.equal(scopeOf(fullAgain)['mode'], 'full');
  assert.ok(turned(fullAgain));
});
