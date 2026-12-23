// What the other parts hide of a part, as seen by a camera of the Builder. A part in a pocket is inside the box of what holds it from every
// side, so only the surfaces can tell from where it is seen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { gizmoView, groundViews } from '../../core/gizmo-views.ts';
import { HIDDEN_PART } from '../../server/frames/camera_contract.ts';
import * as frame from '../../server/frames/camera_frame.ts';
import { ISO, unit, type Quat, type Vec3 } from '../../server/frames/camera_path.ts';
import { CameraFrame, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, rayTriangleDistance, type Triangle } from '../../server/frames/check_camera_frames.ts';
import { EXPOSED_END_ASPECT, VISIBILITY_GRID, VISIBILITY_HITS, exposedEnd, framedShare, meshHiddenShare, meshTree, nearestHit, partHit, stopCamera, type MeshScene, type PlacedMesh } from '../../server/frames/mesh_visibility.ts';
import { numberValueOf } from '../../server/json_value.ts';

const IDENTITY = new THREE.Matrix4().toArray(), dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const is = (actual: number | undefined, expected: number, by = 1e-9) => { assert.ok(Math.abs(Number(actual) - expected) < by, `${String(actual)} is not ${String(expected)}`); };
interface Solid { tris: Triangle[]; box: [Vec3, Vec3]; corners?: Vec3[] }
const boundsOf = (points: Vec3[]): [Vec3, Vec3] => [Math.min, Math.max].map(pick => [0, 1, 2].map(i => pick(...points.map(p => p[i] as number))) as Vec3) as [Vec3, Vec3];
const solid = (tris: Triangle[]): Solid => ({ tris, box: boundsOf(tris.flat()) });
/** A box without the sides named in `open`, its corners put where `place` says. */
function block(lo: Vec3, hi: Vec3, open = '', place = (...at: Vec3): Vec3 => at): Solid {
  const c = (i: number): Vec3 => place((i & 1 ? hi : lo)[0], (i & 2 ? hi : lo)[1], (i & 4 ? hi : lo)[2]), sides = { '-x': [0, 2, 6, 4], '+x': [1, 3, 7, 5], '-y': [0, 1, 5, 4], '+y': [2, 3, 7, 6], '-z': [0, 1, 3, 2], '+z': [4, 5, 7, 6] };
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(c);
  return { tris: Object.entries(sides).filter(([name]) => !open.includes(name)).flatMap(([, [a = 0, b = 0, d = 0, e = 0]]): Triangle[] => [[c(a), c(b), c(d)], [c(a), c(d), c(e)]]), box: boundsOf(corners), corners };
}
const placed = (tris: Triangle[], inverse = IDENTITY): PlacedMesh => ({ tree: meshTree(tris.flat(2)), inverse });
function scene(parts: Record<string, Solid>, withCorners = false): MeshScene {
  const meshes = new Map(Object.entries(parts).map(([key, { tris }]) => [key, [placed(tris)]]));
  return { boxes: new Map(Object.entries(parts).map(([key, { box }]) => [key, box])), meshes: key => meshes.get(key) ?? null, ...(withCorners && { corners: (key: string) => parts[key]?.corners ?? null }) };
}
/** The camera of the Builder 200 mm out, looking at the origin from this side. There the frame reaches 84 mm across and 63 mm up. */
function from(dir: Vec3, projection: 'perspective' | 'orthographic' = 'perspective') {
  const { x, y, z, w } = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...unit(dir)), new THREE.Vector3(...ISO));
  return stopCamera({ eye: unit(dir).map(v => v * 200) as Vec3, target: [0, 0, 0], world: [x, y, z, w], projection });
}
/** The camera on this view of the cube, for work that rests on its right side. */
function onView(name: string) {
  assert.ok(groundViews('RIGHT').includes(name));
  const { x, y, z, w } = new THREE.Quaternion(...gizmoView(name) as Quat).multiply(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2)), turn = new THREE.Quaternion(x, y, z, w).invert();
  const eye = new THREE.Vector3(...ISO).multiplyScalar(200);
  return { turn, eye, camera: stopCamera({ eye: eye.clone().applyQuaternion(turn).toArray(), target: [0, 0, 0], world: [x, y, z, w] }) };
}
/** What a camera is made of, to make another with something changed. */
const fields = (camera: CameraFrame) => Object.fromEntries(Object.entries(camera)) as unknown as ConstructorParameters<typeof CameraFrame>[0];
/** Points given along the right, the up and the outward direction of a camera. */
const seenBy = ({ right, up, outward }: Pick<CameraFrame, 'right' | 'up' | 'outward'>) => (r: number, u: number, o: number): Vec3 => [0, 1, 2].map(i => Number(right[i]) * r + Number(up[i]) * u + Number(outward[i]) * o) as Vec3;
const sheet = (at: (r: number, u: number, o: number) => Vec3, r0: number, r1: number, u0: number, u1: number, o: number) => { const [a, b, c, d] = [at(r0, u0, o), at(r1, u0, o), at(r1, u1, o), at(r0, u1, o)]; return solid([[a, b, c], [a, c, d]]); };

