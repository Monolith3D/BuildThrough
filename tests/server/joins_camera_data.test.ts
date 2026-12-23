// camera-data (camera_data.ts): the frame data the author picks each step's camera from. On a synthetic camera rig and
// mesh library, configurations whose numbers all agree share one group and the measures read what the view shows; on
// the enclosure fixture, every played step answers every cell of its ground with nothing ranked or picked.
//
// Run from the repository root (after the browser build): node tests/server/joins_camera_data.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cameraCells, cameraSources, frameShare, groupConfigs, loadsLike, readCameraData } from '../../server/joins/camera_data.ts';
import type { CameraSources, DataRig, WrittenCameras } from '../../server/joins/camera_data.ts';
import type { ViewJoinFacts } from '../../server/joins/rest_lint.ts';
import type { Graph, Join, Problem } from '../../server/joins/model.ts';
import type { CameraStop, MeshPlacements, Quat, Vec3 } from '../../server/frames/camera_path.ts';
import type { Mesh } from '../../server/joins/mesh_library.ts';
import { gizmoView } from '../../core/gizmo-views.ts';
import { must } from '../../server/checked.ts';

// A scratch store for the fixture test, never the machine's stores or revision marks.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-camera-data-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
test.after(async () => {
  const { closeRender } = await import('../../server/joins/render.ts');
  await closeRender();
  fs.rmSync(root, { recursive: true, force: true });
});
const visibility = await import('../../server/frames/mesh_visibility.ts');
const scorer = await import('../../server/frames/propose_cameras.ts');
const view = (name: string): Quat => { const q = must(gizmoView(name), name); return [q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1]; };
const worldOf = ([ax, ay, az, aw]: Quat): Quat => { const [bx, by, bz, bw] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]; };

/** A closed box as twelve triangles. */
function boxMesh(lo: Vec3, hi: Vec3): Mesh {
  const p = (k: number): number[] => [k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]];
  const faces: [number, number, number, number][] = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return { tris: Float64Array.from(faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap(p))), min: lo, max: hi };
}
const SIZES: Record<string, [Vec3, Vec3]> = { plate: [[-50, -30, 0], [50, 30, 4]], insert: [[-2, -2, 0], [2, 2, 4]], cover: [[-30, -30, 0], [30, 30, 1]] };
const library = (geom: string): Mesh | null => { const s = SIZES[geom]; return s ? boxMesh(s[0], s[1]) : null; };
const translate = ([x, y, z]: Vec3): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const placed = (geom: string, at: Vec3): MeshPlacements => {
  const [lo, hi] = must(SIZES[geom], geom);
  const box: [Vec3, Vec3] = [[lo[0] + at[0], lo[1] + at[1], lo[2] + at[2]], [hi[0] + at[0], hi[1] + at[1], hi[2] + at[2]]];
  const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map(k => [box[k & 1 ? 1 : 0][0], box[k & 2 ? 1 : 0][1], box[k & 4 ? 1 : 0][2]]);
  return { box, meshes: [{ geomId: geom, matrix: translate(at), inverse: translate([-at[0], -at[1], -at[2]]) }], solids: [corners] };
};

/**
 * Two steps on a desk, each driving an insert straight down into a plate: js_a at x = -200 and js_b, its sibling, at
 * x = +200. Configuration C also holds a cover 60 mm over js_a's plate, between the eye above and the insert's start.
 */
