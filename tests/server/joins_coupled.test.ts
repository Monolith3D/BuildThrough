import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkPhases, phasePose, playedPose } from '../../server/joins/operations.ts';
import { IDENTITY, turnMatrix } from '../../server/joins/working.ts';
import { transformPoint } from '../../server/joins/vec.ts';
import type { Phase, Pose } from '../../server/joins/operations.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Probe, SweepSpec } from '../../server/joins/geometry.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

function required<T>(value: T | undefined | null): T {
  assert.ok(value !== undefined && value !== null);
  return value;
}
const item = <T>(values: readonly T[], index: number): T => required(values[index]);
const near = (a: readonly number[], b: readonly number[], tol: number, what: string): void => a.forEach((v, k) => assert.ok(Math.abs(v - item(b, k)) < tol, `${what}: ${a.join(',')} vs ${b.join(',')}`));
const project = await loadProject('enclosure');
const sample = item([...project.checkSamples.values()], 0);
const clips = [...sample.occIds].filter(id => project.occ.get(id)?.name === 'latch_pin_x60').slice(0, 2);
const receiver = required([...sample.occIds].find(id => project.occ.get(id)?.name.endsWith('_back_sheet')));

interface Coupled { axis: string; angle: number; at: Vec3; how?: Record<string, unknown>; coupled?: boolean }
function operation(clip: string, c: Coupled) {
  const problems: Problem[] = [], graph = emptyGraph('enclosure');
  const rock = { axis: c.axis, angle: c.angle, pivot: { part: { occ: [clip] }, at: c.at }, ...(c.coupled === false ? {} : { coupled: true }) };
  graph.joins = [
    { id: 'receiver', verb: 'reference', parts: [{ occ: [receiver] }] },
    { id: 'fit', base: { result: 'receiver' }, inputs: [{ part: { occ: [clip] }, how: { kind: 'place', dir: '+z', distance: 40, ...c.how, rock } }] },
  ].map(j => required(normalizeJoin(j, problems)));
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]), sm = item(model.samples, 0);
  assert.deepEqual(model.problems, []);
  assert.deepEqual(sm.problems, []);
  return { op: item(required(sm.operations.get('fit')), 0), model };
}
// Mirrored: opposite faces for the pivot, opposite axes, opposite turns.
const cases: Coupled[] = [
  { axis: '+x', angle: 30, at: [0, 0.25, 0] },
  { axis: '-x', angle: -30, at: [1, 0.25, 0] },
  { axis: '+y', angle: 90, at: [0.5, 0, 1] },
];

