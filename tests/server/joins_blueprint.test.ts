// The join graph blueprint, rule by rule, each with a negative control that fails without the rule: units and
// instances, copies and their witnesses, the guide's derived visibility, computation following the guide, the six
// invariants on the graph, the audit receipts, readable acceptances and the refused v1 store.
// Synthetic boxes stand in for CAD. No SolidCraft or OCCT worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_blueprint.test.ts
import { presentOf } from '../../server/joins/operations.ts';
import { openPage } from './opened_guide.support.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin, normalizeTeaching } from '../../server/joins/model.ts';
import type { Graph, Join, Problem } from '../../server/joins/model.ts';
import { at, got, must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import { guideSteps, playedOperations } from '../../server/joins/guide.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { testing as geometry } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import type { PhysicalIssue } from '../../server/joins/geometry.ts';
import { fillAcceptances } from '../../server/joins/api.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-blueprint-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const store = await import('../../server/joins/store.ts');
type Json = Record<string, unknown>;
const vec = (x: number, y: number, z: number): Vec3 => [x, y, z];
const joinOf = (g: Graph, id: string): Join => must(g.joins.find(j => j.id === id), id);

// ------------------------------------------------------------------ a synthetic design

interface Part { id: string; name: string; at: Vec3; size: Vec3 }
/** A part as the CAD has it: a box of `size` seated at `at` (its world placement a translation). */
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[], omitted: string[] = []): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'blueprint', projectId: 'blueprint', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set(omitted) } as unknown as Project;
}
function graphOf(joins: Json[], presentation: Json = {}): Graph {
  const graph = emptyGraph('blueprint'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = presentation;
  return graph;
}
const only = (model: GraphModel): SampleModel => at(model.samples, 0);
const codes = (model: GraphModel, graph = model.graph): string[] => checkInvariants(model, graph).violations.map(v => `${v.invariant}:${v.code}`);

/** Four identical corners with an insert each, prepared on the bench and brought whole into a sheet fitted to a frame. */
function bench(extra: Part[] = [], corner3: Vec3 = [300, 0, 6]): { project: Project; graph: Graph } {
  const parts: Part[] = [
    { id: 'frame', name: 'frame', at: [150, 400, 0], size: [400, 20, 20] },
    { id: 'sheet', name: 'sheet', at: [150, 200, 0], size: [400, 4, 100] },
    ...[0, 1, 2, 3].flatMap(i => [
      { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 20, 10] as Vec3 },
      { id: `insert${i}`, name: 'insert', at: i === 3 ? corner3 : vec(i * 100, 0, 6), size: [4, 4, 2] as Vec3 },
    ]),
    ...extra,
  ];
  return { project: design(parts), graph: graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] },
    { id: 'prep', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'rear', chapter: 'Assemble', base: { part: { occ: ['sheet'] } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: '-y', distance: 30 } }] },
    { id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '-y', distance: 30 } }] },
  ]) };
}

// ------------------------------------------------------------------ units, instances, copies

test('identical instances are copies: the first taught and swept, the rest proven by their witness and never swept', () => {
  const { project, graph } = bench();
  const model = buildModel(project, graph), sm = only(model);
  assert.deepEqual(sm.copies.classes.get('prep'), [['prep#0', 'prep#1', 'prep#2', 'prep#3']]);
  for (const i of [1, 2, 3]) {
    const w = sm.copies.instances.get(`prep|prep#${i}`);
    assert.equal(w?.of, 'prep#0');
    assert.equal(w?.mapping.get(`insert0`), `insert${i}`, 'the witness maps every part of the copy');
  }
  assert.deepEqual(model.steps.filter(s => s.join === 'prep').map(s => s.key), ['js_prep', 'js_prep_copies']);
  // Computation follows the guide: only the first corner's insert is swept.
  assert.deepEqual(playedOperations(sm, 'prep').map(op => op.instance), ['prep#0']);
  assert.ok((sm.operations.get('prep') ?? []).filter(op => op.instance !== 'prep#0').every(op => op.copy));
  assert.deepEqual(geometry.guidedPieces(sm, 'prep').map(p => p.op.instance), ['prep#0'], 'a bench copy needs no static read');
  // A copy moving as a unit into something larger is checked as that move, by the join that takes it.
  assert.equal(playedOperations(sm, 'rear').filter(op => op.kind === 'unit').length, 4);
  assert.deepEqual(codes(model), []);
});

test('a distinct instance is its own class: re-proved by a taught step of its own, never assumed a copy', () => {
  const { project, graph } = bench([], [300, 0, -6]);
  const model = buildModel(project, graph), sm = only(model);
  assert.deepEqual(sm.copies.classes.get('prep'), [['prep#0', 'prep#1', 'prep#2'], ['prep#3']]);
  assert.equal(sm.copies.instances.has('prep|prep#3'), false);
  assert.deepEqual(model.steps.filter(s => s.join === 'prep').map(s => s.key), ['js_prep', 'js_prep_2', 'js_prep_copies']);
  assert.deepEqual(playedOperations(sm, 'prep').map(op => op.instance).sort(), ['prep#0', 'prep#3']);
  assert.deepEqual(sm.states.get('js_prep_2')?.played?.id, 'prep#3');
  assert.ok(checkInvariants(model).information.some(x => x.code === 'SEVERAL_CLASSES'));
});

test('a completed unit reappearing after another class preserves its first taught arrival pose', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const { timelineRecord } = await import('../../server/sequence/stage-timeline.ts');
  const { placeAt } = await import('../../core/motion.ts');
  const { project, graph } = bench([], [300, 0, -6]);
  const built = compileGraph(buildModel(project, graph));
  assert.deepEqual(built.errors, []);
  const seq = (built.doc as { seq: Parameters<typeof timelineRecord>[0] }).seq;
  const index = must(seq.steps?.findIndex(s => s.key === 'js_prep'), 'taught step');
  const record = must(timelineRecord(seq, index), 'Builder record');
  const track = must(record.segment.tracks?.find(t => t.target === 'occ|insert0' && t.channel === 'translation'), 'insert track');
  const p0 = must(record.start.pose[track.target], 'start pose') as Vec3;
  const p1 = must(record.finish.pose[track.target], 'finish pose') as Vec3;
  assert.deepEqual(p0, track.from, 'later reappearance must not seed the first arrival at its completed pose');
  assert.deepEqual(p1, track.to);
  const page = openPage(seq, 'js_prep'), at = (ms: number) => placeAt(page, track.target, ms).at;
  assert.deepEqual([at(0), at(250), at(500)], [track.from, p0.map((v, i) => (v + numAt(p1, i)) / 2), track.to]);
  const copies = must(timelineRecord(seq, must(seq.steps?.findIndex(s => s.key === 'js_prep_copies'), 'copies step')), 'copies record');
  assert.deepEqual(copies.start.pose[track.target], track.to, 'the later still reveal remains completed');
});

test('a step meets only what the guide shows: copies not yet shown are not in a taught operation\'s way', () => {
  // Four corners built in place, the fourth with its insert reversed: js_prep_2 teaches it before the copies step shows the second and third.
  const parts: Part[] = [
    { id: 'frame', name: 'frame', at: [150, 0, -10], size: [400, 40, 10] },
    ...[0, 1, 2, 3].flatMap(i => [{ id: `corner${i}`, name: 'corner', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) }, { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, i === 3 ? -6 : 6), size: vec(4, 4, 2) }]),
  ];
  const model = buildModel(design(parts), graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] },
    { id: 'prep', chapter: 'Fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ])), sm = only(model);
  assert.deepEqual(sm.copies.classes.get('prep'), [['prep#0', 'prep#1', 'prep#2'], ['prep#3']]);
  const state = got(sm.states, 'js_prep_2'), op = must(playedOperations(sm, 'prep').find(o => o.instance === 'prep#3'), 'the distinct corner\'s operation');
  const hidden = ['corner1', 'corner2', 'insert1', 'insert2'];
  assert.ok(hidden.every(p => !state.start.has(p)), 'the copies are not shown yet');
  assert.deepEqual(presentOf(op).filter(p => hidden.includes(p)), [], 'so the taught operation does not meet them');
  assert.ok(presentOf(op).every(p => state.start.has(p)), 'everything it meets is shown when its step starts');
  assert.ok(presentOf(op).includes('frame') && presentOf(op).includes('corner0'), 'what is installed in place stays in its way');
});

