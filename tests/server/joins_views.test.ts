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
import type { BuildPage } from '../../core/guide.ts';
import { presentationProblems, rowLooks, type ViewRow } from '../../server/joins/views.ts';
import { openGuide } from './opened_guide.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-views-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { compiledGuide, fixtureHandle: handle } = await import('./joins_fixture.ts');
const g = await import('../../core/gizmo-views.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as unknown as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer;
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
/** Compiles the guide and opens it as a reader of every part does. */
async function compile(): Promise<{ compiled: Json; pages: readonly BuildPage[]; page: (join: string) => BuildPage }> {
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure', sizes: false });
  assert.equal(compiled.ok, true, why(compiled));
  const { pages } = openGuide(await compiledGuide());
  return { compiled, pages, page: join => must(pages.find(page => page.id.startsWith(`js_${join}`)), join) };
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('camera-data is a read operation and refuses a missing join', async () => {
  const result = await handle({ op: 'camera-data', dataset: 'enclosure', id: 'missing' }) as Json;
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

const row = (id: string, camera?: Json, face?: string, more: Partial<ViewRow> = {}): ViewRow => ({ id, stage: 'bench', label: 'Prepare', join: { id, chapter: 'Prepare' }, follower: false, camera: camera, face: face as GizmoFace | undefined, ...more });
const link = (join: string, transform = 'identity'): Json => ({ orientationLink: { join, transform } });

test('a linked view is the view of its source, and links in a circle are refused', () => {
  const source = row('source', { view: 'FRONT+RIGHT+TOP', zoom: .8 }), { looks, problems } = rowLooks([source, row('exact', { ...link('source'), focus: null }), row('mirror', link('source', 'mirror-yz'))]);
  assert.deepEqual(problems, []);
  assert.deepEqual(looks.map(({ view }) => [g.gizmoViewName(must(view, 'a view')), view?.z]), [['FRONT+RIGHT+TOP', .8], ['FRONT+RIGHT+TOP', .8], ['FRONT+LEFT+TOP', .8]]);
  assert.ok(rowLooks([row('source', link('exact')), row('exact', link('source'))]).problems.some(p => p.code === 'CAMERA_LINK_INVALID'));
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

test('a cover has its own view and leaves the view of its step alone', async () => {
  scenario('cover');
  await add(corners('prep_rear', '*_Back'), { view: 'FRONT+TOP', cover: { view: 'BACK+TOP', focus: [] } });
  await install('Prepare', 'prep_rear');
  const { pages } = await compile(), cover = must(pages.find(page => page.page.tile), 'the stage picture');
  assert.deepEqual([cover.view(true)?.r, cover.view()?.r], [g.gizmoView('BACK+TOP'), g.gizmoView('FRONT+TOP')]);
  assert.deepEqual([cover.focus(true), cover.focus()], [null, null], 'its empty focus looks at everything');
});

test('chapter cover must be admitted everywhere its chapter is served', () => {
  const { problems } = rowLooks([row('all'), row('fl_only')], 'HOME', { chapters: { Prepare: { cover: 'fl_only' } }, admission: [{ key: 'all', samples: ['FL', 'FI'] }, { key: 'fl_only', samples: ['FL'] }] });
  assert.deepEqual(problems.map(p => [p.code, p.sample]), [['COVER_NOT_ADMITTED', 'FI']]);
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
  // Both links are broken (each names the other): the guide compiles, and each step has a view all the same.
  const { pages } = await compile();
  assert.equal(pages.filter(page => page.page.tile).length, 1);
  assert.ok(pages.every(page => page.view()));
});

test('a zoom alone keeps the direction, and a mirrored link keeps its work standing on the other side', () => {
  const face = SIDE_GROUND === 'LEFT' ? 'RIGHT' : 'LEFT', zoom = row('zoom', { zoom: .7 }, face);
  const { looks: [source, paired, zoomed], problems } = rowLooks([row('source', { view: SIDE }, SIDE_GROUND), row('paired', link('source', 'mirror-yz'), face), zoom]);
  assert.deepEqual(problems, []);
  assert.deepEqual(source?.view, { r: g.gizmoView(SIDE) });
  assert.ok(g.viewLevel(paired?.view as never, face).level);
  assert.deepEqual(zoomed?.view, { ...paired?.view, z: .7 });
  // A link whose mirrored ground is not the face the unit rests on plays its view all the same, with a warning.
  assert.deepEqual(rowLooks([row('source', { view: SIDE }, SIDE_GROUND), row('paired', link('source', 'mirror-yz'), SIDE_GROUND)]).problems.map(p => [p.code, !!p.warning]), [['VIEW_NOT_LEVEL', false]]);
});

test('side-ground corner views validate and keep the work standing, on the step that carries them on too', async () => {
  const { normalizeCameraView } = await import('../../server/joins/views.ts');
  for (const face of ['BACK', 'FRONT', 'RIGHT', 'LEFT'] as const) {
    const cell = must(g.GIZMO_CELLS.find(c => c.faces.length === 3 && c.dir.reduce((s, v, i) => s + v * (g.groundUp(face)[i] ?? 0), 0) > 0), face);
    const problems: never[] = [], camera = normalizeCameraView({ view: `GROUND(${face}):${cell.name}` }, 'prep', problems);
    const { looks, problems: found } = rowLooks([row('prep', camera, face), row('continue', undefined, face)]);
    assert.deepEqual([problems, found], [[], []], face);
    assert.ok(g.viewLevel(looks[0]?.view as never, face).level);
    assert.deepEqual(looks[1]?.view, looks[0]?.view);
  }
});

test('a view from below the bench is a finding, also when it leans', () => {
  const view = must(g.GIZMO_CELLS.find(c => c.faces.length === 2 && c.name.includes('BOTTOM')), 'a view from below').name;
  assert.deepEqual([view, 'GROUND(LEFT):FRONT+BOTTOM'].map(own => rowLooks([row('fit', { view: own }, 'BOTTOM')]).problems.map(p => [p.code, !!p.warning])), [[['VIEW_BELOW_BENCH', false]], [['VIEW_NOT_LEVEL', false], ['VIEW_BELOW_BENCH', false]]]);
  // A step that gets the home view is judged by it.
  const top = 'GROUND(TOP):FRONT+BOTTOM', found = (...rows: ReturnType<typeof row>[]): string[] => rowLooks(rows).problems.map(p => `${p.code} ${p.join}`);
  assert.deepEqual(found(row('home', undefined, 'TOP')), ['VIEW_NOT_LEVEL home', 'VIEW_BELOW_BENCH home']);
  // A view carried on is judged again where the work is laid on another face, on a step that only comes closer or goes on from the one before too.
  const one = row('one', { view: top }, 'TOP'), turned = ['VIEW_NOT_LEVEL two', 'VIEW_BELOW_BENCH two'];
  assert.deepEqual(found(one, row('two', undefined, 'TOP'), row('three', { zoom: 2 }, 'TOP')), []);
  for (const next of [row('two', undefined, 'BOTTOM'), row('two', { zoom: 2 }, 'BOTTOM'), { ...row('two', undefined, 'BOTTOM'), follower: true }]) assert.deepEqual(found(one, next, row('three', undefined, 'BOTTOM')), turned);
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
  const graph = (await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph;
  assert.deepEqual(graph.presentation.steps?.['prep_rear']?.camera, { view: SIDE, zoom: 1.2, reason: 'The view this test fixes' });
  assert.deepEqual(graph.joins.find(j => j.id === 'prep_rear')?.rests, { face: SIDE_GROUND, reason: 'the corners lie on their side for the inserts' });
  // A projection is orthographic or perspective, and an approval says what was said and when.
  for (const flat of [{ projection: 'isometric' }, { projection: 'orthographic', approved: { said: 'Show the gap flat' } }, { projection: 'orthographic', approved: { said: ' ', on: '2026-12-31' } }, { approved: { said: 'Show the gap flat', on: '2026-12-31' } }]) {
    assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason: 'The view this test fixes', view: SIDE, ...flat } })), ['BAD_SHAPE'], JSON.stringify(flat));
  }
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
  const { compiled, page } = await compile();
  assert.ok((foundCodes(compiled)['VIEW_NOT_GIZMO'] ?? 0) >= 1, JSON.stringify(foundCodes(compiled)));
  assert.deepEqual(page('prep_rear').view()?.r, free, 'played as written');
  // Other writes go on around it: the free turn stays where it stood, as its finding, until its author picks a view.
  const other = await write({ op: 'set-text', id: 'prep_rear', title: 'Fit the rear corner inserts' });
  assert.equal(other.ok, true, why(other));
  assert.deepEqual((await camera())?.view, { r: free });
  // Writing it again, or anywhere else, is refused like any free turn.
  assert.deepEqual(codes(await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: { r: free } } })), ['VIEW_NOT_GIZMO']);
  const fixed = await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: nearest[0] } });
  assert.equal(fixed.ok, true, why(fixed));
});