interface Spec { key: string; x: number; view: string; zoom: number }
const SPECS: Spec[] = [{ key: 'js_a', x: -200, view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', zoom: 1 }, { key: 'js_b', x: 200, view: 'GROUND(BOTTOM):FRONT+LEFT+TOP', zoom: 1.25 }];
function rig(): DataRig {
  const parts = (code: string, i: number, t: number): Map<string, MeshPlacements> => {
    const s = must(SPECS[i], 'step'), suffix = s.key.slice(3);
    return new Map([
      [`occ|plate_${suffix}`, placed('plate', [s.x, 0, 0])],
      [`occ|insert_${suffix}`, placed('insert', [s.x, 0, t < 1 ? 40 : 4])],
      ...(code === 'C' && i === 0 ? [['occ|cover', placed('cover', [s.x, 0, 60])] as [string, MeshPlacements]] : []),
    ]);
  };
  const stop = (code: string, i: number, override?: { view?: unknown }): CameraStop => {
    const s = must(SPECS[i], 'step'), own = override?.view as { r: Quat; z: number } | undefined;
    const r = own?.r ?? view(s.view), z = own?.z ?? s.zoom, d = scorer.viewDirection(r), distance = 400 / z, target: Vec3 = [s.x, 0, 10];
    return { index: i, key: s.key, title: s.key, stageId: 'st', arrival: 'bridge', bridgeMs: 500, world: worldOf(r), view: { r, z, f: false }, target,
      eye: [target[0] + d[0] * distance, target[1] + d[1] * distance, target[2] + d[2] * distance], distance, frameHeight: 250 / z, focus: [...parts(code, i, 1).keys()], unmeasured: [], visibleStart: [], visibleFinish: [] };
  };
  return {
    steps: () => SPECS.map(s => ({ key: s.key, title: s.key, stage: 'st', follows: false })), admits: () => true, measurable: () => true,
    neighbours: (_c, i) => ({ prev: i > 0 ? i - 1 : null, next: i + 1 < SPECS.length ? i + 1 : null }),
    scene: (code, i) => { const keys = [...parts(code, i, 1).keys()]; return { start: keys, finish: keys, moving: keys.filter(k => k.startsWith('occ|insert')) }; },
    stop, placements: (code, i, t, keys) => { const all = parts(code, i, t); return keys ? new Map([...all].filter(([k]) => keys.includes(k))) : all; },
  };
}
const facts = (over: Partial<ViewJoinFacts> = {}): ViewJoinFacts => ({ hand: false, bench: false, grounds: false, restReason: '', ...over });
const writtenOn = (i: number): CameraSources => { const step = must(SPECS[i], 'step').key; return { direction: { from: 'written', step }, zoom: { from: 'written', step }, aim: { from: 'everything', step: null } }; };
const read = (keys: string[], codes = ['A', 'B', 'C']) => readCameraData(rig(), visibility, library, {
  keys, configs: codes.map(code => ({ code, rig: code, plays: () => true })),
  joinOf: new Map([['js_a', 'a'], ['js_b', 'b']]), facts: new Map([['a', facts()], ['b', facts()]]), joins: new Map(),
  name: k => k.replace(/^occ\|/, '').replace(/_[ab]$/, ''), receiversOf: k => k.startsWith('occ|insert_') ? [`occ|plate_${k.slice(-1)}`] : [], sourcesOf: writtenOn,
});

test('configurations whose numbers all agree share one group, and one that differs stands apart', () => {
  assert.deepEqual(groupConfigs([{ code: 'A', value: { fill: 0.5 } }, { code: 'B', value: { fill: 0.5 } }, { code: 'C', value: { fill: 0.4 } }]),
    [{ configs: ['A', 'B'], fill: 0.5 }, { configs: ['C'], fill: 0.4 }]);
  const [a] = read(['js_a']);
  const step = must(a, 'js_a');
  assert.deepEqual(step.configs, ['A', 'B', 'C']);
  for (const cell of step.cells) for (const m of cell.measures) assert.ok(!(m.configs.includes('A') !== m.configs.includes('B')), `${cell.view}: A and B play alike`);
  // From straight above, the cover hides the insert where it starts in C only, and names what hides it.
  const top = must(step.cells.find(c => c.view === 'GROUND(BOTTOM):TOP'), 'the top cell');
  const plain = must(top.measures.find(m => m.configs.includes('A')), 'A'), covered = must(top.measures.find(m => m.configs.includes('C')), 'C');
  assert.deepEqual(plain.configs, ['A', 'B']);
  assert.deepEqual(plain.hidden.filter(h => h.at === 'start'), []);
  assert.deepEqual(covered.hidden.filter(h => h.at === 'start' && h.part === 'insert').map(h => ({ role: h.role, by: h.by })), [{ role: 'mover', by: ['cover'] }]);
  // Looking straight down the insert's axis from the side it enters, and square to it from the front.
  assert.deepEqual(plain.insertion, [{ part: 'insert', offAxisDeg: 0, fromEntrySide: true }]);
  const front = must(step.cells.find(c => c.view === 'GROUND(BOTTOM):FRONT')?.measures[0], 'the front cell');
  assert.deepEqual(front.insertion, [{ part: 'insert', offAxisDeg: 90, fromEntrySide: false }]);
  assert.equal(front.onYZPlane, true);
  assert.equal(must(step.cells.find(c => c.view === 'GROUND(BOTTOM):FRONT+RIGHT+TOP')?.measures[0], 'corner').onYZPlane, false);
  assert.equal(must(step.cells.find(c => c.view === 'GROUND(BOTTOM):BOTTOM')?.measures[0], 'from below').belowBench, true);
  assert.equal(top.measures[0]?.belowBench, false);
});

test('camera-data lists every cell of the ground by name plus Tier 1->Tier 2 ranked views with no blended magic cost or score', () => {
  const steps = read(['js_a', 'js_b'], ['A']);
  const [a, b] = steps;
  for (const step of [a, b].map(s => must(s, 'step'))) {
    assert.deepEqual(step.cells.map(c => c.view), cameraCells('BOTTOM').map(([name]) => name), 'every cell, in order by name, whatever it shows');
    assert.deepEqual(Object.keys(step).sort(), ['cells', 'configs', 'previous', 'ground', 'played', 'join', 'key', 'loadsLikePrevious', 'ranked', 'siblings', 'title', 'where'].sort());
    assert.ok(step.ranked.length > 0 && step.ranked.length <= 3);
  }
  const words = JSON.stringify(steps).match(/"(camera|cost|score|best|pick|reason|recommended)"/g);
  assert.equal(words, null, `no blended cost or score field: ${String(words)}`);
  // The step's own zoom is measured beside zoom 1, and the camera it plays says where each of its values comes from.
  const stepB = must(b, 'js_b');
  assert.deepEqual(stepB.cells[0]?.measures.map(m => m.zoom), [1, 1.25]);
  assert.deepEqual(stepB.played.map(p => ({ direction: p.direction, zoom: p.zoom, aim: p.aim })), [{
    direction: { view: 'GROUND(BOTTOM):FRONT+LEFT+TOP', from: 'written', step: 'js_b' }, zoom: { value: 1.25, from: 'written', step: 'js_b' },
    aim: { from: 'everything', step: null, parts: 2, names: ['insert', 'plate'] } }]);
  assert.deepEqual(stepB.previous, [{ configs: ['A'], key: 'js_a', view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', zoom: 1 }]);
  // The same work on a plate of the same size is a sibling, with the view and zoom it plays.
  assert.deepEqual(stepB.siblings, [{ key: 'js_a', join: 'a', view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', zoom: 1 }]);
  assert.equal(stepB.cells[0]?.measures[0]?.symmetric, true, 'an insert in the middle of what the step shows sits on its YZ plane');
});

test('frame share: how much of the 4:3 frame parts cover and how far off its centre they sit', () => {
  // A camera 100 mm back along +z looking at the origin, 4:3 at 35 degrees.
  const tanVertical = Math.tan(17.5 * Math.PI / 180), camera = { position: [0, 0, 100] as Vec3, right: [1, 0, 0] as Vec3, up: [0, 1, 0] as Vec3, outward: [0, 0, 1] as Vec3, tanHorizontal: tanVertical * 4 / 3, tanVertical };
  const square = (cx: number, half: number): Vec3[] => [[cx - half, -half, 0], [cx + half, -half, 0], [cx - half, half, 0], [cx + half, half, 0]];
  const centred = must(frameShare(square(0, 5), camera), 'centred');
  assert.equal(centred.offCentre, 0);
  assert.ok(centred.share > 0 && centred.share < 0.05, `a small part fills little: ${centred.share}`);
  const aside = must(frameShare(square(60, 5), camera), 'aside');
  assert.ok(aside.offCentre > 1 && aside.share === 0, `a part off to the side is off frame: ${JSON.stringify(aside)}`);
  assert.equal(frameShare([[0, 0, 200]], camera), null, 'behind the camera');
  // Orthographic projection: a depth-offset part behind the target uses distance, not depth, so x=60 at z=-200 stays off frame.
  const farAside: Vec3[] = [[50, -15, -200], [80, -15, -200], [50, 15, -200], [80, 15, -200]];
  const perspFar = must(frameShare(farAside, { ...camera, distance: 100, orthographic: false }), 'perspective far');
  const orthoFar = must(frameShare(farAside, { ...camera, distance: 100, orthographic: true }), 'orthographic far');
  assert.ok(perspFar.offCentre < 1 && perspFar.share > 0, `perspective keeps far part inside frustum: ${JSON.stringify(perspFar)}`);
  assert.ok(orthoFar.offCentre > 1 && orthoFar.share === 0, `orthographic keeps far part off frame: ${JSON.stringify(orthoFar)}`);
  // Orthographic also keeps points behind camera.position visible along the parallel sightline.
  const behindEye = must(frameShare([[0, 0, 200], [5, 5, 200]], { ...camera, distance: 100, orthographic: true }), 'behind eye ortho');
  assert.ok(behindEye.offCentre < 1);
});

test('a camera carried on from another bench unit says so, with how little of the frame the new part fills and where', () => {
  // js_b carries on js_a's camera, framed on the plate 400 mm away. The two are separate bench units on different faces.
  const base = rig();
  const held: DataRig = { ...base, stop: (code, i, override) => i === 1 && !override ? { ...base.stop(code, 0), index: 1, key: 'js_b' } as CameraStop : base.stop(code, i, override) };
  const [, b] = readCameraData(held, visibility, library, {
    keys: ['js_a', 'js_b'], configs: [{ code: 'A', rig: 'A', plays: () => true }],
    joinOf: new Map([['js_a', 'a'], ['js_b', 'b']]), facts: new Map([['a', facts({ bench: true, face: 'BOTTOM' })], ['b', facts({ bench: true, face: 'LEFT' })]]), joins: new Map(),
    name: k => k.replace(/^occ\|/, ''), receiversOf: () => [], sourcesOf: i => i === 1 ? { direction: { from: 'carried', step: 'js_a' }, zoom: { from: 'carried', step: 'js_a' }, aim: { from: 'carried', step: 'js_a' } } : writtenOn(i),
  });
  const carried = must(must(b, 'js_b').played[0], 'the carried camera');
  assert.deepEqual([carried.direction.from, carried.direction.step, carried.newGround, carried.newUnit], ['carried', 'js_a', true, true]);
  assert.ok(carried.movers && carried.movers.offCentre > 1 && carried.movers.share === 0, `the new insert lands off frame: ${JSON.stringify(carried.movers)}`);
  const own = must(must(b, 'js_b').cells[0]?.measures[0], 'a cell of its own');
  assert.ok(own.movers && own.movers.offCentre < 0.2, `a cell framed on the step centres it: ${JSON.stringify(own.movers)}`);
});

test('where each value of a step\'s camera comes from: written, linked, carried on in its stage, the home view, a copies step', () => {
  const v = (z: number): Record<string, unknown> => ({ '0': { r: [0, 0, 0, 1], f: 0, z } });
  const steps = [
    { key: 'open', stageId: 'a', views: v(1) },                                     // the compile's home view
    { key: 'own', stageId: 'a', views: v(2), focus: ['occ|p'] },                    // view, zoom and aim written
    { key: 'blank', stageId: 'a' },                                                  // nothing written
    { key: 'zoomed', stageId: 'a', views: v(0.5) },                                  // a zoom written alone
    { key: 'copies', stageId: 'a', views: v(1), focus: [] },                         // a copies step at zoom 1
    { key: 'linked', stageId: 'b', orientationLink: { stepKey: 'own', transform: 'identity' }, focus: [] },
    { key: 'after', stageId: 'b' },
    { key: 'turned', stageId: 'b', views: v(2) },                                    // a direction written without a zoom
  ];
  const written: WrittenCameras = new Map([
    ['open', { join: 'j1', authored: false }], ['own', { join: 'j2', authored: true, zoom: true, focus: true }], ['blank', { join: 'j3', authored: false }],
    ['zoomed', { join: 'j4', authored: false, zoom: true }], ['copies', { join: 'j4', authored: false, copies: true }],
    ['linked', { join: 'j5', authored: true, link: 'j2', focus: true }], ['after', { join: 'j6', authored: false }],
    ['turned', { join: 'j7', authored: true }],
  ]);
  const at = (key: string): CameraSources => cameraSources(steps, steps.findIndex(s => s.key === key), written);
  const row = (key: string): string[] => { const s = at(key); return [s.direction.from, String(s.direction.step), s.zoom.from, String(s.zoom.step), s.aim.from, String(s.aim.step)]; };
  assert.deepEqual(row('open'), ['home', 'open', 'home', 'open', 'everything', 'null']);
  assert.deepEqual(row('own'), ['written', 'own', 'written', 'own', 'written', 'own']);
  assert.deepEqual(row('blank'), ['carried', 'own', 'carried', 'own', 'carried', 'own']);
  assert.deepEqual(row('zoomed'), ['carried', 'own', 'written', 'zoomed', 'carried', 'own']);
  assert.deepEqual(row('copies'), ['carried', 'zoomed', 'copies', 'copies', 'copies', 'copies']);
  assert.deepEqual(row('linked'), ['linked', 'own', 'linked', 'own', 'written', 'linked']);
  assert.deepEqual(row('after'), ['carried', 'linked', 'carried', 'linked', 'carried', 'linked']);
  // A direction written without a zoom keeps the zoom carried on, so only its direction is its own.
  assert.deepEqual(row('turned'), ['written', 'turned', 'carried', 'linked', 'carried', 'linked']);
  // Without the compile's record every view is taken as written.
  assert.deepEqual(cameraSources(steps, 0).direction, { from: 'written', step: 'open' });
});

test('a join that loads parts the way the one before it did onto the same unit is flagged as one that could be merged', () => {
  const join = (id: string, dir: string, base: Join['base'] = { part: { name: 'plate' } }): Join => ({ id, verb: 'join', base, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir, distance: 20 } }] });
  assert.equal(loadsLike(join('a', '+z'), join('b', '+z')), true);
  assert.equal(loadsLike(join('a', '+z'), join('b', '-x')), false, 'another direction');
  assert.equal(loadsLike(join('a', '+z'), join('b', '+z', { part: { name: 'other' } })), false, 'another unit');
  assert.equal(loadsLike(join('a', '+z'), join('b', '+z', { result: 'a' })), true, 'onto the unit the first one made');
  assert.equal(loadsLike(join('a', '+z'), join('a', '+z')), false, 'the same join');
});

test('camera-data on the enclosure fixture: two corners prepared alike are siblings, and every step answers every cell', { timeout: 120_000 }, async () => {
  const { fixtureHandle } = await import('./joins_fixture.ts');
  const { handle } = await import('../../server/joins/api.ts');
  const corners = (id: string, where: string): Record<string, unknown> => ({ id, chapter: 'Prepare', rests: { face: 'BOTTOM', reason: 'the corner lies on its base' },
    base: { part: { name: '[a]_gusset_x12', in: where } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  const added = await fixtureHandle({ op: 'batch', dataset: 'enclosure', expectedRev: 0, ops: [{ op: 'add', join: corners('prep_rear', '*_Back') }, { op: 'add', join: corners('prep_top', '*_Lid') }] });
  assert.equal(added.ok, true, JSON.stringify(added['problems'] ?? added).slice(0, 600));
  const answer = await handle({ op: 'camera', mode: 'data', dataset: 'enclosure', chapter: 'Prepare' }) as Record<string, unknown>;
  assert.equal(answer['ok'], true, JSON.stringify(answer).slice(0, 600));
  assert.equal(answer['readOnly'], true);
  assert.equal(answer['mode'], 'data');
  const verdict = answer['verdict'] as { verdict?: string; steps?: unknown[] } | undefined;
  assert.match(String(verdict?.verdict), /^(pass|fail)$/);
  const steps = answer['steps'] as { key: string; join: string; ground: string; configs: string[]; cells: { view: string; measures: { configs: string[] }[] }[]; ranked: { view: string; zoom: number; tier1Pass: boolean }[]; siblings: { join: string }[]; played: { direction: { from: string }; aim: { from: string } }[] }[];
  assert.ok(steps.length >= 2, JSON.stringify(steps.map(s => s.key)));
  for (const step of steps) {
    assert.deepEqual(step.cells.map(c => c.view), cameraCells('BOTTOM').map(([name]) => name), step.key);
    assert.ok(step.ranked.length > 0 && step.ranked.length <= 3, `${step.key} ranks top Tier 1->Tier 2 views`);
    for (const cell of step.cells) assert.deepEqual(cell.measures.flatMap(m => m.configs).filter(c => step.configs.includes(c)).sort(), [...new Set(cell.measures.flatMap(m => m.configs))].sort());
    assert.ok(step.played.length > 0, `${step.key} plays a camera`);
  }
  // Neither corner names a camera: the chapter opens from home and every later step carries it on. The first step aims
  // at everything its stage shows, and a copies step as the compile gives it.
  assert.deepEqual([must(steps[0], 'the first step').played[0]?.direction.from, steps[0]?.played[0]?.aim.from], ['home', 'everything']);
  for (const step of steps.slice(1)) assert.equal(step.played[0]?.direction.from, 'carried', step.key);
  assert.ok(steps.some(step => step.played[0]?.aim.from === 'copies'), JSON.stringify(steps.map(step => step.played[0]?.aim)));
  const rear = must(steps.find(s => s.join === 'prep_rear'), 'prep_rear');
  assert.ok(rear.siblings.some(s => s.join === 'prep_top'), `the top corner is the rear corner's sibling: ${JSON.stringify(rear.siblings)}`);
  assert.equal(JSON.stringify(answer['steps']).match(/"(camera|cost|score|best|pick|reason)"/), null);

  // Editing the first join's camera reports downstream blast radius (the following join inherits it) and zoom-without-focus lint.
  const firstJoin = must(steps[0], 'first').join;
  const secondJoin = must(steps.find(s => s.join !== firstJoin), 'second').join;
  const camWrite = await handle({ op: 'set-camera', dataset: 'enclosure', expectedRev: 1, reason: 'Test blast radius', id: firstJoin, camera: { view: 'FRONT+RIGHT+TOP', zoom: 1.4, reason: 'Test blast radius' } });
  assert.equal(camWrite.ok, true, JSON.stringify(camWrite));
  assert.deepEqual(camWrite['affectedCameras'], [{ join: secondJoin, relation: 'inherited', via: firstJoin }]);
  const lintList = (camWrite['lint'] ?? []) as { code?: string; join?: string }[];
  assert.ok(lintList.some(item => item.code === 'CAMERA_ZOOM_WITHOUT_FOCUS' && item.join === firstJoin), JSON.stringify(lintList));
});

test('START vs FINISH occlusion thresholds, mover vs receiver cut severity, and set-camera blast radius', async () => {
  const { FINISH_HIDDEN_PART, START_HIDDEN_PART, affectedCamerasOf, cutSeverity, hiddenThreshold, zoomWithoutFocusLint } = await import('../../server/frames/camera_contract.ts');
  assert.equal(hiddenThreshold('start', 'mover'), START_HIDDEN_PART);
  assert.equal(hiddenThreshold('finish', 'mover'), FINISH_HIDDEN_PART);
  assert.equal(hiddenThreshold('start', 'receiver'), 0.5);
  assert.equal(cutSeverity('mover'), 'error');
  assert.equal(cutSeverity('receiver'), 'lint');

  // Verify cut severity in readCameraData: mover cut off is error, oversized receiver cut off is lint.
  const tallLibrary = (geom: string): Mesh | null => geom === 'beam' ? boxMesh([-600, -10, 0], [600, 10, 10]) : library(geom);
  const tallParts = (t: number): Map<string, MeshPlacements> => {
    const beamLo: Vec3 = [-600, -10, 0], beamHi: Vec3 = [600, 10, 10];
    const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map(k => [k & 1 ? beamHi[0] : beamLo[0], k & 2 ? beamHi[1] : beamLo[1], k & 4 ? beamHi[2] : beamLo[2]]);
    return new Map([
      ['occ|beam', { box: [beamLo, beamHi], meshes: [{ geomId: 'beam', matrix: translate([0, 0, 0]), inverse: translate([0, 0, 0]) }], solids: [corners] }],
      ['occ|insert_a', placed('insert', [t < 1 ? 500 : 0, 0, 12])],
    ]);
  };
  const cutRig: DataRig = {
    steps: () => [{ key: 'js_a', title: 'js_a', stage: 'st', follows: false }], admits: () => true, measurable: () => true,
    neighbours: () => ({ prev: null, next: null }),
    scene: () => ({ start: ['occ|beam', 'occ|insert_a'], finish: ['occ|beam', 'occ|insert_a'], moving: ['occ|insert_a'] }),
    stop: (_c, _i, override) => {
      const own = override?.view as { r: Quat; z: number } | undefined;
      const r = own?.r ?? view('GROUND(BOTTOM):FRONT'), z = own?.z ?? 2, d = scorer.viewDirection(r), distance = 200 / z, target: Vec3 = [0, 0, 10];
      return { index: 0, key: 'js_a', title: 'js_a', stageId: 'st', arrival: 'bridge', bridgeMs: 500, world: worldOf(r), view: { r, z, f: false }, target,
        eye: [target[0] + d[0] * distance, target[1] + d[1] * distance, target[2] + d[2] * distance], distance, frameHeight: 100 / z, focus: ['occ|insert_a'], unmeasured: [], visibleStart: [], visibleFinish: [] };
    },
    placements: (_c, _i, t, keys) => { const all = tallParts(t); return keys ? new Map([...all].filter(([k]) => keys.includes(k))) : all; },
  };
  const [cutStep] = readCameraData(cutRig, visibility, tallLibrary, {
    keys: ['js_a'], configs: [{ code: 'A', rig: 'A', plays: () => true }],
    joinOf: new Map([['js_a', 'a']]), facts: new Map([['a', facts()]]), joins: new Map(),
    name: k => k.replace(/^occ\|/, ''), receiversOf: () => ['occ|beam'], sourcesOf: () => writtenOn(0),
  });
  const played = must(must(cutStep, 'cutStep').played[0], 'played');
  assert.ok(played.cut.some(c => c.role === 'mover' && c.at === 'start' && c.severity === 'error'), JSON.stringify(played.cut));
  assert.ok(played.cut.some(c => c.role === 'receiver' && c.severity === 'lint'), JSON.stringify(played.cut));

  // Verify blast-radius reporting across linked, mirrored, continued, and per-channel (dir/zoom/aim) inheriting steps.
  const graph = {
    joins: [
      { id: 'a', chapter: 'C1', verb: 'join' as const },
      { id: 'b', chapter: 'C1', verb: 'join' as const },
      { id: 'c', chapter: 'C1', verb: 'join' as const },
      { id: 'd', chapter: 'C1', verb: 'join' as const },
      { id: 'e', chapter: 'C2', verb: 'join' as const },
      { id: 'f', chapter: 'C2', verb: 'join' as const },
      { id: 'g', chapter: 'C2', verb: 'join' as const },
    ],
    presentation: {
      steps: {
        a: { camera: { view: 'FRONT', zoom: 1.4 } },
        b: {},
        c: { continues: 'a' },
        d: { camera: { view: 'LEFT' } },
        e: { camera: { orientationLink: { join: 'a', transform: 'identity' as const } } },
        f: { camera: { orientationLink: { join: 'a', transform: 'mirror-yz' as const } } },
        g: {},
      },
    },
  };
  assert.deepEqual(affectedCamerasOf(graph, { walk: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, ['a']), [
    { join: 'b', relation: 'inherited', via: 'a' },
    { join: 'c', relation: 'continued', via: 'a' },
    { join: 'd', relation: 'inherited', via: 'a' },
    { join: 'e', relation: 'linked', via: 'a' },
    { join: 'f', relation: 'mirrored', via: 'a' },
    { join: 'g', relation: 'inherited', via: 'f' },
  ]);

  // Chapter default view stops direction inheritance; distinct unnamed branches do not merge into one stage.
  const chapterDefaultGraph = {
    joins: [{ id: 'a', chapter: 'C1', verb: 'join' as const }, { id: 'b', chapter: 'C1', verb: 'join' as const }],
    presentation: {
      chapters: { C1: { camera: { view: 'TOP' } } },
      steps: { a: { camera: { view: 'FRONT' } }, b: {} },
    },
  };
  const beforeViewOnly = { presentation: { chapters: { C1: { camera: { view: 'TOP' } } }, steps: { a: { camera: { view: 'BACK' } }, b: {} } } };
  assert.deepEqual(affectedCamerasOf(chapterDefaultGraph, { walk: ['a', 'b'] }, ['a'], beforeViewOnly), []);

  const unnamedBranches = {
    joins: [{ id: 'u1', verb: 'join' as const }, { id: 'u2', verb: 'join' as const }],
    presentation: { steps: { u1: { camera: { view: 'FRONT', zoom: 1.5 } }, u2: {} } },
  };
  const branchModel = { walk: ['u1', 'u2'], chapterOf: new Map<string, string | null>([['u1', null], ['u2', null]]), chainStart: new Map([['u1', 'u1'], ['u2', 'u2']]) };
  assert.deepEqual(affectedCamerasOf(unnamedBranches, branchModel, ['u1']), []);

  // zoomWithoutFocusLint respects inherited focus (focus: null or omitted after a focused step) and fires on explicit [].
  assert.equal(zoomWithoutFocusLint(graph, ['a']).length, 1);
  assert.equal(zoomWithoutFocusLint(graph, ['a'])[0]?.code, 'CAMERA_ZOOM_WITHOUT_FOCUS');
  const focusedChain = {
    joins: [{ id: 'f1', chapter: 'C1', verb: 'join' as const }, { id: 'f2', chapter: 'C1', verb: 'join' as const }, { id: 'f3', chapter: 'C1', verb: 'join' as const }],
    presentation: {
      steps: {
        f1: { camera: { view: 'FRONT', zoom: 1.4, focus: [{ part: { name: 'p' } }] } },
        f2: { camera: { zoom: 2, focus: null } },
        f3: { camera: { zoom: 1.8, focus: [] } },
      },
    },
  };
  assert.equal(zoomWithoutFocusLint(focusedChain, ['f1', 'f2']).length, 0, 'focused step and null-inheriting zoom step stay clean');
  assert.equal(zoomWithoutFocusLint(focusedChain, ['f3']).length, 1, 'explicit empty focus [] with zoom != 1 triggers lint');
});

test('staleCamerasOf, affectedStagesOf, and stageContinuityOf compute exact write blast radius', async () => {
  const { affectedStagesOf, stageContinuityOf, stageDigest, staleCamerasOf } = await import('../../server/frames/camera_contract.ts');
  type MiniGraph = Parameters<typeof staleCamerasOf>[0];
  const beforeGraph: MiniGraph = {
    joins: [
      { id: 'a', chapter: 'S1', verb: 'join', inputs: [{ part: { name: 'bolt' }, how: { kind: 'screw', distance: 12 } }], rests: { face: 'BOTTOM', reason: 'flat' } },
      { id: 'b', chapter: 'S1', verb: 'join', inputs: [{ part: { name: 'cap' }, how: { kind: 'place', distance: { var: 'drop' } } }] },
      { id: 'c', chapter: 'S2', verb: 'join', inputs: [{ part: { position: 'top_lid' }, how: { kind: 'place', distance: 20 } }] },
      { id: 'd', chapter: 'S2', verb: 'join', inputs: [{ part: { name: 'trim' }, how: { kind: 'place', distance: 10 } }] },
    ],
    vars: { drop: { type: 'distance', value: 15, why: 'clearance' } },
    positions: { top_lid: { name: 'Lid' } },
    presentation: {
      steps: {
        a: { camera: { view: 'FRONT' } },
        b: { continues: 'a' },
        c: { camera: { orientationLink: { join: 'b', transform: 'mirror-yz' } } },
        d: { continues: 'c' },
      },
    },
  };
  const afterMotion = structuredClone(beforeGraph);
  const firstJoin = must(afterMotion.joins[0], 'first join');
  must(firstJoin.inputs?.[0], 'first input').how = { kind: 'screw', distance: 25 };
  firstJoin.rests = { face: 'TOP', reason: 'flipped' };
  const camModel = { walk: ['a', 'b', 'c', 'd'], chapterOf: new Map<string, string | null>([['a', 'S1'], ['b', 'S1'], ['c', 'S2'], ['d', 'S2']]), chainStart: new Map([['a', 'a'], ['b', 'a'], ['c', 'c'], ['d', 'c']]) };
  assert.deepEqual(staleCamerasOf(beforeGraph, afterMotion, camModel, ['a'], []), [
    { join: 'a', chapter: 'S1', reasons: ['motion', 'ground'] },
    { join: 'b', chapter: 'S1', reasons: ['motion', 'ground'], via: 'a' },
    { join: 'c', chapter: 'S2', reasons: ['motion', 'ground'], via: 'b' },
    { join: 'd', chapter: 'S2', reasons: ['motion', 'ground'], via: 'c' },
  ], 'propagates multi-hop across continues and orientationLink chains');
  assert.deepEqual(staleCamerasOf(beforeGraph, afterMotion, camModel, ['a'], ['a']), [],
    'updating camera on a in the same batch clears a and its continued/linked followers');

  const afterVar = structuredClone(beforeGraph);
  must(afterVar.vars?.['drop'], 'drop var').value = 30;
  assert.deepEqual(staleCamerasOf(beforeGraph, afterVar, camModel, [], []), [
    { join: 'b', chapter: 'S1', reasons: ['motion'] },
    { join: 'c', chapter: 'S2', reasons: ['motion'], via: 'b' },
    { join: 'd', chapter: 'S2', reasons: ['motion'], via: 'c' },
  ], 'changing a shared motion var flags joins referencing it and downstream linked steps');

  const afterPos = structuredClone(beforeGraph);
  if (afterPos.positions) afterPos.positions['top_lid'] = { name: 'Lid_v2' };
  assert.deepEqual(staleCamerasOf(beforeGraph, afterPos, camModel, ['c'], []), [
    { join: 'c', chapter: 'S2', reasons: ['parts'] },
    { join: 'd', chapter: 'S2', reasons: ['parts'], via: 'c' },
  ], 'set-position changes flag joins referencing that position');

  assert.deepEqual(staleCamerasOf(beforeGraph, beforeGraph, camModel, ['a'], []), [], 'unchanged motion/ground/parts produce no stale cameras');

  const stageModelBefore = {
    walk: ['a', 'b', 'c', 'd'],
    chapterOf: new Map<string, string | null>([['a', 'S1'], ['b', 'S1'], ['c', 'S2'], ['d', 'S3']]),
    chainStart: new Map([['a', 'a'], ['b', 'a'], ['c', 'c'], ['d', 'd']]),
    uses: new Map([['a', [{ join: 'c' }]]]),
    steps: [
      { key: 'js_a', join: 'a', stage: 'S1' },
      { key: 'js_c', join: 'c', stage: 'S2' },
      { key: 'js_d', join: 'd', stage: 'S3' },
    ],
    samples: [{
      sample: { key: 'A', stored: true },
      states: new Map([
        ['js_a', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1', 'p2']), arrivals: [] }],
        ['js_c', { active: true, bench: false, start: new Set(['p1', 'p2']), finish: new Set(['p1', 'p2', 'p3']), arrivals: [] }],
        ['js_d', { active: true, bench: false, start: new Set(['p1', 'p2', 'p3']), finish: new Set(['p1', 'p2', 'p3', 'p4']), arrivals: [] }],
      ]),
    }],
  };
  assert.deepEqual(affectedStagesOf(stageDigest(stageModelBefore), stageDigest(stageModelBefore), ['a']), [
    { chapter: 'S1', joins: ['a'], direct: true },
    { chapter: 'S2', joins: ['c'], direct: false },
  ], 'S1 is direct, S2 is downstream via uses, unrelated S3 stays clean');
  assert.deepEqual(stageContinuityOf(stageDigest(stageModelBefore)), [], 'continuous machine stages produce no breaks');

  const brokenModel = {
    ...stageModelBefore,
    steps: [
      { key: 'js_a', join: 'a', stage: '\u0000branch_a' },
      { key: 'js_c', join: 'c', stage: 'S2' },
      { key: 'js_d', join: 'd', stage: 'S3' },
    ],
    samples: [{
      sample: { key: 'A', stored: true },
      states: new Map([
        ['js_a', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1', 'p2', 'tool1']), arrivals: [{ kind: 'leave', occ: ['tool1'] }] }],
        ['js_c', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1', 'p3']), arrivals: [] }],
        ['js_d', { active: true, bench: false, start: new Set(['p1', 'p3']), finish: new Set(['p1', 'p3', 'p4']), arrivals: [] }],
      ]),
    }],
  };
  assert.deepEqual(stageContinuityOf(stageDigest(brokenModel), stageDigest(stageModelBefore)), [
    { fromChapter: null, fromBranch: 'branch_a', toChapter: 'S2', fromStep: 'js_a', toStep: 'js_c', sample: 'A', missing: ['p2'] },
  ], 'departing tool is ignored, unnamed branch uses clean fromBranch without NUL, and new break is reported');
  assert.deepEqual(stageContinuityOf(stageDigest(brokenModel), stageDigest(brokenModel)), [], 'pre-existing continuity breaks are not repeated on unrelated writes');
});

// Incremental patching (patch.ts) against a full compile: a scratch project with two identity classes on one join, a
// camera linked to another join's view, and two option axes so a scoped build patches fewer configurations than exist.
interface PatchRun { coverage?: { builds: number }; ok: boolean; rev?: number; ms: Record<string, number>; scope?: { mode: string; impactedBuilds: number; totalBuilds: number }; problems?: unknown; error?: unknown }
async function patchHarness(dataset: string, steps: Record<string, unknown>, vars?: Graph['vars'], chapters?: Record<string, unknown>, opts: { dimensions?: unknown[]; extraJoins?: Graph['joins']; extraParts?: { occId: string; geomId: string; name: string; group: string; x: number; z: number }[]; extraRows?: Record<string, unknown>[] } = {}) {
  const { handle } = await import('../../server/joins/api.ts');
  const { commitGraph, storePaths } = await import('../../server/joins/store.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-patch-camera-')), projDir = path.join(dir, 'project'), modelDir = path.join(projDir, 'model');
  fs.mkdirSync(path.join(modelDir, 'derived'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'guide'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: dataset, registry: { projectLabel: dataset, label: dataset, instanced: true }, settings: {} }));
  const part = (occId: string, geomId: string, name: string, group: string, x: number, z: number) => ({
    occId, geomId, componentId: `cmp_${geomId}`, name, comp: name, rel: [group, `${name}:1`], path: `Root:1+${group}+${name}:1`, m: [1, 0, 0, x / 10, 0, 1, 0, 0, 0, 0, 1, z / 10, 0, 0, 0, 1], c: [x, 0, z],
  });
  const parts = [
    part('plate', 'geo_plate', 'Plate', 'Main:1', 0, 0), part('pin', 'geo_pin', 'Pin', 'Main:1', 0, 8),
    part('corner0', 'geo_corner', 'Corner', 'Main:1', 100, 0), part('insert0', 'geo_insert', 'Insert', 'Main:1', 100, 6),
    part('corner1', 'geo_corner', 'Corner', 'Main:1', 200, 0), part('insert1', 'geo_insert_alt', 'InsertAlt', 'Main:1', 200, 6),
    part('opt_a', 'geo_opt', 'OptA', 'OptA:1', 0, 20), part('opt_b', 'geo_opt', 'OptB', 'OptB:1', 0, 20),
    part('far', 'geo_plate', 'FarPlate', 'Far:1', 500, 0), part('far_x', 'geo_pin', 'FarX', 'FarX:1', 500, 8), part('far_y', 'geo_pin', 'FarY', 'FarY:1', 500, 8),
    ...(opts.extraParts ?? []).map(p => part(p.occId, p.geomId, p.name, p.group, p.x, p.z)),
  ];
  fs.writeFileSync(path.join(modelDir, 'manifest.json'), JSON.stringify({ main: { doc: dataset, variant: dataset, objects: {}, parts } }));
  fs.writeFileSync(path.join(modelDir, 'appearances.json'), '{}');
  fs.writeFileSync(path.join(modelDir, 'shared.glb'), '');
  const geom = (hx: number, hy: number, hz: number) => ({ objects: [], nodes: [], bounds: [[-hx, -hy, -hz], [hx, hy, hz]], extentsMm: [hx * 2, hy * 2, hz * 2], vertices: 8, triangles: 12 });
  fs.writeFileSync(path.join(modelDir, 'derived', 'bbox_index.json'), JSON.stringify({ format: 'monolith-studio-bbox-index-v2', geometries: {
    geo_plate: geom(10, 10, 4), geo_pin: geom(2, 2, 2), geo_corner: geom(10, 10, 5), geo_insert: geom(2, 2, 1), geo_insert_alt: geom(2.5, 2, 1), geo_opt: geom(4, 4, 4),
  } }));
  const option = (axis: string, code: string) => ({ id: `opt_${axis}_${code}`, name: `option:${axis}.${code}`, section: 'OPT', kind: 'option', optAxis: axis, optCode: code, cells: {} });
  const sub = (id: string, occ: string, axis: string, code: string, other: string) => ({ id, name: id, section: 'PARTS', kind: 'subassembly', occurrences: [occ], cells: { [axis]: { [code]: 'need', [other]: 'out' } } });
  fs.writeFileSync(path.join(modelDir, 'decision_matrix.json'), JSON.stringify({
    version: 1, dimensions: opts.dimensions ?? [], sections: [{ id: 'OPT', label: 'Options' }, { id: 'PARTS', label: 'Parts' }],
    axes: [{ id: 'side', label: 'Side', values: [{ code: 'A', label: 'A', default: true }, { code: 'B', label: 'B' }] }, { id: 'far', label: 'Far', values: [{ code: 'X', label: 'X', default: true }, { code: 'Y', label: 'Y' }] }],
    rows: [option('side', 'A'), option('side', 'B'), option('far', 'X'), option('far', 'Y'), sub('sub_a', 'opt_a', 'side', 'A', 'B'), sub('sub_b', 'opt_b', 'side', 'B', 'A'), sub('sub_x', 'far_x', 'far', 'X', 'Y'), sub('sub_y', 'far_y', 'far', 'Y', 'X'), ...(opts.extraRows ?? [])],
  }));
  const envKeys = ['BUILDER_PROJECTS', 'JOINS_STORE_DIR', 'JOINS_SEQUENCE_DIR', 'MONOLITH_STUDIO_REVISION_DIR', 'MONOLITH_STUDIO_STATE_ROOT', 'JOINS_DEFLECTION_FILE'] as const;
  const saved = new Map(envKeys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { BUILDER_PROJECTS: projDir, JOINS_STORE_DIR: path.join(dir, 'store'), JOINS_SEQUENCE_DIR: path.join(dir, 'served'), MONOLITH_STUDIO_REVISION_DIR: path.join(dir, 'revs'), MONOLITH_STUDIO_STATE_ROOT: path.join(dir, 'state'), JOINS_DEFLECTION_FILE: path.join(dir, 'deflection.json') });
  fs.mkdirSync(path.join(dir, 'served'), { recursive: true });
  const place = (occ: string[], distance = 10) => ({ part: { occ }, how: { kind: 'place', dir: '+z', distance } });
  const graph: Graph = {
    format: 'monolith-join-graph-v2', dataset, rev: 0, positions: {}, presentation: { steps, ...(chapters ? { chapters } : {}) } as Graph['presentation'], ...(vars ? { vars } : {}),
    joins: [
      { id: 'first', verb: 'join', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [place(['pin']), place(['opt_a', 'opt_b'], 20)] },
      { id: 'prep', verb: 'join', chapter: 'Corners', base: { part: { name: 'Corner' } }, inputs: [{ part: { name: 'Insert*' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'far_fit', verb: 'join', chapter: 'Far', base: { part: { occ: ['far'] } }, inputs: [place(['far_x', 'far_y'])] },
      ...(opts.extraJoins ?? []),
    ] as Graph['joins'],
  };
  let rev = commitGraph(dataset, 0, () => graph, { op: 'fixture', reason: 'Seed the patch camera fixture.' }).rev;
  const servedFile = path.join(dir, 'served', `${dataset}.json`), cacheFile = () => storePaths(dataset).patchCache;
  return {
    servedFile,
    sha: () => crypto.createHash('sha256').update(fs.readFileSync(servedFile)).digest('hex'),
    cache: () => JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as Record<string, unknown>,
    writeCache: (doc: Record<string, unknown>) => fs.writeFileSync(cacheFile(), JSON.stringify(doc)),
    async run(req: Record<string, unknown>): Promise<PatchRun> {
      const answer = await handle({ dataset, ...req } as Parameters<typeof handle>[0]) as unknown as PatchRun;
      if (answer.ok && typeof answer.rev === 'number') rev = answer.rev;
      return answer;
    },
    write(req: Record<string, unknown>) { return this.run({ ...req, expectedRev: rev, reason: `Patch regression ${String(req['op'])}` }); },
    build(full = false) { return this.run({ op: 'build', expectedRev: rev, sizes: false, ...(full ? { scope: 'full' } : {}) }); },
    close() { for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
const sortedProblems = (list: unknown): string[] => ((list ?? []) as unknown[]).map(p => JSON.stringify(p)).sort();
/** The served sequence and patch cache of a scoped build, then of a full build of the same revision. */
async function scopedThenFull(h: Awaited<ReturnType<typeof patchHarness>>) {
  const scoped = await h.build();
  assert.equal(scoped.ok, true, JSON.stringify(scoped.problems ?? scoped.error));
  if (scoped.ms['patch'] !== undefined) assert.equal(scoped.scope?.impactedBuilds, scoped.coverage?.builds, 'reported scope matches the model that was checked');
  const scopedSha = h.sha(), scopedCache = h.cache();
  const full = await h.build(true);
  assert.equal(full.ok, true, JSON.stringify(full.problems ?? full.error));
  return { scoped, scopedSha, scopedCache, fullSha: h.sha(), fullCache: h.cache() };
}

const camSteps = (prepCamera: Record<string, unknown>) => ({
  first: { title: 'Fit the pin', heads: ['Fit the option'], camera: { view: 'FRONT+RIGHT+TOP', reason: 'Show the pin seat' } },
  prep: { title: 'Install the insert', classes: ['Fit the other insert'], camera: prepCamera },
  far_fit: { title: 'Fit the far pin', camera: { orientationLink: { join: 'first', transform: 'identity' } } },
});

test('a patched build of a main camera.focus edit on a join with a second identity class (class2:0) matches the full compile', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-class-focus', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    assert.equal((await h.build(true)).ok, true);
    assert.ok((h.cache()['stepViews'] as { join: string; cls: number; head: number }[]).some(v => v.join === 'prep' && v.cls === 1 && v.head === 0), 'prep plays a second identity class from its head 0');
    assert.equal((await h.write({ op: 'set-camera', id: 'prep', camera: { focus: [{ part: { occ: ['corner0', 'insert0'] } }] } })).ok, true);
    const r = await scopedThenFull(h);
    assert.equal(r.scoped.scope?.mode, 'scoped');
    assert.ok(r.scoped.scope && r.scoped.scope.impactedBuilds < r.scoped.scope.totalBuilds, 'the focus edit patches fewer configurations than exist');
    assert.notEqual(r.scoped.ms['patch'], undefined, 'the focus edit patches');
    assert.equal(r.scopedSha, r.fullSha, 'patched sequence.json is byte-identical to the full compile');
    assert.deepEqual(r.scopedCache['cameraSlots'], r.fullCache['cameraSlots']);
    assert.deepEqual(r.scopedCache['stepViews'], r.fullCache['stepViews']);
  } finally { h.close(); }
});

test('removing the camera a linked join follows patches the linked slot and keeps CAMERA_LINK_INVALID, as the full compile does', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-camera-link', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    assert.equal((await h.build(true)).ok, true);
    const linked = (cache: Record<string, unknown>) => (cache['cameraSlots'] as { join: string; authored: boolean; link?: string }[]).find(s => s.join === 'far_fit');
    assert.deepEqual([linked(h.cache())?.authored, linked(h.cache())?.link], [true, 'first'], 'far_fit starts linked to first');
    assert.equal((await h.write({ op: 'set-camera', id: 'first', camera: null })).ok, true);
    const r = await scopedThenFull(h);
    assert.notEqual(r.scoped.ms['patch'], undefined, 'the source camera removal patches');
    assert.equal(r.scopedSha, r.fullSha, 'patched sequence.json is byte-identical to the full compile');
    assert.deepEqual(r.scopedCache['cameraSlots'], r.fullCache['cameraSlots'], 'no stale authored or link on the linked slot');
    assert.deepEqual([linked(r.scopedCache)?.authored, linked(r.scopedCache)?.link], [false, undefined]);
    for (const list of ['checkedErrors', 'checkedWarnings', 'baseErrors', 'baseWarnings', 'untitled', 'loose']) assert.deepEqual(sortedProblems(r.scopedCache[list]), sortedProblems(r.fullCache[list]), list);
    assert.ok((r.scopedCache['checkedWarnings'] as { code: string; join?: string }[]).some(p => p.code === 'CAMERA_LINK_INVALID' && p.join === 'far_fit'), 'the linked join keeps its CAMERA_LINK_INVALID');
  } finally { h.close(); }
});

test('a patched build falls back to the full compile when cached findings or configurations cannot be proven on the patched builds', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-bail', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  let focus = 0;
  const focusEdit = () => h.write({ op: 'set-camera', id: 'prep', camera: { focus: [{ part: { occ: focus++ % 2 ? ['insert0'] : ['corner0', 'insert0'] } }] } });
  const fallsBack = async (name: string, tamper: (cache: Record<string, unknown>) => void, scoped = true) => {
    const cache = h.cache();
    tamper(cache);
    h.writeCache(cache);
    assert.equal((await focusEdit()).ok, true);
    const r = await scopedThenFull(h);
    if (scoped) assert.ok(r.scoped.scope && r.scoped.scope.impactedBuilds < r.scoped.scope.totalBuilds, `${name}: a scoped build`);
    else assert.equal(r.scoped.scope?.mode, 'full', `${name}: falls back to a full scope`);
    assert.equal(r.scoped.ms['patch'], undefined, `${name}: falls back to the full compile`);
    assert.equal(r.scopedSha, r.fullSha, `${name}: the fallback matches the full compile`);
  };
  try {
    assert.equal((await h.build(true)).ok, true);
    assert.equal((await focusEdit()).ok, true);
    assert.notEqual((await scopedThenFull(h)).scoped.ms['patch'], undefined, 'the untampered focus edit patches');
    const standing = { code: 'MOTION_BLOCKED', join: 'prep', sample: 'far=Y,side=B', message: 'prep is blocked in a configuration the patch does not compile' };
    await fallsBack('cached finding on an excluded configuration', cache => { (cache['checkedWarnings'] as unknown[]).push({ ...standing, warning: true }); });
    await fallsBack('cached compile error on an excluded configuration', cache => { (cache['baseErrors'] as unknown[]).push(standing); });
    await fallsBack('cache without its configurations', cache => { delete cache['samples']; }, false);
    await fallsBack('a configuration whose seats changed', cache => { const samples = cache['samples'] as Record<string, string>; samples['far=X,side=A'] = 'changed'; }, false);
  } finally { h.close(); }
});

test('a patch whose fresh checks find something on a join outside the patch, or on no join, falls back instead of dropping it', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-fresh', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    assert.equal((await h.build(true)).ok, true);
    assert.equal((await h.write({ op: 'set-camera', id: 'prep', camera: { focus: [{ part: { occ: ['corner0', 'insert0'] } }] } })).ok, true);
    const { checkGraph } = await import('../../server/joins/api.ts');
    const { tryIncrementalBuild } = await import('../../server/joins/patch.ts');
    const { loadProject } = await import('../../server/joins/project.ts');
    const { computeSpatialScope } = await import('../../server/joins/scope.ts');
    const { graphAt, readGraphState } = await import('../../server/joins/store.ts');
    const project = await loadProject('patch-fresh'), state = readGraphState('patch-fresh'), before = must(graphAt('patch-fresh', state.graph, Number(h.cache()['rev'])), 'served graph');
    const scope = computeSpatialScope(project, before.graph, state.graph, { requested: null, reason: 'test' });
    assert.equal(scope.mode, 'scoped');
    type Deps = Parameters<typeof tryIncrementalBuild>[6];
    const deps = (extra: Problem[]): Deps => ({
      checkSamples: (graph: Graph) => {
        const checked = checkGraph(project, graph), added = graph === state.graph ? extra : [];
        return { checked: { ...checked, warnings: [...checked.warnings, ...added], problems: [...checked.problems, ...added] }, base: {} as never, text: '' };
      },
      validateSequence: async () => ({ ok: true, problems: [] }),
    });
    const attempt = (extra: Problem[]) => tryIncrementalBuild(project, 'patch-fresh', state.graph, state.sha256, scope, {}, deps(extra));
    assert.notEqual(await attempt([]), null, 'the same edit patches when nothing new is found');
    assert.equal(await attempt([{ code: 'MOTION_BLOCKED', join: 'far_fit', warning: true, message: 'far_fit newly blocked' }]), null, 'a fresh finding on a join outside the patch');
    assert.equal(await attempt([{ code: 'GUIDE_WIDE', warning: true, message: 'a finding on no join' }]), null, 'a fresh finding on no join');
  } finally { h.close(); }
});

test('two joins sharing a view var: turning the first to an explicit view leaves the second on the var, with no stale link', { timeout: 120_000 }, async () => {
  const shared = { view: { var: 'v' }, reason: 'Both pins read from the front' };
  const h = await patchHarness('patch-view-var', { ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }), first: { title: 'Fit the pin', camera: shared }, far_fit: { title: 'Fit the far pin', camera: shared } },
    { v: { type: 'view', value: 'FRONT', why: 'Both pins read from the front' } });
  try {
    assert.equal((await h.build(true)).ok, true);
    const cams = (cache: Record<string, unknown>) => cache['resolvedCameras'] as Record<string, { view?: string; orientationLink?: { join: string } }>;
    assert.equal(cams(h.cache())['far_fit']?.orientationLink?.join, 'first', 'far_fit starts on a link synthesized from the shared var');
    assert.equal((await h.write({ op: 'set-camera', id: 'first', camera: { view: 'RIGHT', reason: 'Turn the first pin' } })).ok, true);
    const r = await scopedThenFull(h);
    assert.equal(r.scopedSha, r.fullSha, 'the scoped build is byte-identical to the full compile');
    assert.deepEqual(r.scopedCache['resolvedCameras'], r.fullCache['resolvedCameras']);
    assert.deepEqual(r.scopedCache['cameraSlots'], r.fullCache['cameraSlots']);
    assert.equal(cams(r.scopedCache)['first']?.view, 'RIGHT');
    assert.deepEqual([cams(r.scopedCache)['far_fit']?.view, cams(r.scopedCache)['far_fit']?.orientationLink], ['FRONT', undefined], 'far_fit keeps FRONT and drops the link');
  } finally { h.close(); }
});

test('a set-teaching edit does not keep the served focus of the old beats', { timeout: 120_000 }, async () => {
  // Once over every configuration (far_fit follows first) and once over half of them (far_fit has its own view).
  for (const [dataset, farCamera] of [['patch-teaching', undefined], ['patch-teaching-alone', { view: 'FRONT', reason: 'Its own view' }]] as const) {
    const steps = camSteps({ focus: [{ part: { occ: ['insert0'] } }] });
    const first = { ...steps.first, camera: { ...steps.first.camera, focus: [{ part: { occ: ['pin'] } }], heads: { '1': { focus: [{ part: { occ: ['opt_a', 'opt_b'] } }] } } } };
    const h = await patchHarness(dataset, { ...steps, first, ...(farCamera ? { far_fit: { title: 'Fit the far pin', camera: farCamera } } : {}) });
    try {
      assert.equal((await h.build(true)).ok, true);
      let patched = 0;
      for (const teaching of [{ batches: [[0], [1]] }, { batches: [[0], [1]], concurrent: [[0, 1]] }, { batches: [[0], [1]] }, { stops: true }, null]) {
        assert.equal((await h.write({ op: 'set-teaching', id: 'first', teaching })).ok, true);
        const r = await scopedThenFull(h);
        if (r.scoped.ms['patch'] !== undefined) patched++;
        assert.equal(r.scopedSha, r.fullSha, `${dataset} ${JSON.stringify(teaching)}: the scoped build is byte-identical to the full compile`);
        assert.deepEqual(r.scopedCache['stepViews'], r.fullCache['stepViews']);
      }
      assert.ok(patched > 0, `${dataset}: some teaching edits patch`);
    } finally { h.close(); }
  }
});

test('validPatchCache accepts the served sequence it was built with and rejects changed bytes or a cache without its configurations', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-valid', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    assert.equal((await h.build(true)).ok, true);
    const { validPatchCache } = await import('../../server/joins/patch.ts');
    const { loadProject } = await import('../../server/joins/project.ts');
    const { readGraphState } = await import('../../server/joins/store.ts');
    const project = await loadProject('patch-valid'), state = readGraphState('patch-valid');
    const valid = () => validPatchCache(project, 'patch-valid', state.graph, state.sha256);
    const ok = must(valid(), 'the fresh cache is valid');
    assert.equal(h.cache()['format'], 'monolith-patch-cache-v2');
    const current = h.cache();
    h.writeCache({ ...current, format: 'monolith-patch-cache-v1' });
    assert.equal(valid(), null, 'a cache written before the v2 hardening');
    h.writeCache(current);
    assert.equal(ok.beforeGraph.rev, state.graph.rev);
    assert.equal(ok.allSamples.length, Object.keys(h.cache()['samples'] as Record<string, string>).length);
    const cache = h.cache(), served = fs.readFileSync(h.servedFile);
    const { samples: _samples, ...withoutSamples } = cache;
    h.writeCache(withoutSamples);
    assert.equal(valid(), null, 'a cache without its configurations');
    h.writeCache(cache);
    assert.notEqual(valid(), null, 'the restored cache is valid again');
    fs.writeFileSync(h.servedFile, Buffer.concat([served, Buffer.from(' ')]));
    assert.equal(valid(), null, 'served bytes that differ from the cache');
    fs.writeFileSync(h.servedFile, served);
    assert.notEqual(valid(), null, 'the restored served sequence is valid again');
  } finally { h.close(); }
});

test('a focus edit onto a part only some builds hold, patched over fewer builds than exist, falls back and keeps every FOCUS_HIDDEN', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-focus-optional', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    assert.equal((await h.build(true)).ok, true);
    assert.equal((await h.write({ op: 'set-camera', id: 'first', camera: { view: 'FRONT+RIGHT+TOP', reason: 'Show the option', focus: [{ part: { occ: ['opt_a'] } }] } })).ok, true);
    const scoped = await h.build();
    assert.ok(scoped.scope && scoped.scope.impactedBuilds < scoped.scope.totalBuilds, 'a scoped build over fewer builds than exist');
    assert.equal(scoped.ms['patch'], undefined, 'the optional focus falls back to the full compile');
    const scopedSha = h.sha(), scopedCache = h.cache();
    await h.build(true);
    assert.equal(scopedSha, h.sha(), 'the fallback matches the full compile');
    const hidden = (cache: Record<string, unknown>) => sortedProblems((cache['baseErrors'] as Problem[]).filter(p => p.code === 'FOCUS_HIDDEN' && p.join === 'first'));
    assert.ok(hidden(h.cache()).some(p => p.includes('"sample":"B Y"')), 'the full compile reports a build the scoped build does not compile');
    assert.deepEqual(hidden(scopedCache), hidden(h.cache()));
  } finally { h.close(); }
});

test('a set-teaching edit on a join aimed at a part only some builds hold matches the full compile on every build', { timeout: 120_000 }, async () => {
  // Teaching is physical, so its patch compiles every build. prep aims at an insert every build holds, or also at an
  // option part only side A builds hold, and either way the patch keeps exactly the findings of the full compile.
  for (const [dataset, focus] of [['patch-teaching-uniform', ['insert0']], ['patch-teaching-optional', ['insert0', 'opt_a']]] as const) {
    const h = await patchHarness(dataset, camSteps({ focus: [{ part: { occ: [...focus] } }] }));
    try {
      assert.equal((await h.build(true)).ok, true);
      assert.equal((await h.write({ op: 'set-teaching', id: 'prep', teaching: { stops: true } })).ok, true);
      const r = await scopedThenFull(h);
      assert.notEqual(r.scoped.ms['patch'], undefined, `${dataset}: the teaching edit patches`);
      assert.equal(r.scopedSha, r.fullSha, `${dataset}: the scoped build is byte-identical to the full compile`);
      for (const list of ['baseErrors', 'baseWarnings', 'checkedErrors', 'checkedWarnings']) assert.deepEqual(sortedProblems(r.scopedCache[list]), sortedProblems(r.fullCache[list]), `${dataset} ${list}`);
    } finally { h.close(); }
  }
});

test('a camera edit on the join a chapter default links to matches the full compile', { timeout: 120_000 }, async () => {
  const steps = { ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }), far_fit: { title: 'Fit the far pin' } };
  const h = await patchHarness('patch-chapter-link', steps, undefined, { Far: { camera: { orientationLink: { join: 'first', transform: 'identity' } } } });
  try {
    assert.equal((await h.build(true)).ok, true);
    const cams = (cache: Record<string, unknown>) => cache['resolvedCameras'] as Record<string, { orientationLink?: { join: string } }>;
    assert.equal(cams(h.cache())['far_fit']?.orientationLink?.join, 'first', 'far_fit links to first through its chapter default');
    for (const view of ['RIGHT', 'FRONT+LEFT+TOP']) {
      assert.equal((await h.write({ op: 'set-camera', id: 'first', camera: { view, reason: 'Turn the first pin' } })).ok, true);
      const r = await scopedThenFull(h);
      assert.equal(r.scopedSha, r.fullSha, `${view}: the scoped build is byte-identical to the full compile`);
      assert.deepEqual(r.scopedCache['resolvedCameras'], r.fullCache['resolvedCameras']);
      assert.deepEqual(r.scopedCache['cameraSlots'], r.fullCache['cameraSlots']);
      assert.deepEqual(r.scopedCache['stepViews'], r.fullCache['stepViews']);
    }
  } finally { h.close(); }
});

test('canPatchSequence refuses a spacing var whose value changed under the same reference', { timeout: 120_000 }, async () => {
  const h = await patchHarness('patch-spacing-var', { ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }), prep: { title: 'Install the insert', spacing: { var: 'gap' } } },
    { gap: { type: 'spacing', value: 5, why: 'Room between the copies' } });
  try {
    const { canPatchSequence } = await import('../../server/joins/patch.ts');
    const { readGraphState } = await import('../../server/joins/store.ts');
    const before = readGraphState('patch-spacing-var').graph, after = structuredClone(before);
    must(after.vars?.['gap'], 'gap').value = 9;
    assert.equal(canPatchSequence(before, after, new Set(before.joins.map(j => j.id))).ok, false);
  } finally { h.close(); }
});

