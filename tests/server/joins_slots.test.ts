import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import type { Track } from '../../server/joins/compile.ts';
import { compileGraph, scheduleSlots, unifyTransforms } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Join, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildMechanics, buildModel, finishModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const track = (cfg: string, target: string, slot: number, extra: Partial<Track> = {}): Track => ({
  id: `t_b_${target}`, target, channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 10], to: [0, 0, 0], set: `mv_b_${slot}`, slot, cfg, ...extra,
});

test('a piece one configuration lacks shifts no shared piece: one move order over every configuration', () => {
  // The selected nut n1 exists only in A. B numbers its moves from 0, so its shared nuts stand one slot earlier.
  const tracks = [track('A', 'n1', 0), track('A', 'n2', 1), track('A', 'n3', 2), track('B', 'n2', 0), track('B', 'n3', 1)];
  assert.equal(scheduleSlots('b', tracks), null);
  assert.deepEqual(tracks.map(t => `${t.cfg}:${t.target}:${t.slot}:${t.set}`), ['A:n1:0:mv_b_0', 'A:n2:1:mv_b_1', 'A:n3:2:mv_b_2', 'B:n2:1:mv_b_1', 'B:n3:2:mv_b_2']);
});

test('pieces moving together in one configuration stay one move, and a configuration-only piece takes its place in the order', () => {
  // B's own nut m2 goes in with n2. A has n1 first.
  const tracks = [track('A', 'n1', 0), track('A', 'n2', 1), track('B', 'n2', 0), track('B', 'm2', 0), track('B', 'n3', 1), track('A', 'n3', 2)];
  assert.equal(scheduleSlots('b', tracks), null);
  const slotOf = new Map(tracks.map(t => [`${t.cfg}:${t.target}`, t.slot]));
  assert.equal(slotOf.get('B:m2'), slotOf.get('B:n2'));
  assert.ok((slotOf.get('A:n1') ?? 9) < (slotOf.get('A:n2') ?? 0) && (slotOf.get('A:n2') ?? 9) < (slotOf.get('A:n3') ?? 0));
  assert.equal(slotOf.get('A:n2'), slotOf.get('B:n2'));
});

test('an order two configurations contradict is refused', () => {
  const tracks = [track('A', 'n1', 0), track('A', 'n2', 1), track('B', 'n2', 0), track('B', 'n1', 1)];
  assert.ok(scheduleSlots('b', tracks));
});

test('one configuration keeps its slots', () => {
  const tracks = [track('A', 'n1', 0), track('A', 'n2', 1), track('A', 'n3', 1)];
  assert.equal(scheduleSlots('b', tracks), null);
  assert.deepEqual(tracks.map(t => t.slot), [0, 1, 1]);
});

test('a strict order one configuration plays is refused where another plays the pieces together, also through a third', () => {
  assert.ok(scheduleSlots('b', [track('A', 'a', 0), track('A', 'b', 1), track('B', 'a', 0), track('B', 'b', 0)]));
  assert.ok(scheduleSlots('b', [track('A', 'a', 0), track('A', 'b', 1), track('B', 'a', 0), track('B', 'c', 0), track('C', 'c', 0), track('C', 'b', 0)]));
});

test('a stationary hold constrains no order and takes the slot of its part', () => {
  // The base's working frame rotation (no set) in both configurations would otherwise join their first moves.
  const hold = (cfg: string, target: string): Track => ({ id: `r_b_${target}`, target, channel: 'rotation', startMs: 0, durationMs: 500, from: [0, 0, 0, 1], to: [0, 0, 0, 1], slot: 0, cfg });
  const tracks = [hold('A', 'base'), track('A', 'a', 0), track('A', 'b', 1), hold('B', 'base'), track('B', 'b', 0), track('B', 'c', 1), hold('B', 'b')];
  assert.equal(scheduleSlots('b', tracks), null);
  assert.deepEqual(tracks.map(t => `${t.cfg}:${t.target}:${t.channel}:${t.slot}`), ['A:base:rotation:0', 'A:a:translation:0', 'A:b:translation:1', 'B:base:rotation:0', 'B:b:translation:1', 'B:c:translation:2', 'B:b:rotation:1']);
});

