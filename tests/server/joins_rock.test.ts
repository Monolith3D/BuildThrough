import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkPhases } from '../../server/joins/operations.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { SweepSpec } from '../../server/joins/geometry.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

function required<T>(value: T | undefined | null): T {
  assert.ok(value !== undefined && value !== null);
  return value;
}
const item = <T>(values: readonly T[], index: number): T => required(values[index]);
const project = await loadProject('enclosure');
const sample = item([...project.checkSamples.values()], 0);
const clips = [...sample.occIds].filter(id => project.occ.get(id)?.name === 'latch_pin_x60').slice(0, 2);
const receiver = required([...sample.occIds].find(id => project.occ.get(id)?.name.endsWith('_back_sheet')));
const rock = { axis: '+x', pivot: { part: { name: 'latch_pin_x60' }, at: [0, 0.25, 0] }, angle: 30 };

function operation(clip: string, angle = 30, pivotAt: Vec3 = [0, 0.25, 0]) {
  const problems: Problem[] = [], graph = emptyGraph('enclosure');
  graph.joins = [
    { id: 'receiver', verb: 'reference', parts: [{ occ: [receiver] }] },
    { id: 'fit', base: { result: 'receiver' }, inputs: [{ part: { occ: [clip] }, how: { kind: 'place', dir: '+z', distance: 40,
      rock: { ...rock, angle, pivot: { ...rock.pivot, at: pivotAt } } } }] },
  ].map(j => required(normalizeJoin(j, problems)));
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]), sm = item(model.samples, 0);
  assert.deepEqual(model.problems, []);
  assert.deepEqual(sm.problems, []);
  return { op: item(required(sm.operations.get('fit')), 0), model, sm };
}

test('rock lowers held tilted and turns about off-centre pivots on opposite faces', () => {
  for (const [i, clip] of clips.entries()) {
    const pivotAt: Vec3 = [i ? 1 : 0, 0.25, 0];
    const { op, model } = operation(clip, i ? -30 : 30, pivotAt);
    assert.deepEqual(op.phases.map(p => p.kind), ['line', 'turn']);
    const line = item(op.phases, 0), turn = item(op.phases, 1), hinge = required(op.hinge);
    assert.equal(line.from.angle, (i ? -30 : 30) * Math.PI / 180);
    assert.equal(line.to.angle, line.from.angle);
    assert.deepEqual(line.to, turn.from);
    assert.equal(turn.to.angle, 0);
    assert.deepEqual(line.permits, { seat: false, deflection: true, thread: false, boundedFlexure: true }, 'lowering excuses only a bounded declared flexure, never a seat');
    assert.equal(turn.permits.deflection, true);
    const bounds = required(required(sample.seat(clip)).local);
    hinge.local.forEach((v, k) => assert.ok(Math.abs(v - (item(bounds.min, k) + item(pivotAt, k) * (item(bounds.max, k) - item(bounds.min, k)))) < 1e-8));
    const checked = checkPhases(op), first = item(checked, 0);
    assert.deepEqual(checked.map(p => p.kind), ['turn', 'line']);
    assert.equal((first.from.angle + first.to.angle) / 2, (turn.from.angle + turn.to.angle) / 2);
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const seq = compiled.doc['seq'] as { stageTimelines: Record<string, { initial: { rotation: Record<string, number[]> }; segments: { tracks: { channel: string; from: number[]; to: number[]; pivotFrame?: { point: number[] } }[] }[] }> };
    const turns = Object.values(seq.stageTimelines).flatMap(s => s.segments).flatMap(s => s.tracks.filter(t => t.channel === 'rotation'));
    assert.equal(turns.length, 1, 'the lowering holds the tilt it starts with');
    const track = item(turns, 0);
    assert.deepEqual(Object.values(seq.stageTimelines).flatMap(s => Object.values(s.initial.rotation)).map(q => q.map(v => Math.round(v * 1e6) / 1e6 + 0)), [track.from.map(v => Math.round(v * 1e6) / 1e6 + 0)]);
    required(track.pivotFrame).point.forEach((v, k) => assert.ok(Math.abs(v - item(hinge.local, k)) < 1e-4));
    assert.ok(Math.abs(2 * Math.atan2(item(track.from, 0), item(track.from, 3)) - turn.from.angle) < 1e-6);
    assert.deepEqual(track.to, [0, 0, 0, 1]);
  }
});