test('coupled rock accepts only true and is refused with competing rotation contracts', () => {
  const rock = { axis: '+x', angle: 30, pivot: { part: 'latch_pin_x60', at: [0, 0.25, 0] } };
  for (const coupled of [false, 'yes', 1]) {
    const problems: Problem[] = [];
    normalizeJoin({ id: 'bad', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', rock: { ...rock, coupled } } }] }, problems);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('rock.coupled must be true')), JSON.stringify(problems));
  }
  const problems: Problem[] = [];
  const join = normalizeJoin({ id: 'ok', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', rock: { ...rock, coupled: true } } }] }, problems);
  assert.deepEqual(problems, []);
  assert.equal(item(required(required(join).inputs), 0).how.rock?.coupled, true);
  for (const angle of [180, -180]) {
    const half: Problem[] = [];
    normalizeJoin({ id: 'bad', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', rock: { ...rock, angle, coupled: true } } }] }, half);
    assert.ok(half.some(p => p.code === 'BAD_SHAPE' && p.message.includes('under 180 degrees')), JSON.stringify(half));
    const sequential: Problem[] = [];
    normalizeJoin({ id: 'ok', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', rock: { ...rock, angle } } }] }, sequential);
    assert.deepEqual(sequential, []);
  }
  const align: Problem[] = [];
  normalizeJoin({ id: 'bad', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', align: rock, rock: { ...rock, coupled: true } } }] }, align);
  assert.ok(align.some(p => p.message.includes('rock brings a loose part or a whole unit')));
});

test('a coupled rock is one turn that translates, from the tilted approach start into the seat', () => {
  for (const [i, clip] of clips.entries()) {
    const c = item(cases, i), { op } = operation(clip, c);
    assert.deepEqual(op.phases.map(p => p.kind), ['turn']);
    const turn = item(op.phases, 0), hinge = required(op.hinge);
    near(turn.from.offset, [op.frame[0], op.frame[1], op.frame[2] + 40], 1e-9, 'starts at the approach start');
    assert.equal(turn.from.angle, c.angle * Math.PI / 180);
    assert.deepEqual(turn.to, { offset: op.frame, angle: 0 });
    assert.deepEqual(op.start, turn.from);
    assert.deepEqual(turn.permits, { seat: true, deflection: true, thread: false, boundedFlexure: true });
    // The pivot is the clip's own, on the face the case names.
    const bounds = required(required(sample.seat(clip)).local);
    hinge.local.forEach((v, k) => assert.ok(Math.abs(v - (item(bounds.min, k) + item(c.at, k) * (item(bounds.max, k) - item(bounds.min, k)))) < 1e-8));
    // Checked from the seat outward along the path the Builder plays (the offset and angle on one linear clock): straight
    // pieces whose ends lie on it, only the piece at the seat keeping the seat excuse.
    const checked = checkPhases(op);
    assert.ok(checked.length > 1, 'swept in pieces along the played path');
    assert.deepEqual(item(checked, 0).from, { offset: [0, 0, 0], angle: 0 });
    near(item(checked, checked.length - 1).to.offset, [0, 0, 40], 1e-9, 'out to the approach start');
    const played = { kind: turn.kind, from: { offset: [0, 0, 40] as Vec3, angle: turn.from.angle }, to: { offset: [0, 0, 0] as Vec3, angle: 0 } };
    for (const piece of checked) for (const end of [piece.from, piece.to]) {
      const f = 1 - end.angle / turn.from.angle;
      near(end.offset, playedPose(played, f, false).offset, 1e-9, 'checked offset');
    }
    assert.deepEqual(checked.map(p => p.permits.seat), checked.map((_p, k) => k === 0));
  }
});

test('a coupled path holds its tilt to the last waypoint, then turns along the leg into the seat', () => {
  const clip = item(clips, 0), { op } = operation(clip, { ...item(cases, 0), how: { kind: 'path', via: [[0, 20, 40], [0, 0, 20]] } });
  assert.deepEqual(op.phases.map(p => [p.kind, p.label]), [['line', 'lowered, held tilted'], ['turn', 'turned into the seat as it goes in']]);
  const [line, turn] = [item(op.phases, 0), item(op.phases, 1)];
  assert.equal(line.from.angle, Math.PI / 6);
  assert.equal(line.to.angle, Math.PI / 6);
  assert.deepEqual(line.to, turn.from);
  near(turn.from.offset, [op.frame[0], op.frame[1], op.frame[2] + 20], 1e-9, 'last waypoint');
  assert.deepEqual(turn.to, { offset: op.frame, angle: 0 });
});

test('without coupled the rock keeps its lowering and its turn in place at the seat', () => {
  const { op } = operation(item(clips, 0), { ...item(cases, 0), coupled: false });
  assert.deepEqual(op.phases.map(p => [p.kind, p.label]), [['line', 'lowered, held tilted'], ['turn', 'rocked into the seat']]);
  const turn = item(op.phases, 1);
  assert.deepEqual(turn.from.offset, turn.to.offset);
});

/** A point turned by a unit quaternion [x, y, z, w]. */
function rotate(q: readonly number[], v: Vec3): Vec3 {
  const [x, y, z, w] = q as [number, number, number, number];
  const t: Vec3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]];
}
const corners = (b: Box): Vec3[] => Array.from({ length: 8 }, (_, k) => [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]] as Vec3);

test('the hydrated Builder plays the checked coupled pose at every fraction of its one beat', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const { hydrateTimelineRuntime, sampleTimelineState } = await import('../../core/stage-timeline.js');
  for (const [i, clip] of clips.entries()) {
    const { op, model } = operation(clip, item(cases, i));
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const sequence = compiled.doc['seq'] as Parameters<typeof sampleTimelineState>[0];
    hydrateTimelineRuntime(sequence);
    const steps = required(sequence.steps), index = steps.findIndex(s => s.key === 'js_fit');
    assert.ok(index >= 0);
    // One beat: the translation and the turn start together and last the beat.
    const seq = compiled.doc['seq'] as { stageTimelines: Record<string, { segments: { stepKey: string; tracks: { target: string; channel: string; startMs: number; durationMs: number }[] }[] }> };
    const segment = required(Object.values(seq.stageTimelines).flatMap(s => s.segments).find(s => s.stepKey === 'js_fit'));
    const own = segment.tracks.filter(t => t.target === 'occ|' + clip);
    assert.deepEqual(own.map(t => t.channel).sort(), ['rotation', 'translation']);
    assert.equal(new Set(own.map(t => `${t.startMs}/${t.durationMs}`)).size, 1);
    const phase = item(op.phases, 0), hinge = { axis: required(op.hinge).axis, origin: required(op.hinge).origin }, box = required(sample.seat(clip)).box;
    for (const f of [0.25, 0.5, 0.75]) {
      const played = sampleTimelineState(sequence, index, f * item(own, 0).durationMs);
      const q = required(played.rotation['occ|' + clip]), pivot = required(played.rotationPivot['occ|' + clip]) as Vec3, offset = required(played.pose['occ|' + clip]) as Vec3;
      const checked: Pose = phasePose(phase, f);
      near(offset, checked.offset, 1e-3, 'played offset');
      const along = item(q, 0) * hinge.axis[0] + item(q, 1) * hinge.axis[1] + item(q, 2) * hinge.axis[2];
      assert.ok(Math.abs(2 * Math.atan2(along, item(q, 3)) - checked.angle) < 1e-5, `played angle at ${f}`);
      near(pivot, hinge.origin, 1e-3, 'played pivot');
      // The whole part: the Builder's placement of every corner against the checker's posed box.
      const placed = corners(box).map(p => { const r = rotate(q, [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]); return [r[0] + pivot[0] + offset[0], r[1] + pivot[1] + offset[1], r[2] + pivot[2] + offset[2]] as Vec3; });
      const playedBox = { min: [0, 1, 2].map(k => Math.min(...placed.map(p => item(p, k)))), max: [0, 1, 2].map(k => Math.max(...placed.map(p => item(p, k)))) };
      const checkedBox = testing.poseBox(box, hinge, checked);
      near(playedBox.min, checkedBox.min, 1e-3, `box min at ${f}`);
      near(playedBox.max, checkedBox.max, 1e-3, `box max at ${f}`);
    }
  }
});

/** A small mover at `at` from a +z hinge through the origin, and one obstacle box. */
function coupledSpec(at: Vec3, obstacle: Box, phase: Phase): SweepSpec {
  return { movers: ['nut'], present: ['rail'], displaced: new Map(), hinge: { axis: [0, 0, 1], origin: [0, 0, 0] }, phases: [phase],
    box: id => id === 'nut' ? { min: [at[0] - 0.1, at[1] - 0.1, at[2] - 0.1], max: [at[0] + 0.1, at[1] + 0.1, at[2] + 0.1] } : obstacle,
    turnsInto: new Set(), deflects: () => false };
}
/** Exact distances between the posed mover box and the obstacle, by the checker's own posed box. */
function boxProbe(spec: SweepSpec): Probe {
  return { measure: async poses => {
    const pose = required(poses.get('nut'));
    const a = testing.poseBox(required(spec.box('nut')), spec.hinge, pose), b = required(spec.box('rail'));
    const gap = Math.hypot(...[0, 1, 2].map(k => Math.max(0, item(b.min, k) - item(a.max, k), item(a.min, k) - item(b.max, k))));
    return new Map([['nut|rail', gap]]);
  } };
}
const coupledPhase = (travel: Vec3, angle: number): Phase => ({ kind: 'turn', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: travel, angle }, permits: { seat: false, deflection: false, thread: false }, label: 'coupled', weight: 1 });

test('an obstruction met only partway through a coupled turn is a collision, though both ends and the sequential route clear', async () => {
  // Turned 90 degrees while raised 10 mm: halfway it is at 45 degrees and 5 mm up, where the obstacle sits.
  const mid: Vec3 = [10 * Math.SQRT1_2, 10 * Math.SQRT1_2, 5];
  const obstacle: Box = { min: [mid[0] - 0.3, mid[1] - 0.3, mid[2] - 0.3], max: [mid[0] + 0.3, mid[1] + 0.3, mid[2] + 0.3] };
  const spec = coupledSpec([10, 0, 0], obstacle, coupledPhase([0, 0, 10], Math.PI / 2));
  const answer = await testing.sweepWith(spec, boxProbe(spec));
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
  assert.ok(item(answer.findings, 0).at > 35 && item(answer.findings, 0).at < 55, JSON.stringify(answer.findings));
  for (const end of [phasePose(item(spec.phases, 0), 0), phasePose(item(spec.phases, 0), 1)]) {
    assert.ok(required((await boxProbe(spec).measure(new Map([['nut', end]]), [['nut', 'rail']])).get('nut|rail')) > 1);
  }
  // Turned in place, then raised: the same ends by another path, clear of it.
  const sequential = { ...spec, phases: [
    { ...coupledPhase([0, 0, 0], Math.PI / 2), label: 'turned' },
    { kind: 'line' as const, from: { offset: [0, 0, 0] as Vec3, angle: Math.PI / 2 }, to: { offset: [0, 0, 10] as Vec3, angle: Math.PI / 2 }, permits: { seat: false, deflection: false, thread: false }, label: 'raised', weight: 1 },
  ] };
  assert.equal((await testing.sweepWith(sequential, boxProbe(sequential))).status, 'clear');
});

test('a coupled turn steps by the translation too, so a thin plate across a mover near the axis is not jumped', async () => {
  // Half a millimetre from the axis, a 10 degree turn while travelling 40 mm: almost all of its motion is the
  // translation, which a turn's reach alone would not bound.
  const plate: Box = { min: [-50, -50, 19.95], max: [50, 50, 20.05] };
  const spec = coupledSpec([0.5, 0, 0], plate, coupledPhase([0, 0, 40], Math.PI / 18));
  const answer = await testing.sweepWith(spec, boxProbe(spec));
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
  // The swept box covers the whole travel.
  const swept = testing.sweptBoxOver(required(spec.box('nut')), spec.hinge, item(spec.phases, 0));
  assert.ok(item(swept.min, 2) <= -0.1 && item(swept.max, 2) >= 40.1);
});

test('the swept box of a coupled turn follows its translation across the axis, where neither end nor a turn in place reaches', async () => {
  // Turned 90 degrees while carried 10 mm along +x: halfway it is out at x = 12.07 mm.
  const halfway: Vec3 = [10 * Math.SQRT1_2 + 5, 10 * Math.SQRT1_2, 0];
  const obstacle: Box = { min: [halfway[0] - 0.2, halfway[1] - 0.2, -0.2], max: [halfway[0] + 0.2, halfway[1] + 0.2, 0.2] };
  const spec = coupledSpec([10, 0, 0], obstacle, coupledPhase([10, 0, 0], Math.PI / 2));
  const swept = testing.sweptBoxOver(required(spec.box('nut')), spec.hinge, item(spec.phases, 0));
  for (const f of [0.25, 0.5, 0.75]) {
    const at = testing.poseBox(required(spec.box('nut')), spec.hinge, phasePose(item(spec.phases, 0), f));
    [0, 1, 2].forEach(k => assert.ok(item(swept.min, k) <= item(at.min, k) && item(swept.max, k) >= item(at.max, k), `swept box holds the pose at ${f}`));
  }
  const answer = await testing.sweepWith(spec, boxProbe(spec));
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
});

test('a coupled turn never asks the fixed-axis native advance, and is still swept to its end', async () => {
  const far: Box = { min: [30, 30, 30], max: [31, 31, 31] };
  // Just outside the mover's circle where the turn ends: clear by 0.4 mm, so it is approached a step at a time.
  const spec = coupledSpec([10, 0, 0], { min: [0, 10.5, 0], max: [1, 11, 30] }, coupledPhase([0, 0, 10], Math.PI / 2));
  const advance = async (): Promise<never> => { throw new Error('asked the fixed-axis advance'); };
  const probe: Probe = { ...boxProbe(spec), advance };
  const answer = await testing.sweepWith(spec, probe);
  assert.equal(answer.status, 'clear', JSON.stringify(answer));
  assert.equal((await testing.sweepWith({ ...spec, box: id => id === 'nut' ? required(spec.box('nut')) : far }, probe)).status, 'clear');
  // The same probe is asked for a turn in place, which the native advance does sweep.
  const inPlace = { ...spec, phases: [coupledPhase([0, 0, 0], Math.PI / 2)] };
  await assert.rejects(testing.sweepWith(inPlace, { ...boxProbe(inPlace), advance }), /fixed-axis advance/);
});

test('with a turned working frame and the scene pivot resolver, every part corner plays where it is checked', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const { setModel } = await import('../../core/state-model.js');
  await import('../../core/parametric-scene.js');
  const { hydrateTimelineRuntime, sampleTimelineState } = await import('../../core/stage-timeline.js');
  // The scene resolves each track's relative pivot from the registry, as the Builder does.
  setModel('registry', new Map([...sample.occIds].map(id => {
    const world = required(sample.seat(id)).world;
    return ['occ|' + id, { meshes: [], name: id, occId: id, m: world.flat().map((v, i) => [3, 7, 11].includes(i) ? v / 10 : v) }];
  })) as never);
  let checks = 0;
  for (const workingAngle of [90, -90]) for (const [ci, clip] of clips.entries()) for (const angle of [90, -150, 179]) for (const path of [false, true]) {
    const problems: Problem[] = [], graph = emptyGraph('enclosure');
    graph.joins = [
      { id: 'receiver', verb: 'given', parts: [{ occ: [receiver] }], workingFrame: { axis: '+x', angle: workingAngle, pivot: { part: { occ: [receiver] }, at: [0.2, 0.7, 0] } } },
      { id: 'fit', base: { result: 'receiver' }, inputs: [{ part: { occ: [clip] }, how: { ...(path ? { kind: 'path', via: [[0, 20, 40], [0, 0, 20]] } : { kind: 'place', dir: '+z', distance: 40 }),
        rock: { axis: ci ? '-y' : '+x', angle, coupled: true, pivot: { part: { occ: [clip] }, at: ci ? [1, 0.25, 0] : [0, 0.25, 1] } } } }] },
    ].map(j => required(normalizeJoin(j, problems)));
    assert.deepEqual(problems, []);
    const model = buildModel(project, graph, [sample]), sm = item(model.samples, 0);
    assert.deepEqual(sm.problems, []);
    const op = item(required(sm.operations.get('fit')), 0), hinge = required(op.hinge), base = op.rotations?.get(clip)?.matrix ?? IDENTITY;
    assert.notDeepEqual(base, IDENTITY);
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const sequence = compiled.doc['seq'] as Parameters<typeof sampleTimelineState>[0];
    hydrateTimelineRuntime(sequence);
    for (const [k, phase] of op.phases.entries()) {
      const index = required(sequence.steps).findIndex(st => st.key === (k ? `js_fit_b${k + 1}` : 'js_fit'));
      assert.ok(index >= 0);
      for (const f of [0, 0.25, 0.5, 0.75, 1]) {
        const played = sampleTimelineState(sequence, index, f * 500), pose = phasePose(phase, f);
        const q = required(played.rotation['occ|' + clip]), pivot = required(played.rotationPivot['occ|' + clip]) as Vec3, offset = required(played.pose['occ|' + clip]) as Vec3;
        const turned = turnMatrix(hinge.axis, hinge.origin, pose.angle);
        for (const corner of corners(required(sample.seat(clip)).box)) {
          const checked = transformPoint(turned, transformPoint(base, corner));
          const r = rotate(q, [corner[0] - pivot[0], corner[1] - pivot[1], corner[2] - pivot[2]]);
          near([r[0] + pivot[0] + offset[0], r[1] + pivot[1] + offset[1], r[2] + pivot[2] + offset[2]], [checked[0] + pose.offset[0], checked[1] + pose.offset[1], checked[2] + pose.offset[2]], 3e-3, `working ${workingAngle}, clip ${ci}, angle ${angle}, path ${path}, phase ${k} at ${f}`);
          checks++;
        }
      }
    }
  }
  assert.ok(checks > 1000);
});