test('dimensioned single-size-per-family projects patch across compile and build, while multi-size families fall back', { timeout: 120_000 }, async () => {
  const dims = [{ id: 'size_x', label: 'Size X', unit: 'mm', min: 12, max: 24, step: 4, default: 16 }];
  const h = await patchHarness('patch-dim-single', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }), undefined, undefined, { dimensions: dims });
  try {
    const { supportsPatchCache } = await import('../../server/joins/patch.ts');
    const { storePaths } = await import('../../server/joins/store.ts');
    assert.equal(supportsPatchCache([{ family: 'a=1' }, { family: 'a=1' }] as never), false, 'duplicate family sizes refuse patch cache');
    assert.equal(supportsPatchCache([{ family: 'a=1' }, { family: 'a=2' }] as never), true, 'one stored size per family allows patch cache');

    const fullCompile = await h.run({ op: 'compile', scope: 'full', arrivals: false });
    assert.equal(fullCompile.ok, true, JSON.stringify(fullCompile.problems ?? fullCompile.error));
    assert.equal((await h.write({ op: 'set-text', id: 'prep', title: 'Update step A' })).ok, true);
    const incCompile = await h.run({ op: 'compile', arrivals: false });
    assert.equal(incCompile.ok, true, JSON.stringify(incCompile.problems ?? incCompile.error));
    assert.notEqual(incCompile.ms['patch'], undefined, 'scoped compile patches on dimensioned single-size project');
    const incSha = crypto.createHash('sha256').update(fs.readFileSync(storePaths('patch-dim-single').sequence)).digest('hex');
    const cleanCompile = await h.run({ op: 'compile', scope: 'full', arrivals: false });
    assert.equal(cleanCompile.ok, true, JSON.stringify(cleanCompile.problems ?? cleanCompile.error));
    assert.equal(cleanCompile.ms['patch'], undefined, 'full compile bypasses patch for release checks');
    const cleanSha = crypto.createHash('sha256').update(fs.readFileSync(storePaths('patch-dim-single').sequence)).digest('hex');
    assert.equal(incSha, cleanSha, 'incremental compile sequence matches clean full compile byte-for-byte');

    assert.equal((await h.build(true)).ok, true);
    assert.equal((await h.write({ op: 'set-camera', id: 'prep', camera: { view: 'RIGHT', reason: 'View step A', focus: [{ part: { occ: ['insert0'] } }] } })).ok, true);
    const r = await scopedThenFull(h);
    assert.notEqual(r.scoped.ms['patch'], undefined, 'dimensioned build patches incrementally');
    assert.equal(r.scopedSha, r.fullSha, 'dimensioned patched build matches full build byte-for-byte');
  } finally { h.close(); }
});

