// The face a unit rests on at the bench: the plane it makes, what may not pass through it, and how far it holds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { type GizmoFace, groundViews } from '../../core/gizmo-views.ts';
import { must } from '../../server/checked.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { checkJoins, proofOf, testing, writeAnswer } from '../../server/joins/geometry.ts';
import { groundFacesOf, handFace, handJoins, isPrintedPart, planeAt, planeGap, printPlateFaceOf, restFaces } from '../../server/joins/ground.ts';
import type { Join } from '../../server/joins/model.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { design, graphOf, type Json, modelOf, type Part, place, played, root } from './joins_boxes.support.ts';

process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');

// A plate standing on edge, worked on lying on its FRONT face, and an insert that goes 5 mm into it from that side.
const parts: Part[] = [{ id: 'fixture', name: 'fixture', at: [75, 75, 25], size: [150, 150, 150] }, { id: 'plate', name: 'plate', at: [60, 25, 150], size: [100, 10, 100] }, { id: 'insert', name: 'insert', at: [35, 26, 135], size: [10, 2, 10] }];
const project = design(parts), FRONT = { face: 'FRONT', reason: 'The plate rests on its sheet face' };
const benched = (distance: number, more: Json = { rests: FRONT }, extra: Json[] = [], steps: Json = {}): GraphModel => modelOf(project, [
  { id: 'frame', verb: 'reference', parts: [{ occ: ['fixture'] }], chapter: 'Fit' }, { id: 'plate', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: place('-y', distance) }], ...more }, ...extra,
  { id: 'install', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: extra.length ? 'more' : 'plate', how: place('+y', 30) }] },
], steps);
const catalog: Catalog = { key: 'one', solids: new Map([...project.occ].map(([id, p]) => [id, [{ hash: p.geomId, world: p.world, box: p.box }]])), missing: new Map() };
/** The checks of the bench step, every part being clear of every other one. */
async function checked(distance: number) {
  const model = benched(distance), sm = must(model.samples[0], 'the build');
  assert.deepEqual([model.problems, sm.problems], [[], []]);
  for (const ops of sm.operations.values()) for (const op of ops) for (const piece of testing.piecesOf(op)) {
    const key = must(testing.keyOf(project, sm, catalog, op, piece.movers), 'a key');
    const answer = { status: 'clear' as const, probes: 0, findings: [], seat: [], deflection: [], thread: [], contact: key.movers.flatMap((_, m) => key.partners.map((__, p) => ({ m, p }))), excusedNames: [] };
    writeAnswer(project.dataset, key.key, answer);
    const start = testing.startPlan(project, sm, catalog, piece, answer);
    if (start) writeAnswer(project.dataset, start.key, { ...answer, contact: [], inside: [] } as typeof answer);
  }
  const { results } = await checkJoins(project, model, ['plate'], ['size=one'], { timeoutMs: 60000 }, async () => catalog) as { results: { join: string; status: string; arrivals: { findings: { blocker: string; atMm: number }[] }[] }[] };
  return { proof: proofOf(project, model, new Map(), () => catalog)[0]?.joins.find(j => j.join === 'plate'), result: must(results.find(r => r.join === 'plate'), 'its result') };
}

test('a part that starts through the bench plane is a collision there, and one that starts clear of it is not', async () => {
  const through = await checked(8);
  assert.deepEqual([through.proof?.status, through.proof?.collisions?.map(c => [c.mover, c.other, c.reason])], ['collision', [['insert', 'bench:FRONT', '3 mm through the FRONT bench plane from where the step starts']]]);
  // From the seat it reaches the plane 5.2 mm out, past the 0.2 mm a resting contact may sit through it.
  assert.deepEqual([through.result.status, through.result.arrivals.flatMap(a => a.findings.map(f => [f.blocker, f.atMm]))], ['collision', [['bench:FRONT', 5.2]]]);
  const clear = await checked(3.85);
  assert.deepEqual([clear.proof?.status, clear.result.status], ['proven', 'clear']);
});

test('the face a unit rests on never changes how its parts move', () => {
  const moves = (model: GraphModel): unknown[] => played(model).pages.map(page => [page.id, page.moves, page.page.lay]);
  assert.deepEqual(moves(benched(3.85, { rests: FRONT }, [], { plate: { camera: { view: groundViews('FRONT')[0] } } })), moves(benched(3.85, {}, [], { plate: { camera: { view: 'HOME' } } })));
});

