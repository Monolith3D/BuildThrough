// Camera views of a join graph (server/joins/views.ts): a step's camera (presentation) names a view the gizmo
// makes, never a free quaternion, the face its unit rests on is physical (the join's rests, with why), every
// view keeps its work standing on that face, and the compiler writes the gizmo's exact quaternion with a valid
// view wherever a chapter starts without one. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_views.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Graph, Join, How, Teaching } from '../../server/joins/model.ts';
import { must } from '../../server/checked.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-views-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const g = await import('../../core/gizmo-views.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as unknown as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
/** A compile summary's findings, counted by code. */
const foundCodes = (answer: Json): Record<string, number> => (answer['findings'] as { byCode: Record<string, number> }).byCode;
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
const add = async (join: Json, given?: Json): Promise<void> => {
  // An authored view says why.
  const camera = given && (given['view'] !== undefined || given['zoom'] !== undefined) && given['reason'] === undefined ? { ...given, reason: 'The view this test fixes' } : given;
  const r = await write(camera ? { op: 'batch', ops: [{ op: 'add', join }, { op: 'set-camera', id: join['id'], camera }] } : { op: 'add', join });
  assert.equal(r.ok, true, why(r));
};
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('camera-data is a read operation and refuses a missing join', async () => {
  const result = await handle({ op: 'camera-data', dataset: 'enclosure', id: 'missing' } as never) as Json;
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes('UNKNOWN_JOIN'));
});

test('a displayed step key given for a join is named as the step of its join, with how that op reaches its heads', async () => {
  const { unknownJoin } = await import('../../server/joins/api.ts');
  const graph = { joins: [{ id: 'rl' }, { id: 'rl-assemble' }, { id: 'ir-lock' }] } as never;
  const proposal = unknownJoin(graph, 'js_rl-assemble_b2', 'camera-data');
  assert.equal(proposal.code, 'UNKNOWN_JOIN');
  assert.equal(proposal.join, 'rl-assemble', 'the longest join the key names, not rl');
  assert.deepEqual(proposal.alternatives, ['rl-assemble']);
  assert.match(proposal.message, /js_rl-assemble_b2 is a displayed step of join rl-assemble, and camera-data takes the join id rl-assemble: it answers for every displayed step/);
  assert.match(proposal.message, /camera\.heads/);
  const camera = unknownJoin(graph, 'js_rl-assemble_2_b3', 'set-camera');
  assert.equal(camera.join, 'rl-assemble', 'a later identity class and beat');
  assert.match(camera.message, /camera\.heads \{"<n>"/);
  assert.match(camera.message, /camera\.orientationLink \{join: "<source join>", transform: "identity" \| "mirror-yz"\}/, 'the link example takes the accepted {join, transform} shape');
  assert.doesNotMatch(camera.message, /orientationLink[^)]*\bjoin:? "?rl-assemble\b/, 'the link example never names the destination join as its source, a self-link the compiler refuses');
  assert.equal(unknownJoin(graph, 'js_rl_copies', 'edit').join, 'rl');
  const plain = unknownJoin(graph, 'missing', 'camera-data');
  assert.equal(plain.message, 'no join missing');
  assert.equal(plain.join, undefined);
  assert.equal(unknownJoin(graph, 'js_rl-assembled', 'edit').join, undefined, 'a key that only starts like a join names none');
});

interface Entry { step: Json; join: { id: string }; follower: boolean; camera: Json | undefined; face: string | undefined }
const entry = (key: string, camera?: Json, face?: string, follower = false): Entry => ({ step: { key, stageId: 'bench' }, join: { id: key }, follower, camera, face });

test('graph camera families lower to live explicit-source links and reject cycles', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const { effectiveView } = await import('../../server/joins/camera_check.ts');
  const { resolveStepViewDetails } = await import('../../server/sequence/view-link.ts');
  const entries = [entry('source', { view: 'FRONT+RIGHT+TOP', zoom: .8 }), entry('exact', { orientationLink: { join: 'source', transform: 'identity' }, focus: null }), entry('mirror', { orientationLink: { join: 'source', transform: 'mirror-yz' } })];
  assert.deepEqual(applyStepViews(entries as never), []);
  assert.deepEqual(entries[1]!.step.orientationLink, { stepKey: 'source', transform: 'identity' });
  const steps = entries.map(e => e.step);
  for (let i = 0; i < steps.length; i++) assert.deepEqual(effectiveView(steps as never, i), resolveStepViewDetails(steps, i, '0')?.view);
  steps[0]!.views['0'].z = .65;
  assert.equal(effectiveView(steps as never, 1)?.z, .65, 'source corrections reach consumers');
  entries[0]!.camera = { orientationLink: { join: 'exact', transform: 'identity' } };
  assert.ok(applyStepViews(entries as never).some(p => p.code === 'CAMERA_LINK_INVALID'));
});

const corners = (id: string, where: string, extra: Json = {}): Json => ({
  id, chapter: 'Prepare', ...extra,
  base: { part: { name: '[a]_gusset_x12', in: where } },
  inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }],
});
// A view the gizmo makes that lays the machine on its side, and the face its unit then rests on.
const SIDE = 'FRONT@R90';
const SIDE_GROUND = (['LEFT', 'RIGHT'] as const).find(f => g.groundViews(f).includes(SIDE) && !g.viewLevel(g.gizmoView(SIDE) as never, f).exempt) as string;
/**
 * A guide is authored in reverse: each unit a test builds on the bench came off the rest of the machine, so it goes
 * back into it, one install after another (the frame stays in the rest). In the unit's chapter, so no stage is added.
 */
const fitted = (chapter: string, ...units: string[]): Json[] => units.map((unit, i) => ({ id: `fit_${unit}`, chapter, base: { result: i ? `fit_${units[i - 1]}` : 'rest' }, inputs: [{ result: unit, how: { kind: 'place', dir: '+z', distance: 60 } }] }));
const install = async (chapter: string, ...units: string[]): Promise<void> => { for (const join of fitted(chapter, ...units)) await add(join); };

