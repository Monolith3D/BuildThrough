import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem, WorkingFrame } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample, Seat } from '../../server/joins/project.ts';
import { resizedSeat } from '../../server/joins/project.ts';
import { buildModel, physicalRotation } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { recipeSample, sizePlayback } from '../../server/joins/sizes.ts';
import { boxCenter, transformBox, transformPoint } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { sizeMovesAt, sizePlaybackProblems } from '../../core/size-recipe.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-pivot-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, 'core'));
fs.mkdirSync(path.join(root, 'fixture'));
// The real recipe interpreter, with its browser-built dependencies. No project data is copied.
for (const name of ['size-recipe', 'frame-model', 'slot-fastener', 'frame-placement', 'checked']) fs.copyFileSync(path.join(ROOT, 'core', name + '.js'), path.join(root, 'core', name + '.js'));
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { fixture: { base: 'fixture/' } } }));

const referenceSize = { build_x: 250, build_y: 250, build_z: 250 };
const recipe = {
  format: 'monolith-size-recipe-v1', axis: 'family', families: { A: { tree: 'T', size: referenceSize } },
  frame: { generator: 'frame', input: { tier: '2020' }, family: { A: 'FL' }, hold: { x: 'mid', y: 'mid', z: 'min' },
    members: { A: { post: 'vertical|front-left', rail: 'bottom-x|front' } } },
  parts: { A: { plate: { x: ['min', 'max'], y: 'mid', z: 'min' } } },
};
fs.writeFileSync(path.join(root, 'fixture/size_recipe.json'), JSON.stringify(recipe));

const placement = (x: number, y = 0, z = 0): number[][] => [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
const seatOf = (local: Box, world = placement(0)): Seat => ({ local, world, box: transformBox(world, local), center: transformPoint(world, boxCenter(local)), fastener: null });
const plate = seatOf({ min: [250, 0, 0], max: [500, 100, 2] }, placement(-250, 50, 20));
const seats = new Map<string, Seat>([
  ['plate', plate],
  ['post', seatOf({ min: [-205, -205, 0], max: [-185, -185, 430] })],
  ['rail', seatOf({ min: [-185, -205, 0], max: [185, -185, 20] })],
]);
const reference: Sample = { key: 'family=A,build_x=250', params: { family: 'A', ...referenceSize }, family: 'family=A', label: 'A 250', code: 'A-250', evaluation: 'tree=T',
  occIds: new Set(seats.keys()), seatsHash: 'reference', seat: id => seats.get(id), stored: true };
const occurrences = new Map<string, Occurrence>([...seats].map(([id, seat]) => [id, {
  ...seat, key: 'occ|' + id, occId: id, geomId: id, name: id, path: ['T', id], scope: ['t'], deflection: null,
}]));
const project: Project = { dataset: 'fixture', projectId: 'fixture', root, occ: occurrences, samples: [reference], checkSamples: new Map([[reference.family, reference]]),
  space: { axes: [{ id: 'family', values: ['A'] }], dimensions: Object.entries(referenceSize).map(([id, value]) => ({ id, min: value, max: id === 'build_x' ? 600 : value, step: 350, default: value })), source: 'declared' },
  evaluator: null, deflectionFile: '', factsHash: '', connections: [], connectionsOf: new Map(), contentHash: 'fixture', references: new Map(), omitted: new Set() };
const fractional: WorkingFrame = { axis: '+y', angle: 90, pivot: { part: { occ: ['plate'] }, at: [0.25, 0.5, 0] } };
function graph(): Graph {
  const g = emptyGraph('fixture'), problems: Problem[] = [];
  g.rev = 7;
  g.joins = [
    { id: 'sheet', verb: 'given', parts: ['plate'], chapter: 'Bench', workingFrame: fractional },
    { id: 'move', verb: 'actuate', base: { result: 'sheet' }, motion: { kind: 'translate', dir: '+y', distance: 10 }, returns: true, chapter: 'Bench' },
  ].map(j => normalizeJoin(j, problems)!);
  assert.deepEqual(problems, []);
  g.presentation = { steps: { move: { title: 'Move the sheet out and back' } } };
  return g;
}
const close = (a: readonly number[], b: readonly number[]): void => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-3, `${a} != ${b}`));

