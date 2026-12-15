import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Join, Problem } from '../../server/joins/model.ts';
import type { Project, Sample, Occurrence } from '../../server/joins/project.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkJoins, proofOf, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { supportFromProofStore } from '../../server/joins/gate.ts';
import { groundFacesOf, planeAt, planeGap } from '../../server/joins/ground.ts';
import { groundViews } from '../../core/gizmo-views.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-ground-'));
process.env['JOINS_STORE_DIR'] = scratch;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(scratch, 'project-revisions');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// route: a thick plate whose insert sits 5 mm inside it, arriving this far from the bench side (-y), through the FRONT plane.
function fixture(declared = true, lower = false, back = false, air = false, clips = false, twin = false, route?: number) {
  const boxes: Record<string, Box> = {
    fixture: { min: [0, 0, -50], max: [150, 150, 100] },
    plate: { min: [10, 20, 100], max: [110, 22, 200] },
    insert: { min: [30, air ? 32 : lower ? 19 : 22, 130], max: [40, air ? 34 : lower ? 21 : 24, 140] },
  };
  if (clips) {
    boxes['insert'] = { min: [30, 17, 130], max: [40, 20, 140] };
    boxes['right_clip'] = { min: [70, air ? 32 : 17, 130], max: [80, air ? 34 : 20, 140] };
  }
  if (route !== undefined) { boxes['plate'] = { min: [10, 20, 100], max: [110, 30, 200] }; boxes['insert'] = { min: [30, 25, 130], max: [40, 27, 140] }; }
  if (back) boxes['cap'] = { min: [35, 21, 140], max: [45, 23, 150] };
  // A second identical plate and insert beside the first: one repeated bench join, its copy drawn render-only.
  if (twin) { boxes['plate2'] = { min: [210, 20, 100], max: [310, 22, 200] }; boxes['insert2'] = { min: [230, 22, 130], max: [240, 24, 140] }; }
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id.replace('2', ''), name: clips && id === 'insert' ? 'left_clip' : id.replace('2', ''), path: [id], scope: [],
    world: IDENTITY, box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one',
    occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'ground-fixture', projectId: 'ground-fixture', root: scratch, occ,
    samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(),
    evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set(),
  } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  // The face a unit rests on is physical (rests on the join), its camera is presentation beside it.
  const physical = (j: Record<string, unknown>): Record<string, unknown> => {
    const { camera, ...rest } = j as { camera?: { ground?: unknown } & Record<string, unknown> } & Record<string, unknown>;
    if (!camera) return rest;
    const { ground, ...view } = camera;
    (graph.presentation.steps ??= {})[String(rest['id'])] = { camera: view };
    return ground ? { ...rest, rests: ground } : rest;
  };
  graph.joins = [
    { id: 'frame', verb: 'reference', parts: [{ occ: ['fixture'] }], chapter: 'Fit' },
    { id: 'plate', chapter: 'Bench', base: { part: twin ? { name: 'plate' } : { occ: ['plate'] } },
      inputs: [{ part: twin ? { name: 'insert' } : { occ: ['insert'] }, how: { kind: 'place', dir: route === undefined ? '+y' : '-y', distance: route ?? 20 } },
        ...(clips ? [{ part: { occ: ['right_clip'] }, how: { kind: 'place', dir: '+y', distance: 20 } }] : [])],
      camera: { view: declared ? groundViews('FRONT')[0] : 'HOME', ...(declared ? { ground: { face: 'FRONT', reason: 'The plate rests on its sheet face' } } : {}) } },
    ...(back ? [{ id: 'back', chapter: 'Bench', base: { result: 'plate' }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '-y', distance: 20 } }],
      camera: { view: groundViews('BACK')[0], ground: { face: 'BACK', reason: 'The assembled insert side now rests on the bench' } } }] : []),
    { id: 'install', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: back ? 'back' : 'plate', how: { kind: 'place', dir: '+y', distance: 30 } }] },
  ].map(j => physical(j)).map(j => normalizeJoin(j, problems)!);
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]), sm = model.samples[0]!;
  assert.deepEqual(model.problems, []);
  assert.deepEqual(sm.problems, []);
  const catalog: Catalog = { key: 'one', solids: new Map([...occ].map(([id, p]) => [id, [{ hash: p.geomId, world: p.world, box: p.box }]])), missing: new Map() };
  for (const ops of sm.operations.values()) for (const op of ops) for (const piece of testing.piecesOf(op)) {
    const key = testing.keyOf(project, sm, catalog, op, piece.movers)!;
    assert.ok(key);
    const answer = { status: 'clear' as const, probes: 0, findings: [], seat: [], deflection: [], thread: [],
      contact: key.movers.flatMap((_m, m) => key.partners.map((_p, p) => ({ m, p }))), excusedNames: [] };
    writeAnswer(project.dataset, key.key, answer);
    // Where it starts: the insert in the solid plate box is surrounded alike whichever way it is moved across, never pinched.
    const start = testing.startPlan(project, sm, catalog, piece, answer);
    if (start) writeAnswer(project.dataset, start.key, { ...answer, contact: [], inside: [] } as typeof answer);
  }
  const evidence = () => supportFromProofStore(project, model, (p, m) => proofOf(p, m, new Map(), () => catalog),
    () => ({ unchecked: new Map(), pending: [] } as never));
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  return { project, graph, model, sm, catalog, evidence, compiled };
}

