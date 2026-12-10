// Shared authoring values (server/joins/vars.ts): a field references a named, typed value and the graph resolves it
// before anything reads it. A changed value reaches every reader and the physical cache key, an unresolvable
// reference takes the field's default as a warning, a view is read in the receiving part's own frame, and identical
// cameras become Builder links. Synthetic boxes stand in for CAD, then the API on the enclosure fixture.
//
// Run from the repository root (after the browser build): node tests/server/joins_vars.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin, normalizeVar, physicalOf } from '../../server/joins/model.ts';
import type { Graph, Problem, Var } from '../../server/joins/model.ts';
import { must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Arrival, GraphModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { localView, referenceProblems, resolveMechanics } from '../../server/joins/vars.ts';
import { gizmoView, gizmoViewName, gizmoViews, qaxis, qmul } from '../../core/gizmo-views.ts';
import type { Mat } from '../../server/numeric.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-vars-'));
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;

interface Part { id: string; name: string; at: Vec3; size: Vec3; turned?: boolean; rotation?: number[][] }
/** A box seated at `at`, turned a quarter about CAD +Z when `turned`, or by its own `rotation` (rows). */
function occurrence(p: Part): Occurrence {
  const turn = p.rotation ?? (p.turned ? [[0, -1, 0], [1, 0, 0], [0, 0, 1]] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  const size = [0, 1, 2].map(i => [0, 1, 2].reduce((s, k) => s + Math.abs(turn[i]?.[k] ?? 0) * numAt(p.size, k), 0)) as Vec3;
  const half = size.map(v => v / 2) as Vec3, own = p.size.map(v => v / 2) as Vec3;
  const world: Mat = [0, 1, 2].map(i => [...(turn[i] ?? []), numAt(p.at, i)]).concat([[0, 0, 0, 1]]);
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [], world,
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: own.map(v => -v) as Vec3, max: own }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'vars', projectId: 'vars', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], presentation: Json = {}, vars: Json = {}): Graph {
  const graph = emptyGraph('vars'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = presentation;
  if (Object.keys(vars).length) graph.vars = vars as Record<string, Var>;
  return graph;
}

/** Three corners, one turned a quarter about CAD +Z, each getting an insert from above. */
function corners(distance: Json | number = { var: 'insert.distance' }): Project & { graphOf: (presentation?: Json, vars?: Json) => Graph } {
  const parts: Part[] = [0, 1, 2].flatMap(i => [
    { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 30, 10] as Vec3, turned: i === 2 },
    { id: `insert${i}`, name: 'insert', at: [i * 100, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const insert = (id: string, i: number): Json => ({ id, chapter: `Corner ${i}`, base: { part: { occ: [`corner${i}`] } }, inputs: [{ part: { occ: [`insert${i}`] }, how: { kind: 'place', dir: '+z', distance } }] });
  const project = design(parts);
  return Object.assign(project, { graphOf: (presentation: Json = {}, vars: Json = {}) => graphOf([insert('a', 0), insert('b', 1), insert('c', 2)], presentation, vars) });
}
/** Join a's first arrival in a built model. */
const firstArrival = (model: GraphModel): Arrival => must(must(must(model.samples[0], 'sample').nodes.get('a'), 'a').instances[0], 'instance').arrivals[0] as Arrival;
const distances = (graph: Graph, project: Project): number[] => [firstArrival(buildModel(project, graph)).distance];

function remainderDatum(reverseInventory = false): GraphModel {
  const parts: Part[] = [
    { id: 'brace', name: 'brace', at: [40, 0, 0], size: [10, 10, 10], turned: true },
    { id: 'core', name: 'core', at: [0, 0, 0], size: [20, 20, 10] },
    { id: 'insert', name: 'insert', at: [0, 0, 6], size: [4, 4, 2] },
  ];
  if (reverseInventory) parts.reverse();
  return buildModel(design(parts), graphOf([
    { id: 'rest', verb: 'given', workingFrame: { axis: '+z', angle: 0, pivot: { part: { occ: ['core'] }, at: [0.5, 0.5, 0] } } },
    { id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ part: { occ: ['insert'] }, how: { kind: 'place', dir: 'base:+x', distance: 20 } }] },
  ]));
}

test('an implicit remainder uses its working-frame pivot body as the local approach datum', () => {
  for (const reversed of [false, true]) {
    const model = remainderDatum(reversed), sm = must(model.samples[0], 'sample');
    assert.deepEqual([...model.problems, ...sm.problems].filter(p => !p.warning), []);
    const inst = must(sm.nodes.get('fit')?.instances[0], 'fit instance');
    assert.deepEqual(inst.arrivals[0]?.dir, [1, 0, 0], 'the declared datum determines base:+x, regardless of inventory order');
    assert.deepEqual(new Set(inst.baseParts), new Set(['brace', 'core']), 'choosing a datum never drops the rest of the rigid unit');
  }
});

test('an implicit remainder camera keeps its receiver frame when CAD inventory order changes', () => {
  const before = localView(remainderDatum(), 'fit', 'RIGHT+TOP');
  const after = localView(remainderDatum(true), 'fit', 'RIGHT+TOP');
  assert.ok(before && after);
  assert.deepEqual(before, after, 'camera coordinates follow the declared datum, not the first unremoved body');
});

test('a distance reference plays its value, and a changed value changes what the model reads and its physical key', () => {
  const project = corners();
  const at = (d: number) => project.graphOf({}, { 'insert.distance': { type: 'distance', value: d, why: 'Clears the boss' } });
  assert.deepEqual(distances(at(15), project), [15]);
  assert.deepEqual(distances(at(25), project), [25]);
  const key = (g: Graph) => JSON.stringify(physicalOf(resolveMechanics(g).graph));
  assert.notEqual(key(at(15)), key(at(25)), 'the cache key follows the value though the reference is unchanged');
  // A literal and a reference to the same value are the same physical graph.
  assert.equal(key(at(15)), key(corners(15).graphOf()));
  assert.deepEqual(distances(corners(15).graphOf(), project), [15]);
});

test('the check cache follows a changed value: the mechanics re-expand, a camera-only change resolves afresh', async () => {
  const { checkGraph } = await import('../../server/joins/api.ts');
  const project = corners();
  const at = (d: number, view: string) => project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'v' } } } } }, { 'insert.distance': { type: 'distance', value: d, why: 'Clears the boss' }, v: { type: 'view', value: view, why: 'Bore side' } });
  const arrival = (g: Graph) => firstArrival(checkGraph(project, g).model).distance;
  assert.equal(arrival(at(15, 'FRONT')), 15);
  assert.equal(arrival(at(25, 'FRONT')), 25, 'not the cached expansion of the old value');
  const view = (g: Graph) => checkGraph(project, g).model.graph.presentation.steps?.['a']?.camera?.view;
  assert.equal(view(at(25, 'FRONT')), 'FRONT');
  assert.equal(view(at(25, 'BACK')), 'BACK', 'the same mechanics with another view resolves the camera afresh');
});