function alignedGraph(): Graph {
  const g = emptyGraph('fixture'), problems: Problem[] = [];
  g.rev = 8;
  g.joins = [normalizeJoin({ id: 'align', chapter: 'Fit', base: { part: 'rail' }, inputs: [{ part: 'plate', how: { kind: 'place', dir: '+z', distance: 1000, align: fractional } }] }, problems)!];
  assert.deepEqual(problems, []);
  g.presentation = { steps: { align: { title: 'Align the plate on the rail' } } };
  return g;
}

test('write normalization accepts exactly one pivot form and refuses invalid fractions for frames and alignments', () => {
  for (const at of [[0, 0.5, 1], [0.5, 0.5, 0]]) {
    const problems: Problem[] = [];
    const pivot = { part: 'plate', at };
    const join = normalizeJoin({ id: 'sheet', verb: 'given', parts: ['plate'], workingFrame: { axis: '+x', angle: 90, pivot } }, problems);
    const aligned = normalizeJoin({ id: 'fit', base: { part: 'rail' }, inputs: [{ part: 'plate', how: { kind: 'place', dir: '+z', align: { axis: '+x', angle: 90, pivot } } }] }, problems);
    assert.deepEqual(problems, []);
    assert.deepEqual(join?.workingFrame?.pivot, { part: { name: 'plate' }, at });
    assert.deepEqual(aligned?.inputs?.[0]?.how.align?.pivot, join?.workingFrame?.pivot);
  }
  for (const pivot of [
    { part: 'plate', at: [-0.01, 0.5, 0] }, { part: 'plate', at: [0.5, 1.01, 0] },
    { part: 'plate', at: [0, 0, NaN] }, { part: 'plate', at: [0, Infinity, 0] },
    { part: 'plate', at: [0, 0] }, { part: 'plate', at: ['0', 0, 0] },
    { part: 'plate', at: [0, 0, 0], point: [0, 0, 0] }, { part: 'plate' },
  ]) for (const aligned of [false, true]) {
    const problems: Problem[] = [];
    const frame = { axis: '+x', angle: 90, pivot };
    normalizeJoin(aligned
      ? { id: 'fit', base: { part: 'rail' }, inputs: [{ part: 'plate', how: { kind: 'place', dir: '+z', align: frame, distance: 20 } }] }
      : { id: 'sheet', verb: 'given', parts: ['plate'], workingFrame: frame }, problems);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE'), JSON.stringify(pivot));
  }
});

test('a pivot stays at the same local fraction when CAD extents and their local datum change, while the old point turns where it is written, with a warning', () => {
  const largeSeat = seatOf({ min: [600, 0, 0], max: [1200, 100, 2] }, placement(-775, 50, 20));
  const larger: Sample = { ...reference, label: 'A 600', seat: id => id === 'plate' ? largeSeat : seats.get(id) };
  for (const sample of [reference, larger]) {
    const problems: Problem[] = [], seat = sample.seat('plate')!;
    const rotation = physicalRotation(project, graph(), sample, fractional, ['plate'], 'sheet', problems)!;
    assert.deepEqual(problems, []);
    close(rotation.local, seat.local!.min.map((v, i) => v + fractional.pivot.at![i]! * (seat.local!.max[i]! - v)));
    close(transformPoint(rotation.matrix, rotation.pivot), rotation.pivot);
    const centre = physicalRotation(project, graph(), sample, { ...fractional, pivot: { part: { occ: ['plate'] }, at: [0.5, 0.5, 0] } }, ['plate'], 'sheet', problems)!;
    close(centre.pivot, [seat.center[0], seat.center[1], seat.box.min[2]]);
    const model = buildModel(project, graph(), [sample]);
    assert.deepEqual(model.problems, []);
    const flat = transformBox(model.samples[0]!.frames.get('sheet#0')!.rotation!.matrix, seat.box);
    assert.ok(Math.abs(flat.max[0] - flat.min[0] - 2) < 1e-6, 'the plate turns 90 degrees about Y');
  }
  const oldPoint: WorkingFrame = { ...fractional, pivot: { part: { occ: ['plate'] }, point: [312.5, 50, 0] } };
  const before: Problem[] = [], after: Problem[] = [];
  assert.ok(physicalRotation(project, graph(), reference, oldPoint, ['plate'], 'sheet', before));
  const turned = physicalRotation(project, graph(), larger, oldPoint, ['plate'], 'sheet', after);
  assert.ok(turned, 'it turns about the point as written');
  close(turned.local, [312.5, 50, 0]);
  assert.deepEqual(before, []);
  assert.deepEqual(after.map(p => [p.code, p.warning]), [['PIVOT_OFF_PART', true]]);
});