test('a report names a leaning view, a view the gizmo does not make and a broken continuation once each', async () => {
  const dir = scenario('named-once');
  await add(corners('prep_rear', '*_Back'));
  await install('Prepare', 'prep_rear');
  const file = path.join(dir, 'enclosure', 'graph.json'), stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Graph, reason = 'The view this test fixes';
  // Written by hand: a write refuses the last two.
  stored.presentation.steps = { prep_rear: { camera: { view: SIDE, cover: { view: 'BACK+TOP' }, heads: { 1: { view: 'BACK@R90', reason } }, reason } }, fit_prep_rear: { continues: 'nowhere', camera: { view: 'FRONT twist', reason } } };
  fs.writeFileSync(file, JSON.stringify(stored, null, 2) + '\n');
  const report = await handle({ op: 'compile', dataset: 'enclosure', sizes: false, write: false, arrivals: false, report: 'full' }), told = [report['findings'], report['warnings']].flat() as { code: string; join?: string; message: string }[], onHead = (p: { message: string }): boolean => p.message.startsWith('camera.heads.1.view');
  assert.equal(told.filter(p => p.code === 'VIEW_NOT_LEVEL' && onHead(p)).length, 1, 'a later head that leans as much is a view of its own');
  for (const [code, join] of [['VIEW_NOT_LEVEL', 'prep_rear'], ['VIEW_NOT_GIZMO', 'fit_prep_rear'], ['NARRATION_CONTINUATION_INVALID', 'fit_prep_rear']]) assert.equal(told.filter(p => p.code === code && p.join === join && !onHead(p)).length, 1, `${code}: ${JSON.stringify(told)}`);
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
  const { compiled } = await compile();
  assert.equal(foundCodes(compiled)['COVER_NOT_SQUARE'], 1, JSON.stringify(foundCodes(compiled)));
  assert.equal((await write({ op: 'set-camera', id: 'prep_rear', camera: { reason, view: 'FRONT+RIGHT+TOP', cover: { view: 'FRONT+TOP' } } })).ok, true);
  const { compiled: square } = await compile();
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
  await add({ id: 'top', chapter: 'Assemble', base: { part: { name: '*_lid_sheet' } }, inputs: [{ result: 'prep_top', how: { kind: 'place', dir: '+z', distance: 100 } }] }, { view: 'FRONT+RIGHT spin-left', zoom: 1.3 });
  await add({ id: 'fit_rear', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await add({ id: 'fit_top', chapter: 'Fit', base: { result: 'fit_rear' }, inputs: [{ result: 'top', how: { kind: 'place', dir: '+z', distance: 60 } }] });
  const { pages, page } = await compile();
  const { boundaryDataHits } = await import('../../scripts/check_repository.ts');
  assert.deepEqual(boundaryDataHits('variants/_sequence/enclosure.json', JSON.stringify(await compiledGuide())), [], 'no authoring note in the compiled guide');
  // The gizmo's own quaternion and the face the unit rests on. Other work after it carries that camera on.
  assert.deepEqual([page('prep_rear').view(), page('prep_rear').page.rests, page('prep_rear').page.keyed], [{ r: g.gizmoView(SIDE) }, SIDE_GROUND, true]);
  assert.deepEqual([page('prep_top').view(), page('prep_top').page.keyed], [page('prep_rear').view(), undefined]);
  // A chapter that starts without a camera opens from the home view. An authored change is written as is.
  assert.deepEqual(page('rear').view(), { r: g.gizmoView('HOME') });
  assert.deepEqual(page('top').view(), { r: g.gizmoView('FRONT+RIGHT spin-left'), z: 1.3 });
  for (const own of pages) assert.ok(g.gizmoViewName(must(own.view(), own.id)), `${own.id}: a gizmo view`);
  // A stored camera holding a free quaternion is a finding of the compile.
  const file = path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'graph.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { presentation: { steps: { top: { camera: { reason: 'The view this test fixes', view: unknown } } } } };
  stored.presentation.steps.top.camera.view = [0.2706, 0.6533, 0.6533, 0.2706];
  fs.writeFileSync(file, JSON.stringify(stored));
  const { compiled: found } = await compile();
  assert.ok((foundCodes(found)['VIEW_NOT_GIZMO'] ?? 0) > 0, why(found));
});

test('an orthographic view plays only on the step it was approved for and its copies, however the next steps take their camera', async () => {
  scenario('flat');
  const flat = { view: SIDE, projection: 'orthographic' }, approved = { said: 'Show this gap flat', on: '2026-12-31' };
  await add(corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }), { ...flat, approved });
  await add(corners('prep_top', '*_Lid'));
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] }, link('prep_rear'));
  await add({ id: 'top', chapter: 'Assemble', base: { part: { name: '*_lid_sheet' } }, inputs: [{ result: 'prep_top', how: { kind: 'place', dir: '+z', distance: 100 } }] }, { ...flat, view: 'FRONT+RIGHT' });
  assert.deepEqual(codes(await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { ...flat, approved, reason: 'Every step flat' } } } } })), ['BAD_SHAPE'], 'a stage cannot be flat');
  const { pages } = await compile(), report = await handle({ op: 'compile', dataset: 'enclosure', sizes: false, write: false, report: 'full' }), told = (report['warnings'] as Json[]).filter(({ code }) => code === 'ORTHOGRAPHIC_NOT_APPROVED');
  assert.deepEqual(new Set(pages.filter(page => page.view()?.projection).map(({ id }) => id.replace(/_copies$/, ''))), new Set(['js_prep_rear']), 'not where it is carried on, linked or only asked for');
  assert.deepEqual(told.map(({ join }): unknown => join), ['top']);
  assert.deepEqual(pages.filter(page => page.view(true)?.projection).map(({ id }) => id), [], 'a stage picture is never flat');
  const stored = structuredClone((await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph);
  Object.assign(must(stored.presentation.steps?.['prep_rear']?.camera, 'its camera'), { approved: {} });
  stored.presentation.chapters = { Assemble: { camera: { projection: 'orthographic' } } };
  assert.deepEqual(presentationProblems(stored).filter(({ code }) => code === 'ORTHOGRAPHIC_NOT_APPROVED').map(({ join }) => join), ['prep_rear', 'top', undefined], 'a file with an empty approval, or a flat stage');
});