test('the check cache refreshes presentation reference findings in both directions without re-expanding mechanics', async () => {
  const { checkCounters, checkGraph } = await import('../../server/joins/api.ts');
  const project = corners(10);
  const valid = project.graphOf({ steps: { a: { title: 'A' } } });
  let bust = 0;
  const findings = (checked: ReturnType<typeof checkGraph>) => ({
    modelProblems: checked.model.problems,
    problems: checked.problems,
    errors: checked.errors,
    warnings: checked.warnings,
    raw: checked.raw,
  });
  const freshCheck = (graph: Graph) => {
    checkGraph({ ...project, contentHash: `bust-${++bust}` }, valid);
    const before = checkCounters.fresh;
    const checked = checkGraph(project, graph);
    assert.equal(checkCounters.fresh, before + 1, 'fresh check expands mechanics');
    return findings(checked);
  };
  const checkTransition = (from: Graph, to: Graph, label: string) => {
    const expected = freshCheck(to);
    checkGraph({ ...project, contentHash: `bust-${++bust}` }, valid);
    checkGraph(project, from);
    const before = checkCounters.fresh;
    const warm = checkGraph(project, to);
    assert.equal(checkCounters.fresh, before, `${label}: reuses cached mechanics model`);
    assert.deepEqual(findings(warm), expected, `${label}: warm findings match fresh check`);
    return warm;
  };
  const focusMissing = structuredClone(valid);
  must(focusMissing.presentation.steps, 'steps')['a'] = { title: 'A', camera: { focus: [{ result: 'missing' }] } };
  const dupFocus = structuredClone(valid);
  must(dupFocus.presentation.steps, 'steps')['a'] = { title: 'A', camera: { focus: [{ result: 'missing' }, { result: 'missing' }] } };
  const otherMissing = structuredClone(valid);
  must(otherMissing.presentation.steps, 'steps')['a'] = { title: 'A', camera: { focus: [{ result: 'other_missing' }] } };
  const coverFocusMissing = project.graphOf({ steps: { a: { title: 'A', camera: { cover: { focus: [{ result: 'missing_cover' }] } } } } });
  const headFocusMissing = project.graphOf({ steps: { a: { title: 'A', camera: { heads: { '1': { focus: [{ result: 'missing_head' }], reason: 'Frame head' } } } } } });
  const chapterCoverMissing = project.graphOf({ chapters: { 'Corner 0': { cover: 'missing_join' } }, steps: { a: { title: 'A' } } });
  const unknownStep = project.graphOf({ steps: { a: { title: 'A' }, ghost: { title: 'Ghost' } } });
  const missingSpacing = project.graphOf({ steps: { a: { title: 'A', spacing: { var: 'missing_gap' } } } });
  const missingView = project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'missing_view' } } } } });

  const addedFocus = checkTransition(valid, focusMissing, 'valid -> invalid step focus');
  assert.ok(addedFocus.errors.some(p => p.code === 'UNKNOWN_RESULT' && p.join === 'missing'));
  assert.ok(addedFocus.raw.some(p => p.code === 'UNKNOWN_RESULT' && p.join === 'missing'));
  const restoredFocus = checkTransition(focusMissing, valid, 'invalid step focus -> valid');
  assert.deepEqual(restoredFocus.errors, []);
  assert.deepEqual(restoredFocus.raw, []);

  const dupChecked = checkTransition(valid, dupFocus, 'valid -> duplicate invalid step focus');
  assert.equal(dupChecked.errors.filter(p => p.code === 'UNKNOWN_RESULT').length, 1);
  assert.equal(dupChecked.raw.filter(p => p.code === 'UNKNOWN_RESULT').length, 2);
  checkTransition(dupFocus, valid, 'duplicate invalid step focus -> valid');

  const swapped = checkTransition(focusMissing, otherMissing, 'invalid step focus -> other invalid step focus');
  assert.deepEqual(swapped.errors.map(p => p.join), ['other_missing']);

  for (const [name, broken, expectedCode] of [
    ['cover focus', coverFocusMissing, 'UNKNOWN_RESULT'],
    ['head focus', headFocusMissing, 'UNKNOWN_RESULT'],
    ['chapter cover', chapterCoverMissing, 'UNKNOWN_RESULT'],
    ['unknown step', unknownStep, 'UNKNOWN_RESULT'],
    ['spacing var', missingSpacing, 'VAR_UNRESOLVED'],
    ['view var', missingView, 'VAR_UNRESOLVED'],
  ] as const) {
    const added = checkTransition(valid, broken, `valid -> invalid ${name}`);
    assert.ok(added.problems.some(p => p.code === expectedCode), `${name}: reports ${expectedCode}`);
    const cleared = checkTransition(broken, valid, `invalid ${name} -> valid`);
    assert.deepEqual(cleared.problems, [], `${name}: clears findings after repair`);
  }

  const mutable = structuredClone(valid);
  checkGraph(project, mutable);
  const beforeMutate = checkCounters.fresh;
  must(mutable.presentation.steps, 'steps')['a'] = { title: 'A', camera: { focus: [{ result: 'missing' }] } };
  const mutated = checkGraph(project, mutable);
  assert.equal(checkCounters.fresh, beforeMutate, 'in-place presentation edit still hits mechanics cache');
  assert.deepEqual(findings(mutated), freshCheck(focusMissing), 'in-place presentation edit refreshes findings');
});

test('an unresolvable reference takes the default and warns, never refuses', () => {
  const project = corners();
  const missing = project.graphOf();
  const model = buildModel(project, missing);
  const warned = model.problems.filter(p => p.code === 'VAR_UNRESOLVED');
  assert.equal(warned.length, 3);
  assert.ok(warned.every(p => p.warning === true));
  // A distance has no default: nothing is supplied in its place, and the finding names the missing value.
  assert.deepEqual(firstArrival(model).legs, [], 'the insert has no approach to play');
  assert.ok(must(model.samples[0], 'sample').problems.some(p => p.code === 'ZERO_MOVE' && p.join === 'a' && p.message.includes('how.distance is not given')));
  assert.deepEqual(referenceProblems(missing).map(p => p.code), ['UNKNOWN_VAR', 'UNKNOWN_VAR', 'UNKNOWN_VAR'], 'a write is refused for the slip');
  const wrongType = project.graphOf({}, { 'insert.distance': { type: 'zoom', value: 1, why: 'x' } });
  assert.deepEqual([...new Set(referenceProblems(wrongType).map(p => p.code))], ['VAR_TYPE']);
});

