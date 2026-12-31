// camera-data (camera_data.ts): the frame data the author picks each step's camera from. On a synthetic camera rig and
// mesh library, configurations whose numbers all agree share one group and the measures read what the view shows; on
// the enclosure fixture, every played step answers every cell of its ground with nothing ranked or picked.
//
// Run from the repository root (after the browser build): node tests/server/joins_camera_data.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cameraCells, frameShare, groupConfigs, loadsLike, readCameraData } from '../../server/joins/camera_data.ts';
import type { DataRig } from '../../server/joins/camera_data.ts';
import { rowLooks, type CameraSources, type ViewRow } from '../../server/joins/views.ts';
import { cameraVerdict } from '../../server/frames/camera_contract.ts';
import type { ViewJoinFacts } from '../../server/joins/rest_lint.ts';
import type { Join } from '../../server/joins/model.ts';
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
    return { index: i, key: s.key, world: worldOf(r), view: { r, z, f: false }, target,
      eye: [target[0] + d[0] * distance, target[1] + d[1] * distance, target[2] + d[2] * distance], distance, focus: [...parts(code, i, 1).keys()] };
  };
  return {
    steps: () => SPECS.map(s => ({ key: s.key, title: s.key, stage: 'st', follows: false })), admits: () => true, measurable: () => true,
    previous: (_c, i) => i > 0 ? i - 1 : null, covers: () => [], picture: (code, i) => `${code}|${i}`,
    things: (code, i) => [...parts(code, i, 1).keys()].filter(k => k.startsWith('occ|insert')).map(key => ({ keys: [key], from: 0, to: 1 })),
    scene: (code, i) => { const keys = [...parts(code, i, 1).keys()]; return { start: keys, finish: keys, moving: keys.filter(k => k.startsWith('occ|insert')) }; },
    stop, placements: (code, i, t, keys) => { const all = parts(code, i, t); return keys ? new Map([...all].filter(([k]) => keys.includes(k))) : all; },
  };
}
const facts = (over: Partial<ViewJoinFacts> = {}): ViewJoinFacts => ({ hand: false, bench: false, grounds: false, restReason: '', ...over });
const writtenOn = (step: string): CameraSources => ({ direction: { from: 'written', step }, zoom: { from: 'written', step }, aim: { from: 'everything', step: null } });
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

test('a stage picture that cannot be worked out is a finding of its page, and all other pages keep theirs', () => {
  const steps = readCameraData({ ...rig(), covers: () => [{ stage: 'st', key: 'js_a', parts: { work: 'checks', own: [], added: [] }, stop: () => { throw new Error('no picture'); } }] }, visibility, library, {
    keys: ['js_a', 'js_b'], configs: [{ code: 'A', rig: 'A', plays: () => true }], joinOf: new Map([['js_a', 'a'], ['js_b', 'b']]), facts: new Map(), joins: new Map(), name: k => k, receiversOf: () => [], sourcesOf: writtenOn, playedOnly: true,
  });
  assert.deepEqual(steps.map(({ configs, played, failed }) => [configs, played.length, failed?.map(({ why }) => why)]), [[['A'], 1, ['no picture']], [['A'], 1, undefined]]);
});

test('a moving part of which only a sliver is left at the end is a hint, and one that is gone is a problem', () => {
  /** One lid right above the seated insert, and one that leaves open `left` of the 4 mm along its left side. */
  const seenPast = (left: number): [string[], string[]] => {
    const boxes: [Vec3, Vec3][] = [[[-201.5, -30, 9], [-140, 30, 10]], [[-260, -30, 9], [-201.5, 2 - left, 10]]], own = rig();
    const lids = boxes.map((box, i): [string, MeshPlacements] => [`occ|lid_${i}`, { box, meshes: [{ geomId: `lid_${i}`, matrix: translate([0, 0, 0]), inverse: translate([0, 0, 0]) }], solids: [[...box]] }]);
    const [step] = readCameraData({ ...own, placements: (code, i, t, keys) => new Map([...own.placements(code, i, t, keys), ...(t === 1 && !keys ? lids : [])]), stop: (code, i) => own.stop(code, i, { view: { r: view('GROUND(BOTTOM):TOP'), z: 1, f: 0 } }) }, visibility, geom => { const lid = boxes[Number(/^lid_(\d)$/.exec(geom)?.[1] ?? 9)]; return lid ? boxMesh(...lid) : library(geom); }, {
      keys: ['js_a'], configs: [{ code: 'A', rig: 'A', plays: () => true }], joinOf: new Map([['js_a', 'a']]), facts: new Map(), joins: new Map(), name: k => k.replace(/^occ\|/, ''), receiversOf: () => [], sourcesOf: writtenOn, playedOnly: true,
    });
    const verdict = cameraVerdict([must(step, 'js_a')]), of = (issues: typeof verdict.lint): string[] => issues.filter(({ at }) => at === 'finish').map(({ kind, part, share }) => `${kind} ${part ?? ''} ${share ?? ''}`);
    return [of(verdict.examples), of(verdict.lint)];
  };
  assert.deepEqual([0, 1.5, 3].map(seenPast), [[['mover-hidden-finish insert_a 1'], []], [[], ['mover-nearly-hidden insert_a 0.92']], [[], []]]);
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
    name: k => k.replace(/^occ\|/, ''), receiversOf: () => [], sourcesOf: key => key === 'js_b' ? { direction: { from: 'carried', step: 'js_a' }, zoom: { from: 'carried', step: 'js_a' }, aim: { from: 'carried', step: 'js_a' } } : writtenOn(key),
  });
  const carried = must(must(b, 'js_b').played[0], 'the carried camera');
  assert.deepEqual([carried.direction.from, carried.direction.step, carried.newGround, carried.newUnit], ['carried', 'js_a', true, true]);
  assert.ok(carried.movers && carried.movers.offCentre > 1 && carried.movers.share === 0, `the new insert lands off frame: ${JSON.stringify(carried.movers)}`);
  const own = must(must(b, 'js_b').cells[0]?.measures[0], 'a cell of its own');
  assert.ok(own.movers && own.movers.offCentre < 0.2, `a cell framed on the step centres it: ${JSON.stringify(own.movers)}`);
});