test('a scoped compile that cannot patch refreshes the cache for the next edit', async () => {
  const h = await patchHarness('patch-refresh', camSteps({ focus: [{ part: { occ: ['insert0'] } }] }));
  try {
    const compile = () => h.run({ op: 'compile', arrivals: false });
    assert.equal((await compile()).ok, true);
    const cache = h.cache();
    (cache['checkedWarnings'] as unknown[]).push({ code: 'MOTION_BLOCKED', join: 'prep', sample: 'far=Y,side=B', message: 'Unavailable warning', warning: true });
    h.writeCache(cache);
    assert.equal((await h.write({ op: 'set-camera', id: 'prep', camera: { focus: [{ part: { occ: ['corner0', 'insert0'] } }] } })).ok, true);
    const fallback = await compile();
    assert.equal(fallback.ok, true);
    assert.equal(fallback.scope?.mode, 'scoped');
    assert.equal(fallback.ms['patch'], undefined);
    assert.equal(h.cache()['rev'], fallback.rev);
    assert.equal((await h.write({ op: 'set-text', id: 'prep', title: 'Update step B' })).ok, true);
    assert.notEqual((await compile()).ms['patch'], undefined);
  } finally { h.close(); }
});

test('text-or-view-only edits patch state joins and joins with standing per-sample FOCUS_HIDDEN errors on excluded builds', { timeout: 120_000 }, async () => {
  const steps = {
    ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }),
    first: { title: 'Step one', heads: ['Fit the option'], camera: { view: 'FRONT+RIGHT+TOP', reason: 'Show option A', focus: [{ part: { occ: ['opt_a'] } }] } },
    state_check: { title: 'Confirm state', camera: { view: 'FRONT', reason: 'Show initial state' } },
  };
  const h = await patchHarness('patch-state-standing', steps, undefined, undefined, {
    extraJoins: [{ id: 'state_check', verb: 'state', chapter: 'Bench', base: { result: 'first' } }] as unknown as Graph['joins'],
  });
  try {
    assert.equal((await h.build(true)).ok, true);
    const baseHidden = (h.cache()['baseErrors'] as Problem[]).filter(p => p.code === 'FOCUS_HIDDEN' && p.join === 'first');
    assert.ok(baseHidden.length >= 2, 'standing FOCUS_HIDDEN exists across side B builds');

    assert.equal((await h.write({ op: 'set-text', id: 'first', title: 'Update step one' })).ok, true);
    const r1 = await scopedThenFull(h);
    assert.notEqual(r1.scoped.ms['patch'], undefined, 'title edit on join with standing per-sample FOCUS_HIDDEN patches');
    assert.equal(r1.scopedSha, r1.fullSha, 'title edit sequence matches full compile byte-for-byte');
    for (const list of ['baseErrors', 'baseWarnings', 'untitled', 'checkedErrors', 'checkedWarnings', 'loose']) {
      assert.deepEqual(sortedProblems(r1.scopedCache[list]), sortedProblems(r1.fullCache[list]), `title edit ${list}`);
    }

    assert.equal((await h.write({ op: 'set-camera', id: 'state_check', camera: { view: 'BACK', reason: 'Inspect state from back' } })).ok, true);
    const r2 = await scopedThenFull(h);
    assert.notEqual(r2.scoped.ms['patch'], undefined, 'view edit on state join patches');
    assert.equal(r2.scopedSha, r2.fullSha, 'state join view edit sequence matches full compile byte-for-byte');
    assert.deepEqual(r2.scopedCache['cameraSlots'], r2.fullCache['cameraSlots']);
  } finally { h.close(); }
});