test('a step approved flat is flat from the view its stage gives it', async () => {
  scenario('flat-stage-view');
  await add(corners('prep_rear', '*_Back'), { projection: 'orthographic', approved: { said: 'Show this gap flat', on: '2026-12-31' } });
  await write({ op: 'set-presentation', presentation: { chapters: { Prepare: { camera: { view: 'FRONT', reason: 'Every corner from the front' } } } } });
  assert.deepEqual((await compile()).page('prep_rear').view(), { r: g.gizmoView('FRONT'), projection: 'orthographic' });
});

test('a chapter opening on a side face without an authored camera opens from the home view', async () => {
  scenario('tool-on-a-side');
  await add(corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }));
  await install('Prepare', 'prep_rear');
  const { page } = await compile();
  assert.deepEqual([page('prep_rear').view(), page('prep_rear').page.rests], [{ r: g.gizmoView('HOME') }, SIDE_GROUND]);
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
  const { page } = await compile();
  assert.deepEqual(page('prep_rear').view(), { r: g.gizmoView('HOME'), z: 0.65 }, 'a zoom without a view plays from home at its own zoom');
  assert.deepEqual(page('rear').view(), { r: g.gizmoView('FRONT'), z: 0.65 });
});

test('set-narration writes a join\'s journey phase and continuation, and refuses what is not one', async () => {
  scenario('narration');
  await add(corners('prep_rear', '*_Back'));
  await add(corners('prep_top', '*_Lid'));
  await install('Prepare', 'prep_rear', 'prep_top');
  for (const op of [{ id: 'prep_rear', phase: 'Prepare' }, { id: 'prep_top', phase: 'Prepare', continues: 'prep_rear' }]) { const written = await write({ op: 'set-narration', ...op }); assert.equal(written.ok, true, why(written)); }
  const graph = (await handle({ op: 'graph', dataset: 'enclosure' }) as unknown as { graph: Graph }).graph;
  assert.equal(graph.presentation.steps?.['prep_top']?.phase, 'Prepare');
  assert.equal(graph.presentation.steps?.['prep_top']?.continues, 'prep_rear');
  const { page } = await compile(), top = page('prep_top');
  assert.deepEqual([top.stage.phase, top.follows, top.page.keyed, top.view()], ['Prepare', true, undefined, page('prep_rear').view()], 'a continued step takes its head\'s camera');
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
  const { page } = await compile();
  assert.deepEqual(['prep_rear', 'prep_top'].map(join => page(join).view()), [{ r: g.gizmoView('BACK@R90') }, { r: g.gizmoView('BACK@R90') }]);
});