test('rock gives its own refusal for stack, screw and competing rotation contracts, and a whole result may rock', () => {
  for (const input of [
    { stack: ['latch_pin_x60'] },
    { part: 'latch_pin_x60', how: { kind: 'screw', rock, distance: 20 } },
    { part: 'latch_pin_x60', how: { kind: 'place', rock, align: rock, distance: 20 } },
    { part: 'latch_pin_x60', how: { kind: 'place', rock, open: { axis: '+x', through: 'latch_pin_x60', angle: 30 } } },
  ]) {
    const problems: Problem[] = [];
    normalizeJoin({ id: 'bad', base: 'receiver', inputs: [{ how: { kind: 'place', rock, distance: 20 }, ...input }] }, problems);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('rock brings a loose part or a whole unit')));
  }
  const whole: Problem[] = [];
  normalizeJoin({ id: 'ok', base: 'receiver', inputs: [{ result: 'prepared', how: { kind: 'place', rock, distance: 100 } }] }, whole);
  assert.deepEqual(whole, []);
});

function sweep(): SweepSpec {
  return { movers: ['clip'], present: ['receiver'], displaced: new Map(),
    hinge: { axis: [0, 0, 1], origin: [0, 0, 0] },
    phases: [{ kind: 'turn', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [0, 0, 0], angle: Math.PI / 2 }, permits: { seat: false, deflection: true, thread: false, boundedFlexure: true }, label: 'rock', weight: 1 }],
    box: () => ({ min: [-10, -10, -1], max: [10, 10, 1] }),
    turnsInto: new Set(), deflects: () => true, flexureMaxMm: () => 1, deflectionMaxMm: () => 1 };
}

test('final rock checks intermediate deflection and refuses unbounded or undeclared allowances', async () => {
  const probe = { measure: async () => new Map([['clip|receiver', 0]]), depth: async (poses: Map<string, { angle: number }>) => new Map([['clip|receiver', Math.abs(required(poses.get('clip')).angle - Math.PI / 4) < 0.1 ? 2 : 0.5]]) };
  const collision = await testing.sweepWith(sweep(), probe);
  assert.equal(collision.status, 'collision');
  assert.ok(collision.findings.some(f => f.at > 35 && f.at < 55));
  const clear = await testing.sweepWith(sweep(), { ...probe, depth: async () => new Map([['clip|receiver', 0.5]]) });
  assert.equal(clear.status, 'clear');
  for (const patch of [{ flexureMaxMm: () => undefined }, { deflects: () => false }]) {
    const answer = await testing.sweepWith({ ...sweep(), ...patch }, { ...probe, depth: async () => new Map([['clip|receiver', 0.5]]) });
    assert.equal(answer.status, 'collision', JSON.stringify(answer));
    assert.deepEqual(answer.deflection, []);
  }
});

test('lowered held tilted, a declared flexure is excused within its bound and nothing else is', async () => {
  const lowered = (): SweepSpec => ({ ...sweep(), hinge: null,
    phases: [{ kind: 'line', from: { offset: [0, 0, 10], angle: Math.PI / 6 }, to: { offset: [0, 0, 0], angle: Math.PI / 6 }, permits: { seat: false, deflection: true, thread: false, boundedFlexure: true }, label: 'lowered, held tilted', weight: 1 }] });
  const probe = (depth: number) => ({ measure: async () => new Map([['clip|receiver', 0]]), depth: async () => new Map([['clip|receiver', depth]]) });
  assert.equal((await testing.sweepWith(lowered(), probe(0.5))).status, 'clear', 'a hook engaging within its declared bound');
  assert.equal((await testing.sweepWith(lowered(), probe(2))).status, 'collision', 'deeper than the bound');
  for (const patch of [{ flexureMaxMm: () => undefined }, { deflects: () => false }]) {
    assert.equal((await testing.sweepWith({ ...lowered(), ...patch }, probe(0.5))).status, 'collision', 'an unbounded or undeclared pair is not excused');
  }
});

test('turn sweep regression: a rigid obstruction present only halfway through the turn is caught', async () => {
  const spec = sweep();
  item(spec.phases, 0).permits = { seat: false, deflection: false, thread: false };
  spec.box = id => id === 'clip' ? { min: [9.9, -0.1, -0.1], max: [10.1, 0.1, 0.1] } : { min: [6.9, 6.9, -0.1], max: [7.2, 7.2, 0.1] };
  const gap = (poses: Map<string, { angle: number }>) => Math.hypot(10 * Math.cos(required(poses.get('clip')).angle) - 10 / Math.SQRT2, 10 * Math.sin(required(poses.get('clip')).angle) - 10 / Math.SQRT2) - 0.2;
  const answer = await testing.sweepWith(spec, {
    measure: async poses => new Map([['clip|receiver', Math.max(0, gap(poses))]]),
    depth: async poses => new Map([['clip|receiver', Math.max(0, -gap(poses))]]),
  });
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
  assert.ok(item(answer.findings, 0).at > 40 && item(answer.findings, 0).at < 50);
});