test('native covers own their view and empty focus reset without rewriting playback', async () => {
  scenario('cover');
  await add(corners('prep_rear', '*_Back'), { view: 'FRONT+TOP', cover: { view: 'BACK+TOP', focus: [] } });
  await install('Prepare', 'prep_rear');
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const steps = JSON.parse(fs.readFileSync(compiled.sequence, 'utf8')).seq.steps;
  const { resolveCoverView, resolveCoverFocus, resolveStepView } = await import('../../server/sequence/view-link.ts');
  const i = steps.findIndex((s: Json) => s.isStageThumbnail);
  assert.ok(i >= 0, 'cover is selected');
  assert.deepEqual((resolveCoverView(steps, i, '0') as Json | null)?.r, g.gizmoView('BACK+TOP'));
  assert.deepEqual((resolveStepView(steps, i, '0') as Json | null)?.r, g.gizmoView('FRONT+TOP'));
  assert.deepEqual(resolveCoverFocus(steps, i), []);
  assert.equal('focus' in must((steps as Record<string, unknown>[])[i], 'the cover step'), false, 'cover reset does not reset playback: the step writes no aim of its own');
  const { coverBuild } = await import('../../server/joins/render.ts');
  const source = { doc: JSON.parse(fs.readFileSync(compiled.sequence, 'utf8')), meta: { steps: [{ key: steps[i].key, join: 'prep_rear', stage: steps[i].stageId, samples: ['FL', 'FI'], families: ['FL', 'FI'] }] } };
  const before = JSON.stringify(source);
  const review = await coverBuild(source, 'prep_rear');
  assert.deepEqual(review.doc.seq.steps[i].focus, []);
  assert.deepEqual(review.doc.seq.steps[i].views['0'].r, g.gizmoView('BACK+TOP'));
  assert.equal(JSON.stringify(source), before, 'temporary cover review never writes playback');
});

test('chapter cover must be admitted everywhere its chapter is served', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const entries = ['all', 'fl_only'].map(id => ({ step: { key: id, stageId: 'bench', group: 'Prepare' } as Json, join: { id }, follower: false }));
  const problems = applyStepViews(entries as never, 'HOME', { chapters: { Prepare: { cover: 'fl_only' } }, admission: [
    { key: 'all', samples: ['FL', 'FI'] }, { key: 'fl_only', samples: ['FL'] },
  ] } as never);
  assert.ok(problems.some(p => p.code === 'COVER_NOT_ADMITTED' && p.sample === 'FI'));
});

test('camera links, chapter preferences and protected source choices use the revisioned graph API', async () => {
  scenario('camera-family-api');
  await add(corners('rear', '*_Back'), { view: 'FRONT+RIGHT+TOP' });
  await add(corners('top', '*_Lid'), { orientationLink: { join: 'rear', transform: 'mirror-yz' }, protected: 'Retain the matching opposite-hand view' });
  await install('Prepare', 'rear', 'top');
  assert.ok(codes(await write({ op: 'set-camera', id: 'rear', camera: { reason: 'The view this test fixes', view: 'BACK+TOP' } })).includes('INTENT_REPLACEMENT_REQUIRED'));
  assert.equal((await write({ op: 'set-camera', id: 'rear', camera: { reason: 'The view this test fixes', view: 'BACK+TOP' }, replaceIntent: true })).ok, true);
  // A chained link is no refusal: it warns, and the step takes its camera without it.
  const chained = await write({ op: 'set-camera', id: 'rear', camera: { orientationLink: { join: 'top', transform: 'identity' } }, replaceIntent: true });
  assert.equal(chained['ok'], true);
  assert.ok((chained['problems'] as Json[]).some(p => p.code === 'CAMERA_LINK_INVALID' && p.warning === true));
  assert.ok(codes(await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { cover: 'missing' } } }, replaceIntent: true })).some(c => c === 'COVER_NOT_ADMITTED' || c === 'UNKNOWN_RESULT'));
  assert.ok(codes(await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { cover: 'top', camera: { focus: null } } } } })).includes('INTENT_REPLACEMENT_REQUIRED'));
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { cover: 'top', camera: { focus: null } } } }, replaceIntent: true })).ok, true);
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const steps = JSON.parse(fs.readFileSync(compiled.sequence, 'utf8')).seq.steps;
  assert.equal(steps.filter((s: Json) => s.isStageThumbnail).length, 1);
  // Both links are broken (each names the other): the guide compiles, and neither step carries a link.
  assert.ok((steps as Json[]).every(s => !s['orientationLink']));
  const { effectiveView } = await import('../../server/joins/camera_check.ts');
  const { viewOf, gateContext } = await import('../../server/joins/gate.ts');
  const gate = gateContext(JSON.parse(fs.readFileSync(compiled.sequence, 'utf8'))) as never;
  steps.forEach((_: Json, i: number) => assert.deepEqual(effectiveView(steps, i), viewOf(gate, i, '0')));
});

test('a zoom-only key resolves the held orientation and the face its unit rests on', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const first = entry('first', { view: SIDE, zoom: 1.2 }, SIDE_GROUND), zoom = entry('zoom', { zoom: .7 }, SIDE_GROUND);
  assert.deepEqual(applyStepViews([first, zoom] as never), []);
  assert.deepEqual(zoom.step.views?.['0'], { r: g.gizmoView(SIDE), f: 0, z: .7, ground: { face: SIDE_GROUND } });
});

test('an explicit intentional follower view survives camera projection', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const views = { '0': { r: g.gizmoView('BACK+TOP'), z: .8 } };
  const follower: Json = { key: 'turn', stageId: 'bench', continues: true, views };
  applyStepViews([{ step: follower, join: { id: 'turn' }, follower: true }] as never);
  assert.deepEqual(follower.views, views, 'existing deliberate follower keys are not pruned');
});

test('graph mirror identity preserves destination work-up through a later zoom-only key', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const { effectiveView } = await import('../../server/joins/camera_check.ts');
  const face = SIDE_GROUND === 'LEFT' ? 'RIGHT' : 'LEFT';
  const entries = [entry('source', { view: SIDE }, SIDE_GROUND), entry('paired', { orientationLink: { join: 'source', transform: 'mirror-yz' } }, face), entry('zoom', { zoom: .7 }, face)];
  assert.deepEqual(applyStepViews(entries as never), []);
  const steps = entries.map(e => e.step);
  const paired = effectiveView(steps as never, 1) as Json;
  assert.equal(paired.ground.face, face);
  assert.ok(g.viewLevel(paired as never, face).level);
  assert.deepEqual(steps[2]!.views['0'], { ...paired, z: .7 });
  // A link whose mirrored ground is not the face the unit rests on plays its view as a literal one, with a warning.
  const unlinked = [entry('source', { view: SIDE }, SIDE_GROUND), entry('paired', { orientationLink: { join: 'source', transform: 'mirror-yz' } }, SIDE_GROUND)];
  assert.deepEqual(applyStepViews(unlinked as never).map(p => [p.code, p.warning]), [['VIEW_NOT_LEVEL', true]]);
  const literal: { orientationLink?: unknown; views?: Record<string, { ground?: unknown }> } = unlinked[1]?.step ?? {};
  assert.deepEqual([literal.orientationLink, literal.views?.['0']?.ground], [undefined, { face: SIDE_GROUND }]);
});