test('a chapter camera overriding the camera tool says why, as a step\'s does', async () => {
  scenario('chapter-reason');
  await add(corners('prep_rear', '*_Back'));
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await install('Assemble', 'rear');
  const unreasoned = await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { view: 'FRONT', zoom: 0.65 } } } } });
  const compiled: Json = unreasoned.ok ? await handle({ op: 'compile', dataset: 'enclosure', sizes: false }) : unreasoned;
  assert.equal(compiled.ok, false);
  assert.ok(codes(compiled).includes('CAMERA_REASON_MISSING'), why(compiled));
  const reasoned = await write({ op: 'set-presentation', presentation: { chapters: { Assemble: { camera: { view: 'FRONT', zoom: 0.65, reason: 'One authored view for this chapter' } } } } });
  assert.equal(reasoned.ok, true, why(reasoned));
  await compile();
});

test('an authored zoom plays as written: nothing pulls it back, a camera inside a part stays a finding', async () => {
  scenario('protected-zoom');
  // A zoom so close the camera stands inside the corners: it plays as written.
  const written = await write({ op: 'batch', ops: [{ op: 'add', join: corners('prep_rear', '*_Back', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }) }, { op: 'set-camera', id: 'prep_rear', camera: { view: SIDE, zoom: 40, protected: 'Keep this deliberate framing' } }] });
  assert.equal(written.ok, true, why(written));
  await install('Fit', 'prep_rear');
  const { compiled, page } = await compile();
  assert.equal(page('prep_rear').view()?.z, 40);
  assert.equal(foundCodes(compiled)['CAMERA_INSIDE_PART'], 1, JSON.stringify(foundCodes(compiled)));
});