test('a shared ground gives the rest face and its why as the reason', () => {
  const project = corners(10);
  const graph = graphOf([{ id: 'a', chapter: 'A', base: { part: { occ: ['corner0'] } }, rests: { face: { var: 'bench.face' } }, inputs: [{ part: { occ: ['insert0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }], {}, { 'bench.face': { type: 'ground', value: 'LEFT', why: 'Mouth up for the insert' } });
  const rests = must(buildModel(project, graph).graph.joins[0], 'join').rests;
  assert.deepEqual(rests, { face: 'LEFT', reason: 'Mouth up for the insert' });
});

test('a view is read in the receiving part frame, keeps its spelling unturned, and identical cameras link to the first', async () => {
  const project = corners(10);
  const view = { var: 'corner.view' }, zoom = { var: 'corner.zoom' };
  const graph = project.graphOf({ steps: { a: { title: 'A', camera: { view, zoom } }, b: { title: 'B', camera: { view, zoom } }, c: { title: 'C', camera: { view, zoom } } } },
    { 'corner.view': { type: 'view', value: 'FRONT', why: 'The open bore faces the reader' }, 'corner.zoom': { type: 'zoom', value: 1.2, why: 'Inserts readable' } });
  const model = buildModel(project, graph);
  const camera = (id: string) => model.graph.presentation.steps?.[id]?.camera;
  assert.deepEqual(camera('a'), { view: 'FRONT', zoom: 1.2, reason: 'The open bore faces the reader' });
  // The same corner, unturned: the Builder shows the first one's camera for it.
  assert.deepEqual(camera('b'), { reason: 'The open bore faces the reader', orientationLink: { join: 'a', transform: 'identity' } });
  // Turned a quarter about CAD +Z, its own front faces the world's right: that is the view it gets.
  assert.deepEqual(camera('c'), { view: 'RIGHT', zoom: 1.2, reason: 'The open bore faces the reader' });
  assert.deepEqual(model.problems.filter(p => p.code === 'VAR_UNRESOLVED'), []);
  // A linked user reads its zoom through the link: discovery says so, with the value it shows.
  const { usesOf } = await import('../../server/joins/uses.ts');
  const users = (usesOf(model, graph, { var: 'corner.zoom' })['users'] as { items: Json[] }).items;
  assert.deepEqual(users.map(u => [u['join'], u['resolves']]), [['a', 1.2], ['b', { linked: { join: 'a', transform: 'identity' }, value: 1.2 }], ['c', 1.2]]);
  const doc = compileGraph(model).doc as { seq: { steps: Json[] } };
  const row = (join: string) => must(doc.seq.steps.find(s => s['key'] === `js_${join}`), join);
  assert.deepEqual(row('b')['orientationLink'], { stepKey: 'js_a', transform: 'identity' });
  assert.equal(row('b')['views'], undefined);
  assert.ok(row('c')['views'], 'the turned corner keeps a literal view');
});

test('a mirrored view reference is the YZ mirror, and the Builder links it as one', () => {
  const project = corners(10);
  const graph = project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'v' } } }, b: { title: 'B', camera: { view: { var: 'v', mirror: { var: 'side' } } } } } },
    { v: { type: 'view', value: 'FRONT+RIGHT+TOP', why: 'Bore side' }, side: { type: 'plane', value: 'YZ', why: 'Left and right are CAD mirrors' } });
  const model = buildModel(project, graph);
  assert.deepEqual(model.graph.presentation.steps?.['b']?.camera?.orientationLink, { join: 'a', transform: 'mirror-yz' });
  const unknownPlane = project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'v', mirror: { var: 'nope' } } } } } }, { v: { type: 'view', value: 'FRONT', why: 'x' } });
  const warned = buildModel(project, unknownPlane).problems.filter(p => p.code === 'VAR_UNRESOLVED');
  assert.equal(warned.length, 1);
  assert.equal(warned[0]?.subject, 'camera');
});