test('side-ground corner recipes validate and compile with the inherited rest face', async () => {
  const { normalizeCameraView, applyStepViews } = await import('../../server/joins/views.ts');
  for (const face of ['BACK', 'FRONT', 'RIGHT', 'LEFT'] as const) {
    const cell = g.GIZMO_CELLS.find(c => c.faces.length === 3 && c.dir.reduce((s, v, i) => s + v * g.groundUp(face)[i]!, 0) > 0)!;
    const name = `GROUND(${face}):${cell.name}`;
    const problems: any[] = [];
    const camera = normalizeCameraView({ view: name }, 'prep', problems);
    assert.deepEqual(problems, [], face);
    const entries = [entry('prep', camera, face), entry('continue', undefined, face)];
    assert.deepEqual(applyStepViews(entries as never), [], face);
    assert.deepEqual(entries[0]!.step.views['0'].ground, { face });
    assert.equal(entries[1]!.step.views, undefined, 'the continuation inherits');
    assert.ok(g.viewLevel(entries[0]!.step.views['0'], face).level);
  }
});

test('a camera names a gizmo view: a free quaternion is refused, a leaning view warns, the rest face is physical', async () => {
  scenario('write');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add(corners('prep_rear', '*_Back'));
  const quaternion = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: [0.2798, 0.3647, 0.1159, 0.8805], zoom: 1.4 } });
  assert.deepEqual(codes(quaternion), ['VIEW_NOT_GIZMO'], why(quaternion));
  assert.ok(quaternion['problems'][0].alternatives.includes('HOME') && quaternion['problems'][0].alternatives.includes('FRONT+RIGHT+TOP'), why(quaternion));
  assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: 'FRONT twist' } })), ['VIEW_NOT_GIZMO']);
  // A view that lays the work on its side is written as given, with a warning for work on the floor.
  const leaning = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: SIDE } });
  assert.equal(leaning.ok, true, why(leaning));
  assert.deepEqual(codes(leaning), ['VIEW_NOT_LEVEL'], why(leaning));
  assert.match(leaning['problems'][0].message, /leans 90\.0 degrees from upright for work standing on the floor/);
  // The face the unit rests on is not the camera's: it is set on the join, with why.
  assert.ok(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: SIDE, ground: { face: SIDE_GROUND, reason: 'x' } } })).includes('BAD_SHAPE'));
  for (const rests of [{ face: SIDE_GROUND }, { face: SIDE_GROUND, reason: ' ' }, { face: 'SIDEWAYS', reason: 'x' }]) {
    assert.ok(codes(await write({ op: 'edit', id: 'prep_rear', set: { rests } })).includes('BAD_SHAPE'), JSON.stringify(rests));
  }
  const rested = await write({ op: 'edit', id: 'prep_rear', set: { rests: { face: SIDE_GROUND.toLowerCase(), reason: 'the corners lie on their side for the inserts' } } });
  assert.equal(rested.ok, true, why(rested));
  const grounded = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: SIDE, zoom: 1.2 } });
  assert.equal(grounded.ok, true, why(grounded));
  const graph = (await handle({ op: 'graph', dataset: 'enclosure' } as never) as unknown as { graph: Graph }).graph;
  assert.deepEqual(graph.presentation.steps?.['prep_rear']?.camera, { view: SIDE, zoom: 1.2, reason: 'The view this test fixes' });
  assert.deepEqual(graph.joins.find(j => j.id === 'prep_rear')?.rests, { face: SIDE_GROUND, reason: 'the corners lie on their side for the inserts' });
  // A projection is orthographic or perspective, and a linked camera plays its source's.
  assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: SIDE, projection: 'isometric' } })), ['BAD_SHAPE']);
  assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { orientationLink: { join: 'frame', transform: 'identity' }, projection: 'orthographic' } })), ['BAD_SHAPE']);
  // The dataset's home view is a gizmo view too.
  assert.deepEqual(codes(await write({ op: 'set-presentation', presentation: { home: [0, 0, 0, 1] } })), ['VIEW_NOT_GIZMO']);
  assert.equal((await write({ op: 'set-presentation', presentation: { home: 'FRONT+LEFT+TOP' } })).ok, true);
});