// Integrated through the resolver and the compiler: synthetic boxes stand in for CAD.
interface Part { id: string; at: Vec3; size: Vec3 }
function design(parts: Part[], configs: { key: string; parts: string[] }[]): Project {
  const occ = new Map(parts.map(p => {
    const half = p.size.map(v => v / 2) as Vec3;
    const o: Occurrence = { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.id}`, name: p.id, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box: { min: p.at.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: p.at.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
    return [p.id, o];
  }));
  const samples: Sample[] = configs.map(c => ({ key: `cfg=${c.key}`, params: { cfg: c.key }, family: `cfg=${c.key}`, label: c.key, code: c.key, evaluation: c.key, occIds: new Set(c.parts), seatsHash: c.key, stored: true, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined }));
  return { dataset: 'slots', projectId: 'slots', root: os.tmpdir(), occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'cfg', values: configs.map(c => c.key) }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
const parts: Part[] = [
  { id: 'plate', at: [0, 0, 0], size: [100, 100, 4] },
  { id: 'a', at: [-20, 0, 4.5], size: [5, 5, 5] }, { id: 'b', at: [0, 0, 4.5], size: [5, 5, 5] }, { id: 'c', at: [20, 0, 4.5], size: [5, 5, 5] },
];
function compiled(configs: { key: string; parts: string[] }[], frame: boolean) {
  const graph = emptyGraph('slots'), problems: Problem[] = [];
  const drop = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } });
  graph.joins = [
    { id: 'plate', verb: 'given', parts: [{ occ: ['plate'] }], chapter: 'Load', ...(frame ? { workingFrame: { axis: '+x', pivot: { part: { occ: ['plate'] }, point: [0, 0, 0] }, angle: 90 } } : {}) },
    { id: 'load', chapter: 'Load', base: { result: 'plate' }, inputs: [drop('a'), drop('b'), drop('c')] },
  ].map(j => normalizeJoin(j, problems) as Join);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { load: { title: 'Load the pieces', teaching: { batches: [[0, 1, 2]] } } } };
  const model = buildModel(design(parts, configs), graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const out = compileGraph(model);
  const doc = out.doc as unknown as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; tracks: (Track & { behaviors?: Record<string, unknown> })[] }[] }> } };
  const tracks = Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).filter(s => s.stepKey.startsWith('js_load')).flatMap(s => s.tracks);
  return { errors: out.errors, tracks };
}

test('a piece one configuration moves alone joins the staggered train another plays it in, in either processing order', () => {
  const sparse = { key: 'A', parts: ['plate', 'b'] }, dense = { key: 'B', parts: ['plate', 'a', 'b'] };
  const results = [compiled([sparse, dense], false), compiled([dense, sparse], false)];
  for (const { errors, tracks } of results) {
    assert.deepEqual(errors, []);
    const of = (id: string) => tracks.find(t => t.target === `occ|${id}` && t.channel === 'translation');
    assert.ok(of('a')?.xf, 'the dense configuration plays a train');
    assert.equal(of('b')?.xf, of('a')?.xf, 'its second piece is in the same transform');
    assert.equal(of('b')?.behaviors?.['staggerMs'], of('a')?.behaviors?.['staggerMs']);
    const order = of('a')?.behaviors?.['participantOrder'];
    if (order) assert.deepEqual(order, ['occ|a', 'occ|b']);
  }
  assert.deepEqual(results[0]?.tracks, results[1]?.tracks, 'the order configurations are processed in changes nothing');
});

test('a working frame keeps each configuration\'s ordered moves apart', () => {
  const { errors, tracks } = compiled([{ key: 'A', parts: ['plate', 'a', 'b'] }, { key: 'B', parts: ['plate', 'b', 'c'] }], true);
  assert.deepEqual(errors, []);
  const setOf = (id: string) => tracks.find(t => t.target === `occ|${id}` && t.channel === 'translation')?.set;
  assert.ok(setOf('a') && setOf('b') && setOf('c'));
  assert.equal(new Set([setOf('a'), setOf('b'), setOf('c')]).size, 3, 'a, b and c are three moves, in order');
  assert.ok(tracks.some(t => t.target === 'occ|plate' && t.channel === 'rotation'), 'the base holds its working frame');
  for (const id of ['a', 'b', 'c']) {
    const rotation = tracks.find(t => t.target === `occ|${id}` && t.channel === 'rotation');
    if (rotation) assert.equal(rotation.set, setOf(id), 'a rotation plays in its translation\'s move');
  }
});

test('a train another configuration lacks entirely leaves the shared train one transform, in either processing order', () => {
  // A plays only the second train (c then d). B plays a then b at once with that same c then d train.
  const four: Part[] = [...parts, { id: 'd', at: [40, 0, 4.5], size: [5, 5, 5] }];
  const run = (configs: { key: string; parts: string[] }[]) => {
    const graph = emptyGraph('slots'), problems: Problem[] = [];
    const drop = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } });
    graph.joins = [
      { id: 'plate', verb: 'given', parts: [{ occ: ['plate'] }], chapter: 'Load' },
      { id: 'load', chapter: 'Load', base: { result: 'plate' }, inputs: [drop('a'), drop('b'), drop('c'), drop('d')] },
    ].map(j => normalizeJoin(j, problems) as Join);
    assert.deepEqual(problems, []);
    graph.presentation = { steps: { load: { title: 'Load the pieces', teaching: { batches: [[0, 1], [2, 3]], concurrent: [[0, 1]] } } } };
    const model = buildModel(design(four, configs), graph);
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    const out = compileGraph(model);
    const doc = out.doc as unknown as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; tracks: Track[] }[] }> } };
    return { errors: out.errors, tracks: Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).filter(s => s.stepKey.startsWith('js_load')).flatMap(s => s.tracks) };
  };
  const sparse = { key: 'A', parts: ['plate', 'c', 'd'] }, dense = { key: 'B', parts: ['plate', 'a', 'b', 'c', 'd'] };
  for (const { errors, tracks } of [run([sparse, dense]), run([dense, sparse])]) {
    assert.deepEqual(errors, []);
    const xf = (id: string) => tracks.find(t => t.target === `occ|${id}` && t.channel === 'translation')?.xf;
    assert.ok(xf('c'));
    assert.equal(xf('d'), xf('c'), 'the shared train is one transform');
    assert.equal(xf('b'), xf('a'));
    assert.notEqual(xf('a'), xf('c'), 'the concurrent trains stay two transforms');
  }
});

test('pieces one configuration trains together and another splits into two trains are refused', () => {
  // In A, c and d stagger in one transform. In B they are in two concurrent trains.
  assert.ok(unifyTransforms('b', [track('A', 'c', 0, { xf: 'xf_b' }), track('A', 'd', 1, { xf: 'xf_b' }), track('B', 'c', 0, { xf: 'xf_b_0' }), track('B', 'd', 0, { xf: 'xf_b_1' })]));
  const tracks = [track('A', 'c', 0, { xf: 'xf_b' }), track('A', 'd', 1, { xf: 'xf_b' }), track('B', 'a', 0, { xf: 'xf_b_0' }), track('B', 'c', 0, { xf: 'xf_b_1' }), track('B', 'd', 1, { xf: 'xf_b_1' })];
  assert.equal(unifyTransforms('b', tracks), null);
  assert.deepEqual(tracks.map(t => `${t.cfg}:${t.target}:${t.xf}`), ['A:c:xf_b', 'A:d:xf_b', 'B:a:xf_b_0', 'B:c:xf_b', 'B:d:xf_b']);
});

test('partial compile matches standalone compile and keeps per-sample plan mutations isolated', () => {
  const four: Part[] = [...parts, { id: 'd', at: [40, 0, 4.5], size: [5, 5, 5] }];
  const configs = [
    { key: 'A', parts: ['plate', 'a', 'b', 'c', 'd'] },
    { key: 'B', parts: ['plate', 'c', 'd'] },
    { key: 'C', parts: ['plate', 'a', 'b', 'c', 'd'] },
  ];
  const graph = emptyGraph('slots'), problems: Problem[] = [];
  const drop = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } });
  graph.joins = [
    { id: 'plate', verb: 'given', parts: [{ occ: ['plate'] }], chapter: 'Load' },
    { id: 'load', chapter: 'Load', base: { result: 'plate' }, inputs: [drop('a'), drop('b'), drop('c'), drop('d')] },
  ].map(j => normalizeJoin(j, problems) as Join);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { load: { title: 'Load the pieces', teaching: { batches: [[0, 1], [2, 3]], concurrent: [[0, 1]] } } } };

  const full = buildModel(design(four, configs), graph);
  assert.deepEqual(full.problems.filter(p => !p.warning), []);
  const sampleB = full.samples[1];
  assert.ok(sampleB);
  const partial = compileGraph({ ...full, samples: [sampleB] }, { familyAlone: true });
  const alone = compileGraph(buildModel(design(four, [configs[1] as { key: string; parts: string[] }]), graph), { familyAlone: true });
  assert.deepEqual(partial.errors, []);
  assert.deepEqual(alone.errors, []);
  const tracksOf = (doc: unknown) => Object.values((doc as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; tracks: Track[] }[] }> } }).seq.stageTimelines)
    .flatMap(s => s.segments).filter(s => s.stepKey.startsWith('js_load')).flatMap(s => s.tracks);
  assert.deepEqual(tracksOf(partial.doc), tracksOf(alone.doc), 'partial compile produces the same tracks as compiling that configuration alone');

  const planA = full.samples[0]?.states.get('js_load')?.plan;
  const planC = full.samples[2]?.states.get('js_load')?.plan;
  assert.ok(planA?.[0] && planC?.[0]);
  planA[0].continues = true;
  assert.equal(planC[0].continues, false, 'mutating sample A plan does not alias identical-shape sample C');

  const foldGraph = emptyGraph('slots');
  foldGraph.joins = [
    { id: 'plate', verb: 'given', parts: [{ occ: ['plate'] }], chapter: 'Load' },
    { id: 'load', chapter: 'Load', base: { result: 'plate' }, inputs: [{ part: { occ: ['a', 'b'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
  ].map(j => normalizeJoin(j, problems) as Join);
  assert.deepEqual(problems, []);
  foldGraph.presentation = { steps: { load: { title: 'Load the pieces' } } };
  const mech = buildMechanics(design(parts, [{ key: 'A', parts: ['plate', 'a', 'b'] }]), foldGraph);
  const withHeads = { ...foldGraph, presentation: { steps: { load: { title: 'Load the pieces', heads: ['Second piece'] } } } };
  const finished = finishModel(mech, withHeads);
  assert.ok(finished.samples[0]?.states.get('js_load')?.authoredPlan, 'cached MechanicsModel preserves authoredPlan even before heads are authored');
  const compiledAgain = compileGraph(finished);
  assert.deepEqual(compiledAgain.errors, []);
  assert.ok(compiledAgain.warnings.some(w => w.code === 'HEAD_FOLDED'), 'adding heads to a cached MechanicsModel still emits HEAD_FOLDED');
});