test('a step whose camera is a mirrored view variable plays that mirrored view, never a hold', () => {
  // Leg B is leg A's mirror twin seated half turned, so its own frame is reversed against A's, like a printer's mirrored front legs.
  const parts: Part[] = [
    { id: 'legA', name: 'leg', at: [0, 0, 0], size: [20, 30, 40] },
    { id: 'legB', name: 'leg', at: [100, 0, 0], size: [20, 30, 40], rotation: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] },
    { id: 'insA', name: 'insert', at: [0, 0, 25], size: [4, 4, 4] },
    { id: 'insB', name: 'insert', at: [100, 0, -25], size: [4, 4, 4] },
  ];
  const project = design(parts);
  const joins = [
    { id: 'a', chapter: 'Legs', base: { part: { occ: ['legA'] } }, rests: { face: 'BOTTOM', reason: 'The leg stands on its foot' }, inputs: [{ part: { occ: ['insA'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'b', chapter: 'Legs', base: { part: { occ: ['legB'] } }, rests: { face: 'BOTTOM', reason: 'The leg stands on its foot' }, inputs: [{ part: { occ: ['insB'] }, how: { kind: 'place', dir: '-z', distance: 10 } }] },
  ];
  const model = buildModel(project, graphOf(joins,
    { steps: { a: { title: 'A', camera: { view: { var: 'press' } } }, b: { title: 'B', camera: { view: { var: 'press', mirror: 'YZ' }, zoom: 1 } } } },
    { press: { type: 'view', value: 'BACK+RIGHT+TOP', why: 'Over the insert', from: 'a' } }));
  const doc = compileGraph(model).doc as { seq: { steps: Json[] } };
  const row = (join: string) => must(doc.seq.steps.find(s => s['key'] === `js_${join}`), join);
  assert.equal(row('b')['hold'], undefined, 'not held');
  assert.ok(row('b')['views'] || row('b')['orientationLink'], 'it plays a view of its own or a mirror link');
  assert.deepEqual(model.problems.filter(p => p.code === 'VAR_UNRESOLVED'), []);
});

test('legs whose own down is reversed share one view through the XY mirror, upright on the same floor', () => {
  // Two printed legs as a printer's CAD seats them: the second turned half about CAD Y, so its own down is its +Z.
  // Mirrored across YZ or XZ its view comes out upside down; across XY (the plane normal to CAD Z) it stays level.
  const parts: Part[] = [
    { id: 'legA', name: 'leg', at: [0, 0, 0], size: [20, 30, 40] },
    { id: 'legB', name: 'leg', at: [100, 0, 0], size: [20, 30, 40], rotation: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] },
    { id: 'insA', name: 'insert', at: [0, 0, 25], size: [4, 4, 4] },
    { id: 'insB', name: 'insert', at: [100, 0, -25], size: [4, 4, 4] },
  ];
  const project = design(parts);
  const joins = [
    { id: 'a', chapter: 'Legs', base: { part: { occ: ['legA'] } }, rests: { face: { var: 'floor' } }, inputs: [{ part: { occ: ['insA'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'b', chapter: 'Legs', base: { part: { occ: ['legB'] } }, rests: { face: { var: 'floor' } }, inputs: [{ part: { occ: ['insB'] }, how: { kind: 'place', dir: '-z', distance: 10 } }] },
  ];
  const built = (plane: string) => buildModel(project, graphOf(joins,
    { steps: { a: { title: 'A', camera: { view: { var: 'v' } } }, b: { title: 'B', camera: { view: { var: 'v', mirror: plane } } } } },
    { v: { type: 'view', value: 'BACK+RIGHT+TOP', why: 'Over the insert' }, floor: { type: 'ground', value: 'BOTTOM', why: 'The leg stands on its foot' } }));
  const xy = built('XY');
  assert.deepEqual(xy.problems.filter(p => p.code === 'VAR_UNRESOLVED' || p.code === 'BAD_SHAPE'), []);
  assert.equal(xy.graph.presentation.steps?.['a']?.camera?.view, 'BACK+RIGHT+TOP');
  assert.deepEqual(xy.graph.presentation.steps?.['b']?.camera?.orientationLink, { join: 'a', transform: 'mirror-yz' });
  // Across YZ, the mirror the receiver's own frame gives stands upside down; the view leg A shows, mirrored across the
  // machine's YZ plane, stands: that is the view leg B takes (an orientation link mirror-yz plays the same), never a hold.
  const yz = built('YZ');
  assert.deepEqual(yz.problems.filter(p => p.code === 'VAR_UNRESOLVED' && p.join === 'b'), []);
  const bCamera = yz.graph.presentation.steps?.['b']?.camera;
  assert.ok(bCamera?.orientationLink?.transform === 'mirror-yz' || typeof bCamera?.view === 'string', JSON.stringify(bCamera));
  const leaning = built('XZ').problems.filter(p => p.code === 'VAR_UNRESOLVED' && p.join === 'b');
  assert.equal(leaning.length, 1, 'XZ');
  assert.match(String(leaning[0]?.message), /leans 180\.0 degrees/, 'XZ');
  // A shared plane variable may name XY too.
  const shared = buildModel(project, graphOf(joins,
    { steps: { a: { title: 'A', camera: { view: { var: 'v' } } }, b: { title: 'B', camera: { view: { var: 'v', mirror: { var: 'side' } } } } } },
    { v: { type: 'view', value: 'BACK+RIGHT+TOP', why: 'Over the insert' }, floor: { type: 'ground', value: 'BOTTOM', why: 'The leg stands on its foot' }, side: { type: 'plane', value: 'XY', why: 'Own down reversed' } }));
  assert.deepEqual(shared.problems.filter(p => p.code === 'VAR_UNRESOLVED' || p.code === 'BAD_SHAPE'), []);
  assert.deepEqual(shared.graph.presentation.steps?.['b']?.camera?.orientationLink, { join: 'a', transform: 'mirror-yz' });
});

test('a view shared from a receiver turned a third about a body diagonal comes back as itself, and an unturned one keeps its spelling', () => {
  // A split nut receiver: CAD (x, y, z) turned to (z, x, y), a cube turn of 120 degrees about a body diagonal.
  // The clicked BOTTOM cell looks half a degree off the pole, so this turn carries it half a degree off a side.
  const parts: Part[] = [
    { id: 'nut0', name: 'nut', at: [0, 0, 0], size: [20, 30, 10], rotation: [[0, 0, 1], [1, 0, 0], [0, 1, 0]] },
    { id: 'screw0', name: 'screw', at: [0, 0, 20], size: [4, 4, 2] },
    { id: 'flat0', name: 'flat', at: [100, 0, 0], size: [20, 30, 10] },
    { id: 'screw1', name: 'screw', at: [100, 0, 20], size: [4, 4, 2] },
  ];
  const project = design(parts);
  const joins = [{ id: 'turned', chapter: 'Nut', base: { part: { occ: ['nut0'] } }, inputs: [{ part: { occ: ['screw0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'flat', chapter: 'Nut', base: { part: { occ: ['flat0'] } }, inputs: [{ part: { occ: ['screw1'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }];
  const model = buildModel(project, graphOf(joins));
  const resolved = (join: string, value: string) => {
    const built = buildModel(project, graphOf(joins, { steps: { [join]: { title: 'T', camera: { view: { var: 'nut.view' } } } } }, { 'nut.view': { type: 'view', value, why: 'Through the open bore' } }));
    return { view: built.graph.presentation.steps?.[join]?.camera?.view, problems: built.problems.filter(p => p.code === 'VAR_UNRESOLVED') };
  };
  const local = localView(model, 'turned', 'BOTTOM@R270');
  assert.deepEqual(local, { value: 'FRONT', exact: true }, 'the bottom view of the turned nut is its own front view');
  assert.deepEqual(resolved('turned', 'FRONT'), { view: 'BOTTOM@R270', problems: [] }, 'the stored value turns back to the very view the author sees');
  // Every clicked cell at every roll, ground-qualified ones included, goes there and back.
  const clicked = gizmoViews().map(v => v.name).filter(n => !/(tip|spin|roll)/.test(n) && !n.startsWith('HOME'));
  assert.equal(clicked.length, 168);
  for (const view of clicked) {
    const there = localView(model, 'turned', view);
    assert.equal(there?.exact, true, `${view} -> ${JSON.stringify(there)}`);
  }
  // An unturned receiver: the value is the view as written, and resolves to the very same spelling.
  assert.deepEqual(localView(model, 'flat', 'BOTTOM@R270'), { value: 'BOTTOM@R270', exact: true });
  assert.deepEqual(resolved('flat', 'FRONT@R270 spin-left'), { view: 'FRONT@R270 spin-left', problems: [] });
});

test('a receiver tilted off the cube keeps the nearest view: only cube turns name the square views by their clicked cell', () => {
  // A part seated 1.2 degrees about CAD X: no cube turn, so the turned view is named as the gizmo names it.
  const a = -1.2 * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const parts: Part[] = [
    { id: 'nut0', name: 'nut', at: [0, 0, 0], size: [20, 30, 10], rotation: [[1, 0, 0], [0, c, -s], [0, s, c]] },
    { id: 'screw0', name: 'screw', at: [0, 0, 20], size: [4, 4, 2] },
  ];
  const project = design(parts);
  const joins = [{ id: 'tilted', chapter: 'Nut', base: { part: { occ: ['nut0'] } }, inputs: [{ part: { occ: ['screw0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }];
  const built = buildModel(project, graphOf(joins, { steps: { tilted: { title: 'T', camera: { view: { var: 'nut.view' } } } } }, { 'nut.view': { type: 'view', value: 'TOP', why: 'Down the bore' } }));
  const view = built.graph.presentation.steps?.['tilted']?.camera?.view;
  // In the display frame the CAD X tilt is the same tilt about display X, either way round.
  const near = [1, -1].map(sign => gizmoViewName({ r: qmul(must(gizmoView('TOP'), 'the TOP view'), qaxis([1, 0, 0], sign * a)) }));
  assert.ok(typeof view === 'string' && near.includes(view), `${JSON.stringify(view)} is one of ${JSON.stringify(near)}`);
  assert.notEqual(view, 'TOP', 'not snapped 1.2 degrees back onto the square view');
});

test('a graph without shared values resolves to itself', () => {
  const project = corners(10), graph = project.graphOf({ steps: { a: { title: 'A', camera: { view: 'FRONT', zoom: 1.2, reason: 'x' } } } });
  assert.equal(resolveMechanics(graph).graph, graph);
  assert.equal(buildModel(project, graph).graph, graph);
});

test('through the API: set-var, references, refusals for slips, reach, intent and discovery', async () => {
  const { fixtureHandle: handle } = await import('./joins_fixture.ts');
  let rev = 0;
  const write = async (op: Json): Promise<Json> => {
    const answer = await handle({ dataset: 'enclosure', expectedRev: rev, reason: 'test', ...op } as Json as { op: string }) as Json;
    if (answer['ok']) rev = answer['rev'] as number;
    return answer;
  };
  const codes = (a: Json): string[] => ((a['problems'] ?? []) as Json[]).map(p => String(p['code']));
  const prep = { id: 'corner_prep', walk: 'early', chapter: 'Prepare', name: 'Corner', base: { name: '[a]_gusset_x12' }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*Gusset_Unit*' }, how: { kind: 'place', dir: 'axis', distance: { var: 'insert.distance' } }, together: true }] };
  const slip = await write({ op: 'add', join: prep });
  assert.ok(codes(slip).includes('UNKNOWN_VAR'), JSON.stringify(slip).slice(0, 600));
  assert.equal((await write({ op: 'set-var', name: 'insert.distance', type: 'distance', value: 20, why: 'One 20 mm approach for every heat-set' })).ok, true);
  const added = await write({ op: 'add', join: prep });
  assert.equal(added['ok'], true, JSON.stringify(added['problems']));
  // The prepared corners came off the rest of the machine, so a guide played forward puts them back (authored in reverse).
  const fitted = await write({ op: 'add', join: { id: 'corner_fit', chapter: 'Prepare', base: { result: 'rest' }, inputs: [{ result: 'corner_prep', how: { kind: 'place', dir: '+z', distance: 40 } }] } });
  assert.equal(fitted['ok'], true, JSON.stringify(fitted['problems']));
  const change = { op: 'set-var', name: 'insert.distance', type: 'distance', value: 18, why: 'One 18 mm approach for every heat-set' };
  const reach = await handle({ op: 'check', dataset: 'enclosure', propose: [change], geometry: false });
  assert.deepEqual(reach['touched'], ['corner_prep'], 'a changed value reaches the joins that read it, so their proof is redone');
  assert.equal((await write(change))['ok'], true);
  assert.ok(codes(await write({ op: 'set-var', name: 'insert.distance', type: 'distance', value: 18, why: 'Short' })).includes('INTENT_REPLACEMENT_REQUIRED'));
  assert.ok(codes(await write({ op: 'set-var', name: 'insert.distance', type: 'zoom', value: 1, why: 'One 18 mm approach for every heat-set' })).includes('VAR_IN_USE'));
  assert.ok(codes(await write({ op: 'set-var', name: 'insert.distance', value: null })).includes('VAR_IN_USE'));
  const brief = await handle({ op: 'brief', dataset: 'enclosure', join: 'corner_prep', config: 'FI 250x250x250' });
  assert.deepEqual(brief['vars'], [{ field: 'inputs[0].how.distance', var: 'insert.distance', users: 1 }]);
  const uses = await handle({ op: 'uses', dataset: 'enclosure', var: 'insert.distance' });
  assert.equal((uses['definition'] as Json)['value'], 18);
  assert.deepEqual((uses['users'] as { items: Json[] }).items, [{ join: 'corner_prep', field: 'inputs[0].how.distance', resolves: 18 }]);
  // An exemplar whose own view is the value: it reads the variable too, its camera unchanged.
  assert.equal((await write({ op: 'set-camera', id: 'corner_prep', camera: { view: 'FRONT+RIGHT+TOP', zoom: 1.2, reason: 'Bore side, readable' } }))['ok'], true);
  const promote = { op: 'set-var', name: 'corner.view', type: 'view', value: 'FRONT+RIGHT+TOP', why: 'The open bore faces the reader', from: 'corner_prep' };
  const promoted = await handle({ op: 'check', dataset: 'enclosure', propose: [promote], geometry: false });
  assert.equal(promoted['ok'], true, JSON.stringify(promoted).slice(0, 400));
  const proposed = (promoted['proposedGraph'] as Graph).presentation.steps?.['corner_prep']?.camera;
  assert.deepEqual(proposed?.view, { var: 'corner.view' }, 'the exemplar now reads the shared view');
  assert.equal(proposed?.zoom, 1.2);
  // An exemplar whose zoom comes from its chapter: the shared zoom becomes its own field, its camera unchanged.
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { camera: { zoom: 0.9, reason: 'Prepare reads at 0.9' } } } } }))['ok'], true);
  assert.equal((await write({ op: 'set-camera', id: 'corner_prep', camera: { view: 'FRONT+RIGHT+TOP', reason: 'Bore side' }, replaceIntent: true }))['ok'], true);
  const zoomed = await handle({ op: 'check', dataset: 'enclosure', propose: [{ op: 'set-var', name: 'prep.zoom', type: 'zoom', value: 0.9, why: 'Prepare reads at 0.9', from: 'corner_prep' }], geometry: false });
  assert.deepEqual((zoomed['proposedGraph'] as Graph).presentation.steps?.['corner_prep']?.camera?.zoom, { var: 'prep.zoom' });
  // An exemplar the camera tool frames authors no view: promotion leaves it to be pinned deliberately, and says so,
  // the same alone or inside a batch.
  assert.equal((await write({ op: 'set-camera', id: 'corner_prep', camera: null, replaceIntent: true }))['ok'], true);
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: null }, replaceIntent: true }))['ok'], true);
  const pick = { op: 'set-var', name: 'pick.view', type: 'view', value: 'FRONT+RIGHT+TOP', why: 'The view the camera tool found clearest', from: 'corner_prep' };
  for (const propose of [[pick], [{ op: 'batch', ops: [pick] }]]) {
    const answer = await handle({ op: 'check', dataset: 'enclosure', propose, geometry: false });
    assert.equal((answer['proposedGraph'] as Graph).presentation.steps?.['corner_prep']?.camera, undefined, 'the tool pick stays unpinned');
  }
  // Through the production write path, which answers with the promotion (no join reads it yet, so nothing is re-proven).
  const { handle: apiHandle } = await import('../../server/joins/api.ts');
  const told = await apiHandle({ dataset: 'enclosure', expectedRev: rev, reason: 'test', ...pick });
  assert.equal(told['ok'], true, JSON.stringify(told).slice(0, 400));
  rev = told['rev'] as number;
  assert.equal((told['promotion'] as Json | undefined)?.['rebound'], false);
  assert.match(String((told['promotion'] as Json | undefined)?.['why']), /pin it with set-camera first/);
  // A batch answers with its promotions too.
  const batched = await apiHandle({ dataset: 'enclosure', expectedRev: rev, reason: 'test', op: 'batch', ops: [{ ...pick, name: 'pick.view.2' }] });
  assert.equal(batched['ok'], true, JSON.stringify(batched).slice(0, 400));
  rev = batched['rev'] as number;
  assert.equal((batched['promotion'] as Json | undefined)?.['rebound'], false);
  // The turn below is read on the corner as a unit of its own: its install, which would turn it back, is left out.
  assert.equal((await write({ op: 'delete', id: 'corner_fit' }))['ok'], true);
  // A promotion reads the receiving part as the same batch has just turned it: the exemplar keeps its camera.
  assert.equal((await write({ op: 'set-camera', id: 'corner_prep', camera: { view: 'FRONT+RIGHT+TOP', reason: 'Bore side' } }))['ok'], true);
  const turnThenPromote = await handle({ op: 'check', dataset: 'enclosure', geometry: false, propose: [{ op: 'batch', ops: [
    { op: 'edit', id: 'corner_prep', set: { workingFrame: { axis: '+z', angle: 90, pivot: { part: { name: '[a]_gusset_x12' }, at: [0.5, 0.5, 0.5] } } } },
    { op: 'set-var', name: 'turned.view', type: 'view', value: 'FRONT+RIGHT+TOP', why: 'Bore side', from: 'corner_prep' },
  ] }] });
  assert.equal(turnThenPromote['ok'], true, JSON.stringify(turnThenPromote).slice(0, 400));
  const { checkGraph } = await import('../../server/joins/api.ts');
  const { loadProject } = await import('../../server/joins/project.ts');
  const turnedGraph = turnThenPromote['proposedGraph'] as Graph;
  const resolvedView = checkGraph(await loadProject('enclosure'), turnedGraph).model.graph.presentation.steps?.['corner_prep']?.camera?.view;
  assert.equal(resolvedView, 'FRONT+RIGHT+TOP', JSON.stringify(turnedGraph.presentation.steps?.['corner_prep']?.camera));
  const graph = await handle({ op: 'graph', dataset: 'enclosure' });
  const arrivals = ((graph['graph'] as Graph).joins.find(j => j.id === 'corner_prep')?.inputs?.[0]?.how.distance);
  assert.deepEqual(arrivals, { var: 'insert.distance' }, 'the graph as written keeps the reference');
});

test('a shared ground explains the ground the compiled guide ships (the gate reads it resolved)', async () => {
  const project = corners(10);
  const graph = graphOf([{ id: 'a', chapter: 'A', base: { part: { occ: ['corner0'] } }, rests: { face: { var: 'floor' } }, inputs: [{ part: { occ: ['insert0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }],
    { steps: { a: { title: 'A' } } }, { floor: { type: 'ground', value: 'BOTTOM', why: 'The corner stands on its base' } });
  const model = buildModel(project, graph);
  const { gateGuide } = await import('../../server/joins/gate.ts');
  const failures = gateGuide(compileGraph(model).doc, graph, { model }).failures;
  assert.ok(!failures.some(f => f.code === 'GROUND_REASON_MISSING'), JSON.stringify(failures.map(f => f.code)));
});

test('cameras link only where their complete effective camera is the same: chapter zoom, rest face, existing links', () => {
  const project = corners(10);
  const view = { var: 'v' }, vars = { v: { type: 'view', value: 'FRONT', why: 'Bore side' } };
  const linkOf = (graph: Graph, id: string) => buildModel(project, graph).graph.presentation.steps?.[id]?.camera?.orientationLink;
  // Two chapters zoom their steps differently: one link would give both the first one's zoom.
  const zooms = project.graphOf({ chapters: { 'Corner 0': { camera: { zoom: 0.75, reason: 'x' } }, 'Corner 1': { camera: { zoom: 1.2, reason: 'x' } } }, steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view } } } }, vars);
  assert.equal(linkOf(zooms, 'b'), undefined);
  // The floor left implicit and the floor declared write different grounds.
  const faces = project.graphOf({ steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view } } } }, vars);
  faces.joins = faces.joins.map(j => j.id === 'b' ? { ...j, rests: { face: 'BOTTOM' as const, reason: 'Base down' } } : j);
  assert.equal(linkOf(faces, 'b'), undefined);
  // A camera another join already links to keeps its literal: links never chain.
  const chained = project.graphOf({ steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view } }, c: { title: 'C', camera: { orientationLink: { join: 'b', transform: 'identity' } } } } }, vars);
  assert.equal(linkOf(chained, 'b'), undefined);
  assert.deepEqual(linkOf(chained, 'c'), { join: 'b', transform: 'identity' });
});

test('a shared why stands for the camera even where its view cannot resolve, and a head needs no reason of its own', async () => {
  const project = corners(10);
  const { checkGraph } = await import('../../server/joins/api.ts');
  // FRONT leans for work resting on its LEFT face: the view falls back, the literal zoom stays, the why explains it.
  const graph = project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'v' }, zoom: 1.1 } } } }, { v: { type: 'view', value: 'FRONT', why: 'Bore side' } });
  graph.joins = graph.joins.map(j => j.id === 'a' ? { ...j, rests: { face: 'LEFT' as const, reason: 'Mouth up' } } : j);
  const checked = checkGraph(project, graph);
  assert.ok(checked.warnings.some(p => p.code === 'VAR_UNRESOLVED'));
  assert.ok(!checked.errors.some(p => p.code === 'CAMERA_REASON_MISSING'), JSON.stringify(checked.errors.map(p => p.code)));
  const problems: Problem[] = [];
  const { normalizeCamera } = await import('../../server/joins/model.ts');
  normalizeCamera({ heads: { '1': { view: { var: 'v' } } } }, 'x', problems);
  assert.deepEqual(problems, []);
});