test('every write stores gizmo views only: a gizmo quaternion by its name, a free turn refused with the nearest views, a stored one stands', async () => {
  const dir = scenario('gizmo-only');
  await add(corners('prep_rear', '*_Back'));
  await install('Prepare', 'prep_rear');
  const corner = g.gizmoView('FRONT+RIGHT+TOP') as [number, number, number, number];
  const free = g.qmul(g.qaxis([0, 1, 0], 20 * Math.PI / 180), g.gizmoView('FRONT') as [number, number, number, number]);
  const nearest = g.nearestGizmoViews(free).map(v => v.name);
  const reason = 'The view this test fixes';
  // A quaternion the gizmo makes (here a tenth of a degree off) is stored as that view's name.
  const named = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: { r: g.qmul(g.qaxis([1, 0, 0], 0.1 * Math.PI / 180), corner) }, cover: { view: { r: (g.gizmoView('FRONT+TOP') as number[]).map(v => -v) } } } });
  assert.equal(named.ok, true, why(named));
  const graphNow = async (): Promise<Graph> => (await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph;
  const camera = async () => (await graphNow()).presentation.steps?.['prep_rear']?.camera;
  assert.deepEqual(await camera(), { view: 'FRONT+RIGHT+TOP', cover: { view: 'FRONT+TOP' }, reason });
  // A free turn is refused wherever it is written: the step's view, its cover, a later head, a batch, a chapter camera, a shared value.
  for (const op of [
    { op: 'set-camera', id: 'prep_rear', camera: { reason, view: { r: free } } },
    { op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT', cover: { view: { r: free } } } },
    { op: 'set-camera', id: 'prep_rear', camera: { reason, heads: { '1': { view: { r: free }, reason } } } },
    { op: 'batch', ops: [{ op: 'set-text', id: 'prep_rear', title: 'Fit the rear corner inserts' }, { op: 'set-camera', id: 'prep_rear', camera: { reason, view: { r: free } } }] },
    { op: 'set-presentation', presentation: { chapters: { Prepare: { camera: { reason, view: { r: free } } } } } },
  ]) {
    const refused = await write(op);
    assert.equal(refused.ok, false, JSON.stringify(op));
    assert.deepEqual(codes(refused), ['VIEW_NOT_GIZMO'], why(refused));
    // A cover names the nearest views a cover may take.
    assert.deepEqual((refused['problems'] as Json[])[0]?.['alternatives'], JSON.stringify(op).includes('"cover"') ? g.nearestCoverViews(free).map(v => v.name) : nearest, why(refused));
  }
  const shared = await write({ op: 'set-var', name: 'corner', type: 'view', value: { r: free }, why: 'one corner view' });
  assert.equal(shared.ok, false);
  assert.match(why(shared), /Nearest gizmo views: /);
  assert.equal((await write({ op: 'set-var', name: 'corner', type: 'view', value: { r: corner }, why: 'one corner view' })).ok, true);
  assert.equal((await graphNow()).vars?.['corner']?.value, 'FRONT+RIGHT+TOP');
  const chapter = await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { camera: { reason, view: { r: corner } } } } } });
  assert.equal(chapter.ok, true, why(chapter));
  assert.equal((await graphNow()).presentation.chapters?.['Prepare']?.camera?.view, 'FRONT+RIGHT+TOP');
  // An older graph's free turn (put in the stored file by hand here) reads, plays as written and stands as a finding.
  const file = path.join(dir, 'enclosure', 'graph.json'), stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Graph;
  const held = stored.presentation.steps?.['prep_rear']?.camera;
  assert.ok(held);
  held.view = { r: free };
  fs.writeFileSync(file, JSON.stringify(stored, null, 2) + '\n');
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  assert.ok((foundCodes(compiled)['VIEW_NOT_GIZMO'] ?? 0) >= 1, JSON.stringify(foundCodes(compiled)));
  const written = JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: { views?: Record<string, { r: number[] }> }[] } };
  assert.ok(written.seq.steps.some(s => JSON.stringify(s.views?.['0']?.r) === JSON.stringify(free)), 'played as written');
  // Other writes go on around it: the free turn stays where it stood, as its finding, until its author picks a view.
  const other = await write({ op: 'set-text', id: 'prep_rear', title: 'Fit the rear corner inserts' });
  assert.equal(other.ok, true, why(other));
  assert.deepEqual((await camera())?.view, { r: free });
  // Writing it again, or anywhere else, is refused like any free turn.
  assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: { r: free } } })), ['VIEW_NOT_GIZMO']);
  const fixed = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: nearest[0] } });
  assert.equal(fixed.ok, true, why(fixed));
});

test('a stage cover is seen square: a corner or side edge cover is refused, a square one is kept, a played corner tile stands', async () => {
  scenario('cover-square');
  await add(corners('prep_rear', '*_Back'));
  await install('Prepare', 'prep_rear');
  const reason = 'The tile this test fixes';
  for (const view of ['FRONT+RIGHT+TOP', 'BACK+LEFT', 'FRONT@R90', 'FRONT+TOP spin-left', { r: g.gizmoView('FRONT+LEFT+TOP') }]) {
    const refused = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT+RIGHT+TOP', cover: { view, focus: [] } } });
    assert.deepEqual(codes(refused), ['COVER_NOT_SQUARE'], why(refused));
    assert.equal((refused['problems'] as Json[])[0]?.['alternatives'] && ((refused['problems'] as Json[])[0]?.['alternatives'] as string[]).length, 3);
  }
  // A step's own view keeps the whole gizmo set: the corner view stays, the cover is square.
  const kept = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT+RIGHT+TOP', cover: { view: 'GROUND(BOTTOM):FRONT+TOP@R180', focus: [] } } });
  assert.equal(kept.ok, true, why(kept));
  // A chapter cover played from its step's corner view, with no cover view of its own, is a finding on compile.
  const plain = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT+RIGHT+TOP' } });
  assert.equal(plain.ok, true, why(plain));
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { cover: 'prep_rear' } } } })).ok, true);
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  assert.equal(foundCodes(compiled)['COVER_NOT_SQUARE'], 1, JSON.stringify(foundCodes(compiled)));
  assert.equal((await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT+RIGHT+TOP', cover: { view: 'FRONT+TOP' } } })).ok, true);
  const square: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(foundCodes(square)['COVER_NOT_SQUARE'], undefined, JSON.stringify(foundCodes(square)));
});

test('a chapter write keeps the stage covers and fields it does not name, and only null removes one', async () => {
  scenario('chapter-merge');
  await add(corners('prep_rear', '*_Back'));
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await install('Assemble', 'rear');
  const chapters = async () => ((await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph).presentation.chapters ?? {};
  const both = await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { cover: 'prep_rear' }, Assemble: { cover: 'rear' } } } });
  assert.equal(both.ok, true, why(both));
  // A write naming one stage changes that one: the other stage keeps its cover.
  const one = await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { view: 'FRONT', reason: 'One view for this stage' } } } } });
  assert.equal(one.ok, true, why(one));
  assert.deepEqual((await chapters())['Prepare'], { cover: 'prep_rear' }, 'a stage the write does not name keeps its cover');
  assert.equal((await chapters())['Assemble']?.cover, 'rear', 'a field the write does not name stays');
  assert.equal((await chapters())['Assemble']?.camera?.view, 'FRONT');
  // null removes the field or the stage it names, and nothing else.
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { cover: null } } } })).ok, true);
  assert.equal((await chapters())['Assemble']?.cover, undefined);
  assert.equal((await chapters())['Assemble']?.camera?.view, 'FRONT');
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: { Assemble: null } } })).ok, true);
  assert.deepEqual(Object.keys(await chapters()), ['Prepare']);
  assert.deepEqual(codes(await write({ op: 'set-presentation', presentation: { chapters: ['Prepare'] } })), ['BAD_SHAPE']);
  // chapters: null removes them all, said in so many words.
  assert.equal((await write({ op: 'set-presentation', presentation: { chapters: null } })).ok, true);
  assert.deepEqual(await chapters(), {});
});