test('the hydrated Builder and checker agree at the final turn midpoint', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const { hydrateTimelineRuntime, sampleTimelineState } = await import('../../core/stage-timeline.js');
  for (const [i, clip] of clips.entries()) {
    const { op, model } = operation(clip, i ? -30 : 30, [i ? 1 : 0, 0.25, 0]);
    const sequence = compileGraph(model).doc['seq'] as Parameters<typeof sampleTimelineState>[0];
    hydrateTimelineRuntime(sequence);
    const steps = required(sequence.steps), index = steps.findIndex(s => s.key === 'js_fit_b2');
    assert.ok(index >= 0);
    assert.equal(item(steps, index).continues, true);
    const played = sampleTimelineState(sequence, index, 250), q = required(played.rotation['occ|' + clip]);
    const checked = item(checkPhases(op), 0), hinge = required(op.hinge);
    assert.ok(Math.abs(2 * Math.atan2(item(q, 0), item(q, 3)) - (checked.from.angle + checked.to.angle) / 2) < 1e-6);
    required(played.rotationPivot['occ|' + clip]).forEach((v, k) => assert.ok(Math.abs(v - item(hinge.origin, k)) < 1e-3));
  }
});

test('the real declaration adapter and cache distinguish bounded flexures from springs and unbounded facts', () => {
  const clip = item(clips, 0), { op, sm } = operation(clip), part = required(project.occ.get(clip)), original = part.deflection;
  const catalog: Catalog = { key: 'rock-fixture', solids: new Map([...sample.occIds].map(id => {
    const seat = required(sample.seat(id));
    return [id, [{ hash: id, box: id === receiver ? required(sample.seat(clip)).box : seat.box, world: seat.world }]];
  })), missing: new Map() };
  const partner = required(project.occ.get(receiver)).name;
  try {
    part.deflection = { kind: 'flexure', into: [partner], maxMm: 0.945 };
    const bounded = testing.specOf(project, catalog, op);
    assert.equal(required(bounded.flexureMaxMm)(clip, receiver), 0.945);
    const first = required(testing.keyOf(project, sm, catalog, op, op.movers));
    part.deflection = { kind: 'spring', into: [partner], maxMm: 0.945 };
    const spring = testing.specOf(project, catalog, op);
    assert.equal(required(spring.deflectionMaxMm)(clip, receiver), 0.945);
    assert.equal(required(spring.flexureMaxMm)(clip, receiver), undefined);
    assert.notEqual(required(testing.keyOf(project, sm, catalog, op, op.movers)).key, first.key);
    part.deflection = { kind: 'flexure', into: [partner] };
    assert.equal(required(testing.specOf(project, catalog, op).flexureMaxMm)(clip, receiver), undefined);
  } finally { part.deflection = original; }
});

test('a flexure riding overlapped throughout lowering cannot borrow the tilted engagement fit', async () => {
  const { op } = operation(item(clips, 0)), phases = checkPhases(op);
  const spec: SweepSpec = { ...sweep(), phases, hinge: { axis: [1, 0, 0], origin: [0, 0, 0] }, flexureMaxMm: () => 0.945, deflectionMaxMm: () => 0.945 };
  const answer = await testing.sweepWith(spec, {
    measure: async () => new Map([['clip|receiver', 0]]),
    depth: async poses => {
      const pose = required(poses.get('clip'));
      return new Map([['clip|receiver', Math.hypot(...pose.offset) > 1e-9 ? 1.4 : 0.9 * Math.abs(pose.angle) / (Math.PI / 6)]]);
    },
  });
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
  assert.ok(answer.findings.some(f => f.phase === 1));
  assert.deepEqual(answer.seat, []);
});

test('a headed fastener cannot silently lose its axial screw-in by requesting rock', () => {
  const screw = required([...sample.occIds].find(id => sample.seat(id)?.fastener?.head));
  const problems: Problem[] = [], graph = emptyGraph('enclosure');
  graph.joins = [
    { id: 'receiver', verb: 'reference', parts: [{ occ: [receiver] }] },
    { id: 'screw', base: { result: 'receiver' }, inputs: [{ part: { occ: [screw] }, how: { kind: 'place', dir: 'head', rock, distance: 20 } }] },
  ].map(j => required(normalizeJoin(j, problems)));
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]);
  assert.ok(item(model.samples, 0).problems.some(p => p.code === 'ROCK_FASTENER'));
});