test('without a declaration the same plate uses the world floor, with identical playback motion', () => {
  const declared = fixture(), floor = fixture(false);
  const pose = (f: ReturnType<typeof fixture>, dz: number) => {
    for (const snapshots of [f.sm.posesBefore, f.sm.posesAfter]) for (const p of ['plate', 'insert']) {
      const at = snapshots.get('plate')!.get(p) ?? f.sm.initialPose(p);
      snapshots.set('plate',new Map(snapshots.get('plate')).set(p,[at[0],at[1],at[2]+dz]));
    }
  };
  // Raising along the sheet leaves it on its declared plane, but lifts it off the world floor.
  pose(declared, 30); pose(floor, 30);
  const timelines = (f: ReturnType<typeof fixture>) => (f.compiled.doc as { seq: { stageTimelines: unknown } }).seq.stageTimelines;
  assert.deepEqual(timelines(declared), timelines(floor), 'ground and camera never alter playback transforms');
});

test('an insert starting 3 mm through the bench plane is a motion finding and is not supported there', async () => {
  const f = fixture(true, false, false, false, false, false, 8);
  const proof = proofOf(f.project, f.model, new Map(), () => f.catalog)[0]?.joins.find(j => j.join === 'plate');
  assert.equal(proof?.status, 'collision');
  assert.deepEqual(proof?.collisions?.map(c => [c.mover, c.other, c.reason]), [['insert', 'bench:FRONT', '3 mm through the FRONT bench plane from where the step starts']]);
  const checked = await checkJoins(f.project, f.model, ['plate'], ['one'], { timeoutMs: 60000 }, async () => f.catalog) as { results: { join: string; status: string; arrivals: { status: string; findings: { blocker: string; atMm: number }[] }[] }[] };
  const result = checked.results.find(r => r.join === 'plate');
  assert.equal(result?.status, 'collision');
  // From the seat side it reaches the plane 5.2 mm out, past the 0.2 mm a resting contact may sit through it.
  assert.deepEqual(result?.arrivals.flatMap(a => a.findings.map(x => [x.blocker, x.atMm])), [['bench:FRONT', 5.2]]);
  assert.ok(f.evidence().some(r => r.join === 'plate' && r.collisions?.some(c => c.other === 'bench:FRONT')));
});

test('an insert starting 1.15 mm clear of the bench plane stays clear and supported', async () => {
  const f = fixture(true, false, false, false, false, false, 3.85);
  assert.equal(proofOf(f.project, f.model, new Map(), () => f.catalog)[0]?.joins.find(j => j.join === 'plate')?.status, 'proven');
  const checked = await checkJoins(f.project, f.model, ['plate'], ['one'], { timeoutMs: 60000 }, async () => f.catalog) as { results: { join: string; status: string }[] };
  assert.equal(checked.results.find(r => r.join === 'plate')?.status, 'clear');
});

test('a turning box reaches its exact farthest along the bench normal, between samples too', () => {
  // A 200 mm arm turning a quarter turn about Z reaches farthest at 50 degrees, between the sixteenth samples of the turn.
  const arm: Box = { min: [0, 0, 0], max: [200, 0, 0] }, hinge = { axis: [0, 0, 1] as Vec3, origin: [0, 0, 0] as Vec3 };
  const d: Vec3 = [Math.cos(50 * Math.PI / 180), Math.sin(50 * Math.PI / 180), 0];
  assert.ok(Math.abs(testing.turnReach(arm, hinge, d, 0, Math.PI / 2) - 200) < 1e-9);
  const sampled = Math.max(...Array.from({ length: 17 }, (_, k) => 200 * Math.cos((k / 16) * Math.PI / 2 - 50 * Math.PI / 180)));
  assert.ok(sampled < 200 - 0.01, 'the samples miss the peak');
  // Outside the interval the peak is not reached: the ends decide.
  assert.ok(Math.abs(testing.turnReach(arm, hinge, d, 0, 0.5) - 200 * Math.cos(50 * Math.PI / 180 - 0.5)) < 1e-9);
});