test('the compiler writes the gizmo\'s quaternion, a step without a camera carries on the one before it, a chapter opens from home, and every view stands', async () => {
  scenario('compile');
  await add(corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }), { view: SIDE });
  await add(corners('prep_top', '*_Lid'));
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await add({ id: 'top', chapter: 'Assemble', base: { part: { name: '*_lid_sheet' } }, inputs: [{ result: 'prep_top', how: { kind: 'place', dir: '+z', distance: 100 } }] }, { view: 'FRONT+RIGHT spin-left', zoom: 1.3, projection: 'orthographic' });
  await add({ id: 'fit_rear', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await add({ id: 'fit_top', chapter: 'Fit', base: { result: 'fit_rear' }, inputs: [{ result: 'top', how: { kind: 'place', dir: '+z', distance: 60 } }] });
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const seq = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8')).seq as Json;
  const steps = seq.steps as Json[];
  const byJoin = (id: string) => steps.filter(s => String(s.key).startsWith(`js_${id}`));
  const view = (id: string) => byJoin(id)[0]?.views?.['0'];
  // The camera change: the gizmo's own quaternion and the face the unit rests on. Its reason stays in the graph.
  assert.deepEqual(view('prep_rear'), { r: g.gizmoView(SIDE), f: 0, z: 1, ground: { face: SIDE_GROUND } });
  const { boundaryDataHits } = await import('../../scripts/check_repository.ts');
  assert.deepEqual(boundaryDataHits('variants/_sequence/enclosure.json', fs.readFileSync(compiled['sequence'], 'utf8')), [], 'no authoring note in the compiled guide');
  // Other work after it has no authored camera: it carries on the camera before it in its chapter, with no view of its
  // own. A chapter that starts without a camera opens from the home view. An authored change is written as is.
  assert.equal(view('prep_top'), undefined, 'prep_top: no view of its own');
  const opening = view('rear') as { r?: number[]; z?: number } | undefined;
  assert.deepEqual([opening?.r, opening?.z], [g.gizmoView('HOME'), 1], 'rear: its chapter opens from home');
  // A projection is written with the view it plays with. Without one a view carries none and plays in perspective.
  assert.deepEqual(view('top'), { r: g.gizmoView('FRONT+RIGHT spin-left'), f: 0, z: 1.3, projection: 'orthographic' });
  const { sequenceDocProblems } = await import('../../server/sequence/validate.ts');
  const doc = JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: { views?: Record<string, { projection?: string }> }[] } };
  const flat = must(doc.seq.steps.find(s => s.views?.['0']?.projection), 'an orthographic row');
  assert.deepEqual(sequenceDocProblems(doc), []);
  must(flat.views?.['0'], 'its view').projection = 'isometric';
  assert.equal(sequenceDocProblems(doc).filter(p => p.includes('projection must be orthographic')).length, 1);
  let written = 0;
  for (const step of steps) for (const v of Object.values((step.views ?? {}) as Record<string, Json>)) {
    written++;
    assert.ok(g.gizmoViewName(v as never), `${step.key}: a gizmo view`);
    assert.ok(g.viewLevel(v as never, v.ground?.face ?? 'BOTTOM').level, `${step.key}: standing`);
  }
  assert.ok(written >= 2);
  for (const stage of Object.keys(seq.stageTimelines as object)) { const first = steps.find(s => s.stageId === stage); assert.ok(first?.views || first?.orientationLink, stage); }
  // A stored camera holding a free quaternion is a finding of the compile.
  const file = path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'graph.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { presentation: { steps: { top: { camera: { reason: 'The view this test fixes', view: unknown } } } } };
  stored.presentation.steps.top.camera.view = [0.2706, 0.6533, 0.6533, 0.2706];
  fs.writeFileSync(file, JSON.stringify(stored));
  const found: Json = await handle({ op: 'compile', dataset: 'enclosure' } as never);
  assert.equal(found['ok'], true, why(found));
  assert.ok((foundCodes(found)['VIEW_NOT_GIZMO'] ?? 0) > 0, why(found));
});

test('a chapter opening on a side face without an authored camera opens from the home view', async () => {
  scenario('tool-on-a-side');
  await add(corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }));
  await install('Prepare', 'prep_rear');
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  interface Row { key: string; views?: Record<string, { r: number[]; ground?: { face: string } }> }
  const text = fs.readFileSync(String(compiled['sequence']), 'utf8');
  const rows = (JSON.parse(text) as { seq: { steps: Row[] } }).seq.steps;
  const row = rows.find(s => s.key.startsWith('js_prep_rear'));
  assert.deepEqual(row?.views?.['0']?.r, g.gizmoView('HOME'), 'nothing picks a view for it: home');
  assert.equal(row?.views?.['0']?.ground?.face, SIDE_GROUND);
});

test('an authored zoom alone plays from the direction it carries on, and a chapter\'s camera is kept', async () => {
  scenario('tool-keeps-authored');
  await add(corners('prep_rear', '*_Back'), { zoom: 0.65, reason: 'A deliberate wider frame' });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await install('Assemble', 'rear');
  // The chapter's default camera, authored once for every step of it.
  const file = path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'graph.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Graph;
  stored.presentation.chapters = { ...stored.presentation.chapters, Assemble: { ...stored.presentation.chapters?.['Assemble'], camera: { view: 'FRONT', zoom: 0.65, reason: 'One authored view for this chapter' } } };
  fs.writeFileSync(file, JSON.stringify(stored));
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  interface Row { key: string; views?: Record<string, { r: number[]; z: number }> }
  const rows = (JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: Row[] } }).seq.steps;
  const view = (id: string) => rows.find(s => s.key.startsWith(`js_${id}`))?.views?.['0'];
  // The first step of its chapter: the home view, at the zoom written.
  assert.deepEqual([view('prep_rear')?.r, view('prep_rear')?.z], [g.gizmoView('HOME'), 0.65], 'a zoom without a view plays from home at its own zoom');
  assert.deepEqual(view('rear'), { r: g.gizmoView('FRONT'), f: 0, z: 0.65 });
});