test('a cover authoring a zoom alone keeps it, from the direction playback finally takes', async () => {
  for (const [name, rests] of [['side', { rests: { face: SIDE_GROUND, reason: 'the corners lie on their side' } }], ['floor', {}]] as const) {
    scenario(`cover-zoom-${name}`);
    await add(corners('prep_rear', '*_Back', rests), { view: 'rests' in rests ? SIDE : 'FRONT+RIGHT+TOP', cover: { zoom: 0.65 } });
    await install('Prepare', 'prep_rear');
    const cover = (await compile()).page('prep_rear');
    assert.equal(cover.page.tile, true, name);
    assert.deepEqual(cover.view(true), { r: cover.view()?.r, z: 0.65 }, `${name}: at its own zoom, from the direction playback takes`);
  }
});
// Independent displayed heads on the enclosure fixture's hinge occurrences and insertion routes.
interface HingeCameraFixture { join: Join; title: string; heads: string[]; teaching: Teaching }
function hingeCameraFixture(id: string, face: GizmoFace, parts: string[][], directions: Omit<How, 'kind'>[], title: string, heads: string[]): HingeCameraFixture {
  return {
    join: { id, verb: 'join', chapter: 'Prepare the printed parts', base: { part: { occ: must(parts[0], 'hinge bases') } },
      inputs: parts.slice(1).map((occ, i) => ({ part: { occ }, how: { kind: 'place' as const, ...directions[i], distance: 20 } })),
      rests: { face, reason: 'Support the hinge on its backing while fitting its hardware' } },
    title, heads, teaching: { batches: parts.length === 5 ? [[0], [1, 2], [3]] : [[0], [1, 2]] },
  };
}
/** One list per part of a hinge assembly, the occurrence of it in every build: the hinge, its insert, its two nuts and its pin or clips. */
const { loadProject } = await import('../../server/joins/project.ts');
const fixture = await loadProject('enclosure'), fixtureParts = [...fixture.occ.values()].filter(({ occId }) => fixture.samples.some(sample => sample.occIds.has(occId)));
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
] as const) test(`${name}: a later-head camera changes only where the camera stands`, async () => {
  scenario(`local-head-${name}`);
  const fixtures = hingeCameras.filter(f => (ids as readonly string[]).includes(f.join.id));
  const staged = await write({ op: 'batch', ops: fixtures.flatMap(f => [
    { op: 'add', join: f.join },
    { op: 'set-text', id: f.join.id, title: f.title, heads: f.heads },
    { op: 'set-teaching', id: f.join.id, teaching: f.teaching },
  ]) });
  assert.equal(staged.ok, true, why(staged));
  await install('Prepare the printed parts', ...ids);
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
  const before = (await compile()).pages, fixture = must(fixtures[0], 'hinge fixture'), id = ids[0], key = `js_${id}_b2`;
  const focus = must(fixture.join.inputs, 'hinge inputs').slice(1, 3).map(input => ({ part: must(input.part, 'nut selector') })), nuts = new Set(focus.flatMap(r => must(r.part.occ, 'nuts').map(occ => `occ|${occ}`)));
  // Everything a page says but where the camera stands: the aim and the direction may carry on into the pages after it.
  const rest = ({ page }: BuildPage): unknown => { const { view: _view, focus: _own, keyed: _keyed, cover: _cover, ...kept } = page; return kept; };
  for (const camera of [{ view, zoom: 1, focus }, { focus }, { zoom: 0.65 }, { view }]) {
    const changed = await write({ op: 'set-camera', id, camera: { heads: { ...sibling, 1: { ...camera, reason: 'Show both nut entry mouths without changing the other hinge operations' } } } });
    assert.equal(changed.ok, true, why(changed));
    const { pages } = await compile(), at = pages.findIndex(page => page.id === key), nut = must(pages[at], 'the nut head is displayed'), carried = must(pages[at - 1], 'the page before it').view();
    assert.deepEqual(nut.view(), { r: 'view' in camera ? g.gizmoView(view) : carried?.r, ...('zoom' in camera && camera.zoom !== 1 ? { z: camera.zoom } : {}) });
    if ('focus' in camera) assert.deepEqual(nut.focus(), nuts);
    assert.deepEqual(pages.map(rest), before.map(rest), 'nothing else on any page changes');
    assert.deepEqual(pages.slice(0, at).map(page => page.view()), before.slice(0, at).map(page => page.view()), 'the pages before it keep their camera');
    for (const [i, page] of pages.entries()) if (i > at && (before[i]?.view()?.z ?? 1) !== 1) assert.equal(page.view()?.z, before[i]?.view()?.z, `${page.id} keeps the zoom written for it`);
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
  const legs = (await compile()).pages.filter(page => page.follows);
  assert.ok(legs.length, 'the nut paths have continuous legs');
  for (const leg of legs) assert.deepEqual(leg.view()?.r, g.gizmoView(view));
});

// The rear right motor plate may mirror the rear left one, each corner its own chapter.
for (const stage of ['left', 'right']) test(`each head of a linked join takes the view of the source head of the same order${stage === 'left' ? '' : ', across chapters too'}`, () => {
  const views = ['FRONT+RIGHT+TOP', 'BACK+RIGHT+TOP'] as const, head = (id: string, join: string, own: string, camera: Json): ViewRow => row(id, camera, undefined, { join: { id: join }, stage: own });
  const { looks, problems } = rowLooks([...views.map((view, i) => head(`a_b${i + 1}`, 'a', 'left', { view })), ...[1, 2, 3].map(i => head(`c_b${i}`, 'c', stage, link('a')))]);
  assert.deepEqual(problems, []);
  assert.deepEqual(looks.slice(2).map(look => [look.from.direction.step, look.view?.r]), [['a_b1', g.gizmoView(views[0])], ['a_b2', g.gizmoView(views[1])], ['a_b1', g.gizmoView(views[0])]], 'the third head has no counterpart: it takes the first');
});