test('an unknown mirror plane leaves the view unmirrored', () => {
  const project = corners(10);
  const graph = project.graphOf({ steps: { a: { title: 'A', camera: { view: { var: 'v', mirror: { var: 'nope' } } } } } }, { v: { type: 'view', value: 'FRONT+RIGHT+TOP', why: 'x' } });
  assert.equal(buildModel(project, graph).graph.presentation.steps?.['a']?.camera?.view, 'FRONT+RIGHT+TOP');
});

test('a camera later heads read stays literal, a chapter link is a link, and a linked user shows its source chapter zoom', async () => {
  const project = corners(10);
  const view = { var: 'v' }, vars = { v: { type: 'view', value: 'FRONT', why: 'Bore side' } };
  const linkOf = (graph: Graph, id: string) => buildModel(project, graph).graph.presentation.steps?.[id]?.camera?.orientationLink;
  // b's later head keeps b's zoom: linking b would hand that head the link's zoom.
  const heads = project.graphOf({ steps: { a: { title: 'A', camera: { view, zoom: 1.2 } }, b: { title: 'B', camera: { view, zoom: 1.2, heads: { '1': { view: 'BACK', reason: 'Other side' } } } } } }, vars);
  assert.equal(linkOf(heads, 'b'), undefined);
  // A chapter gives b's step a later head: b keeps its literal too.
  const chapterHeads = project.graphOf({ chapters: { 'Corner 1': { camera: { heads: { '1': { view: 'BACK', reason: 'Other side' } } } } }, steps: { a: { title: 'A', camera: { view, zoom: 1.2 } }, b: { title: 'B', camera: { view, zoom: 1.2 } } } }, vars);
  assert.equal(linkOf(chapterHeads, 'b'), undefined);
  // c reads b through its chapter's default camera: b keeps its literal.
  const chapter = project.graphOf({ chapters: { 'Corner 2': { camera: { orientationLink: { join: 'b', transform: 'identity' } } } }, steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view } } } }, vars);
  assert.equal(linkOf(chapter, 'b'), undefined);
  // a takes its zoom from its chapter: the user linked to it reports that zoom.
  const zoomed = project.graphOf({ chapters: { 'Corner 0': { camera: { zoom: 1.2, reason: 'x' } }, 'Corner 1': { camera: { zoom: 1.2, reason: 'x' } } }, steps: { a: { title: 'A', camera: { view, zoom: { var: 'z' } } }, b: { title: 'B', camera: { view, zoom: { var: 'z' } } } } }, { ...vars, z: { type: 'zoom', value: 1.2, why: 'Readable' } });
  const model = buildModel(project, zoomed);
  assert.deepEqual(model.graph.presentation.steps?.['b']?.camera?.orientationLink, { join: 'a', transform: 'identity' });
  const { usesOf } = await import('../../server/joins/uses.ts');
  const users = (usesOf(model, zoomed, { var: 'z' })['users'] as { items: Json[] }).items;
  assert.deepEqual(users.map(u => u['resolves']), [1.2, { linked: { join: 'a', transform: 'identity' }, value: 1.2 }]);
  // The source holds no zoom of its own, its chapter's 1.2: the linked user that reads z = 1.2 shows that.
  const fromChapter = project.graphOf({ chapters: { 'Corner 0': { camera: { zoom: 1.2, reason: 'x' } } }, steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view, zoom: { var: 'z' } } } } }, { ...vars, z: { type: 'zoom', value: 1.2, why: 'Readable' } });
  const sourced = buildModel(project, fromChapter);
  assert.deepEqual(sourced.graph.presentation.steps?.['b']?.camera?.orientationLink, { join: 'a', transform: 'identity' });
  assert.deepEqual((usesOf(sourced, fromChapter, { var: 'z' })['users'] as { items: Json[] }).items.map(u => u['resolves']), [{ linked: { join: 'a', transform: 'identity' }, value: 1.2 }]);
  const inherited = project.graphOf({ chapters: { 'Corner 0': { camera: { zoom: 1.2, reason: 'x' } } }, steps: { a: { title: 'A', camera: { view } }, b: { title: 'B', camera: { view } } } }, vars);
  inherited.presentation.chapters = { 'Corner 0': { camera: { zoom: 1.2, reason: 'x' } }, 'Corner 1': { camera: { zoom: 1.2, reason: 'x' } } };
  const linkedModel = buildModel(project, inherited);
  const viewUsers = (usesOf(linkedModel, inherited, { var: 'v' })['users'] as { items: Json[] }).items;
  assert.deepEqual(viewUsers[1]?.['resolves'], { linked: { join: 'a', transform: 'identity' }, value: 'FRONT' });
});