test('set-narration writes a join\'s journey phase and continuation, and refuses what is not one', async () => {
  scenario('narration');
  await add(corners('prep_rear', '*_Back'));
  await add(corners('prep_top', '*_Lid'));
  await install('Prepare', 'prep_rear', 'prep_top');
  const written = await write({ op: 'set-narration', id: 'prep_top', phase: 'Prepare', continues: 'prep_rear' });
  assert.equal(written.ok, true, why(written));
  const graph = (await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph;
  assert.equal(graph.presentation.steps?.['prep_top']?.phase, 'Prepare');
  assert.equal(graph.presentation.steps?.['prep_top']?.continues, 'prep_rear');
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  interface Row { key: string; phase?: string; continues?: boolean; views?: unknown }
  const rows = (JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: Row[] } }).seq.steps;
  const top = rows.find(r => r.key === 'js_prep_top');
  assert.deepEqual([top?.phase, top?.continues, top?.views], ['Prepare', true, undefined], 'a continued step takes its head\'s camera');
  assert.deepEqual(codes(await write({ op: 'set-narration', id: 'prep_top', phase: 'Preparation' })), ['BAD_SHAPE']);
  const removed = await write({ op: 'set-narration', id: 'prep_top', phase: null, continues: null });
  assert.equal(removed.ok, true, why(removed));
});

test('back on the floor after a side face, a step without a camera carries on the camera before it, whatever the home view', async () => {
  scenario('tool-back-on-floor');
  const homed = await write({ op: 'set-presentation', presentation: { home: 'BACK@R90' } });
  assert.equal(homed.ok, true, why(homed));
  // The home view keeps work standing on this side face, not on the floor.
  const side = (['LEFT', 'RIGHT'] as const).find(f => g.viewLevel(g.gizmoView('BACK@R90') as never, f).level) as string;
  await add(corners('prep_rear', '*_Back', { rests: { face: side, reason: 'the corners lie on their side' } }));
  await add(corners('prep_top', '*_Lid'));
  await install('Prepare', 'prep_rear', 'prep_top');
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  interface Row { key: string; views?: Record<string, { r: number[]; ground?: { face: string } }> }
  const rows = (JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: Row[] } }).seq.steps;
  const rear = rows.find(s => s.key.startsWith('js_prep_rear')), top = rows.find(s => s.key.startsWith('js_prep_top'));
  assert.deepEqual(rear?.views?.['0']?.r, g.gizmoView('BACK@R90'), 'its chapter opens from the home view');
  assert.equal(top?.views, undefined, 'the floor step carries it on');
});

test('a chapter camera overriding the camera tool says why, as a step\'s does', async () => {
  scenario('chapter-reason');
  await add(corners('prep_rear', '*_Back'));
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await install('Assemble', 'rear');
  const unreasoned = await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { view: 'FRONT', zoom: 0.65 } } } } });
  const compiled: Json = unreasoned.ok ? await handle({ op: 'compile', dataset: 'enclosure' }) : unreasoned;
  assert.equal(compiled.ok, false);
  assert.ok(codes(compiled).includes('CAMERA_REASON_MISSING'), why(compiled));
  const reasoned = await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { view: 'FRONT', zoom: 0.65, reason: 'One authored view for this chapter' } } } } });
  assert.equal(reasoned.ok, true, why(reasoned));
  const ok: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(ok.ok, true, why(ok));
});

test('an authored zoom plays as written: nothing pulls it back, a camera inside a part stays a finding', async () => {
  scenario('protected-zoom');
  // A zoom so close the camera stands inside the corners: it plays as written.
  const written = await write({ op: 'batch', ops: [{ op: 'add', join: corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }) }, { op: 'set-camera', id: 'prep_rear', camera: { view: SIDE, zoom: 40, protected: 'Keep this deliberate framing' } }] });
  assert.equal(written.ok, true, why(written));
  await install('Fit', 'prep_rear');
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  assert.equal(foundCodes(compiled)['CAMERA_PROTECTED'], undefined, why(compiled));
  const rows = (JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: { key: string; views?: Record<string, { z?: number }> }[] } }).seq.steps;
  assert.equal(rows.find(s => s.key.startsWith('js_prep_rear'))?.views?.['0']?.z, 40);
});