test('a rest face holds for the joins that go on with the unit, until they say otherwise or the chapter changes', () => {
  const facesWith = (more: Json, steps: Json = {}): GizmoFace | undefined => groundFacesOf(benched(3.85, { rests: FRONT }, [{ id: 'more', verb: 'prepare', chapter: 'Bench', base: { result: 'plate' }, operations: [{ id: 'mark', faces: [{ part: { occ: ['plate'] }, groups: ['face'] }] }], ...more }], steps)).get('more');
  assert.deepEqual([facesWith({}), facesWith({}, { more: { camera: { view: 'HOME' } } }), facesWith({ rests: null }), facesWith({ chapter: 'Other bench' })], ['FRONT', 'FRONT', undefined, undefined], 'a camera is no rest face');
});

test('a stored rest face without its reason is a finding', () => {
  const found = (reason: string) => { const graph = graphOf([{ id: 'plate', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['insert'] }, how: place('-y', 4) }], rests: FRONT }]); must(graph.joins[0], 'the join').rests = { face: 'FRONT', reason }; return checkGraph(project, graph).errors.map(p => [p.code, p.join]); };
  assert.deepEqual([found('It is flat'), found(' ')], [[], [['GROUND_REASON_MISSING', 'plate']]]);
});

test('each face makes a plane through that side of a box, looking out of it', () => {
  const box: Box = { min: [1, 2, 3], max: [11, 22, 33] };
  for (const [face, normal] of [['FRONT', [0, -1, 0]], ['BACK', [0, 1, 0]], ['LEFT', [-1, 0, 0]], ['RIGHT', [1, 0, 0]], ['BOTTOM', [0, 0, -1]], ['TOP', [0, 0, 1]]] as [GizmoFace, Vec3][]) {
    const plane = planeAt(face, box);
    assert.deepEqual([plane.outward.map(x => x || 0), planeGap(plane, box, [0, 0, 0]), planeGap(plane, box, normal)], [normal, 0, 1], face);
  }
});

test('a turning box reaches its farthest point along the bench normal, between any samples', () => {
  // A 200 mm arm turning a quarter about z is farthest at 50 degrees.
  const arm: Box = { min: [0, 0, 0], max: [200, 0, 0] }, hinge = { axis: [0, 0, 1] as Vec3, origin: [0, 0, 0] as Vec3 }, peak = 50 * Math.PI / 180, d: Vec3 = [Math.cos(peak), Math.sin(peak), 0];
  assert.ok(Math.abs(testing.turnReach(arm, hinge, d, 0, Math.PI / 2) - 200) < 1e-9);
  assert.ok(Math.abs(testing.turnReach(arm, hinge, d, 0, 0.5) - 200 * Math.cos(peak - 0.5)) < 1e-9, 'stopped before it, the end decides');
});

test('a unit held in the hand, a printed part and a unit that rests on nothing', () => {
  assert.deepEqual([null, [0, 0, 0], [0, 0, 1], [1, 0, 0]].map(axis => handFace(axis as Vec3 | null)), ['BOTTOM', 'BOTTOM', 'FRONT', 'BOTTOM']);
  const joins = [{ id: 'g1', verb: 'given', rests: { face: 'TOP' } }, { id: 'r1', verb: 'reference', rests: { hand: true } }, { id: 'a', verb: 'install', base: { result: 'b' } }, { id: 'b', verb: 'install', base: { result: 'a' } }, { id: 'h1', verb: 'install', rests: { hand: true } }] as unknown as Join[];
  assert.deepEqual([restFaces({ joins }, new Map([['a', 'C'], ['b', 'C'], ['h1', 'C']])).size, [...handJoins({ joins })]], [0, ['h1']]);
  assert.equal(printPlateFaceOf([[Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 1, 0, 0], [-Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 0, 0, 1]]), null, 'tilted, it lies on no face');
  const folder = path.join(root, 'variants', 'projects', 'printed-rules');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'bom_rules.json'), JSON.stringify({ version: 1, categories: { default: 'self-sourced', rules: [{ cat: 'printed', namePattern: '^Custom_Widget' }] } }));
  assert.deepEqual(['Custom_Widget_A', 'Printed_Ignored_By_Rules'].map(name => isPrintedPart({ dataset: 'printed-rules', root }, name)), [true, false], 'the project says what is printed');
});