test('a rock angle can be shared: it plays its value, a coupled half turn or a missing value drops the rock with a warning', async () => {
  const project = corners(10);
  const rockGraph = (rock: Json, vars: Json) => graphOf([{ id: 'a', chapter: 'A', base: { part: { occ: ['corner0'] } }, inputs: [{ part: { occ: ['insert0'] }, how: { kind: 'place', dir: '+z', distance: 10, rock } }] }], {}, vars);
  const pivot = { part: { occ: ['insert0'] }, point: [0, 0, 0] };
  const tilt = { var: 'clip.tilt' }, vars = (value: number) => ({ 'clip.tilt': { type: 'angle', value, why: 'Held tilt so the lower hook clears the lip' } });
  const hingeOf = (g: Graph) => firstArrival(buildModel(project, g)).hinge;
  assert.equal(hingeOf(rockGraph({ axis: '+x', pivot, angle: tilt }, vars(11)))?.angle, 11);
  assert.equal(hingeOf(rockGraph({ axis: '+x', pivot, angle: tilt }, vars(14)))?.angle, 14, 'a changed value turns every rock that reads it');
  assert.deepEqual(hingeOf(rockGraph({ axis: '+x', pivot, angle: 11 }, {})), hingeOf(rockGraph({ axis: '+x', pivot, angle: tilt }, vars(11))), 'the literal and the reference play alike');
  // Discovery names the shared angle, why, and who reads it.
  const shared = rockGraph({ axis: '+x', pivot, angle: tilt }, vars(11));
  const { usesOf } = await import('../../server/joins/uses.ts');
  const field = must((usesOf(buildModel(project, shared), shared, { join: 'a' })['fields'] as Json[]).find(f => f['field'] === 'inputs[0].how.rock.angle'), 'angle field');
  assert.equal(field['var'], 'clip.tilt');
  assert.equal(field['why'], 'Held tilt so the lower hook clears the lip');
  for (const [graph, why] of [[rockGraph({ axis: '+x', pivot, angle: tilt }, {}), 'unknown'], [rockGraph({ axis: '+x', pivot, angle: tilt, coupled: true }, vars(180)), 'half turn']] as const) {
    const model = buildModel(project, graph);
    assert.equal(firstArrival(model).hinge, null, why);
    assert.ok(model.problems.some(p => p.code === 'VAR_UNRESOLVED' && p.warning), why);
  }
  const problems: Problem[] = [];
  normalizeVar({ type: 'angle', value: 0, why: 'x' }, 'zero', problems);
  assert.equal(problems.length, 1, 'a zero turn is no angle');
});