test('a cover authoring a zoom alone keeps it, from the direction playback finally takes', async () => {
  for (const [name, rests] of [['side', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }], ['floor', {}]] as const) {
    scenario(`cover-zoom-${name}`);
    await add(corners('prep_rear', '*_Back', rests), { view: 'rests' in rests ? SIDE : 'FRONT+RIGHT+TOP', cover: { zoom: 0.65 } });
    await install('Prepare', 'prep_rear');
    const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
    assert.equal(compiled.ok, true, why(compiled));
    const { resolveCoverView, resolveStepViewDetails } = await import('../../server/sequence/view-link.ts');
    const steps = (JSON.parse(fs.readFileSync(String(compiled['sequence']), 'utf8')) as { seq: { steps: Json[] } }).seq.steps;
    const at = steps.findIndex(s => String(s['key']).startsWith('js_prep_rear'));
    assert.equal(steps[at]?.['isStageThumbnail'], true, name);
    const cover = resolveCoverView(steps, at, '0') as { r: number[]; z: number };
    const played = resolveStepViewDetails(steps, at, '0')?.view as { r: number[] };
    assert.equal(cover.z, 0.65, `${name}: the Builder reads the cover at its own zoom`);
    assert.deepEqual(cover.r, played.r, `${name}: from the direction playback takes`);
  }
});
// Independent displayed heads on the enclosure fixture's hinge occurrences and insertion routes.
interface HingeCameraFixture { join: Join; title: string; heads: string[]; teaching: Teaching }
interface CameraRow extends Record<string, unknown> { key: string; focus?: string[]; views?: Record<string, { r: number[]; z: number }>; continues?: boolean }
interface CameraTimeline extends Record<string, unknown> { segments: { stepKey: string; focusEffective?: string[] }[] }
interface CameraDoc { seq: { steps: CameraRow[]; stageTimelines: Record<string, CameraTimeline> } }
function hingeCameraFixture(id: string, face: GizmoFace, parts: string[][], directions: Omit<How, 'kind'>[], title: string, heads: string[]): HingeCameraFixture {
  return {
    join: { id, verb: 'join', chapter: 'Prepare the printed parts', base: { part: { occ: must(parts[0], 'hinge bases') } },
      inputs: parts.slice(1).map((occ, i) => ({ part: { occ }, how: { kind: 'place' as const, ...directions[i], distance: 20 } })),
      rests: { face, reason: 'Support the hinge on its backing while fitting its hardware' } },
    title, heads, teaching: { batches: parts.length === 5 ? [[0], [1, 2], [3]] : [[0], [1, 2]] },
  };
}
/** One list per part of a hinge assembly, every stored tree's occurrence of it: the hinge, its insert, its two nuts and its pin or clips. */
const { loadProject } = await import('../../server/joins/project.ts');
const fixtureParts = [...(await loadProject('enclosure')).occ.values()];
const hingeParts = (assembly: string, letter: string, last: 'pin' | 'clips' | null): string[][] => {
  const of = (name: string, instance?: number): string[] => fixtureParts
    .filter(o => o.name === name && o.path.includes(`${assembly}:1`) && (instance === undefined || o.path.at(-1) === `${name}:${instance}`)).map(o => o.occId);
  return [of(`[a]_knuckle_${letter}_x2`), of('M3_Threaded_Insert'), of('M3 nut', 1), of('M3 nut', 2), ...(last === 'pin' ? [of('24mm_pivot_pin')] : last === 'clips' ? [of('latch_pin_x60')] : [])];
};
const hingeCameras: HingeCameraFixture[] = [
  hingeCameraFixture('v2_knuckle_b_flap', 'FRONT', hingeParts('Knuckle_Unit_Flap_B', 'b', 'pin'),
    [{"dir": "base:+z"}, {"dir": [0, 0.70711, 0.70711], "distance": 21.2}, {"dir": [-0.70711, 0.70711, 0], "distance": 21.2}, {"dir": [0, 0, -1], "distance": 15.5}], "Heat-set the B flap knuckle", ["Load the B flap knuckle nuts", "Insert the B flap knuckle pivot pin"]),
  hingeCameraFixture('v2_knuckle_c_wall', 'LEFT', hingeParts('Knuckle_Unit_Wall_C', 'c', 'clips'),
    [{"dir": "base:+z"}, {"dir": [0.70711, 0.70711, 0], "distance": 21.2}, {"dir": [0.70711, 0, 0.70711], "distance": 21.2}, {"dir": "base:+z"}], "Heat-set the C wall knuckle", ["Load the C wall knuckle nuts", "Fit the C wall knuckle latch pins"]),
  hingeCameraFixture('v2_knuckle_c_flap', 'FRONT', hingeParts('Knuckle_Unit_Flap_C', 'c', null),
    [{"dir": "base:+z"}, {"dir": [0.70711, 0.70711, 0], "distance": 21.2}, {"dir": [0, 0.70711, -0.70711], "distance": 21.2}], "Heat-set the C flap knuckle", ["Load the C flap knuckle nuts"]),
];

for (const [name, ids, view, siblingZoom] of [
  ['B flap', ['v2_knuckle_b_flap'], 'GROUND(FRONT):FRONT+LEFT+TOP tip-up', false],
  ['B flap with a sibling zoom', ['v2_knuckle_b_flap'], 'GROUND(FRONT):FRONT+LEFT+TOP tip-up', true],
  ['C wall', ['v2_knuckle_c_wall', 'v2_knuckle_c_flap'], 'GROUND(RIGHT):FRONT+RIGHT+BOTTOM tip-down', false],
] as const) test(`${name}: a later-head camera keeps every unedited native row and segment`, async () => {
  scenario(`local-head-${name}`);
  const fixtures = hingeCameras.filter(f => (ids as readonly string[]).includes(f.join.id));
  const staged = await write({ op: 'batch', ops: fixtures.flatMap(f => [
    { op: 'add', join: f.join },
    { op: 'set-text', id: f.join.id, title: f.title, heads: f.heads },
    { op: 'set-teaching', id: f.join.id, teaching: f.teaching },
  ]) });
  assert.equal(staged.ok, true, why(staged));
  await install('Prepare the printed parts', ...ids);
  const compile = async (): Promise<CameraDoc> => {
    const result: Json = await handle({ op: 'compile', dataset: 'enclosure' });
    assert.equal(result.ok, true, why(result));
    return JSON.parse(fs.readFileSync(String(result.sequence), 'utf8')) as CameraDoc;
  };
  const sibling = siblingZoom ? { 2: { zoom: 0.8, reason: 'Keep the separately authored pivot pin zoom' } } : {};
  if (siblingZoom) {
    const prior = await write({ op: 'set-camera', id: ids[0], camera: { heads: sibling } });
    assert.equal(prior.ok, true, why(prior));
  }
  if (name === 'C wall') {
    const prior = await write({ op: 'set-camera', id: 'v2_knuckle_c_flap', camera: { heads: { 1: {
      zoom: 0.8, reason: 'Keep the separately authored flap nut zoom',
    } } } });
    assert.equal(prior.ok, true, why(prior));
  }
  const before = await compile();
  const { resolveStepFocus, resolveStepViewDetails } = await import('../../server/sequence/view-link.ts');
  const fixture = must(fixtures[0], 'hinge fixture'), id = ids[0], key = `js_${id}_b2`;
  const focus = must(fixture.join.inputs, 'hinge inputs').slice(1, 3).map(input => ({ part: must(input.part, 'nut selector') }));
  for (const camera of [{ view, zoom: 1, focus }, { focus }, { zoom: 0.65 }, { view }]) {
    const changed = await write({ op: 'set-camera', id, camera: { heads: { ...sibling, 1: {
      ...camera, reason: 'Show both nut entry mouths without changing the other hinge operations',
    } } } });
    assert.equal(changed.ok, true, why(changed));
    const after = await compile();
    const row = must(after.seq.steps.find(s => s.key === key), 'the nut head is displayed');
    if ('view' in camera) {
      const shownView = must(row.views?.['0'], 'the nut view');
      assert.deepEqual(shownView.r, g.gizmoView(view));
      if (typeof camera.zoom === 'number') assert.equal(shownView.z, camera.zoom, 'the authored zoom, as written');
    } else if ('zoom' in camera) {
      // A zoom without a view: the direction carried on, at its own zoom.
      const carried = resolveStepViewDetails(after.seq.steps, after.seq.steps.indexOf(row) - 1, '0')?.view as { r: number[] } | undefined;
      assert.deepEqual([row.views?.['0']?.r, row.views?.['0']?.z], [carried?.r, camera.zoom]);
    } else assert.equal(row.views, undefined, 'a head camera without a view or zoom carries on the camera before it');
    if ('focus' in camera) assert.deepEqual(new Set(row.focus), new Set(focus.flatMap(r => must(r.part.occ, 'nut occurrences').map(occ => `occ|${occ}`))));
    for (const prior of before.seq.steps) {
      const next = must(after.seq.steps.find(s => s.key === prior.key), 'retained row');
      if (prior.key === key) {
        const { views: _a, focus: _b, ...kept } = prior;
        const { views: _c, focus: _d, ...current } = next;
        assert.deepEqual(current, kept, `${name}: only the requested camera fields change`);
      } else {
        // A row writing a zoom without a view plays it from the direction it carries on: only that direction may change.
        const { views: was, ...kept } = prior, { views: now, ...current } = next;
        assert.deepEqual(current, kept, `${name}: protected row ${prior.key}`);
        if (JSON.stringify(now) !== JSON.stringify(was)) {
          const carried = resolveStepViewDetails(after.seq.steps, after.seq.steps.indexOf(next) - 1, '0')?.view as { r: number[] } | undefined;
          assert.deepEqual([now?.['0']?.r, now?.['0']?.z], [carried?.r, was?.['0']?.z], `${name}: ${prior.key} keeps its zoom, from the direction it carries on`);
        }
      }
    }
    for (const [stage, timeline] of Object.entries(before.seq.stageTimelines)) {
      // Only the aims change: the head's own, and those of the steps after it in its stage that carry it on.
      const expected = structuredClone(timeline);
      for (const segment of expected.segments) segment.focusEffective = resolveStepFocus(after.seq.steps, after.seq.steps.findIndex(s => s.key === segment.stepKey));
      assert.deepEqual(after.seq.stageTimelines[stage], expected, `${name}: physical payload and the effective aims`);
    }
  }
});