test('disjoint active-slice mechanical edit patches under downstream chained-motion while cross-stage pose changes fall back', { timeout: 120_000 }, async () => {
  const steps = {
    ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }),
    only_a: { title: 'Fit component A' },
    slide_one: { title: 'Slide component A forward' },
    mount_a: { title: 'Install component A on B' },
  };
  const h = await patchHarness('patch-chained-slice', steps, undefined, undefined, {
    extraParts: [
      { occId: 'sa_base', geomId: 'geo_plate', name: 'SideABase', group: 'SideA:1', x: 300, z: 0 },
      { occId: 'sa_item', geomId: 'geo_pin', name: 'SideAItem', group: 'SideA:1', x: 300, z: 8 },
      { occId: 'sa_host', geomId: 'geo_plate', name: 'SideAHost', group: 'SideA:1', x: 300, z: -10 },
    ],
    extraRows: [
      { id: 'sub_sa_base', name: 'sub_sa_base', section: 'PARTS', kind: 'subassembly', occurrences: ['sa_base'], cells: { side: { A: 'need', B: 'out' } } },
      { id: 'sub_sa_item', name: 'sub_sa_item', section: 'PARTS', kind: 'subassembly', occurrences: ['sa_item'], cells: { side: { A: 'need', B: 'out' } } },
      { id: 'sub_sa_host', name: 'sub_sa_host', section: 'PARTS', kind: 'subassembly', occurrences: ['sa_host'], cells: { side: { A: 'need', B: 'out' } } },
    ],
    extraJoins: [
      { id: 'only_a', verb: 'join', chapter: 'SideA', base: { part: { occ: ['sa_base'] } }, inputs: [{ part: { occ: ['sa_item'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'slide_one', verb: 'actuate', chapter: 'Motion', base: { result: 'only_a' }, parts: [{ occ: ['sa_item'] }], returns: false, motion: { kind: 'translate', dir: '+x', distance: 5 } },
      { id: 'mount_a', verb: 'join', chapter: 'Motion', base: { part: { occ: ['sa_host'] } }, inputs: [{ result: 'slide_one', how: { kind: 'place', dir: '+z', distance: 10 } }] },
    ] as unknown as Graph['joins'],
  });
  try {
    assert.equal((await h.build(true)).ok, true);
    const { computeSpatialScope } = await import('../../server/joins/scope.ts');
    const { loadProject } = await import('../../server/joins/project.ts');
    const { readGraphState } = await import('../../server/joins/store.ts');
    const beforeGraph = readGraphState('patch-chained-slice').graph;
    const readFarSteps = () => (JSON.parse(fs.readFileSync(h.servedFile, 'utf8')) as { seq: { steps: { key: string }[] } }).seq.steps.filter(s => s.key.includes('far_fit'));
    const beforeFar = JSON.stringify(readFarSteps());

    assert.equal((await h.write({ op: 'edit', id: 'only_a', set: { inputs: [{ part: { occ: ['sa_item'] }, how: { kind: 'place', dir: '+z', distance: 25 } }] } })).ok, true);
    const rawScope = computeSpatialScope(await loadProject('patch-chained-slice'), beforeGraph, readGraphState('patch-chained-slice').graph, { reason: 'test' });
    assert.deepEqual([rawScope.mode, rawScope.reason], ['full', 'chained-motion'], 'spatial scope hits chained-motion via downstream installed actuates');
    const rSlice = await scopedThenFull(h);
    assert.notEqual(rSlice.scoped.ms['patch'], undefined, 'disjoint active-slice mechanical edit patches under chained-motion');
    assert.equal(rSlice.scoped.scope?.mode, 'scoped', 'patched chained-motion edit reports scoped coverage');
    assert.equal(rSlice.scoped.scope?.impactedBuilds, 2, 'only the 2 side A builds are compiled, skipping side B');
    assert.equal(rSlice.scopedSha, rSlice.fullSha, 'disjoint slice mechanical patch matches full compile byte-for-byte');
    assert.equal(JSON.stringify(readFarSteps()), beforeFar, 'unrelated steps stay unaffected');
    for (const list of ['baseErrors', 'baseWarnings', 'checkedErrors', 'checkedWarnings']) {
      assert.deepEqual(sortedProblems(rSlice.scopedCache[list]), sortedProblems(rSlice.fullCache[list]), `slice ${list}`);
    }

    assert.equal((await h.write({ op: 'edit', id: 'slide_one', set: { motion: { kind: 'translate', dir: '+x', distance: 12 } } })).ok, true);
    const rFallback = await scopedThenFull(h);
    assert.equal(rFallback.scoped.ms['patch'], undefined, 'cross-stage pose-changing actuate falls back safely to full compile');
    assert.equal(rFallback.scopedSha, rFallback.fullSha, 'fallback sequence matches full compile byte-for-byte');

    assert.equal((await h.write({ op: 'set-camera', id: 'only_a', camera: { focus: [{ result: 'rest' }] } })).ok, true);
    assert.equal((await h.build(true)).ok, true);
    assert.equal((await h.write({ op: 'edit', id: 'only_a', set: { inputs: [{ part: { occ: ['sa_item'] }, how: { kind: 'place', dir: '+z', distance: 18 } }] } })).ok, true);
    const rest = await scopedThenFull(h);
    assert.equal(rest.scoped.coverage?.builds ?? rest.scoped.scope?.totalBuilds, 4, 'rest cannot prove an isolated set of builds');
    assert.equal(rest.scopedSha, rest.fullSha);
  } finally { h.close(); }
});

test('cross-stage orientationLink between joins active in disjoint builds patches cleanly with full parity', { timeout: 120_000 }, async () => {
  const steps = {
    ...camSteps({ focus: [{ part: { occ: ['insert0'] } }] }),
    only_a: { title: 'Stage A source', camera: { view: 'FRONT+RIGHT+TOP', reason: 'Source view on side A' } },
    only_b: { title: 'Stage B follower', camera: { orientationLink: { join: 'only_a', transform: 'mirror-yz' } } },
  };
  const h = await patchHarness('patch-disjoint-link', steps, undefined, undefined, {
    extraJoins: [
      { id: 'only_a', verb: 'inspect', chapter: 'OnlyA', parts: [{ occ: ['opt_a'] }] },
      { id: 'only_b', verb: 'inspect', chapter: 'OnlyB', parts: [{ occ: ['opt_b'] }] },
    ] as unknown as Graph['joins'],
  });
  try {
    assert.equal((await h.build(true)).ok, true);
    assert.equal((await h.write({ op: 'set-camera', id: 'only_a', camera: { view: 'BACK+LEFT+TOP', reason: 'Turn source across stages' } })).ok, true);
    const r = await scopedThenFull(h);
    assert.notEqual(r.scoped.ms['patch'], undefined, 'cross-stage link across disjoint builds patches');
    assert.equal(r.scopedSha, r.fullSha, 'cross-stage disjoint link sequence matches full compile byte-for-byte');
    assert.deepEqual(r.scopedCache['resolvedCameras'], r.fullCache['resolvedCameras']);
    assert.deepEqual(r.scopedCache['cameraSlots'], r.fullCache['cameraSlots']);
  } finally { h.close(); }
});