test('local CAD extents keep their axes and retain tight bounds on an oblique part', () => {
  const local: Box = { min: [10, 20, 30], max: [260, 120, 32] };
  const c = Math.SQRT1_2;
  for (const world of [
    [[0, -1, 0, 70], [1, 0, 0, 80], [0, 0, 1, 90], [0, 0, 0, 1]],
    [[c, -c, 0, 70], [c, c, 0, 80], [0, 0, 1, 90], [0, 0, 0, 1]],
  ]) {
    const seat = seatOf(local, world), sample: Sample = { ...reference, seat: id => id === 'plate' ? seat : seats.get(id) };
    const problems: Problem[] = [];
    const rotation = physicalRotation(project, graph(), sample, fractional, ['plate'], 'sheet', problems)!;
    assert.deepEqual(problems, []);
    close(rotation.local, [72.5, 70, 30]);
    close(rotation.pivot, transformPoint(world, [72.5, 70, 30]));
    const moved = resizedSeat(seat, { min: seat.box.min.map(v => v + 10) as Vec3, max: seat.box.max.map(v => v + 10) as Vec3 }, [10, 10, 10]);
    close(moved.local!.min, local.min);
    close(moved.local!.max, local.max);
  }
});

test('a loose alignment uses the same fractional pivot through resolution and size compilation', async () => {
  const g = alignedGraph(), larger = await recipeSample(project, recipe, 'A', { ...referenceSize, build_x: 600 });
  const model = buildModel(project, g, [reference, larger]);
  assert.deepEqual(model.problems, []);
  for (const sm of model.samples) {
    const op = sm.operations.get('align')![0]!, seat = sm.sample.seat('plate')!;
    assert.equal(op.phases[0]?.kind, 'turn');
    close(op.hinge!.local, [seat.local!.min[0] + 0.25 * (seat.local!.max[0] - seat.local!.min[0]), 50, 0]);
    close(op.hinge!.origin, transformPoint(seat.world, op.hinge!.local));
  }
  const playback = await sizePlayback(project, g);
  assert.ok(playback);
  assert.deepEqual(playback.families['A']!.problems, []);
  assert.ok(Object.values(playback.families['A']!.tracks).some(t => t.pivotPoint !== undefined));
});