// A block with a pocket that opens up, its rim as four strips, and a nut that sits in the pocket.
const RIM = '-x+x-y+y-z', holder = solid([block([-10, -10, -10], [10, 10, 10], '+z'), block([-4, -4, 4], [4, 4, 10], '+z'), block([-10, -10, 10], [10, -4, 10], RIM), block([-10, 4, 10], [10, 10, 10], RIM), block([-10, -4, 10], [-4, 4, 10], RIM), block([4, -4, 10], [10, 4, 10], RIM)].flatMap(({ tris }) => tris));
const nut = block([-3.5, -3.5, 5], [3.5, 3.5, 9.5]);

test('a nut in a pocket is seen from the side the pocket opens to, and from no other', () => {
  const [down, slanted, below, side] = ([[0, 0, 1], [0.3, -0.4, 1], [0.3, -0.4, -1], [1, 0, 0.05]] as Vec3[]).map(dir => meshHiddenShare(from(dir), 'nut', ['holder'], scene({ holder, nut })));
  assert.ok([slanted, below].every(seen => seen && seen.rays >= VISIBILITY_HITS));
  assert.deepEqual([down?.share, Number(slanted?.share) < 0.5, below?.share, side?.share], [0, true, 1, 1]);
});
test('a part with nothing before it is seen whole, and one without a surface or out of the frame is not measured', () => {
  const up = from([0, 0, 1]);
  assert.deepEqual(meshHiddenShare(up, 'nut', ['holder'], scene({ nut })), { share: 0, rays: 0 });
  assert.equal(meshHiddenShare(up, 'belt', [], { boxes: new Map([['belt', nut.box]]), meshes: () => null }), null);
  assert.equal(meshHiddenShare(up, 'far', ['holder'], scene({ far: block([500, 500, 0], [510, 510, 10]), holder })), null);
});
test('a thin part is looked at more finely until enough rays meet it', () => {
  const rod = solid([[[-20, -20, 0], [20, 20, 0], [21.4, 18.6, 0]], [[-20, -20, 0], [21.4, 18.6, 0], [-18.6, -21.4, 0]]]), seen = meshHiddenShare(from([0, 0, 1]), 'rod', ['plate'], scene({ rod, plate: block([-1, -30, 2], [1, 30, 3]) }));
  assert.ok(seen && seen.rays >= VISIBILITY_HITS && seen.rays > VISIBILITY_GRID && seen.share > 0 && seen.share < 0.15, JSON.stringify(seen));
});
test('a part that reaches behind the camera still hides what is behind it', () => {
  const panel = solid([[[-50, -50, -50], [50, -50, 250], [50, 50, 250]], [[-50, -50, -50], [50, 50, 250], [-50, 50, -50]]]), seen = meshHiddenShare(from([0, 0, 1]), 'nut', ['panel'], scene({ panel, nut }));
  is(partHit([0, 0, 200], [0, 0, -1], [placed(panel.tris)]) ?? 0, 100);
  assert.ok(seen && seen.rays >= VISIBILITY_HITS && seen.share > 0.9, JSON.stringify(seen));
});
test('the camera stands and is turned as in the Builder', () => {
  const { camera, eye, turn } = onView('TOP@R90'), three = new THREE.PerspectiveCamera();
  three.position.copy(eye); three.lookAt(0, 0, 0); three.updateMatrixWorld(true);
  for (const [i, own] of [camera.right, camera.up, camera.outward].entries()) new THREE.Vector3().setFromMatrixColumn(three.matrixWorld, i).applyQuaternion(turn).toArray().forEach((v, axis) => { is(own[axis], v); });
  // A bar up the screen, longer than the frame is high but not than it is wide, with a plate before the end the frame cuts off.
  const at = seenBy(camera), strip = scene({ bar: sheet(at, -2, 2, -84, 84, 0), plate: sheet(at, -4, 4, 64, 90, 2) });
  assert.equal(meshHiddenShare(camera, 'bar', ['plate'], strip)?.share, 0);
  const turned = new CameraFrame({ ...fields(camera), right: camera.up, up: camera.right.map(v => -v) as Vec3 });
  assert.ok(Number(meshHiddenShare(turned, 'bar', ['plate'], strip)?.share) > 0, 'a quarter turn would see the whole bar');
});
test('of a strip the frame cuts, only what the reader sees counts', () => {
  const { camera } = onView('FRONT+TOP spin-right'), { outward } = camera, right = unit([-outward[1], outward[0], 0]), up = new THREE.Vector3(...outward).cross(new THREE.Vector3(...right)).toArray(), at = seenBy({ right, up, outward });
  for (const [length, width, high, cut] of [[300, 10, 80, 0], [1000, 20, 80, 20]] as const) {
    let seen = 0, hidden = 0;
    for (let i = 0; i < 1500; i++) for (let j = 0; j < 60; j++) {
      const x = length * ((i + 0.5) / 1500 - 0.5), p = at(x, high + width * ((j + 0.5) / 60 - 0.5), 0);
      if (Math.abs(dot(p, camera.right)) > 200 * REFERENCE_TAN_HALF_H || Math.abs(dot(p, camera.up)) > 200 * REFERENCE_TAN_HALF_V) continue;
      seen++;
      if (x * 0.99 >= cut) hidden++;
    }
    const measured = meshHiddenShare(camera, 'strip', ['plate'], scene({ strip: sheet(at, -length / 2, length / 2, high - width / 2, high + width / 2, 0), plate: sheet(at, cut, 2000, -1000, 1000, 2) }));
    assert.ok(measured && measured.rays >= VISIBILITY_HITS);
    is(measured.share, hidden / seen, 0.05);
  }
});
test('how much of a part is in the frame is read from its corners, or from its box when it has none', () => {
  const eye = from([0, 0, 1]), at = seenBy(eye), own = (lo: Vec3, hi: Vec3, place = at) => block(lo, hi, '', place), share = (part: Solid, corners = true) => framedShare(eye, 'part', scene({ part }, corners));
  assert.deepEqual([share(own([200, -3, -3], [206, 3, 3])), share(own([-10, -10, 250], [10, 10, 260]))], [0, 0], 'beside the frame, and behind the camera');
  const strip = share(own([-150, -3, -1], [150, 3, 1]));
  assert.ok(strip > 0.5 && strip < 0.6, String(strip));
  // A rod turned towards the camera: its corners are in the frame, the box around it is not.
  const rod = own([-70.7, -2, -2], [70.7, 2, 2], (r, u, o) => at(-30 + (r - o) * Math.SQRT1_2, u, (r + o) * Math.SQRT1_2));
  assert.deepEqual([share(rod), share(rod, false) < 0.95], [1, true]);
});
test('without depth a far part is where it is drawn, and a part of the same size hides it', () => {
  const [deep, flat] = [from([0, 0, 1]), from([0, 0, 1], 'orthographic')], at = seenBy(deep), own = (lo: Vec3, hi: Vec3) => block(lo, hi, '', at);
  const far = scene({ part: own([100, -5, -200], [110, 5, -190]) }, true), behind = scene({ back: own([20, -5, -150], [30, 5, -140]), front: own([20, -5, 50], [30, 5, 60]) }, true);
  assert.deepEqual([deep.orthographic, flat.orthographic, framedShare(deep, 'part', far), framedShare(flat, 'part', far)], [false, true, 1, 0]);
  assert.ok(Number(meshHiddenShare(flat, 'back', ['front'], behind)?.share) >= 0.99);
  assert.ok(Number(meshHiddenShare(deep, 'back', ['front'], behind)?.share) < 0.2);
});
test('the nearest surface is found as by asking every triangle, also of a part that was moved', () => {
  const tris = [block([-10, -10, -10], [10, 10, 10]), block([20, -5, -5], [30, 5, 5]), block([-40, 0, 0], [-35, 30, 2])].flatMap(part => part.tris), tree = meshTree(tris.flat(2), 2);
  let seed = 7;
  const random = (size: number): Vec3 => [0, 1, 2].map(() => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * size) as Vec3;
  for (let i = 0; i < 300; i++) {
    const eye = random(200), to = random(40), way = unit([0, 1, 2].map(axis => Number(to[axis]) - Number(eye[axis])));
    assert.equal(nearestHit(eye, way, tree), rayTriangleDistance(eye, way, tris.flat(2)));
  }
  const moved = [placed(block([-1, -1, -1], [1, 1, 1]).tris, new THREE.Matrix4().makeTranslation(-100, 0, 0).toArray())], down: Vec3 = [0, 0, -1];
  is(partHit([100, 0, 50], down, moved) ?? 0, 49);
  assert.deepEqual([partHit([0, 0, 50], down, moved), partHit([100, 0, 50], down, moved, 40)], [null, null]);
});
test('a screw that is in is judged by its head, which only one side sees', () => {
  const plate = block([-20, -20, 0], [20, 20, 6]), above = block([-10, -10, 6], [10, 10, 40]), screw = solid([...block([-3, -3, -2], [3, 3, 0]).tris, ...block([-1.5, -1.5, 0], [1.5, 1.5, 30]).tris]), all = scene({ plate, above, screw });
  const head = exposedEnd(screw.box, [0, 0, 12]) ?? undefined;
  assert.deepEqual([head, exposedEnd(screw.box, [0, 0, -12])?.[0][2]], [[[-3, -3, -2], [3, 3, 1]], 27], 'the end that went in last');
  assert.deepEqual([exposedEnd(plate.box, [0, 0, 12]), exposedEnd([[0, 0, 0], [6, 6, 6 * EXPOSED_END_ASPECT - 0.1]], [0, 0, 1]), exposedEnd(screw.box, [1, 1, 1])], [null, null, null], 'not of a part that is not long, nor of one that came in at an angle');
  const hidden = (z: number, only?: [Vec3, Vec3]) => Number(meshHiddenShare(from([0.4, -0.5, z]), 'screw', ['plate', 'above'], all, only)?.share) >= HIDDEN_PART;
  assert.deepEqual([hidden(-1), hidden(-1, head), hidden(1, head)], [true, false, true]);
});