test('where the direction and the zoom of a step come from: written, linked, carried on in its stage or the home view', () => {
  const row = (id: string, stage: string, camera?: ViewRow['camera']): ViewRow => ({ id, stage, label: stage, join: { id }, follower: false, camera });
  const rows = [row('open', 'a'), row('own', 'a', { view: 'FRONT', zoom: 2 }), row('blank', 'a'), row('zoomed', 'a', { zoom: 0.5 }), row('linked', 'b', { orientationLink: { join: 'own', transform: 'identity' } }), row('after', 'b'), row('turned', 'b', { view: 'BACK' })];
  const { looks } = rowLooks(rows);
  assert.deepEqual(looks.map(({ from: { direction, zoom } }, i) => [rows[i]?.id, direction.from, direction.step, zoom.from, zoom.step]), [
    ['open', 'home', 'open', 'home', 'open'], ['own', 'written', 'own', 'written', 'own'], ['blank', 'carried', 'own', 'carried', 'own'], ['zoomed', 'carried', 'own', 'written', 'zoomed'],
    ['linked', 'linked', 'own', 'linked', 'own'], ['after', 'carried', 'linked', 'carried', 'linked'],
    // A direction written without a zoom keeps the zoom carried on, so only its direction is its own.
    ['turned', 'written', 'turned', 'carried', 'linked'],
  ]);
});

test('a page that cannot be measured says why, and hides no other page', () => {
  const base = rig(), steps = readCameraData({ ...base, stop: (code, i, override) => { if (i === 0 && code === 'B') throw new Error('no picture here'); return base.stop(code, i, override); } }, visibility, library, {
    keys: ['js_a', 'js_b'], configs: ['A', 'B'].map(code => ({ code, rig: code, plays: () => true })), joinOf: new Map([['js_a', 'a'], ['js_b', 'b']]), facts: new Map(), joins: new Map(), name: k => k, receiversOf: () => [], sourcesOf: writtenOn, playedOnly: true,
  });
  assert.deepEqual(steps.map(({ played, failed }) => [played.flatMap(({ configs }) => configs), failed]), [[['A'], [{ configs: ['B'], why: 'no picture here' }]], [['A', 'B'], undefined]]);
  const { verdict, examples } = cameraVerdict(steps);
  assert.deepEqual([verdict, examples.filter(({ kind }) => kind === 'unmeasured').map(({ step, configs, why }) => [step, configs, why])], ['fail', [['js_a', ['B'], 'no picture here']]]);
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
  // at everything its stage shows, and so does a copies step, the copies included.
  assert.deepEqual([must(steps[0], 'the first step').played[0]?.direction.from, steps[0]?.played[0]?.aim.from], ['home', 'everything']);
  for (const step of steps.slice(1)) assert.equal(step.played[0]?.direction.from, 'carried', step.key);
  assert.ok(steps.every(step => step.played[0]?.aim.from === 'everything'), JSON.stringify(steps.map(step => step.played[0]?.aim)));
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
    previous: () => null, covers: () => [], picture: (code, i) => `${code}|${i}`, things: () => [{ keys: ['occ|insert_a'], from: 0, to: 1 }],
    scene: () => ({ start: ['occ|beam', 'occ|insert_a'], finish: ['occ|beam', 'occ|insert_a'], moving: ['occ|insert_a'] }),
    stop: (_c, _i, override) => {
      const own = override?.view as { r: Quat; z: number } | undefined;
      const r = own?.r ?? view('GROUND(BOTTOM):FRONT'), z = own?.z ?? 2, d = scorer.viewDirection(r), distance = 200 / z, target: Vec3 = [0, 0, 10];
      return { index: 0, key: 'js_a', world: worldOf(r), view: { r, z, f: false }, target,
        eye: [target[0] + d[0] * distance, target[1] + d[1] * distance, target[2] + d[2] * distance], distance, focus: ['occ|insert_a'] };
    },
    placements: (_c, _i, t, keys) => { const all = tallParts(t); return keys ? new Map([...all].filter(([k]) => keys.includes(k))) : all; },
  };
  const [cutStep] = readCameraData(cutRig, visibility, tallLibrary, {
    keys: ['js_a'], configs: [{ code: 'A', rig: 'A', plays: () => true }],
    joinOf: new Map([['js_a', 'a']]), facts: new Map([['a', facts()]]), joins: new Map(),
    name: k => k.replace(/^occ\|/, ''), receiversOf: () => ['occ|beam'], sourcesOf: writtenOn,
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

  const afterWhen = structuredClone(beforeGraph);
  must(afterWhen.joins[3]?.inputs?.[0], 'the trim').when = { name: 'bracket' };
  assert.deepEqual(staleCamerasOf(beforeGraph, afterWhen, camModel, ['d'], []), [{ join: 'd', chapter: 'S2', reasons: ['parts'] }], 'an input kept to other builds');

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
      sample: { key: 'A' },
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
      sample: { key: 'A' },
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