test('the size recipe compiles both the held result placement and its changing local pivot into playback', async () => {
  const g = graph(), larger = await recipeSample(project, recipe, 'A', { ...referenceSize, build_x: 600 });
  const baseModel = buildModel(project, g, [reference]), largeModel = buildModel(project, g, [reference, larger]);
  assert.deepEqual(baseModel.problems, []);
  assert.deepEqual(largeModel.problems, []);
  const base = compileGraph(baseModel), large = compileGraph({ ...largeModel, samples: [largeModel.samples[1]!] });
  assert.deepEqual(base.errors, []);
  assert.deepEqual(large.errors, []);
  const playback = await sizePlayback(project, g, { offGrid: [{ ...referenceSize, build_x: 425 }] });
  assert.ok(playback);
  assert.deepEqual(sizePlaybackProblems(playback), []);
  const family = playback.families['A']!;
  assert.deepEqual(family.problems, []);
  assert.ok(family.offGridMm < 1e-3);
  assert.equal(project.checkSamples.size, 1);
  assert.equal(project.checkSamples.get(reference.family), reference, 'size playback never adds geometry check samples');
  const moves = sizeMovesAt(family, larger.params as Record<string, number>);
  type Track = { id: string; target: string; channel: string; from: number[]; to: number[]; pivot?: number[]; pivotFrame?: { target: string; point: number[] } };
  type Stage = { initial: { pose: Record<string, number[]>; rotationPivot: Record<string, number[]> }; segments: { tracks: Track[]; bridgeBefore?: { tracks: Track[] } }[] };
  const stages = (doc: typeof base.doc) => (doc['seq'] as { stageTimelines: Record<string, Stage> }).stageTimelines;
  let pivotPoints = 0, translations = 0;
  const moved = (v: number[], index: number | undefined): number[] => v.map((x, i) => x + (index === undefined ? 0 : moves[index]![i]!));
  for (const [id, stage] of Object.entries(stages(base.doc))) {
    const other = stages(large.doc)[id]!;
    for (const [target, v] of Object.entries(stage.initial.pose)) close(moved(v, family.poses[id]?.[target]), other.initial.pose[target]!);
    for (const [target, v] of Object.entries(stage.initial.rotationPivot)) close(moved(v, family.pivots[id]?.[target]), other.initial.rotationPivot[target]!);
    const tracks = (s: Stage) => s.segments.flatMap(x => [...x.tracks, ...(x.bridgeBefore?.tracks ?? [])]);
    const targetTracks = new Map(tracks(other).map(t => [t.id, t]));
    for (const track of tracks(stage)) {
      const target = targetTracks.get(track.id)!, changes = family.tracks[track.id];
      if (track.channel === 'translation') {
        for (const end of ['from', 'to'] as const) close(moved(track[end], changes?.[end]), target[end]);
        translations++;
      } else if (track.pivotFrame && target.pivotFrame) {
        close(moved(track.pivot!, changes?.pivot), target.pivot!);
        close(moved(track.pivotFrame.point, changes?.pivotPoint), target.pivotFrame.point);
        assert.ok(changes?.pivotPoint !== undefined, 'the local pivot moves as the plate stretches');
        const seat = larger.seat('plate')!;
        const resolved = transformPoint(seat.world, target.pivotFrame.point as Vec3);
        close(resolved, target.pivot!);
        close(resolved, [seat.box.min[0] + 0.25 * (seat.box.max[0] - seat.box.min[0]), 100, 20]);
        pivotPoints++;
      }
    }
  }
  assert.ok(pivotPoints > 0 && translations > 0, 'compares actual held rotation and translation tracks');
});