test('whole-unit paths and loose-part directions can use the arriving part CAD frame', () => {
  const { project, graph } = bench();
  const rotations = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, -1, 0], [0, 0, 1]],
    [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
  ];
  for (const i of [0, 1, 2, 3]) for (const id of [`corner${i}`, `insert${i}`]) {
    const part = got(project.occ, id), rotation = at(rotations, id.startsWith('insert') ? (i + 1) % rotations.length : i);
    for (const row of [0, 1, 2]) for (const col of [0, 1, 2]) at(part.world, row)[col] = numAt(at(rotation, row), col);
  }
  const expected = [[10, -20, 0], [20, 10, 0], [-10, 20, 0], [-20, -10, 0]];
  const rear = joinOf(graph, 'rear');
  must(rear.inputs?.[0], 'input').how = { kind: 'path', via: [[{ dir: 'part:+x', distance: 10 }, { dir: 'part:-y', distance: 20 }]] };
  let model = buildModel(project, graph), sm = only(model);
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  const arrivals = must(sm.nodes.get('rear'), 'rear').instances.flatMap(i => i.arrivals);
  assert.equal(arrivals.length, 4);
  for (const a of arrivals) {
    const i = Number(must(a.occ.find(p => p.startsWith('corner')), 'origin').slice(6));
    assert.deepEqual(a.legs, [at(expected, i)]);
    assert.deepEqual([...a.occ].sort(), [`corner${i}`, `insert${i}`], 'the prepared unit arrives whole');
  }
  must(rear.inputs?.[0], 'input').how = { kind: 'slide', dir: 'part:+x', distance: 10 };
  sm = only(buildModel(project, graph));
  for (const a of got(sm.nodes, 'rear').instances.flatMap(i => i.arrivals)) {
    const i = Number(must(a.occ.find(p => p.startsWith('corner')), 'origin').slice(6));
    assert.deepEqual(a.dir, at(rotations, i).map(row => numAt(row, 0)), 'plain directions use the origin too');
  }
  // A receiver-relative direction keeps its existing meaning, independent of the moving unit's frame.
  must(rear.inputs?.[0], 'input').how = { kind: 'slide', dir: 'base:+x', distance: 10 };
  sm = only(buildModel(project, graph));
  assert.ok(must(sm.nodes.get('rear'), 'rear').instances.flatMap(i => i.arrivals).every(a => JSON.stringify(a.dir) === '[1,0,0]'));
  // Loose parts use their own frame too, not an arbitrary member of their receiver.
  must(joinOf(graph, 'prep').inputs?.[0], 'input').how = { kind: 'place', dir: 'part:+x', distance: 10 };
  model = buildModel(project, graph); sm = only(model);
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  for (const inst of must(sm.nodes.get('prep'), 'prep').instances) for (const a of inst.arrivals) {
    const i = Number(must(a.occ[0], 'insert').slice(6));
    assert.deepEqual(a.dir, at(rotations, (i + 1) % rotations.length).map(row => numAt(row, 0)));
  }
  got(project.occ, 'insert0').fastener = { axis: [0, 0, 1], head: [0, 0, 1] };
  assert.ok(only(buildModel(project, graph)).problems.some(p => p.code === 'FASTENER_OFF_AXIS'), 'a local frame never bypasses the fastener axis');
  must(rear.inputs?.[0], 'input').how = { kind: 'slide', dir: 'part:unknown', distance: 10 };
  assert.ok(only(buildModel(project, graph)).problems.some(p => p.code === 'BAD_DIRECTION'), 'an invalid local axis never falls back');
});