test('all six face planes use CAD directions without rotating geometry', () => {
  const box: Box = { min: [1, 2, 3], max: [11, 22, 33] };
  const normals: [GizmoFace, Vec3][] = [['FRONT', [0, -1, 0]], ['BACK', [0, 1, 0]], ['LEFT', [-1, 0, 0]], ['RIGHT', [1, 0, 0]], ['BOTTOM', [0, 0, -1]], ['TOP', [0, 0, 1]]];
  for (const [face, normal] of normals) {
    const plane = planeAt(face, box);
    assert.deepEqual(plane.outward.map(x => x || 0), normal);
    assert.equal(planeGap(plane, box, [0, 0, 0]), 0);
    assert.equal(planeGap(plane, box, normal), 1);
  }
});

test('the rest face follows the unit across a continuation, ends at rests null or a chapter change, and no camera changes it', () => {
  const f = fixture();
  const continuation: Join = { ...f.graph.joins[1]!, id: 'more', base: { result: 'plate' }, inputs: [] };
  delete continuation.rests;
  f.graph.joins.splice(2, 0, continuation);
  f.model.walk.splice(f.model.walk.indexOf('install'), 0, 'more');
  f.model.chainStart.set('more', f.model.chainStart.get('plate')!);
  f.model.chapterOf.set('more', 'Bench');
  f.sm.nodes.set('more', { ...f.sm.nodes.get('plate')!, join: continuation });
  assert.equal(groundFacesOf(f.model).get('more'), 'FRONT');
  // A camera is presentation: a new view on the continuation leaves the physical face as it is.
  f.graph.presentation.steps = { ...f.graph.presentation.steps, more: { camera: { view: 'HOME' } } };
  assert.equal(groundFacesOf(f.model).get('more'), 'FRONT');
  continuation.rests = null;
  assert.equal(groundFacesOf(f.model).has('more'), false);
  delete continuation.rests;
  f.model.chapterOf.set('more', 'Other bench');
  assert.equal(groundFacesOf(f.model).has('more'), false);
});

test('handFace, restFaces, handJoins, isPrintedPart and printPlateFaceOf cover edge cases and bom_rules', async () => {
  const { handFace, handJoins, isPrintedPart, printPlateFaceOf, restFaces } = await import('../../server/joins/ground.ts');
  assert.equal(handFace(null), 'BOTTOM');
  assert.equal(handFace([0, 0, 0]), 'BOTTOM');
  assert.equal(handFace([0, 0, 1]), 'FRONT', 'vertical axis prefers first perpendicular face in HAND_FACES order');
  assert.equal(handFace([1, 0, 0]), 'BOTTOM', 'horizontal X axis keeps BOTTOM');

  const g = {
    joins: [
      { id: 'g1', verb: 'given', rests: { face: 'TOP' } },
      { id: 'r1', verb: 'reference', rests: { hand: true } },
      { id: 'cycA', verb: 'install', base: { result: 'cycB' } },
      { id: 'cycB', verb: 'install', base: { result: 'cycA' } },
      { id: 'h1', verb: 'install', rests: { hand: true } },
    ] as unknown as Join[],
  };
  const chapters = new Map<string, string | null>([['cycA', 'C'], ['cycB', 'C'], ['h1', 'C']]);
  assert.equal(restFaces(g, chapters).size, 0, 'given/reference joins and continuation cycles yield no rest faces');
  assert.deepEqual([...handJoins(g)], ['h1'], 'reference joins with hand rests are ignored');

  const tilted = [[Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 1, 0, 0], [-Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 0, 0, 1]];
  assert.equal(printPlateFaceOf(tilted), null, '45-degree tilted part aligns with no gizmo face');

  const projDir = path.join(scratch, 'variants', 'projects', 'printed-rules');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'bom_rules.json'), JSON.stringify({
    version: 1,
    categories: { default: 'self-sourced', rules: [{ cat: 'printed', namePattern: '^Custom_Widget' }] },
  }));
  assert.equal(isPrintedPart({ dataset: 'printed-rules', root: scratch }, 'Custom_Widget_A'), true, 'bom_rules printed category overrides name fallback');
  assert.equal(isPrintedPart({ dataset: 'printed-rules', root: scratch }, 'Printed_Ignored_By_Rules'), false, 'non-matching name uses bom_rules default instead of regex fallback');
});