test('the numbers of the frame: shares, middles, unions of boxes and the way up', () => {
  const n = (of: Record<string, unknown>, ...names: string[]) => names.map(name => of[name] === null ? null : numberValueOf(of[name])), half = Math.SQRT1_2, near = frame.NEAR;
  for (const [turn, up] of [[[], [0, 1, 0]], [[half, 0, 0, half], [0, 0, -1]], [[0, half, 0, half], [0, 1, 0]], [[0, 0, half, half], [1, 0, 0]]] as const) up.forEach((v, i) => { is(frame.upOf(turn)[i], v); });
  is(Math.hypot(...frame.upOf([0.2, 0.3, 0.4, Math.sqrt(1 - 0.29)])), 1);
  for (const bad of ['0.29', '8.01', 'Infinity', 'NaN']) assert.throws(() => frame.parseAspect(bad), /between 0.3 and 8|must be W:H/, bad);
  for (const bad of ['-1:2', '1:-2']) assert.throws(() => frame.parseAspect(bad), /must be W:H/, bad);
  assert.deepEqual(['0.3', '8'].map(frame.parseAspect), [0.3, 8]);
  assert.deepEqual([0, 1, 7].map(i => frame.bboxCorners([[1, 2, 3], [4, 5, 6]])[i]), [[1, 2, 3], [4, 2, 3], [4, 5, 6]]);
  assert.deepEqual(frame.transformPoint([1, 2, 3], [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 10, 20, 30, 1]), [12, 26, 42]);
  assert.deepEqual([[-0.5, 0, 0.5, 1], [0.5, 0.5, 0.5, 0.5], [-0.1, 0.5, -0.1, 0.5], [0, 1.1, 0, 1.1], [0, 0, 0, 1]].map(rect => frame.inFrameShare(rect as never)), [0.5, 1, 0, 0, 1]);
  const seen = (...points: Vec3[]) => frame.projectedMetrics(points);
  assert.deepEqual([seen().screenBox, seen([0.5, 0.5, near], [NaN, 0.5, 10]).screenBox, seen([2, 2, 10], [3, 3, 20]).clippedScreenBox], [null, null, null], 'too near, and beside the frame');
  const odd = n(seen([-0.5, 0.2, 30], [0.5, 0.8, 10], [1.2, 0.5, 20]), 'depth', 'cornerInFrameFraction', 'inFrameFraction');
  assert.deepEqual([odd[0], n(seen([0.2, 0.2, 10], [0.4, 0.4, 20], [0.6, 0.6, 40], [0.8, 0.8, 30]), 'depth'), n(seen([0.5, 0.2, 10], [0.5, 0.8, 10]), 'inFrameFraction')], [20, [25], [0]]);
  is(Number(odd[1]), 1 / 3, 1e-6); is(Number(odd[2]), 1 / 1.7, 1e-6);
  const all = frame.aggregateMetrics([{ screenBox: [0.1, 0.2, 0.5, 0.6], depth: 10, depthRank: 3 }, { screenBox: [0.3, 0.1, 0.9, 0.8], depth: 30, depthRank: 1 }, { screenBox: null, depth: 99 }]), ranks = ['depth', 'depthRank', 'nearestDepthRank'];
  assert.deepEqual([(all.screenBox as unknown[]).map(numberValueOf), n(all, ...ranks), n(frame.aggregateMetrics([{ screenBox: [0.2, 0.2, 0.4, 0.4] }]), ...ranks), frame.aggregateMetrics([{ screenBox: null }]).screenBox], [[0.1, 0.1, 0.9, 0.8], [20, 2, 1], [null, null, null], null]);
  assert.deepEqual([frame.cornerDepths({ cornersNormalized: [[0, 0, 5], [0, 0, NaN], [0, 0, 2]], depth: 9 }, Math.min), frame.cornerDepths({ cornersNormalized: [], depth: 9 }, Math.min)], [2, 9]);
  const outward: Vec3 = [1 / 3, 2 / 3, 2 / 3], right: Vec3 = [0, -half, half], up = [4, -1, -1].map(v => v * half / 3) as Vec3, [eye, way] = frame.rayForFrame(new CameraFrame({ ...fields(from([0, 0, 1], 'orthographic')), target: [0, 0, 0], position: outward.map(v => v * 200) as Vec3, right, up, outward }), 0.75, 0.25);
  way.forEach((v, i) => { is(v, -Number(outward[i])); });
  is(dot(eye, right), 100 * REFERENCE_TAN_HALF_H); is(dot(eye, up), 100 * REFERENCE_TAN_HALF_V); is(dot(eye, outward), 200 + frame.FAR);
  for (const [rects, within, area] of [[[], undefined, 0], [[[2, 2, 3, 3]], [0, 0, 1, 1], 0], [[[0, 0, 2, 2], [1, 0.5, 3, 1.5], [0, 3, 2, 4], [5, 0, 6, 1]], undefined, 8], [[[-1, -1, 0.5, 2], [0, 0, 2, 0.5]], [0, 0, 1, 1], 0.75]] as const) is(frame.rectUnionArea(rects, within), area);
});