test('a camera link to a join that does not exist warns on a fresh check, never refuses', async () => {
  const { checkGraph } = await import('../../server/joins/api.ts');
  // A project of its own, so the check is fresh, not a cached expansion.
  const project = Object.assign(corners(10), { contentHash: 'missing-link', dataset: 'missing-link' });
  const graph = project.graphOf({ steps: { a: { title: 'A', camera: { orientationLink: { join: 'missing', transform: 'identity' } } } } });
  const checked = checkGraph(project, graph);
  assert.deepEqual(checked.errors.map(p => p.code), []);
  assert.ok(checked.warnings.some(p => p.code === 'CAMERA_LINK_INVALID' && p.join === 'a'));
});

test('a shared direction is read in each receiver\'s own frame: one value, three receivers turned three ways', () => {
  // A printer's heat-set classes: one approach convention, \"from the receiver's -Z\", for receivers seated as cast, a
  // quarter turn about CAD X and a half turn about CAD Y. Each instance comes in along its own receiver's -Z.
  const turns = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]]];
  const parts: Part[] = turns.flatMap((rotation, i) => [
    { id: `leg${i}`, name: 'leg', at: [i * 100, 0, 0] as Vec3, size: [20, 30, 10] as Vec3, rotation },
    { id: `insert${i}`, name: 'insert', at: [i * 100, 0, 0] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const project = design(parts);
  const graphAt = (dir: unknown, value = 'base:-z') => graphOf([{ id: 'heat', chapter: 'Prepare', base: { part: { name: 'leg' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir, distance: 5 } }] }], {},
    { 'heat.dir': { type: 'direction', value, why: 'The insert goes in from the receiver\'s open bore side' } });
  const dirs = (g: Graph) => must(buildModel(project, g).samples[0], 'sample').nodes.get('heat')?.instances.map(i => i.arrivals[0]?.dir?.map(v => Math.round(v * 1e6) / 1e6 + 0));
  // Instance by instance: -Z as cast, +Y once turned about X, +Z once turned half about Y.
  assert.deepEqual(dirs(graphAt({ var: 'heat.dir' })), [[0, 0, -1], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(dirs(graphAt({ var: 'heat.dir' })), dirs(graphAt('base:-z')), 'the reference and its literal resolve alike');
  assert.notDeepEqual(dirs(graphAt({ var: 'heat.dir' })), dirs(graphAt('-z')), 'a CAD axis is one world direction, not each receiver\'s');
  // One typed edit turns every instance.
  assert.deepEqual(dirs(graphAt({ var: 'heat.dir' }, 'base:+x')), [[1, 0, 0], [1, 0, 0], [-1, 0, 0]]);
  // Spelled in capitals, it is kept as the resolver reads it.
  assert.equal(must(normalizeVar({ type: 'direction', value: 'BASE:-Z', why: 'x' }, 'caps', []), 'caps').value, 'base:-z');
  assert.equal(dirs(graphAt({ var: 'heat.dir' }, 'base:+x'))?.length, 3);
  // A slip is refused where it is written, never resolved into an approach.
  const problems: Problem[] = [];
  normalizeVar({ type: 'direction', value: [0, 0, -1], why: 'x' }, 'vector', problems);
  normalizeVar({ type: 'direction', value: 'base:down', why: 'x' }, 'word', problems);
  assert.equal(problems.length, 2);
  assert.deepEqual(referenceProblems(graphAt({ var: 'missing' })).map(p => p.code), ['UNKNOWN_VAR']);
  // Directions that are not approaches stay literal.
  const motion: Problem[] = [];
  normalizeJoin({ id: 'turn', verb: 'actuate', base: { result: 'heat' }, motion: { kind: 'translate', dir: { var: 'heat.dir' }, distance: 5 } }, motion);
  assert.ok(motion.some(p => p.code === 'BAD_SHAPE' && /motion.dir/.test(p.message)));
});

test('discovery names a shared approach direction, its why and readers, and compares directions as written', async () => {
  const project = corners(10);
  const graph = graphOf([0, 1, 2].map(i => ({ id: ['left', 'right', 'other'][i], chapter: 'Prepare', base: { part: { occ: [`corner${i}`] } }, inputs: [{ part: { occ: [`insert${i}`] }, how: { kind: 'place', dir: i === 2 ? 'base:+z' : { var: 'heat.dir' }, distance: 10 } }] })), {},
    { 'heat.dir': { type: 'direction', value: 'base:-z', why: 'Open bore side' } });
  const { usesOf } = await import('../../server/joins/uses.ts');
  const field = must((usesOf(buildModel(project, graph), graph, { join: 'left' })['fields'] as Json[]).find(f => f['field'] === 'inputs[0].how.dir'), 'dir field');
  assert.equal(field['value'], 'base:-z');
  assert.equal(field['var'], 'heat.dir');
  assert.equal(field['why'], 'Open bore side');
  assert.deepEqual((field['sameValueOn'] as { items: Json[] }).items.map(r => r['join']), ['right']);
  assert.deepEqual((field['differentOn'] as { items: Json[] }).items.map(r => [r['join'], r['value']]), [['other', 'base:+z']]);
});

test('copies of a unit lie side by side: the grid columns run along its shorter extent, whichever way it lies', () => {
  // Three identical rails, prepared on the bench and installed whole: the copies step shows the two not taught.
  const rails = (longInX: boolean): { graph: Graph; project: Project } => {
    const size: Vec3 = longInX ? [100, 20, 10] : [20, 100, 10];
    const parts: Part[] = [{ id: 'frame', name: 'frame', at: [0, 500, 0], size: [400, 20, 20] }, ...[0, 1, 2].flatMap(i => [
      { id: `rail${i}`, name: 'rail', at: [i * 200, 0, 0] as Vec3, size },
      { id: `insert${i}`, name: 'insert', at: [i * 200, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
    ])];
    const graph = graphOf([
      { id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ occ: ['frame'] }] },
      { id: 'prep', chapter: 'Prepare', base: { part: { name: 'rail' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'prep', how: { kind: 'place', dir: '-y', distance: 30 } }] },
    ], { steps: { prep: { title: 'Fit the insert', copies: 'Prepare the other rails' }, fit: { title: 'Fit the rails' } } });
    return { graph, project: design(parts) };
  };
  const grid = (g: { graph: Graph; project: Project }) => {
    const stages = (compileGraph(buildModel(g.project, g.graph)).doc['seq'] as { stageTimelines: Record<string, { narrationDuplicates?: { offset: number[]; rowOffset?: number[]; columns?: number }[] }> }).stageTimelines;
    return must(Object.values(stages).flatMap(s => s.narrationDuplicates ?? []).find(p => (p.columns ?? 0) > 0), 'a copy grid');
  };
  // Long in X: the copies step along -Y by the rail's width and the gap. Long in Y: along X. Never end to end.
  assert.deepEqual(grid(rails(true)).offset, [0, -30, 0]);
  assert.deepEqual(grid(rails(false)).offset, [30, 0, 0]);
  // A step's spacing (a number or a shared spacing value) is the gap.
  const spaced = rails(true);
  spaced.graph.presentation.steps = { ...spaced.graph.presentation.steps, prep: { ...spaced.graph.presentation.steps?.['prep'], spacing: { var: 'copy.gap' } } };
  spaced.graph.vars = { 'copy.gap': { type: 'spacing', value: 4, why: 'Copies read as one batch' } };
  assert.deepEqual(grid(spaced).offset, [0, -24, 0]);
});

test('the public writer sets a step\'s copy spacing, a number or a shared value, and nothing else of the step', async () => {
  const { fixtureHandle: handle } = await import('./joins_fixture.ts');
  const propose = async (presentation: Json, before: Json[] = []) => handle({ op: 'check', dataset: 'enclosure', geometry: false, propose: [...before, { op: 'set-presentation', presentation }] });
  // Any join will do: reuse one an earlier test made, else make one.
  const current = await handle({ op: 'graph', dataset: 'enclosure' });
  const first = ((current['graph'] as Graph | undefined)?.joins ?? [])[0]?.id;
  const id = first ?? 'spacing_prep';
  if (!first) {
    const join = { id, walk: 'early', chapter: 'Prepare', name: 'Corner', base: { name: '[a]_gusset_x12' }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*Gusset_Unit*' }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] };
    const added = await handle({ op: 'add', dataset: 'enclosure', expectedRev: Number(current['rev'] ?? 0), reason: 'test', join });
    assert.equal(added['ok'], true, JSON.stringify(added).slice(0, 600));
  }
  const steps = (answer: Json) => (answer['proposedGraph'] as Graph).presentation.steps?.[id];
  assert.equal(steps(await propose({ steps: { [id]: { spacing: 6 } } }))?.spacing, 6);
  const gap = { op: 'set-var', name: 'copy.gap', type: 'spacing', value: 4, why: 'Copies read as one batch' };
  assert.deepEqual(steps(await propose({ steps: { [id]: { spacing: { var: 'copy.gap' } } } }, [gap]))?.spacing, { var: 'copy.gap' });
  // null takes the spacing off again, leaving the title the step already had.
  const titled = { op: 'set-text', id, title: 'Kept' };
  const cleared = steps(await propose({ steps: { [id]: { spacing: null } } }, [titled, { op: 'set-presentation', presentation: { steps: { [id]: { spacing: 6 } } } }]));
  assert.equal(cleared?.spacing, undefined);
  assert.equal(cleared?.title, 'Kept');
  const codes = (a: Json): string[] => ((a['problems'] ?? []) as Json[]).map(p => String(p['code']));
  assert.ok(codes(await propose({ steps: { [id]: { spacing: { var: 'no.such.gap' } } } })).includes('UNKNOWN_VAR'), 'a reference names a defined value');
  assert.ok(codes(await propose({ steps: { [id]: { title: 'x' } } })).includes('BAD_SHAPE'), 'a title has its own operation');
  assert.ok(codes(await propose({ steps: { missing_join: { spacing: 6 } } })).includes('UNKNOWN_JOIN'));
});