test('Builder playback uses the published local pivot and held placement at both sizes and restores the reference', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const THREE = await import('three');
  const { setModel } = await import('../../core/state-model.js');
  const { setConfiguration } = await import('../../core/state-configuration.js');
  const { setMatrix } = await import('../../core/state-matrix.js');
  const { setSequence } = await import('../../core/state-sequence.js');
  const { setDimensionSurfaceGate } = await import('../../core/dimensions.js');
  const { setSizeDocuments, PARAMETRIC_SURFACE } = await import('../../core/size-documents.js');
  const { syncParametricScene } = await import('../../core/parametric-scene.js');
  const { hydrateTimelineRuntime, sampleTimelineState, validateStageTimelineSequence } = await import('../../core/stage-timeline.js');
  const g = graph(), model = buildModel(project, g, [reference]);
  const sequence = compileGraph(model).doc['seq'] as Parameters<typeof sampleTimelineState>[0];
  (sequence as { authority?: unknown }).authority = { version: 1, authoring: 'sequence', joinGraphRev: g.rev };
  const playback = await sizePlayback(project, g);
  assert.ok(playback);
  const registry = new Map();
  for (const [id, seat] of seats) {
    const local = seat.local!, c = boxCenter(local), extent = local.max.map((v, i) => v - local.min[i]!);
    const geometry = new THREE.BoxGeometry(...extent as Vec3).translate(...c);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.position.set(seat.world[0]![3]!, seat.world[1]![3]!, seat.world[2]![3]!);
    mesh.userData.seat = mesh.position.clone();
    mesh.userData.baseQuat = mesh.quaternion.clone();
    const m = seat.world.flat().map((v, i) => [3, 7, 11].includes(i) ? v / 10 : v);
    registry.set('occ|' + id, { meshes: [mesh], name: id, occId: id, m });
  }
  setModel('registry', registry);
  setMatrix('MAT', { axes: [{ id: 'family', values: [{ code: 'A', default: true }] }], rows: [], dimensions: project.space.dimensions.map(d => ({ ...d, surface: PARAMETRIC_SURFACE })) } as never);
  setDimensionSurfaceGate({ available: () => true, offered: () => true });
  setConfiguration('treeCfg', { family: 'A' });
  setConfiguration('cfgSize', { ...referenceSize });
  setSequence('SEQ', sequence as never);
  hydrateTimelineRuntime(sequence);
  assert.deepEqual(validateStageTimelineSequence(sequence), []);
  setSizeDocuments({ recipe: recipe as never, playback, sections: new Map() });
  const steps = sequence.steps!.map((_, i) => i);
  assert.ok(steps.length > 0);
  const read = () => steps.map(i => [0, 250, 500].map(ms => sampleTimelineState(sequence, i, ms)));
  const before = read();
  assert.ok(before.every(states => states.every(state => state.rotation['occ|plate'] && state.rotationPivot['occ|plate'])), 'samples the held plate in every step');
  const original = JSON.stringify(sequence);
  for (const build_x of [600, 425, 600]) {
    const size = { ...referenceSize, build_x };
    const sample = await recipeSample(project, recipe, 'A', size);
    const at = buildModel(project, g, [reference, sample]);
    const expected = compileGraph({ ...at, samples: [at.samples[1]!] }).doc['seq'] as typeof sequence;
    setConfiguration('cfgSize', size);
    assert.equal(syncParametricScene(), true);
    // The runtime resolver now sees the resized reference meshes. Both pivot forms are still local mm
    // on the timeline, with the fractional meaning resolved by the compiler's actual size recipe.
    for (const i of steps) for (const ms of [0, 250, 500]) {
      const actual = sampleTimelineState(sequence, i, ms), want = sampleTimelineState(expected, i, ms);
      for (const field of ['pose', 'rotation', 'rotationPivot'] as const) for (const [target, vector] of Object.entries(want[field] ?? {})) close(actual[field]![target]!, vector);
      const mesh = registry.get('occ|plate').meshes[0], box = mesh.geometry.boundingBox;
      const pivot = new THREE.Vector3(...actual.rotationPivot['occ|plate'] as Vec3);
      const q = new THREE.Quaternion(...actual.rotation['occ|plate'] as [number, number, number, number]);
      const pose = new THREE.Vector3(...actual.pose['occ|plate'] as Vec3);
      const lowest = (pv: InstanceType<typeof THREE.Vector3>, rq: InstanceType<typeof THREE.Quaternion>, at: InstanceType<typeof THREE.Vector3>): number => Math.min(...Array.from({ length: 8 }, (_, k) => new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z)
        .add(mesh.userData.seat).sub(pv).applyQuaternion(rq).add(pv).add(at).z));
      // The turned plate stands where the compiler puts it at this size: it is built at its seat, turned about its pivot.
      const wanted = lowest(new THREE.Vector3(...want.rotationPivot['occ|plate'] as Vec3), new THREE.Quaternion(...want.rotation['occ|plate'] as [number, number, number, number]), new THREE.Vector3(...want.pose['occ|plate'] as Vec3));
      assert.ok(Math.abs(lowest(pivot, q, pose) - wanted) < 1e-3, 'the turned plate rests where the compiler puts it');
    }
  }
  setConfiguration('cfgSize', { ...referenceSize });
  assert.equal(syncParametricScene(), true);
  assert.deepEqual(read(), before, 'switching sizes never accumulates corrections');
  assert.equal(JSON.stringify(sequence), original, 'restores the original local pivot and sequence points');
  setSizeDocuments(null);
});
