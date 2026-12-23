// What authored manuals need of the join graph: stationary preparation with its
// face highlights per configuration, fasteners put in held and driven home later, unscrew and retighten, concurrent
// teaching trains, units built at their seats, and a step that plays nothing in a configuration leaving its scene as it
// was. Synthetic boxes stand in for CAD. No SolidCraft or OCCT worker is started.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_manuals.test.ts
import { displacedOf, presentOf } from '../../server/joins/operations.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hasOnly, openGuide } from './opened_guide.support.ts';
import { emptyGraph, normalizeCamera, normalizeJoin, normalizeStepPresentation, normalizeTeaching } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, must, numAt } from '../../server/checked.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { threadedNutFacts } from '../../server/joins/project.ts';
import { operationIdentity } from '../../server/joins/geometry.ts';
import { guideScenes, playedOperations } from '../../server/joins/guide.ts';
import { buildModel, resolveSelector } from '../../server/joins/resolve.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { copiesOf } from '../../server/joins/repeat.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkMotion, checkOffsets, checkVisibility, gateContext } from '../../server/joins/gate.ts';
import { sourceOf } from '../../server/joins/solidcraft.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { add, len, sub, transformDir } from '../../server/joins/vec.ts';
import { sampleTimelineState } from '../../server/sequence/stage-timeline.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';
import { operationMatchesConfig } from '../../server/sequence/scoped-operations.ts';
import { playbackCorners } from '../../server/joins/camera_check.ts';
import { boxCorners } from '../../server/joins/framing.ts';
import { transformedBox, turnMatrix } from '../../server/joins/working.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-manuals-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface Track { target: string; channel: string; from: number[]; to: number[]; xf?: string; set?: string; setName?: string; behaviors?: { screwIn?: boolean; staggerMs?: number } }
interface Segment { stepKey: string; tracks: Track[] }
interface Step { key: string; title: string; scopedOperations?: { id: string; targets: string[]; when: { configs: Json[] }; faceHighlights: Json[] }[] }
interface Doc { seq: { steps: Step[]; stageTimelines: Record<string, { segments: Segment[] }>; groups: { name: string; parent: unknown }[] } }

interface Part { id: string; name: string; at: Vec3; size: Vec3; head?: Vec3; axis?: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.name}`, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3,
    fastener: p.head ? { axis: p.head, head: p.head } : p.axis ? { axis: p.axis, head: null } : null, deflection: null };
}
/** A design with one configuration per entry of `configs`: its matrix values and the parts it has. */
function design(parts: Part[], configs: { params: Record<string, string>; parts: string[] }[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = configs.map(c => {
    const key = Object.entries(c.params).map(([k, v]) => `${k}=${v}`).join(',');
    return { key, params: c.params, family: key, label: Object.values(c.params).join(' '), code: Object.values(c.params).join('-'), evaluation: key, occIds: new Set(c.parts), seatsHash: key, stored: true, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined };
  });
  const axes = [...new Set(configs.flatMap(c => Object.keys(c.params)))].map(id => ({ id, values: [...new Set(configs.map(c => c.params[id] as string))] }));
  return { dataset: 'manuals', projectId: 'manuals', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes, dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], steps: Json = {}): Graph {
  const graph = emptyGraph('manuals'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: steps as NonNullable<Graph['presentation']['steps']> };
  return graph;
}
const violations = (model: GraphModel): string[] => checkInvariants(model, model.graph).violations.filter(v => v.invariant !== 3 && v.invariant !== 4).map(v => `${v.invariant}:${v.code}:${v.step ?? ''}`);
const matchesOperation = (operation: unknown, config: Record<string, string>): boolean => operationMatchesConfig(operation as Parameters<typeof operationMatchesConfig>[0], config);
const tracksOf = (doc: Doc, key: string): Track[] => Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).filter(s => s.stepKey === key).flatMap(s => s.tracks);
const near = (got: readonly number[], want: readonly number[], eps: number, what: string): void => assert.ok(got.length === want.length && got.every((v, i) => Math.abs(v - numAt(want, i)) <= eps), `${what}: ${JSON.stringify(got)} is not ${JSON.stringify(want)}`);
const sample = (model: GraphModel, label: string): SampleModel => must(model.samples.find(s => s.sample.label === label), label);

// A duct, a fan, two held screws, a frame it is mounted on, in two mounts that share the duct.
const parts: Part[] = [
  { id: 'duct', name: 'duct', at: [0, 0, 0], size: [40, 40, 20] },
  { id: 'fan', name: 'fan', at: [0, 0, 15], size: [40, 40, 10] },
  { id: 'screw1', name: 'screw', at: [-10, 0, -5], size: [3, 3, 20], head: [0, 0, -1] },
  { id: 'screw2', name: 'screw', at: [10, 0, -5], size: [3, 3, 20], head: [0, 0, -1] },
  { id: 'frame', name: 'frame', at: [0, 0, -30], size: [200, 20, 20] },
  { id: 'bracket', name: 'bracket', at: [0, 30, 0], size: [10, 10, 10] },
];
const mounts = [
  { params: { mount: 'P' }, parts: ['duct', 'fan', 'frame', 'bracket'] },
  { params: { mount: 'E' }, parts: ['duct', 'fan', 'frame', 'screw1', 'screw2'] },
];
fs.mkdirSync(path.join(root, 'variants', 'projects', 'manuals'), { recursive: true });
fs.writeFileSync(path.join(root, 'variants', 'projects', 'manuals', 'face_groups.json'), JSON.stringify({ format: 'monolith-face-groups-v1', groups: {
  fg_tap: { geometry: 'geo_duct', mesh: 0, ranges: [[0, 4]] }, fg_drill: { geometry: 'geo_duct', mesh: 0, ranges: [[8, 2]] }, fg_other: { geometry: 'geo_fan', mesh: 0, ranges: [[0, 1]] },
} }));

test('a prepare is stationary work on its unit: its scoped operations and face highlights in the configurations it applies to', () => {
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'tap', verb: 'prepare', chapter: 'Prepare', base: { part: { occ: ['duct'] } }, operations: [{ id: 'tap_holes', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap', 'fg_other'] }] }] },
    { id: 'drill', verb: 'prepare', chapter: 'Prepare', base: { result: 'tap' }, operations: [{ id: 'drill_extrusion', faces: [{ part: { occ: ['duct'] }, groups: ['fg_drill'] }], when: { mount: 'E' } }] },
    { id: 'fan', chapter: 'Assemble', base: { result: 'drill' }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
  ], { tap: { title: 'Tap the holes' }, drill: { title: 'Drill the clearance holes' }, fan: { title: 'Place the fan' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(violations(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  const doc = compiled.doc as unknown as Doc;
  const tap = must(doc.seq.steps.find(s => s.key === 'js_tap'), 'tap step'), drill = must(doc.seq.steps.find(s => s.key === 'js_drill'), 'drill step');
  // Applies wherever its faces' part is: both mounts. The fan's face group is not on the duct's body, so it is not drawn there.
  assert.deepEqual(tap.scopedOperations, [{ id: 'tap_holes', targets: ['occ|duct'], when: { configs: [{ mount: 'P' }, { mount: 'E' }] }, faceHighlights: [{ target: 'occ|duct', geometry: 'geo_duct', mesh: 0, group: 'fg_tap', color: '#ff2d20' }] }]);
  // Only in the configurations its matrix values name.
  assert.deepEqual(drill.scopedOperations?.map(o => [o.id, o.when.configs]), [['drill_extrusion', [{ mount: 'E' }]]]);
  // Stationary: nothing moves, the unit stays in sight, and its chain goes on.
  assert.deepEqual(tracksOf(doc, 'js_tap'), []);
  assert.ok(sample(model, 'P').states.get('js_tap')?.finish.has('duct'));
  assert.equal(sample(model, 'P').nodes.get('drill')?.preparation?.length, 0, 'the extrusion drilling is not done in the panel mount');
  // A prepare names its operations, and only a prepare has them.
  const problems: Problem[] = [];
  normalizeJoin({ id: 'x', verb: 'prepare', base: { part: { occ: ['duct'] } } }, problems);
  normalizeJoin({ id: 'y', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: 'place' }], operations: [{ id: 'a', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }] }] }, problems);
  assert.equal(problems.filter(p => p.code === 'BAD_SHAPE').length, 2, JSON.stringify(problems));
});

test('an inspection draws its highlighted faces through the part that hides them, only when authored with a reason', async () => {
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'look', verb: 'prepare', chapter: 'Prepare', base: { part: { occ: ['duct'] } }, operations: [{ id: 'shafts', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }], through: { reason: 'The screw shafts sit inside the duct, drawn through it as the line art does' } }] },
    { id: 'tap', verb: 'prepare', chapter: 'Prepare', base: { result: 'look' }, operations: [{ id: 'tap_holes', faces: [{ part: { occ: ['duct'] }, groups: ['fg_drill'] }] }] },
  ], { look: { title: 'Check the screw shafts' }, tap: { title: 'Tap the holes' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const records = (key: string) => must(doc.seq.steps.find(s => s.key === key), key).scopedOperations?.flatMap(o => o.faceHighlights) ?? [];
  assert.deepEqual(records('js_look').map(r => (r as { through?: boolean }).through), [true]);
  assert.deepEqual(records('js_tap').map(r => (r as { through?: boolean }).through), [undefined], 'ordinary highlights stay depth-tested');
  const { normalizeFaceHighlight } = await import('../../core/face-highlights.js');
  assert.equal(normalizeFaceHighlight(records('js_look')[0])?.through, true);
  // Through needs its reason.
  const problems: Problem[] = [];
  normalizeJoin({ id: 'z', verb: 'prepare', base: { part: { occ: ['duct'] } }, operations: [{ id: 'a', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }], through: {} }] }, problems);
  assert.ok(problems.some(p => p.message.includes('through')), JSON.stringify(problems));
});

for (const turned of [false, true]) for (const laterChapter of [false, true]) {
  test(`stationary preparation retains ${turned ? 'an earlier turn' : 'its working frame'} in ${laterChapter ? 'a later' : 'the same'} chapter`, () => {
    const project = design(parts, mounts);
    const pivot = { part: { occ: ['duct'] }, point: [0, 5, 0] };
    const frame = { axis: '+x', pivot, angle: 90 };
    const graph = graphOf([
      { id: 'unit', verb: 'given', chapter: 'Bench', parts: [{ occ: ['duct', 'fan'] }], ...(!turned ? { workingFrame: frame } : {}) },
      ...(turned ? [{ id: 'turn', verb: 'actuate', chapter: 'Bench', base: { result: 'unit' }, motion: { kind: 'turn', ...frame }, returns: false }] : []),
      { id: 'first', verb: 'prepare', chapter: 'Bench', base: { result: turned ? 'turn' : 'unit' }, operations: [{ id: 'first', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }] }] },
      { id: 'inspect', verb: 'prepare', chapter: laterChapter ? 'Inspect' : 'Bench', base: { result: 'first' }, operations: [{ id: 'inspect', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }], when: { mount: ['E'] } }] },
    ], { ...(turned ? { turn: { title: 'Turn the unit' } } : {}), first: { title: 'Prepare the unit' }, inspect: { title: 'Inspect the unit' } });
    const model = buildModel(project, graph, project.samples.filter(s => s.params['mount'] === 'E'));
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const seq = compiled.doc['seq'] as TimelineSequence;
    const at = seq.steps.findIndex(s => s.key === 'js_inspect');
    assert.ok(at >= 0);
    const sm = sample(model, 'E');
    for (const part of ['duct', 'fan']) {
      const seat = must(sm.sample.seat(part), 'part seat');
      const rotation = must(sm.rotationsBefore?.get('inspect')?.get(part), 'retained rotation');
      const expected = transformedBox(seat.box, rotation.matrix);
      for (const time of [0, 500]) {
        const state = sampleTimelineState(seq, at, time);
        assert.ok(state.rotation[`occ|${part}`], 'the real timeline retains the complete carrier rotation');
        const points = playbackCorners(seq, state, `occ|${part}`, boxCorners(seat.box), seat.center);
        for (let axis = 0; axis < 3; axis++) {
          assert.ok(Math.abs(Math.min(...points.map(p => numAt(p, axis))) - numAt(expected.min, axis)) < 1e-5);
          assert.ok(Math.abs(Math.max(...points.map(p => numAt(p, axis))) - numAt(expected.max, axis)) < 1e-5);
        }
      }
    }
    const work = must((compiled.doc as unknown as Doc).seq.steps.find(s => s.key === 'js_inspect'), 'inspection step');
    const op = must(work.scopedOperations?.[0], 'inspection operation');
    assert.equal(matchesOperation(op, { mount: 'P' }), false, 'holding a pose does not widen the operation predicate');
    assert.equal(matchesOperation(op, { mount: 'E' }), true);
    assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_inspect').every(t => JSON.stringify(t.from) === JSON.stringify(t.to)), 'the preparation stays stationary');
  });
}

// One duct, shared by two mounts, held about a pivot each mount seats elsewhere: one physical occurrence that the
// configurations pose differently.
const pivotParts: Part[] = [
  { id: 'duct', name: 'duct', at: [0, 0, 0], size: [40, 40, 20] },
  { id: 'pin_p', name: 'pivot', at: [-10, 0, 0], size: [3, 3, 10] },
  { id: 'pin_e', name: 'pivot', at: [10, 0, 0], size: [3, 3, 10] },
];
const pivotGraph = (): Graph => graphOf([
  { id: 'unit', verb: 'given', parts: [{ occ: ['duct', 'pin_p', 'pin_e'] }], workingFrame: { axis: '+z', pivot: { part: { name: 'pivot' }, point: [0, 0, 0] }, angle: 90 } },
  { id: 'inspect', verb: 'prepare', base: { result: 'unit' }, operations: [{ id: 'inspect', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }] }] },
], { inspect: { title: 'Inspect the unit' } });
/** What a configuration plays of a compiled guide: each track of its occurrences whose build scope matches it, named by its occurrence. */
const playedBy = (doc: Doc, sample: Sample, axes: readonly string[]): string[] => Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).flatMap(seg => seg.tracks
  .filter(t => sample.occIds.has(t.target.replace(/^occ\|/, '').replace(/#build:.*$/, '')))
  .filter(t => { const at = t.target.indexOf('#build:'); return at < 0 || t.target.slice(at + '#build:'.length).split('|').every((code, i) => !code || code === String(sample.params[axes[i] ?? ''] ?? '')); })
  .map(t => JSON.stringify([seg.stepKey, t.target.replace(/#build:.*$/, ''), t.channel, t.from, t.to, (t as Track & { pivot?: number[] }).pivot ?? null]))).sort();

test('one occurrence the configurations pose differently plays each configuration as it plays alone', () => {
  const project = design(pivotParts, [{ params: { mount: 'P' }, parts: ['duct', 'pin_p'] }, { params: { mount: 'E' }, parts: ['duct', 'pin_e'] }]);
  const model = buildModel(project, pivotGraph());
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const combined = compileGraph(model);
  assert.deepEqual(combined.errors.filter(p => p.code === 'TRACK_COLLISION' || p.code === 'INITIAL_POSE_COLLISION'), [], 'each mount plays its own pose: neither refused nor overwritten by the last sample');
  const doc = combined.doc as unknown as Doc, axes = project.space.axes.map(a => a.id);
  const scoped = tracksOf(doc, 'js_inspect').filter(t => t.target.startsWith('occ|duct'));
  assert.deepEqual([...new Set(scoped.map(t => t.target))].sort(), ['occ|duct#build:E', 'occ|duct#build:P'], 'the duct is scoped by the mount, the one axis that tells the two apart');
  const initial = (d: Doc): { pose: string[]; visible: string[] }[] => Object.values((d as unknown as { seq: { stageTimelines: Record<string, { initial: { pose: Record<string, unknown>; visible: string[] } }> } }).seq.stageTimelines)
    .map(st => ({ pose: [...new Set(Object.keys(st.initial.pose).map(k => k.replace(/#build:.*$/, '')))].sort(), visible: [...st.initial.visible].sort() }));
  const alone = project.samples.map(one => compileGraph(buildModel(project, pivotGraph(), [one])).doc as unknown as Doc);
  project.samples.forEach((one, i) => assert.deepEqual(playedBy(doc, one, axes), playedBy(must(alone[i], one.label), one, axes), `${one.label} plays what it plays compiled alone`));
  // Scoping re-keys poses and reveals nothing: each chapter starts with what the configurations start it with alone.
  initial(doc).forEach((stage, s) => {
    const own = alone.map(d => must(initial(d)[s], 'stage'));
    assert.deepEqual(stage.pose, [...new Set(own.flatMap(o => o.pose))].sort(), 'posed where a configuration poses it');
    assert.deepEqual(stage.visible, [...new Set(own.flatMap(o => o.visible))].sort(), 'shown where a configuration shows it');
  });
});

test('one occurrence two sizes of one family pose differently is still refused: no axis tells them apart', () => {
  const project = design(pivotParts, [{ params: { mount: 'P' }, parts: ['duct', 'pin_p'] }, { params: { mount: 'E' }, parts: ['duct', 'pin_e'] }]);
  // Two stored sizes of one mount whose pivots stand apart: only a size, never a letter, tells them apart.
  const [first, second] = [must(project.samples[0], 'P'), must(project.samples[1], 'E')];
  project.samples = [first, { ...second, key: 'mount=P,length=200', family: first.family, params: { ...first.params } }];
  project.checkSamples = new Map(project.samples.map(s => [s.key, s]));
  const model = buildModel(project, pivotGraph());
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.ok(compileGraph(model).errors.some(p => p.code === 'TRACK_COLLISION'), 'incompatible configured poses no build scope can tell apart are refused, not overwritten by the last sample');
});

test('stationary preparation admission excludes implicit sampled sizes and keeps explicit size predicates', () => {
  const project = design(parts, mounts);
  project.space.dimensions = [{ id: 'length', min: 100, max: 500, step: 100, default: 100 }];
  for (const s of project.samples) s.params = { ...s.params, length: 100 };
  const original = must(project.samples[0], 'panel sample');
  project.samples.push({ ...original, key: original.key + ',length=200', params: { ...original.params, length: 200 } });
  const graph = graphOf([
    { id: 'tap', verb: 'prepare', chapter: 'Prepare', base: { part: { occ: ['duct'] } }, operations: [
      { id: 'all_mounts', faces: [{ part: { occ: ['duct'] }, groups: ['fg_tap'] }] },
      { id: 'extrusion_only', faces: [{ part: { occ: ['duct'] }, groups: ['fg_drill'] }], when: { mount: ['E'] } },
      { id: 'explicit_size', faces: [{ part: { occ: ['duct'] }, groups: ['fg_drill'] }], when: { length: ['100'] } },
    ] },
  ], { tap: { title: 'Tap the holes' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const ops = must((compiled.doc as unknown as Doc).seq.steps[0]?.scopedOperations, 'preparation operations');
  const all = must(ops.find(o => o.id === 'all_mounts'), 'unconditional operation');
  assert.deepEqual(all.when.configs, [{ mount: 'P' }, { mount: 'E' }], 'sampled sizes neither block nor duplicate the same decision config');
  assert.equal(matchesOperation(all, { mount: 'P' }), true, 'match the Builder decision config, which has no size field');
  assert.equal(matchesOperation(all, { mount: 'E' }), true);
  const extrusion = must(ops.find(o => o.id === 'extrusion_only'), 'conditional operation');
  assert.deepEqual(extrusion.when.configs, [{ mount: 'E' }]);
  assert.equal(matchesOperation(extrusion, { mount: 'P' }), false);
  const explicit = must(ops.find(o => o.id === 'explicit_size'), 'explicit size operation');
  assert.ok(explicit.when.configs.every(c => c['length'] === 100), 'never silently drop an authored size constraint');
  assert.equal(matchesOperation(explicit, { mount: 'P' }), false, 'a missing explicit predicate remains closed');
});

test('held fasteners go in undriven, stand out of their thread once their unit is installed, and a retighten drives them home', () => {
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
      { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
      { part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true, held: true },
    ], name: 'Heater' },
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Mount', base: { result: 'mount' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
  ], { heater: { title: 'Build the heater', heads: ['Insert the screws'] }, mount: { title: 'Place the heater' }, tighten: { title: 'Tighten the screws' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(violations(model), [], 'a held fastener moves only with its unit and along its own axis');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const all = Object.values(doc.seq.stageTimelines).flatMap(s => s.segments);
  const of = (step: string, target: string): Track | undefined => all.filter(s => s.stepKey.startsWith(step)).flatMap(s => s.tracks).find(t => t.target === target && t.channel === 'translation');
  // Put through the duct to its seat without turning: no thread engaged yet. The heater is built where its mounting
  // begins, 40 mm above the frame.
  const inserted = must(of('js_heater', 'occ|screw1'), 'insert track');
  assert.deepEqual(inserted.to, [0, 0, 40]);
  assert.equal(inserted.behaviors?.screwIn, undefined);
  // Carried with the heater onto the frame, they stop 2.5 mm out along their own axis: their own set, not the heater's.
  const carried = must(of('js_mount', 'occ|screw1'), 'carry track'), duct = must(of('js_mount', 'occ|duct'), 'duct track');
  assert.deepEqual(carried.from, duct.from);
  assert.deepEqual(carried.to, [0, 0, -2.5]);
  assert.deepEqual(duct.to, [0, 0, 0]);
  assert.notEqual(carried.set, duct.set);
  assert.equal(carried.setName, undefined);
  // Driven home from where they stand, turning, one after the other.
  const driven = tracksOf(doc, 'js_tighten').filter(t => t.channel === 'translation');
  assert.equal(driven.length, 2);
  for (const t of driven) { assert.deepEqual(t.from, [0, 0, -2.5]); assert.deepEqual(t.to, [0, 0, 0]); assert.equal(t.behaviors?.screwIn, true); assert.equal(t.behaviors?.staggerMs, 500); }
  // Not held, the screw would be driven when it goes in, and stand at its seat on the frame.
  const plain = graphOf(graph.joins.map(j => j.id === 'heater' ? { ...j, inputs: j.inputs?.map(i => Object.fromEntries(Object.entries(i).filter(([k]) => k !== 'held'))) } : j).filter(j => j.id !== 'tighten') as unknown as Json[]);
  const plainDoc = compileGraph(buildModel(project, plain)).doc as unknown as Doc;
  assert.equal(tracksOf(plainDoc, 'js_heater_b2').find(t => t.target === 'occ|screw1')?.behaviors?.screwIn, true);
  // A retighten of a fastener that is already home refuses.
  const home = graphOf([...plain.joins as unknown as Json[], { id: 'tighten', verb: 'retighten', chapter: 'Mount', base: { result: 'mount' }, parts: [{ occ: ['screw1'] }], distance: 2.5 }]);
  assert.ok(buildModel(project, home).samples.some(s => s.problems.some(p => p.code === 'NOT_LOOSE')));
});

test('held fasteners stand out of their thread in a unit on the bench too, until their retighten drives them home', () => {
  // The heater goes onto a side built on the bench (the side is installed whole on a stand later): its held screws
  // ride along standing off, and the retighten on the bench drives them home.
  const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
  const project = design([...parts, stand], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand'] })));
  const graph = graphOf([
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
      { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
      { part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true, held: true },
    ], name: 'Heater' },
    { id: 'side', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Side' },
    { id: 'tighten', verb: 'retighten', chapter: 'Assemble', base: { result: 'side' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
    { id: 'stand', verb: 'reference', parts: [{ occ: ['stand'] }] },
    { id: 'install', chapter: 'Install', base: { result: 'stand' }, inputs: [{ result: 'tighten', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
  ], { heater: { title: 'Build the heater', heads: ['Insert the screws'] }, side: { title: 'Put the heater on the side' }, tighten: { title: 'Tighten the screws' }, install: { title: 'Install the side' } });
  const model = buildModel(project, graph);
  assert.equal(model.samples.find(sm => sm.sample.params['mount'] === 'E')?.frames.get('side#0')?.kind, 'bench', 'the side is built on the bench');
  assert.deepEqual(model.samples.flatMap(sm => sm.problems.filter(p => p.code === 'NOT_LOOSE')), [], 'the screws are still loose when the retighten drives them');
  const doc = compileGraph(model).doc as unknown as Doc;
  const driven = tracksOf(doc, 'js_tighten').filter(t => t.channel === 'translation');
  assert.equal(driven.length, 2);
  // On the side, which waits 40 mm above its stand where its installation begins.
  for (const t of driven) { assert.deepEqual(t.from, [0, 0, 37.5]); assert.deepEqual(t.to, [0, 0, 40]); assert.equal(t.behaviors?.screwIn, true); }
});

test('held fasteners keep their stand-off as their unit is carried on whole, once or twice, before their retighten', () => {
  const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
  const base: Part = { id: 'base', name: 'base', at: [0, 0, -90], size: [220, 60, 20] };
  const project = design([...parts, stand, base], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand', 'base'] })));
  const heater = { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
    { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
    { part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true, held: true },
  ], name: 'Heater' };
  const side = { id: 'side', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Side' };
  const titles = { heater: { title: 'Build the heater', heads: ['Insert the screws'] }, side: { title: 'Put the heater on the side' }, install: { title: 'Install the side' }, mount: { title: 'Mount the stand' }, tighten: { title: 'Tighten the screws' } };
  const errorsOf = (joins: Json[]) => {
    const model = buildModel(project, graphOf(joins, titles));
    return { model, errors: model.samples.flatMap(sm => sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.join}`)) };
  };
  // Installed whole on the stand before the retighten.
  const once = errorsOf([heater, side,
    { id: 'stand', chapter: 'Install', base: { part: { occ: ['stand'] } }, inputs: [{ result: 'side', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Stand' },
    { id: 'tighten', verb: 'retighten', chapter: 'Install', base: { result: 'stand' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 }]);
  assert.deepEqual(once.errors, []);
  const doc = compileGraph(once.model).doc as unknown as Doc;
  const carried = must(tracksOf(doc, 'js_stand').find(t => t.target === 'occ|screw1' && t.channel === 'translation'), 'carried screw'), duct = must(tracksOf(doc, 'js_stand').find(t => t.target === 'occ|duct' && t.channel === 'translation'), 'carried duct');
  assert.deepEqual(sub(carried.from as Vec3, duct.from as Vec3).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, -2.5], 'it rides standing off');
  assert.deepEqual(carried.to, [0, 0, -2.5]);
  for (const t of tracksOf(doc, 'js_tighten').filter(t => t.channel === 'translation')) { assert.deepEqual(t.from, [0, 0, -2.5]); assert.deepEqual(t.to, [0, 0, 0]); }
  // Carried twice: onto the stand, then the stand onto the base.
  const twice = errorsOf([heater, side,
    { id: 'stand', chapter: 'Install', base: { part: { occ: ['stand'] } }, inputs: [{ result: 'side', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Stand' },
    { id: 'base', verb: 'reference', parts: [{ occ: ['base'] }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'base' }, inputs: [{ result: 'stand', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Mount', base: { result: 'mount' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 }]);
  assert.deepEqual(twice.errors, []);
  // Two repeated corners, the second a copy, each with a held screw, installed whole before the retighten.
  const corners: Part[] = [0, 100].flatMap((x, i) => [box(`corner${i}`, 'corner', x, 0, [20, 20, 10]),
    { id: `cs${i}`, name: 'cscrew', at: [x, 0, -2], size: [3, 3, 12], head: [0, 0, -1] }]);
  const plate: Part = { id: 'plate', name: 'plate', at: [50, 0, -20], size: [200, 40, 10] };
  const repeated = buildModel(design([...corners, plate], [{ params: { size: 'one' }, parts: [...corners, plate].map(p => p.id) }]), graphOf([
    { id: 'corner', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'cscrew' }, how: { kind: 'place', dir: [0, 0, -1], distance: 30 }, held: true }] },
    { id: 'plate', verb: 'reference', parts: [{ occ: ['plate'] }] },
    { id: 'fit', chapter: 'Fit', base: { result: 'plate' }, inputs: [{ result: 'corner', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Fit', base: { result: 'fit' }, parts: [{ name: 'cscrew' }], distance: 2 },
  ], { corner: { title: 'Prepare the corner', copies: 'Prepare the other corner' }, fit: { title: 'Fit the corners' }, tighten: { title: 'Tighten the corner screws' } }));
  assert.ok(repeated.samples.some(sm => (sm.copies.classes.get('corner')?.[0]?.length ?? 0) > 1), 'the second corner is a copy');
  assert.deepEqual(repeated.samples.flatMap(sm => sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.join}`)), []);
});

/** Every step of the playback starts each part where the step before it left it, unless its carrier is brought in
 *  anew there (a unit built on the bench installed in a later chapter). Returns the boundaries checked. */
function playsContinuously(model: GraphModel, carrier: string, targets: string[]): string[] {
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const seq = compiled.doc['seq'] as TimelineSequence;
  const jump = (a: unknown, b: unknown): boolean => !!a && !!b && len(sub(a as Vec3, b as Vec3)) > 1e-6;
  const checked: string[] = [];
  for (let i = 1; i < seq.steps.length; i++) {
    const finish = sampleTimelineState(seq, i - 1, 1e9), start = sampleTimelineState(seq, i, 0);
    if (!finish.pose[carrier] || !start.pose[carrier] || jump(finish.pose[carrier], start.pose[carrier])) continue;
    checked.push(`${seq.steps[i - 1]?.key}>${seq.steps[i]?.key}`);
    for (const t of targets) assert.ok(!jump(finish.pose[t], start.pose[t]), `${t} finishes ${seq.steps[i - 1]?.key} at ${JSON.stringify(finish.pose[t])} and starts ${seq.steps[i]?.key} at ${JSON.stringify(start.pose[t])}`);
  }
  return checked;
}

test('a held fastener already standing off keeps its stand-off beside one that only now stands off, in the same carry', () => {
  // Only screw1 is held in the heater: it stands off once the heater is on the side. screw2 goes into the side held
  // afterwards, and the whole side is carried onto the stand before both are retightened. Same axis, same distance.
  const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
  const project = design([...parts, stand], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand'] })));
  const graph = graphOf([
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
      { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
      { part: { occ: ['screw1'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, held: true },
    ], name: 'Heater' },
    { id: 'side', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Side' },
    { id: 'more', chapter: 'Assemble', base: { result: 'side' }, inputs: [{ part: { occ: ['screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, held: true }] },
    { id: 'stand', chapter: 'Assemble', base: { part: { occ: ['stand'] } }, inputs: [{ result: 'more', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Stand' },
    { id: 'tighten', verb: 'retighten', chapter: 'Assemble', base: { result: 'stand' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
  ], { heater: { title: 'Build the heater', heads: ['Insert the screw'] }, side: { title: 'Put the heater on the side' }, more: { title: 'Insert the other screw' }, stand: { title: 'Put the side on the stand' }, tighten: { title: 'Tighten the screws' } });
  const model = buildModel(project, graph, project.samples.filter(s => s.params['mount'] === 'E'));
  assert.deepEqual(model.samples.flatMap(sm => sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.join}`)), []);
  const doc = compileGraph(model).doc as unknown as Doc;
  const carried = (target: string): Track => must(tracksOf(doc, 'js_stand').find(t => t.target === target && t.channel === 'translation'), target);
  const duct = carried('occ|duct'), screw1 = carried('occ|screw1'), screw2 = carried('occ|screw2');
  const rel = (a: number[], b: number[]): number[] => sub(a as Vec3, b as Vec3).map(v => Math.round(v * 1e6) / 1e6 + 0);
  assert.deepEqual(rel(screw1.from, duct.from), [0, 0, -2.5], 'screw1 rides the whole carry standing off');
  assert.deepEqual(rel(screw2.from, duct.from), [0, 0, 0], 'screw2 is seated until the side arrives');
  assert.deepEqual([screw1.to, screw2.to], [[0, 0, -2.5], [0, 0, -2.5]]);
  for (const t of tracksOf(doc, 'js_tighten').filter(t => t.channel === 'translation')) { assert.deepEqual(t.from, [0, 0, -2.5]); assert.deepEqual(t.to, [0, 0, 0]); }
  const checked = playsContinuously(model, 'occ|duct', ['occ|screw1', 'occ|screw2']);
  for (const b of ['js_side>js_more', 'js_more>js_stand', 'js_stand>js_tighten']) assert.ok(checked.includes(b), `${b} in ${checked.join(' ')}`);
});

/** The duct's and the screws' operations of a turning move: un-turned, the screws stand off the duct by 2.5 mm at both ends of every phase. */
function ridesTurned(ops: readonly Operation[]): { duct: Operation; screws: Operation } {
  const duct = must(ops.find(o => o.movers.includes('duct')), 'the duct turns'), screws = must(ops.find(o => o.movers.includes('screw1')), 'the screws turn');
  assert.ok(screws.phases.some(ph => Math.abs(ph.to.angle - ph.from.angle) > 1), 'a turn plays');
  screws.phases.forEach((ph, k) => { for (const end of ['from', 'to'] as const) {
    const off = sub(ph[end].offset, must(duct.phases[k], 'the same phase')[end].offset);
    assert.deepEqual(transformDir(turnMatrix(must(screws.hinge, 'the hinge').axis, [0, 0, 0], -ph[end].angle), off).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, -2.5], `phase ${k} ${end}`);
  } });
  return { duct, screws };
}

test('held fasteners standing off ride a straight actuate of their unit at their stand-off, and turn with it in a turn', () => {
  const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
  const project = design([...parts, stand], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand'] })));
  const joins = (motion: Json, returns: boolean): Json[] => [
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
      { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
      { part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true, held: true },
    ], name: 'Heater' },
    { id: 'side', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Side' },
    { id: 'move', verb: 'actuate', chapter: 'Assemble', base: { result: 'side' }, motion, returns },
    { id: 'tighten', verb: 'retighten', chapter: 'Assemble', base: { result: 'move' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
    { id: 'stand', verb: 'reference', parts: [{ occ: ['stand'] }] },
    { id: 'install', chapter: 'Install', base: { result: 'stand' }, inputs: [{ result: 'tighten', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
  ];
  const titles = { heater: { title: 'Build the heater', heads: ['Insert the screws'] }, side: { title: 'Put the heater on the side' }, move: { title: 'Move the side' }, tighten: { title: 'Tighten the screws' }, install: { title: 'Install the side' } };
  const modelOf = (motion: Json, returns: boolean): GraphModel => buildModel(project, graphOf(joins(motion, returns), titles), project.samples.filter(s => s.params['mount'] === 'E'));
  for (const returns of [true, false]) {
    const model = modelOf({ kind: 'translate', dir: '+x', distance: 20 }, returns);
    assert.deepEqual(model.samples.flatMap(sm => sm.problems.filter(p => !p.warning).map(p => `${p.code} ${p.join}`)), [], `returns: ${returns}`);
    const doc = compileGraph(model).doc as unknown as Doc;
    const moved = (target: string): Track => must(tracksOf(doc, 'js_move').find(t => t.target === target && t.channel === 'translation'), target);
    const duct = moved('occ|duct');
    for (const screw of ['occ|screw1', 'occ|screw2']) {
      const t = moved(screw);
      assert.deepEqual(sub(t.from as Vec3, duct.from as Vec3).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, -2.5], 'it starts the move standing off');
      assert.deepEqual(sub(t.to as Vec3, duct.to as Vec3).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, -2.5], 'and finishes it standing off');
    }
    const driven = tracksOf(doc, 'js_tighten').filter(t => t.channel === 'translation');
    assert.equal(driven.length, 2);
    for (const t of driven) assert.deepEqual(sub(t.to as Vec3, t.from as Vec3).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, 2.5], 'the retighten drives each home from its stand-off');
    const checked = playsContinuously(model, 'occ|duct', ['occ|screw1', 'occ|screw2']);
    for (const b of ['js_side>js_move', returns ? 'js_move_b2>js_tighten' : 'js_move>js_tighten']) assert.ok(checked.includes(b), `${b} in ${checked.join(' ')}`);
  }
  // A turn of the unit plays as written too, with a warning: at each end of each phase the screws stand off the duct as
  // they did, turned as the duct is turned.
  for (const returns of [true, false]) {
    const sm = must(modelOf({ kind: 'turn', axis: '+x', pivot: { part: { occ: ['duct'] }, point: [0, 5, 0] }, angle: 90 }, returns).samples[0], 'the sample');
    assert.deepEqual(sm.problems.filter(p => p.code === 'HELD_STANDOFF_TURN').map(p => [p.join, p.warning]), [['move', true]]);
    const { duct, screws } = ridesTurned(sm.operations.get('move') ?? []);
    assert.equal(screws.phases.length, returns ? 2 : 1);
    assert.deepEqual(sub(screws.end.offset, duct.end.offset).map(v => Math.round(v * 1e6) / 1e6 + 0), returns ? [0, 0, -2.5] : [0, 2.5, 0], 'turned a quarter about +x where the turn does not return');
    for (const o of sm.operations.get('tighten') ?? []) assert.deepEqual(sub(o.end.offset, o.start.offset).map(v => Math.round(v * 1e6) / 1e6 + 0), returns ? [0, 0, 2.5] : [0, -2.5, 0], 'the retighten drives each home from where the turn left it');
  }
});

test('a unit whose held fasteners stand off arrives swung open with a warning, until they are retightened', () => {
  // The heater's screws stand off once it is on the side. Carried on whole to the stand swung open about the frame,
  // each stand-off turns with it. The warning reads the operation's turning phases, so every turning motion of such a
  // unit is named alike.
  const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
  const project = design([...parts, stand], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand'] })));
  const heater = { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
    { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
    { part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true, held: true },
  ], name: 'Heater' };
  const side = { id: 'side', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }], name: 'Side' };
  const titles = { heater: { title: 'Build the heater', heads: ['Insert the screws'] }, side: { title: 'Put the heater on the side' }, install: { title: 'Put the side on the stand' }, tighten: { title: 'Tighten the screws' } };
  const tighten = (base: string): Json => ({ id: 'tighten', verb: 'retighten', chapter: 'Assemble', base: { result: base }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 });
  const install = (from: string, how: Json): Json => ({ id: 'install', chapter: 'Assemble', base: { part: { occ: ['stand'] } }, inputs: [{ result: from, how }], name: 'Stand' });
  const modelOf = (joins: Json[]): GraphModel => buildModel(project, graphOf(joins, titles), project.samples.filter(s => s.params['mount'] === 'E'));
  const codesOf = (joins: Json[]): string[] => modelOf(joins).samples.flatMap(sm => sm.problems.filter(p => !p.warning || p.code === 'HELD_STANDOFF_TURN').map(p => `${p.code} ${p.join}`));
  const open = { kind: 'place', dir: '+z', distance: 40, open: { axis: '+x', through: { occ: ['frame'] }, angle: 90 } };
  assert.deepEqual(codesOf([heater, side, install('side', open), tighten('install')]), ['HELD_STANDOFF_TURN install']);
  const { duct, screws } = ridesTurned(must(modelOf([heater, side, install('side', open), tighten('install')]).samples[0], 'the sample').operations.get('install') ?? []);
  assert.deepEqual(sub(screws.end.offset, duct.end.offset).map(v => Math.round(v * 1e6) / 1e6 + 0), [0, 0, -2.5], 'closed on the stand, they stand off as they did');
  // Retightened before it turns, it arrives.
  assert.deepEqual(codesOf([heater, side, tighten('side'), install('tighten', open)]), []);
  // Carried straight, it still rides at its stand-off.
  assert.deepEqual(codesOf([heater, side, install('side', { kind: 'place', dir: '+z', distance: 40 }), tighten('install')]), []);
});

test('an unscrew backs a fastener out along its own axis, turning, and a retighten drives it back', () => {
  const project = design(parts, [mounts[1] as typeof mounts[number]]);
  const graph = graphOf([
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { occ: ['duct'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }, { part: { occ: ['screw1'] }, how: { kind: 'screw', distance: 30 } }], teaching: undefined },
    { id: 'loosen', verb: 'unscrew', chapter: 'Fit', base: { result: 'fit' }, parts: [{ occ: ['screw1'] }], distance: 4 },
    { id: 'again', verb: 'retighten', chapter: 'Fit', base: { result: 'loosen' }, parts: [{ occ: ['screw1'] }], distance: 4 },
  ].map(j => Object.fromEntries(Object.entries(j).filter(([k]) => k !== 'teaching'))), { fit: { title: 'Fit the duct', heads: ['Screw it on'] }, loosen: { title: 'Loosen the screw' }, again: { title: 'Tighten the screw again' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(violations(model), []);
  const doc = compileGraph(model).doc as unknown as Doc;
  const out = must(tracksOf(doc, 'js_loosen')[0], 'unscrew'), back = must(tracksOf(doc, 'js_again')[0], 'retighten');
  assert.deepEqual([out.from, out.to, out.behaviors?.screwIn], [[0, 0, 0], [0, 0, -4], true]);
  assert.deepEqual([back.from, back.to, back.behaviors?.screwIn], [[0, 0, -4], [0, 0, 0], true]);
});

test('concurrent teaching batches play at once in one step, each its own staggered train', () => {
  const project = design([...parts, { id: 'screw3', name: 'screw', at: [0, 10, -5], size: [3, 3, 20], head: [0, 0, -1] }], [{ params: { mount: 'E' }, parts: ['duct', 'fan', 'screw1', 'screw2', 'screw3'] }]);
  const join = { id: 'secure', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
    { part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } },
    { part: { occ: ['screw1'] }, how: { kind: 'screw', distance: 30 } },
    { part: { occ: ['screw2'] }, how: { kind: 'screw', distance: 30 } },
  ] };
  const steps = (concurrent: boolean): Json => ({ secure: { title: 'Secure the fan', ...(concurrent ? {} : { heads: ['Drive the screws'] }), teaching: { batches: [[0], [1, 2]], ...(concurrent ? { concurrent: [[0, 1]] } : {}) } } });
  const together = compileGraph(buildModel(project, graphOf([join], steps(true))));
  assert.deepEqual(together.errors, []);
  const doc = together.doc as unknown as Doc;
  const tracks = tracksOf(doc, 'js_secure');
  assert.equal(Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).length, 1, 'one step');
  const fan = must(tracks.find(t => t.target === 'occ|fan'), 'fan'), screws = tracks.filter(t => t.target.startsWith('occ|screw'));
  assert.equal(new Set(screws.map(t => t.xf)).size, 1, 'the screws are one train');
  assert.notEqual(fan.xf, screws[0]?.xf, 'the fan is a train of its own, playing at the same time');
  assert.ok(screws.every(t => t.behaviors?.staggerMs === 500) && fan.behaviors?.staggerMs === undefined);
  // Without it the batches are steps of their own.
  assert.equal(Object.values((compileGraph(buildModel(project, graphOf([join], steps(false)))).doc as unknown as Doc).seq.stageTimelines).flatMap(s => s.segments).length, 2);
  const problems: Problem[] = [];
  normalizeJoin({ id: 'z', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: 'place' }] }, problems);
  assert.deepEqual(problems, []);
});

test('units are built where they go in, and a step that plays nothing in a configuration leaves its scene as it was', () => {
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20 } }] },
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'bracket', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
  ], { fan: { title: 'Place the fan' }, bracket: { title: 'Fit the bracket' }, mount: { title: 'Mount it' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  for (const sm of model.samples) {
    // On the bench, where its mounting begins: one placement in every configuration, for the duct both mounts share.
    assert.deepEqual(sm.frames.get('fan#0')?.offset, [0, 0, 40]);
    assert.equal(sm.frames.get('fan#0')?.kind, 'bench');
  }
  // The bracket is only in the panel mount. In the extrusion mount its step plays nothing and keeps the heater in sight.
  const e = sample(model, 'E').states.get('js_bracket');
  assert.equal(e?.played, null);
  assert.ok(e?.start.has('duct') && e.finish.has('fan'), 'the shared duct and the fan stay in sight');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const hides = Object.values((compiled.doc as unknown as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; bridgeBefore: { visibility: { hide: string[] } } }[] }> } }).seq.stageTimelines).flatMap(s => s.segments).find(s => s.stepKey === 'js_bracket')?.bridgeBefore.visibility.hide ?? [];
  assert.deepEqual(hides, [], 'nothing the panel mount plays is hidden by the mount that does not play it');
  // Groups are flat, as the shipped manuals have them.
  assert.ok((compiled.doc as unknown as Doc).seq.groups.every(g => g.parent === null));
});

test('a unit split is reported only on a row the configuration is shown: the kept scene of a step it plays nothing in is no reader\'s', () => {
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20 } }] },
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'bracket', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
  ], { fan: { title: 'Place the fan' }, bracket: { title: 'Fit the bracket' }, mount: { title: 'Mount it' } });
  const splits = (model: GraphModel): string[] => checkInvariants(model).violations.filter(v => v.code === 'UNIT_SPLIT').map(v => `${v.sample}|${v.step}`);
  assert.deepEqual(splits(buildModel(project, graph)), []);
  // The compile admits the bracket's row in the panel mount only: the extrusion mount plays nothing there.
  assert.deepEqual(compileGraph(buildModel(project, graph)).steps.find(s => s.key === 'js_bracket')?.samples, ['P']);
  // Its kept scene showing the duct without the fan it is joined to is shown to no reader: not reported.
  let model = buildModel(project, graph);
  { const s = must(sample(model, 'E').states.get('js_bracket'), 'E bracket'); s.start = new Set([...s.start].filter(p => p !== 'fan')); }
  assert.deepEqual(splits(model), []);
  // The same split on the row the panel mount is shown is reported.
  model = buildModel(project, graph);
  { const s = must(sample(model, 'P').states.get('js_bracket'), 'P bracket'); s.start = new Set([...s.start].filter(p => p !== 'fan')); }
  assert.deepEqual(splits(model), ['P|js_bracket']);
});

/** A box world for the sweep checker: exact distances, depths and common volumes of the parts' boxes at poses. */
function boxProbe(project: Project) {
  type B = { min: Vec3; max: Vec3 };
  const placed = (id: string, pose?: { offset: Vec3 }): B | null => {
    const b = project.occ.get(id)?.box;
    return b ? { min: b.min.map((v, i) => v + numAt(pose?.offset ?? [0, 0, 0], i)) as Vec3, max: b.max.map((v, i) => v + numAt(pose?.offset ?? [0, 0, 0], i)) as Vec3 } : null;
  };
  const lap = (a: B, b: B, i: number): number => Math.min(numAt(a.max, i), numAt(b.max, i)) - Math.max(numAt(a.min, i), numAt(b.min, i));
  const each = <T>(poses: Map<string, { offset: Vec3 }>, pairs: [string, string][], f: (a: B, b: B) => T) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, f(must(placed(m, poses.get(m)), m), must(placed(c, poses.get(c)), c))]));
  return {
    measure: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.hypot(...[0, 1, 2].map(i => Math.max(0, -lap(a, b, i))))),
    depth: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.max(0, Math.min(lap(a, b, 0), lap(a, b, 1), lap(a, b, 2)))),
    common: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => {
      const l = [0, 1, 2].map(i => Math.max(0, lap(a, b, i)));
      const v = (x: B) => [0, 1, 2].reduce((s, i) => s * (numAt(x.max, i) - numAt(x.min, i)), 1);
      return { volume: numAt(l, 0) * numAt(l, 1) * numAt(l, 2), small: Math.min(v(a), v(b)) };
    }),
  };
}

test('concurrent trains are swept against each other as they play at once: crossing paths collide, apart paths are not swept twice', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  const cubes: Part[] = [
    { id: 'body', name: 'body', at: [0, 0, -50], size: [10, 10, 10] },
    { id: 'c1', name: 'cube', at: [10, 0, 0], size: [2, 2, 2] },
    { id: 'c2', name: 'block', at: [0, 10, 0], size: [2, 2, 2] },
  ];
  const run = async (dir2: Vec3, parts = cubes) => {
    const project = design(parts, [{ params: { size: 'one' }, parts: ['body', 'c1', 'c2'] }]);
    const graph = graphOf([{ id: 'pair', chapter: 'Fit', base: { part: { occ: ['body'] } }, inputs: [
      { part: { occ: ['c1'] }, how: { kind: 'place', dir: [-1, 0, 0], distance: 20 } },
      { part: { occ: ['c2'] }, how: { kind: 'place', dir: dir2, distance: 20 } },
    ] }], { pair: { title: 'Fit the cubes', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } });
    const model = buildModel(project, graph);
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    assert.deepEqual(compileGraph(model).errors, []);
    const ops = must(model.samples[0]?.operations.get('pair'), 'ops');
    const pieces = ops.flatMap(op => testing.piecesOf(op));
    const relative = pieces.filter(p => presentOf(p.op).length && presentOf(p.op).every(q => q === 'c1' || q === 'c2'));
    const probe = boxProbe(project);
    const answers = await Promise.all(relative.map(piece => testing.sweepWith({ movers: piece.movers, present: presentOf(piece.op), displaced: new Map(displacedOf(piece.op)), phases: piece.phases, hinge: null,
      box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, probe as never)));
    return { relative, answers };
  };
  // c1 comes in along +x through the origin while c2 comes in along +y through it, at the same time: halfway both are there.
  const crossing = await run([0, -1, 0]);
  assert.equal(crossing.relative.length, 1, 'the pair is swept relative to each other');
  assert.equal(crossing.answers[0]?.status, 'collision', JSON.stringify(crossing.answers[0]));
  // c2 coming in from the other side never reaches c1's path: nothing more to sweep.
  const apart = await run([0, 1, 0]);
  assert.equal(apart.relative.length, 0);
  // Identical parts in explicitly concurrent batches still move together and need the same relative sweep.
  const same = await run([0, -1, 0], cubes.map(p => p.id === 'c2' ? { ...p, name: 'cube' } : p));
  assert.equal(same.relative.length, 1, 'explicit concurrent batches keep separate trains');
  assert.equal(same.answers[0]?.status, 'collision', JSON.stringify(same.answers[0]));
});

test('concurrent turns about one axis retain their relative pose only with the same progress', () => {
  // The plates are separated along their common turning axis. Their spherical turn bounds overlap, but the plates
  // remain six millimetres apart throughout the same quarter turn and lift. Their relative transform is constant.
  const pieces: Part[] = [
    { id: 'receiver', name: 'receiver', at: [0, 0, -30], size: [1, 1, 1] },
    { id: 'first', name: 'plate', at: [0, -4, 0], size: [8, 2, 8] },
    { id: 'second', name: 'plate', at: [0, 4, 0], size: [8, 2, 8] },
  ];
  const project = design(pieces, [{ params: { build: 'both' }, parts: pieces.map(p => p.id) }]);
  const check = (pivot: Vec3 = [0, 0, 0], angle = 90, distance = 10): GraphModel => buildModel(project, graphOf([
    { id: 'fit', verb: 'join', chapter: 'Fit', base: { part: { occ: ['receiver'] } }, inputs: ['first', 'second'].map((id, i) => ({
      part: { occ: [id] }, how: { kind: 'place', dir: '+z', distance: i ? distance : 10,
        rock: { axis: '+y', pivot: { part: { occ: [id] }, point: i ? pivot : [0, 0, 0] }, angle: i ? angle : 90, coupled: true } },
    })) },
    { id: 'install', verb: 'join', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'fit', how: { kind: 'place', dir: '+z', distance: 40 } }] },
  ], { fit: { title: 'Fit the plates', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } }, install: { title: 'Install the unit' } }));
  const refusals = (model: GraphModel): Problem[] => model.samples.flatMap(s => s.problems).filter(p => p.code === 'CONCURRENT_PATHS_MEET');
  assert.deepEqual(refusals(check()), [], 'collinear pivots and identical motion have no relative sweep');
  assert.ok(refusals(check([1, 0, 0])).length, 'parallel axes on different lines still require a relative sweep');
  assert.ok(refusals(check([0, 0, 0], 45)).length, 'different angular progress is not one rigid motion');
  assert.ok(refusals(check([0, 0, 0], 90, 5)).length, 'different translational progress is not one rigid motion');
});

test('a magazine is checked where the Builder stages it: its own queue at the input\'s spread', async () => {
  const { magazineQueuePlan } = await import('../../core/magazine-motion.js');
  // The cubes sit in the carrier's pockets: a stack's pieces are those seated on its carrier.
  const project = design([
    { id: 'carrier', name: 'carrier', at: [5, 0, -1.5], size: [30, 10, 4] },
    { id: 'q1', name: 'cube', at: [0, 0, 0], size: [2, 2, 2] },
    { id: 'q2', name: 'cube', at: [10, 0, 0], size: [2, 2, 2] },
  ], [{ params: { size: 'one' }, parts: ['carrier', 'q1', 'q2'] }]);
  const graph = graphOf([{ id: 'load', chapter: 'Load', base: { part: { occ: ['carrier'] } }, inputs: [{ carrier: { occ: ['carrier'] }, stack: [{ occ: ['q1'] }, { occ: ['q2'] }], how: { kind: 'stack', dir: '+z', distance: 30, spread: 3 } }] }], { load: { title: 'Load the cubes' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const ops = must(model.samples[0]?.operations.get('load'), 'ops').filter(op => op.stack).sort((a, b) => a.sub - b.sub);
  assert.equal(ops.length, 2);
  const queue = must(magazineQueuePlan(ops.map(op => ({ travel: sub(op.end.offset, must(op.stack?.unstaged, 'unstaged')), boxes: op.movers.map(p => { const b = must(project.occ.get(p), p).box; return [add(b.min, must(op.stack?.unstaged, 'u')), add(b.max, must(op.stack?.unstaged, 'u'))] as const; }) })), 3), 'queue');
  assert.deepEqual(queue.map(e => e.offset), [0, 5]);
  // Laterally apart, the second still waits 5 mm further out, where playback shows it.
  ops.forEach((op, n) => assert.deepEqual(op.start.offset, add(must(op.stack?.unstaged, 'unstaged'), [0, 0, numAt(queue.map(e => e.offset), n)])));
});

test('held fasteners stand off along their own axes, each driven home along its own', () => {
  const sideways: Part[] = parts.map(p => p.id === 'screw2' ? { ...p, at: [25, 0, 0], size: [20, 3, 3], head: [1, 0, 0] } : p);
  const project = design(sideways, [mounts[1] as typeof mounts[number]]);
  const graph = graphOf([
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
      { part: { occ: ['screw1'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, held: true },
      { part: { occ: ['screw2'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 40 }, held: true },
    ] },
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'heater', how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Mount', base: { result: 'mount' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
  ], { heater: { title: 'Insert the screws', heads: ['Insert the side screw'] }, mount: { title: 'Place the heater' }, tighten: { title: 'Tighten the screws' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const of = (step: string, target: string): Track => must(tracksOf(doc, step).find(t => t.target === target && t.channel === 'translation'), `${step} ${target}`);
  assert.deepEqual(of('js_mount', 'occ|screw1').to, [0, 0, -2.5]);
  assert.deepEqual(of('js_mount', 'occ|screw2').to, [2.5, 0, 0]);
  assert.notEqual(of('js_mount', 'occ|screw1').set, of('js_mount', 'occ|screw2').set, 'each stand-off is its own set');
  assert.deepEqual([of('js_tighten', 'occ|screw2').from, of('js_tighten', 'occ|screw2').to], [[2.5, 0, 0], [0, 0, 0]]);
});

test('a screw put in held and driven home in place stands out of its thread from its own arrival', () => {
  // Put in held, nothing carries its unit before its retighten: it stops out of its thread as it arrives, and the
  // retighten drives it home from there (a smooth idler's axial screw, its nut run onto the tip in between).
  const project = design(parts, [mounts[1] as typeof mounts[number]]);
  const graph = graphOf([
    { id: 'idler', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['screw1'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, held: true }] },
    { id: 'secure', verb: 'retighten', chapter: 'Assemble', base: { result: 'idler' }, parts: [{ occ: ['screw1'] }], distance: 2.5 },
  ], { idler: { title: 'Insert the idler screw' }, secure: { title: 'Tighten the idler screw' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors.filter(e => e.code === 'NOT_LOOSE'), [], JSON.stringify(compiled.errors));
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const of = (step: string): Track => must(tracksOf(doc, step).find(t => t.target === 'occ|screw1' && t.channel === 'translation'), step);
  assert.deepEqual(of('js_idler').to, [0, 0, -2.5], 'it stops out of its thread as it arrives');
  assert.deepEqual([of('js_secure').from, of('js_secure').to], [[0, 0, -2.5], [0, 0, 0]], 'and is driven home from there');
  // Built turned on its side: it stands out along its own axis as installed, and is driven home along it.
  const turned = graphOf([
    { id: 'idler', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, workingFrame: { axis: '+y', angle: 90, pivot: { part: { occ: ['duct'] }, at: [0.5, 0.5, 0.5] } }, inputs: [{ part: { occ: ['screw1'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, held: true }] },
    { id: 'secure', verb: 'retighten', chapter: 'Assemble', base: { result: 'idler' }, parts: [{ occ: ['screw1'] }], distance: 2.5 },
  ], { idler: { title: 'Insert the idler screw' }, secure: { title: 'Tighten the idler screw' } });
  const turnedCompiled = compileGraph(buildModel(project, turned));
  assert.deepEqual(turnedCompiled.errors, []);
  const turnedDoc = turnedCompiled.doc as unknown as Doc;
  const at = (step: string): Track => must(tracksOf(turnedDoc, step).find(t => t.target === 'occ|screw1' && t.channel === 'translation'), step);
  const along = (v: number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
  const arrivedFrom = along(at('js_idler').from), stood = along(at('js_idler').to);
  // Its stand-off lies on the line it came in along, 2.5 mm out of its seat.
  assert.equal(Math.round(Math.hypot(...stood) * 1e6) / 1e6, 2.5);
  const dirIn = arrivedFrom.map(v => v / Math.hypot(...arrivedFrom)), dirOut = stood.map(v => v / 2.5);
  assert.ok(dirIn.every((v, i) => Math.abs(v - (dirOut[i] ?? 0)) < 1e-6), `stands out along its approach: ${JSON.stringify([arrivedFrom, stood])}`);
  assert.deepEqual([along(at('js_secure').from), along(at('js_secure').to)], [stood, [0, 0, 0]]);
});

test('a join\'s steps carry its journey phase, and an explicit continuation folds a join into the displayed step before it', async () => {
  const { stepChainErrors, chainMemberIndexes } = await import('../../server/sequence/step-chain.ts');
  const { presentationProblems } = await import('../../server/joins/views.ts');
  const project = design(parts, mounts);
  const joins = [
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20 } }] },
  ];
  type Row = { key: string; title: string; phase?: string; continues?: boolean; views?: unknown; focus?: unknown };
  const rowsOf = (steps: Json) => {
    const compiled = compileGraph(buildModel(project, graphOf(joins, steps)));
    return { compiled, rows: (compiled.doc as unknown as { seq: { steps: Row[] } }).seq.steps };
  };
  // Only in the panel mount the bracket goes on: everywhere it plays, the fan plays too.
  const { compiled, rows } = rowsOf({ fan: { title: 'Place the fan', phase: 'Prepare' }, bracket: { title: 'Fit the bracket', phase: 'Prepare', continues: 'fan' } });
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(rows.map(r => [r.title, r.phase, r.continues ?? false]), [['Place the fan', 'Prepare', false], ['Fit the bracket', 'Prepare', true]]);
  assert.equal(chainMemberIndexes(rows as never, 1)[0], 0, 'the Builder reads one displayed step');
  assert.deepEqual(stepChainErrors(rows as never), []);
  assert.equal(rows[1]?.focus, undefined, 'a continued step frames what its head frames');
  // Its motion is its own: the bracket still comes in.
  assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_bracket').some(t => t.target === 'occ|bracket'));
  // The Builder runs no transition into a chain member: what it brings comes into sight with the chain, in its head's
  // transition, waiting at its first pose until its own move.
  type Seg = { stepKey: string; bridgeBefore: { visibility: { reveal: string[] } } };
  const reveals = (doc: unknown, key: string): string[] => must(Object.values((doc as { seq: { stageTimelines: Record<string, { segments: Seg[] }> } }).seq.stageTimelines).flatMap(t => t.segments).find(s => s.stepKey === key), key).bridgeBefore.visibility.reveal;
  assert.deepEqual(reveals(compiled.doc, 'js_bracket'), [], 'the member brings nothing into sight itself');
  assert.ok(reveals(compiled.doc, 'js_fan').includes('occ|bracket'), 'the head brings the bracket into sight');
  // The gate reads it the same way: no reveal in the member, the bracket shown with the chain it is introduced in,
  // waiting at the start of its own move.
  const chainModel = buildModel(project, graphOf(joins, { fan: { title: 'Place the fan', phase: 'Prepare' }, bracket: { title: 'Fit the bracket', phase: 'Prepare', continues: 'fan' } }));
  const context = gateContext(compiled.doc, chainModel.graph, { model: chainModel });
  assert.deepEqual([...checkVisibility(context), ...checkOffsets(context)].filter(f => ['CHAIN_VISIBILITY', 'BEFORE_INTRODUCTION', 'PART_NOT_WHERE_CHECKED'].includes(f.code)), []);
  // Without it the bracket is a step of its own, in the Builder's default phase.
  const plainCompiled = rowsOf({ fan: { title: 'Place the fan' }, bracket: { title: 'Fit the bracket' } });
  assert.ok(reveals(plainCompiled.compiled.doc, 'js_bracket').includes('occ|bracket'), 'a step of its own brings its bracket into sight');
  const plain = plainCompiled.rows;
  assert.deepEqual(plain.map(r => [r.phase, r.continues ?? false]), [[undefined, false], [undefined, false]]);
  // Only the join emitted just before it can be continued.
  const reversed = rowsOf({ fan: { title: 'Place the fan', continues: 'bracket' }, bracket: { title: 'Fit the bracket' } });
  assert.ok(reversed.compiled.errors.some(e => e.code === 'NARRATION_CONTINUATION_INVALID' && e.join === 'fan'), JSON.stringify(reversed.compiled.errors));
  // A continuation names another join with steps of its own, and a continued join is never its chapter's cover.
  const graph = graphOf([...joins, { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }], { bracket: { title: 'Fit the bracket', continues: 'frame' } });
  graph.presentation.chapters = { Assemble: { cover: 'bracket' } };
  assert.deepEqual(presentationProblems(graph).filter(p => p.code === 'NARRATION_CONTINUATION_INVALID').length, 2);
  // A phase is one of the journey's.
  const problems: Problem[] = [];
  normalizeStepPresentation({ phase: 'preparation' }, 'fan', problems);
  normalizeStepPresentation({ continues: '' }, 'fan', problems);
  assert.equal(problems.filter(p => p.code === 'BAD_SHAPE').length, 2);
});

test('a chain member brings into sight itself a part that could not wait still from the chain\'s start', () => {
  const project = design(parts, mounts);
  type Seg = { stepKey: string; bridgeBefore: { visibility: { reveal: string[] } } };
  const reveals = (doc: unknown, key: string): string[] => must(Object.values((doc as { seq: { stageTimelines: Record<string, { segments: Seg[] }> } }).seq.stageTimelines).flatMap(t => t.segments).find(s => s.stepKey === key), key).bridgeBefore.visibility.reveal;
  const fan = { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] };
  const titles = { fan: { title: 'Place the fan' }, bracket: { title: 'Fit the bracket', continues: 'fan' } };
  // Shown and put away earlier in the stage: at the head it would stand where it was last seen, then jump.
  const looked = compileGraph(buildModel(project, graphOf([
    { id: 'look', verb: 'inspect', chapter: 'Assemble', parts: [{ occ: ['bracket'] }] },
    { id: 'look2', verb: 'inspect', chapter: 'Assemble', parts: [{ occ: ['frame'] }] },
    { ...fan },
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20 } }] },
  ], { ...titles, look: { title: 'Check the bracket' }, look2: { title: 'Check the frame' } })));
  assert.deepEqual(looked.errors, []);
  assert.ok(reveals(looked.doc, 'js_bracket').includes('occ|bracket'), JSON.stringify(reveals(looked.doc, 'js_bracket')));
  assert.ok(!reveals(looked.doc, 'js_fan').includes('occ|bracket'));
  // Arriving turned: at the head it would wait level, then snap to its tilt as its member starts.
  const rock = { axis: '+x', angle: 30, pivot: { part: { occ: ['bracket'] }, at: [0, 0, 0] } };
  const tilted = compileGraph(buildModel(project, graphOf([
    fan,
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20, rock } }] },
  ], titles)));
  assert.deepEqual(tilted.errors, []);
  assert.ok(tracksOf(tilted.doc as unknown as Doc, 'js_bracket').some(t => t.target === 'occ|bracket' && t.channel === 'rotation'), 'the bracket arrives turned');
  assert.ok(reveals(tilted.doc, 'js_bracket').includes('occ|bracket'));
  assert.ok(!reveals(tilted.doc, 'js_fan').includes('occ|bracket'));
  // The gate reads it the same way: a turned arrival brought in with the chain's head is shown before its introduction.
  const tiltedModel = buildModel(project, graphOf([
    fan,
    { id: 'bracket', chapter: 'Assemble', base: { result: 'fan' }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20, rock } }] },
  ], titles));
  const hoisted = structuredClone(tilted.doc);
  reveals(hoisted, 'js_fan').push('occ|bracket');
  reveals(hoisted, 'js_bracket').splice(reveals(hoisted, 'js_bracket').indexOf('occ|bracket'), 1);
  const found = checkVisibility(gateContext(hoisted, tiltedModel.graph, { model: tiltedModel })).filter(f => f.code === 'BEFORE_INTRODUCTION');
  assert.ok(found.length > 0, 'a turned arrival waits level from the chain start and snaps');
});

test('a continued step plays only where the step it continues plays', () => {
  const project = design(parts, mounts);
  // The bracket is only in the panel mount; the screws only in the extrusion mount: their steps never meet.
  const graph = graphOf([
    { id: 'bracket', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 1, 0], distance: 20 } }] },
    { id: 'screws', chapter: 'Assemble', base: { result: 'bracket' }, inputs: [{ part: { occ: ['screw1', 'screw2'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, together: true }] },
  ], { bracket: { title: 'Fit the bracket' }, screws: { title: 'Insert the screws', continues: 'bracket' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.ok(compiled.errors.some(e => e.code === 'NARRATION_PREVIOUS_NOT_ADMITTED' && e.join === 'screws'), JSON.stringify(compiled.errors));
});

/** Boxes a test names by id, name, centre and size (z up). */
const box = (id: string, name: string, x = 0, z = 0, size: Vec3 = [20, 20, 10]): Part => ({ id, name, at: [x, 0, z], size });
const narrationParts: Part[] = [box('plate', 'plate'), box('pin', 'pin', 0, 6, [4, 4, 2]), ...[0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), box(`insert${i}`, 'insert', 100 + i * 100, 6, [4, 4, 2])])];
const firstJoin = { id: 'first', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
const prepJoin = { id: 'prep', chapter: 'Bench', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert*' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
const one = (ps: Part[]) => design(ps, [{ params: { variant: 'all' }, parts: ps.map(p => p.id) }]);
type NRow = { key: string; continues?: boolean; focus?: string[] };
const narrated = (ps: Part[], joins: Json[], steps: Json) => {
  const compiled = compileGraph(buildModel(one(ps), graphOf(joins, steps)));
  return { compiled, rows: (compiled.doc as unknown as { seq: { steps: NRow[] } }).seq.steps };
};

test('a continuation folds every row of the join into the step before it: its other classes and its copies too', () => {
  const copies = narrated(narrationParts, [firstJoin, prepJoin], { first: { title: 'Place the pin' }, prep: { title: 'Install the insert', copies: 'Prepare the other corner', continues: 'first' } });
  assert.deepEqual(copies.compiled.errors, []);
  assert.deepEqual(copies.rows.map(r => [r.key, r.continues ?? false]), [['js_first', false], ['js_prep', true], ['js_prep_copies', true]]);
  const classes = structuredClone(narrationParts);
  must(classes.find(p => p.id === 'insert1'), 'insert1').name = 'insertAlt';
  must(classes.find(p => p.id === 'insert1'), 'insert1').size = [5, 4, 2];
  const two = narrated(classes, [firstJoin, prepJoin], { first: { title: 'Place the pin' }, prep: { title: 'Install the insert', classes: ['Fit the other insert'], continues: 'first' } });
  assert.deepEqual(two.compiled.errors, [], 'its second class follows its first, not a join of its own');
  assert.deepEqual(two.rows.map(r => r.continues ?? false), [false, true, true]);
});

test('an authored focus is the join\'s first head\'s only: another identity class carries it on, the copies frame what they show', () => {
  const classes = structuredClone(narrationParts);
  must(classes.find(p => p.id === 'insert1'), 'insert1').name = 'insertAlt';
  must(classes.find(p => p.id === 'insert1'), 'insert1').size = [5, 4, 2];
  const focus = { focus: [{ part: { occ: ['insert0'] } }] };
  const two = narrated(classes, [prepJoin], { prep: { title: 'Install the insert', classes: ['Fit the other insert'], camera: focus } });
  assert.deepEqual(two.rows.map(r => r.focus), [['occ|insert0'], undefined], 'the other class writes no aim: it carries on the one before it');
  const copies = narrated(narrationParts, [prepJoin], { prep: { title: 'Install the insert', copies: 'Prepare the other corner', camera: focus } });
  assert.notDeepEqual(copies.rows[1]?.focus, ['occ|insert0'], 'the copies step frames what it shows');
});

test('one identity class can carry its own reasoned camera, by class<k>:<n>: the other class keeps the join camera', async () => {
  const classes = structuredClone(narrationParts);
  must(classes.find(p => p.id === 'insert1'), 'insert1').name = 'insertAlt';
  must(classes.find(p => p.id === 'insert1'), 'insert1').size = [5, 4, 2];
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const view = must(groundViews('BOTTOM')[3], 'a standing view');
  const prep = (camera?: Json): Json => ({ prep: { title: 'Install the insert', classes: ['Fit the other insert'], ...(camera ? { camera } : {}) } });
  const own = narrated(classes, [prepJoin], prep({ heads: { 'class2:0': { view, reason: 'The other insert seats in a pocket facing the other way' } } }));
  assert.deepEqual(own.compiled.errors, []);
  assert.deepEqual(own.compiled.cameraSlots.filter(s => s.join === 'prep').map(s => s.authored), [false, true], 'only the second class takes its view');
  // Without it, neither class has a camera of its own.
  assert.deepEqual(narrated(classes, [prepJoin], prep()).compiled.cameraSlots.filter(s => s.join === 'prep').map(s => s.authored), [false, false]);
  // A class it does not display is an author's slip; the join's first step is its camera itself; a copies step keeps the view before it.
  const unknown = narrated(classes, [prepJoin], prep({ heads: { 'class3:0': { view, reason: 'A class it does not have' } } }));
  assert.ok(unknown.compiled.errors.some(e => e.code === 'CAMERA_HEAD_UNKNOWN' && e.message.includes('class2:0')), JSON.stringify(unknown.compiled.errors).slice(0, 300));
  const problems: Problem[] = [];
  normalizeCamera({ heads: { 'class1:0': { view, reason: 'r' } } }, 'prep', problems);
  normalizeCamera({ heads: { copies: { view, reason: 'r' } } }, 'prep', problems);
  assert.equal(problems.length, 2, JSON.stringify(problems));
});

test('head n of one identity class takes its own camera before head n of every class, and reads a shared value', async () => {
  // Each corner gets its insert, then its cap: every class shows a later head 1, the cap.
  const capped: Part[] = [...structuredClone(narrationParts), box('cap0', 'cap', 100, 12, [6, 6, 1]), box('cap1', 'cap', 200, 12, [6, 6, 1])];
  must(capped.find(p => p.id === 'insert1'), 'insert1').name = 'insertAlt';
  must(capped.find(p => p.id === 'insert1'), 'insert1').size = [5, 4, 2];
  const join = { ...prepJoin, inputs: [...prepJoin.inputs, { part: { name: 'cap' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] };
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const [view, other] = [must(groundViews('BOTTOM')[3], 'a standing view'), must(groundViews('BOTTOM')[5], 'another standing view')];
  const graphWith = (heads: Json): Graph => graphOf([join], { prep: { title: 'Install the insert', heads: ['Cap the insert'], classes: ['Fit the other insert'], camera: { heads } } });
  type Row = { key: string; views?: Record<string, { r: number[] }> };
  const capViews = (compiled: ReturnType<typeof compileGraph>): string[] => {
    const rows = (compiled.doc as unknown as { seq: { steps: Row[] } }).seq.steps;
    return compiled.cameraSlots.filter(sl => sl.join === 'prep').filter((_, i) => i % 2 === 1).map(sl => JSON.stringify(rows.find(r => r.key === sl.key)?.views?.['0']?.r));
  };
  const both = compileGraph(buildModel(one(capped), graphWith({ 1: { view, reason: 'The cap seats on top' } })));
  assert.deepEqual(both.errors, []);
  assert.deepEqual(both.cameraSlots.filter(sl => sl.join === 'prep').map(sl => sl.authored), [false, true, false, true], 'head 1 of each class takes the numbered camera');
  const [first, second] = capViews(both);
  assert.equal(first, second, 'one view for the cap of every class');
  const own = compileGraph(buildModel(one(capped), graphWith({ 1: { view, reason: 'The cap seats on top' }, 'class2:1': { view: other, reason: 'The other cap faces the other way' } })));
  assert.deepEqual(own.errors, []);
  const [firstOwn, secondOwn] = capViews(own);
  assert.equal(firstOwn, first, 'the first class keeps the numbered camera');
  assert.notEqual(secondOwn, first, 'the second class takes its own');
  // A family compiled alone after the complete guide named its heads (the size producer) is not refused one it does not display.
  const absent = buildModel(one(capped), graphWith({ 'class3:1': { view, reason: 'A class another family shows' } }));
  assert.ok(compileGraph(absent).errors.some(e => e.code === 'CAMERA_HEAD_UNKNOWN'));
  assert.ok(!compileGraph(absent, { familyAlone: true }).errors.some(e => e.code === 'CAMERA_HEAD_UNKNOWN'));
  // A class head reading a shared value takes its why, and the uses read names its field.
  const shared = graphWith({ 'class2:1': { zoom: { var: 'cap.zoom' } } });
  shared.vars = { 'cap.zoom': { type: 'zoom', value: 0.5, why: 'Cap close-ups share one scale' } };
  const model = buildModel(one(capped), shared);
  assert.deepEqual(compileGraph(model).errors, []);
  const { usesOf } = await import('../../server/joins/uses.ts');
  assert.ok(JSON.stringify(usesOf(model, shared, { var: 'cap.zoom' })).includes('camera.heads.class2:1.zoom'), JSON.stringify(usesOf(model, shared, { var: 'cap.zoom' })).slice(0, 300));
});

test('a continued join is no cover, chapter or camera.cover alike', async () => {
  const { presentationProblems } = await import('../../server/joins/views.ts');
  const second = { id: 'second', chapter: 'Bench', base: { result: 'first' }, inputs: [{ part: { occ: ['corner0'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const graph = graphOf([firstJoin, second], { first: { title: 'Place the pin' }, second: { title: 'Place the corner', continues: 'first', camera: { cover: { view: 'FRONT+TOP', focus: [] } } } });
  assert.ok(presentationProblems(graph).some(p => p.code === 'NARRATION_CONTINUATION_INVALID' && p.join === 'second'));
});

test('a continued step plays only where the row just before it plays, a physical leg of the step before included', () => {
  const ps = [box('plate', 'plate'), box('pinP', 'pinP', 0, 6, [4, 4, 2]), box('pinE', 'pinE', 4, 6, [4, 4, 2]), box('tail', 'tail', -4, 6, [4, 4, 2]),
    box('leadBase', 'leadBase', -100), box('leadPin', 'leadPin', -100, 6, [4, 4, 2])];
  const project = design(ps, [{ params: { mount: 'P' }, parts: ['plate', 'pinP', 'leadBase', 'leadPin'] }, { params: { mount: 'E' }, parts: ['plate', 'pinE', 'tail', 'leadBase', 'leadPin'] }]);
  // A first step every configuration plays. Then in E the pin comes in straight, in P on a three-leg path: each input
  // has its own rows in every configuration, so the step's last rows, the path's legs, play only in P, the tail only in E.
  const graph = graphOf([
    { id: 'lead', chapter: 'Bench', base: { part: { occ: ['leadBase'] } }, inputs: [{ part: { occ: ['leadPin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'start', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pinE'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }, { part: { occ: ['pinP'] }, how: { kind: 'path', via: [[5, 0, 10], [5, 0, 5], [0, 0, 5]] } }] },
    { id: 'finish', chapter: 'Bench', base: { result: 'start' }, inputs: [{ part: { occ: ['tail'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { lead: { title: 'Fit the starter pin' }, start: { title: 'Place the pin', heads: ['Place the other pin'] }, finish: { title: 'Fit the tail', continues: 'start' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.errors.map(e => [e.code, e.join]), [['NARRATION_PREVIOUS_NOT_ADMITTED', 'finish']], JSON.stringify(compiled.errors));
});

test('a continued join plays only where the row before it plays, every identity class of it included', () => {
  // The first class and the pin play only in P, the other class only in E: E would show a continued step whose row before is absent.
  const ps = [...narrationParts.filter(p => p.id !== 'insert1'), box('insert1', 'insertAlt', 200, 6, [5, 4, 2]), box('leadBase', 'leadBase', -100), box('leadPin', 'leadPin', -100, 6, [4, 4, 2])];
  const lead = { id: 'lead', chapter: 'Bench', base: { part: { occ: ['leadBase'] } }, inputs: [{ part: { occ: ['leadPin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const project = design(ps, [{ params: { mount: 'P' }, parts: ['plate', 'pin', 'corner0', 'insert0', 'leadBase', 'leadPin'] }, { params: { mount: 'E' }, parts: ['plate', 'corner0', 'corner1', 'insert1', 'leadBase', 'leadPin'] }]);
  const graph = graphOf([lead, firstJoin, prepJoin], { lead: { title: 'Fit the starter pin' }, first: { title: 'Place the pin' }, prep: { title: 'Fit the insert', classes: ['Fit the other insert'], continues: 'first' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.ok(compiled.errors.some(e => e.code === 'NARRATION_PREVIOUS_NOT_ADMITTED' && e.join === 'prep' && e.sample === 'E'), JSON.stringify(compiled.errors));
});

test('a copies step plays wherever the Builder renders its copies, installed in place as on the bench', () => {
  // P prepares two identical corners, E one. Copies show as render-only copies in place too, and the Builder renders
  // the pattern wherever its source corner is: the copies row plays in E as well, and the nut step's row before it.
  const ps = [0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), box(`insert${i}`, 'insert', 100 + i * 100, 6, [4, 4, 2]), box(`nut${i}`, 'nut', 100 + i * 100, 8, [3, 3, 2])]);
  const project = design(ps, [{ params: { mount: 'P' }, parts: ps.map(p => p.id) }, { params: { mount: 'E' }, parts: ['corner0', 'insert0', 'nut0'] }]);
  const nuts = { id: 'nuts', chapter: 'Bench', base: { result: 'prep' }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const graph = graphOf([prepJoin, nuts], { prep: { title: 'Fit the insert', copies: 'Prepare the other corner' }, nuts: { title: 'Fit the nut', copies: 'Finish the other corner', continues: 'prep' } });
  const compiled = compileGraph(buildModel(project, graph));
  // The corner's copies are shown once its work in the chapter is done, after the nut, and that row plays wherever
  // the Builder renders the pattern: in E as well.
  assert.deepEqual(compiled.steps.find(s => s.key === 'js_nuts_copies')?.samples, ['P', 'E'], 'the copies row plays where the Builder renders it');
  assert.equal(compiled.steps.find(s => s.key === 'js_prep_copies'), undefined, 'no copies row between the steps of one unit');
  assert.ok(!compiled.errors.some(e => e.code === 'NARRATION_PREVIOUS_NOT_ADMITTED'), JSON.stringify(compiled.errors));
});

test('a bench copies row plays wherever the Builder renders its copies, a configuration with one corner included', () => {
  // P prepares two corners, E one; installing them later makes the preparation bench work with render-only copies.
  // The Builder renders the copy pattern wherever its source corner is, so the copies row plays in E too.
  const ps = [...[0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), box(`insert${i}`, 'insert', 100 + i * 100, 6, [4, 4, 2]), box(`nut${i}`, 'nut', 100 + i * 100, 8, [3, 3, 2])]), box('frame', 'frame', 150, -20, [300, 40, 20])];
  const project = design(ps, [{ params: { mount: 'P' }, parts: ps.map(p => p.id) }, { params: { mount: 'E' }, parts: ['corner0', 'insert0', 'nut0', 'frame'] }]);
  const nuts = { id: 'nuts', chapter: 'Bench', base: { result: 'prep' }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const install = { id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'nuts', how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const graph = graphOf([prepJoin, nuts, install], { prep: { title: 'Fit the insert', copies: 'Prepare the other corner' }, nuts: { title: 'Fit the nut', copies: 'Finish the other corner', continues: 'prep' }, install: { title: 'Install the corner', heads: ['Install the other corner'], copies: 'Install the other corner' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.steps.find(s => s.key === 'js_nuts_copies')?.samples, ['P', 'E']);
  assert.ok(!compiled.errors.some(e => e.code === 'NARRATION_PREVIOUS_NOT_ADMITTED'), JSON.stringify(compiled.errors));
});

test('a zero-motion bench copies row retains its held pose and configuration admission', () => {
  const ps = [...[0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), box(`insert${i}`, 'insert', 100 + i * 100, 6, [4, 4, 2])]), box('frame', 'frame', 150, -20, [300, 40, 20])];
  const project = design(ps, [{ params: { mount: 'P' }, parts: ps.map(p => p.id) }, { params: { mount: 'E' }, parts: ['corner0', 'insert0', 'frame'] }]);
  const prep = { ...prepJoin, workingFrame: { axis: '+x', angle: 90, pivot: { part: { name: 'corner' }, at: [0.5, 0.5, 0.5] } } };
  const install = { id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] };
  const model = buildModel(project, graphOf([prep, install], { prep: { title: 'Fit the insert', copies: 'Prepare the other corner' }, install: { title: 'Install the corner', heads: ['Install the other corner'], copies: 'Install the other corner' } }));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.steps.find(s => s.key === 'js_prep_copies')?.samples, ['P', 'E'], 'a rendered source pattern still admits the one-corner configuration');
  const holds = tracksOf(compiled.doc as unknown as Doc, 'js_prep_copies');
  assert.ok(holds.length > 0, 'the zero-motion copies row carries the working pose');
  assert.ok(holds.every(track => JSON.stringify(track.from) === JSON.stringify(track.to)), 'the copies lesson adds no physical movement');
  const sequence = compiled.doc['seq'] as TimelineSequence;
  const taught = sequence.steps.findIndex(step => step.key === 'js_prep');
  const copies = sequence.steps.findIndex(step => step.key === 'js_prep_copies');
  const finish = sampleTimelineState(sequence, taught, 500);
  for (const time of [0, 500]) {
    const state = sampleTimelineState(sequence, copies, time);
    for (const key of ['occ|corner0', 'occ|insert0']) {
      assert.ok(state.rotation[key], 'the whole taught carrier keeps its rotation while its copies are shown');
      assert.deepEqual(state.rotation[key], finish.rotation[key]);
      assert.deepEqual(state.pose[key], finish.pose[key]);
    }
  }
});

test('copies at their seats play wherever their source is, as the Builder admits the pattern', () => {
  // P fits two screws into the body's receivers, E one. Installing the body later makes the second screw a copy at its
  // seat. The Builder counts every configuration holding the source among the pattern's members, so the row plays in E.
  const ps: Part[] = [box('body', 'body', 50, 0, [200, 40, 4]), box('insert0', 'screw', 0, 9, [3, 3, 6]), box('insert1', 'screw', 100, 9, [3, 3, 6]), box('frame', 'frame', 50, -30, [250, 20, 10]),
    box('nut', 'tail', 50, 10, [3, 3, 2]), box('receiver0', 'receiver', 0, 4, [8, 8, 4]), box('receiver1', 'receiver', 100, 4, [8, 8, 4])];
  // Q is P again: the second screw's destination is in two configurations, and the Builder still admits E.
  const project = design(ps, [{ params: { mount: 'P' }, parts: ps.map(p => p.id) }, { params: { mount: 'Q' }, parts: ps.map(p => p.id) }, { params: { mount: 'E' }, parts: ps.map(p => p.id).filter(p => !['insert1', 'receiver1'].includes(p)) }]);
  const graph = graphOf([
    { id: 'receive', chapter: 'Bench', base: { part: { occ: ['body'] } }, inputs: [{ part: { name: 'receiver' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 }, together: true }] },
    { id: 'prep', chapter: 'Bench', base: { result: 'receive' }, inputs: [{ part: { name: 'screw' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'nuts', chapter: 'Bench', base: { result: 'prep' }, inputs: [{ part: { occ: ['nut'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'nuts', how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { receive: { title: 'Place the receivers' }, prep: { title: 'Fit the screw', copies: 'Fit the other screw' }, nuts: { title: 'Fit the tail', continues: 'prep' }, install: { title: 'Install the body' } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.steps.find(s => s.key === 'js_prep_copies')?.samples, ['P', 'Q', 'E']);
  assert.ok(!compiled.errors.some(e => e.code === 'NARRATION_PREVIOUS_NOT_ADMITTED'), JSON.stringify(compiled.errors));
});

interface CopyStage { initial: { visible: string[] }; segments: { stepKey: string; bridgeBefore?: { visibility?: { reveal?: string[] } }; visibility?: { reveal?: string[] } }[]; narrationDuplicates?: { id: string; standsFor?: string[] }[] }
const copyStages = (doc: unknown): CopyStage[] => Object.values((doc as { seq: { stageTimelines: Record<string, CopyStage> } }).seq.stageTimelines);
/** The document without these tokens anywhere a stage shows or reveals them. */
const unshown = (doc: unknown, tokens: readonly string[]): unknown => {
  const out = structuredClone(doc), drop = (list?: string[]): string[] => (list ?? []).filter(t => !tokens.includes(t));
  for (const stage of copyStages(out)) {
    stage.initial.visible = drop(stage.initial.visible);
    for (const segment of stage.segments) {
      if (segment.bridgeBefore?.visibility) segment.bridgeBefore.visibility.reveal = drop(segment.bridgeBefore.visibility.reveal);
      if (segment.visibility) segment.visibility.reveal = drop(segment.visibility.reveal);
    }
  }
  return out;
};
const introductionsMissing = (doc: unknown, model: GraphModel): string[] => checkVisibility(gateContext(doc, model.graph, { model })).filter(f => f.code === 'INTRODUCTION_MISSING').map(f => String(f.part)).sort();

test('a copy shown done at a terminal result introduces the real parts it stands for there, and nothing else does', () => {
  // Two identical lead-screw stacks prepared and never installed in this guide: the second is only ever shown done as
  // a render-only copy of the first, its real parts never where they lie.
  const ps: Part[] = [0, 1].flatMap(i => [box(`shaft${i}`, 'shaft', i * 100, 0, [8, 8, 60]), box(`spacer${i}`, 'spacer', i * 100, -35, [12, 12, 10]), box(`pulley${i}`, 'pulley', i * 100, -45, [16, 16, 10])]);
  const project = design(ps, [{ params: { stacks: 'two' }, parts: ps.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'spacers', chapter: 'Prepare the stacks', base: { part: { name: 'shaft' } }, inputs: [{ part: { name: 'spacer' }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 } }] },
    { id: 'pulleys', chapter: 'Prepare the stacks', base: { result: 'spacers' }, inputs: [{ part: { name: 'pulley' }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 } }] },
  ], { spacers: { title: 'Fit the spacer', copies: 'Fit the other spacer' }, pulleys: { title: 'Fit the pulley', copies: 'Prepare the other stack' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const twin = ['occ|pulley1', 'occ|shaft1', 'occ|spacer1'];
  const patterns = copyStages(compiled.doc).flatMap(s => s.narrationDuplicates ?? []);
  assert.deepEqual(patterns.map(p => [...(p.standsFor ?? [])].sort()), [twin], 'one render-only copy stands for the whole second stack');
  const shownRaw = new Set(gateContext(compiled.doc, graph, { model }).records.flatMap(r => r.finish.visible));
  assert.ok(twin.every(t => !shownRaw.has(t)), 'the second stack is never shown where it lies');
  assert.deepEqual(introductionsMissing(compiled.doc, model), [], 'the shown copy introduces the parts it stands for');
  // A copy never shown introduces nothing.
  assert.deepEqual(introductionsMissing(unshown(compiled.doc, patterns.map(p => `tmpdup|${p.id}`)), model), twin);
  // A shown copy introduces only what it stands for.
  const narrow = structuredClone(compiled.doc);
  for (const p of copyStages(narrow).flatMap(s => s.narrationDuplicates ?? [])) p.standsFor = (p.standsFor ?? []).filter(t => t !== 'occ|pulley1');
  assert.deepEqual(introductionsMissing(narrow, model), ['occ|pulley1']);
  // Without a copy at all, nothing stands for them.
  const none = unshown(compiled.doc, patterns.map(p => `tmpdup|${p.id}`));
  for (const s of copyStages(none)) delete s.narrationDuplicates;
  assert.deepEqual(introductionsMissing(none, model), twin);
  // The document's word is not enough: the graph's own witness must stand the copy for those parts, at a step the
  // configuration plays.
  const sm = must(model.samples[0], 'sample'), state = must(sm.states.get('js_pulleys_copies'), 'copies step');
  const represented = must(state.represented, 'the copies step represents the second stack');
  state.represented = [];
  assert.deepEqual(introductionsMissing(compiled.doc, model), twin, 'no native witness, no introduction');
  state.represented = represented;
  state.active = false;
  assert.deepEqual(introductionsMissing(compiled.doc, model), twin, 'a step the configuration does not play introduces nothing');
  state.active = true;
  assert.deepEqual(introductionsMissing(compiled.doc, model), []);
});

test('each shown copy introduces only what its own copy stands for in its own stage, never another copy\'s parts', async () => {
  // Four stacks in two kinds, each taught once: the copies step shows one render-only copy per kind.
  const ps: Part[] = [...[0, 1, 2, 3].flatMap(i => [box(`shaft${i}`, i < 2 ? 'shaft' : 'longshaft', i * 100, 0, i < 2 ? [8, 8, 60] : [8, 8, 80]), box(`spacer${i}`, 'spacer', i * 100, -35, [12, 12, 10])]),
    box('clampbody', 'clamp', 500, 0, [20, 20, 10]), box('clampscrew', 'screw', 500, 8, [3, 3, 6])];
  const project = design(ps, [{ params: { stacks: 'four' }, parts: ps.map(p => p.id) }]);
  // The clamp's chapter comes first: no later step shows the stacks where they lie.
  const graph = graphOf([
    { id: 'clamp', chapter: 'Prepare the clamp', base: { part: { occ: ['clampbody'] } }, inputs: [{ part: { occ: ['clampscrew'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'spacers', chapter: 'Prepare the stacks', base: { part: { occ: ['shaft0', 'shaft1', 'shaft2', 'shaft3'] } }, inputs: [{ part: { occ: ['spacer0', 'spacer1', 'spacer2', 'spacer3'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 } }] },
  ], { spacers: { title: 'Fit the spacer', classes: ['Fit the spacer on the long shaft'], copies: 'Fit the other spacers' }, clamp: { title: 'Fit the clamp screw' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const patterns = copyStages(compiled.doc).flatMap(s => s.narrationDuplicates ?? []);
  assert.deepEqual(patterns.map(p => [p.id, [...(p.standsFor ?? [])].sort()]), [['rep_spacers_1', ['occ|shaft1', 'occ|spacer1']], ['rep_spacers_2', ['occ|shaft3', 'occ|spacer3']]], 'one copy per kind');
  assert.deepEqual(introductionsMissing(compiled.doc, model), []);
  assert.deepEqual(introductionsMissing(unshown(compiled.doc, ['tmpdup|rep_spacers_2']), model), ['occ|shaft3', 'occ|spacer3'], 'the hidden copy introduces nothing');
  const { sequenceDocProblems } = await import('../../server/sequence/validate.ts');
  // The first copy claims the second copy's parts, the second copy is gone: a valid document, but the copy shown
  // renders only the first kind, and nothing natively stands it for the second.
  const claimed = unshown(compiled.doc, ['tmpdup|rep_spacers_2']);
  for (const stage of copyStages(claimed)) {
    if (!stage.narrationDuplicates) continue;
    stage.narrationDuplicates = stage.narrationDuplicates.filter(p => p.id !== 'rep_spacers_2');
    for (const p of stage.narrationDuplicates) p.standsFor = [...(p.standsFor ?? []), 'occ|shaft3', 'occ|spacer3'];
  }
  assert.deepEqual(sequenceDocProblems(claimed), [], 'the Builder admits the claim');
  assert.deepEqual(introductionsMissing(claimed, model), ['occ|shaft3', 'occ|spacer3'], 'a copy introduces only what it natively stands for');
  // Both copies declared in another stage, still shown where the stacks are prepared: they are no copies of this stage.
  const foreign = structuredClone(compiled.doc) as { seq: { stageOrder: string[]; stageTimelines: Record<string, CopyStage> } };
  const [clamp, stacks] = foreign.seq.stageOrder.map(id => must(foreign.seq.stageTimelines[id], id));
  assert.ok(clamp && stacks && stacks.narrationDuplicates?.length, 'two stages, the copies in the second');
  clamp.narrationDuplicates = stacks.narrationDuplicates;
  delete stacks.narrationDuplicates;
  assert.deepEqual(introductionsMissing(foreign, model), ['occ|shaft1', 'occ|shaft3', 'occ|spacer1', 'occ|spacer3']);
});

test('a copy a later step takes back as real parts stands for none of them: the takeover shows them', () => {
  const parts: Part[] = [box('r1', 'rail', 0, 0, [100, 10, 6]), box('c1', 'carriage', 0, 7, [20, 14, 8]),
    box('r2', 'rail', 300, 0, [100, 10, 6]), box('c2', 'carriage', 300, 7, [20, 14, 8])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'rail', chapter: 'Build', base: { part: { name: 'rail' } }, inputs: [{ part: { name: 'carriage' }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
    { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['c2'] }], returns: false, motion: { kind: 'translate', dir: '+x', distance: 30 } },
  ], { rail: { title: 'Fit the carriage', copies: 'Fit the other carriage' }, slide: { title: 'Slide the carriage' } }));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const finish = must(gateContext(compiled.doc, model.graph, { model }).records.find(r => r.segment.stepKey === 'js_slide'), 'takeover').finish;
  assert.ok(finish.visible.includes('occ|r2') && finish.visible.includes('occ|c2'), 'the takeover shows the real second unit');
  assert.deepEqual(introductionsMissing(compiled.doc, model), []);
  // Claiming the taken parts for the copy, with the takeover no longer showing them, introduces nothing.
  const claimed = unshown(compiled.doc, ['occ|r2', 'occ|c2']);
  for (const p of copyStages(claimed).flatMap(s => s.narrationDuplicates ?? [])) p.standsFor = ['occ|c2', 'occ|r2'];
  assert.ok(copyStages(claimed).some(s => s.narrationDuplicates?.length), 'a copy pattern to claim them with');
  assert.ok(gateContext(claimed, model.graph, { model }).records.every(r => !r.finish.visible.includes('occ|r2') && !r.finish.visible.includes('occ|c2')));
  assert.deepEqual(introductionsMissing(claimed, model), ['occ|c2', 'occ|r2']);
});

test('concurrent trains are swept as the Builder plays them: a screw on its screw profile, a placement eased', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  // A screw seated at the origin coming in along x and a cube coming in along y: at a quarter of the step the screw is
  // half way in (its profile) and the cube a sixth of the way (eased), both at [-10, 0, 0]. Linear progress would miss it.
  const project = design([
    { id: 'base', name: 'base', at: [0, 0, -50], size: [2, 2, 2] },
    { id: 'a', name: 'screw', at: [0, 0, 0], size: [0.2, 0.2, 0.2], head: [-1, 0, 0] },
    { id: 'b', name: 'cube', at: [-10, 16.875, 0], size: [0.2, 0.2, 0.2] },
  ], [{ params: { size: 'one' }, parts: ['base', 'a', 'b'] }]);
  const graph = graphOf([{ id: 'cross', base: { part: { occ: ['base'] } }, inputs: [
    { part: { occ: ['a'] }, how: { kind: 'screw', distance: 20 } },
    { part: { occ: ['b'] }, how: { kind: 'place', dir: [0, -1, 0], distance: 20 } },
  ] }], { cross: { title: 'Place the pieces', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const ops = must(model.samples[0]?.operations.get('cross'), 'ops');
  const probe = boxProbe(project);
  const relative = ops.flatMap(op => testing.piecesOf(op)).filter(p => presentOf(p.op).length === 1);
  assert.equal(relative.length, 1);
  const piece = must(relative[0], 'relative piece');
  const answer = await testing.sweepWith({ movers: piece.movers, present: presentOf(piece.op), displaced: new Map(displacedOf(piece.op)), phases: piece.phases, hinge: null,
    box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, probe);
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
});

test('a coupled turn is swept as the Builder plays it: one clock for offset and angle', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  const { checkPhases } = await import('../../server/joins/operations.ts');
  // A rod turning a quarter turn about its end while it comes down 20 mm: at a quarter of the step it has turned
  // 22.5 degrees from its start and come down 5 mm, through a stop on that coupled path.
  const theta = 67.5 * Math.PI / 180;
  const project = design([
    { id: 'stop', name: 'stop', at: [49.9 * Math.cos(theta), 49.9 * Math.sin(theta), 15], size: [0.2, 0.2, 0.2] },
    { id: 'rod', name: 'rod', at: [25, 0, 0], size: [50, 0.2, 0.2] },
  ], [{ params: { size: 'one' }, parts: ['stop', 'rod'] }]);
  const graph = graphOf([{ id: 'cross', base: { part: { occ: ['stop'] } }, inputs: [{ part: { occ: ['rod'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20, rock: { axis: '+z', angle: 90, pivot: { part: { occ: ['rod'] }, at: [0, 0.5, 0.5] }, coupled: true } } }] }], { cross: { title: 'Place the rod' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const op = must(model.samples[0]?.operations.get('cross')?.[0], 'op');
  const placed = (id: string, poses: Map<string, { offset: Vec3; angle: number }>) => testing.poseBox(must(project.occ.get(id), id).box, id === 'rod' ? op.hinge : null, poses.get(id) ?? { offset: [0, 0, 0], angle: 0 });
  const probe = { measure: async (poses: Map<string, { offset: Vec3; angle: number }>, pairs: [string, string][]) => new Map(pairs.map(([a, b]) => {
    const x = placed(a, poses), y = placed(b, poses);
    return [`${a}|${b}`, Math.hypot(...[0, 1, 2].map(i => Math.max(0, numAt(y.min, i) - numAt(x.max, i), numAt(x.min, i) - numAt(y.max, i))))];
  })) };
  const answer = await testing.sweepWith({ movers: op.movers, present: presentOf(op), displaced: new Map(displacedOf(op)), hinge: op.hinge, phases: checkPhases(op),
    box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, probe);
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
});

test('held fasteners stand off along their axes as installed: a turned unit in a turned frame, driven home from there', () => {
  const sideways: Part[] = parts.map(p => p.id === 'screw2' ? { ...p, at: [25, 0, 0], size: [20, 3, 3], head: [1, 0, 0] } : p);
  const project = design(sideways, [mounts[1] as typeof mounts[number]]);
  const graph = graphOf([
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, workingFrame: { axis: '+y', angle: 90, pivot: { part: { occ: ['duct'] }, at: [0.5, 0.5, 0.5] } }, inputs: [
      { part: { occ: ['fan'] }, how: { kind: 'place', dir: '+z', distance: 30 } },
      { part: { occ: ['screw1'] }, how: { kind: 'place', dir: '-z', distance: 40 }, held: true },
      { part: { occ: ['screw2'] }, how: { kind: 'place', dir: '+x', distance: 40 }, held: true },
    ] },
    { id: 'frame', verb: 'given', parts: [{ occ: ['frame'] }] },
    { id: 'turnframe', verb: 'actuate', base: { result: 'frame' }, motion: { kind: 'turn', axis: '+y', angle: 90, pivot: { part: { occ: ['frame'] }, at: [0.5, 0.5, 0.5] } } },
    { id: 'mount', chapter: 'Mount', base: { result: 'turnframe' }, inputs: [{ result: 'heater', how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Mount', base: { result: 'mount' }, parts: [{ occ: ['screw1', 'screw2'] }], distance: 2.5 },
  ], { heater: { title: 'Build the heater', heads: ['Insert screw one', 'Insert screw two'] }, turnframe: { title: 'Turn the frame' }, mount: { title: 'Place the heater' }, tighten: { title: 'Tighten the screws' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  const endOf = (join: string, p: string): Vec3 => must(sm.operations.get(join)?.find(op => op.movers.includes(p)), `${join} ${p}`).end.offset;
  const startOf = (join: string, p: string): Vec3 => must(sm.operations.get(join)?.find(op => op.movers.includes(p)), `${join} ${p}`).start.offset;
  for (const p of ['screw1', 'screw2']) {
    const a = endOf('mount', p), b = startOf('tighten', p);
    assert.ok(a.every((v, i) => Math.abs(v - numAt(b, i)) < 1e-9), `${p} is driven home from where it stood: ${JSON.stringify(a)} then ${JSON.stringify(b)}`);
    assert.ok(Math.abs(Math.hypot(...a) - 2.5) < 1e-9);
  }
});

test('a smart object is declared by its descriptor, a state join puts it in a state, and the stage carries its record', () => {
  // The fixture project's descriptors, read the way the Builder's drivers read them: a belt in the extrusion mount only.
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { manuals: { manifest: 'variants/projects/manuals/manifest.json', smartObjects: 'variants/projects/manuals/smart_objects.json' } } }));
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'manuals', 'smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: {
    'test/belt-v1': { kind: 'belt', model: 'test', buildCells: { mount: { E: 'need' } }, states: { start: {}, wrapped: {}, tight: {} } },
  } }));
  const project = design(parts, mounts);
  const graph = graphOf([
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Assemble' },
    { id: 'wrap', verb: 'state', sets: { belt: 'wrapped' }, chapter: 'Assemble' },
    { id: 'tighten', verb: 'state', sets: { belt: 'tight' }, chapter: 'Assemble' },
  ], { fan: { title: 'Place the fan' }, wrap: { title: 'Wrap the belt' }, tighten: { title: 'Tighten the belt' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as { seq: { steps: { key: string; focus?: string[] }[]; stageTimelines: Record<string, { initial: { visible: string[] }; smartObjects?: unknown[]; segments: { stepKey: string; bridgeBefore: { visibility: { reveal: string[] } } }[] }> } };
  const stage = must(Object.values(doc.seq.stageTimelines)[0], 'stage');
  assert.deepEqual(stage.smartObjects, [{ id: 'belt', kind: 'belt', descriptor: 'test/belt-v1', initialState: 'start', stepStates: { js_wrap: 'wrapped', js_tighten: 'tight' } }]);
  // Shown from the step that first puts it in a state, framed where a step works on it.
  assert.ok(stage.segments.find(s => s.stepKey === 'js_wrap')?.bridgeBefore.visibility.reveal.includes('belt|belt'));
  assert.equal(doc.seq.steps.find(s => s.key === 'js_wrap')?.focus, undefined, 'no aim its author did not name');
  // It exists in the extrusion mount only: its steps are shown there, never in the panel mount.
  assert.deepEqual(compiled.steps.find(s => s.key === 'js_wrap')?.samples, ['E']);
  // A state join sets a smart object the graph declares.
  const unknown = buildModel(project, graphOf([...graph.joins.filter(j => j.id !== 'belt') as unknown as Json[]], {}));
  assert.ok(unknown.problems.some(p => p.code === 'UNKNOWN_SMART'));
  const problems: Problem[] = [];
  normalizeJoin({ id: 'x', verb: 'smart', descriptor: 'test/belt-v1' }, problems);
  normalizeJoin({ id: 'y', verb: 'state', chapter: 'Assemble' }, problems);
  assert.equal(problems.filter(p => p.code === 'BAD_SHAPE').length, 2);
  // A state join may work in a unit's chain (base {result}), and an actuate may change a smart object as it moves.
  const shapes = (join: Record<string, unknown>): string[] => { const found: Problem[] = []; normalizeJoin(join, found); return found.filter(p => p.code === 'BAD_SHAPE').map(p => p.message); };
  assert.deepEqual(shapes({ id: 'on', verb: 'state', base: { result: 'fan' }, sets: { belt: 'wrapped' } }), []);
  assert.deepEqual(shapes({ id: 'clamp', verb: 'actuate', base: { result: 'fan' }, motion: { kind: 'translate', dir: '+x', distance: 2 }, sets: { belt: 'tight' } }), []);
  // A push that drives a short part home tensions what it carries (an idler pushed to tension its belt).
  assert.deepEqual(shapes({ id: 'tension', verb: 'push', base: { result: 'fan' }, parts: [{ occ: ['fan'] }], sets: { belt: 'tight' } }), []);
  assert.ok(shapes({ id: 'on', verb: 'state', base: { part: { occ: ['duct'] } }, sets: { belt: 'wrapped' } }).some(m => m.includes('base: {result')), 'a part base would start a unit nothing builds');
  assert.equal(shapes({ id: 'on', verb: 'state', base: { result: 'fan' } }).length, 1, 'a state join in a chain still names what it sets');
  assert.equal(shapes({ id: 'on', verb: 'state', base: { result: 'fan' }, parts: [{ occ: ['fan'] }], sets: { belt: 'wrapped' } }).length, 1, 'it names no parts');
  assert.equal(shapes({ id: 'clamp', verb: 'actuate', base: { result: 'fan' }, sets: { belt: 'tight' } }).length, 1, 'an actuate that sets a state still needs its motion');
  assert.equal(shapes({ id: 'clamp', verb: 'actuate', base: { result: 'fan' }, motion: { kind: 'translate', dir: '+x', distance: 2 }, sets: { belt: '' } }).length, 1);
  assert.equal(shapes({ id: 'look', verb: 'prepare', base: { result: 'fan' }, operations: [{ id: 'a', faces: [] }], sets: { belt: 'tight' } }).filter(m => m.startsWith('sets belongs')).length, 1, 'only work that moves parts, or a state join, sets a state');
});

test('a push that drives a part home puts a smart object in its state there, as the part is finished once', () => {
  // The fan goes in 5 mm short and is pushed home, tightening the belt: set loose first, finished once.
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { manuals: { manifest: 'variants/projects/manuals/manifest.json', smartObjects: 'variants/projects/manuals/smart_objects.json' } } }));
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'manuals', 'smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: {
    'test/belt-v1': { kind: 'belt', model: 'test', buildCells: { mount: { E: 'need' } }, states: { start: {}, wrapped: {}, tight: {} } },
  } }));
  const model = buildModel(design(parts, mounts), graphOf([
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 }, short: 5 }] },
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'wrapped', chapter: 'Assemble' },
    { id: 'home', verb: 'push', base: { result: 'fan' }, parts: [{ occ: ['fan'] }], sets: { belt: 'tight' }, chapter: 'Assemble' },
  ], { fan: { title: 'Place the fan' }, home: { title: 'Push the fan home' } }));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const stage = must(Object.values((compiled.doc as unknown as { seq: { stageTimelines: Record<string, { smartObjects?: unknown[] }> } }).seq.stageTimelines)[0], 'stage');
  assert.deepEqual(stage.smartObjects, [{ id: 'belt', kind: 'belt', descriptor: 'test/belt-v1', initialState: 'wrapped', stepStates: { js_home: 'tight' } }]);
  // The push declares the belt it tensions as state beside its move: the Builder admits it only where the fan is.
  const steps = (compiled.doc as unknown as { seq: { steps: { key: string; stateTargets?: string[] }[] } }).seq.steps;
  assert.deepEqual(steps.find(s => s.key === 'js_home')?.stateTargets, ['belt|belt']);
  assert.equal(steps.find(s => s.key === 'js_fan')?.stateTargets, undefined);
});

test('a screw\'s corner is swept exactly: concurrent with a placement, the relative path keeps it', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  // A screw comes in 10 mm, fast until its thread, then slowly; a cube crosses its path at the moment its profile
  // turns (a sixth of the window), which a grid of fractions would step over.
  const project = design([
    { id: 'base', name: 'base', at: [0, 0, -50], size: [2, 2, 2] },
    { id: 'a', name: 'screw', at: [0, 0, 0], size: [0.01, 0.01, 0.01], head: [-1, 0, 0] },
    { id: 'b', name: 'cube', at: [-5, 18.51851851851852, 0], size: [0.01, 0.01, 0.01] },
  ], [{ params: { size: 'one' }, parts: ['base', 'a', 'b'] }]);
  const graph = graphOf([{ id: 'cross', base: { part: { occ: ['base'] } }, inputs: [
    { part: { occ: ['a'] }, how: { kind: 'screw', distance: 10 } },
    { part: { occ: ['b'] }, how: { kind: 'place', dir: [0, -1, 0], distance: 20 } },
  ] }], { cross: { title: 'Place the pieces', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } });
  const model = buildModel(project, graph);
  const ops = must(model.samples[0]?.operations.get('cross'), 'ops');
  const piece = must(ops.flatMap(op => testing.piecesOf(op)).find(p => presentOf(p.op).length === 1), 'relative piece');
  const answer = await testing.sweepWith({ movers: piece.movers, present: presentOf(piece.op), displaced: new Map(displacedOf(piece.op)), phases: piece.phases, hinge: null,
    box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, boxProbe(project));
  assert.equal(answer.status, 'collision', JSON.stringify(answer));
});

test('turned with their unit, concurrent trains keep the order they are checked in', () => {
  const project = design([
    { id: 'base', name: 'base', at: [0, 0, -50], size: [2, 2, 2] },
    { id: 'a', name: 'a', at: [10, 0, 0], size: [2, 2, 2] }, { id: 'b', name: 'b', at: [0, 10, 0], size: [2, 2, 2] },
    { id: 'c', name: 'c', at: [50, 0, 0], size: [2, 2, 2] }, { id: 'd', name: 'd', at: [100, 100, 0], size: [2, 2, 2] },
  ], [{ params: { size: 'one' }, parts: ['base', 'a', 'b', 'c', 'd'] }]);
  const graph = graphOf([{ id: 'cross', base: { part: { occ: ['base'] } }, workingFrame: { axis: '+z', angle: 90, pivot: { part: { occ: ['base'] }, at: [0.5, 0.5, 0.5] } }, inputs: [
    { part: { occ: ['c'] }, how: { kind: 'place', dir: '-x', distance: 20 } }, { part: { occ: ['a'] }, how: { kind: 'place', dir: '-x', distance: 20 } },
    { part: { occ: ['b'] }, how: { kind: 'place', dir: '-y', distance: 20 } }, { part: { occ: ['d'] }, how: { kind: 'place', dir: '-y', distance: 20 } },
  ] }], { cross: { title: 'Place the pieces', teaching: { batches: [[0, 1], [2, 3]], concurrent: [[0, 1]] } } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.errors, []);
  // The Builder takes a bundle's sets in the order of their first tracks: c before a, b before d, as checked.
  const order = tracksOf(compiled.doc as unknown as Doc, 'js_cross').map(t => t.target);
  const first = (p: string) => order.indexOf(`occ|${p}`);
  assert.ok(first('c') < first('a') && first('b') < first('d'), JSON.stringify(order));
});

test('a magazine the Builder would feed past its seat is refused', () => {
  const project = design([
    { id: 'base', name: 'base', at: [0, 0, 0], size: [0.2, 0.2, 0.2] }, { id: 'stop', name: 'stop', at: [10, 0, -2], size: [0.2, 0.2, 0.2] },
    { id: 'a', name: 'a', at: [0, 0, 0], size: [0.2, 0.2, 0.2] }, { id: 'b', name: 'b', at: [10, 0, 0], size: [0.2, 0.2, 0.2] },
    { id: 'rail', name: 'rail', at: [5, 0, 0], size: [12, 0.4, 0.4] },
  ], [{ params: { size: 'one' }, parts: ['base', 'stop', 'a', 'b', 'rail'] }]);
  // Side by side on the rail, a 1 mm approach and a 3 mm spread: the second piece would be fed 3 mm, past its seat.
  const graph = graphOf([
    { id: 'given', verb: 'given', parts: [{ occ: ['base', 'stop', 'rail'] }], workingFrame: { axis: '+y', angle: 90, pivot: { part: { occ: ['base'] }, at: [0.5, 0.5, 0.5] } } },
    { id: 'load', base: { result: 'given' }, inputs: [{ stack: [{ occ: ['a'] }, { occ: ['b'] }], carrier: { occ: ['rail'] }, how: { kind: 'stack', dir: '+z', distance: 1, spread: 3 } }] },
  ], { load: { title: 'Load the carrier' } });
  const model = buildModel(project, graph);
  assert.ok(model.samples[0]?.problems.some(p => p.code === 'STACK_FEED_OVERSHOOT'), JSON.stringify(model.samples[0]?.problems));
});

test('a row of loose hardware loads as the magazine the shipped manuals stage it in, after the part it secures', () => {
  // Two screws into a plate, and a bracket placed before them.
  const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 20, 10]), box('bracket', 'bracket', -30, 7, [10, 10, 4]),
    { id: 's0', name: 'M3 screw', at: [0, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }, { id: 's1', name: 'M3 screw', at: [30, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const screws = [{ part: { occ: ['s0'] }, how: { kind: 'screw', distance: 10 } }, { part: { occ: ['s1'] }, how: { kind: 'screw', distance: 10 } }];
  const rowOf = (inputs: Json[], teaching: Json): Track[] => {
    const compiled = compileGraph(buildModel(project, graphOf([{ id: 'rows', base: { part: { occ: ['plate'] } }, inputs }], { rows: { title: 'Secure the plate', teaching } })));
    assert.deepEqual(compiled.errors, []);
    return ['js_rows', 'js_rows_b2'].flatMap(key => tracksOf(compiled.doc as unknown as Doc, key)).filter(t => t.channel === 'translation');
  };
  type Loaded = { magazine?: boolean; staggerMs?: number; manualOrder?: boolean; participantOrder?: string[]; screwIn?: boolean };
  const row = rowOf(screws, { batches: [[0, 1]] });
  assert.equal(row.length, 2);
  for (const t of row) {
    const b = t.behaviors as Loaded;
    assert.deepEqual([b.magazine, b.staggerMs, b.manualOrder, b.screwIn], [true, 500, true, true], JSON.stringify(b));
    assert.deepEqual(b.participantOrder, ['occ|s0', 'occ|s1'], 'its slots in the order they are checked');
  }
  assert.equal(new Set(row.map(t => t.xf)).size, 1, 'one magazine');
  // Taught without magazines, the same row plays as plain staggered moves.
  for (const t of rowOf(screws, { batches: [[0, 1]], magazine: false })) assert.equal((t.behaviors as Loaded).magazine, undefined);
  // Batched with the part they secure, the bracket is placed first and the screws then load as their magazine row,
  // in the same step.
  const mixed = rowOf([{ part: { occ: ['bracket'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }, ...screws], { batches: [[0, 1, 2]] });
  assert.equal(mixed.length, 3);
  for (const t of mixed) assert.equal((t.behaviors as Loaded | undefined)?.magazine, t.target === 'occ|bracket' ? undefined : true, t.target);
});

test('hardware is derived from the part facts: fasteners, and the nuts they go into, never the part a screw holds', async () => {
  const { hardwareOf } = await import('../../server/joins/project.ts');
  const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 20, 10]), box('nut', 'M3 nut', 0, -8, [6, 6, 3]), box('clip', 'clip', 40, 0, [4, 4, 4]),
    { id: 'screw', name: 'M3 screw', at: [0, 0, 9], size: [3, 3, 16], head: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  // A small part the screw threads into that a connection also guides is structure, not a nut.
  project.occ.set('guide', must(design([box('guide', 'guide', 20, -8, [6, 6, 3])], [{ params: { size: 'one' }, parts: ['guide'] }]).occ.get('guide'), 'guide'));
  project.connections = [
    { id: 'c', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'nut', role: 'threaded-into' }, { occId: 'plate', role: 'threaded-into' }, { occId: 'guide', role: 'threaded-into' }] },
    { id: 'g', kind: 'slide', status: 'checked', axis: null, pattern: '', members: [{ occId: 'guide', role: 'guide' }, { occId: 'plate', role: 'slider' }] },
  ];
  // A washer the screw clamps is hardware, a corner bracket larger than the screw is not.
  for (const [id, size] of [['washer', [7, 7, 1]], ['corner', [30, 30, 30]]] as const) project.occ.set(id, must(design([box(id, id, 0, 6, [...size])], [{ params: { size: 'one' }, parts: [id] }]).occ.get(id), id));
  project.connections.push({ id: 'w', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'washer', role: 'clamped' }, { occId: 'corner', role: 'clamped' }] });
  project.connectionsOf = new Map(['screw', 'nut', 'plate', 'guide', 'washer', 'corner'].map(id => [id, project.connections.filter(c => c.members.some(m => m.occId === id))]));
  assert.deepEqual([...hardwareOf(project)].sort(), ['nut', 'screw', 'washer']);
});

test('a teaching may keep loose pieces out of a magazine on its own, and reads back the same', () => {
  const problems: Problem[] = [];
  const alone = normalizeStepPresentation({ teaching: { magazine: false } }, 'rows', problems).teaching;
  assert.deepEqual(alone, { batches: [], magazine: false });
  assert.deepEqual(normalizeStepPresentation({ teaching: alone }, 'rows', problems).teaching, alone, 'its normalized form normalizes the same');
  assert.deepEqual(problems, []);
  for (const bad of [{ magazine: true }, {}, { batches: [], concurrent: [[0, 1]], magazine: false }]) {
    const refused: Problem[] = [];
    normalizeStepPresentation({ teaching: bad }, 'rows', refused);
    assert.ok(refused.some(p => p.code === 'BAD_SHAPE'), JSON.stringify(bad));
  }
});

test('a batch plays the part it secures, then its hardware as a magazine row or stack, one after another in one step', async () => {
  const { presentationProblems } = await import('../../server/joins/views.ts');
  const parts: Part[] = [
    { id: 'plate', name: 'plate', at: [0, 0, 0], size: [100, 40, 4] },
    { id: 'cover', name: 'cover', at: [0, 0, 4], size: [40, 40, 4] },
    { id: 's1', name: 'screw', at: [-10, 0, 8], size: [3, 3, 6], head: [0, 0, 1] },
    { id: 's2', name: 'screw', at: [10, 0, 8], size: [3, 3, 6], head: [0, 0, 1] },
    { id: 'washer', name: 'washer', at: [40, 0, 3], size: [8, 8, 1] },
  ];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const join = { id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [
    { part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s1', 's2'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { carrier: { occ: ['plate'] }, stack: [{ occ: ['washer'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 10 } }] };
  const plan = (teaching: Json) => {
    const model = buildModel(project, graphOf([join], { load: { title: 'Fit the cover', teaching } }));
    return { model, beats: must(must(model.samples[0], 'sample').states.get('js_load'), 'state').plan };
  };
  // Hardware is from the part facts: the screws, never the cover or the washer here.
  const { beats } = plan({ batches: [[0, 1, 2]] });
  assert.deepEqual(beats.map(b => [b.kind, b.continues, b.moves.flatMap(m => m.ops.flatMap(o => o.movers)).sort().join(',')]),
    [['line', false, 'cover'], ['line', true, 's1,s2'], ['magazine', true, 'washer']]);
  assert.ok(!presentationProblems(graphOf([join], { load: { title: 'Fit the cover', teaching: { batches: [[0, 1, 2]] } } })).some(p => p.code === 'BATCH_MIXES_MAGAZINE'));
  // One displayed step: the screws load as a magazine row after the cover, the cover is a plain move.
  const compiled = compileGraph(plan({ batches: [[0, 1, 2]] }).model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  assert.equal(doc.seq.steps.filter(s => !(s as unknown as Json)['continues']).length, 1);
  const tracks = Object.values(doc.seq.stageTimelines).flatMap(t => t.segments.flatMap(g => g.tracks));
  for (const id of ['s1', 's2']) assert.equal((tracks.find(t => t.target === `occ|${id}`)?.behaviors as { magazine?: boolean } | undefined)?.magazine, true, id);
  assert.equal((tracks.find(t => t.target === 'occ|cover')?.behaviors as { magazine?: boolean } | undefined)?.magazine, undefined);
  // Taught without magazines, the batch's line pieces are one staggered train.
  assert.deepEqual(plan({ batches: [[0, 1]], magazine: false }).beats.filter(b => b.kind === 'line').map(b => b.moves.length), [3]);
});

// A plate with a cover, two screws through it and a washer stack beside: a batch of the three.
const coverParts: Part[] = [
  { id: 'plate', name: 'plate', at: [0, 0, 0], size: [100, 40, 4] },
  { id: 'cover', name: 'cover', at: [0, 0, 4], size: [40, 40, 4] },
  { id: 'capA', name: 'cap A', at: [-40, 0, 4], size: [10, 10, 4] },
  { id: 'capB', name: 'cap B', at: [-40, 0, 4], size: [10, 10, 4] },
  { id: 's0', name: 'screw', at: [-15, 10, 8], size: [3, 3, 6], head: [0, 0, 1] },
  { id: 's1', name: 'screw', at: [-10, 0, 8], size: [3, 3, 6], head: [0, 0, 1] },
  { id: 's2', name: 'screw', at: [10, 0, 8], size: [3, 3, 6], head: [0, 0, 1] },
  { id: 'washer', name: 'washer', at: [40, 0, 3], size: [8, 8, 1] },
  { id: 'other', name: 'other', at: [-45, 15, 4], size: [6, 6, 4] },
];
const coverInputs = (cover: Json = { kind: 'place', dir: [0, 0, 1], distance: 10 }): Json[] => [
  { part: { occ: ['cover'] }, how: cover },
  { part: { occ: ['s1', 's2'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } },
  { carrier: { occ: ['plate'] }, stack: [{ occ: ['washer'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 10 } }];
const coverModel = (inputs: Json[], teaching: Json, configs = [{ params: { size: 'one' }, parts: coverParts.map(p => p.id) }]): GraphModel =>
  buildModel(design(coverParts, configs), graphOf([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs }], { load: { title: 'Fit the cover', teaching } }));
const movers = (beat: { moves: { ops: { movers: string[] }[] }[] }): string => beat.moves.flatMap(m => m.ops.flatMap(o => o.movers)).sort().join(',');

/** The cover's join after a first step every configuration plays (the washer placed on the plate), so the guide's first
 * row is one every configuration plays. */
const afterSeat = (inputs: Json[], teaching: Json, configs: { params: Record<string, string>; parts: string[] }[], heads: string[] = []): GraphModel =>
  buildModel(design(coverParts, configs.map(c => ({ ...c, parts: [...c.parts, 'washer'] }))), graphOf([
    { id: 'seat', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['washer'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'load', chapter: 'Build', base: { result: 'seat' }, inputs }], { seat: { title: 'Seat the washer' }, load: { title: 'Fit the cover', heads, teaching } }));

/** The pages a configuration of a compiled guide has, and those that start a step of their own. */
function shownIn(doc: Json, parts: readonly string[]): { admitted: string[]; displayed: string[] } {
  const { pages } = openGuide(doc['seq'], { has: hasOnly(parts) });
  return { admitted: pages.map(page => page.id), displayed: pages.filter(page => !page.follows).map(page => page.id) };
}

test('a batch a configuration omits keeps its rows, and every configuration is shown exactly the rows it plays', async () => {
  const both = [{ params: { size: 'A' }, parts: ['plate', 'capA', 'other', 's0', 'cover', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 's1', 's2'] }];
  const place = (occ: string[], distance = 10): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance } });
  const rowsOf = (doc: Doc): string[] => doc.seq.steps.map(st => [...new Set(tracksOf(doc, st.key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)))].sort().join(','));
  // A whole batch played as one plain train (two parts) that B omits: the cover and its screws stay on their own rows.
  const plain = compileGraph(afterSeat([place(['capA']), place(['other']), place(['cover']), place(['s1', 's2'], 20)], { batches: [[0, 1], [2, 3]] }, both, ['Secure the cover']));
  assert.deepEqual(plain.errors, []);
  const plainDoc = plain.doc as unknown as Doc;
  assert.deepEqual(rowsOf(plainDoc), ['washer', 'capA,other', 'cover', 's1,s2']);
  assert.deepEqual(shownIn(plain.doc, must(both[1], 'B').parts), { admitted: ['js_seat', 'js_load_b2', 'js_load_b3'], displayed: ['js_seat', 'js_load_b2'] });
  assert.deepEqual(shownIn(plain.doc, must(both[0], 'A').parts).displayed, ['js_seat', 'js_load', 'js_load_b2']);
  // Hydrated, the cover is seated once and the screws stay seated: nothing plays a configuration's part twice.
  const sequence = structuredClone(plain.doc['seq']) as TimelineSequence & { steps: { key: string }[] };
  const at = (key: string): number => sequence.steps.findIndex(st => st.key === key);
  const pose = (index: number, t: number, p: string): number[] => sampleTimelineState(sequence, index, t).pose[`occ|${p}`] ?? [0, 0, 0];
  near(pose(at('js_load_b2'), 1e6, 'cover'), [0, 0, 0], 1e-6, 'the cover seated in its row');
  near(pose(at('js_load_b3'), 0, 'cover'), [0, 0, 0], 1e-6, 'and still seated when the screws start');
  near(pose(at('js_load_b3'), 1e6, 's1'), [0, 0, 0], 1e-6, 's1 seated in its row');
  // The exact earlier omission: A's first batch a part and its screw, the cover and its screws B's only work.
  const segmented = compileGraph(afterSeat([place(['capA']), place(['s0'], 20), place(['cover']), place(['s1', 's2'], 20)], { batches: [[0, 1], [2, 3]] }, both, ['Secure the cover']));
  assert.deepEqual(segmented.errors, []);
  assert.deepEqual(rowsOf(segmented.doc as unknown as Doc), ['washer', 'capA', 's0', 'cover', 's1,s2']);
  assert.deepEqual(shownIn(segmented.doc, must(both[1], 'B').parts), { admitted: ['js_seat', 'js_load_b3', 'js_load_b4'], displayed: ['js_seat', 'js_load_b3'] });
  assert.deepEqual(shownIn(segmented.doc, must(both[0], 'A').parts).displayed, ['js_seat', 'js_load', 'js_load_b3']);
  // As the guide's first step, B would be shown the first row though it plays nothing there (the Builder shows the
  // guide's first row wherever the guide is): refused, never compiled.
  for (const inputs of [[place(['capA']), place(['other']), place(['cover']), place(['s1', 's2'], 20)], [place(['capA']), place(['s0'], 20), place(['cover']), place(['s1', 's2'], 20)]]) {
    const first = compileGraph(buildModel(design(coverParts, both), graphOf([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs }],
      { load: { title: 'Fit the cover', heads: ['Secure the cover'], teaching: { batches: [[0, 1], [2, 3]] } } })));
    assert.deepEqual(first.errors.map(e => [e.code, e.sample]), [['BATCH_ROW_ADMISSION', 'B']]);
  }
});

test('unbatched inputs a configuration omits keep their rows too, so a shared batch starts on one row in every configuration', async () => {
  // A has cap A and no other part, B the other part and no cap A: a balanced omission before and after the shared batch.
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'capA', 'cover', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 's1', 's2', 'other'] }];
  const place = (occ: string[], distance = 10): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance } });
  const rowsOf = (doc: Doc): string[] => doc.seq.steps.map(st => [...new Set(tracksOf(doc, st.key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)))].sort().join(','));
  const inputs = [place(['capA']), place(['cover']), place(['s1', 's2'], 20), place(['other'])];
  const compiled = compileGraph(afterSeat(inputs, { batches: [[1, 2]] }, configs, ['Secure the cover', 'Place the other part']));
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  assert.deepEqual(rowsOf(doc), ['washer', 'capA', 'cover', 's1,s2', 'other']);
  assert.deepEqual(shownIn(compiled.doc, must(configs[0], 'A').parts), { admitted: ['js_seat', 'js_load', 'js_load_b2', 'js_load_b3'], displayed: ['js_seat', 'js_load', 'js_load_b2'] });
  assert.deepEqual(shownIn(compiled.doc, must(configs[1], 'B').parts), { admitted: ['js_seat', 'js_load_b2', 'js_load_b3', 'js_load_b4'], displayed: ['js_seat', 'js_load_b2', 'js_load_b4'] });
  // Hydrated, an installed part stays seated at the next row's start: the cover after its row, the screws after theirs.
  const sequence = structuredClone(compiled.doc['seq']) as TimelineSequence & { steps: { key: string }[] };
  const at = (key: string): number => sequence.steps.findIndex(st => st.key === key);
  const pose = (index: number, t: number, p: string): number[] => sampleTimelineState(sequence, index, t).pose[`occ|${p}`] ?? [0, 0, 0];
  near(pose(at('js_load_b2'), 1e6, 'cover'), [0, 0, 0], 1e-6, 'the cover seated in its row');
  near(pose(at('js_load_b3'), 0, 'cover'), [0, 0, 0], 1e-6, 'installed cover must remain seated at the next row start');
  near(pose(at('js_load_b3'), 1e6, 's1'), [0, 0, 0], 1e-6, 's1 seated in its row');
  near(pose(at('js_load_b4'), 0, 's1'), [0, 0, 0], 1e-6, 'installed s1 must remain seated at the next row start');
  near(pose(at('js_load_b4'), 0, 'cover'), [0, 0, 0], 1e-6, 'and the cover too');
  // The control the review gave: every input its own batch lays out the same rows.
  const control = compileGraph(afterSeat(inputs, { batches: [[0], [1, 2], [3]] }, configs, ['Secure the cover', 'Place the other part']));
  assert.deepEqual(control.errors, []);
  assert.deepEqual(rowsOf(control.doc as unknown as Doc), ['washer', 'capA', 'cover', 's1,s2', 'other']);
  // As the guide's first step, B would be shown cap A's row, the guide's first, though it plays nothing there: refused.
  const first = compileGraph(buildModel(design(coverParts, configs), graphOf([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs }],
    { load: { title: 'Fit the cover', heads: ['Secure the cover', 'Place the other part'], teaching: { batches: [[1, 2]] } } })));
  assert.deepEqual(first.errors.map(e => [e.code, e.sample]), [['BATCH_ROW_ADMISSION', 'B']]);
});

test('a concurrent group is one run of inputs: an input between its batches is refused, never dropped or played out of order', async () => {
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'capA', 'cover', 's0', 'other', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'capA', 'cover', 's0', 'other', 's1', 's2'] }];
  const place = (occ: string[], distance = 10): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance } });
  const rowsOf = (doc: Doc): string[] => doc.seq.steps.map(st => [...new Set(tracksOf(doc, st.key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)))].sort().join(','));
  // The review's two layouts: the screw s0 sits between the group's batches.
  const split = { inputs: [place(['cover']), place(['s0'], 20), place(['other'])], teaching: { batches: [[0], [2]], concurrent: [[0, 1]] }, heads: ['Fit the screw', 'Place the other part'] };
  const padded = { inputs: [place(['capA']), place(['cover']), place(['s0'], 20), place(['other']), place(['s1', 's2'], 20)], teaching: { batches: [[1], [3]], concurrent: [[0, 1]] }, heads: ['Fit the cover', 'Fit the screw', 'Place the other part', 'Secure the cover'] };
  for (const { inputs, teaching, heads } of [split, padded]) {
    // Written so, the teaching is refused where it is authored.
    const problems: Problem[] = [];
    assert.equal(normalizeTeaching(teaching, 'load', problems)?.concurrent, undefined);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('not one run')), JSON.stringify(problems));
    // And a graph that carries it anyway is refused by the compiler: the rows would play s0 out of its checked order.
    const compiled = compileGraph(afterSeat(inputs, teaching, configs, heads));
    assert.ok(compiled.errors.some(e => e.code === 'BATCH_ROW_ADMISSION' && e.message.includes('out of the order it was checked in')), JSON.stringify(compiled.errors));
  }
  // A group that is one run plays its trains at once, and the input after it on its own row: the screw seats.
  const run = compileGraph(afterSeat([place(['cover']), place(['other']), place(['s0'], 20)], { batches: [[0], [1]], concurrent: [[0, 1]] }, configs, ['Fit the screw']));
  assert.deepEqual(run.errors, []);
  assert.deepEqual(rowsOf(run.doc as unknown as Doc), ['washer', 'cover,other', 's0']);
  const sequence = structuredClone(run.doc['seq']) as TimelineSequence & { steps: { key: string }[] };
  const last = sequence.steps.length - 1;
  near(sampleTimelineState(sequence, last, 1e6).pose['occ|s0'] ?? [0, 0, 0], [0, 0, 0], 1e-6, 's0 seated in its row');
});

test('a row another configuration moves one of its parts on, or whose chain shape differs from its plan, is refused', () => {
  // The defensive admission checks, reached by altering a resolved plan in memory (no authored layout reaches them).
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'capA', 'cover', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 's1', 's2', 'other'] }];
  const place = (occ: string[], distance = 10): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance } });
  const inputs = [place(['capA']), place(['cover']), place(['s1', 's2'], 20), place(['other'])];
  const heads = ['Secure the cover', 'Place the other part'];
  const planOf = (model: GraphModel, size: string) => must(must(model.samples.find(sm => sm.sample.params['size'] === size), size).states.get('js_load')?.plan, 'plan');
  assert.deepEqual(compileGraph(afterSeat(inputs, { batches: [[1, 2]] }, configs, heads)).errors, []);
  // B plays the screws where A seats the cover, and the cover where A drives the screws: the cover is B's too.
  const foreign = afterSeat(inputs, { batches: [[1, 2]] }, configs, heads);
  const [cover, screws] = planOf(foreign, 'B');
  [must(cover, 'cover').moves, must(screws, 'screws').moves] = [must(screws, 'screws').moves, must(cover, 'cover').moves];
  const swapped = compileGraph(foreign).errors.filter(e => e.code === 'BATCH_ROW_ADMISSION');
  assert.ok(swapped.some(e => e.sample === 'B' && e.message.includes('which its own plan moves on another row')), JSON.stringify(swapped));
  // B's plan makes the screws head a step of their own where the row follows the cover (the batch's next segment).
  const shape = afterSeat(inputs, { batches: [[1, 2]] }, configs, heads);
  const screwBeat = must(planOf(shape, 'B')[1], 'screws');
  assert.equal(screwBeat.continues, true);
  screwBeat.continues = false;
  const flipped = compileGraph(shape).errors.filter(e => e.code === 'BATCH_ROW_ADMISSION');
  assert.ok(flipped.some(e => e.sample === 'B' && e.message.includes('its own plan starts a step there')), JSON.stringify(flipped));
});

test('a batch played as one train in one configuration and with a stack in another is refused', () => {
  // A has the cover and the washer, B only the screw: B plays the batch without its first input, so it plays as one
  // train, where A's washer stack would be a step of its own.
  const mixed = [{ params: { size: 'A' }, parts: ['plate', 'cover', 'washer'] }, { params: { size: 'B' }, parts: ['plate', 's0'] }];
  const inputs = [coverInputs()[0] as Json, coverInputs()[2] as Json, { part: { occ: ['s0'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }];
  const model = coverModel(inputs, { batches: [[0, 1, 2]] }, mixed);
  assert.ok(model.problems.some(p => p.code === 'BATCH_MIXES_MAGAZINE' && p.message.includes(' in A,')), JSON.stringify(model.problems));
});

async function waitingOffsets(doc: unknown, model: GraphModel) {
  const gate = await import('../../server/joins/gate.ts');
  return gate.checkOffsets(gate.gateContext(doc, model.graph, { model }));
}

test('a batch\'s later hardware is shown from its step\'s head where its own move begins, and the earlier moves are checked against it there', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const { sampleTimelineState } = await import('../../server/sequence/stage-timeline.ts');
  const model = coverModel(coverInputs(), { batches: [[0, 1, 2]] }), sm = must(model.samples[0], 'sample');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const sequence = compiled.doc['seq'] as Parameters<typeof sampleTimelineState>[0] & { steps: { key: string }[] };
  const at = (key: string): number => sequence.steps.findIndex(s => s.key === key);
  const pose = (index: number, t: number, p: string): number[] => sampleTimelineState(sequence, index, t).pose[`occ|${p}`] ?? [0, 0, 0];
  const washer = must(sm.operations.get('load')?.find(op => op.movers.includes('washer')), 'washer op');
  // At the head, before anything moves, the screws wait 20 mm out and the washer at its stack's start, not seated.
  near(pose(at('js_load'), 0, 's1'), [0, 0, 20], 1e-6, 's1 at the head');
  near(pose(at('js_load'), 0, 's2'), [0, 0, 20], 1e-6, 's2 at the head');
  near(pose(at('js_load'), 0, 'washer'), must(washer.stack?.unstaged ?? washer.start.offset, 'washer start'), 1e-6, 'washer at the head');
  // They stay there while the cover goes in, then move in their own beats.
  near(pose(at('js_load'), 1e6, 's1'), [0, 0, 20], 1e-6, 's1 after the cover');
  near(pose(at('js_load_b2'), 1e6, 's1'), [0, 0, 0], 1e-6, 's1 home after its row');
  near(pose(at('js_load_b3'), 1e6, 'washer'), [0, 0, 0], 1e-6, 'washer home after its stack');
  // What is checked is what is shown: the cover's sweep meets the waiting screws and washer where they wait.
  const cover = must(sm.operations.get('load')?.find(op => op.movers.includes('cover')), 'cover op');
  for (const p of ['s1', 's2', 'washer']) assert.ok(presentOf(cover).includes(p), p);
  near(must(new Map(displacedOf(cover)).get('s1'), 's1 displaced'), sub([0, 0, 20], cover.frame), 1e-6, 's1 waits displaced');
  assert.deepEqual(await waitingOffsets(compiled.doc, model), [], 'the same wait rule admits loose parts and the unstaged stack');
});

// A handle pattern: place a clamp, then drive its two screws in a continuing magazine.
function segmentedHardwareWait() {
  const inputs = coverInputs().slice(0, 2);
  (inputs[1] as Json)['how'] = { kind: 'screw', distance: 20 };
  const model = coverModel(inputs, { batches: [[0, 1]] }, ['one', 'two'].map(size => ({ params: { size }, parts: coverParts.map(p => p.id) })));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  return { model, doc: compiled.doc as unknown as { seq: TimelineSequence } };
}

test('offsets: segmented hardware waits at its declared magazine start until its continuing beat plays', async () => {
  const { model, doc } = segmentedHardwareWait();
  for (const sm of model.samples) {
    const screws = (sm.operations.get('load') ?? []).filter(op => op.movers.some(p => ['s1', 's2'].includes(p)));
    assert.equal(screws.length, 2);
    assert.ok(screws.every(op => op.kind === 'screw'));
    assert.equal(sm.states.get('js_load')?.plan[1]?.continues, true);
    assert.notDeepEqual(sm.initialPose('s1'), screws[0]?.start.offset);
  }
  assert.deepEqual(await waitingOffsets(doc, model), []);
});

test('offsets: misplaced, invented and unplayed segmented hardware waits remain refused', async () => {
  for (const mutation of ['shown', 'invented', 'unplayed', 'unregistered', 'copy'] as const) {
    const { model, doc } = segmentedHardwareWait();
    const stage = must(Object.values(doc.seq.stageTimelines ?? {})[0], 'stage');
    const segment = must(stage.segments.find(s => s.stepKey === 'js_load_b2'), 'hardware row');
    const track = must(segment.tracks.find(t => t.target === 'occ|s1' && t.channel === 'translation'), 'screw track');
    if (mutation === 'shown' || mutation === 'invented') {
      stage.initial.pose['occ|s1'] = [0, 0, 30];
      if (mutation === 'invented') track.from = [0, 0, 30];
    } else if (mutation === 'unplayed') segment.tracks = segment.tracks.filter(t => t.target !== 'occ|s1');
    else for (const sm of model.samples) {
      const ops = must(sm.operations.get('load'), 'operations');
      if (mutation === 'copy') for (const op of ops.filter(op => op.movers.includes('s1'))) op.copy = true;
      else sm.operations.set('load', ops.filter(op => !op.movers.includes('s1')));
    }
    const failures = await waitingOffsets(doc, model);
    assert.deepEqual(failures.filter(p => p.code === 'PART_NOT_WHERE_CHECKED' && p.part === 'occ|s1').map(p => [p.step, p.sample]), [['js_load', 'one'], ['js_load', 'two']], mutation);
  }
});

test('a batch\'s segments keep one row each over the configurations, whichever inputs a configuration plays', () => {
  // A cover, an optional screw (A only), a cap that differs (A: cap A, B: cap B) and a screw pair both play.
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'cover', 's0', 'capA', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 'capB', 's1', 's2'] }];
  const inputs: Json[] = [
    { part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s0'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } },
    { part: { occ: ['capA'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['capB'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s1', 's2'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }];
  const model = coverModel(inputs, { batches: [[0, 1, 2, 3, 4]] }, configs);
  const plan = (label: string) => must(sample(model, label).states.get('js_load'), 'state').plan;
  assert.deepEqual(plan('A').map(b => [movers(b), b.slot?.segment]), [['cover', 0], ['s0', 1], ['capA', 2], ['s1,s2', 3]]);
  assert.deepEqual(plan('B').map(b => [movers(b), b.slot?.segment]), [['cover', 0], ['capB', 2], ['s1,s2', 3]]);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const rows = ['js_load', 'js_load_b2', 'js_load_b3', 'js_load_b4'].map(key => tracksOf(doc, key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)).sort().join(','));
  assert.deepEqual(rows, ['cover', 's0', 'capA,capB', 's1,s2'], 'the shared pair is scheduled once, after both caps');
  assert.equal(doc.seq.steps.filter(s => !(s as unknown as Json)['continues']).length, 1, 'one displayed step');
});

test('a batch a configuration ends early still takes all its rows: the next batch starts after them', async () => {
  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  // A cover and an optional screw (A only) in one batch, then another part in a batch of its own.
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'cover', 's0', 'other'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 'other'] }];
  const inputs: Json[] = [
    { part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s0'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } },
    { part: { occ: ['other'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }];
  const model = coverModel(inputs, { batches: [[0, 1], [2]] }, configs);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const keys = doc.seq.steps.map(st => st.key);
  const rows = keys.map(key => tracksOf(doc, key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)).sort().join(','));
  assert.deepEqual(rows, ['cover', 's0', 'other'], 'the other part plays once, in its own row after the whole batch');
  assert.deepEqual(doc.seq.steps.map(st => !!(st as unknown as Json)['continues']), [false, true, false], 'the other part starts a step of its own');
  // Played and admitted as written: the other part waits through the batch and goes home in its own row.
  const { sampleTimelineState } = await import('../../server/sequence/stage-timeline.ts');
  const { stepAdmissionInput } = await import('../../server/sequence/step-admission.ts');
  const sequence = compiled.doc['seq'] as Parameters<typeof sampleTimelineState>[0] & { steps: { key: string }[] };
  const at = (key: string): number => sequence.steps.findIndex(st => st.key === key);
  const pose = (index: number, t: number, p: string): number[] => sampleTimelineState(sequence, index, t).pose[`occ|${p}`] ?? [0, 0, 0];
  near(pose(at('js_load_b2'), 1e6, 'other'), [0, 0, 10], 1e-6, 'other still waiting after the screw row');
  near(pose(at('js_load_b3'), 1e6, 'other'), [0, 0, 0], 1e-6, 'other home after its own row');
  const moving = (key: string): string[] => stepAdmissionInput(sequence, must(sequence.steps[at(key)], key)).motionTargets;
  assert.ok(!moving('js_load_b2').includes('occ|other') && moving('js_load_b3').includes('occ|other'), JSON.stringify([moving('js_load_b2'), moving('js_load_b3')]));
});

test('a batch segment takes the rows of its longest playing: an omitted two-leg screw keeps both rows for the others', () => {
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'cover', 's0', 'capA', 's1', 's2'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 'capB', 's1', 's2'] }];
  const inputs: Json[] = [
    { part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s0'] }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } },
    { part: { occ: ['capA'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['capB'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s1', 's2'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }];
  const model = coverModel(inputs, { batches: [[0, 1, 2, 3, 4]] }, configs);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const rows = doc.seq.steps.map(st => tracksOf(doc, st.key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)).sort().join(','));
  assert.deepEqual(rows, ['cover', 's0', 's0', 'capA,capB', 's1,s2'], 'both screw legs, then both caps together, then the shared pair once');
});

test('a batch splits its hardware after the last leg of a part placed along a path', () => {
  const model = coverModel(coverInputs({ kind: 'path', via: [[0, 0, 20], [0, 0, 10]] }), { batches: [[0, 1, 2]] });
  const beats = must(must(model.samples[0], 'sample').states.get('js_load'), 'state').plan;
  assert.deepEqual(beats.map(b => [b.kind, b.continues, movers(b)]),
    [['line', false, 'cover'], ['line', true, 'cover'], ['line', true, 's1,s2'], ['magazine', true, 'washer']]);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  assert.equal(doc.seq.steps.filter(s => !(s as unknown as Json)['continues']).length, 1, 'one displayed step');
  const tracks = Object.values(doc.seq.stageTimelines).flatMap(t => t.segments.flatMap(g => g.tracks));
  for (const id of ['s1', 's2']) assert.equal((tracks.find(t => t.target === `occ|${id}`)?.behaviors as { magazine?: boolean } | undefined)?.magazine, true, id);
});

test('a batch played at once with another keeps its one train, and a stack in it is refused', async () => {
  const { presentationProblems } = await import('../../server/joins/views.ts');
  const inputs: Json[] = [coverInputs()[0] as Json, coverInputs()[1] as Json, { part: { occ: ['other'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }];
  const teaching = { batches: [[0, 1], [2]], concurrent: [[0, 1]] };
  const beats = must(must(coverModel(inputs, teaching).samples[0], 'sample').states.get('js_load'), 'state').plan;
  assert.deepEqual(beats.map(b => [b.continues, b.moves.map(m => `${m.train}:${movers({ moves: [m] })}`).join(' ')]), [[false, '0:cover 0:s1 0:s2 1:other']]);
  const graph = (batchInputs: Json[]) => graphOf([{ id: 'load', base: { part: { occ: ['plate'] } }, inputs: batchInputs }], { load: { title: 'Fit the cover', teaching } });
  assert.ok(!presentationProblems(graph(inputs)).some(p => p.code === 'BATCH_MIXES_MAGAZINE'));
  assert.ok(presentationProblems(graph([coverInputs()[0] as Json, coverInputs()[2] as Json, inputs[2] as Json])).some(p => p.code === 'BATCH_MIXES_MAGAZINE'));
});

test('a batch a configuration plays without its first inputs stays one train, and a stack in it is refused', () => {
  const configs = [{ params: { size: 'A' }, parts: coverParts.map(p => p.id) }, { params: { size: 'B' }, parts: ['plate', 's1', 's2', 'washer'] }];
  const lines = coverModel(coverInputs().slice(0, 2), { batches: [[0, 1]] }, configs);
  assert.deepEqual(lines.problems, []);
  assert.deepEqual(must(sample(lines, 'A').states.get('js_load'), 'state').plan.map(movers), ['cover,s1,s2'], 'one train, as before');
  assert.ok(coverModel(coverInputs(), { batches: [[0, 1, 2]] }, configs).problems.some(p => p.code === 'BATCH_MIXES_MAGAZINE'));
});

test('batch rows hold over the configurations: an omitted batch, a concurrent group, legs restarting in a segment', () => {
  const place = (occ: string[], distance = 10): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance } });
  const rowsOf = (model: GraphModel): string[] => {
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    const doc = compiled.doc as unknown as Doc;
    return doc.seq.steps.map(st => [...new Set(tracksOf(doc, st.key).filter(t => t.channel === 'translation').map(t => t.target.slice(4)))].sort().join(','));
  };
  const once = (rows: string[]): void => {
    const all = rows.flatMap(r => r.split(',')).filter(Boolean);
    assert.equal(new Set(all).size, all.length, `every part moves in one row only: ${rows.join(' | ')}`);
  };
  // B plays none of the first batch: its second batch still plays on the rows after it, and so does a concurrent group.
  const omitted = [{ params: { size: 'A' }, parts: ['plate', 'capA', 's0', 'cover', 's1', 's2', 'other'] }, { params: { size: 'B' }, parts: ['plate', 'cover', 's1', 's2', 'other'] }];
  const fourInputs = [place(['capA']), place(['s0'], 20), place(['cover']), place(['s1', 's2'], 20)];
  const rows = rowsOf(afterSeat(fourInputs, { batches: [[0, 1], [2, 3]] }, omitted, ['Secure the cover']));
  assert.deepEqual(rows, ['washer', 'capA', 's0', 'cover', 's1,s2']);
  once(rowsOf(afterSeat([...fourInputs, place(['other'])], { batches: [[0, 1], [2, 3], [4]], concurrent: [[1, 2]] }, omitted, ['Fit the rest'])));
  // Two screws along two-leg paths play part by part: each screw's legs, one beat each, before the next screw's, and
  // every beat keeps its own row.
  const path = { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] };
  const legs = rowsOf(coverModel([place(['cover']), { part: { occ: ['s1'] }, how: path }, { part: { occ: ['s2'] }, how: path }, coverInputs()[2] as Json], { batches: [[0, 1, 2, 3]] }));
  assert.deepEqual(legs, ['cover', 's1', 's1', 's2', 's2', 'washer'], legs.join(' | '));
});

test('a batch played whole plays one way in every configuration, and its stack is refused only where it mixes', () => {
  // B plays the batch without its cover: the screws are not a magazine in B while A plays them with the cover.
  const configs = [{ params: { size: 'A' }, parts: ['plate', 'cover', 's1', 's2', 'other'] }, { params: { size: 'B' }, parts: ['plate', 's1', 's2', 'other'] }];
  const inputs: Json[] = [coverInputs()[0] as Json, coverInputs()[1] as Json, { part: { occ: ['other'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }];
  const compiled = compileGraph(coverModel(inputs, { batches: [[0, 1], [2]] }, configs));
  assert.deepEqual(compiled.errors, []);
  // A stack never played with another input of its batch in any configuration is no mix.
  const apart = [{ params: { size: 'A' }, parts: ['plate', 'cover'] }, { params: { size: 'B' }, parts: ['plate', 'washer'] }];
  const model = coverModel([coverInputs()[0] as Json, coverInputs()[2] as Json], { batches: [[0, 1]] }, apart);
  assert.ok(!model.problems.some(p => p.code === 'BATCH_MIXES_MAGAZINE'), JSON.stringify(model.problems));
});

test('a train is a magazine in every configuration or in none: one transform plays one way', () => {
  // The first input is a screw in A and a bracket in B; the second is a screw in both. Hardware is decided per input over
  // every configuration: the first is not, so both play it, then the second in a beat of its own, the same beats in both.
  const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 20, 10]), box('bracket', 'bracket', -30, 7, [10, 10, 4]),
    { id: 's0', name: 'M3 screw', at: [-30, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }, { id: 's1', name: 'M3 screw', at: [30, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'A' }, parts: ['plate', 's0', 's1'] }, { params: { size: 'B' }, parts: ['plate', 'bracket', 's1'] }]);
  const graph = graphOf([{ id: 'rows', base: { part: { occ: ['plate'] } }, inputs: [
    { part: { occ: ['s0', 'bracket'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
    { part: { occ: ['s1'] }, how: { kind: 'screw', distance: 10 } }] }], { rows: { title: 'Secure the plate', teaching: { batches: [[0, 1]] } } });
  const compiled = compileGraph(buildModel(project, graph));
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  assert.deepEqual(tracksOf(doc, 'js_rows').filter(t => t.channel === 'translation').map(t => t.target).sort(), ['occ|bracket', 'occ|s0']);
  assert.deepEqual(tracksOf(doc, 'js_rows_b2').filter(t => t.channel === 'translation').map(t => t.target), ['occ|s1'], 'the shared screw plays in one beat in both');
  for (const t of [...tracksOf(doc, 'js_rows'), ...tracksOf(doc, 'js_rows_b2')]) assert.equal((t.behaviors as { magazine?: boolean } | undefined)?.magazine, undefined, t.target);
});

test('two stack inputs on one carrier are two stacks: their own transforms, checked against each other', () => {
  // Two inputs stack a piece each on the same pin, along the same axis, in one batch: different parts, they load at once.
  const parts: Part[] = [box('pin', 'pin', 0, 0, [2, 2, 20]), box('w0', 'washer', 0, 4, [4, 4, 1]), box('m1', 'shim', 0, 8, [4, 4, 1])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([{ id: 'load', base: { part: { occ: ['pin'] } }, inputs: [
    { carrier: { occ: ['pin'] }, stack: [{ occ: ['w0'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 26 } },
    { carrier: { occ: ['pin'] }, stack: [{ occ: ['m1'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 26 } }] }], { load: { title: 'Load the pin', teaching: { batches: [[0, 1]] } } });
  const model = buildModel(project, graph);
  assert.ok(model.samples[0]?.problems.some(p => p.code === 'STACK_PATHS_MEET'), JSON.stringify(model.samples[0]?.problems));
  const tracks = tracksOf(compileGraph(model).doc as unknown as Doc, 'js_load').filter(t => t.channel === 'translation');
  assert.equal(new Set(tracks.map(t => t.xf)).size, 2, 'each stack its own magazine');
});

// Live pulley assembly: one disc spring on each end of its shaft, two stack inputs taught as one batch. Copies of one
// part never go in at once: where every configuration has the same springs on those stacks, the two stacks are one
// magazine of the beat, the second spring one stagger after the first.
// Native Builder admission and timing of the same fixture: tests/server/joins_stack_copies.test.ts.
const springParts: Part[] = [box('shaft', 'shaft', 0, 0, [2, 2, 20]), box('s0', 'spring', 0, 12, [4, 4, 1]), box('s1', 'spring', 0, -12, [4, 4, 1])];
const springsGraph = (inspectFirst = false): Graph => graphOf([
  ...(inspectFirst ? [{ id: 'seat', verb: 'inspect', parts: [{ occ: ['shaft'] }] }] : []),
  { id: 'load', base: { part: { occ: ['shaft'] } }, inputs: [0, 1].map(i => ({ carrier: { occ: ['shaft'] }, stack: [{ occ: [`s${i}`] }], how: { kind: 'stack', dir: [0, 0, i ? -1 : 1], distance: 26 } })) }],
  { ...(inspectFirst ? { seat: { title: 'Inspect the shaft' } } : {}), load: { title: 'Load the springs', teaching: { batches: [[0, 1]] } } });
type Behaviors = { magazine?: boolean; staggerMs?: number; spreadMm?: number; participantOrder?: string[] };

test('copies of one part on two stacks of a batch load one after the other, a spring on each end of a shaft', () => {
  const project = design(springParts, [{ params: { size: 'one' }, parts: springParts.map(p => p.id) }]);
  const model = buildModel(project, springsGraph());
  assert.deepEqual(model.samples[0]?.problems, []);
  // The checked plan is the batch's one magazine beat: one displayed step under its title, no continuing beat.
  assert.deepEqual(model.samples[0]?.states.get('js_load')?.plan.map(beat => [beat.kind, beat.moves.flatMap(m => m.ops.flatMap(op => op.movers))]), [['magazine', ['s0', 's1']]]);
  // The checks keep the stacks loading at once (each one's whole path apart from the other's), which covers the second
  // spring waiting at its start while the first goes in, then going in past the seated first.
  const second = must(model.samples[0]?.operations.get('load')?.find(op => op.movers.includes('s1')), 's1 operation');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const steps = doc.seq.steps as (Step & { continues?: boolean })[];
  assert.deepEqual(steps.map(st => [st.key, st.title, !!st.continues]), [['js_load', 'Load the springs', false]]);
  const tracks = tracksOf(doc, 'js_load').filter(t => t.channel === 'translation');
  assert.deepEqual(tracks.map(t => t.target).sort(), ['occ|s0', 'occ|s1']);
  // One magazine: one transform, the springs in loading order, staggered by the beat, each from its own start.
  assert.equal(new Set(tracks.map(t => t.xf)).size, 1);
  for (const t of tracks) {
    const b = t.behaviors as Behaviors | undefined;
    assert.deepEqual([b?.magazine, b?.staggerMs, b?.spreadMm, b?.participantOrder], [true, 500, 0, ['occ|s0', 'occ|s1']], t.target);
  }
  near(must(tracks.find(t => t.target === 'occ|s1'), 's1').from, second.start.offset, 1e-6, 's1 starts where it was checked waiting');
});

test('springs one configuration holds and another lacks load at once, each its own stack magazine', () => {
  // Both springs in one configuration, only the second in the other, with and without a shared step before: the second
  // spring would be a train's piece in one and its own stack's in the other, so the step plays as it does without copies.
  for (const inspectFirst of [false, true]) {
    const project = design(springParts, [{ params: { size: 'both' }, parts: springParts.map(p => p.id) }, { params: { size: 'onlySecond' }, parts: ['shaft', 's1'] }]);
    const model = buildModel(project, springsGraph(inspectFirst));
    assert.deepEqual(model.problems, []);
    for (const sm of model.samples) assert.deepEqual(sm.problems, [], sm.sample.label);
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, [], `inspect first: ${inspectFirst}`);
    const doc = compiled.doc as unknown as Doc;
    assert.deepEqual(doc.seq.steps.map(st => st.key), [...(inspectFirst ? ['js_seat'] : []), 'js_load']);
    const tracks = tracksOf(doc, 'js_load').filter(t => t.channel === 'translation');
    assert.equal(new Set(tracks.map(t => t.xf)).size, 2, 'each stack its own magazine');
    for (const t of tracks) assert.deepEqual((t.behaviors as Behaviors | undefined)?.participantOrder, [t.target], t.target);
  }
});

test('an inspection shows parts on the bench to look at, claims nothing, and the joins that build them take them later', () => {
  const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('mount', 'mount', 0, 8, [20, 10, 10]), box('frame', 'frame', 0, -10, [200, 40, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'check', verb: 'inspect', chapter: 'Before you start', parts: [{ occ: ['rail'] }, { occ: ['mount'] }] },
    { id: 'frame', verb: 'given', chapter: 'Build', parts: [{ occ: ['frame'] }] },
    { id: 'rail', chapter: 'Build', base: { result: 'frame' }, inputs: [{ part: { occ: ['rail'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'mount', chapter: 'Build', base: { result: 'rail' }, inputs: [{ part: { occ: ['mount'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
  ], { check: { title: 'Compare the rail and its mount' }, rail: { title: 'Fit the rail' }, mount: { title: 'Fit the mount' } });
  const model = buildModel(project, graph);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  assert.equal(sm.frames.get('check#0')?.kind, 'bench', 'a bench scene');
  assert.equal(sm.owner.get('rail')?.join, 'rail', 'the join that builds the rail owns it');
  const check = must(sm.states.get('js_check'), 'inspection');
  assert.deepEqual([...check.finish].sort(), ['mount', 'rail'], 'exactly what it shows');
  assert.ok(!must(sm.states.get('js_rail'), 'rail').start.has('mount'), 'nothing it showed stays installed');
  assert.deepEqual(violations(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  // An inspection builds nothing, so no join continues or installs it.
  const continued = buildModel(project, graphOf([...graph.joins.slice(0, 1) as unknown as Json[], { id: 'more', chapter: 'Build', base: { result: 'check' }, inputs: [{ part: { occ: ['frame'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 } }] }], { check: { title: 'Compare the rail and its mount' }, more: { title: 'More' } }));
  assert.ok(continued.problems.some(p => p.code === 'INSPECTION_HAS_NO_RESULT'));
});

test('an inspection leaves later state, the gate and playback as if it only looked', async () => {
  const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('mount', 'mount', 0, 8, [20, 10, 10]), box('frame', 'frame', 0, -10, [200, 40, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const build: Json[] = [
    { id: 'frame', verb: 'given', chapter: 'Build', parts: [{ occ: ['frame'] }] },
    { id: 'rail', chapter: 'Build', base: { result: 'frame' }, inputs: [{ part: { occ: ['rail'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'mount', chapter: 'Build', base: { result: 'rail' }, inputs: [{ part: { occ: ['mount'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
  ];
  const titles = { check: { title: 'Compare the rail and its mount' }, again: { title: 'Look at the rail again' }, rail: { title: 'Fit the rail' }, mount: { title: 'Fit the mount' } };
  // Turned on its own bench, then looked at again alone: two independent inspections before the build.
  const graph = graphOf([
    { id: 'check', verb: 'inspect', chapter: 'Before you start', parts: [{ occ: ['rail'] }, { occ: ['mount'] }], workingFrame: { axis: '+z', angle: 90, pivot: { part: { occ: ['rail'] }, at: [0.5, 0.5, 0.5] } } },
    { id: 'again', verb: 'inspect', chapter: 'Before you start', parts: [{ occ: ['rail'] }] },
    ...build,
  ], titles);
  const model = buildModel(project, graph), plain = buildModel(project, graphOf(build, titles));
  const sm = must(model.samples[0], 'sample'), base = must(plain.samples[0], 'sample');
  assert.deepEqual([...model.problems, ...sm.problems].filter(p => !p.warning), [], 'a turned inspection does not leak its turn into the build');
  // 1. Later inventory, poses, turns and present sets are those of the build without it.
  for (const p of ['rail', 'mount']) assert.equal(sm.instanceOf.get(p), base.instanceOf.get(p), `${p} is first of the instance that builds it`);
  for (const id of ['rail', 'mount']) {
    for (const inst of sm.nodes.get(id)?.instances ?? []) assert.deepEqual([...sm.present.get(`${id}|${inst.id}`) ?? []].sort(), [...base.present.get(`${id}|${inst.id}`) ?? []].sort(), `${id} meets what it meets without the inspection`);
    assert.deepEqual([...sm.rotationsAfter?.get(id)?.keys() ?? []], [], `${id} builds unturned`);
    assert.deepEqual(sm.posesAfter.get(id), base.posesAfter.get(id));
  }
  assert.ok(sm.rotationsAfter?.get('check')?.has('rail'), 'the inspection itself shows its parts turned');
  assert.deepEqual(violations(model), []);
  // 2. The gate takes the borrowed parts as shown by the inspection, not as introduced before their join.
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const { gateContext, checkVisibility, checkOffsets } = await import('../../server/joins/gate.ts');
  const context = gateContext(compiled.doc, graph, { model, support: [] });
  const refused = [...checkVisibility(context), ...checkOffsets(context)].filter(f => ['BEFORE_INTRODUCTION', 'REVEALED_NEVER_USED', 'RESULT_SPLIT'].includes(f.code));
  assert.deepEqual(refused, []);
  // 3. Both inspections are marked read-only and admitted by the parts their scene shows.
  const seq = (compiled.doc as unknown as { seq: TimelineSequence }).seq;
  const { stepAdmissionInput } = await import('../../server/sequence/step-admission.ts');
  for (const key of ['js_check', 'js_again']) {
    const step = must(seq.steps.find(st => st.key === key), key);
    assert.equal(step.inspection, true);
    const input = stepAdmissionInput(seq, step);
    assert.ok([...input.workTargets, ...input.introductionTargets].some(target => target.startsWith('occ|rail')), `${key} is admitted where the rail is`);
  }
  assert.equal(must(seq.steps.find(st => st.key === 'js_rail'), 'rail').inspection, undefined, 'building is not inspecting');
  // The second look moves nothing and reveals nothing new: its scene alone admits it.
  const again = stepAdmissionInput(seq, must(seq.steps.find(st => st.key === 'js_again'), 'again'));
  assert.deepEqual(again.workTargets, []);
  assert.ok(again.introductionTargets.includes('occ|rail'));
});

test('an actuate naming parts moves them in their unit: a carriage slides along its rail, the rail stays', () => {
  const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]),
    { id: 'screw', name: 'M3 screw', at: [0, 0, -4], size: [3, 3, 6], head: [0, 0, -1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'rail', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
    { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
    { id: 'fix', chapter: 'Build', base: { result: 'slide' }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 10 } }] },
    { id: 'back', verb: 'actuate', chapter: 'Build', base: { result: 'fix' }, parts: [{ occ: ['carriage'] }], motion: { kind: 'translate', dir: '-x', distance: 30 } },
  ], { rail: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' }, fix: { title: 'Secure the rail' }, back: { title: 'Slide the carriage back' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(must(sm.operations.get('slide')?.[0], 'slide').movers, ['carriage'], 'the rail stays');
  assert.deepEqual(sm.problems, []);
  assert.deepEqual(checkInvariants(model).violations.filter(v => v.invariant === 2), [], 'a declared mechanism, not a split unit');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc, graph, { model })), []);
  // The rail screw must stay seated while the carriage is displaced.
  const split = structuredClone(compiled.doc) as unknown as Doc;
  must(tracksOf(split, 'js_fix').find(t => t.target === 'occ|screw' && t.channel === 'translation'), 'screw').to = [3, 0, 0];
  assert.ok(checkOffsets(gateContext(split, graph, { model })).some(p => p.code === 'RESULT_SPLIT' && p.step === 'js_fix' && p.part === 'occ|screw'));
  // A final omitted slide cannot pass as an entirely rigid display, even without support evidence.
  const last = graphOf(graph.joins.slice(0, 2) as unknown as Json[], { rail: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' } });
  const lastModel = buildModel(project, last), omitted = compileGraph(lastModel).doc as unknown as Doc;
  must(tracksOf(omitted, 'js_slide').find(t => t.target === 'occ|carriage' && t.channel === 'translation'), 'slide').to = [0, 0, 0];
  assert.ok(checkOffsets(gateContext(omitted, last, { model: lastModel })).some(p => p.code === 'RESULT_SPLIT' && p.step === 'js_slide' && p.part === 'occ|carriage'));
  // A part the unit does not hold cannot move in it.
  const outside = buildModel(project, graphOf([
    { id: 'rail', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
    { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['screw'] }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
  ], { rail: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' } }));
  assert.ok([...outside.problems, ...outside.samples.flatMap(m => m.problems)].some(p => p.code === 'NOT_INSTALLED'));
});

test('offsets: a declared mechanism cannot mix rigid and checked member poses', () => {
  const pieces: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]),
    { id: 'bolt', name: 'M3 bolt', at: [0, 0, 13], size: [3, 3, 6], head: [0, 0, 1] }];
  const project = design(pieces, ['one', 'two'].map(family => ({ params: { family }, parts: pieces.map(p => p.id) })));
  project.connections = [{ id: 'bolt', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'bolt', role: 'bolt' }, { occId: 'carriage', role: 'clamp' }] }];
  project.connectionsOf = new Map(['bolt', 'carriage'].map(p => [p, project.connections]));
  for (const later of [false, true]) {
    const graph = graphOf([
      { id: 'rail', verb: 'given', parts: [{ occ: later ? ['rail', 'carriage'] : ['rail', 'carriage', 'bolt'] }] },
      ...(later ? [{ id: 'fix', base: { result: 'rail' }, inputs: [{ part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }] }] : []),
      { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: later ? 'fix' : 'rail' }, parts: [{ occ: ['carriage', 'bolt'] }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
    ], { ...(later ? { fix: { title: 'Secure the carriage' } } : {}), slide: { title: 'Slide the carriage' } });
    const model = buildModel(project, graph), compiled = compileGraph(model);
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    assert.deepEqual(compiled.errors, []);
    assert.deepEqual(checkInvariants(model).violations.filter(v => v.invariant === 2), []);
    const valid = checkOffsets(gateContext(compiled.doc, graph, { model }));
    for (const part of ['carriage', 'bolt']) {
      const broken = structuredClone(compiled.doc) as unknown as Doc;
      for (const track of tracksOf(broken, 'js_slide').filter(t => t.channel === 'translation' && t.target === `occ|${part}`)) track.to = [0, 0, 0];
      const failures = checkOffsets(gateContext(broken, graph, { model })).filter(p => p.code === 'RESULT_SPLIT' && p.step === 'js_slide' && p.part === `occ|${part}`);
      assert.deepEqual(new Set(failures.map(p => p.sample)), new Set(['one', 'two']), `${part} cannot stay behind`);
    }
    assert.deepEqual(valid, [], `valid mechanism, cargo attached later=${later}`);
  }
});

test('offsets: independent heads use their reached pose, and a cross-join continuation checks its final result', () => {
  const pieces: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]),
    box('first', 'first', -20, 0, [4, 4, 4]), box('second', 'second', 20, 0, [4, 4, 4])];
  const project = design(pieces, [{ params: { family: 'one' }, parts: pieces.map(p => p.id) }]);
  for (const continued of [false, true]) {
    const graph = graphOf([
      { id: 'rail', verb: 'given', parts: [{ occ: ['rail', 'carriage'] }] },
      { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
      { id: 'fit', base: { result: 'slide' }, inputs: ['first', 'second'].map(p => ({ part: { occ: [p] }, how: { kind: 'place', dir: '+z', distance: 10 } })) },
      { id: 'back', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['carriage'] }], motion: { kind: 'translate', dir: '-x', distance: 30 } },
    ], { slide: { title: 'Slide the carriage' }, fit: { title: 'Fit the first block', heads: ['Fit the second block'], ...(continued ? { continues: 'slide' } : {}) }, back: { title: 'Return the carriage', ...(continued ? { continues: 'fit' } : {}) } });
    const model = buildModel(project, graph), compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    assert.deepEqual(checkOffsets(gateContext(compiled.doc, graph, { model })), []);
    const context = gateContext(compiled.doc, graph, { model });
    for (const key of ['js_fit', 'js_fit_b2', 'js_back']) {
      const record = must(context.records.find(r => r.segment.stepKey === key), key);
      assert.deepEqual(record.finish.pose['occ|carriage'], key === 'js_back' ? [0, 0, 0] : [30, 0, 0], key);
    }
    // Both independently displayed installations must retain their exact endpoints.
    for (const [key, part] of [['js_fit', 'first'], ['js_fit_b2', 'second'], ['js_back', 'carriage']] as const) {
      const broken = structuredClone(compiled.doc) as unknown as Doc;
      must(tracksOf(broken, key).find(t => t.channel === 'translation' && t.target === `occ|${part}`), key).to = [5, 0, 0];
      const expectedStep = continued ? 'js_back' : key;
      assert.ok(checkOffsets(gateContext(broken, graph, { model })).some(p => p.code === 'RESULT_SPLIT' && p.step === expectedStep && p.part === `occ|${part}`), `${key} ${part}`);
    }
  }
});

test('named parts move as a complete mechanism: what is joined onto them moves too, or the actuate is refused', () => {
  const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]),
    { id: 'bolt', name: 'M3 bolt', at: [0, 0, 13], size: [3, 3, 6], head: [0, 0, 1] }, box('clamp', 'clamp', 12, 3, [4, 4, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const titles = { car: { title: 'Bolt the carriage' }, rail: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' }, clamp: { title: 'Fit the clamp' } };
  const built = (moving: string[]) => buildModel(project, graphOf([
    { id: 'car', chapter: 'Build', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }] },
    { id: 'rail', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ result: 'car', how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
    { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: moving }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
  ], titles));
  const refusals = (model: GraphModel) => [...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => p.code === 'PARTIAL_MOVER');
  // The bolt screwed into the carriage before it went onto the rail is its cargo: the carriage alone would leave it behind.
  const alone = built(['carriage']);
  assert.match(refusals(alone).map(p => p.message).join(' '), /M3 bolt is joined onto what slide moves/);
  assert.deepEqual(must(alone.samples[0], 'sample').operations.get('slide')?.flatMap(op => op.movers), ['carriage'], 'the move plays as written');
  // The carriage with its bolt is the complete mover.
  const whole = built(['carriage', 'bolt']);
  assert.deepEqual(refusals(whole), []);
  assert.deepEqual([...must(must(whole.samples[0], 'sample').operations.get('slide')?.[0], 'slide').movers].sort(), ['bolt', 'carriage']);
  assert.deepEqual(violations(whole).filter(v => v.startsWith('2:')), []);
  // A part joined after the carriage moved, touching the carriage and the rail with no CAD connection, is not placed:
  // whether it rides is not established, so a second carriage move is refused, until a connection places it.
  const later = (connections: boolean) => {
    const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(q => q.id) }]);
    if (connections) {
      p.connections = [{ id: 'k', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'clamp', role: 'clamp' }, { occId: 'rail', role: 'threaded-into' }] }];
      p.connectionsOf = new Map(['clamp', 'rail'].map(id => [id, p.connections.filter(c => c.members.some(m => m.occId === id))]));
    }
    return buildModel(p, graphOf([
      { id: 'car', chapter: 'Build', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }] },
      { id: 'rail', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ result: 'car', how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
      { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['carriage', 'bolt'] }], motion: { kind: 'translate', dir: '+x', distance: 30 } },
      { id: 'clamp', chapter: 'Build', base: { result: 'slide' }, inputs: [{ part: { occ: ['clamp'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'back', verb: 'actuate', chapter: 'Build', base: { result: 'clamp' }, parts: [{ occ: ['carriage', 'bolt'] }], motion: { kind: 'translate', dir: '-x', distance: 30 } },
    ], { ...titles, back: { title: 'Slide the carriage back' } }));
  };
  assert.match(refusals(later(false)).map(p => p.message).join(' '), /whether clamp rides with what back moves .* is not established/);
  assert.deepEqual(refusals(later(true)), [], 'a CAD connection to the rail holds the clamp still');
});

test('a part fastened to what moves is its cargo however the unit was put together, and a fastener to both sides holds it', () => {
  const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]),
    { id: 'bolt', name: 'M3 bolt', at: [0, 0, 13], size: [3, 3, 6], head: [0, 0, 1] }];
  // The bolt is fastened to the carriage by a checked CAD connection, and (with `clamped`) to the rail too.
  const fastened = (clamped: boolean): Project => {
    const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(q => q.id) }]);
    p.connections = [{ id: 'k', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'bolt', role: 'bolt' }, { occId: 'carriage', role: 'clamp' }, ...(clamped ? [{ occId: 'rail', role: 'threaded-into' }] : [])] }];
    p.connectionsOf = new Map(['bolt', 'carriage', 'rail'].map(id => [id, p.connections.filter(c => c.members.some(m => m.occId === id))]));
    return p;
  };
  const titles = { car: { title: 'Put together the carriage' }, rail: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' } };
  const slide = (moving: string[]) => ({ id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: moving }], motion: { kind: 'translate', dir: '+x', distance: 30 } });
  const install = { id: 'rail', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ result: 'car', how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] };
  // The carriage and its bolt as a given unit, and as a unit built from the bolt with the carriage placed onto it.
  const given = { id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage', 'bolt'] }] };
  const boltFirst = { id: 'car', chapter: 'Build', base: { part: { occ: ['bolt'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] };
  const refusals = (model: GraphModel) => [...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => p.code === 'PARTIAL_MOVER').map(p => p.message);
  for (const [how, car] of [['given', given], ['built', boltFirst]] as const) {
    const alone = buildModel(fastened(false), graphOf([car, install, slide(['carriage'])], titles));
    assert.match(refusals(alone).join(' '), /M3 bolt is joined onto what slide moves/, `${how}: the bolt is the carriage's cargo`);
    assert.deepEqual(must(alone.samples[0], 'sample').operations.get('slide')?.flatMap(op => op.movers), ['carriage'], 'the move plays as written');
    const whole = buildModel(fastened(false), graphOf([car, install, slide(['carriage', 'bolt'])], titles));
    assert.deepEqual(refusals(whole), [], `${how}: the carriage with its bolt is the complete mover`);
    assert.deepEqual([...must(must(whole.samples[0], 'sample').operations.get('slide')?.[0], 'slide').movers].sort(), ['bolt', 'carriage']);
    // Bolted to the rail as well, the carriage is held: it does not slide, alone or with its bolt.
    const clamped = buildModel(fastened(true), graphOf([car, install, slide(['carriage'])], titles));
    assert.match(refusals(clamped).join(' '), /M3 bolt fastens? what slide moves/);
    // Backed out first, the bolt holds nothing: the carriage slides alone and the bolt stays where it is (a belt clamp
    // slid on its loosened screws). Driven home again, it holds the carriage once more.
    const loosen = { id: 'loosen', verb: 'unscrew', chapter: 'Build', base: { result: 'rail' }, parts: [{ occ: ['bolt'] }], distance: 2 };
    const loose = { ...slide(['carriage']), base: { result: 'loosen' } };
    const freed = buildModel(fastened(true), graphOf([car, install, loosen, loose], { ...titles, loosen: { title: 'Loosen the bolt' } }));
    assert.deepEqual(refusals(freed), [], `${how}: a loosened bolt releases the carriage`);
    assert.deepEqual(must(must(freed.samples[0], 'sample').operations.get('slide')?.[0], 'slide').movers, ['carriage'], 'the bolt stays');
    const tighten = { id: 'tighten', verb: 'retighten', chapter: 'Build', base: { result: 'loosen' }, parts: [{ occ: ['bolt'] }] };
    const tight = buildModel(fastened(true), graphOf([car, install, loosen, tighten, { ...slide(['carriage']), base: { result: 'tighten' } }], { ...titles, loosen: { title: 'Loosen the bolt' }, tighten: { title: 'Tighten the bolt' } }));
    assert.match(refusals(tight).join(' '), /M3 bolt fastens? what slide moves/, `${how}: retightened, the bolt holds the carriage again`);
  }
  // Put in held after the carriage is on its rail, the bolt holds nothing yet: the carriage slides alone (set where it
  // goes before the bolt is driven, never driven and backed out again), and once driven home it holds.
  const carriage = { id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage'] }] };
  const putIn = { id: 'putIn', chapter: 'Build', base: { result: 'rail' }, inputs: [{ part: { occ: ['bolt'] }, how: { kind: 'place', dir: '+z', distance: 10 }, held: true }] };
  const heldTitles = { ...titles, putIn: { title: 'Put in the bolt' } };
  const set = buildModel(fastened(true), graphOf([carriage, install, putIn, { ...slide(['carriage']), base: { result: 'putIn' } }], heldTitles));
  assert.deepEqual(refusals(set), [], 'a held bolt releases the carriage');
  assert.deepEqual(must(must(set.samples[0], 'sample').operations.get('slide')?.[0], 'slide').movers, ['carriage'], 'the held bolt stays');
  const drive = { id: 'tighten', verb: 'retighten', chapter: 'Build', base: { result: 'putIn' }, parts: [{ occ: ['bolt'] }] };
  const driven = buildModel(fastened(true), graphOf([carriage, install, putIn, drive, { ...slide(['carriage']), base: { result: 'tighten' } }], { ...heldTitles, tighten: { title: 'Tighten the bolt' } }));
  assert.ok(refusals(driven).length, 'driven home, the held bolt holds the carriage');
  // Put in held while the carriage is prepared on the bench, it stays loose once the carriage is installed whole.
  const prepared = { id: 'car', chapter: 'Build', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['bolt'] }, how: { kind: 'place', dir: '+z', distance: 10 }, held: true }] };
  const carried = buildModel(fastened(true), graphOf([prepared, install, slide(['carriage'])], titles));
  assert.deepEqual(refusals(carried), [], 'a bolt put in held in its unit releases the carriage once the unit is installed');
  // A pattern of two bolts in one connection holds while either is tight: both loosened, it lets go; one retightened, it holds.
  const pattern = (() => {
    const pieces: Part[] = [...parts, { id: 'bolt2', name: 'M3 bolt', at: [5, 0, 13], size: [3, 3, 6], head: [0, 0, 1] }];
    const p = design(pieces, [{ params: { size: 'one' }, parts: pieces.map(q => q.id) }]);
    p.connections = [{ id: 'k', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'bolt', role: 'bolt' }, { occId: 'bolt2', role: 'bolt' }, { occId: 'carriage', role: 'clamp' }, { occId: 'rail', role: 'threaded-into' }] }];
    p.connectionsOf = new Map(['bolt', 'bolt2', 'carriage', 'rail'].map(id => [id, p.connections]));
    return p;
  })();
  const pair = { id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage', 'bolt', 'bolt2'] }] };
  const step = (id: string, verb: string, base: string, bolts: string[]) => ({ id, verb, chapter: 'Build', base: { result: base }, parts: [{ occ: bolts }], ...(verb === 'unscrew' ? { distance: 2 } : {}) });
  const slideAfter = (base: string) => ({ ...slide(['carriage']), base: { result: base } });
  const named = { ...titles, a: { title: 'Loosen' }, b: { title: 'Loosen' }, c: { title: 'Tighten' } };
  assert.match(refusals(buildModel(pattern, graphOf([pair, install, step('a', 'unscrew', 'rail', ['bolt']), slideAfter('a')], named))).join(' '), /fastens? what slide moves/, 'one bolt of the pattern still holds');
  assert.deepEqual(refusals(buildModel(pattern, graphOf([pair, install, step('a', 'unscrew', 'rail', ['bolt', 'bolt2']), slideAfter('a')], named))), [], 'both loosened, the pattern lets go');
  assert.match(refusals(buildModel(pattern, graphOf([pair, install, step('a', 'unscrew', 'rail', ['bolt', 'bolt2']), step('c', 'retighten', 'a', ['bolt']), slideAfter('c')], named))).join(' '), /fastens? what slide moves/, 'one retightened, it holds again');
  // Built from the carriage it slides, a loosened bolt is driven home where it was backed out of, not where the carriage went.
  const fromCarriage = { id: 'car', chapter: 'Build', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['rail'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }, { part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }] };
  const cycle = buildModel(fastened(true), graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['carriage']), base: { result: 'a' } }, step('c', 'retighten', 'slide', ['bolt'])], named));
  assert.deepEqual(refusals(cycle), []);
  const sm = must(cycle.samples[0], 'sample');
  assert.deepEqual(must(sm.operations.get('slide')?.[0], 'slide').movers, ['carriage']);
  const home = must(sm.operations.get('c')?.[0], 'the retighten');
  assert.deepEqual(home.end.offset.map(v => Math.round(v * 1e6) / 1e6), [0, 0, 0], 'the bolt goes home into the rail it stayed with');
  // Adjusted twice: the second loosening backs the bolt out along its own axis from the rail, and it goes home there again.
  const twice = buildModel(fastened(true), graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['carriage']), base: { result: 'a' } }, step('c', 'retighten', 'slide', ['bolt']),
    step('b', 'unscrew', 'c', ['bolt']), { ...slide(['carriage']), id: 'slide2', base: { result: 'b' } }, step('d', 'retighten', 'slide2', ['bolt'])], { ...named, slide2: { title: 'Slide the carriage again' }, d: { title: 'Tighten' } }));
  assert.deepEqual(refusals(twice), []);
  const again = must(twice.samples[0], 'sample'), round = (v: readonly number[]) => v.map(x => Math.round(x * 1e6) / 1e6);
  assert.deepEqual(round(must(again.operations.get('b')?.[0], 'second loosening').end.offset), round(must(again.operations.get('a')?.[0], 'first loosening').end.offset), 'the second loosening backs out from the rail, as the first');
  assert.deepEqual(round(must(again.operations.get('d')?.[0], 'second retighten').end.offset), [0, 0, 0], 'and the bolt goes home into the rail again');
  // Loosened further after the slide, it backs out along its own axis from the rail, measured from its seat as ever.
  const further = buildModel(fastened(true), graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['carriage']), base: { result: 'a' } }, { ...step('b', 'unscrew', 'slide', ['bolt']), distance: 4 }, step('d', 'retighten', 'b', ['bolt'])], { ...named, d: { title: 'Tighten' } }));
  assert.deepEqual(refusals(further), []);
  const out = must(further.samples[0], 'sample');
  assert.deepEqual(round(must(out.operations.get('b')?.[0], 'further loosening').end.offset), round(must(out.operations.get('a')?.[0], 'first loosening').end.offset).map((v, i) => i === 2 ? v * 2 : v), 'twice as far out, on the same axis');
  assert.deepEqual(round(must(out.operations.get('d')?.[0], 'retighten').end.offset), [0, 0, 0]);
  // The bolt stays with the rail it threads into: moving the rail alone would leave it behind, and is refused.
  assert.match(refusals(buildModel(fastened(true), graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['rail']), base: { result: 'a' } }], named))).join(' '), /M3 bolt is joined onto what slide moves/, 'the threaded part takes its bolt');
  // Only a straight move is freed: turning the carriage on its loosened bolt is refused as before.
  assert.ok(refusals(buildModel(fastened(true), graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['carriage']), base: { result: 'a' }, motion: { kind: 'turn', axis: '+y', angle: 90, pivot: { part: { occ: ['carriage'] }, at: [0.5, 0.5, 0.5] } } }], named))).length > 0, 'a turn is not freed');
  // A bolt put in short and backed out further is measured from its seat, as on base.
  const short = { ...fromCarriage, inputs: [fromCarriage.inputs[0], { part: { occ: ['bolt'] }, how: { kind: 'place', dir: '+z', distance: 10 }, short: 2 }] };
  const shortModel = buildModel(fastened(true), graphOf([short, { ...step('a', 'unscrew', 'car', ['bolt']), distance: 4 }, step('c', 'retighten', 'a', ['bolt'])], named));
  const shortOps = must(shortModel.samples[0], 'sample').operations;
  assert.deepEqual(round(must(shortOps.get('a')?.[0], 'loosening').end.offset), [0, 0, 4]);
  assert.deepEqual(round(must(shortOps.get('c')?.[0], 'retighten').end.offset), [0, 0, 0]);
  const compiled = compileGraph(cycle);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc, graphOf([fromCarriage, step('a', 'unscrew', 'car', ['bolt']), { ...slide(['carriage']), base: { result: 'a' } }, step('c', 'retighten', 'slide', ['bolt'])], named), { model: cycle })).filter(p => p.part === 'occ|bolt' && p.step !== 'js_a'), [], 'the slide and the retighten keep the bolt in its rail (a lone unscrew is measured as before)');
  // A carriage the CAD says runs on its rail (slides-on) slides along it: the rail is no cargo and stays.
  const runs = design(parts.filter(p => p.id !== 'bolt'), [{ params: { size: 'one' }, parts: ['rail', 'carriage'] }]);
  runs.connections = [{ id: 's', kind: 'slides-on', status: 'verified', axis: [1, 0, 0], pattern: '', members: [{ occId: 'carriage', role: 'carriage' }, { occId: 'rail', role: 'rail' }] }];
  runs.connectionsOf = new Map(['carriage', 'rail'].map(id => [id, runs.connections]));
  // A given rail-and-carriage unit, a reference rail with the carriage fitted onto it, and a unit built either way
  // round: on the rail, or with the rail fitted onto its carriage. Which member the unit was built on is no part of
  // the mechanism.
  const shapes: [string, Json[]][] = [['given', [{ id: 'unit', verb: 'given', chapter: 'Build', parts: [{ occ: ['rail', 'carriage'] }] }]],
    ['reference', [{ id: 'fixed', verb: 'reference', parts: [{ occ: ['rail'] }] }, { id: 'unit', chapter: 'Build', base: { result: 'fixed' }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] }]],
    ['rail first', [{ id: 'unit', chapter: 'Build', base: { part: { occ: ['rail'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] }]],
    ['carriage first', [{ id: 'unit', chapter: 'Build', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['rail'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] }]]];
  for (const [how, shape] of shapes) {
    const model = buildModel(runs, graphOf([...shape, { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'unit' }, parts: [{ occ: ['carriage'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 30 } }], { unit: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' } }));
    assert.deepEqual(refusals(model), [], how);
    assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning).map(p => p.code + ' ' + p.message), [], how);
    const op = must(must(model.samples[0], 'sample').operations.get('slide')?.[0], 'the slide');
    assert.deepEqual(op.movers, ['carriage']);
    assert.ok(presentOf(op).includes('rail'), 'the rail stays and is met');
  }
  // Built on the carriage, a rail bolted to it as well as running on it is its cargo: the slide is refused.
  const bolted = design(parts.filter(p => p.id !== 'bolt'), [{ params: { size: 'one' }, parts: ['rail', 'carriage'] }]);
  bolted.connections = [...runs.connections, { id: 'k', kind: 'bolted', status: 'checked', axis: null, pattern: '', members: [{ occId: 'carriage', role: 'clamp' }, { occId: 'rail', role: 'threaded-into' }] }];
  bolted.connectionsOf = new Map(['carriage', 'rail'].map(id => [id, bolted.connections]));
  const carriageFirst = must(shapes.find(([how]) => how === 'carriage first'), 'carriage first')[1];
  const held = buildModel(bolted, graphOf([...carriageFirst, { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'unit' }, parts: [{ occ: ['carriage'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 30 } }], { unit: { title: 'Fit the carriage' }, slide: { title: 'Slide the carriage' } }));
  assert.match(refusals(held).join(' '), /rail is joined onto what slide moves/);
});

test('stationary rigid units retain their attachment evidence while an unrelated mechanism moves', () => {
  const parts = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('carriage', 'carriage', 0, 20, [10, 10, 10]),
    box('housing', 'housing', 30, 0, [10, 10, 10]), box('bearing', 'bearing', 30, 30, [2, 2, 2])];
  const graph = graphOf([
    { id: 'motor', chapter: 'Build', base: { part: { occ: ['housing'] } }, inputs: [{ part: { occ: ['bearing'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'carriage', chapter: 'Build', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'install', chapter: 'Build', base: { result: 'carriage' }, inputs: [{ result: 'motor', how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'move', chapter: 'Build', verb: 'actuate', base: { result: 'install' }, parts: [{ occ: ['carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 10 } },
  ], Object.fromEntries(['motor', 'carriage', 'install', 'move'].map(id => [id, { title: id }])));
  const build = (extra: Connection[] = []) => {
    const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(q => q.id) }]);
    p.connections = [{ id: 'mount', kind: 'bolted', status: 'verified', axis: null, pattern: '', members: [{ occId: 'housing', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' }] }, ...extra];
    p.connectionsOf = new Map(parts.map(q => [q.id, p.connections.filter(c => c.members.some(m => m.occId === q.id))]));
    return buildModel(p, graph);
  };
  const errors = (model: GraphModel) => [...model.problems, ...model.samples.flatMap(s => s.problems)].filter(p => p.code === 'PARTIAL_MOVER');
  assert.deepEqual(errors(build()), [], 'the remote bearing stays in the complete motor bolted to the frame');
  assert.ok(errors(build([{ id: 'link', kind: 'bolted', status: 'verified', axis: null, pattern: '', members: [{ occId: 'bearing', role: 'clamped' }, { occId: 'carriage', role: 'threaded-into' }] }])).length, 'a link to the mover still refuses an incomplete mover');
  assert.ok(errors(build([{ id: 'slide', kind: 'slides-on', status: 'verified', axis: [1, 0, 0], pattern: '', members: [{ occId: 'bearing', role: 'carriage' }, { occId: 'housing', role: 'rail' }] }])).length, 'an internal sliding member is not inferred rigid');
});

test('a supplied rail and carriage keep their sliding boundary when installed after another moving member', () => {
  const parts = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('beam', 'beam', 0, 20, [20, 10, 10]), box('rail', 'rail', 30, 0, [100, 10, 10]), box('carriage', 'carriage', 30, 10, [10, 10, 10])];
  const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(q => q.id) }]);
  p.connections = [{ id: 'slide', kind: 'slides-on', status: 'verified', axis: [1, 0, 0], pattern: '', members: [{ occId: 'rail', role: 'rail' }, { occId: 'carriage', role: 'carriage' }] }];
  p.connectionsOf = new Map(parts.map(q => [q.id, p.connections.filter(c => c.members.some(m => m.occId === q.id))]));
  const g = graphOf([
    { id: 'beam', chapter: 'Build', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['beam'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'install', chapter: 'Build', base: { result: 'beam' }, inputs: [{ part: { occ: ['rail'], supplied: [{ name: 'carriage' }] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'move', chapter: 'Build', verb: 'actuate', base: { result: 'install' }, parts: [{ occ: ['beam', 'carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 10 } },
  ], Object.fromEntries(['beam', 'side', 'install', 'move'].map(id => [id, { title: id }])));
  const model = buildModel(p, g);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(s => s.problems)].filter(q => q.code === 'PARTIAL_MOVER'), []);
});

test('a door hinge seated over a fixed screw head turns off it when the CAD says it pivots there, and is clamped otherwise', () => {
  // A printer door: a printed hinge sits over the head of a dimple screw that stays on the frame, with its washer and the
  // flexure it threads into. The door is screwed to its hinge. Opening the door turns door and hinge about the screw.
  const parts: Part[] = [box('flexure', 'flexure', 0, 0, [20, 20, 6]), { id: 'washer', name: 'M5 washer', at: [0, 0, 3.5], size: [10, 10, 1] },
    { id: 'pin', name: 'M5x8 BHCS', at: [0, 0, 6], size: [8, 8, 4], head: [0, 0, 1] }, box('hinge', 'door hinge', 0, 10, [12, 12, 4]),
    box('door', 'door', 40, 17, [60, 4, 10])];
  const stack = (kind: string, status: string, hinge: string, axis: Vec3 = [0, 0, 1]) => ({ id: 'dimple', kind, status, axis, pattern: '',
    members: [{ occId: 'pin', role: 'fastener' }, { occId: 'hinge', role: hinge }, { occId: 'washer', role: 'clamped' }, { occId: 'flexure', role: 'threaded-into' }] });
  const project = (dimple: ReturnType<typeof stack>): Project => {
    const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(q => q.id) }]);
    p.connections = [dimple, { id: 'door', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [{ occId: 'hinge', role: 'clamped' }, { occId: 'door', role: 'clamped' }] }];
    p.connectionsOf = new Map(parts.map(q => [q.id, p.connections.filter(c => c.members.some(m => m.occId === q.id))]));
    return p;
  };
  const refusals = (model: GraphModel) => [...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning || p.code === 'PARTIAL_MOVER').map(p => `${p.code} ${p.message}`);
  const titles = { unit: { title: 'The printer with its door' }, open: { title: 'Open the door' } };
  const opened = (p: Project, moving = ['door', 'hinge'], motion: Json = { kind: 'hinge', axis: '+z', angle: 45, through: { occ: ['pin'] } }) =>
    buildModel(p, graphOf([{ id: 'unit', verb: 'given', chapter: 'Build', parts: [{ occ: parts.map(q => q.id) }] },
      { id: 'open', verb: 'actuate', chapter: 'Build', base: { result: 'unit' }, parts: [{ occ: moving }], returns: true, motion }], titles));
  // A verified pivot: the door and its hinge turn about the screw, which stays with its washer and flexure.
  const pivoting = opened(project(stack('pivots-on', 'verified', 'bearing')));
  assert.deepEqual(refusals(pivoting), []);
  const op = must(must(pivoting.samples[0], 'sample').operations.get('open')?.[0], 'the opening');
  assert.deepEqual([...op.movers].sort(), ['door', 'hinge']);
  assert.ok(presentOf(op).includes('pin') && !op.movers.includes('pin'), 'the screw stays and is met');
  // The same stack recorded as a clamp holds the hinge to the frame: the opening is refused, as before.
  assert.match(refusals(opened(project(stack('fastens', 'verified', 'clamped')))).join(' '), /^PARTIAL_MOVER/);
  // An unverified pivot, a pivot about another axis, and a straight move keep the stack rigid.
  assert.match(refusals(opened(project(stack('pivots-on', 'checked', 'bearing')))).join(' '), /PARTIAL_MOVER/);
  assert.match(refusals(opened(project(stack('pivots-on', 'verified', 'bearing', [1, 0, 0])))).join(' '), /PARTIAL_MOVER/);
  assert.match(refusals(opened(project(stack('pivots-on', 'verified', 'bearing')), ['door', 'hinge'], { kind: 'translate', dir: '+x', distance: 30 })).join(' '), /PARTIAL_MOVER/);
  // The door stays screwed to its hinge: the hinge cannot turn without it.
  assert.match(refusals(opened(project(stack('pivots-on', 'verified', 'bearing')), ['hinge'])).join(' '), /door is joined onto what open moves/);
});

test('a machine taken apart from the assembled CAD down: the rest is derived, and a removed unit comes apart where its removal ends', () => {
  // A base, a lid on it, and the lid's screw. Authored from the whole machine: the lid comes off upward 100 mm, and its
  // screw comes out of it there. The base is never named: it is the rest, what no join takes.
  const parts: Part[] = [box('base', 'base', 0, 0, [60, 60, 10]), box('lid', 'lid', 0, 10, [60, 60, 10]), { id: 'screw', name: 'M3 screw', at: [0, 0, 17], size: [3, 3, 6], head: [0, 0, 1] }];
  const r3 = (v: readonly number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'rest', verb: 'given' },
    { id: 'lid', chapter: 'Prepare the lid', base: { part: { occ: ['lid'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ result: 'lid', how: { kind: 'place', dir: '+z', distance: 100 } }] },
  ], { lid: { title: 'Fit the screw' }, install: { title: 'Put the lid on' } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning).map(p => `${p.code} ${p.message}`), []);
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.nodes.get('rest')?.instances[0]?.startParts, ['base'], 'the rest is what no join takes');
  // The lid waits where its removal ends, though another chapter puts it on: its screw goes in there.
  assert.deepEqual(r3(sm.frames.get('lid#0')?.offset ?? [0, 0, 0]), [0, 0, 100]);
  const screw = must(sm.operations.get('lid')?.[0], 'the screw');
  assert.deepEqual(r3(screw.start.offset), [0, 0, 110]);
  assert.deepEqual(r3(screw.end.offset), [0, 0, 100]);
  // Put on, it plays its removal backwards from there: one leg, nothing pulled away first.
  const lid = must(sm.operations.get('install')?.[0], 'the lid');
  assert.deepEqual(lid.phases.map(ph => [r3(ph.from.offset), r3(ph.to.offset)]), [[[0, 0, 100], [0, 0, 0]]]);
  assert.equal(lid.fromBench, undefined);
  // An omitted duplicate representation is no part of the rest.
  const omitting = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  omitting.omitted.add('screw');
  const lidAlone = graphOf([{ id: 'rest', verb: 'given' }, { id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ part: { occ: ['lid'] }, how: { kind: 'place', dir: '+z', distance: 100 } }] }], { install: { title: 'Put the lid on' } });
  assert.deepEqual(must(buildModel(omitting, lidAlone).samples[0], 'sample').nodes.get('rest')?.instances[0]?.startParts, ['base']);
  // Taken apart to nothing, the rest is refused: the last part left is what the machine is built on.
  const nothingLeft = graphOf([{ id: 'rest', verb: 'given' }, { id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ part: { occ: ['base', 'lid', 'screw'] }, how: { kind: 'place', dir: '+z', distance: 100 } }] }], { install: { title: 'Put it all on' } });
  assert.ok(buildModel(project, nothingLeft).samples.flatMap(m => m.problems).some(p => p.code === 'REST_EMPTY' && !p.warning));
});

test('every graph has the rest of the machine: implicit without a given, taken off as {result: rest}, and accounting for every part no join takes', () => {
  // The machine of the test above, authored without writing its rest: the base is never named, so it is the rest.
  const parts: Part[] = [box('base', 'base', 0, 0, [60, 60, 10]), box('lid', 'lid', 0, 10, [60, 60, 10]), { id: 'screw', name: 'M3 screw', at: [0, 0, 17], size: [3, 3, 6], head: [0, 0, 1] }];
  const r3 = (v: readonly number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const lid = { id: 'lid', chapter: 'Prepare the lid', base: { part: { occ: ['lid'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] };
  const install = { id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ result: 'lid', how: { kind: 'place', dir: '+z', distance: 100 } }] };
  const steps = { lid: { title: 'Fit the screw' }, install: { title: 'Put the lid on' } };
  const implicit = graphOf([lid, install], steps);
  const model = buildModel(project, implicit);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning).map(p => `${p.code} ${p.message}`), []);
  assert.deepEqual(implicit.joins.map(j => j.id), ['lid', 'install'], 'the authored graph is never given the implicit rest');
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.nodes.get('rest')?.instances[0]?.startParts, ['base'], 'the implicit rest is what no join takes');
  assert.ok(model.walk.indexOf('rest') >= 0 && model.walk.indexOf('rest') < model.walk.indexOf('install'), 'walked before what is taken off it');
  // It is the same machine as the rest written out: the lid comes off it and goes back on the same way.
  const written = must(buildModel(project, graphOf([{ id: 'rest', verb: 'given' }, lid, install], steps)).samples[0], 'sample');
  const phases = (m: SampleModel): number[][][] => (m.operations.get('install') ?? []).flatMap(op => op.phases.map(ph => [r3(ph.from.offset), r3(ph.to.offset)]));
  assert.deepEqual(phases(sm), phases(written));
  assert.deepEqual(phases(sm), [[[0, 0, 100], [0, 0, 0]]]);
  assert.deepEqual(r3(sm.frames.get('lid#0')?.offset ?? [0, 0, 0]), r3(written.frames.get('lid#0')?.offset ?? [0, 0, 0]));
  // Invariant 3: the rest accounts for the base, and no step owes it.
  assert.deepEqual(checkInvariants(model, model.graph).violations.filter(v => v.invariant === 3).map(v => `${v.code} ${v.part ?? ''}`), []);
  // Where nothing takes from the rest, it adds nothing to the model, and still accounts for the base.
  const alone = buildModel(project, graphOf([lid], { lid: steps.lid }));
  assert.equal(alone.walk.includes('rest'), false);
  assert.equal(must(alone.samples[0], 'sample').owner.get('base'), undefined);
  assert.deepEqual(checkInvariants(alone, alone.graph).violations.filter(v => v.invariant === 3).map(v => `${v.code} ${v.part ?? ''}`), []);
  // Taken apart to nothing, the implicit rest is refused as the written one is.
  const nothingLeft = graphOf([{ id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ part: { occ: ['base', 'lid', 'screw'] }, how: { kind: 'place', dir: '+z', distance: 100 } }] }], { install: { title: 'Put it all on' } });
  assert.ok(buildModel(project, nothingLeft).samples.flatMap(m => m.problems).some(p => p.code === 'REST_EMPTY' && p.join === 'rest' && !p.warning));
});

test('a carriage moved in a represented bench copy brings its rail back into sight, and an instance left alone has nothing to teach', () => {
  const parts: Part[] = [box('r1', 'rail', 0, 0, [100, 10, 6]), box('c1', 'carriage', 0, 7, [20, 14, 8]),
    box('r2', 'rail', 300, 0, [100, 10, 6]), box('c2', 'carriage', 300, 7, [20, 14, 8])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const built = (moving: Json, returns = true) => buildModel(project, graphOf([
    { id: 'rail', chapter: 'Build', base: { part: { name: 'rail' } }, inputs: [{ part: { name: 'carriage' }, how: { kind: 'place', dir: [1, 0, 0], distance: 80 } }] },
    { id: 'slide', verb: 'actuate', chapter: 'Build', base: { result: 'rail' }, parts: [moving], returns, motion: { kind: 'translate', dir: '+x', distance: 30 } },
  ], { rail: { title: 'Fit the carriage', copies: 'Fit the other carriage' }, slide: { title: 'Slide the carriage', copies: 'Slide the other carriage' } }));
  const check = (moving: Json, expect: string[]) => {
    const model = built(moving), sm = must(model.samples[0], 'sample');
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    assert.deepEqual(sm.problems, []);
    const ops = sm.operations.get('slide') ?? [];
    assert.deepEqual([...new Set(ops.flatMap(op => op.movers))].sort(), expect);
    for (const op of ops) {
      const rail = op.movers.includes('c2') ? 'r2' : 'r1';
      assert.ok(presentOf(op).includes(rail), `${op.movers.join()} is met by its retained ${rail}`);
      const step = model.steps.find(st => st.join === 'slide' && st.kind === 'taught' && sm.states.get(st.key)?.played?.partsAfter.includes(rail));
      const state = sm.states.get(must(step, `the step moving ${op.movers.join()}`).key);
      assert.ok(state?.start.has(rail) && state.finish.has(rail), `${rail} is in sight while its carriage moves`);
    }
    assert.deepEqual(violations(model).filter(v => v.startsWith('2:')), []);
  };
  check({ name: 'carriage' }, ['c1', 'c2']);
  check({ occ: ['c1'] }, ['c1']);
  check({ occ: ['c2'] }, ['c2']);
  // Take the represented second unit back as real parts and leave its carriage displaced.
  const model = built({ occ: ['c2'] }, false), compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc, model.graph, { model })), []);
  const context = gateContext(compiled.doc, model.graph, { model });
  assert.ok(Object.values(context.seq.stageTimelines ?? {}).some(stage => JSON.stringify(stage).includes('tmpdup|')), 'a real represented-copy handoff');
  const finish = must(context.records.find(r => r.segment.stepKey === 'js_slide'), 'copy handoff').finish;
  assert.ok(finish.visible.includes('occ|r2') && finish.visible.includes('occ|c2'));
  assert.deepEqual(finish.pose['occ|c2'], add((finish.pose['occ|r2'] ?? [0, 0, 0]) as Vec3, [30, 0, 0]));
  const broken = structuredClone(compiled.doc) as unknown as Doc;
  const track = must(tracksOf(broken, 'js_slide').find(t => t.channel === 'translation' && t.target === 'occ|c2'), 'copied carriage');
  track.to = [...track.from];
  assert.ok(checkOffsets(gateContext(broken, model.graph, { model })).some(p => p.code === 'RESULT_SPLIT' && p.step === 'js_slide' && p.part === 'occ|c2'));
});

test('identical hardware brought together loads as the shipped staggered magazine, one piece at a time', () => {
  const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 20, 10]),
    { id: 's0', name: 'M3 screw', at: [-30, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }, { id: 's1', name: 'M3 screw', at: [30, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const rowOf = (teaching?: Json): Track[] => {
    const graph = graphOf([{ id: 'rows', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['s0', 's1'] }, how: { kind: 'screw', distance: 10 }, together: true }] }], { rows: { title: 'Secure the plate', ...(teaching ? { teaching } : {}) } });
    const compiled = compileGraph(buildModel(project, graph));
    assert.deepEqual(compiled.errors, []);
    return tracksOf(compiled.doc as unknown as Doc, 'js_rows').filter(t => t.channel === 'translation');
  };
  // Two of one screw: a magazine of a row of screws, a slot each, staggered by the beat, in checked order.
  const row = rowOf();
  assert.equal(row.length, 2);
  for (const t of row) assert.deepEqual(t.behaviors, { magazine: true, screwIn: true, staggerMs: 500, manualOrder: true, participantOrder: ['occ|s0', 'occ|s1'] });
  assert.equal(new Set(row.map(t => t.xf)).size, 1);
  assert.equal(new Set(row.map(t => t.set)).size, 2, 'a slot each');
  // Taught out of a magazine they are plain staggered moves: still one at a time, never at once.
  for (const t of rowOf({ batches: [], magazine: false })) assert.deepEqual(t.behaviors, { screwIn: true, staggerMs: 500 });
});

test('a tool stands in for a part at its seat, and the part pushes it out as it goes in', () => {
  // A block, a ring beside the pin's seat, and the pin: a stand-in for the pin goes in from below, the ring is placed
  // while it stands there, then the pin comes from above and pushes it out downward, both at once.
  const parts: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20]), box('ring', 'ring', 0, 30, [10, 10, 2])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'ring', base: { result: 'guide' }, inputs: [{ part: { occ: ['ring'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'push', base: { result: 'ring' }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 } }] },
  ], { guide: { title: 'Insert a temporary guide' }, ring: { title: 'Place the ring' }, push: { title: 'Push out the guide with the pin' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.problems, []);
  // The stand-in is there for the work done while it stands: the ring's checks meet it.
  assert.ok(presentOf(must(sm.operations.get('ring')?.[0], 'ring op')).includes('pin~guide'));
  // The pin and its stand-in move at once, each out of the other's way at rest, swept against each other.
  const push = must(sm.operations.get('push'), 'push ops');
  const pin = must(push.find(op => op.movers.includes('pin')), 'pin op'), leave = must(push.find(op => op.kind === 'leave'), 'leave op');
  assert.equal(pin.order, leave.order);
  assert.ok(!presentOf(pin).includes('pin~guide') && !presentOf(leave).includes('pin'));
  assert.ok(pin.concurrent?.some(c => c.movers.includes('pin~guide')), 'the pin is swept against its stand-in moving away');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc & { seq: { stageTimelines: Record<string, { narrationDuplicates?: Json[]; initial: { pose: Record<string, number[]> } }> } };
  const token = 'tmpdup|tool-pin-guide';
  const motion = (step: string): number[][] => tracksOf(doc, step).filter(t => t.target === token).map(t => [...t.from, ...t.to]);
  assert.deepEqual(motion('js_guide'), [[0, 0, -40, 0, 0, 0]]);
  assert.deepEqual(motion('js_push'), [[0, 0, 0, 0, 0, -40]]);
  assert.ok(tracksOf(doc, 'js_push').some(t => t.target === 'occ|pin'));
  // The Builder clones it from the pin where the pin stands when the guide step starts: offset back to the seat.
  const stage = must(Object.values(doc.seq.stageTimelines)[0], 'stage');
  const pattern = must(stage.narrationDuplicates?.find(n => n['id'] === 'tool-pin-guide'), 'stand-in pattern');
  assert.deepEqual([pattern['sourceTarget'], pattern['createdAtStepKey'], pattern['copies']], ['occ|pin', 'js_guide', 1]);
  const at = stage.initial.pose['occ|pin'] ?? [0, 0, 0];
  assert.deepEqual((pattern['offset'] as number[]).map((v, i) => v + (at[i] ?? 0) + 0), [0, 0, 0]);
  // A tool stands in for parts only.
  const problems: Problem[] = [];
  normalizeJoin({ id: 't', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ result: 'guide', how: { kind: 'place', dir: [0, 0, 1], distance: 100 } }] }, problems);
  assert.ok(problems.some(p => p.code === 'BAD_SHAPE'));
});

test('a part goes in short of its seat, a tool stands in for it there, and a push drives it home pushing the tool out', () => {
  // Tensioner assembly: the standoff goes in short from below, a temporary guide stands at its seat from above, a
  // ring stacks onto the guide, then the standoff is pushed home and pushes the guide out upward, both at once.
  const parts: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20]), box('ring', 'ring', 0, 30, [10, 10, 2])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'pin', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, short: 25 }] },
    { id: 'guide', verb: 'tool', base: { result: 'pin' }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 40 } }] },
    { id: 'ring', base: { result: 'guide' }, inputs: [{ part: { occ: ['ring'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'home', verb: 'push', base: { result: 'ring' }, parts: [{ occ: ['pin'] }] },
  ], { pin: { title: 'Insert the pin' }, guide: { title: 'Insert a temporary guide' }, ring: { title: 'Place the ring' }, home: { title: 'Push out the guide with the pin' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.problems, []);
  // The pin stops 25 mm short, from where its approach starts, and stands there while the guide and the ring go in.
  const rel = (op: { frame: number[] }, v: number[]): number[] => v.map((x, i) => Math.round((x - (op.frame[i] ?? 0)) * 1e6) / 1e6 + 0);
  const short = must(sm.operations.get('pin')?.[0], 'pin op');
  assert.deepEqual([rel(short, short.start.offset), rel(short, short.end.offset)], [[0, 0, -40], [0, 0, -25]]);
  assert.ok(presentOf(must(sm.operations.get('ring')?.[0], 'ring op')).includes('pin~guide'));
  // The push drives it home from there, in the same window as its stand-in leaving, swept against it.
  const push = must(sm.operations.get('home'), 'push ops');
  const pin = must(push.find(op => op.kind === 'push'), 'push op'), leave = must(push.find(op => op.kind === 'leave'), 'leave op');
  assert.deepEqual([rel(pin, pin.start.offset), rel(pin, pin.end.offset)], [[0, 0, -25], [0, 0, 0]]);
  assert.equal(pin.order, leave.order);
  assert.ok(pin.concurrent?.some(c => c.movers.includes('pin~guide')), 'the pin is swept against its stand-in moving away');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  const motion = (step: string, target: string): number[][] => tracksOf(doc, step).filter(t => t.target === target).map(t => [...t.from, ...t.to]);
  assert.deepEqual(motion('js_pin', 'occ|pin'), [[0, 0, -40, 0, 0, -25]]);
  assert.deepEqual(motion('js_home', 'occ|pin'), [[0, 0, -25, 0, 0, 0]]);
  assert.deepEqual(motion('js_home', 'tmpdup|tool-pin-guide'), [[0, 0, 0, 0, 0, 40]]);
  // Only what went in short is pushed home. short needs a straight or path input that is not held, short of its start.
  const notShort = buildModel(project, graphOf([
    { id: 'pin', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'home', verb: 'push', base: { result: 'pin' }, parts: [{ occ: ['pin'] }] },
  ], { pin: { title: 'Insert the pin' }, home: { title: 'Push the pin home' } }));
  assert.ok([...notShort.problems, ...notShort.samples.flatMap(m => m.problems)].some(p => p.code === 'NOT_SHORT'));
  for (const join of [
    { id: 'a', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 }, short: 25 }] },
    { id: 'b', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'screw', dir: [0, 0, -1], distance: 20 }, short: 5 }] },
    { id: 'c', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 20 }, held: true, short: 5 }] },
    { id: 'd', verb: 'push', base: { part: { occ: ['block'] } }, parts: [{ occ: ['pin'] }] },
  ]) {
    const problems: Problem[] = [];
    normalizeJoin(join, problems);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE'), join.id);
  }
});

test('pushes and stand-ins: every pair in a window is swept, a short unit goes home whole, a path stops on its last leg', () => {
  // Two different pins and their stand-ins in one together input: each pin is swept against both leaving stand-ins.
  const pins: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pinA', 'pin', 0, 10, [4, 4, 20]), box('pinB', 'dowel', 10, 10, [4, 4, 20])];
  const both = buildModel(design(pins, [{ params: { size: 'one' }, parts: pins.map(p => p.id) }]), graphOf([
    { id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pinA', 'pinB'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ: ['pinA', 'pinB'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 }, together: true }] },
  ], { guide: { title: 'Insert the guides' }, push: { title: 'Push out the guides with the pins' } }));
  assert.deepEqual(both.problems.filter(p => !p.warning), []);
  for (const pin of ['pinA', 'pinB']) {
    const op = must(must(both.samples[0], 'sample').operations.get('push')?.find(o => o.movers.includes(pin)), pin);
    assert.deepEqual((op.concurrent ?? []).flatMap(c => c.movers).sort(), ['pinA~guide', 'pinB~guide'], `${pin} meets both stand-ins on their way out`);
  }
  // Two of one pin brought together go in one after another: each in its own window, with only its own stand-in leaving
  // (a cap after them keeps the second pin played, not shown done as a copy of the first).
  const twins = [...pins.map(p => p.id === 'pinB' ? { ...p, name: 'pin' } : p), box('cap', 'cap', 30, 25, [6, 6, 2])];
  const apart = buildModel(design(twins, [{ params: { size: 'one' }, parts: twins.map(p => p.id) }]), graphOf([
    { id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pinA', 'pinB'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ: ['pinA', 'pinB'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 }, together: true }, { part: { occ: ['cap'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { guide: { title: 'Insert the guides' }, push: { title: 'Push out the guides with the pins' } }));
  assert.deepEqual(apart.problems.filter(p => !p.warning), []);
  const pushes = must(must(apart.samples[0], 'sample').operations.get('push'), 'push ops');
  for (const pin of ['pinA', 'pinB']) {
    const op = must(pushes.find(o => o.movers.includes(pin)), pin), leave = must(pushes.find(o => o.movers.includes(`${pin}~guide`)), `${pin}~guide`);
    assert.equal(op.order, leave.order, `${pin} pushes its own stand-in out`);
    assert.deepEqual((op.concurrent ?? []).flatMap(c => c.movers), [`${pin}~guide`], `${pin} meets only its own stand-in`);
  }
  assert.notEqual(must(pushes.find(o => o.movers.includes('pinA')), 'pinA').order, must(pushes.find(o => o.movers.includes('pinB')), 'pinB').order, 'one pin after the other');
  // The native geometry loads a stand-in from its real part's CAD source, as an instance of its own.
  const sources = new Map([['pinA', { file: 'a.step', path: 'root/pinA' }]]);
  assert.deepEqual(sourceOf(sources, 'pinA~guide'), { file: 'a.step', path: 'root/pinA' });
  assert.equal(sourceOf(sources, 'pinB~guide'), undefined);
  // A unit that went in short goes home whole, though the push names one of its parts.
  const parts: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20]), box('ring', 'ring', 0, 21, [10, 10, 2])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const unit = buildModel(project, graphOf([
    { id: 'sub', base: { part: { occ: ['pin'] } }, inputs: [{ part: { occ: ['ring'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'ins', base: { part: { occ: ['block'] } }, inputs: [{ result: 'sub', how: { kind: 'place', dir: [0, 0, -1], distance: 40 }, short: 25 }] },
    { id: 'home', verb: 'push', base: { result: 'ins' }, parts: [{ occ: ['pin'] }] },
  ], { sub: { title: 'Fit the ring' }, ins: { title: 'Insert the pin' }, home: { title: 'Push the pin home' } }));
  assert.deepEqual(unit.problems.filter(p => !p.warning), []);
  assert.deepEqual(must(must(unit.samples[0], 'sample').operations.get('home')?.[0], 'push').movers.sort(), ['pin', 'ring']);
  // On a path it stops on its last leg into the seat, and the push drives it from there.
  const path = buildModel(project, graphOf([
    { id: 'pin', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'path', via: [[10, 0, -40], [0, 0, -30]] }, short: 10 }] },
    { id: 'ring', base: { result: 'pin' }, inputs: [{ part: { occ: ['ring'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'home', verb: 'push', base: { result: 'ring' }, parts: [{ occ: ['pin'] }] },
  ], { pin: { title: 'Insert the pin' }, ring: { title: 'Fit the ring' }, home: { title: 'Push the pin home' } }));
  const sm = must(path.samples[0], 'sample');
  const rel = (op: { frame: number[] }, v: number[]): number[] => v.map((x, i) => Math.round((x - (op.frame[i] ?? 0)) * 1e6) / 1e6 + 0);
  const stop = must(sm.operations.get('pin')?.[0], 'path op'), home = must(sm.operations.get('home')?.[0], 'push op');
  assert.deepEqual(rel(stop, stop.end.offset), [0, 0, -10]);
  assert.deepEqual([rel(home, home.start.offset), rel(home, home.end.offset)], [[0, 0, -10], [0, 0, 0]]);
  // Short past the start of the last leg is refused.
  const far = buildModel(project, graphOf([{ id: 'pin', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'path', via: [[10, 0, -40], [0, 0, -8]] }, short: 10 }] }], { pin: { title: 'Insert the pin' } }));
  assert.ok([...far.problems, ...far.samples.flatMap(m => m.problems)].some(p => p.code === 'BAD_SHAPE' && /short/.test(p.message)));
});

test('a state step after a push-out keeps the scene without the stand-in, and an unknown smart descriptor is refused', () => {
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { manuals: { manifest: 'variants/projects/manuals/manifest.json', smartObjects: 'variants/projects/manuals/smart_objects.json' } } }));
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'manuals', 'smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: {
    'test/belt-v1': { kind: 'belt', model: 'test', buildCells: { mount: { E: 'need' } }, states: { start: {}, wrapped: {}, tight: {} } },
  } }));
  const parts: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20])];
  const project = design(parts, [{ params: { mount: 'E' }, parts: parts.map(p => p.id) }]);
  const joins = [
    { id: 'guide', verb: 'tool', chapter: 'Assemble', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'push', chapter: 'Assemble', base: { result: 'guide' }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 } }] },
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Assemble' },
    { id: 'wrap', verb: 'state', sets: { belt: 'wrapped' }, chapter: 'Assemble', walk: { after: 'push' } },
  ];
  const titles = { guide: { title: 'Insert the guide' }, push: { title: 'Push out the guide with the pin' }, wrap: { title: 'Wrap the belt' } };
  const model = buildModel(project, graphOf(joins, titles));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const states = must(model.samples[0], 'sample').states;
  assert.ok(must(states.get('js_push'), 'push').finish.has('pin~guide'), 'the push ends with its stand-in where it left to');
  const wrap = must(states.get('js_wrap'), 'wrap');
  assert.ok(!wrap.start.has('pin~guide') && !wrap.finish.has('pin~guide') && wrap.start.has('pin'), 'the state step keeps the scene without the stand-in');
  // A misspelled descriptor is refused, not read as absent from the configuration.
  const unknown = buildModel(project, graphOf(joins.map(j => j.id === 'belt' ? { ...j, descriptor: 'test/belt-v9' } : j), titles));
  assert.ok(unknown.problems.some(p => p.code === 'UNKNOWN_SMART' && p.join === 'belt'));
});

test('round 2: a tool lifecycle holds the invariants, deferred copies are shown, a belt spans stages, a tool path stops short', async () => {
  // A guide, its pin pushing it out, then a ring on top: every invariant holds through the whole lifecycle.
  const pinParts: Part[] = [box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20]), box('ring', 'ring', 0, 21, [10, 10, 2])];
  const pins = design(pinParts, [{ params: { size: 'one' }, parts: pinParts.map(p => p.id) }]);
  const life = buildModel(pins, graphOf([
    { id: 'guide', verb: 'tool', chapter: 'Build', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'push', chapter: 'Build', base: { result: 'guide' }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 } }] },
    { id: 'ring', chapter: 'Build', base: { result: 'push' }, inputs: [{ part: { occ: ['ring'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { guide: { title: 'Insert the guide' }, push: { title: 'Push out the guide with the pin' }, ring: { title: 'Fit the ring' } }));
  assert.deepEqual(life.problems.filter(p => !p.warning), []);
  assert.deepEqual(violations(life), [], 'named by its tool, its departure no unit move, gone once pushed out');
  // The emitted document is one the Builder accepts: valid copy ids, and the stand-in in no stage entry state.
  const { sequenceDocProblems } = await import('../../server/sequence/validate.ts');
  const lifeDoc = compileGraph(life);
  assert.deepEqual(lifeDoc.errors, []);
  assert.deepEqual(sequenceDocProblems(lifeDoc.doc), []);
  // Two identical bodies with their cargo, then their nuts in the same chapter: the cargo copies show with the nuts'.
  const unitParts: Part[] = [0, 50].flatMap((x, i) => [box(`body${i}`, 'body', x, 0, [20, 20, 10]), box(`cargo${i}`, 'cargo', x, 7, [6, 6, 4]), box(`nut${i}`, 'nut', x, 10, [4, 4, 2])]);
  const units = buildModel(design(unitParts, [{ params: { size: 'one' }, parts: unitParts.map(p => p.id) }]), graphOf([
    { id: 'prep', chapter: 'Build', base: { part: { name: 'body' } }, inputs: [{ part: { name: 'cargo' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'nuts', chapter: 'Build', base: { result: 'prep' }, inputs: [{ part: { name: 'nut' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { prep: { title: 'Fit the cargo' }, nuts: { title: 'Fit the nuts', copies: 'Build the second body' } }));
  assert.ok(!units.steps.some(s => s.join === 'prep' && s.kind === 'copies'), 'deferred to the continuation');
  assert.deepEqual(violations(units), [], 'the continuation shows the copies done');
  // A belt set in two chapters: one record per stage, the later one starting where the first left it.
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { manuals: { manifest: 'variants/projects/manuals/manifest.json', smartObjects: 'variants/projects/manuals/smart_objects.json' } } }));
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'manuals', 'smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: {
    'test/belt-v1': { kind: 'belt', model: 'test', buildCells: { mount: { E: 'need' } }, states: { start: {}, wrapped: {}, tight: {} } },
  } }));
  const beltParts: Part[] = [box('plate', 'plate', 0, 0, [100, 40, 4]), box('lid', 'lid', 0, 4, [20, 20, 4])];
  const belts = buildModel(design(beltParts, [{ params: { mount: 'E' }, parts: beltParts.map(p => p.id) }]), graphOf([
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Wrap' },
    { id: 'wrap', verb: 'state', sets: { belt: 'wrapped' }, chapter: 'Wrap' },
    { id: 'lid', chapter: 'Close', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['lid'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'tighten', verb: 'state', sets: { belt: 'tight' }, chapter: 'Close', walk: { after: 'lid' } },
  ], { wrap: { title: 'Wrap the belt' }, lid: { title: 'Fit the lid' }, tighten: { title: 'Tighten the belt' } }));
  const compiled = compileGraph(belts);
  assert.deepEqual(compiled.errors, []);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  const seq = (compiled.doc as unknown as { seq: { stageOrder: string[]; stageTimelines: Record<string, { smartObjects?: { id: string; initialState: string; stepStates: Record<string, string> }[] }> } }).seq;
  assert.deepEqual(validateStageTimelineSequence(seq), []);
  const records = seq.stageOrder.map(id => (seq.stageTimelines[id]?.smartObjects ?? []).map(r => `${r.id}:${r.initialState}:${Object.values(r.stepStates).join(',')}`));
  assert.deepEqual(records, [['belt:start:wrapped'], ['belt-2:wrapped:tight']]);
  // Two belts, belt and belt-2, both set again in the later chapter: no record takes another object's target.
  const pair = compileGraph(buildModel(design(beltParts, [{ params: { mount: 'E' }, parts: beltParts.map(p => p.id) }]), graphOf([
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Wrap' },
    { id: 'belt-2', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Wrap' },
    { id: 'wrap', verb: 'state', sets: { belt: 'wrapped', 'belt-2': 'wrapped' }, chapter: 'Wrap' },
    { id: 'lid', chapter: 'Close', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['lid'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'tighten', verb: 'state', sets: { belt: 'tight', 'belt-2': 'tight' }, chapter: 'Close', walk: { after: 'lid' } },
  ], { wrap: { title: 'Wrap the belts' }, lid: { title: 'Fit the lid' }, tighten: { title: 'Tighten the belts' } })));
  assert.deepEqual(pair.errors, []);
  const pairSeq = (pair.doc as unknown as { seq: typeof seq }).seq;
  assert.deepEqual(validateStageTimelineSequence(pairSeq), []);
  const ids = pairSeq.stageOrder.flatMap(id => (pairSeq.stageTimelines[id]?.smartObjects ?? []).map(r => r.id));
  assert.equal(new Set(ids).size, ids.length, ids.join(' '));
  // A stand-in on a path stops short on its last leg.
  const path2 = buildModel(pins, graphOf([
    { id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'path', via: [[10, 0, 40], [0, 0, 20]] }, short: 5 }] },
  ], { guide: { title: 'Insert the guide' } }));
  const op = must(must(path2.samples[0], 'sample').operations.get('guide')?.[0], 'stand-in op');
  assert.deepEqual(op.end.offset.map((v, i) => Math.round((v - (op.frame[i] ?? 0)) * 1e6) / 1e6 + 0), [0, 0, 5]);
  assert.ok(op.phases.length >= 2, 'it follows its path');
  assert.deepEqual(sequenceDocProblems(compileGraph(path2).doc), []);
  // Two stand-ins whose part and tool names join to the same text, (pin, a-b) and (pin-a, b), stay two targets.
  const ambiguous: Part[] = [{ id: 'block', name: 'block', at: [40, 0, 0], size: [4, 4, 10] }, { id: 'pin', name: 'pin', at: [0, 0, 0], size: [4, 4, 10] }, { id: 'pin-a', name: 'pin', at: [20, 0, 0], size: [4, 4, 10] }];
  const twin = compileGraph(buildModel(design(ambiguous, [{ params: { size: 'one' }, parts: ambiguous.map(p => p.id) }]), graphOf([
    { id: 'a-b', verb: 'tool', chapter: 'Build', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'b', verb: 'tool', chapter: 'Build', base: { result: 'a-b' }, inputs: [{ part: { occ: ['pin-a'] }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'finish', chapter: 'Build', base: { result: 'b' }, inputs: [{ part: { occ: ['pin', 'pin-a'] }, how: { kind: 'place', dir: '-z', distance: 25 }, together: true }] },
  ], { 'a-b': { title: 'Insert the first guide' }, b: { title: 'Insert the second guide' }, finish: { title: 'Push the pins home' } })));
  assert.deepEqual(twin.errors, []);
  assert.deepEqual(sequenceDocProblems(twin.doc), []);
  const twinStage = Object.values((twin.doc as unknown as { seq: { stageTimelines: Record<string, { narrationDuplicates?: { id: string }[] }> } }).seq.stageTimelines)[0];
  const standIns = (twinStage?.narrationDuplicates ?? []).map(n => n.id);
  assert.equal(new Set(standIns).size, 2, standIns.join(' '));
});

test('a threaded part with an axis and no head side screws on along the direction its input names', () => {
  // A spacer threaded onto a lead screw: its fact has an axis, no head side.
  const parts: Part[] = [box('lead', 'lead screw', 0, 0, [8, 8, 100]), { id: 'spacer', name: 'axial spacer', at: [0, 0, 20], size: [12, 12, 6], axis: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const join = (how: Json): Json[] => [{ id: 'thread', base: { part: { occ: ['lead'] } }, inputs: [{ part: { occ: ['spacer'] }, how }] }];
  const model = buildModel(project, graphOf(join({ kind: 'screw', dir: 'axis', distance: 40 }), { thread: { title: 'Thread on the spacer' } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), []);
  const arrival = must(must(model.samples[0], 'sample').nodes.get('thread')?.instances[0]?.arrivals[0], 'arrival');
  assert.deepEqual([arrival.dir, arrival.screw], [[0, 0, 1], true], 'along its axis, turning');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_thread').some(t => (t.behaviors as { screwIn?: boolean } | undefined)?.screwIn), 'it spins on');
  // Without a direction, or across its axis, it is refused.
  const codes = (how: Json): string[] => buildModel(project, graphOf(join(how), { thread: { title: 'Thread on the spacer' } })).samples.flatMap(m => m.problems).map(p => p.code);
  assert.ok(codes({ kind: 'screw', distance: 40 }).includes('NOT_A_FASTENER'));
  assert.ok(codes({ kind: 'screw', dir: '+x', distance: 40 }).includes('FASTENER_OFF_AXIS'));
});

test('a hex nut threaded onto a screw is a fastener driven on from the screw tip: a headless part that threads onto nothing is refused', () => {
  // A plate held between a screw (its head side up) and the hex nut on its tip, a boss the screw also threads into
  // (larger than the screw: structure), and a pad no screw threads into.
  const parts: Part[] = [box('plate', 'plate', 0, 0, [40, 40, 4]), { id: 'screw', name: 'M3x8 SHCS', at: [0, 0, 1], size: [3, 3, 10], head: [0, 0, 1] },
    { id: 'nut', name: 'M3 hex nut', at: [0, 0, -3.2], size: [5.5, 6.3, 2.4] }, box('boss', 'boss', 0, -14, [20, 20, 20]), box('pad', 'VHB pad', 30, 3, [10, 10, 1])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const fastens = (id: string, members: [string, string][]): Connection => ({ id, kind: 'fastens', status: 'verified', members: members.map(([occId, role]) => ({ occId, role })), axis: [0, 0, 1], pattern: '' });
  const connections = [fastens('nut', [['screw', 'fastener'], ['plate', 'clamped'], ['nut', 'threaded-into']]), fastens('boss', [['screw', 'fastener'], ['boss', 'threaded-into']])];
  const connectionsOf = new Map<string, Connection[]>();
  for (const c of connections) for (const m of c.members) connectionsOf.set(m.occId, [...(connectionsOf.get(m.occId) ?? []), c]);
  Object.assign(project, { connections, connectionsOf });
  threadedNutFacts(project.occ, connections, connectionsOf);
  assert.deepEqual(project.occ.get('nut')?.fastener, { axis: [-0, -0, -1], head: null, threadedOnto: 'M3x8 SHCS' }, 'its bore axis, toward the screw tip, no head side');
  assert.equal(project.occ.get('boss')?.fastener, null, 'a part larger than its screw is structure');
  const join = (how: Json, part = 'nut'): Json[] => [{ id: 'fasten', base: { part: { occ: ['plate'] } }, inputs: [
    { part: { occ: ['screw'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 }, held: true }, { part: { occ: [part] }, how }] }];
  const title = { fasten: { title: 'Fasten the plate' } };
  for (const how of [{ kind: 'screw', distance: 10 }, { kind: 'screw', dir: 'axis', distance: 10 }]) {
    const model = buildModel(project, graphOf(join(how), title));
    assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), [], JSON.stringify(how));
    const arrival = must(must(model.samples[0], 'sample').nodes.get('fasten')?.instances[0]?.arrivals[1], 'arrival');
    near(must(arrival.dir, 'dir'), [0, 0, -1], 1e-9, 'driven on along the bolt axis from the tip side');
    assert.equal(arrival.screw, true, 'turning');
    const compiled = compileGraph(model);
    assert.deepEqual(compiled.errors, []);
    assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_fasten_b2').some(t => t.target === 'occ|nut' && (t.behaviors as { screwIn?: boolean } | undefined)?.screwIn), 'it spins on');
  }
  // The nut's fastener is read from its screw: a finding's identity stays the one it had before the nut had it, so an
  // acceptance stored under it still binds.
  const fixed = buildModel(project, graphOf([...join({ kind: 'screw', distance: 10 }), { id: 'pad', base: { result: 'fasten' }, inputs: [{ part: { occ: ['pad'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] }], { ...title, pad: { title: 'Stick on the pad' } }));
  const sample = must(fixed.samples[0], 'sample'), catalog = { key: 'test', missing: new Map<string, string>(), solids: new Map() };
  // A later operation the nut stands in, seated: its findings are keyed by every part in the scene.
  const identities = (): string[] => playedOperations(sample, 'pad').map(op => { assert.ok(presentOf(op).includes('nut'), 'the nut is in the scene'); return operationIdentity(project, sample, catalog, op); });
  const withNut = identities(), nutFacts = project.occ.get('nut')?.fastener;
  must(project.occ.get('nut'), 'nut').fastener = null;
  assert.deepEqual(identities(), withNut, 'the identity ignores the fastener a nut reads from its screw');
  must(project.occ.get('nut'), 'nut').fastener = nutFacts ?? null;
  const codes = (how: Json, part = 'nut'): string[] => buildModel(project, graphOf(join(how, part), title)).samples.flatMap(m => m.problems).map(p => p.code);
  assert.ok(codes({ kind: 'screw', dir: '+x', distance: 10 }).includes('FASTENER_OFF_AXIS'));
  assert.ok(codes({ kind: 'screw', distance: 10 }, 'pad').includes('NOT_A_FASTENER'), 'a headless part no screw threads onto is not screwed');
  assert.ok(codes({ kind: 'screw', distance: 10 }, 'boss').includes('NOT_A_FASTENER'), 'nor is the structure a screw threads into');
  // The part of an input with nothing to play does not withhold the others: the nut goes on beside a pad that cannot
  // be screwed, and the screw comes along its path beside a pad with no head side to read the path from.
  const arrived = (second: Json): string[] => must(must(buildModel(project, graphOf([{ id: 'fasten', base: { part: { occ: ['plate'] } }, inputs: [second] }], title)).samples[0], 'sample').nodes.get('fasten')?.instances[0], 'instance').arrivals.flatMap(a => a.occ);
  assert.deepEqual(arrived({ part: { occ: ['pad', 'nut'] }, how: { kind: 'screw', distance: 10 } }), ['nut']);
  assert.deepEqual(arrived({ part: { occ: ['pad', 'screw'] }, how: { kind: 'path', via: [[{ dir: 'head', distance: 10 }]] } }), ['screw']);
});

test('a whole unit rocks in: held tilted along its path, levelled at its last approach point, then slid flat into the seat', () => {
  // A carrier with its cargo, installed whole beside a frame: in tilted at Y+30, carried to Y+5, levelled there, slid 5 mm.
  const parts: Part[] = [box('frame', 'frame', 0, 0, [200, 20, 20]), { id: 'carrier', name: 'carrier', at: [0, 40, 0], size: [60, 20, 10] }, { id: 'nut', name: 'nut', at: [0, 40, 7], size: [6, 6, 4] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const rock = { axis: '+x', angle: 30, pivot: { part: { occ: ['carrier'] }, at: [0.5, 0, 0.5] }, slideIn: true };
  const graph = graphOf([
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'carrier', name: 'Carrier', chapter: 'Prepare', base: { part: { occ: ['carrier'] } }, inputs: [{ part: { occ: ['nut'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'carrier', how: { kind: 'path', via: [[0, 30, 0], [0, 5, 0]], rock } }] },
  ], { carrier: { title: 'Prepare the carrier' }, mount: { title: 'Mount the carrier' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  const op = must(sm.operations.get('mount')?.[0], 'the mount operation');
  assert.deepEqual([...op.movers].sort(), ['carrier', 'nut'], 'one owner for the unit and its cargo');
  const tilt = 30 * Math.PI / 180;
  assert.deepEqual(op.phases.map(ph => [ph.kind, ph.label, ph.from.offset.map(v => Math.round(v * 1e6) / 1e6 + 0), Math.round(ph.from.angle * 1e6) / 1e6, ph.to.offset.map(v => Math.round(v * 1e6) / 1e6 + 0), Math.round(ph.to.angle * 1e6) / 1e6]), [
    ['line', 'carried held tilted', [0, 30, 0], Math.round(tilt * 1e6) / 1e6, [0, 5, 0], Math.round(tilt * 1e6) / 1e6],
    ['turn', 'levelled clear of the seat', [0, 5, 0], Math.round(tilt * 1e6) / 1e6, [0, 5, 0], 0],
    ['line', 'slid flat into the seat', [0, 5, 0], 0, [0, 0, 0], 0],
  ]);
  assert.ok(op.hinge && op.hinge.through.includes('carrier'), 'turned about the carrier\'s own pivot');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  // The cargo plays exactly the carrier's motion: the same translations and turns, in one transform.
  const tracks = Object.values((compiled.doc as unknown as Doc).seq.stageTimelines).flatMap(st => st.segments).filter(sg => sg.stepKey.startsWith('js_mount')).flatMap(sg => sg.tracks);
  const of = (target: string) => tracks.filter(t => t.target === target).map(t => [t.channel, JSON.stringify(t.from), JSON.stringify(t.to), t.xf]);
  assert.ok(of('occ|carrier').length >= 3, JSON.stringify(of('occ|carrier')));
  assert.deepEqual(of('occ|nut').map(t => t.slice(0, 3)), of('occ|carrier').map(t => t.slice(0, 3)));
  // Coupled and slideIn together are refused, and a unit cannot rock without an approach to level at.
  const problems: Problem[] = [];
  normalizeJoin({ id: 'bad', base: { result: 'frame' }, inputs: [{ result: 'carrier', how: { kind: 'path', via: [[0, 30, 0]], rock: { ...rock, coupled: true } } }] }, problems);
  assert.ok(problems.some(p => p.message.includes('not both')), JSON.stringify(problems));
  // Prepared in the same chapter, the carrier waits in sight where it was built: it is tilted there, a played and
  // checked turn, before it is carried held tilted. It never snaps into the tilt.
  const sameChapter = buildModel(project, graphOf(graph.joins.map(j => j.id === 'carrier' ? { ...j, chapter: 'Mount' } : j) as unknown as Json[], { carrier: { title: 'Prepare the carrier' }, mount: { title: 'Mount the carrier' } }));
  const waiting = must(must(sameChapter.samples[0], 'sample').operations.get('mount')?.[0], 'the mount operation');
  const firstPhase = must(waiting.phases[0], 'the first phase');
  assert.deepEqual([firstPhase.kind, firstPhase.label, Math.round(firstPhase.from.angle * 1e6) / 1e6, Math.round(firstPhase.to.angle * 1e6) / 1e6], ['turn', 'tilted where it waits', 0, Math.round(tilt * 1e6) / 1e6]);
  assert.deepEqual(firstPhase.from.offset, firstPhase.to.offset, 'turned in place where it waits');
});

test('one later head can carry its own reasoned camera: its view and focus, the first head carrying on the camera before it', async () => {
  const sideways: Part[] = parts.map(p => p.id === 'screw2' ? { ...p, at: [25, 0, 0], size: [20, 3, 3], head: [1, 0, 0] } : p);
  const project = design(sideways, [mounts[1] as typeof mounts[number]]);
  const joins: Json[] = [{ id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [
    { part: { occ: ['screw1'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } },
    { part: { occ: ['screw2'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 40 } },
  ] }];
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const view = must(groundViews('BOTTOM')[3], 'a standing view');
  const presentation = (camera?: Json): Json => ({ heater: { title: 'Insert the screws', heads: ['Insert the side screw'], ...(camera ? { camera } : {}) } });
  const compiled = compileGraph(buildModel(project, graphOf(joins, presentation({ heads: { 1: { view, focus: [{ part: { occ: ['screw2'] } }], reason: 'The side screw seats into a pocket the default view looks at from behind' } } }))));
  assert.deepEqual(compiled.errors, []);
  const slots = compiled.cameraSlots.filter(s => s.join === 'heater');
  assert.equal(slots.length, 2, 'two displayed heads');
  assert.equal(slots[0]?.authored, false, 'the first head has no camera of its own');
  assert.equal(slots[1]?.authored, true, 'the side screw head keeps its reasoned view');
  const steps = (compiled.doc as unknown as { seq: { steps: { key: string; focus?: string[]; views?: Record<string, { r: number[] }> }[] } }).seq.steps;
  const [first, second] = [steps.find(s => s.key === slots[0]?.key), steps.find(s => s.key === slots[1]?.key)];
  assert.deepEqual(second?.focus, ['occ|screw2'], 'the head frames what its camera names');
  assert.equal(first?.focus, undefined, 'the first head writes no aim its author did not name');
  // Without the head's camera, the same head has none of its own either.
  const plain = compileGraph(buildModel(project, graphOf(joins, presentation())));
  assert.deepEqual(plain.cameraSlots.filter(s => s.join === 'heater').map(s => s.authored), [false, false]);
  // A head camera says why, names a head the join displays, and sets something.
  const problems: Problem[] = [];
  normalizeCamera({ heads: { 1: { view } } }, 'heater', problems);
  normalizeCamera({ heads: { 0: { view, reason: 'r' } } }, 'heater', problems);
  normalizeCamera({ heads: { 1: { reason: 'r' } } }, 'heater', problems);
  assert.equal(problems.length, 3, JSON.stringify(problems));
  const unknown = compileGraph(buildModel(project, graphOf(joins, presentation({ heads: { 2: { view, reason: 'A head it does not have' } } }))));
  assert.ok(unknown.errors.some(e => e.code === 'CAMERA_HEAD_UNKNOWN'), JSON.stringify(unknown.errors).slice(0, 300));
  // A head's zoom on a camera linked to another join's view keeps the linked direction at the head's own zoom.
  const lead: Json = { id: 'lead', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] };
  const linked = compileGraph(buildModel(project, graphOf([lead, ...joins], {
    lead: { title: 'Place the fan', camera: { view, zoom: 0.8, reason: 'The fan from the front' } },
    heater: { title: 'Insert the screws', heads: ['Insert the side screw'], camera: { orientationLink: { join: 'lead', transform: 'identity' }, heads: { 1: { zoom: 0.65, reason: 'Frame the side installation' } } } },
  })));
  assert.deepEqual(linked.errors, []);
  const linkedSteps = (linked.doc as unknown as { seq: { steps: { key: string; views?: Record<string, { z: number }> }[] } }).seq.steps;
  const sideKey = linked.cameraSlots.filter(s => s.join === 'heater')[1]?.key;
  // Its own zoom exactly as written, never the source's 0.8: nothing moves a written camera.
  assert.equal(linkedSteps.find(st => st.key === sideKey)?.views?.['0']?.z, 0.65);
  // A head focus naming a result is a reference: an unknown one is refused, and a named one protects its join.
  const missing = buildModel(project, graphOf(joins, presentation({ heads: { 1: { focus: [{ part: { occ: ['screw2'] } }, { result: 'missing' }], reason: 'Frame the side screw' } } })));
  assert.ok(missing.problems.some(p => p.code === 'UNKNOWN_RESULT'), JSON.stringify(missing.problems).slice(0, 300));
  const { presentationReferences } = await import('../../server/joins/model.ts');
  assert.ok(presentationReferences(graphOf([lead, ...joins], { heater: { title: 'Insert the screws', heads: ['Insert the side screw'], camera: { heads: { 1: { focus: [{ result: 'lead' }], reason: 'Frame the fan' } } } } })).some(r => r.join === 'lead'), 'deleting lead is refused');
  // A join folded into the step before it displays no head of its own: a head camera there is refused, not ignored.
  const folded = compileGraph(buildModel(project, graphOf([lead, ...joins], {
    lead: { title: 'Place the fan' },
    heater: { title: 'Insert the screws', heads: ['Insert the side screw'], continues: 'lead', camera: { heads: { 1: { view, reason: 'A head that is folded away' } } } },
  })));
  assert.ok(folded.errors.some(e => e.code === 'CAMERA_HEAD_UNKNOWN'), JSON.stringify(folded.errors).slice(0, 300));
});

test('a later-head camera of a join one family does not have is not refused where that family is compiled alone', async () => {
  // A join only one family has (a split door vertical only one printer family's panels have), while the size producer
  // compiles each family alone (sizes.ts). A block with a screw from below and one from the side is fitted in mount E
  // only: mount P has none of its parts.
  const sized: Part[] = [
    { id: 'duct', name: 'duct', at: [0, 0, 0], size: [40, 40, 20] },
    { id: 'fan', name: 'fan', at: [0, 0, 15], size: [40, 40, 10] },
    { id: 'block', name: 'block', at: [0, 60, 0], size: [20, 20, 10] },
    { id: 'screwA', name: 'screw', at: [0, 60, -5], size: [3, 3, 20], head: [0, 0, -1] },
    { id: 'screwB', name: 'screw', at: [25, 60, 0], size: [20, 3, 3], head: [1, 0, 0] },
  ];
  const project = design(sized, [
    { params: { mount: 'P' }, parts: ['duct', 'fan'] },
    { params: { mount: 'E' }, parts: ['duct', 'fan', 'block', 'screwA', 'screwB'] },
  ]);
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const view = must(groundViews('BOTTOM')[3], 'a standing view');
  const graph = (head: number): Graph => graphOf([
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'block', chapter: 'Assemble', base: { part: { occ: ['block'] } }, inputs: [
      { part: { occ: ['screwA'] }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } },
      { part: { occ: ['screwB'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 40 } },
    ] },
  ], {
    fan: { title: 'Place the fan' },
    block: { title: 'Insert the screws', heads: ['Insert the side screw'], camera: { heads: { [head]: { view, focus: [{ part: { occ: ['screwB'] } }], reason: 'The side screw seats into a pocket the default view looks at from behind' } } } },
  });
  // One family alone, as the size producer compiles it: the model of its sample, compiled at that sample.
  const alone = (g: Graph, mount: string): ReturnType<typeof compileGraph> => {
    const model = buildModel(project, g, [must(project.samples.find(s => s.params['mount'] === mount), mount)]);
    return compileGraph({ ...model, samples: [must(model.samples[0], `${mount} sample`)] });
  };
  const codes = (compiled: ReturnType<typeof compileGraph>): string[] => compiled.errors.map(e => e.code);
  // The block displays its side screw as its later head 1 where it is fitted, and the complete guide keeps its camera.
  const whole = compileGraph(buildModel(project, graph(1)));
  assert.deepEqual(whole.errors, []);
  assert.deepEqual(whole.cameraSlots.filter(s => s.join === 'block').map(s => s.authored), [false, true]);
  assert.deepEqual(alone(graph(1), 'E').errors, []);
  // P has no block: its compile shows the fan and no step of the block, and the block's E head camera is no slip there.
  const p = alone(graph(1), 'P');
  assert.deepEqual(p.steps.map(s => s.join), ['fan']);
  assert.deepEqual(p.errors, [], 'a head of a join the family does not have is not refused there');
  // A head the block displays nowhere is still refused wherever the block is shown: in E alone and in the complete guide.
  const unknown = alone(graph(2), 'E');
  assert.ok(codes(unknown).includes('CAMERA_HEAD_UNKNOWN'), JSON.stringify(unknown.errors).slice(0, 300));
  assert.ok(codes(compileGraph(buildModel(project, graph(2)))).includes('CAMERA_HEAD_UNKNOWN'), 'the complete guide refuses it');
  // P alone shows no step of the block, so it has no head of it to judge: the complete guide is what refuses that slip.
  assert.deepEqual(codes(alone(graph(2), 'P')), []);
});

test('a directional fact is no geometry: the physical identities findings and acceptances bind to stay as they were', async () => {
  const { operationIdentity, physicalIdentity } = await import('../../server/joins/geometry.ts');
  const parts: Part[] = [box('plate', 'plate', 0, 0, [40, 40, 4]), box('insert', 'insert', 0, 3, [5, 5, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([{ id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }], { press: { title: 'Install the insert' } });
  const catalog = { key: 'directional-identity', missing: new Map<string, string>(), solids: new Map([...project.occ.values()].map(o => [o.occId, [{ hash: o.geomId, world: o.world, box: o.box }]])) };
  const identities = (): string[] => {
    const sm = must(buildModel(project, graph).samples[0], 'sample');
    const op = must(sm.operations.get('press')?.[0], 'the press');
    return [physicalIdentity(buildModel(project, graph), sm, 'press', catalog), operationIdentity(project, sm, catalog, op)];
  };
  const before = identities();
  must(project.occ.get('insert'), 'insert').directional = { axis: [0, 0, 1], trailing: [0, 0, 1], leadingRadius: 2.15 };
  assert.deepEqual(identities(), before, 'the insert\'s arrival side decides a refusal, never which finding is which');
});

test('a directional part arrives from its wide end: a knurl or flange that would lead is refused', async () => {
  // An insert pressed down into a plate: its wide end (the knurl) is up, so it comes from +z.
  const parts: Part[] = [box('plate', 'plate', 0, 0, [40, 40, 4]), box('insert', 'insert', 0, 3, [5, 5, 4]), box('frame', 'frame', 0, -20, [60, 60, 10])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  must(project.occ.get('insert'), 'insert').directional = { axis: [0, 0, 1], trailing: [0, 0, 1] };
  const codes = (how: Json): string[] => buildModel(project, graphOf([
    { id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how }] },
  ], { press: { title: 'Install the insert' } })).samples.flatMap(sm => sm.problems.map(p => p.code));
  assert.ok(!codes({ kind: 'place', dir: '+z', distance: 10 }).includes('ARRIVAL_FROM_LEADING_SIDE'), 'from its wide end');
  assert.ok(codes({ kind: 'place', dir: '-z', distance: 10 }).includes('ARRIVAL_FROM_LEADING_SIDE'), 'knurl first from below');
  assert.ok(codes({ kind: 'path', via: [[0, 0, -20], [0, 0, -10]] }).includes('ARRIVAL_FROM_LEADING_SIDE'), 'a path ending from below');
  assert.ok(!codes({ kind: 'place', dir: '+x', distance: 10 }).includes('ARRIVAL_FROM_LEADING_SIDE'), 'a sideways slide is not along its axis');
  // A warning: the guide still compiles, and the gate refuses installing it.
  const graph = graphOf([{ id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: '-z', distance: 10 } }] }], { press: { title: 'Install the insert' } });
  const model = buildModel(project, graph);
  assert.ok(model.samples.every(sm => sm.problems.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE').every(p => p.warning)));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const refused = checkMotion(gateContext(compiled.doc, graph, { model, support: [] })).filter(f => f.code === 'ARRIVAL_FROM_LEADING_SIDE');
  assert.equal(refused.length, 1);
  assert.equal(refused[0]?.part, 'insert');
  // However it arrives: as a unit it is the base of, along a unit path, or as a stack piece on a carrier.
  const warned = (joins: Json[]): number => buildModel(project, graphOf(joins, { press: { title: 'Install the insert' } })).samples
    .flatMap(sm => sm.problems.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE')).length;
  const loose = { id: 'loose', verb: 'given', parts: [{ occ: ['insert'] }] };
  assert.equal(warned([loose, { id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ result: 'loose', how: { kind: 'place', dir: '-z', distance: 10 } }] }]), 1);
  assert.equal(warned([loose, { id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ result: 'loose', how: { kind: 'path', via: [[0, 0, -20], [0, 0, -10]] } }] }]), 1);
  assert.equal(warned([loose, { id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ result: 'loose', how: { kind: 'place', dir: '+z', distance: 10 } }] }]), 0);
  assert.equal(warned([{ id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ stack: [{ occ: ['insert'] }], carrier: { occ: ['plate'] }, how: { kind: 'stack', dir: '-z', distance: 10 } }] }]), 1);
  // Threaded onto a shaft that runs through it, a flanged part has no entry side: an opposed pair on one screw passes.
  const shaftParts: Part[] = [box('block', 'block', 0, 0, [40, 40, 4]), box('shaft', 'shaft', 0, 10, [3, 3, 20]),
    box('upper', 'bearing', 0, 12, [10, 10, 4]), box('lower', 'bearing', 0, 7, [10, 10, 4]),
    { id: 'bolt', name: 'bolt', at: [0, 0, 14], size: [3, 3, 16], head: [0, 0, 1] }];
  const shafted = design(shaftParts, [{ params: { size: 'one' }, parts: shaftParts.map(p => p.id) }]);
  must(shafted.occ.get('upper'), 'upper').directional = { axis: [0, 0, 1], trailing: [0, 0, 1] };
  must(shafted.occ.get('lower'), 'lower').directional = { axis: [0, 0, 1], trailing: [0, 0, -1] };
  const onShaft = (joins: Json[]): number => buildModel(shafted, graphOf(joins, { press: { title: 'Stack the bearings' } })).samples
    .flatMap(sm => sm.problems.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE')).length;
  assert.equal(onShaft([{ id: 'press', base: { part: { occ: ['block'] } }, inputs: [{ stack: [{ occ: ['lower'] }, { occ: ['upper'] }, { occ: ['bolt'] }], how: { kind: 'stack', dir: 'head', distance: 20 } }] }]), 0, 'a screw stack');
  assert.equal(onShaft([{ id: 'press', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['shaft'] }, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'stack', base: { result: 'press' }, inputs: [{ stack: [{ occ: ['lower'] }, { occ: ['upper'] }], carrier: { occ: ['shaft'] }, how: { kind: 'stack', dir: '+z', distance: 10 } }] }]), 0, 'a carrier shaft');
  // A housing round the bearing's body, under its flange, is still a bore: the flange overhanging its outside edge
  // does not make it a shaft. The body is the bearing's narrow end (radius 5 in a housing 11 across, flange 15 across).
  const housedParts: Part[] = [box('housing', 'housing', 0, 0, [11, 11, 4]), box('flanged', 'bearing', 0, 0, [15, 15, 4])];
  const housed = design(housedParts, [{ params: { size: 'one' }, parts: housedParts.map(p => p.id) }]);
  const housedFact = { axis: [0, 0, 1] as Vec3, trailing: [0, 0, 1] as Vec3 };
  const inHousing = (leadingRadius: number | undefined, dir: string): number => {
    must(housed.occ.get('flanged'), 'flanged').directional = leadingRadius === undefined ? housedFact : { ...housedFact, leadingRadius };
    return buildModel(housed, graphOf([{ id: 'press', base: { part: { occ: ['housing'] } }, inputs: [{ stack: [{ occ: ['flanged'] }], carrier: { occ: ['housing'] }, how: { kind: 'stack', dir, distance: 10 } }] }], { press: { title: 'Press in the bearing' } }))
      .samples.flatMap(sm => sm.problems.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE')).length;
  };
  assert.equal(inHousing(5, '-z'), 1, 'flange first into the housing');
  assert.equal(inHousing(5, '+z'), 0, 'body first');
  assert.equal(inHousing(undefined, '-z'), 0, 'without its body radius the whole flange is compared, so the narrower housing reads as a shaft');
  // Continued since it started (a retainer fitted to it on the bench), the insert is still seated by this arrival.
  assert.equal(warned([loose,
    { id: 'retain', chapter: 'Bench', base: { result: 'loose' }, inputs: [{ part: { occ: ['frame'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'press', chapter: 'Mount', base: { part: { occ: ['plate'] } }, inputs: [{ result: 'retain', how: { kind: 'place', dir: '-z', distance: 30 } }] }]), 1);
  // An insert already seated, carried in its unit, is not seated again.
  assert.equal(warned([
    { id: 'seat', chapter: 'Prepare', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'press', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'seat', how: { kind: 'place', dir: '-z', distance: 30 } }] },
  ]), 0);
  // A checked model is never served from before the directional facts changed.
  const { checkGraph, checkCounters } = await import('../../server/joins/api.ts');
  const pressed = graphOf([{ id: 'press', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: '-z', distance: 10 } }] }], { press: { title: 'Install the insert' } });
  project.directionalHash = 'sided';
  const sided = checkGraph(project, pressed).warnings.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE').length;
  const fresh = checkCounters.fresh;
  must(project.occ.get('insert'), 'insert').directional = null;
  project.directionalHash = 'symmetric';
  assert.equal(checkGraph(project, pressed).warnings.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE').length, 0);
  assert.equal(sided, 1);
  assert.equal(checkCounters.fresh, fresh + 1, 'expanded afresh');
  // A part whose ends match has no side.
  assert.ok(!codes({ kind: 'place', dir: '-z', distance: 10 }).includes('ARRIVAL_FROM_LEADING_SIDE'));
});

test('a unit declared to rest on the bench is worked on the bench though nothing installs it yet', () => {
  // Two independent prepared units, each resting on a declared face, with no later join that installs them.
  const parts: Part[] = [box('mount', 'mount', 0, 0, [20, 20, 10]), box('switch', 'switch', 0, 7, [6, 6, 4]),
    box('skirt', 'skirt', 100, 0, [40, 20, 10]), box('logo', 'logo', 100, 7, [10, 10, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const rests = { face: 'BOTTOM', reason: 'The mount lies on its flat back' };
  const model = buildModel(project, graphOf([
    { id: 'endstop', chapter: 'Enclosure', rests, base: { part: { occ: ['mount'] } }, inputs: [{ part: { occ: ['switch'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'logo', chapter: 'Enclosure', rests: { face: 'BOTTOM', reason: 'The skirt lies on its outside face' }, base: { part: { occ: ['skirt'] } }, inputs: [{ part: { occ: ['logo'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { endstop: { title: 'Fit the endstop' }, logo: { title: 'Fit the logo' } }));
  const sm = must(model.samples[0], 'sample');
  assert.equal(sm.frames.get('endstop#0')?.kind, 'bench');
  assert.equal(sm.frames.get('logo#0')?.kind, 'bench');
  // The logo lesson shows only its own unit: the finished endstop is set aside.
  const logo = must(sm.states.get('js_logo'), 'logo state');
  assert.ok(!logo.start.has('mount') && !logo.start.has('switch'), [...logo.start].join(','));
  // Without a declared face the same unit stays in place.
  const plain = must(buildModel(project, graphOf([
    { id: 'endstop', chapter: 'Enclosure', base: { part: { occ: ['mount'] } }, inputs: [{ part: { occ: ['switch'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { endstop: { title: 'Fit the endstop' } })).samples[0], 'sample');
  assert.equal(plain.frames.get('endstop#0')?.kind, 'seat');
});

test('a unit set aside on the bench is neither a receiver nor an obstacle for the next independent bench unit', () => {
  const rests = { face: 'BOTTOM', reason: 'Flat face on the bench' };
  // A screw that threads into a nut: the nut is in an earlier unit set aside on the bench, so it is not there.
  const parts: Part[] = [box('nut', 'nut', 0, 7, [6, 6, 4]), box('washer', 'washer', 0, 10, [6, 6, 2]), box('plate', 'plate', 0, 0, [20, 20, 10]),
    { id: 'screw', name: 'screw', at: [0, 0, 7], size: [3, 3, 14], head: [0, 0, 1] }];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  project.connections = [{ id: 'c', kind: 'bolted', status: 'verified', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'nut', role: 'threaded-into' }, { occId: 'plate', role: 'clamped' }] }] as Project['connections'];
  project.connectionsOf = new Map(['screw', 'nut', 'plate'].map(id => [id, project.connections]));
  const order = (first: Json) => buildModel(project, graphOf([
    { id: 'washered', chapter: 'Prepare', ...first, base: { part: { occ: ['nut'] } }, inputs: [{ part: { occ: ['washer'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'screwed', chapter: 'Prepare', rests, base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] },
  ], { washered: { title: 'Put the washer on the nut' }, screwed: { title: 'Screw into the plate' } })).samples.flatMap(sm => sm.problems.filter(p => p.code === 'CONNECTION_ORDER').map(p => p.join));
  assert.deepEqual(order({ rests }), ['screwed'], 'declared set aside: the nut is not a receiver');
  assert.deepEqual(order({ workingFrame: { axis: '+z', angle: 0, pivot: { part: { occ: ['nut'] }, at: [0.5, 0.5, 0.5] } } }), ['screwed'], 'as for a unit on the bench by its working frame');
});

test('the graph\'s units are carts the stage list can name: a unit installed whole nests in the unit it joins', async () => {
  // A hinge put together from its body and pin, a door from its straight and VHB, then the hinge fitted to the door.
  const parts: Part[] = [box('straight', 'straight', 0, 0, [100, 20, 10]), box('vhb', 'vhb', 0, 5.5, [100, 20, 1]),
    box('hinge', 'hinge', 200, 0, [20, 20, 10]), box('pin', 'pin', 200, 10, [4, 4, 10])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'hinge', name: 'Hinge C', chapter: 'Doors', base: { part: { occ: ['hinge'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'door', name: 'Left door', chapter: 'Doors', base: { part: { occ: ['straight'] } }, inputs: [{ part: { occ: ['vhb'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'fit', chapter: 'Doors', base: { result: 'door' }, inputs: [{ result: 'hinge', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
  ], { hinge: { title: 'Put together the hinge' }, door: { title: 'Put together the door' }, fit: { title: 'Fit the hinge to the door' } }));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const seq = (compiled.doc as unknown as { seq: { carts?: { id: string; label: string; unit?: boolean; history: { step: string; add?: string[]; nest?: string[] }[] }[] } }).seq;
  const carts = must(seq.carts, 'unit carts');
  const door = must(carts.find(c => c.label === 'Left door'), 'the door cart'), hinge = must(carts.find(c => c.label === 'Hinge C'), 'the hinge cart');
  assert.ok(carts.every(c => c.unit === true));
  assert.ok(door.history.some(e => e.nest?.includes(hinge.id)), JSON.stringify(door.history));
  assert.equal(compiled.stats.carts, carts.length);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  assert.deepEqual(validateStageTimelineSequence(seq), []);
  const { validateCarts } = await import('../../server/sequence/carts.ts');
  const cartsOf = (joins: Json[], titles: Json) => {
    const out = compileGraph(buildModel(project, graphOf(joins, titles)));
    assert.deepEqual(out.errors, []);
    return (out.doc as unknown as { seq: Parameters<typeof validateCarts>[0] & { carts?: { id: string; label: string }[] } }).seq;
  };
  // A named unit that only nests an unnamed one is no cart, and nothing nests it (a fixture is no unit).
  const chain = cartsOf([
    { id: 'fixture', verb: 'given', chapter: 'Doors', parts: [{ occ: ['straight'] }] },
    { id: 'pinned', chapter: 'Doors', base: { part: { occ: ['hinge'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'frame', name: 'Frame', chapter: 'Doors', base: { result: 'fixture' }, inputs: [{ result: 'pinned', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'host', name: 'Host', chapter: 'Doors', base: { part: { occ: ['vhb'] } }, inputs: [{ result: 'frame', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
  ], { pinned: { title: 'Put together the hinge' }, frame: { title: 'Fit the hinge' }, host: { title: 'Fit the frame' } });
  assert.deepEqual(validateCarts(chain), []);
  // Two units whose names differ only by punctuation stay two carts.
  const twins = cartsOf([
    { id: 'side-a', name: 'Side A', chapter: 'Doors', base: { part: { occ: ['straight'] } }, inputs: [{ part: { occ: ['vhb'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'side_a', name: 'Side B', chapter: 'Doors', base: { part: { occ: ['hinge'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
  ], { 'side-a': { title: 'Put together side A' }, side_a: { title: 'Put together side B' } });
  assert.deepEqual(validateCarts(twins), []);
  assert.equal(new Set((twins.carts ?? []).map(c => c.id)).size, 2);
});

test('repeated units are carts too: each holds its own parts of the atoms its instances share, never another\'s', async () => {
  // Three corners, each with its insert, all fitted to one sheet: the corners' parts share the prep join's two atoms.
  const corners = [0, 1, 2].flatMap(i => [box(`corner${i}`, 'corner', i * 100), box(`insert${i}`, 'insert', i * 100, 6, [4, 4, 2])]);
  const parts: Part[] = [box('sheet', 'sheet', 100, -7, [300, 40, 4]), ...corners];
  const joins: Json[] = [
    { id: 'prep', name: 'Rear corner', chapter: 'Rear', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'rear', name: 'Rear panel', chapter: 'Rear', base: { part: { occ: ['sheet'] } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
  ];
  const titles = { prep: { title: 'Put the inserts in the corners' }, rear: { title: 'Fit the corners to the sheet' } };
  type Seq = { groups: { id: string; members: string[] }[]; carts?: { id: string; label: string; unit?: boolean; history: { step: string; add?: string[]; nest?: string[] }[] }[] };
  const compiledOf = (project: Project, clean = true) => {
    const model = buildModel(project, graphOf(joins, titles));
    const out = compileGraph(model);
    if (clean) assert.deepEqual(out.errors, []);
    return { model, seq: (out.doc as unknown as { seq: Seq }).seq };
  };
  const { seq } = compiledOf(one(parts));
  const carts = must(seq.carts, 'unit carts');
  const corner = (i: number) => must(carts.find(c => c.id === `unit_prep_23_${i}`), `corner ${i} cart`);
  for (const i of [0, 1, 2]) {
    assert.equal(corner(i).label, 'Rear corner');
    assert.deepEqual(corner(i).history.flatMap(e => e.add ?? []), [`occ|corner${i}`, `occ|insert${i}`], 'its own corner and insert, not the shared atoms');
  }
  const atoms = new Set(seq.groups.map(g => g.id));
  assert.ok(atoms.has('grp_a_prep_base') && atoms.has('grp_a_prep_0'), 'the atoms stay as they were');
  const panel = must(carts.find(c => c.label === 'Rear panel'), 'the panel cart');
  assert.deepEqual(panel.history.flatMap(e => e.nest ?? []).sort(), [0, 1, 2].map(i => corner(i).id).sort(), 'the panel holds the three corners');
  // The Builder folds a whole repeated unit under its panel: every part the panel took in is in it.
  const { cartAtomsAt, validateCarts } = await import('../../server/sequence/carts.ts');
  const members = new Map(seq.groups.map(g => [g.id, g.members]));
  const held = new Set(cartAtomsAt(seq as never, panel.id, 'js_rear').flatMap(a => members.get(a) ?? [a]));
  assert.deepEqual([...held].sort(), parts.map(p => `occ|${p.id}`).sort());
  assert.deepEqual(validateCarts(seq as never), []);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  assert.deepEqual(validateStageTimelineSequence(seq as never), []);
  // The validator still refuses an occurrence no atom holds.
  const stray = { ...seq, carts: [{ id: 'stray', label: 'Stray', unit: true, history: [{ step: 'js_prep', add: ['occ|nowhere'] }] }] };
  assert.ok(validateCarts(stray as never).some(m => m.includes('names unknown atom occ|nowhere')));
  // A part one configuration puts in another instance belongs to neither cart: without the first corner, the
  // second is the first instance, so it is in no corner's cart and no cart claims another instance's parts. (The
  // compiler refuses that guide for its insert's two teaching poses, a separate rule: the carts are read all the same.)
  const two = design(parts, [{ params: { corners: 'three' }, parts: parts.map(p => p.id) }, { params: { corners: 'two' }, parts: parts.map(p => p.id).filter(id => !id.endsWith('0')) }]);
  const mixed = compiledOf(two, false);
  assert.ok(must(mixed.seq.carts, 'carts').some(c => c.label === 'Rear corner'), 'the corners are carts in the mixed guide');
  for (const cart of must(mixed.seq.carts, 'carts').filter(c => c.label === 'Rear corner')) {
    const unit = cart.id.replace('unit_prep_23_', 'prep#');
    const own = cart.history.flatMap(e => e.add ?? []);
    for (const sm of mixed.model.samples) {
      const inst = sm.nodes.get('prep')?.instances.find(x => x.id === unit);
      const instParts = new Set([...(inst?.startParts ?? []), ...(inst?.arrivals ?? []).flatMap(a => a.occ)].map(id => `occ|${id}`));
      for (const k of own) if (sm.sample.occIds.has(k.slice(4))) assert.ok(instParts.has(k), `${k} in ${cart.id} is ${unit}'s in ${sm.sample.label}`);
    }
  }
});

test('repeated units in a guide every configuration compiles: each cart holds exactly its instance\'s parts', async () => {
  // Two configurations with the same three corners, one with a label on the sheet as well: clean in both.
  const corners = [0, 1, 2].flatMap(i => [box(`corner${i}`, 'corner', i * 100), box(`insert${i}`, 'insert', i * 100, 6, [4, 4, 2])]);
  const parts: Part[] = [box('sheet', 'sheet', 100, -7, [300, 40, 4]), ...corners, box('label', 'label', 250, -4.5, [10, 10, 1])];
  const project = design(parts, [{ params: { label: 'yes' }, parts: parts.map(p => p.id) }, { params: { label: 'no' }, parts: parts.map(p => p.id).filter(id => id !== 'label') }]);
  const model = buildModel(project, graphOf([
    { id: 'prep', name: 'Rear corner', chapter: 'Rear', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'rear', name: 'Rear panel', chapter: 'Rear', base: { part: { occ: ['sheet'] } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'label', chapter: 'Rear', base: { result: 'rear' }, inputs: [{ part: { occ: ['label'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], { prep: { title: 'Put the inserts in the corners' }, rear: { title: 'Fit the corners to the sheet' }, label: { title: 'Stick on the label' } }));
  const out = compileGraph(model);
  assert.deepEqual(out.errors, []);
  type Seq = { groups: { id: string; members: string[] }[]; carts?: { id: string; label: string; history: { step: string }[] }[] };
  const seq = (out.doc as unknown as { seq: Seq }).seq;
  const { cartAtomsAt, validateCarts } = await import('../../server/sequence/carts.ts');
  const members = new Map(seq.groups.map(g => [g.id, g.members]));
  assert.deepEqual(validateCarts(seq as never), []);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  assert.deepEqual(validateStageTimelineSequence(seq as never), []);
  // At every step a corner cart has history, it holds exactly what its instance holds in every configuration.
  for (const i of [0, 1, 2]) {
    const cart = must(must(seq.carts, 'carts').find(c => c.id === `unit_prep_23_${i}`), `corner ${i} cart`);
    for (const { step } of cart.history) {
      const held = new Set(cartAtomsAt(seq as never, cart.id, step).flatMap(a => members.get(a) ?? [a]));
      for (const sm of model.samples) {
        const inst = must(sm.nodes.get('prep')?.instances.find(x => x.id === `prep#${i}`), `prep#${i}`);
        const own = new Set([...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)].map(id => `occ|${id}`));
        assert.deepEqual([...held].sort(), [...own].sort(), `${cart.id} at ${step} in ${sm.sample.label}`);
      }
    }
  }
});

test('repeated named tool units emit validator-compatible carts: a stand-in is no unit\'s own part', async () => {
  // Two blocks, each with a pin: a named tool join stands a guide in for each pin, a ring goes on, then the real pins
  // push the guides out. The tool's instances share the stand-ins' atom, and the stand-ins are temporary.
  const parts: Part[] = [0, 1].flatMap(i => [box(`block${i}`, 'block', 30 + i * 200, 10, [20, 20, 20]), box(`pin${i}`, 'pin', i * 200, 10, [4, 4, 20]), box(`ring${i}`, 'ring', i * 200, 30, [10, 10, 2])]);
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'guide', name: 'Guided block', verb: 'tool', base: { part: { name: 'block' } }, inputs: [{ part: { name: 'pin' }, how: { kind: 'place', dir: [0, 0, -1], distance: 40 } }] },
    { id: 'ring', base: { result: 'guide' }, inputs: [{ part: { name: 'ring' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'push', base: { result: 'ring' }, inputs: [{ part: { name: 'pin' }, how: { kind: 'place', dir: [0, 0, 1], distance: 25 } }] },
  ], { guide: { title: 'Insert the temporary guides' }, ring: { title: 'Place the rings' }, push: { title: 'Push out the guides with the pins' } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning), []);
  const out = compileGraph(model);
  assert.deepEqual(out.errors, []);
  type Seq = { carts?: { id: string; history: { add?: string[] }[] }[] };
  const seq = (out.doc as unknown as { seq: Seq }).seq;
  const added = (seq.carts ?? []).flatMap(c => c.history.flatMap(e => e.add ?? []));
  assert.ok(!added.some(a => a.startsWith('tmpdup|')), `no stand-in is named: ${added.join(', ')}`);
  const { validateCarts } = await import('../../server/sequence/carts.ts');
  assert.deepEqual(validateCarts(seq as never), []);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  assert.deepEqual(validateStageTimelineSequence(seq as never), []);
});

/**
 * When each track of a compiled stage plays, in ms from the stage's start, as the Builder plays it: a step's bridge, then
 * its tracks. A translation of a staggered transform waits for its set's slot (core/motion.ts: a slot per set of
 * the transform, in the order its tracks name them). A rotation plays at its own startMs in the step, never in a slot
 * (server/sequence/stage-timeline.ts sampleTimelineState at the step's own time).
 */
function playedTimes(stage: { segments: { stepKey: string; durationMs: number; bridgeBefore?: { durationMs: number }; tracks: (Track & { startMs: number; durationMs: number })[] }[] }): { step: string; track: Track; start: number; end: number }[] {
  const out: { step: string; track: Track; start: number; end: number }[] = [];
  let clock = 0;
  for (const seg of stage.segments) {
    const begin = clock + (seg.bridgeBefore?.durationMs ?? 0);
    const sets = new Map<string, string[]>();
    for (const t of seg.tracks) if (t.xf && t.set && !(sets.get(t.xf) ?? []).includes(t.set)) sets.set(t.xf, [...(sets.get(t.xf) ?? []), t.set]);
    let span = seg.durationMs;
    for (const t of seg.tracks) {
      const slot = t.channel === 'translation' && t.xf && t.set ? (sets.get(t.xf) ?? []).indexOf(t.set) : 0;
      const start = t.startMs + slot * (t.channel === 'translation' ? t.behaviors?.staggerMs ?? 0 : 0);
      span = Math.max(span, start + t.durationMs);
      out.push({ step: seg.stepKey, track: t, start: begin + start, end: begin + start + t.durationMs });
    }
    clock = begin + span;
  }
  return out;
}

test('rocked parts of one batch go in one by one, each lowered then turned in before the next, in one displayed step', () => {
  const rocked = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20, rock: { axis: '+x', angle: 30, pivot: { part: { occ: [occ] }, at: [0.5, 0.5, 0] } } } });
  const parts = ['cover', 'washer', 'other'];
  const model = coverModel(parts.map(rocked), { batches: [[0, 1, 2]] });
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].map(p => p.message), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const doc = compiled.doc as unknown as Doc;
  assert.equal(doc.seq.steps.filter(s => !(s as unknown as Json)['continues']).length, 1, 'one displayed step');
  const stage = Object.values(doc.seq.stageTimelines)[0] as unknown as Parameters<typeof playedTimes>[0];
  const played = playedTimes(stage);
  const moving = (t: Track): boolean => JSON.stringify(t.from) !== JSON.stringify(t.to);
  const approach = (p: string) => must(played.find(x => x.track.target === `occ|${p}` && x.track.channel === 'translation' && moving(x.track)), `${p} is lowered`);
  const turn = (p: string) => must(played.find(x => x.track.target === `occ|${p}` && x.track.channel === 'rotation' && moving(x.track)), `${p} turns in`);
  // In the order they are taught, every part's turn starts once its own approach has ended and is over before the next
  // part's approach starts: each part's whole motion has its own slot.
  for (const [k, p] of parts.entries()) {
    assert.ok(turn(p).start >= approach(p).end, `${p} turns in after it is lowered`);
    const next = parts[k + 1];
    if (next) {
      assert.ok(turn(p).start < approach(next).start, `${p} turns in before ${next} is lowered`);
      assert.ok(turn(p).end <= approach(next).start, `${p} is in before ${next} is lowered`);
    }
  }
  // A part waiting for its turn is shown from the step's head where its approach begins, tilted as it begins it: it never
  // waits level and snaps to its tilt when it is lowered.
  for (const p of parts.slice(1)) {
    const waiting = played.filter(x => x.track.target === `occ|${p}` && x.track.channel === 'rotation' && x.end <= approach(p).start);
    const tilted = (q: number[]): boolean => q.every((v, i) => Math.abs(v - (turn(p).track.from[i] ?? NaN)) < 1e-5);
    assert.ok(waiting.length > 0 && waiting.every(x => !moving(x.track) && tilted(x.track.from)), `${p} waits tilted`);
  }
});

/** A compiled two-configuration batch: its errors, each configuration's rows (what moves or turns on each, of its own
 * parts) and the displayed steps each configuration's Builder shows. */
async function batchAcross(inputs: Json[], batch: number[] | { batches: number[][]; concurrent?: number[][] }, absent: string): Promise<{ errors: string[]; rows: Record<string, string[]>; displayed: Record<string, number> }> {
  const configs = [{ params: { size: 'A' }, parts: coverParts.map(p => p.id) }, { params: { size: 'B' }, parts: coverParts.map(p => p.id).filter(p => p !== absent) }];
  const model = coverModel(inputs, Array.isArray(batch) ? { batches: [batch] } : batch, configs);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].map(p => p.message), []);
  const compiled = compileGraph(model);
  const doc = compiled.doc as unknown as Doc;
  const rows: Record<string, string[]> = {}, displayed: Record<string, number> = {};
  for (const sm of model.samples) {
    const label = sm.sample.label;
    rows[label] = doc.seq.steps.map(st => [...new Set(tracksOf(doc, st.key).filter(t => JSON.stringify(t.from) !== JSON.stringify(t.to) && sampleHasPart(sm, t.target.slice(4))).map(t => t.target.slice(4)))].sort().join(','));
    displayed[label] = shownIn(compiled.doc, [...sm.sample.occIds]).displayed.length;
  }
  return { errors: compiled.errors.map(e => `${e.code}: ${e.message}`), rows, displayed };
}
const sampleHasPart = (sm: SampleModel, occ: string): boolean => sm.sample.occIds.has(occ);

test('a batch played part by part keeps every part on its rows in every configuration: an absent part leaves its rows empty', async () => {
  const path = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } });
  const rocked = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20, rock: { axis: '+x', angle: 30, pivot: { part: { occ: [occ] }, at: [0.5, 0.5, 0] } } } });
  for (const kind of [path, rocked]) {
    // P (capA) and Q (other), each over two legs; B has no P.
    const { errors, rows, displayed } = await batchAcross([kind('capA'), kind('other')], [0, 1], 'capA');
    assert.deepEqual(errors, [], kind.name);
    const [a, b] = Object.keys(rows);
    assert.deepEqual(rows[a as string], ['capA', 'capA', 'other', 'other'], `${kind.name} ${a}`);
    assert.deepEqual(rows[b as string], ['', '', 'other', 'other'], `${kind.name}: Q keeps its rows where P is absent`);
    assert.deepEqual(Object.values(displayed), [1, 1], `${kind.name}: one displayed step in each configuration`);
  }
});

test('a concurrent group merges where a configuration lacks its part-by-part member: later parts keep their rows', async () => {
  const place = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } });
  const path = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } });
  // other alone in batch 0, capA (two legs, B has none) and cover in batch 1, batches 0 and 1 played at once.
  const { errors, rows } = await batchAcross([place('other'), path('capA'), place('cover')], { batches: [[0], [1, 2]], concurrent: [[0, 1]] }, 'capA');
  assert.deepEqual(errors, []);
  const [a, b] = Object.keys(rows);
  const coverRow = (r: string[] | undefined): number => (r ?? []).findIndex(cell => cell.split(',').includes('cover'));
  assert.equal(coverRow(rows[b as string]), coverRow(rows[a as string]), JSON.stringify(rows));
});

test('a placement after a batch whose last part a configuration lacks follows its empty rows', async () => {
  const place = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } });
  const path = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } });
  // cover single-leg and capA two-leg in one batch, other placed after it; B has no capA, so the batch ends on empty rows.
  const { errors, rows } = await batchAcross([place('cover'), path('capA'), place('other')], [0, 1], 'capA');
  assert.deepEqual(errors, []);
  const [a, b] = Object.keys(rows);
  assert.deepEqual(rows[a as string], ['cover', 'capA', 'capA', 'other']);
  assert.deepEqual(rows[b as string], ['cover', '', '', 'other']);
});

test('an optional multi-leg member decides a batch\'s shape for every configuration: shared single-leg members keep their rows', async () => {
  const place = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } });
  const path = (occ: string): Json => ({ part: { occ: [occ] }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } });
  // cover and other are shared single-leg members, capA an optional two-leg member after them; B has no capA.
  const { errors, rows, displayed } = await batchAcross([place('cover'), place('other'), path('capA')], [0, 1, 2], 'capA');
  assert.deepEqual(errors, []);
  const [a, b] = Object.keys(rows);
  assert.deepEqual(rows[a as string], ['cover', 'other', 'capA', 'capA']);
  assert.deepEqual(rows[b as string], ['cover', 'other', '', ''], 'the shared members play part by part on the same rows');
  assert.deepEqual(Object.values(displayed), [1, 1]);
});

/** A compiled one-configuration cover join, untaught unless `teaching` is given: its errors, the rows each displayed step
 * plays (what moves on each row), and every moving translation track as the Builder plays it. */
function untaught(inputs: Json[], teaching?: Json): { errors: string[]; displayed: string[][]; played: ReturnType<typeof playedTimes> } {
  const model = coverModel(inputs, teaching as Json);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].map(p => p.message), []);
  const compiled = compileGraph(model);
  const doc = compiled.doc as unknown as Doc;
  const moving = (t: Track): boolean => JSON.stringify(t.from) !== JSON.stringify(t.to);
  const displayed: string[][] = [];
  for (const st of doc.seq.steps) {
    const row = [...new Set(tracksOf(doc, st.key).filter(moving).map(t => t.target.slice(4)))].sort().join(',');
    if ((st as unknown as Json)['continues']) displayed.at(-1)?.push(row); else displayed.push([row]);
  }
  const stage = Object.values(doc.seq.stageTimelines)[0] as unknown as Parameters<typeof playedTimes>[0];
  return { errors: compiled.errors.map(e => `${e.code}: ${e.message}`), displayed, played: playedTimes(stage).filter(x => x.track.channel === 'translation' && moving(x.track)) };
}
// Three screws one input brings, then another part: the screws are played (only the trailing windows of a join's last input
// can be its copies step, repeat.ts copiesOf).
const screws = (how: Json, more: Json = {}): Json => ({ part: { occ: ['s0', 's1', 's2'] }, how, ...more });
const then: Json = { part: { occ: ['other'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } };
const screwRows = (played: ReturnType<typeof playedTimes>): ReturnType<typeof playedTimes> => played.filter(x => x.track.target !== 'occ|other');

test('the copies one input brings play as one staggered step without a teaching batch, the way a taught batch plays them', () => {
  const { errors, displayed, played: all } = untaught([screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }), then]);
  assert.deepEqual(errors, []);
  assert.deepEqual(displayed, [['s0,s1,s2'], ['other']], 'one displayed step, one beat, then the next part\'s');
  const played = screwRows(all);
  // One transform, a slot each: the hardware loads as the taught nuts do, a magazine staggered by the beat.
  assert.equal(new Set(played.map(x => x.track.xf)).size, 1);
  assert.equal(new Set(played.map(x => x.track.set)).size, 3, 'three slots');
  assert.ok(played.every(x => x.track.behaviors?.staggerMs === played[0]?.track.behaviors?.staggerMs && (x.track.behaviors?.staggerMs ?? 0) > 0), 'staggered');
  assert.ok(played.every(x => (x.track.behaviors as { magazine?: boolean } | undefined)?.magazine === true), 'as a magazine of loose hardware');
  const starts = played.map(x => x.start).sort((a, b) => a - b);
  assert.ok(starts.every((s, i) => i === 0 || s > (starts[i - 1] as number)), `one after another: ${starts.join(', ')}`);
  // The same copies in a teaching batch of their own play the same way.
  const taught = untaught([screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }), then], { batches: [[0]] });
  assert.deepEqual(taught.displayed, displayed);
  assert.deepEqual(taught.played.map(x => [x.track.target, x.start]), all.map(x => [x.track.target, x.start]));
});

test('copies of one part brought together still go in one at a time, and an authored batch plays as it did', () => {
  // together never makes copies of one part go in at once: they stagger as the untaught copies do.
  const together = untaught([screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }, { together: true }), then]);
  assert.deepEqual(together.errors, []);
  assert.deepEqual(together.displayed, [['s0,s1,s2'], ['other']]);
  const moved = screwRows(together.played);
  assert.ok(moved.length === 3 && moved.every(x => (x.track.behaviors?.staggerMs ?? 0) > 0), 'staggered');
  assert.equal(new Set(moved.map(x => x.start)).size, 3, 'one after another');
  const plain = screwRows(untaught([screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }), then]).played);
  assert.deepEqual(moved.map(x => [x.track.target, x.start, x.track.behaviors]), plain.map(x => [x.track.target, x.start, x.track.behaviors]), 'as the same copies untaught');
  // Pieces of different parts brought together still go in at once: the cover and a screw, then the other two screws.
  const mixed = untaught([{ part: { occ: ['cover', 's0', 's1', 's2'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 }, together: true }, then]);
  assert.deepEqual(mixed.errors, []);
  const startOf = (p: string): number => must(mixed.played.find(x => x.track.target === `occ|${p}`), p).start;
  assert.equal(startOf('cover'), startOf('s0'), 'the cover and the first screw at once');
  assert.ok(startOf('s0') < startOf('s1') && startOf('s1') < startOf('s2'), 'the screws one after another');
  // An authored batch of the cover and its screws: the cover, then the screws as a row continuing its step.
  const batch = untaught([{ part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }, screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }), then], { batches: [[0, 1]] });
  assert.deepEqual(batch.errors, []);
  assert.deepEqual(batch.displayed, [['cover', 's0,s1,s2'], ['other']]);
});

test('copies that go in over several legs, outside every batch, play part by part in one displayed step', () => {
  const { errors, displayed, played } = untaught([screws({ kind: 'path', via: [[0, 0, 20], [0, 0, 10]] }), then]);
  assert.deepEqual(errors, []);
  assert.deepEqual(displayed, [['s0', 's0', 's1', 's1', 's2', 's2'], ['other']], 'each copy\'s legs before the next copy, one step');
  const end = (p: string): number => Math.max(...played.filter(x => x.track.target === `occ|${p}`).map(x => x.end));
  const start = (p: string): number => Math.min(...played.filter(x => x.track.target === `occ|${p}`).map(x => x.start));
  assert.ok(end('s0') <= start('s1') && end('s1') <= start('s2'), 'each copy is in before the next starts');
});

/** Every moving track (translation or turn) of a one-configuration join of three clips and a cap as the Builder plays it, by part. */
function motionWindows(inputs: Json[], teaching?: Json): { errors: string[]; windows: Map<string, [number, number][]> } {
  const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 40, 4]), ...[0, 1, 2].map(k => box(`c${k}`, 'clip', k * 30 - 30, 4, [4, 4, 4])), box('cap', 'cap', 45, 4, [4, 4, 4])];
  const model = buildModel(design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]), graphOf([{ id: 'clips', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs }], { clips: { title: 'Fit the clips', ...(teaching ? { teaching } : {}) } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].map(p => p.message), []);
  const compiled = compileGraph(model);
  const stage = Object.values((compiled.doc as unknown as Doc).seq.stageTimelines)[0] as unknown as Parameters<typeof playedTimes>[0];
  const windows = new Map<string, [number, number][]>();
  for (const x of playedTimes(stage)) {
    if (JSON.stringify(x.track.from) === JSON.stringify(x.track.to)) continue;
    const p = x.track.target.slice(4);
    windows.set(p, [...(windows.get(p) ?? []), [x.start, x.end]]);
  }
  return { errors: compiled.errors.map(e => `${e.code}: ${e.message}`), windows };
}

test('copies of one part that go in over two legs never move at once: each is turned and lowered before the next starts', () => {
  // Each clip is lowered tilted, then turned upright: two legs, no teaching, no coupling. The cap comes after them.
  const rocked: Json = { part: { name: 'clip' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20, rock: { axis: '+x', angle: 30, pivot: { part: { name: 'clip' }, at: [0.5, 0.5, 0] } } } };
  const cap: Json = { part: { occ: ['cap'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } };
  for (const teaching of [undefined, { batches: [[0]] }]) {
    const { errors, windows } = motionWindows([rocked, cap], teaching);
    assert.deepEqual(errors, []);
    const span = (p: string): [number, number] => { const w = must(windows.get(p), p); return [Math.min(...w.map(x => x[0])), Math.max(...w.map(x => x[1]))]; };
    // Every channel and leg of a copy lies in its own span, and the spans follow one another without overlap.
    for (const p of ['c0', 'c1', 'c2']) assert.ok(must(windows.get(p), p).length >= 2, `${p} plays both of its legs`);
    const spans = ['c0', 'c1', 'c2'].map(span);
    spans.forEach((x, i) => { const next = spans[i + 1]; if (next) assert.ok(x[1] <= next[0], `copy ${i} is in before copy ${i + 1} starts: ${JSON.stringify(spans)}`); });
  }
});

test('explicit concurrent batches start together even for identical parts, with copies staggered within each batch', () => {
  const place = (occ: string[]): Json => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } });
  // A screw in one batch, two more of the same screw in another, the two batches taught to play at once.
  const same = untaught([place(['s0']), place(['s1', 's2']), then], { batches: [[0], [1]], concurrent: [[0, 1]] });
  assert.deepEqual(same.errors, []);
  assert.deepEqual(same.displayed, [['s0,s1,s2'], ['other']], 'one displayed step');
  const rows = screwRows(same.played);
  assert.equal(new Set(rows.map(x => x.track.xf)).size, 2, 'one train per explicit batch');
  const sameStart = (p: string): number => must(rows.find(x => x.track.target === `occ|${p}`), p).start;
  assert.equal(sameStart('s0'), sameStart('s1'), 'the first screw in each batch starts together');
  assert.ok(sameStart('s1') < sameStart('s2'), 'the second screw in the batch follows its first');
  // The cover and the screws are different parts: their concurrent batches still play at once, each its own train.
  const mixed = untaught([{ part: { occ: ['cover'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }, place(['s1', 's2']), then], { batches: [[0], [1]], concurrent: [[0, 1]] });
  assert.deepEqual(mixed.errors, []);
  const startOf = (p: string): number => must(mixed.played.find(x => x.track.target === `occ|${p}`), p).start;
  assert.equal(startOf('cover'), startOf('s1'), 'the cover goes in alongside the first screw');
  assert.ok(startOf('s1') < startOf('s2'), 'the screws one after another');
});

test('a stack of loose hardware loads as the shipped magazine: staged by its spread, one piece at a time, in order', () => {
  // A washer and its screw on one axis (a coaxial queue). A side-by-side row of one screw carries no spread (the
  // row-magazine rule, pinned by the row magazine test above).
  const parts: Part[] = [box('plate', 'plate', 0, 0, [40, 40, 4]), box('washer', 'washer', 0, 2.5, [8, 8, 1]), { id: 'screw', name: 'screw', at: [0, 0, 5], size: [3, 3, 4], head: [0, 0, 1] }];
  const model = buildModel(design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]), graphOf([
    { id: 'fit', base: { part: { occ: ['plate'] } }, inputs: [{ stack: [{ occ: ['washer'] }, { occ: ['screw'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 20 } }] },
  ], { fit: { title: 'Fit the screw' } }));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const loaded = tracksOf(compiled.doc as unknown as Doc, 'js_fit').filter(t => t.channel === 'translation');
  assert.deepEqual(loaded.map(t => t.target).sort(), ['occ|screw', 'occ|washer']);
  for (const t of loaded) {
    const b = t.behaviors as Record<string, unknown>;
    assert.equal(b['magazine'], true);
    assert.ok(Number(b['spreadMm']) > 0, 'staged by its spread');
    assert.equal(b['staggerMs'], 500, 'one piece at a time');
    assert.deepEqual(b['participantOrder'], ['occ|washer', 'occ|screw'], 'the washer first');
  }
  // A listed piece off the screw's axis loads with that stack as written, with a finding. A second listed screw with no
  // head side has no direction to load along, and does not withhold the stack beside it.
  const loose: Part[] = [...parts, box('shim', 'shim', 12, 3.5, [8, 8, 1]), box('stud', 'stud', -15, 5, [3, 3, 4])];
  const sm = must(buildModel(design(loose, [{ params: { size: 'one' }, parts: loose.map(p => p.id) }]), graphOf([
    { id: 'fit', base: { part: { occ: ['plate'] } }, inputs: [{ stack: [{ occ: ['washer', 'shim'] }, { occ: ['screw', 'stud'] }], how: { kind: 'stack', dir: [0, 0, 1], distance: 20 } }] },
  ], { fit: { title: 'Fit the screw' } })).samples[0], 'sample');
  assert.deepEqual(sm.problems.map(p => [p.code, !!p.warning]), [['NOT_A_FASTENER', false], ['STACK_OFF_AXIS', true]]);
  assert.deepEqual(must(sm.nodes.get('fit')?.instances[0], 'instance').arrivals.map(a => a.occ[0]), ['washer', 'shim', 'screw']);
});

/** Three untaught screws, then a bracket, presented as `presentation` says: the compile, and each displayed step's
 * title, the parts it moves, and whether its camera is the author's. */
async function screwsThenBracket(presentation: Json): Promise<{ compiled: ReturnType<typeof compileGraph>; displayed: { key: string; title: string; moves: string; authored: boolean }[] }> {
  const model = buildModel(design(coverParts, [{ params: { size: 'one' }, parts: coverParts.map(p => p.id) }]), graphOf([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } },
    inputs: [screws({ kind: 'place', dir: [0, 0, 1], distance: 20 }), then] }], { load: { title: 'Fit the first screw', ...presentation } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].map(p => p.message), []);
  const compiled = compileGraph(model);
  const doc = compiled.doc as unknown as Doc;
  const moving = (t: Track): boolean => JSON.stringify(t.from) !== JSON.stringify(t.to);
  const slots = new Map(compiled.cameraSlots.map(s => [s.key, s.authored]));
  const displayed = doc.seq.steps.filter(st => !(st as unknown as Json)['continues']).map(st => ({ key: st.key, title: st.title,
    moves: [...new Set(tracksOf(doc, st.key).filter(moving).map(t => t.target.slice(4)))].sort().join(','), authored: !!slots.get(st.key) }));
  return { compiled, displayed };
}

/** A left and a right join, each a corner taking three screws then a bracket (and, with `classes`, a second corner taking
 * one screw then a bracket: another identity class), the right camera linked to the left: each displayed step's title and
 * the step its view is linked to. */
async function linkedSides(left: Json, right: Json, classes = true): Promise<{ errors: string[]; rows: [string, string, string | null][] }> {
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const view = must(groundViews('BOTTOM')[3], 'a standing view');
  const side = (s: string, x: number): Part[] => [
    box(`${s}c0`, `corner${s}`, x, 0), ...[0, 1, 2].map(i => ({ id: `${s}a${i}`, name: `screw${s}`, at: [x - 6 + i * 6, 0, 8] as Vec3, size: [3, 3, 6] as Vec3, head: [0, 0, 1] as Vec3 })), box(`${s}b0`, `bracket${s}`, x + 8, 7, [4, 4, 4]),
    ...(classes ? [box(`${s}c1`, `corner${s}`, x + 100, 0, [24, 20, 10]), { id: `${s}a3`, name: `screw${s}`, at: [x + 100, 0, 8] as Vec3, size: [3, 3, 6] as Vec3, head: [0, 0, 1] as Vec3 }, box(`${s}b1`, `bracket${s}`, x + 108, 7, [4, 4, 4])] : []),
  ];
  const join = (id: string, s: string): Json => ({ id, chapter: 'Bench', base: { part: { name: `corner${s}` } }, inputs: [
    { part: { name: `screw${s}` }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }, { part: { name: `bracket${s}` }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] });
  const { compiled, rows } = narrated([...side('L', 100), ...side('R', 500)], [join('left', 'L'), join('right', 'R')], {
    left: { title: 'Fit the first screw', ...left, camera: { view, reason: 'The screws from above' } },
    right: { title: 'Fit the first screw', ...right, camera: { orientationLink: { join: 'left', transform: 'identity' } } } });
  return { errors: [...compiled.errors, ...compiled.untitled].map(e => `${e.code}: ${e.message}`),
    rows: (rows as unknown as Json[]).map(r => [String(r['key']), String(r['title']), ((r['orientationLink'] as Json | undefined)?.['stepKey'] as string | undefined) ?? null]) };
}
// Written when each screw was a step of its own: the later screws and the bracket, and the other corner's first step.
const perCopy = { heads: ['Fit the second screw', 'Fit the third screw', 'Fit the bracket'], classes: ['Fit the other corner screw'] };

test('a camera link pairs displayed heads class by class where one class folds its copies and the other does not', async () => {
  const { errors, rows } = await linkedSides(perCopy, perCopy);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows, [
    ['js_left', 'Fit the first screw', null], ['js_left_b2', 'Fit the bracket', null],
    ['js_left_2', 'Fit the other corner screw', null], ['js_left_2_b2', 'Fit the second screw', null],
    ['js_right', 'Fit the first screw', 'js_left'], ['js_right_b2', 'Fit the bracket', 'js_left_b2'],
    ['js_right_2', 'Fit the other corner screw', 'js_left_2'], ['js_right_2_b2', 'Fit the second screw', 'js_left_2_b2'],
  ], 'the second class links to the second class');
});

test('a camera link pairs displayed heads whatever numbering each join keeps: the bracket with the bracket', async () => {
  // The left heads are written per copy, the right heads for the displayed steps.
  const { errors, rows } = await linkedSides({ heads: perCopy.heads }, { heads: ['Fit the bracket'] }, false);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows, [['js_left', 'Fit the first screw', null], ['js_left_b2', 'Fit the bracket', null], ['js_right', 'Fit the first screw', 'js_left'], ['js_right_b2', 'Fit the bracket', 'js_left_b2']]);
});

test('a camera link between joins that fold nothing pairs each displayed head with the same displayed head', async () => {
  // Taught in batches, nothing folds: the n-th step of the right links to the n-th of the left, as before the default.
  const taught = { heads: ['Fit the bracket'], classes: ['Fit the other corner screw'], teaching: { batches: [[0], [1]] } };
  const { errors, rows } = await linkedSides(taught, taught);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map(r => [r[0], r[2]]), [['js_left', null], ['js_left_b2', null], ['js_left_2', null], ['js_left_2_b2', null],
    ['js_right', 'js_left'], ['js_right_b2', 'js_left_b2'], ['js_right_2', 'js_left_2'], ['js_right_2_b2', 'js_left_2_b2']]);
});

test('heads written for every copy\'s own step keep naming their steps once the copies stagger: titles, camera.heads, no new refusal', async () => {
  const { groundViews } = await import('../../core/gizmo-views.ts');
  const view = must(groundViews('BOTTOM')[3], 'a standing view');
  // The reviewer's case: written when each screw was a step of its own (heads 1 and 2 the later screws, 3 the bracket).
  const written = { heads: ['Fit the second screw', 'Fit the third screw', 'Fit the bracket'], camera: { heads: { 3: { view, reason: 'The bracket from its open side' } } } };
  const { compiled, displayed } = await screwsThenBracket(written);
  assert.deepEqual(compiled.errors, [], 'camera.heads.3 still names a head the join displays');
  assert.deepEqual(compiled.untitled, []);
  assert.deepEqual(displayed.map(d => [d.title, d.moves, d.authored]), [['Fit the first screw', 's0,s1,s2', false], ['Fit the bracket', 'other', true]], 'the bracket keeps its title and its camera');
  // The titles of the folded screws title nothing now: said, never reassigned.
  const folded = compiled.warnings.filter(w => w.code === 'HEAD_FOLDED').map(w => w.message);
  assert.equal(folded.length, 2, folded.join(' | '));
  assert.ok(folded[0]?.includes('heads[0]') && folded[1]?.includes('heads[1]'), folded.join(' | '));
  // A camera written for a folded screw is warned too, not refused as a head the join does not display.
  const screwCamera = await screwsThenBracket({ ...written, camera: { heads: { 2: { view, reason: 'The third screw' }, 3: { view, reason: 'The bracket' } } } });
  assert.deepEqual(screwCamera.compiled.errors, []);
  assert.ok(screwCamera.compiled.warnings.some(w => w.code === 'HEAD_FOLDED' && w.message.includes('camera.heads.2')));
  assert.deepEqual(screwCamera.displayed.map(d => d.authored), [false, true]);
  // Written for the steps as displayed, heads and camera.heads number those steps, and nothing is folded.
  const current = await screwsThenBracket({ heads: ['Fit the bracket'], camera: { heads: { 1: { view, reason: 'The bracket from its open side' } } } });
  assert.deepEqual(current.compiled.errors, []);
  assert.deepEqual(current.displayed.map(d => [d.title, d.moves, d.authored]), [['Fit the first screw', 's0,s1,s2', false], ['Fit the bracket', 'other', true]]);
  assert.deepEqual(current.compiled.warnings.filter(w => w.code === 'HEAD_FOLDED'), []);
  // Before any title for the bracket, the missing one is the displayed step's: heads[0].
  const untitled = await screwsThenBracket({});
  assert.deepEqual(untitled.compiled.untitled.map(p => p.message.match(/step (heads\[\d+\])/)?.[1]), ['heads[0]']);
});

test('a unit put together before a step that comes into sight whole there is named by its result as it stands', async () => {
  // A split vertical is taught once and its others shown done as copies. The door takes one the reader never
  // saw real, so it comes into sight whole with its strip. The reader picks up a split vertical, not its two halves.
  const ps: Part[] = [0, 1, 2, 3].flatMap(i => [
    box(`halfB${i}`, 'half_b', i * 100, 0), box(`halfA${i}`, 'half_a', i * 100, 10),
    i < 2 ? box(`clip${i}`, 'clip', i * 100, 16, [4, 4, 2]) : box(`tape${i}`, 'tape', i * 100, 16, [4, 4, 2]),
  ]);
  const project = one(ps);
  for (const occ of project.occ.values()) occ.scope = [Number(occ.occId.slice(-1)) < 2 ? 'Side_Assembly' : 'Door_Assembly'];
  const model = buildModel(project, graphOf([
    { id: 'split', name: 'Split vertical', chapter: 'Prepare', base: { part: { name: 'half_b' } }, inputs: [{ part: { name: 'half_a' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'side', name: 'Side split vertical', chapter: 'Prepare', base: { result: 'split', in: ['Side_Assembly'] }, inputs: [{ part: { name: 'clip', in: ['Side_Assembly'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'door', name: 'Door split vertical', chapter: 'Prepare', base: { result: 'split', in: ['Door_Assembly'] }, inputs: [{ part: { name: 'tape', in: ['Door_Assembly'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ], {
    split: { title: 'Join the halves', copies: 'Prepare the remaining split verticals' },
    side: { title: 'Fit the side clip', copies: 'Prepare the remaining side vertical' },
    door: { title: 'Fit the door strip', copies: 'Prepare the remaining door vertical' },
  }));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  type Seg = { stepKey: string; sets?: { id: string; name?: string; members?: string[] }[]; tracks: Track[]; bridgeBefore: { visibility: { reveal: string[] } } };
  type Seq = Parameters<typeof import('../../server/sequence/carts.ts').validateCarts>[0] & { carts: { id: string; label: string; unit?: boolean; history: { step: string; add?: string[] }[] }[]; groups: { id: string; members: string[] }[]; stageTimelines: Record<string, { segments: Seg[] }> };
  const seq = (compiled.doc as unknown as { seq: Seq }).seq;
  const segments = Object.values(seq.stageTimelines).flatMap(t => t.segments);
  const named = segments.flatMap(seg => (seg.sets ?? []).filter(set => !set.members).map(set => [seg.stepKey, set.id, set.name]));
  const doorUnit = must(seq.carts.find(cart => cart.history.some(e => e.add?.includes('occ|halfB2'))), 'the door\'s split vertical');
  assert.equal(doorUnit.label, 'Door split vertical', 'the cart keeps the name the unit ends with');
  assert.deepEqual(named, [['js_door', doorUnit.id, 'Split vertical']], 'only the door step names its unit, as it stands there; the side unit was in sight already');
  // What the Builder's legend makes of it: the parts the door step brings into sight without moving them are that unit whole.
  const door = must(segments.find(seg => seg.stepKey === 'js_door'), 'door segment');
  const moving = new Set(door.tracks.map(t => t.target));
  const introduced = door.bridgeBefore.visibility.reveal.filter(k => !moving.has(k));
  const { cartAtomsAt, validateCarts } = await import('../../server/sequence/carts.ts');
  const members = new Map(seq.groups.map(g => [g.id, g.members]));
  const before = (cart: { id: string }) => [...new Set(cartAtomsAt(seq, cart.id, 'js_side_copies').flatMap(a => members.get(a) ?? [a]))];
  const { trackerAppearingUnits } = await import('../../core/stage-tracker.js');
  const whole = trackerAppearingUnits(introduced, seq.carts.filter(c => c.unit).map(c => ({ id: c.id, keys: before(c) })));
  assert.deepEqual(whole.units.map(u => u.id), [doorUnit.id]);
  assert.deepEqual([...must(whole.units[0], 'unit').keys].sort(), ['occ|halfA2', 'occ|halfB2']);
  assert.deepEqual(validateCarts(seq), []);
  const { validateStageTimelineSequence } = await import('../../server/sequence/validate.ts');
  assert.deepEqual(validateStageTimelineSequence(seq as never), []);
});

test('a step working on a joined unit writes no aim its author did not name: each head carries on the one before it', () => {
  // Two halves joined end to end, then a pin securing the joint: the half that arrived first is part of the unit.
  const ps: Part[] = [box('halfB', 'half_b', 0, 0, [100, 20, 10]), box('halfA', 'half_a', 100, 0, [100, 20, 10]), box('pin', 'pin', 50, 6, [4, 4, 2])];
  const join = { id: 'split', chapter: 'Prepare', base: { part: { occ: ['halfB'] } }, inputs: [
    { part: { occ: ['halfA'] }, how: { kind: 'place', dir: [1, 0, 0], distance: 30 } },
    { part: { occ: ['pin'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } },
  ] };
  const { compiled, rows } = narrated(ps, [join], { split: { title: 'Join the halves', heads: ['Secure the joint'], teaching: { batches: [[0], [1]] } } });
  assert.deepEqual(compiled.errors, []);
  // The stage's first step names none, so both heads frame everything the stage shows (server/sequence/view-link.ts resolveStepFocus).
  assert.deepEqual([rows.find(r => r.key === 'js_split')?.focus, rows.find(r => r.key === 'js_split_b2')?.focus], [undefined, undefined]);
});

test('a result its continuations split between subassemblies shows its remaining copies before they are taken', () => {
  // Four split verticals: two go on into side verticals (a clip each), two into door verticals (a strip each), all in
  // one chapter. The door's taught unit is a copy of the split vertical no step before it showed joined.
  const ps: Part[] = [0, 1, 2, 3].flatMap(i => [
    box(`halfB${i}`, 'half_b', i * 100, 0), box(`halfA${i}`, 'half_a', i * 100, 10),
    i < 2 ? box(`clip${i}`, 'clip', i * 100, 16, [4, 4, 2]) : box(`tape${i}`, 'tape', i * 100, 16, [4, 4, 2]),
  ]);
  const project = one(ps);
  for (const occ of project.occ.values()) occ.scope = [Number(occ.occId.slice(-1)) < 2 ? 'Side_Assembly' : 'Door_Assembly'];
  const joins = [
    { id: 'split', chapter: 'Prepare', base: { part: { name: 'half_b' } }, inputs: [{ part: { name: 'half_a' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
    { id: 'side', chapter: 'Prepare', base: { result: 'split', in: ['Side_Assembly'] }, inputs: [{ part: { name: 'clip', in: ['Side_Assembly'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
    { id: 'door', chapter: 'Prepare', base: { result: 'split', in: ['Door_Assembly'] }, inputs: [{ part: { name: 'tape', in: ['Door_Assembly'] }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] },
  ];
  const model = buildModel(project, graphOf(joins, {
    split: { title: 'Join the halves', copies: 'Prepare the remaining split verticals' },
    side: { title: 'Fit the side clip', copies: 'Prepare the remaining side vertical' },
    door: { title: 'Fit the door strip', copies: 'Prepare the remaining door vertical' },
  }));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(model.steps.map(s => s.key), ['js_split', 'js_split_copies', 'js_side', 'js_side_copies', 'js_door', 'js_door_copies'], 'the split verticals\' copies show before their continuations take them');
  const states = must(model.samples[0], 'sample').states;
  const door = must(states.get('js_door'), 'door');
  for (const p of ['halfB2', 'halfA2']) assert.ok(door.start.has(p) && !door.away?.has(p), `${p}: the door's unit comes back into sight as the real unit worked on`);
  const copies = must(states.get('js_split_copies')?.represented?.[0], 'split copies');
  assert.equal(copies.copies.length, 3, 'every remaining split vertical shown done');
  assert.deepEqual([...copies.standsFor].sort(), ['halfA1', 'halfA3', 'halfB1', 'halfB3'], 'the door\'s unit lands with the step that takes it');
  assert.deepEqual(violations(model), []);
  // A continuation showing every copy done in turn still defers the copies to it.
  const whole = buildModel(one(ps.filter(p => Number(p.id.slice(-1)) < 2)), graphOf([joins[0] as Json, { ...joins[1], base: { result: 'split' }, inputs: [{ part: { name: 'clip' }, how: { kind: 'place', dir: [0, 0, 1], distance: 10 } }] }], {
    split: { title: 'Join the halves', copies: 'Prepare the remaining split verticals' }, side: { title: 'Fit the clip', copies: 'Prepare the remaining verticals' },
  }));
  assert.ok(!whole.steps.some(s => s.join === 'split' && s.kind === 'copies'), 'deferred to the continuation');
});

// Two mirrored motor units: a pulley with two set screws goes onto each motor's shaft, the set screws are tightened with
// the pulley where the belt needs it, then each motor goes onto its plate. The right motor is the left one mirrored
// across x, so its own +x points the other way in the CAD.
function mirroredMotors(): Project {
  const parts: Part[] = [
    { id: 'motorL', name: 'motor', at: [-60, 0, 0], size: [42, 42, 40] }, { id: 'motorR', name: 'motor', at: [60, 0, 0], size: [42, 42, 40] },
    { id: 'pulleyL', name: 'pulley', at: [-60, 0, 30], size: [12, 12, 16] }, { id: 'pulleyR', name: 'pulley', at: [60, 0, 30], size: [12, 12, 16] },
    { id: 'screwLa', name: 'set screw', at: [-53, 0, 30], size: [3, 3, 3], head: [1, 0, 0] }, { id: 'screwLb', name: 'set screw', at: [-67, 0, 30], size: [3, 3, 3], head: [-1, 0, 0] },
    { id: 'screwRa', name: 'set screw', at: [53, 0, 30], size: [3, 3, 3], head: [-1, 0, 0] }, { id: 'screwRb', name: 'set screw', at: [67, 0, 30], size: [3, 3, 3], head: [1, 0, 0] },
    { id: 'plateL', name: 'plate', at: [-60, 0, -22], size: [60, 60, 4] }, { id: 'plateR', name: 'plate', at: [60, 0, -22], size: [60, 60, 4] },
  ];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const right = must(project.occ.get('motorR'), 'right motor');
  right.world = [[-1, 0, 0, 60], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  return project;
}
const motorChain = (lock: Json): Json[] => [
  { id: 'drive', chapter: 'Motors', base: { part: { name: 'motor' } }, rests: { face: 'BOTTOM', reason: 'The motor stands on its back with the shaft up' },
    inputs: [{ part: { name: 'pulley' }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }, { part: { name: 'set screw' }, how: { kind: 'screw', distance: 10 } }] },
  lock,
  { id: 'mount', chapter: 'Motors', base: { result: 'lock' }, inputs: [{ part: { name: 'plate' }, how: { kind: 'place', dir: [0, 0, -1], distance: 30 } }] },
];
const motorTitles = { drive: { title: 'Fit the pulley', heads: ['Fit the set screws'], classes: ['Fit the other pulley'] }, lock: { title: 'Lock the pulley', classes: ['Lock the other pulley'] }, mount: { title: 'Mount the motor', classes: ['Mount the other motor'] } };

test('a stationary step sits in its unit\'s chain after a join: it shows the whole unit, works on the parts it names, side reads each mirrored unit\'s own frame', () => {
  const project = mirroredMotors();
  const lock = { id: 'lock', verb: 'inspect', base: { result: 'drive' }, parts: [{ name: 'set screw', side: 'base:+x' }] };
  const model = buildModel(project, graphOf(motorChain(lock), motorTitles));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), []);
  assert.deepEqual(model.walk, ['drive', 'lock', 'mount'], 'the step is placed by its base: after the pulley goes on, before the motor goes onto its plate');
  const sm = must(model.samples[0], 'sample');
  const node = must(sm.nodes.get('lock'), 'lock');
  // Each mirrored unit keeps the set screw on its own motor's +x side: the left one at +x in the CAD, the right one at -x.
  assert.deepEqual([...must(node.worked, 'worked').entries()].map(([inst, parts]) => [inst, parts]).sort(), [['drive#0', ['screwLa']], ['drive#1', ['screwRa']]]);
  // The step shows the whole unit as the pulley join left it, with nothing arriving, and the next join continues it.
  for (const step of model.steps.filter(st => st.join === 'lock')) {
    const state = must(sm.states.get(step.key), step.key);
    const unit = must(state.played, 'played').partsAfter;
    assert.deepEqual([...state.start].sort(), [...unit].sort(), `${step.key} starts with the whole unit`);
    assert.deepEqual([...state.finish].sort(), [...unit].sort(), `${step.key} ends with the whole unit`);
    assert.equal(unit.length, 4, 'motor, pulley and both set screws');
    assert.deepEqual(state.arrivals, []);
  }
  assert.deepEqual(sm.nodes.get('mount')?.instances.map(i => [...i.baseParts].sort()), node.instances.map(i => [...i.partsAfter].sort()), 'the motor goes onto its plate as the lock left it');
  assert.deepEqual(violations(model), [], 'no unit split, no extra bench unit');
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  const doc = compiled.doc as unknown as Doc;
  const keys = doc.seq.steps.map(s => s.key);
  const first = (join: string): number => keys.findIndex(k => k === `js_${join}`);
  assert.ok(first('drive') < first('lock') && first('lock') < first('mount'), keys.join(', '));
  const row = must((doc.seq.steps as unknown as { key: string; inspection?: boolean; focus?: string[] }[]).find(s => s.key === 'js_lock'), 'lock row');
  assert.equal(row.inspection, true, 'read-only: admitted where its scene shows the unit');
  assert.equal(row.focus, undefined, 'it writes no aim its author did not name');
  assert.ok(tracksOf(doc, 'js_lock').every(t => JSON.stringify(t.from) === JSON.stringify(t.to)), 'nothing moves');
});

test('the moves of fasteners in their unit sit in its chain by their base and take side in each mirrored unit as the stationary step does', () => {
  const project = mirroredMotors();
  const loosen = { id: 'loosen', verb: 'unscrew', base: { result: 'drive' }, parts: [{ name: 'set screw', side: 'base:+x' }], distance: 4 };
  const tighten = { id: 'tighten', verb: 'retighten', base: { result: 'loosen' }, parts: [{ name: 'set screw', side: 'base:+x' }], distance: 4 };
  const chain = motorChain(loosen);
  const model = buildModel(project, graphOf([...chain.slice(0, 2), tighten, { ...must(chain[2], 'mount'), base: { result: 'tighten' } }],
    { drive: motorTitles.drive, mount: motorTitles.mount, loosen: { title: 'Back the set screw out', classes: ['Back the other set screw out'] }, tighten: { title: 'Tighten the set screw', classes: ['Tighten the other set screw'] } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), []);
  assert.deepEqual(model.walk, ['drive', 'loosen', 'tighten', 'mount']);
  const sm = must(model.samples[0], 'sample');
  for (const id of ['loosen', 'tighten']) assert.deepEqual(sm.nodes.get(id)?.instances.map(i => i.arrivals.flatMap(a => a.occ)), [['screwLa'], ['screwRa']], `${id} moves the screw on each motor's own +x side`);
  assert.deepEqual(violations(model), []);
  assert.deepEqual(compileGraph(model).errors, []);
});

test('a stationary step\'s refusals agree with where it goes: a base is a result, side needs one, a bench inspection points into the chain', () => {
  const shapes = (join: Json): string[] => { const problems: Problem[] = []; normalizeJoin(join, problems); return problems.map(p => p.message); };
  assert.deepEqual(shapes({ id: 'lock', verb: 'inspect', base: { result: 'drive' }, parts: [{ name: 'set screw', side: 'base:+x' }] }), []);
  assert.deepEqual(shapes({ id: 'tight', verb: 'retighten', base: { result: 'drive' }, parts: [{ name: 'set screw', side: 'base:+x' }] }), [], 'every join working in its unit takes side');
  assert.match(shapes({ id: 'lock', verb: 'inspect', base: { part: { name: 'motor' } }, parts: ['set screw'] }).join('\n'), /base: \{result: <join id>\}/);
  assert.match(shapes({ id: 'look', verb: 'inspect', parts: [{ name: 'set screw', side: 'base:+x' }] }).join('\n'), /an inspect in a unit's chain, base: \{result: <join id>\}/);
  // A bench inspection of parts already joined in a unit shows part of it, and says where it belongs.
  const project = mirroredMotors();
  const bench = { id: 'lock', verb: 'inspect', chapter: 'Motors', parts: [{ name: 'set screw' }] };
  const split = buildModel(project, graphOf([...motorChain(bench).slice(0, 1), bench, { ...must(motorChain(bench)[2], 'mount'), base: { result: 'drive' } }], motorTitles));
  const report = checkInvariants(split, split.graph).violations.filter(v => v.code === 'UNIT_SPLIT' && v.join === 'lock');
  assert.ok(report.length && report.every(v => v.message.includes('move lock after that join')), JSON.stringify(report.map(v => v.message)));
  // Continuing a bench inspection names the same placement.
  const continued = buildModel(project, graphOf(motorChain(bench), motorTitles));
  const refusal = must(continued.problems.find(p => p.code === 'INSPECTION_HAS_NO_RESULT'), 'refusal');
  assert.ok(refusal.alternatives?.some(a => a.includes('move lock after the join whose unit it works on')), JSON.stringify(refusal));
  // A part the unit does not hold yet is not worked on there: the refusal names where the step goes instead.
  const early = buildModel(project, graphOf(motorChain({ id: 'lock', verb: 'inspect', base: { result: 'drive' }, parts: [{ name: 'plate' }] }), motorTitles));
  const outside = early.samples.flatMap(s => s.problems).filter(p => p.code === 'NOT_INSTALLED');
  assert.ok(outside.length && outside.every(p => p.alternatives?.some(a => a.startsWith('move lock after the join that brings plate'))), JSON.stringify(outside));
  // A side that keeps nothing in any unit is refused for the parts selector, as for an input.
  const none = buildModel(project, graphOf(motorChain({ id: 'lock', verb: 'inspect', base: { result: 'drive' }, parts: [{ name: 'pulley', side: 'base:-z' }] }), motorTitles));
  assert.deepEqual(none.problems.filter(p => p.code === 'FILTER_EMPTY').map(p => p.message), ['parts[0].side: no part its selector names lies on that side of its base part at any configuration, so the selector names nothing']);
});

test('a stationary step on identical units is taught once and its copies are shown done with the rest of the chain', () => {
  const parts: Part[] = [
    { id: 'motorL', name: 'motor', at: [-60, 0, 0], size: [42, 42, 40] }, { id: 'motorR', name: 'motor', at: [60, 0, 0], size: [42, 42, 40] },
    { id: 'pulleyL', name: 'pulley', at: [-60, 0, 30], size: [12, 12, 16] }, { id: 'pulleyR', name: 'pulley', at: [60, 0, 30], size: [12, 12, 16] },
    { id: 'plateL', name: 'plate', at: [-60, 0, -22], size: [60, 60, 4] }, { id: 'plateR', name: 'plate', at: [60, 0, -22], size: [60, 60, 4] },
  ];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'drive', chapter: 'Motors', base: { part: { name: 'motor' } }, inputs: [{ part: { name: 'pulley' }, how: { kind: 'place', dir: [0, 0, 1], distance: 30 } }] },
    { id: 'lock', verb: 'inspect', base: { result: 'drive' }, parts: ['pulley'] },
    { id: 'mount', chapter: 'Motors', base: { result: 'lock' }, inputs: [{ part: { name: 'plate' }, how: { kind: 'place', dir: [0, 0, -1], distance: 30 } }] },
  ], { drive: { title: 'Fit the pulley', copies: 'Fit the other pulley' }, lock: { title: 'Lock the pulley', copies: 'Lock the other pulley' }, mount: { title: 'Mount the motor', copies: 'Mount the other motor' } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(m => m.problems)].filter(p => !p.warning), []);
  assert.deepEqual(model.steps.map(s => s.key), ['js_drive', 'js_lock', 'js_mount', 'js_mount_copies'], 'each join taught once, the copies shown done once the unit\'s work is done');
  assert.deepEqual(must(model.samples[0], 'sample').copies.classes.get('lock'), [['drive#0', 'drive#1']]);
  assert.deepEqual(violations(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual([compiled.errors, compiled.untitled], [[], []]);
});

for (const verb of ['prepare', 'inspect']) test(`a remainder first worked stationary by ${verb} has its existing cart members before later arrivals`, async () => {
  const parts: Part[] = [box('body', 'duct', 0, 0, [60, 60, 10]), box('lid', 'lid', 0, 10, [60, 60, 10])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([
    { id: 'rest', verb: 'given' },
    { id: 'check', verb, name: 'Machine', chapter: 'Work', base: { result: 'rest' }, ...(verb === 'prepare' ? { operations: [{ id: 'drill', faces: [{ part: { occ: ['body'] }, groups: ['fg_drill'] }] }] } : { parts: [{ occ: ['body'] }] }) },
    { id: 'install', name: 'Machine', chapter: 'Close', base: { result: 'check' }, inputs: [{ part: { occ: ['lid'] }, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'finish', verb: 'inspect', name: 'Machine', chapter: 'Close', base: { result: 'install' }, parts: [{ occ: ['body', 'lid'] }] },
  ], { check: { title: 'Check the body' }, install: { title: 'Fit the lid' }, finish: { title: 'Check the whole' } });
  const out = compileGraph(buildModel(project, graph));
  assert.deepEqual(out.errors, []);
  const { cartAtomsAt, validateCarts } = await import('../../server/sequence/carts.ts');
  const { sequenceDocProblems } = await import('../../server/sequence/validate.ts');
  type Seq = Parameters<typeof cartAtomsAt>[0] & { groups: { id: string; members: string[] }[]; carts: { id: string }[] };
  const seq = (out.doc as unknown as { seq: Seq }).seq;
  assert.deepEqual(sequenceDocProblems(out.doc as never), []);
  assert.deepEqual(validateCarts(seq), []);
  assert.equal(seq.carts.length, 1, 'one continuing unit');
  const members = new Map(seq.groups.map(g => [g.id, g.members]));
  const held = (step: string) => cartAtomsAt(seq, must(seq.carts[0], 'cart').id, step).flatMap(a => members.get(a) ?? [a]).sort();
  assert.deepEqual(held('js_check'), ['occ|body'], 'the remainder is already present at stationary work');
  assert.deepEqual(held('js_install'), ['occ|body', 'occ|lid'], 'the arrival joins only when installed');
  assert.deepEqual(held('js_finish'), ['occ|body', 'occ|lid'], 'later stationary work preserves membership');
  const untouched = compileGraph(buildModel(project, graphOf([{ id: 'rest', verb: 'given', name: 'Machine' }])));
  assert.deepEqual((untouched.doc as unknown as { seq: { carts?: unknown[] } }).seq.carts ?? [], [], 'an unworked remainder is no displayed cart');
});

test('configured focus materializes a scene once per configuration rather than for every absent alternative', () => {
  const parts = Array.from({ length: 80 }, (_, i) => box('p'+i, 'plate '+i, i*30, 0, [10, 10, 10]));
  const project = design(parts, Array.from({ length: 4 }, (_, c) => ({ params: { size: String(c) }, parts: parts.filter((_, i) => i%4 === c).map(p => p.id) })));
  const graph = graphOf([{ id: 'look', verb: 'inspect', chapter: 'Inspect', parts: [{ name: 'plate *' }] }], { look: { title: 'Inspect the plates', camera: { view: 'FRONT', focus: [{ part: { name: 'plate *' } }], reason: 'Show the plates selected by this configuration' } } });
  const model = buildModel(project, graph), scenes = guideScenes(model);let reads = 0;
  for (const states of scenes.states.values()) for (const state of states.values()) {
    const descriptor = must(Object.getOwnPropertyDescriptor(state, 'start'), 'lazy scene getter');
    Object.defineProperty(state, 'start', { get(): unknown { reads++; return Reflect.apply(must<() => unknown>(Reflect.get(descriptor, 'get'), 'lazy scene getter'), state, []); } });
  }
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.ok(reads <= 100, `80 alternatives across four configurations must not rebuild whole scenes per absent part: ${reads} reads`);
  const focus = (compiled.doc as unknown as { seq: { steps: { focus?: string[] }[] } }).seq.steps[0]?.focus;
  assert.deepEqual(new Set(focus), new Set(parts.map(p => 'occ|'+p.id)), 'the complete configured focus is preserved');
});

test('a reverse unit insertion can stop at its last path waypoint, then push home without an empty phase', () => {
  const parts: Part[] = [box('frame', 'frame', 0, 0, [80, 80, 4]), box('body', 'body', 0, 4, [20, 20, 4]), box('cap', 'cap', 0, 8, [8, 8, 4])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const g = graphOf([
    { id: 'prepare', chapter: 'Fit', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'install', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'prepare', short: 5, how: { kind: 'path', via: [[20, 0, 5], [0, 0, 5]] } }] },
    { id: 'seat', verb: 'push', chapter: 'Fit', base: { result: 'install' }, parts: [{ occ: ['body'] }] },
  ], { prepare: { title: 'Prepare the unit' }, install: { title: 'Slide onto the receiver' }, seat: { title: 'Index the unit' } });
  const m = buildModel(project, g), sm = m.samples[0];
  assert.ok(sm);
  assert.deepEqual([...m.problems, ...sm.problems].filter(p => !p.warning), []);
  const install = must(sm.operations.get('install')?.[0], 'install'), seat = must(sm.operations.get('seat')?.[0], 'seat');
  assert.equal(install.phases.length, 1, 'the zero-length leg at the stop is removed');
  assert.deepEqual([install.start.offset, install.end.offset], [[20, 0, 5], [0, 0, 5]]);
  assert.deepEqual([seat.start.offset, seat.end.offset], [[0, 0, 5], [0, 0, 0]]);
  assert.deepEqual(new Set(seat.movers), new Set(['body', 'cap']), 'the whole unit indexes together');
  const compiled = compileGraph(m);
  assert.deepEqual(compiled.errors, []);
  const keys = (compiled.doc as unknown as Doc).seq.steps.map(s => s.key);
  assert.deepEqual(keys, ['js_prepare', 'js_install', 'js_seat']);
});

test('a pin pushed home does not carry the receiver of a future short unit installation', () => {
  const parts: Part[] = [box('frame', 'frame', 60, 0, [20, 20, 4]), box('block', 'block', 0, 0, [20, 20, 10]),
    box('pin', 'pin', 0, 10, [4, 4, 12]), box('cap', 'cap', 0, 18, [10, 10, 2])];
  const project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const model = buildModel(project, graphOf([
    { id: 'pin', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '+z', distance: 20 }, short: 5 }] },
    { id: 'pin_home', verb: 'push', base: { result: 'pin' }, parts: [{ occ: ['pin'] }] },
    { id: 'cap', base: { result: 'pin_home' }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'cap', how: { kind: 'place', dir: '+z', distance: 30 }, short: 10 }] },
    { id: 'installed', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['block'] }] },
  ], { pin: { title: 'Insert the pin' }, pin_home: { title: 'Seat the pin' }, cap: { title: 'Fit the cap' },
    install: { title: 'Install the prepared block' }, installed: { title: 'Seat the complete block' } }));
  const movedAlone = () => checkInvariants(model).violations.filter(v => v.code === 'PART_MOVED_ALONE');
  assert.deepEqual(movedAlone(), [], 'the later complete-unit arrival cannot require the fixed block to move with the earlier pin');
  const sm = must(model.samples[0], 'sample');
  const op = must(sm.operations.get('installed')?.find(o => o.kind === 'push'), 'complete unit push');
  op.movers = ['block'];
  assert.ok(movedAlone().some(v => v.join === 'installed'), 'omitting a member of the unit already installed short still refuses');
});

test('a temporary guide can depart on a different axis and distance from its insertion', () => {
  const project = design([
    { id: 'block', name: 'block', at: [0, 0, -5], size: [20, 20, 10] },
    { id: 'pin', name: 'pin', at: [0, 0, 5], size: [2, 2, 10] },
  ], [{ params: {}, parts: ['block', 'pin'] }]);
  const graph = graphOf([
    { id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '-z', distance: 40 }, leave: { kind: 'slide', dir: '+x', distance: 18.2 } }] },
    { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ], { guide: { title: 'Insert the guide' }, push: { title: 'Fit the pin' } });
  const model = buildModel(project, graph), sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  const entry = must(sm.operations.get('guide')?.find(op => op.movers.includes('pin~guide')), 'entry');
  const exit = must(sm.operations.get('push')?.find(op => op.kind === 'leave'), 'departure');
  assert.deepEqual(sub(entry.start.offset, entry.end.offset), [0, 0, -40]);
  assert.deepEqual(sub(exit.end.offset, exit.start.offset), [18.2, 0, 0]);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_push').some(t => t.target === 'tmpdup|tool-pin-guide' && numAt(t.to, 0) - numAt(t.from, 0) === 18.2));
});

test('an independent tool departure cannot be attached to an ordinary part input or turn a stand-in', () => {
  const ordinary: Problem[] = [], turned: Problem[] = [];
  normalizeJoin({ id: 'ordinary', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '+z', distance: 20 }, leave: { kind: 'place', dir: '+x', distance: 10 } }] }, ordinary);
  normalizeJoin({ id: 'tool', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '+z', distance: 20 }, leave: { kind: 'screw', distance: 10 } }] }, turned);
  assert.ok(ordinary.some(p => p.code === 'BAD_SHAPE'));
  assert.ok(turned.some(p => p.code === 'BAD_SHAPE'));
});

test('a loose-parts magazine can retain a shared short position until a later push', () => {
  const project = design([
    { id: 'carrier', name: 'carrier', at: [5, 0, -1.5], size: [30, 10, 4] },
    { id: 'q1', name: 'cube', at: [0, 0, 0], size: [2, 2, 2] },
    { id: 'q2', name: 'cube', at: [10, 0, 0], size: [2, 2, 2] },
  ], [{ params: {}, parts: ['carrier', 'q1', 'q2'] }]);
  const graph = graphOf([
    { id: 'load', base: { part: { occ: ['carrier'] } }, inputs: [{ carrier: { occ: ['carrier'] }, stack: [{ occ: ['q1'] }, { occ: ['q2'] }], short: 5, how: { kind: 'stack', dir: '+z', distance: 30, spread: 3 } }] },
    { id: 'seat', verb: 'push', base: { result: 'load' }, parts: [{ occ: ['q1', 'q2'] }] },
  ], { load: { title: 'Load the cubes loosely' }, seat: { title: 'Seat the cubes' } });
  const model = buildModel(project, graph), sm = must(model.samples[0], 'sample');
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  const loaded = sm.operations.get('load') ?? [];
  assert.equal(loaded.length, 2);
  assert.ok(loaded.every(op => op.stack && op.stack.unstaged));
  for (const op of loaded) assert.deepEqual(sub(op.end.offset, op.frame), [0, 0, 5]);
  for (const op of sm.operations.get('seat') ?? []) assert.deepEqual(sub(op.end.offset, op.frame), [0, 0, 0]);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.ok(tracksOf(compiled.doc as unknown as Doc, 'js_load').some(t => (t.behaviors as Json | undefined)?.['magazine'] === true));
});

test('a staged magazine still refuses an approach that starts at or inside its short stop', () => {
  const problems: Problem[] = [];
  normalizeJoin({ id: 'load', base: { part: { occ: ['carrier'] } }, inputs: [{ carrier: { occ: ['carrier'] }, stack: [{ occ: ['piece'] }], short: 30, how: { kind: 'stack', dir: '+z', distance: 30 } }] }, problems);
  assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('must be farther out')));
});

test('an independent departure refuses multiple legs until their shared motion window is checked', () => {
  const problems: Problem[] = [];
  normalizeJoin({ id: 'guide', verb: 'tool', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '-z', distance: 40 }, leave: { kind: 'path', via: [[20, 0, 0], [0, 0, 10]] } }] }, problems);
  assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('straight departure')));
});

test('a rigid prepared unit keeps its declared stationary receiver across a later sliding assembly merge', () => {
  const pieces = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('carriage', 'carriage', 0, 20, [10, 10, 10]),
    box('housing', 'housing', 30, 0, [10, 10, 10]), box('bearing', 'bearing', 30, 30, [2, 2, 2]), box('beam', 'beam', 0, 40, [20, 10, 10])];
  const build = (extra: Connection[] = [], installedBeforeCarriage = true) => {
    const project = design(pieces, [{ params: {}, parts: pieces.map(part => part.id) }]);
    project.connections = [{ id: 'rail', kind: 'slides-on', status: 'verified', axis: [1, 0, 0], pattern: '', members: [{ occId: 'frame', role: 'rail' }, { occId: 'carriage', role: 'carriage' }] }, ...extra];
    project.connectionsOf = new Map(pieces.map(part => [part.id, project.connections.filter(connection => connection.members.some(member => member.occId === part.id))]));
    const prepared = { id: 'prepared', base: { part: { occ: ['housing'] } }, inputs: [{ part: { occ: ['bearing'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] };
    const mounted = { id: 'mounted', base: installedBeforeCarriage ? { part: { occ: ['frame'] } } : { result: 'sliding' }, inputs: [{ result: 'prepared', how: { kind: 'place', dir: '+z', distance: 20 } }] };
    const sliding = { id: 'sliding', base: installedBeforeCarriage ? { result: 'mounted' } : { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['carriage'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] };
    const joined = { id: 'joined', base: { part: { occ: ['beam'] } }, inputs: [{ result: installedBeforeCarriage ? 'sliding' : 'mounted', how: { kind: 'place', dir: '+z', distance: 30 } }] };
    const move = { id: 'move', verb: 'actuate', base: { result: 'joined' }, parts: [{ occ: ['beam', 'carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 10 } };
    return buildModel(project, graphOf([prepared, ...(installedBeforeCarriage ? [mounted, sliding] : [sliding, mounted]), joined, move], Object.fromEntries(['prepared', 'mounted', 'sliding', 'joined', 'move'].map(id => [id, { title: id }]))));
  };
  const errors = (model: GraphModel) => model.samples.flatMap(sample => sample.problems).filter(problem => problem.code === 'PARTIAL_MOVER');
  assert.deepEqual(errors(build()), [], 'the complete rigid unit stays attached to its original stationary frame');
  assert.deepEqual(errors(build([], false)), [], 'the complete unit touches only the stationary side of its mixed receiver');
  assert.ok(errors(build([{ id: 'moving-link', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [{ occId: 'bearing', role: 'clamped' }, { occId: 'carriage', role: 'threaded-into' }] }])).length, 'an explicit attachment to the mover still requires its cargo');
  assert.ok(errors(build([{ id: 'internal-slide', kind: 'slides-on', status: 'verified', axis: [1, 0, 0], pattern: '', members: [{ occId: 'bearing', role: 'carriage' }, { occId: 'housing', role: 'rail' }] }])).length, 'an articulated prepared unit cannot be treated as rigid');
});

test('already fitted members in one push window are swept in relative motion without freezing their peers', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  const build = (secondShort = 5, obstacle = false) => {
    const pieces = [box('carrier', 'carrier', 0, -2, [20, 20, 2]), box('first', 'first', 0, 0, [2, 2, 2]), box('second', 'second', 0, 2, [2, 2, 2]), box('obstacle', 'obstacle', 0, 2.5, [2, 2, 2])];
    const project = design(pieces, [{ params: {}, parts: pieces.filter(part => obstacle || part.id !== 'obstacle').map(part => part.id) }]);
    const inputs = [...(obstacle ? [{ part: { occ: ['obstacle'] }, how: { kind: 'place', dir: '+x', distance: 20 } }] : []),
      { part: { occ: ['first'] }, short: 5, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['second'] }, short: secondShort, how: { kind: 'place', dir: '+z', distance: 20 } }];
    const model = buildModel(project, graphOf([
      { id: 'prepare', base: { part: { occ: ['carrier'] } }, inputs },
      { id: 'push', verb: 'push', base: { result: 'prepare' }, parts: [{ occ: ['first', 'second'] }] },
    ], { prepare: { title: 'Prepare the parts' }, push: { title: 'Seat the parts' } }));
    assert.deepEqual(model.samples.flatMap(sample => sample.problems).filter(problem => !problem.warning), []);
    return { project, ops: must(model.samples[0]?.operations.get('push'), 'push operations') };
  };
  const read = async ({ project, ops }: ReturnType<typeof build>) => {
    const results = [];
    for (const piece of ops.flatMap(op => testing.piecesOf(op))) results.push(await testing.sweepWith({ movers: piece.movers, present: presentOf(piece.op), displaced: new Map(displacedOf(piece.op)), phases: piece.phases, hinge: null,
      box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, boxProbe(project)));
    return results;
  };
  const together = build();
  assert.ok((await read(together)).every(answer => answer.status === 'clear'), 'fixed relative contact cannot become a sweep through a frozen peer');
  assert.ok(together.ops.every(op => presentOf(op).includes('carrier')), 'stationary receivers remain checked');
  assert.ok((await read(build(5, true))).some(answer => answer.status === 'collision'), 'a stationary obstacle is never removed with the co-movers');
  const different = build(10);
  assert.ok(different.ops.some(op => op.concurrent?.length), 'different progress retains a relative sweep');
});

test('ejecting a temporary guide leaves completion of identical copies until the finished unit', () => {
  const parts: Part[] = [box('frame', 'frame', 0, -20, [150, 100, 4]), ...[-40, 40].flatMap((x, k) => [
    box('b' + k, 'block', x, 10, [20, 20, 20]), box('p' + k, 'pin', x, 10, [4, 4, 20]), box('r' + k, 'ring', x, 30, [10, 10, 2]),
  ])];
  const p = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const g = graphOf([
    { id: 'pin', chapter: 'Prepare', base: { part: { name: 'block' } }, inputs: [{ part: { name: 'pin' }, short: 25, how: { kind: 'place', dir: '-z', distance: 40 } }] },
    { id: 'guide', chapter: 'Prepare', verb: 'tool', base: { result: 'pin' }, inputs: [{ part: { name: 'pin' }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'ring', chapter: 'Prepare', base: { result: 'guide' }, inputs: [{ part: { name: 'ring' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'home', chapter: 'Prepare', verb: 'push', base: { result: 'ring' }, parts: [{ name: 'pin' }] },
    { id: 'install', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'home', how: { kind: 'place', dir: '+y', distance: 60 } }] },
  ], { pin: { title: 'Insert the pin' }, guide: { title: 'Insert the guide' }, ring: { title: 'Fit the ring' }, home: { title: 'Push out the guide', copies: 'Build the second unit' }, install: { title: 'Install the units' } });
  const m = buildModel(p, g);
  assert.deepEqual([...m.problems, ...m.samples.flatMap(s => s.problems)].filter(p => !p.warning), []);
  const compiled = compileGraph(m), keys = (compiled.doc as unknown as Doc).seq.steps.map(s => s.key);
  assert.ok(!keys.includes('js_ring_copies'), 'an ejected temporary guide must not force an early completion step');
  assert.ok(keys.includes('js_home_copies'), 'the complete second unit is still shown');
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
});

// Each pin pushes its own guide out. In the moved build the second pin stands on another block. Which build the compiler
// reads first must not decide what the pin rests on there, so the second pin is a copy of the first in both.
for (const first of ['stock', 'moved']) test(`a pin that pushes its guide out rests on the block of its own build, the ${first} build read first`, () => {
  const parts: Part[] = [box('bed', 'bed', 20, 0, [220, 40, 10]), box('blockA', 'block', -50, 10), box('blockB', 'block', 50, 10), box('blockC', 'block', 90, 10),
    box('pinA', 'pin', -50, 20, [4, 4, 10]), box('pinB', 'pin', 50, 20, [4, 4, 10])];
  const project = design(parts, ['stock', 'moved'].map(size => ({ params: { size }, parts: parts.map(p => p.id) }))), away = occurrence(box('pinB', 'pin', 90, 20, [4, 4, 10]));
  const [stock, given] = [at(project.samples, 0), at(project.samples, 1)], moved = { ...given, seat: (id: string) => id === 'pinB' ? away : given.seat(id) };
  const samples = first === 'stock' ? [stock, moved] : [moved, stock];
  const model = buildModel({ ...project, samples }, graphOf([
    { id: 'rest', base: { part: { occ: ['bed'] } }, inputs: [{ part: { name: 'block' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'guide', verb: 'tool', base: { result: 'rest' }, inputs: [{ part: { name: 'pin' }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'push', base: { result: 'guide' }, inputs: [{ part: { name: 'pin' }, how: { kind: 'place', dir: '+z', distance: 25 } }] },
  ], { rest: { title: 'Place the blocks' }, guide: { title: 'Insert the guides' }, push: { title: 'Push out the guides' } }));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)], []);
  const second = (sm: SampleModel): unknown => [sm.sample.label, [...sm.copies.windows].filter(([key]) => key.startsWith('push')).map(([, copy]) => Object.fromEntries(copy.mapping))];
  assert.deepEqual(Object.fromEntries(model.samples.map(second) as [string, unknown][]), {
    stock: [{ pinA: 'pinB', 'pinA~guide': 'pinB~guide', blockA: 'blockB' }], moved: [{ pinA: 'pinB', 'pinA~guide': 'pinB~guide', blockA: 'blockC' }],
  });
});

// A build is read again when its project is another one, though the build itself is the same object.
test('what a build shows is remembered for its own project only', () => {
  const parts: Part[] = [box('block', 'block'), box('pin', 'pin', 0, 10, [4, 4, 10])], project = design(parts, [{ params: { size: 'one' }, parts: parts.map(p => p.id) }]);
  const graph = graphOf([]), sample = at(project.samples, 0), named = (own: Project): string[] => resolveSelector(own, graph, sample, { name: 'pin' });
  assert.deepEqual(named(project), ['pin']);
  const renamed = new Map(project.occ);
  renamed.set('pin', { ...must(renamed.get('pin'), 'pin'), name: 'dowel' });
  assert.deepEqual(named({ ...project, occ: renamed }), []);
  assert.deepEqual(named(project), ['pin']);
});

test('whether two instances are copies is read from each build, also where the step itself is the same in both', () => {
  const parts = ['A', 'B'].flatMap((side, i) => [box('corner' + side, 'corner', 100 * i), box('insert' + side, 'insert', 100 * i, 6, [4, 4, 2]), box('cap' + side, 'cap', 100 * i, 10, [20, 20, 6])]);
  const model = buildModel(design(parts, ['one', 'two'].map(variant => ({ params: { variant }, parts: parts.map(p => p.id) }))), graphOf([
    { id: 'fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'close', base: { result: 'fit' }, inputs: [{ part: { name: 'cap' }, how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ], { fit: { title: 'Fit the inserts' }, close: { title: 'Close the corners' } }));
  const one = at(model.samples, 0), given = at(model.samples, 1), fit = must(given.nodes.get('fit'), 'fit');
  const aside = { ...fit, instances: fit.instances.map((inst, i) => i ? { ...inst, arrivals: inst.arrivals.map(a => ({ ...a, dir: [1, 0, 0] as Vec3 })) } : inst) }, two = { ...given, nodes: new Map(given.nodes).set('fit', aside) };
  assert.equal(one.nodes.get('close'), two.nodes.get('close'), 'the caps go on by one and the same step');
  assert.deepEqual([one, two, one].map(sm => copiesOf(model, sm).classes.get('close')?.length), [1, 2, 1]);
});