test('a later-head camera still belongs to all its continuous physical legs', async () => {
  scenario('local-head-chain');
  const fixture = structuredClone(must(hingeCameras[0], 'hinge fixture'));
  const inputs = must(fixture.join.inputs, 'hinge inputs');
  must(inputs[1], 'first nut').how = { kind: 'path', via: [[0, 30, 30], [0, 15, 15]] };
  must(inputs[2], 'second nut').how = { kind: 'path', via: [[-30, 30, 0], [-15, 15, 0]] };
  const view = 'GROUND(FRONT):FRONT+LEFT+TOP tip-up';
  const staged = await write({ op: 'batch', ops: [
    { op: 'add', join: fixture.join },
    { op: 'set-text', id: fixture.join.id, title: fixture.title, heads: fixture.heads },
    { op: 'set-teaching', id: fixture.join.id, teaching: fixture.teaching },
    { op: 'set-camera', id: fixture.join.id, camera: { heads: { 1: { view, reason: 'Show both legs into the nut pockets' } } } },
  ] });
  assert.equal(staged.ok, true, why(staged));
  await install('Prepare the printed parts', fixture.join.id);
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure' });
  assert.equal(compiled.ok, true, why(compiled));
  const steps = (JSON.parse(fs.readFileSync(String(compiled.sequence), 'utf8')) as CameraDoc).seq.steps;
  const { resolveStepViewDetails } = await import('../../server/sequence/view-link.ts');
  const followers = steps.map((s, i) => ({ s, i })).filter(({ s }) => s.continues);
  assert.ok(followers.length, 'the nut paths have continuous legs');
  for (const { i } of followers) {
    // A leg keeps its head's view: it writes no camera of its own.
    const resolved = resolveStepViewDetails(steps, i, '0')?.view as { r: number[] };
    assert.deepEqual(resolved.r, g.gizmoView(view));
  }
});

test('each head of a linked join links to the source join head of the same order', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const head = (key: string, join: string, camera?: Json): Entry => ({ step: { key, stageId: 'bench' }, join: { id: join }, follower: false, camera, face: undefined });
  const view = { view: 'FRONT+RIGHT+TOP', zoom: 1 }, link = { orientationLink: { join: 'a', transform: 'identity' } };
  const entries = [head('js_a', 'a', view), head('js_a_b2', 'a', view), head('js_c', 'c', link), head('js_c_b2', 'c', link), head('js_c_b3', 'c', link)];
  assert.deepEqual(applyStepViews(entries as never), []);
  assert.deepEqual(entries.slice(2).map(e => (e.step.orientationLink as { stepKey?: string } | undefined)?.stepKey), ['js_a', 'js_a_b2', undefined], 'the third head has no counterpart: the source has two');
  const third = must(entries[4], 'third head').step;
  assert.deepEqual((third.views as Record<string, { r: number[] }>)['0']?.r, g.gizmoView('FRONT+RIGHT+TOP'), 'it keeps the first source head direction as a view of its own');
});

test('a join linked across chapters pairs its heads with the source heads of the same order', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  // The rear right motor plate mirrors the rear left one, each corner its own chapter.
  const head = (key: string, join: string, stageId: string, camera?: Json): Entry => ({ step: { key, stageId }, join: { id: join }, follower: false, camera, face: undefined });
  const view = { view: 'FRONT+RIGHT+TOP', zoom: 1 }, link = { orientationLink: { join: 'rl', transform: 'mirror-yz' } };
  const entries = [head('js_rl', 'rl', 'left', view), head('js_rl_b2', 'rl', 'left', view), head('js_rl_b3', 'rl', 'left', view),
    head('js_rr', 'rr', 'right', link), head('js_rr_b2', 'rr', 'right', link), head('js_rr_b3', 'rr', 'right', link)];
  assert.deepEqual(applyStepViews(entries as never), []);
  assert.deepEqual(entries.slice(3).map(e => (e.step.orientationLink as { stepKey?: string } | undefined)?.stepKey), ['js_rl', 'js_rl_b2', 'js_rl_b3']);
});