/** A plate with three nuts, then three screws each into its nut, one window each. */
function attachments(screwOnPlate = false, otherNut = false): GraphModel {
  const parts: Part[] = [
    { id: 'plate', name: 'plate', at: [100, 0, 0], size: [300, 40, 4] },
    ...[0, 1, 2].flatMap(i => [
      { id: `nut${i}`, name: otherNut && i === 2 ? 'nut_b' : 'nut', at: [i * 100, 0, 4] as Vec3, size: [8, 8, 4] as Vec3 },
      { id: `screw${i}`, name: 'screw', at: [i * 100, 0, screwOnPlate ? 6 : 9] as Vec3, size: [3, 3, screwOnPlate ? 10 : 6] as Vec3 },
    ]),
  ];
  const project = design(parts);
  return buildModel(project, graphOf([
    { id: 'nuts', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { name: 'nut*' }, how: { kind: 'place', dir: '+z', distance: 10 }, together: true }] },
    { id: 'screws', chapter: 'Build', base: { result: 'nuts' }, inputs: [{ part: { name: 'screw' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
  ]));
}

test('attachment copies need their receiving interface mapped onto receivers of their own', () => {
  const own = only(attachments());
  assert.deepEqual([...own.copies.windows.keys()].sort(), ['screws|nuts#0|1', 'screws|nuts#0|2'], 'each screw into its own nut: copies of the first');
  assert.equal(own.copies.windows.get('screws|nuts#0|2')?.mapping.get('nut0'), 'nut2', 'the witness maps the receiver too');
  assert.deepEqual(playedOperations(own, 'screws').map(op => op.movers[0]), ['screw0']);
  // Negative controls: a receiver shared with the first window (the plate) proves nothing, and neither does another receiver body.
  assert.equal(only(attachments(true)).copies.windows.size, 0, 'screws resting on the shared plate are played');
  assert.equal(only(attachments(false, true)).copies.windows.size, 0, 'a screw into another kind of nut is played, and so is every window before it');
});

for (const [name, cad, moved, copies] of [['moved away from', 104, 600, 1], ['moved onto', 600, 104, 2]] as const) test(`a build reads what a window rests on at its own seats: a stop ${name} the second screw in another build`, () => {
  const stop = (x: number): Part => ({ id: 'stop', name: 'stop', at: [x, 0, 10], size: [5, 5, 2] });
  const project = design([
    { id: 'plate', name: 'plate', at: [100, 0, 0], size: [300, 40, 4] }, stop(cad),
    ...[0, 1, 2].flatMap(i => [{ id: `nut${i}`, name: 'nut', at: vec(i * 100, 0, 4), size: vec(8, 8, 4) }, { id: `screw${i}`, name: 'screw', at: vec(i * 100, 0, 9), size: vec(3, 3, 6) }]),
  ]);
  const graph = graphOf([
    { id: 'nuts', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: '+z', distance: 10 }, together: true }, { part: { name: 'stop' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'screws', chapter: 'Build', base: { result: 'nuts' }, inputs: [{ part: { name: 'screw' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
  ]);
  const still = at(project.samples, 0), elsewhere = occurrence(stop(moved)), other: Sample = { ...still, key: 'two', label: 'two', code: 'two', evaluation: 'two', seatsHash: 'two', seat: id => id === 'stop' ? elsewhere : still.seat(id) };
  for (const order of [[still, other], [other, still]]) {
    project.samples = order;
    const { samples } = buildModel(project, graph, order), windows = (sample: Sample): number => must(samples.find(sm => sm.sample === sample), 'build').copies.windows.size;
    assert.equal(windows(still), copies, 'at its CAD seat');
    assert.equal(windows(other), 3 - copies, 'where this build has it');
  }
});

test('a tray is refused: the instances of one join get the same work', () => {
  const { project } = bench();
  const graph = graphOf([
    { id: 'prep', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { occ: ['insert0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ]);
  const model = buildModel(project, graph);
  assert.ok(only(model).problems.some(p => p.code === 'TRAY_RESULT' && p.subject === 'prep#1'));
  assert.ok(codes(model).includes('2:TRAY_RESULT'));
});

test('a result is taken by whole instances: count chooses by geometry, a tie at the cut is refused', () => {
  const { project } = bench();
  const take = (count: number, sheetAt?: Vec3): GraphModel => {
    const p = sheetAt ? design([...[...project.occ.values()].filter(o => o.occId !== 'sheet').map(o => ({ id: o.occId, name: o.name, at: o.center, size: o.box.max.map((v, i) => v - numAt(o.box.min, i)) as Vec3 })), { id: 'sheet', name: 'sheet', at: sheetAt, size: [40, 4, 100] }]) : project;
    return buildModel(p, graphOf([
      { id: 'prep', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'rear', chapter: 'Assemble', base: { part: { occ: ['sheet'] } }, inputs: [{ result: 'prep', count, how: { kind: 'place', dir: '-y', distance: 30 } }] },
    ]));
  };
  // A small sheet beside the second corner takes that corner: the nearest seat decides.
  const near = only(take(1, [100, 30, 0]));
  assert.deepEqual(at(got(near.nodes, 'rear').instances, 0).arrivals.map(a => a.unit), ['prep#1']);
  // A sheet midway between two corners cannot say which: refused, never guessed.
  const tie = only(take(1, [150, 30, 0]));
  assert.ok(tie.problems.some(p => p.code === 'AMBIGUOUS_INSTANCE'), JSON.stringify(tie.problems.map(p => p.code)));
});

// ------------------------------------------------------------------ the invariants, each with its negative control

test('a complete guide holds all six invariants', () => {
  const { project, graph } = bench();
  const report = checkInvariants(buildModel(project, graph), graph);
  assert.equal(report.ok, true, JSON.stringify(report.violations.slice(0, 3)));
  assert.deepEqual(Object.values(report.invariants).map(x => x.ok), [true, true, true, true, true, true]);
});

test('invariant 1: a part shown before a join names it is a violation', () => {
  const { project, graph } = bench();
  const model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.start = new Set([...s.start, 'sheet']); }
  assert.ok(codes(model).includes('1:SHOWN_BEFORE_NAMED'));
});

test('invariant 2: a unit shown in part, a unit moved in part, a missing taught step and an unproven copy are violations', () => {
  const { project, graph } = bench();
  let model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_rear'); s.finish = new Set([...s.finish].filter(p => p !== 'insert2')); }
  assert.ok(codes(model).includes('2:UNIT_SPLIT'), 'a corner shown without its insert');
  model = buildModel(project, graph);
  const op = must(playedOperations(only(model), 'rear').find(o => o.kind === 'unit'), 'unit operation');
  op.movers = op.movers.slice(0, 1);
  assert.ok(codes(model).includes('2:PART_MOVED_ALONE'), 'a corner moved without its insert');
  model = buildModel(project, graph);
  model.steps.splice(model.steps.findIndex(s => s.key === 'js_prep'), 1);
  assert.ok(codes(model).includes('2:STEP_MISSING'), 'the first corner never taught');
  model = buildModel(project, graph);
  only(model).copies.instances.delete('prep|prep#2');
  assert.ok(codes(model).includes('2:COPY_UNPROVEN'), 'a copy without its witness');
});

test('invariant 3: a part no join names is in the rest of the machine, implicitly, and an omission accounts for it too', () => {
  const { graph } = bench();
  const extra: Part = { id: 'stray', name: 'stray', at: [900, 900, 900], size: [1, 1, 1] };
  const parts = [...bench().project.occ.values()].map(o => ({ id: o.occId, name: o.name, at: o.center, size: o.box.max.map((v, i) => v - numAt(o.box.min, i)) as Vec3 }));
  const third = (model: GraphModel, g = model.graph): string[] => checkInvariants(model, g).violations.filter(v => v.invariant === 3 && v.part === 'stray').map(v => v.code);
  // No given without parts is written: the implicit rest holds the stray part, so it is accounted for and no step owes it.
  assert.deepEqual(third(buildModel(design([...parts, extra]), graph)), []);
  assert.deepEqual(third(buildModel(design([...parts, extra], ['stray']), graph)), []);
  // Only where a join of another kind holds the id rest is there no rest to hold it: then it is unaccounted.
  const renamed: Graph = { ...graph, joins: graph.joins.map(j => j.id === 'frame' ? { ...j, id: 'rest' } : j.base && 'result' in j.base && j.base.result === 'frame' ? { ...j, base: { result: 'rest' } } : j) };
  assert.deepEqual(third(buildModel(design([...parts, extra]), renamed)), ['PART_UNACCOUNTED']);
  assert.deepEqual(third(buildModel(design([...parts, extra], ['stray']), renamed)), []);
});

test('invariant 5: an acceptance without its readable fields is a violation', () => {
  const { project, graph } = bench();
  joinOf(graph, 'rear').intent = { acceptances: [{ code: 'SWEEP_COLLISION', identity: 'a'.repeat(64), decision: 'decision-1' }] };
  const model = buildModel(project, graph);
  assert.ok(codes(model, graph).includes('5:ACCEPTANCE_UNREADABLE'));
  joinOf(graph, 'rear').intent = { acceptances: [{ code: 'SWEEP_COLLISION', identity: 'a'.repeat(64), decision: 'decision-1',
    mover: { occ: 'corner0', name: 'corner' }, other: { occ: 'sheet', name: 'sheet' }, phase: 'into the seat', at: { value: 0.3, unit: 'mm' }, extent: null, extentNote: 'not measured' }] };
  assert.ok(!codes(buildModel(project, graph), graph).includes('5:ACCEPTANCE_UNREADABLE'));
});

test('invariant 6: on the bench one unit and what arrives, in place everything installed stays', () => {
  const { project, graph } = bench();
  let model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.finish = new Set([...s.finish, 'corner1']); }
  assert.ok(codes(model).includes('6:BENCH_EXTRA_UNIT'), 'another bench unit in sight');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.start = new Set([...s.start].filter(p => p !== 'corner0')); }
  assert.ok(codes(model).includes('6:BENCH_SUBJECT_HIDDEN'), 'the unit worked on out of sight');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_fit'); s.start = new Set([...s.start].filter(p => p !== 'frame')); }
  assert.ok(codes(model).includes('6:INSTALLED_HIDDEN'), 'the frame hidden in place');
  // Every boundary of a bench step: a beat, and the copies step showing more or less than its finished copies.
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.beats[0] = new Set([...at(s.beats, 0), 'corner1']); }
  assert.ok(codes(model).includes('6:BENCH_EXTRA_UNIT'), 'another bench unit in sight during a beat');
  // The bench copies step shows the taught unit finished and its copies as render-only copies standing for their
  // real parts, which stay out of sight (the shipped manuals' duplicate grid).
  model = buildModel(project, graph);
  const copies = got(only(model).states, 'js_prep_copies');
  assert.deepEqual(copies.represented?.map(r => [r.kind, r.copies.length]), [['grid', 3]], 'three copies in a grid beside the taught corner');
  assert.ok(copies.finish.has('corner0') && !copies.finish.has('corner1') && !copies.finish.has('corner2') && !copies.finish.has('corner3'), 'the taught corner is shown, the copies are not');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.finish = new Set([...s.finish, 'frame']); }
  assert.ok(codes(model).includes('6:BENCH_EXTRA_UNIT'), 'the bench copies step shows only its copies');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.finish = new Set([...s.finish, 'corner2']); }
  assert.ok(codes(model).includes('6:BENCH_EXTRA_UNIT'), 'a represented copy is never shown by its real parts');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.finish = new Set([...s.finish].filter(p => p !== 'corner0')); }
  assert.ok(codes(model).includes('6:BENCH_SUBJECT_HIDDEN'), 'and the taught unit stays in sight');
  model = buildModel(project, graph);
  const state = got(only(model).states, 'js_prep_copies');
  state.represented = (state.represented ?? []).map(r => ({ ...r, copies: r.copies.slice(1) }));
  assert.ok(codes(model).includes('6:COPY_NOT_REPRESENTED'), 'every copy has a render-only copy standing for it');
});

test('invariant 6 in place: the copies step and every beat keep what is installed, and the copies show once done as render-only copies', () => {
  const parts: Part[] = [
    { id: 'frame', name: 'frame', at: [150, 0, -10], size: [400, 40, 10] },
    ...[0, 1, 2].flatMap(i => [{ id: `corner${i}`, name: 'corner', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) }, { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, 6), size: vec(4, 4, 2) }]),
  ];
  const project = design(parts), graph = graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] },
    { id: 'prep', chapter: 'Fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ]);
  const six = (model: GraphModel): string[] => codes(model).filter(c => c.startsWith('6:'));
  assert.deepEqual(six(buildModel(project, graph)), [], 'the guide as derived holds');
  let model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.start = new Set([...s.start].filter(p => p !== 'frame')); s.finish = new Set([...s.finish].filter(p => p !== 'frame')); }
  assert.deepEqual(six(model), ['6:INSTALLED_HIDDEN'], 'the frame hidden by the copies step');
  // The copies show as render-only copies, never as their real parts where they lie.
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.finish = new Set([...s.finish, 'insert2']); }
  assert.ok(six(model).includes('6:COPY_SHOWN_IN_PLACE'), 'a copy shown as its real part');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep_copies'); s.start = new Set([...s.start, 'insert2']); }
  assert.ok(six(model).includes('6:COPY_SHOWN_IN_PLACE'), 'a copy shown as its real part when the step starts');
  model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.beats[0] = new Set([...at(s.beats, 0)].filter(p => p !== 'frame')); }
  assert.deepEqual(six(model), ['6:INSTALLED_HIDDEN'], 'the frame hidden during a beat, though shown at the start and the end');
});

test('copies installed in place stay installed: taught for invariant 3, met by later checks, owed a render-only copy', () => {
  const parts: Part[] = [
    { id: 'frame', name: 'frame', at: [150, 0, -10], size: [400, 40, 10] },
    ...[0, 1, 2].flatMap(i => [
      { id: `corner${i}`, name: 'corner', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) },
      { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, 6), size: vec(4, 4, 2) },
      { id: `clip${i}`, name: 'clip', at: vec(i * 100, 0, 11), size: vec(6, 6, 2) },
    ]),
  ];
  const project = design(parts);
  const prep = { id: 'prep', chapter: 'Fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] };
  const frame = { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] };
  // With no later step, the copies are shown by their render-only copies alone: invariant 3 counts them shown.
  const alone = buildModel(design(parts.filter(p => p.name !== 'clip')), graphOf([frame, prep]));
  assert.deepEqual(codes(alone).filter(c => c.startsWith('3:') || c.startsWith('6:')), [], 'represented copies are shown, nothing else is owed');
  // A later step of the stage, on another unit, meets the installed copies though they are out of sight: they are
  // physically there.
  // (The preparation is written first, so its branch is walked before the frame's.)
  const model = buildModel(project, graphOf([prep, frame, { id: 'clips', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { name: 'clip' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }]));
  const state = got(only(model).states, 'js_clips');
  assert.ok(state.hiddenInstalled?.has('corner1') && !state.start.has('corner1'), 'out of sight, still installed');
  const clip = must(only(model).operations.get('clips')?.[0], 'clip operation');
  for (const p of ['corner1', 'insert1', 'corner2', 'insert2']) assert.ok(presentOf(clip).includes(p), `${p} is met by the clip's checks`);
  // A step continuing the copied unit itself defers its copies: they show done after it, never between its steps.
  const continued = buildModel(project, graphOf([frame, prep, { id: 'clips', chapter: 'Fit', base: { result: 'prep' }, inputs: [{ part: { name: 'clip' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }]));
  assert.deepEqual(continued.steps.map(st => st.key), ['js_prep', 'js_clips', 'js_clips_copies']);
  assert.deepEqual(codes(continued).filter(c => c.startsWith('3:') || c.startsWith('6:')), []);
  // Attachment copies are owed their render-only copies too, from the witnesses, and their real parts are refused.
  const screwed = attachments();
  const copiesState = got(only(screwed).states, 'js_screws_copies');
  assert.deepEqual(codes(screwed).filter(c => c.startsWith('6:')), [], 'as derived');
  copiesState.represented = [];
  copiesState.start = new Set([...copiesState.start, 'screw1', 'screw2']); copiesState.finish = new Set([...copiesState.finish, 'screw1', 'screw2']);
  assert.ok(codes(screwed).includes('6:COPY_NOT_REPRESENTED'), 'an attachment copy without its render-only copy');
});

test('copies installed in place hold what rests on them, and an attachment copy carried on in its stage shows its real parts', () => {
  // Three corners with their inserts in place on the floor beside a frame, then a cap on the third insert (a copy, out of sight).
  const parts: Part[] = [
    { id: 'frame', name: 'frame', at: [100, 100, 0], size: [400, 40, 10] },
    ...[0, 1, 2].flatMap(i => [{ id: `corner${i}`, name: 'corner', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) }, { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, 6), size: vec(4, 4, 2) }]),
    { id: 'cap', name: 'cap', at: [200, 0, 8], size: [6, 6, 2] },
  ];
  const project = design(parts);
  const model = buildModel(project, graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Frame', parts: [{ occ: ['frame'] }] },
    { id: 'prep', chapter: 'Fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'cap', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ]));
  const sm = only(model);
  assert.ok(got(sm.states, 'js_cap').hiddenInstalled?.has('insert2'), 'the insert under the cap is out of sight');
  const catalog = { key: 'test', missing: new Map<string, string>(), solids: new Map([...project.occ.values()].map(o => [o.occId, [{ hash: o.geomId, world: o.world, box: o.box }]])) };
  const restsOn = (m: string, c: string): boolean => (m.startsWith('insert') && c === `corner${m.slice(-1)}`) || (m === 'cap' && c === 'insert2');
  for (const id of ['prep', 'cap']) for (const piece of geometry.guidedPieces(sm, id)) {
    const k = must(geometry.pieceKey(project, sm, catalog as never, piece), 'a key');
    const contact = k.movers.flatMap((mv, i) => k.partners.map((c, j) => restsOn(mv, c) ? { m: i, p: j } : null)).filter((x): x is { m: number; p: number } => !!x);
    writeAnswer('blueprint', k.key, { status: 'clear', probes: 0, findings: [], seat: [], deflection: [], thread: [], contact, excusedNames: [] });
  }
  // A plate with its nuts and screws mounted on a frame in the same chapter: the screws' copies are carried on with
  // their unit, so they show as real parts and are owed no render-only copy.
  const handoffParts: Part[] = [
    { id: 'frame', name: 'frame', at: [100, 0, -10], size: [400, 40, 10] },
    { id: 'plate', name: 'plate', at: [100, 0, 0], size: [300, 40, 4] },
    ...[0, 1, 2].flatMap(i => [{ id: `nut${i}`, name: 'nut', at: vec(i * 100, 0, 4), size: vec(8, 8, 4) }, { id: `screw${i}`, name: 'screw', at: vec(i * 100, 0, 9), size: vec(3, 3, 6) }]),
  ];
  const handoff = buildModel(design(handoffParts), graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Build', parts: [{ occ: ['frame'] }] },
    { id: 'nuts', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: '+z', distance: 10 }, together: true }] },
    { id: 'screws', chapter: 'Build', base: { result: 'nuts' }, inputs: [{ part: { name: 'screw' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'mount', chapter: 'Build', base: { result: 'frame' }, inputs: [{ result: 'screws', how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ]));
  assert.ok(only(handoff).copies.windows.size > 0, 'the screws are attachment copies');
  assert.deepEqual(codes(handoff).filter(c => c.startsWith('6:')), []);
});

test('teaching copies: false plays the repeats of a window in the taught step, not a remaining-copies step', () => {
  // Three like screws into three like nuts on a plate: the second and third windows repeat the first with their receivers.
  const parts: Part[] = [
    { id: 'plate', name: 'plate', at: [100, 0, 0], size: [300, 40, 4] },
    ...[0, 1, 2].flatMap(i => [{ id: `nut${i}`, name: 'nut', at: vec(i * 100, 0, 4), size: vec(8, 8, 4) }, { id: `screw${i}`, name: 'screw', at: vec(i * 100, 0, 9), size: vec(3, 3, 6) }]),
  ];
  const joins = [
    { id: 'nuts', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: '+z', distance: 10 }, together: true }] },
    { id: 'screws', chapter: 'Build', base: { result: 'nuts' }, inputs: [{ part: { name: 'screw' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
  ];
  const steps = (model: GraphModel): string[] => guideSteps(model, model.samples).filter(s => s.join === 'screws').map(s => s.key);
  const copied = buildModel(design(parts), graphOf(joins));
  assert.ok([...only(copied).copies.windows.keys()].some(k => k.startsWith('screws')), 'by default the repeats are attachment copies');
  assert.deepEqual(steps(copied), ['js_screws', 'js_screws_copies']);
  const train = buildModel(design(parts), graphOf(joins, { steps: { screws: { teaching: { batches: [], copies: false } } } }));
  assert.ok(![...only(train).copies.windows.keys()].some(k => k.startsWith('screws')), 'copies: false teaches every window');
  assert.deepEqual(steps(train), ['js_screws']);
  const screws = only(train).nodes.get('screws')?.instances[0]?.arrivals ?? [];
  assert.equal(new Set(screws.flatMap(a => a.occ)).size, 3, 'all three screws arrive in the taught step');
  const problems: Problem[] = [];
  assert.deepEqual(normalizeTeaching({ copies: false }, 'screws', problems), { batches: [], copies: false });
  assert.deepEqual(normalizeTeaching({ batches: [[0]], copies: false }, 'screws', problems), { batches: [[0]], copies: false });
  assert.deepEqual(problems, []);
  assert.equal(normalizeTeaching({ copies: true }, 'screws', problems), null);
});

/** A corner built in place on a frame, an insert then a cap into it: two inputs, two beats, unless taught together. */
function twoInputs(batched = false, path = false): { project: Project; graph: Graph } {
  const project = design([
    { id: 'frame', name: 'frame', at: [0, 0, -10], size: [100, 40, 10] },
    { id: 'corner', name: 'corner', at: [0, 0, 0], size: [20, 20, 10] },
    { id: 'insert', name: 'insert', at: [0, 0, 6], size: [4, 4, 2] },
    { id: 'cap', name: 'cap', at: [0, 0, 8], size: [10, 10, 2] },
  ]);
  return { project, graph: graphOf([
    { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] },
    { id: 'fit', chapter: 'Fit', base: { part: { occ: ['corner'] } }, inputs: [
      { part: { occ: ['insert'] }, how: path ? { kind: 'path', via: [[0, 60, 60], [0, 0, 60]] } : { kind: 'place', dir: '+z', distance: 10 } },
      { part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
    ] },
  ], batched ? { steps: { fit: { teaching: { batches: [[0, 1]] } } } } : {}) };
}

test('invariant 6 at every beat: the unit worked on and what has arrived stay shown, start and finish alone are not enough', () => {
  const six = (model: GraphModel): string[] => codes(model).filter(c => c.startsWith('6:'));
  // On the bench: the corner and its insert hidden during the beat, shown at the start and the finish.
  const { project, graph } = bench();
  assert.deepEqual(six(buildModel(project, graph)), []);
  let model = buildModel(project, graph);
  { const s = got(only(model).states, 'js_prep'); s.beats[0] = new Set([...at(s.beats, 0)].filter(p => p !== 'corner0' && p !== 'insert0')); }
  assert.deepEqual(six(model), ['6:BENCH_SUBJECT_HIDDEN'], 'the unit worked on hidden during its beat');
  // In place: the corner and the insert that arrived in the first beat hidden during the second.
  const two = twoInputs();
  assert.deepEqual(six(buildModel(two.project, two.graph)), []);
  model = buildModel(two.project, two.graph);
  assert.equal(got(only(model).states, 'js_fit').beats.length, 2);
  { const s = got(only(model).states, 'js_fit'); s.beats[1] = new Set([...at(s.beats, 1)].filter(p => p !== 'corner' && p !== 'insert')); }
  assert.deepEqual(six(model), ['6:INSTALLED_HIDDEN'], 'the base and an earlier arrival hidden during a later beat');
});

test('the beats checked are the beats written: one plan for the guide and the adapter', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const written = (model: GraphModel): number => ((compileGraph(model).doc as { seq: { steps: { key: string }[] } }).seq.steps).filter(st => st.key === 'js_fit' || st.key.startsWith('js_fit_b')).length;
  for (const [label, batched, path, beats] of [['one input after another', false, false, 2], ['two inputs taught together', true, false, 1], ['a two-leg path, then another input', false, true, 3]] as const) {
    const { project, graph } = twoInputs(batched, path);
    const model = buildModel(project, graph), state = got(only(model).states, 'js_fit');
    assert.equal(state.plan.length, beats, `${label}: the plan`);
    assert.equal(state.beats.length, beats, `${label}: a checked state for every beat`);
    assert.equal(written(model), beats, `${label}: the adapter writes the plan's beats`);
  }
});

// ------------------------------------------------------------------ invariant 4: the audit receipts

test('invariant 4: every revision from the first v2 write has a chained receipt, a crash leaves no gap', () => {
  const { project, graph } = bench();
  const paths = store.storePaths('blueprint');
  const record = (reason: string) => ({ op: 'edit', reason });
  let rev = store.commitGraph('blueprint', 0, () => structuredClone(graph), record('the first v2 write')).rev;
  rev = store.commitGraph('blueprint', rev, current => ({ ...structuredClone(current), presentation: { title: 'Corners' } }), record('a title')).rev;
  const check = (): string[] => checkInvariants(buildModel(project, store.readGraph('blueprint')), store.readGraph('blueprint'), { history: paths.history, storedSha: store.storedGraphSha('blueprint') }).violations.filter(v => v.invariant === 4).map(v => v.code);
  assert.equal(store.readGraph('blueprint').audit?.since, 1, 'the baseline is the first v2 write');
  assert.deepEqual(check(), []);
  // The baseline never moves.
  assert.throws(() => store.commitGraph('blueprint', rev, current => ({ ...structuredClone(current), audit: { since: rev + 1 } }), record('reset')), /AUDIT_BASELINE_FIXED|never changes/);
  // A write that stopped after its receipt, before its graph: the next write truncates it and the chain holds.
  fs.appendFileSync(paths.history, JSON.stringify({ rev: rev + 1, reason: 'stopped', graphSha256: 'f'.repeat(64), previousGraphSha256: store.storedGraphSha('blueprint'), changes: [], presentation: [], positions: [] }) + '\n');
  rev = store.commitGraph('blueprint', rev, current => ({ ...structuredClone(current), presentation: { title: 'Prepared corners' } }), record('another title')).rev;
  assert.ok(!fs.readFileSync(paths.history, 'utf8').includes('"stopped"'), 'the abandoned receipt is gone');
  assert.deepEqual(check(), []);
  // Negative controls: a missing receipt, and a receipt without its reason.
  const lines = fs.readFileSync(paths.history, 'utf8').trimEnd().split('\n');
  fs.writeFileSync(paths.history, lines.filter((_, i) => i !== 1).join('\n') + '\n');
  assert.ok(check().includes('AUDIT_INCOMPLETE'));
  fs.writeFileSync(paths.history, lines.map((l, i) => i === 1 ? JSON.stringify({ ...JSON.parse(l), reason: '' }) : l).join('\n') + '\n');
  assert.ok(check().includes('WRITE_WITHOUT_INTENT'));
});

test('invariant 4: a graph started from a template with an empty audit record gets its baseline at its first write', () => {
  const { project, graph } = bench();
  const paths = store.storePaths('template');
  fs.mkdirSync(path.dirname(paths.graph), { recursive: true });
  fs.writeFileSync(paths.graph, JSON.stringify({ ...structuredClone(graph), dataset: 'template', rev: 1, audit: {} }));
  const report = () => { const g = store.readGraph('template'); return checkInvariants(buildModel(project, g), g, { history: paths.history, storedSha: store.storedGraphSha('template') }); };
  // Before any write it has no baseline: expected, reported without failing.
  assert.deepEqual(report().violations.filter(v => v.invariant === 4), []);
  assert.deepEqual(report().information.filter(v => v.invariant === 4).map(v => v.code), ['AUDIT_BASELINE_UNSET']);
  const rev = store.commitGraph('template', 1, current => structuredClone(current), { op: 'edit', reason: 'the first write' }).rev;
  assert.equal(store.readGraph('template').audit?.since, rev, 'the first write sets the baseline');
  assert.deepEqual([...report().violations, ...report().information].filter(v => v.invariant === 4), []);
  // A graph with no audit record at all and no write since keeps its finding.
  const bare = { ...structuredClone(graph), rev: 3 };
  delete bare.audit;
  assert.deepEqual(checkInvariants(buildModel(project, bare), bare, { history: paths.history }).violations.filter(v => v.invariant === 4).map(v => v.code), ['AUDIT_INCOMPLETE']);
});

// ------------------------------------------------------------------ readable acceptances

test('an acceptance a write adds is filled from its current finding, a mismatch or a missing finding is returned as a problem', () => {
  const { project, graph } = bench();
  const model = buildModel(project, graph);
  const before = structuredClone(graph);
  const issue: PhysicalIssue = { code: 'SWEEP_COLLISION', join: 'rear', sample: 'one', identity: 'b'.repeat(64), proofIdentity: 'p', motionKeys: [], message: 'corner meets sheet',
    parts: ['corner0', 'sheet'], operation: at(playedOperations(only(model), 'rear'), 0).key, phase: 'into the seat', at: 0.3 };
  const after = structuredClone(graph);
  joinOf(after, 'rear').intent = { decisions: ['decision-1'], acceptances: [{ code: 'SWEEP_COLLISION', identity: issue.identity, decision: 'decision-1' }] };
  assert.deepEqual(fillAcceptances(before, after, model, [issue]), []);
  const filled = must(joinOf(after, 'rear').intent?.acceptances?.[0], 'acceptance') as unknown as { mover: { name: string }; other: { name: string }; phase: string; at: unknown; extent: unknown };
  assert.deepEqual([filled.mover.name, filled.other.name, filled.phase, filled.at], ['corner', 'sheet', 'into the seat', { value: 0.3, unit: 'mm' }]);
  assert.equal(filled.extent, null);
  // A written field that disagrees with the finding, and an identity no current finding has, are problems left as written.
  const wrong = structuredClone(graph);
  joinOf(wrong, 'rear').intent = { acceptances: [{ code: 'SWEEP_COLLISION', identity: issue.identity, decision: 'decision-1', phase: 'some other phase' }] };
  const unmatched = (g: typeof graph): string[] => fillAcceptances(before, g, model, [issue]).map(p => `${p.code} ${p.join}: ${p.message}`);
  assert.match(unmatched(wrong).join('\n'), /^ACCEPTANCE_UNMATCHED rear: .*other than its finding/);
  assert.deepEqual(joinOf(wrong, 'rear').intent?.acceptances, [{ code: 'SWEEP_COLLISION', identity: issue.identity, decision: 'decision-1', phase: 'some other phase' }]);
  const missing = structuredClone(graph);
  joinOf(missing, 'rear').intent = { acceptances: [{ code: 'SWEEP_COLLISION', identity: 'c'.repeat(64), decision: 'decision-1' }] };
  assert.match(unmatched(missing).join('\n'), /^ACCEPTANCE_UNMATCHED rear: .*not a current finding/);
  // An acceptance the write leaves as it was gains nothing.
  const kept = structuredClone(missing);
  assert.deepEqual(fillAcceptances(missing, kept, model, []), []);
  assert.deepEqual(kept, missing);
});

// ------------------------------------------------------------------ the retired v1 store

test('a stored v1 graph is refused with what to do: it neither reads nor writes, and nothing changes', async () => {
  const { handle } = await import('../../server/joins/api.ts');
  const paths = store.storePaths('enclosure');
  fs.mkdirSync(paths.dir, { recursive: true });
  const raw = { format: 'monolith-join-graph-v1', dataset: 'enclosure', rev: 4, settings: {}, positions: {}, joins: [{ id: 'sheet', verb: 'given', parts: [{ name: '*_back_sheet' }], text: { title: 'The sheet' } }] };
  fs.writeFileSync(paths.graph, JSON.stringify(raw));
  const sha = (): string => crypto.createHash('sha256').update(fs.readFileSync(paths.graph)).digest('hex'), was = sha();
  try {
    assert.throws(() => store.readGraph('enclosure'), /GRAPH_V1_RETIRED|no longer read/);
    for (const req of [{ op: 'invariants' }, { op: 'graph' }, { op: 'add', expectedRev: 4, reason: 'x', join: { verb: 'given', parts: [{ name: '*_lid_sheet' }] } },
      { op: 'set-text', expectedRev: 4, reason: 'x', id: 'sheet', title: 'y' }, { op: 'build', expectedRev: 4 }, { op: 'compile' }]) {
      const answer = await handle({ dataset: 'enclosure', ...req }) as unknown as { ok: boolean; problems: Array<{ code: string; message: string }> };
      assert.equal(answer.ok, false, JSON.stringify(answer).slice(0, 300));
      assert.ok(answer.problems.some(p => p.code === 'GRAPH_V1_RETIRED' && p.message.includes('monolith-join-graph-v2')), `${req.op}: ${JSON.stringify(answer.problems).slice(0, 200)}`);
    }
    assert.throws(() => store.commitGraph('enclosure', 4, g => g, { op: 'edit', reason: 'x' }), /GRAPH_V1_RETIRED|no longer read/);
    assert.equal(sha(), was, 'the v1 file is never written');
    assert.equal(fs.existsSync(paths.history), false, 'no receipt for a refused write');
  } finally {
    fs.rmSync(paths.dir, { recursive: true, force: true });
  }
});

test('an engine source change is no change of proof inputs: the checker is named by its version', async () => {
  const { proofInputIdentity } = await import('../../server/joins/api.ts');
  const tree = fs.mkdtempSync(path.join(root, 'tree-'));
  fs.mkdirSync(path.join(tree, 'core'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'server', 'joins'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { blueprint: { manifest: 'manifest.json' } } }));
  const project = { ...bench().project, root: tree, checkSamples: new Map() };
  const was = proofInputIdentity(project);
  for (const f of ['geometry.ts', 'resolve.ts', 'guide.ts']) fs.writeFileSync(path.join(tree, 'server', 'joins', f), '// a refactored engine\n');
  assert.equal(proofInputIdentity(project), was);
  // A physical input still is one.
  fs.writeFileSync(path.join(tree, 'manifest.json'), '{}');
  assert.notEqual(proofInputIdentity(project), was);
});

// ------------------------------------------------------------------ presentation apart from the joins

test('a camera, title or label edit is never an edit to a join: no join changes and no physical identity does', async () => {
  const { project, graph } = bench();
  const { physicalIdentity } = await import('../../server/joins/geometry.ts');
  const model = buildModel(project, graph);
  const ids = model.walk.map(id => physicalIdentity(model, only(model), id, null));
  const presented = structuredClone(graph);
  presented.presentation = { title: 'Corners', steps: { rear: { title: 'Bring in the corners', camera: { view: 'FRONT+TOP', zoom: 1.2 }, labels: { 0: 'Corner' } } } };
  const again = buildModel(project, presented);
  assert.deepEqual(presented.joins, graph.joins);
  assert.deepEqual(again.walk.map(id => physicalIdentity(again, only(again), id, null)), ids);
  // Its receipt lists the presentation it changed and no join.
  store.commitGraph('presentation', 0, () => ({ ...structuredClone(graph), dataset: 'presentation' }), { op: 'add', reason: 'first' });
  store.commitGraph('presentation', 1, current => ({ ...structuredClone(current), presentation: presented.presentation }), { op: 'set-camera', reason: 'a camera' });
  const last = JSON.parse(must(fs.readFileSync(store.storePaths('presentation').history, 'utf8').trimEnd().split('\n').at(-1), 'receipt')) as { changes: unknown[]; presentation: Array<{ key: string }> };
  assert.deepEqual(last.changes, []);
  assert.deepEqual(last.presentation.map(p => p.key).sort(), ['steps/rear', 'title']);
});

test('fixed focus must show a subject in every family that plays a shared head', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const project = design([0, 1].flatMap(i => [
    { id: `base${i}`, name: 'body', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) },
    { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, 6), size: vec(4, 4, 2) },
  ]));
  const template = at(project.samples, 0);
  project.samples = [0, 1].map(i => ({ ...template, key: `family=${i}`, family: `family=${i}`, label: `Family ${i}`, params: { family: String(i) }, occIds: new Set([`base${i}`, `insert${i}`]) }));
  project.checkSamples = new Map(project.samples.map(s => [s.family, s]));
  const graph = graphOf([{ id: 'prep', chapter: 'Prepare', base: { part: { name: 'body' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }], { steps: { prep: { camera: { view: 'HOME', focus: [{ part: { occ: ['base1'] } }] } } } });
  const result = compileGraph(buildModel(project, graph));
  assert.ok(result.errors.some(e => e.code === 'FOCUS_HIDDEN' && e.sample === 'Family 0'), JSON.stringify(result.errors));
  graph.presentation.steps = { prep: { camera: { view: 'HOME', focus: [{ part: { name: 'body' } }] } } };
  assert.deepEqual(compileGraph(buildModel(project, graph)).errors, [], 'a configured selector supplies both families');
  graph.presentation.steps = { prep: { camera: { view: 'HOME', focus: [0, 1].map(i => ({ part: { occ: [`base${i}`] } })) } } };
  assert.deepEqual(compileGraph(buildModel(project, graph)).errors, [], 'separate refs are configured alternatives');
  graph.presentation.steps = { prep: { camera: { view: 'HOME', cover: { focus: [{ part: { occ: ['base1'] } }] } } } };
  assert.ok(compileGraph(buildModel(project, graph)).errors.some(e => e.code === 'FOCUS_HIDDEN' && e.sample === 'Family 0'), 'cover focus obeys the same configured rule');
  graph.presentation.steps = { prep: { camera: { view: 'HOME', focus: [] } } };
  assert.deepEqual(compileGraph(buildModel(project, graph)).errors, [], 'an explicit reset frames all visible parts');
  graph.presentation.steps = { prep: { camera: { view: 'HOME', focus: [{ part: { occ: ['base1'] } }] } } };
  graph.joins[0] = { ...at(graph.joins, 0), base: { part: { occ: ['base1'] } }, inputs: [{ part: { occ: ['insert1'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] };
  assert.deepEqual(compileGraph(buildModel(project, graph)).errors, [], 'a family that does not play the head needs no focus');
});

test('a part group reads as a part does, and has no name when its parts are three kinds or never stand together', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const { usefulGroupName } = await import('../../server/sequence/stage-timeline.ts');
  const kinds = ['washer', 'spacer', 'bearing'];
  const project = design([0, 1].flatMap(i => [
    { id: `motor${i}`, name: i ? 'tall motor' : 'flat motor', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) },
    { id: `screw${i}`, name: `set screw__worm_${i ? 'tall' : 'flat'}`, at: vec(i * 100, 0, 6), size: vec(4, 4, 2) },
    ...kinds.map((name, k) => ({ id: `${name}${i}`, name, at: vec(i * 100, 60 + 10 * k, 0), size: vec(4, 4, 2) })),
    { id: `pin${i}`, name: 'pin', at: vec(i * 100, 60, 2), size: vec(2, 2, 2) },
  ]));
  const template = at(project.samples, 0);
  project.samples = [0, 1].map(i => ({ ...template, key: `family=${i}`, family: `family=${i}`, label: `Family ${i}`, params: { family: String(i) }, occIds: new Set(['motor', 'screw', 'pin', ...kinds].map(id => id + String(i))) }));
  project.checkSamples = new Map(project.samples.map(s => [s.family, s]));
  const both = (...ids: string[]): { occ: string[] } => ({ occ: ids.flatMap(id => [`${id}0`, `${id}1`]) });
  const graph = graphOf([
    { id: 'prep', chapter: 'Prepare', base: { part: both('motor') }, inputs: [{ part: both('screw'), how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'stack', chapter: 'Stack', base: { part: both(...kinds) }, inputs: [{ part: both('pin'), how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ], {});
  const groups = (compileGraph(buildModel(project, graph)).doc as { seq: { groups: { id: string; name: string }[] } }).seq.groups;
  const useful = Object.fromEntries(groups.map(g => [g.id, usefulGroupName(g)]));
  assert.deepEqual(useful, { grp_a_prep_base: '', grp_a_prep_0: 'Set screw', grp_a_stack_base: '', grp_a_stack_0: 'Pin' });
});

test('an authored focus is its join\'s first head\'s, as its title is: a later head carries on the aim before it', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const project = design([
    { id: 'base0', name: 'body', at: vec(0, 0, 0), size: vec(20, 20, 10) },
    { id: 'insert0', name: 'insert', at: vec(-5, 0, 6), size: vec(4, 4, 2) },
    { id: 'nut0', name: 'nut', at: vec(5, 0, 6), size: vec(4, 4, 2) },
  ]);
  const graph = graphOf([{ id: 'prep', chapter: 'Prepare', base: { part: { name: 'body' } }, inputs: [
    { part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } },
    { part: { name: 'nut' }, how: { kind: 'place', dir: '+z', distance: 10 } },
  ] }], { steps: { prep: { title: 'Install the insert', heads: ['Fit the nut'], camera: { focus: [{ part: { occ: ['insert0'] } }] } } } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.errors, []);
  const steps = (compiled.doc as { seq: { steps: { key: string; title: string; focus?: string[] }[] } }).seq.steps;
  assert.deepEqual(steps.map(s => s.title), ['Install the insert', 'Fit the nut']);
  assert.deepEqual(steps[0]?.focus, ['occ|insert0'], 'the first head keeps its authored focus');
  // No aim of its own is written: the nut's head carries on the aim of the step before it in its stage.
  assert.equal(steps[1]?.focus, undefined, 'the nut\'s head writes no aim');
  const { resolveStepFocus } = await import('../../server/sequence/view-link.ts');
  assert.deepEqual(resolveStepFocus(steps, 1), ['occ|insert0'], 'it aims at what the first head aims at');
});

test('a branch start that receives nothing in a family plays nothing there: its focus is not asked of it', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const project = design([0, 1].flatMap(i => [
    { id: `base${i}`, name: 'body', at: vec(i * 100, 0, 0), size: vec(20, 20, 10) },
    { id: `insert${i}`, name: 'insert', at: vec(i * 100, 0, 6), size: vec(4, 4, 2) },
  ]));
  const template = at(project.samples, 0);
  // Each family selects its own body; only Family 1 has an insert.
  project.samples = [0, 1].map(i => ({ ...template, key: `family=${i}`, family: `family=${i}`, label: `Family ${i}`, params: { family: String(i) }, occIds: new Set(i ? ['base1', 'insert1'] : ['base0']) }));
  project.checkSamples = new Map(project.samples.map(s => [s.family, s]));
  const graph = graphOf([{ id: 'prep', chapter: 'Prepare', base: { part: { name: 'body' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }], { steps: { prep: { camera: { view: 'HOME', focus: [{ part: { occ: ['base1'] } }] } } } });
  const model = buildModel(project, graph);
  const family0 = must(model.samples.find(sm => sm.sample.family === 'family=0'), 'Family 0');
  assert.equal(got(family0.states, 'js_prep').played, null, 'Family 0 receives nothing at prep');
  assert.deepEqual(compileGraph(model).errors, []);
});

test('in place a copy has no pose of its own either: a render-only copy, in either sample order', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const { project, graph } = bench([], [300, 0, -6]);
  // In place, a copy shows as a render-only copy of the taught unit, as on the bench: its real parts take no pose here,
  // so a configuration whose copy sits elsewhere does not collide with another's.
  graph.joins = graph.joins.filter(j => j.id === 'frame' || j.id === 'prep');
  const first = at(project.samples, 0);
  const changed = occurrence({ id: 'insert3', name: 'insert', at: [300, 0, 6], size: [4, 4, 2] });
  const copyFamily: Sample = { ...first, key: 'two', family: 'two', label: 'two', seat: id => id === 'insert3' ? changed : first.seat(id) };
  project.checkSamples.set(copyFamily.family, copyFamily);
  for (const order of [[first, copyFamily], [copyFamily, first]]) {
    project.samples = order;
    const built = compileGraph(buildModel(project, graph));
    assert.deepEqual(built.errors.filter(e => e.code === 'INITIAL_POSE_COLLISION'), [], JSON.stringify(built.errors));
    const stages = Object.values((built.doc as unknown as { seq: { stageTimelines: Record<string, { narrationDuplicates?: unknown[] }> } }).seq.stageTimelines);
    assert.ok(stages.some(st => st.narrationDuplicates?.length), 'the copies show as a render-only copy');
  }
});

test('zero first reveals survive a later nonzero completed reveal on every arrival path', async () => {
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const { timelineRecord } = await import('../../server/sequence/stage-timeline.ts');
  for (const insideWorkingSet of [true, false]) {
    const { project, graph } = bench([], [300, 0, -6]);
    const model = buildModel(project, graph), sm = only(model);
    const op = must(playedOperations(sm, 'prep').find(o => o.movers.includes('insert0')), 'first arrival');
    op.start.offset = [0, 0, 0];
    at(op.phases, 0).from.offset = [0, 0, 0];
    if (!insideWorkingSet) for (const beat of got(sm.states, 'js_prep').plan) beat.workingSet = beat.workingSet.filter(p => p !== 'insert0');
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const seq = (compiled.doc as { seq: Parameters<typeof timelineRecord>[0] }).seq;
    const record = must(timelineRecord(seq, must(seq.steps?.findIndex(s => s.key === 'js_prep'), 'taught index')), 'taught record');
    assert.deepEqual(record.start.pose['occ|insert0'], [0, 0, 0]);
    // The taught corner is still in sight at the copies step, where its arrival left it (on the bench where the corner
    // goes in): no later reveal of it exists to overwrite its first one.
    const copies = must(timelineRecord(seq, must(seq.steps?.findIndex(s => s.key === 'js_prep_copies'), 'copies index')), 'copies record');
    assert.deepEqual(copies.start.pose['occ|insert0'] ?? [0, 0, 0], record.finish.pose['occ|insert0'] ?? [0, 0, 0], 'the taught corner stays where it was finished');
  }
});

test('stack part axes use the first declared piece and mismatched approaches are not copies', () => {
  const project = design([0, 1].flatMap(k => [
    { id: `pin${k}`, name: 'pin', at: vec(k * 100, 0, 0), size: vec(2, 20, 2) },
    { id: `washer${k}`, name: 'washer', at: vec(k * 100, 2, 0), size: vec(4, 2, 4) },
    { id: `shim${k}`, name: 'shim', at: vec(k * 100, 6, 0), size: vec(4, 2, 4) },
  ]));
  for (const id of ['washer0', 'washer1']) {
    const world = got(project.occ, id).world;
    at(world, 0)[0] = 0; at(world, 0)[1] = -1;
    at(world, 1)[0] = 1; at(world, 1)[1] = 0;
  }
  const graph = graphOf([{ id: 'load', chapter: 'Prepare', base: { part: { name: 'pin' } }, inputs: [{ carrier: { name: 'pin' }, stack: [{ name: 'washer' }, { name: 'shim' }], how: { kind: 'stack', dir: 'part:+x', distance: 12 } }] }]);
  let sm = only(buildModel(project, graph));
  assert.deepEqual(sm.problems, []);
  const arrivals = got(sm.nodes, 'load').instances.flatMap(i => i.arrivals);
  assert.equal(arrivals.length, 4);
  assert.ok(arrivals.every(a => JSON.stringify(a.dir) === '[0,1,0]'), 'both pieces use the first washer frame, even though the shim has a different rotation');
  assert.equal(sm.copies.instances.size, 1, 'coherent stacks are proven copies');
  // Keep both units' geometry and relative seat orientations identical, but cross
  // the declared first-piece selectors so only their local loading approach differs.
  must(joinOf(graph, 'load').inputs?.[0], 'stack').stack = [{ occ: ['washer0', 'shim1'] }, { occ: ['shim0', 'washer1'] }];
  sm = only(buildModel(project, graph));
  assert.deepEqual(sm.problems, []);
  assert.equal(sm.copies.instances.size, 0, 'a changed local approach is taught separately');
  assert.equal(sm.copies.classes.get('load')?.length, 2);
  assert.ok(got(sm.nodes, 'load').instances.flatMap(i => i.arrivals).filter(a => a.occ.includes('washer1') || a.occ.includes('shim1')).every(a => JSON.stringify(a.dir) === '[1,0,0]'));
});

test('a write with a graph error and a guide invariant violation is stored, both answered as findings on their join', async () => {
  const { handle } = await import('../../server/joins/api.ts');
  const paths = store.storePaths('enclosure');
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.graph, JSON.stringify({ format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, presentation: {}, positions: {}, joins: [
    { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] },
  ] }));
  try {
    // A join that shows only part of the frame unit (an invariant) and takes a part that does not exist (a graph error).
    const answer = await handle({ op: 'add', dataset: 'enclosure', expectedRev: 1, reason: 'A write with an error.',
      join: { id: 'install', verb: 'join', chapter: 'Build', base: { part: { name: 'HFSB5-2020-*', in: ['*_Frame'] } }, inputs: [{ part: { name: 'no-such-part' }, how: { kind: 'place', dir: '-y', distance: 50 } }] } }) as unknown as { ok: boolean; rev: number; findings: Array<{ code: string; kind: string; join?: string; measured: string; expected: string; verify: string }> };
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 600));
    assert.equal(store.readGraph('enclosure').rev, answer.rev, 'the write is stored');
    const graph = answer.findings.filter(f => f.kind === 'graph'), invariants = answer.findings.filter(f => f.kind === 'invariant');
    assert.ok(graph.some(f => f.code === 'UNKNOWN_PART' && f.join === 'install') && graph.every(f => !/^INVARIANT_/.test(f.code) && f.verify.includes(f.code)), JSON.stringify(graph));
    assert.ok(invariants.length && invariants.every(f => /^INVARIANT_\d_/.test(f.code) && /^invariant \d holds$/.test(f.expected)), JSON.stringify(invariants));
    // What the write found is kept by identity in its receipt.
    const receipt = fs.readFileSync(paths.history, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { draft?: { invariants: string[] } }).at(-1);
    assert.equal(receipt?.draft?.invariants.length, invariants.length);
  } finally {
    fs.rmSync(paths.dir, { recursive: true, force: true });
  }
});
