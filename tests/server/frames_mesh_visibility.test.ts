// What the shown parts' meshes hide of a part in a candidate camera (server/frames/mesh_visibility.ts), the hidden
// terms of propose-camera (server/joins/render.ts proposeJoinCameras). A part seated in a pocket is inside its
// receiver's box from every side, so the box measure cannot tell the side the pocket opens to. The meshes can.
//
// Run from the repository root: node tests/server/frames_mesh_visibility.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPOSED_END_ASPECT, VISIBILITY_GRID, VISIBILITY_HITS, exposedEnd, framedShare, meshHiddenShare, meshTree, nearestHit, partHit, stopCamera } from '../../server/frames/mesh_visibility.ts';
import type { MeshScene, PlacedMesh } from '../../server/frames/mesh_visibility.ts';
import { HIDDEN_PART } from '../../server/frames/camera_contract.ts';
import { rayTriangleDistance } from '../../server/frames/check_camera_frames.ts';
import type { Triangle } from '../../server/frames/check_camera_frames.ts';
import { ISO, unit } from '../../server/frames/camera_path.ts';
import type { Quat, Vec3 } from '../../server/frames/camera_path.ts';
import { gizmoView, groundViews } from '../../core/gizmo-views.ts';
import { CameraFrame, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V } from '../../server/frames/check_camera_frames.ts';
import * as THREE from 'three';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** The faces of a box as triangles, two each, without the faces named in `open` (+x -x +y -y +z -z). */
function box(lo: Vec3, hi: Vec3, open: string[] = []): Triangle[] {
  const corner = (x: number, y: number, z: number): Vec3 => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
  const faces: [string, Vec3, Vec3, Vec3, Vec3][] = [
    ['-x', corner(0, 0, 0), corner(0, 1, 0), corner(0, 1, 1), corner(0, 0, 1)], ['+x', corner(1, 0, 0), corner(1, 1, 0), corner(1, 1, 1), corner(1, 0, 1)],
    ['-y', corner(0, 0, 0), corner(1, 0, 0), corner(1, 0, 1), corner(0, 0, 1)], ['+y', corner(0, 1, 0), corner(1, 1, 0), corner(1, 1, 1), corner(0, 1, 1)],
    ['-z', corner(0, 0, 0), corner(1, 0, 0), corner(1, 1, 0), corner(0, 1, 0)], ['+z', corner(0, 0, 1), corner(1, 0, 1), corner(1, 1, 1), corner(0, 1, 1)],
  ];
  return faces.filter(([name]) => !open.includes(name)).flatMap(([, a, b, c, d]): Triangle[] => [[a, b, c], [a, c, d]]);
}
/** A scene of parts at rest (their triangles already in the model frame). */
function scene(parts: Record<string, { tris: Triangle[]; box: [Vec3, Vec3] }>): MeshScene {
  const placed = new Map(Object.entries(parts).map(([key, part]): [string, PlacedMesh[]] => [key, [{ tree: meshTree(part.tris.flat(2)), inverse: IDENTITY }]]));
  return { boxes: new Map(Object.entries(parts).map(([key, part]) => [key, part.box])), meshes: key => placed.get(key) ?? null };
}
/** The Builder's camera 200 mm out along `dir` from the origin. */
/** The model's turn that puts the model direction `dir` where the Builder's fixed camera stands (shortest arc to ISO). */
function facing(dir: Vec3): Quat {
  const a = unit(dir), axis: Vec3 = [a[1] * ISO[2] - a[2] * ISO[1], a[2] * ISO[0] - a[0] * ISO[2], a[0] * ISO[1] - a[1] * ISO[0]];
  const q: Quat = [...axis, 1 + a[0] * ISO[0] + a[1] * ISO[1] + a[2] * ISO[2]], n = Math.hypot(...q);
  return q.map(v => v / n) as Quat;
}
const from = (dir: Vec3) => { const d = unit(dir); return stopCamera({ eye: d.map(v => v * 200) as Vec3, target: [0, 0, 0], world: facing(d) }); };

// A 20 mm block with a pocket 8 mm wide and 6 mm deep, open at +z, and a nut seated in it (flush with the top face).
const block = { tris: [...box([-10, -10, -10], [10, 10, 10], ['+z']), ...box([-4, -4, 4], [4, 4, 10], ['+z']).map(([a, b, c]): Triangle => [a, c, b]),
  // The top face around the pocket opening, as four strips.
  ...box([-10, -10, 10], [10, -4, 10], ['-x', '+x', '-y', '+y', '-z']), ...box([-10, 4, 10], [10, 10, 10], ['-x', '+x', '-y', '+y', '-z']),
  ...box([-10, -4, 10], [-4, 4, 10], ['-x', '+x', '-y', '+y', '-z']), ...box([4, -4, 10], [10, 4, 10], ['-x', '+x', '-y', '+y', '-z'])],
box: [[-10, -10, -10], [10, 10, 10]] as [Vec3, Vec3] };
const nut = { tris: box([-3.5, -3.5, 5], [3.5, 3.5, 9.5]), box: [[-3.5, -3.5, 5], [3.5, 3.5, 9.5]] as [Vec3, Vec3] };
const seated = scene({ block, nut });

test('a nut seated in a pocket: the meshes see it from the side the pocket opens to', () => {
  const above: Vec3 = [0.3, -0.4, 1], below: Vec3 = [0.3, -0.4, -1];
  const open = meshHiddenShare(from(above), 'nut', ['block'], seated), closed = meshHiddenShare(from(below), 'nut', ['block'], seated);
  assert.ok(open && closed, 'both views measured');
  assert.ok(open.rays >= VISIBILITY_HITS && closed.rays >= VISIBILITY_HITS, `${open.rays} and ${closed.rays} rays met the nut`);
  assert.ok(open.share < 0.5, `seen through the opening: ${open.share}`);
  assert.equal(closed.share, 1, 'hidden from below');
  const side = meshHiddenShare(from([1, 0, 0.05]), 'nut', ['block'], seated);
  assert.equal(side?.share, 1, 'hidden from the side, through the block wall');
  assert.equal(meshHiddenShare(from([0, 0, 1]), 'nut', ['block'], seated)?.share, 0, 'straight down the pocket');
});

test('a thin part that fills little of its screen box is sampled finer, until enough rays meet it', () => {
  // A 2 mm rod along the diagonal of a 40 mm square: the first grid meets it a handful of times at most.
  const rod: Triangle[] = [[[-20, -20, 0], [20, 20, 0], [21.4, 18.6, 0]], [[-20, -20, 0], [21.4, 18.6, 0], [-18.6, -21.4, 0]]];
  const plate = { tris: box([-1, -30, 2], [1, 30, 3]), box: [[-1, -30, 2], [1, 30, 3]] as [Vec3, Vec3] };
  const thin = scene({ rod: { tris: rod, box: [[-20, -21.4, 0], [21.4, 20, 0.01]] }, plate });
  const share = meshHiddenShare(from([0, 0, 1]), 'rod', ['plate'], thin);
  assert.ok(share && share.rays >= VISIBILITY_HITS && share.rays > VISIBILITY_GRID, JSON.stringify(share));
  // The plate covers the 2 mm of the rod's 57 mm that pass under it, within the sampling.
  assert.ok(share.share > 0 && share.share < 0.15, JSON.stringify(share));
});

test('the camera is the Builder\'s: its basis carried into the model by the stop\'s turn, roll included', () => {
  // TOP@R90 for work resting on its RIGHT face: the model turned by the view and the Z-up pivot, as the rig reports it.
  assert.ok(groundViews('RIGHT').includes('TOP@R90'), 'a candidate for work resting on RIGHT');
  const pivot: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], r = gizmoView('TOP@R90');
  assert.ok(r);
  const world = new THREE.Quaternion(...r).multiply(new THREE.Quaternion(...pivot));
  // The Builder's camera: at ISO from the target, looking at it, world +Y up.
  const eyeWorld = new THREE.Vector3(...ISO).multiplyScalar(200), three = new THREE.PerspectiveCamera(35, 4 / 3, 0.1, 8000);
  three.position.copy(eyeWorld); three.up.set(0, 1, 0); three.lookAt(0, 0, 0); three.updateMatrixWorld(true);
  const toModel = world.clone().invert(), column = (i: number): Vec3 => new THREE.Vector3().setFromMatrixColumn(three.matrixWorld, i).applyQuaternion(toModel).toArray();
  const eye = eyeWorld.clone().applyQuaternion(toModel).toArray();
  const camera = stopCamera({ eye, target: [0, 0, 0], world: [world.x, world.y, world.z, world.w] });
  for (const [ours, theirs] of [[camera.right, column(0)], [camera.up, column(1)], [camera.outward, column(2)]] as const) {
    ours.forEach((v, i) => assert.ok(Math.abs(v - (theirs[i] ?? NaN)) < 1e-9, `${ours.join(',')} against ${theirs.join(',')}`));
  }
  // A bar along the screen's vertical, longer than the 4:3 frame is high but no longer than it is wide, with a plate in
  // front of its end. In the Builder's frame the plate covers only what the frame clips off: nothing is hidden. The same
  // camera turned a quarter about its axis (the model-up basis this replaced, for this view) frames the whole bar and
  // reads the plate.
  const along = (u: number, w: number, depth: number): Vec3 => [0, 1, 2].map(i => (camera.up[i] ?? NaN) * u + (camera.right[i] ?? NaN) * w + (camera.outward[i] ?? NaN) * depth) as Vec3;
  const quad = (u0: number, u1: number, w: number, depth: number): Triangle[] => {
    const a = along(u0, -w, depth), b = along(u1, -w, depth), c = along(u1, w, depth), d = along(u0, w, depth);
    return [[a, b, c], [a, c, d]];
  };
  const bounds = (tris: Triangle[]): [Vec3, Vec3] => {
    const points = tris.flat(), low = (i: 0 | 1 | 2) => Math.min(...points.map(p => p[i])), high = (i: 0 | 1 | 2) => Math.max(...points.map(p => p[i]));
    return [[low(0), low(1), low(2)], [high(0), high(1), high(2)]];
  };
  // At 200 mm the frame reaches 63 mm up and 84 mm across. The plate, 2 mm nearer, starts beyond 63 mm on screen.
  const bar = quad(-84, 84, 2, 0), plate = quad(64, 90, 4, 2);
  const strip = scene({ bar: { tris: bar, box: bounds(bar) }, plate: { tris: plate, box: bounds(plate) } });
  assert.equal(meshHiddenShare(camera, 'bar', ['plate'], strip)?.share, 0, 'the plate is outside the 4:3 frame');
  // The model-up basis (its vertical, or +Y looking along it) stands a quarter turn from the Builder's here.
  const o = camera.outward, hint: Vec3 = Math.abs(o[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], modelRight = unit([hint[1] * o[2] - hint[2] * o[1], hint[2] * o[0] - hint[0] * o[2], hint[0] * o[1] - hint[1] * o[0]]);
  assert.ok(Math.abs(modelRight[0] * camera.right[0] + modelRight[1] * camera.right[1] + modelRight[2] * camera.right[2]) < 1e-6);
  const { target, position, outward, aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin } = camera;
  const rolled = new CameraFrame({ target, position, outward, aspect, fovDegrees, tanVertical, tanHorizontal, distance, zoom, margin, right: camera.up, up: camera.right.map(v => -v) as Vec3 });
  assert.ok((meshHiddenShare(rolled, 'bar', ['plate'], strip)?.share ?? 0) > 0, 'a quarter turn frames the bar end under the plate');
});

test('a long strip the frame cuts is sampled over what the reader sees of it, close to dense sampling', () => {
  // RIGHT-ground FRONT+TOP spin-right (a selectable view), 200 mm out. Strips laid across the model-roll screen, far
  // longer than the frame is wide, under a plate 2 mm nearer that covers them from `cut` on.
  const name = 'FRONT+TOP spin-right';
  assert.ok(groundViews('RIGHT').includes(name));
  const pivot: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], r = gizmoView(name);
  assert.ok(r);
  const turn = new THREE.Quaternion(...r).multiply(new THREE.Quaternion(...pivot)), world: Quat = [turn.x, turn.y, turn.z, turn.w];
  const o = new THREE.Vector3(...ISO).applyQuaternion(turn.clone().invert()).toArray();
  const camera = stopCamera({ world, eye: o.map(v => v * 200) as Vec3, target: [0, 0, 0] });
  const right = unit([0 * o[2] - 1 * o[1], 1 * o[0] - 0 * o[2], 0 * o[1] - 0 * o[0]]);
  const up: Vec3 = [o[1] * right[2] - o[2] * right[1], o[2] * right[0] - o[0] * right[2], o[0] * right[1] - o[1] * right[0]];
  const point = (x: number, y: number, z: number): Vec3 => [0, 1, 2].map(i => (right[i] ?? NaN) * x + (up[i] ?? NaN) * y + (o[i] ?? NaN) * z) as Vec3;
  const quad = (x0: number, y0: number, x1: number, y1: number, z: number): Triangle[] => {
    const a = point(x0, y0, z), b = point(x1, y0, z), c = point(x1, y1, z), d = point(x0, y1, z);
    return [[a, b, c], [a, c, d]];
  };
  const bounds = (tris: Triangle[]): [Vec3, Vec3] => {
    const points = tris.flat(), low = (i: 0 | 1 | 2) => Math.min(...points.map(p => p[i])), high = (i: 0 | 1 | 2) => Math.max(...points.map(p => p[i]));
    return [[low(0), low(1), low(2)], [high(0), high(1), high(2)]];
  };
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const [length, width, cy, cut] of [[300, 10, 80, 0], [1000, 20, 80, 20]] as const) {
    const x0 = -length / 2, x1 = length / 2, y0 = cy - width / 2, y1 = cy + width / 2;
    const strip = quad(x0, y0, x1, y1, 0), plate = quad(cut, -1000, 2000, 1000, 2);
    const cut2 = scene({ strip: { tris: strip, box: bounds(strip) }, plate: { tris: plate, box: bounds(plate) } });
    // Dense: the strip's points inside the reader's frame, hidden where the plate's shadow from the eye covers them.
    let seen = 0, hidden = 0;
    for (let ix = 0; ix < 1500; ix++) for (let iy = 0; iy < 60; iy++) {
      const x = x0 + (ix + 0.5) / 1500 * (x1 - x0), y = y0 + (iy + 0.5) / 60 * (y1 - y0), p = point(x, y, 0);
      if (Math.abs(dot(p, camera.right)) > 200 * REFERENCE_TAN_HALF_H || Math.abs(dot(p, camera.up)) > 200 * REFERENCE_TAN_HALF_V) continue;
      seen++;
      if (x * 0.99 >= cut) hidden++;
    }
    const measured = meshHiddenShare(camera, 'strip', ['plate'], cut2);
    assert.ok(measured && measured.rays >= VISIBILITY_HITS, JSON.stringify(measured));
    assert.ok(Math.abs(measured.share - hidden / seen) < 0.05, `${length} mm strip: ${measured.share} against dense ${hidden / seen}`);
  }
});

test('a part reaching behind the camera still hides what lies behind it', () => {
  // A panel sloped through the view: the ray to the subject meets it 100 mm from the eye, and one end passes behind the eye.
  const eye: Vec3 = [0, 0, 200];
  const panel: Triangle[] = [[[-50, -50, -50], [50, -50, 250], [50, 50, 250]], [[-50, -50, -50], [50, 50, 250], [-50, 50, -50]]];
  const sloped = scene({ panel: { tris: panel, box: [[-50, -50, -50], [50, 50, 250]] }, nut });
  const camera = stopCamera({ eye, target: [0, 0, 0], world: facing([0, 0, 1]) });
  assert.ok(Math.abs((partHit(eye, [0, 0, -1], [{ tree: meshTree(panel.flat(2)), inverse: IDENTITY }]) ?? 0) - 100) < 1e-9, 'the panel at 100 mm');
  const share = meshHiddenShare(camera, 'nut', ['panel'], sloped);
  assert.ok(share && share.rays >= VISIBILITY_HITS && share.share > 0.9, JSON.stringify(share));
});

test('a part with nothing in front of it is seen whole, and one without triangles or out of frame is not measured', () => {
  const lone = scene({ nut });
  assert.deepEqual(meshHiddenShare(from([0, 0, 1]), 'nut', ['block'], lone), { share: 0, rays: 0 });
  const bare: MeshScene = { boxes: new Map([['belt', nut.box]]), meshes: () => null };
  assert.equal(meshHiddenShare(from([0, 0, 1]), 'belt', [], bare), null, 'no triangles: the caller keeps its box share');
  const far = scene({ nut: { tris: box([500, 500, 0], [510, 510, 10]), box: [[500, 500, 0], [510, 510, 10]] }, block });
  assert.equal(meshHiddenShare(from([0, 0, 1]), 'nut', ['block'], far), null, 'out of the frame');
});

// The seated term of propose-camera (seatedTerm), on parts laid out in the camera's own basis (right, up, toward the eye)
// 200 mm out, where the 4:3 frame reaches 84 mm across and 63 mm up from the target.
const eye = from([0, 0, 1]);
const along = (r: number, u: number, o: number): Vec3 => [0, 1, 2].map(i => (eye.right[i] ?? NaN) * r + (eye.up[i] ?? NaN) * u + (eye.outward[i] ?? NaN) * o) as Vec3;
/** A cuboid from `lo` to `hi` in the camera basis: its triangles in the model frame, its box there and its 8 corners. */
function cuboid(lo: Vec3, hi: Vec3, axis?: { r: Vec3; u: Vec3; o: Vec3; centre: Vec3 }): { tris: Triangle[]; box: [Vec3, Vec3]; corners: Vec3[] } {
  const place = (r: number, u: number, o: number): Vec3 => axis
    ? along(...([0, 1, 2].map(i => (axis.centre[i] ?? 0) + (axis.r[i] ?? 0) * r + (axis.u[i] ?? 0) * u + (axis.o[i] ?? 0) * o) as Vec3))
    : along(r, u, o);
  const c = (x: number, y: number, z: number): Vec3 => place(x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]);
  const quads: [Vec3, Vec3, Vec3, Vec3][] = [[c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1)], [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)], [c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0)], [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)]];
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => c(i & 1, i & 2, i & 4));
  const low = (a: 0 | 1 | 2) => Math.min(...corners.map(p => p[a])), high = (a: 0 | 1 | 2) => Math.max(...corners.map(p => p[a]));
  return { tris: quads.flatMap(([a, b, cc, d]): Triangle[] => [[a, b, cc], [a, cc, d]]), box: [[low(0), low(1), low(2)], [high(0), high(1), high(2)]], corners };
}
/** A scene of cuboids that knows their placed corners (as the rig's placements do), or only their boxes. */
function cornered(parts: Record<string, ReturnType<typeof cuboid>>, withCorners = true): MeshScene {
  const base = scene(parts);
  return withCorners ? { ...base, corners: key => parts[key]?.corners ?? null } : base;
}
test('framedShare measures what the 4:3 frame holds on placed corners', () => {
  const parts = { plate: cuboid([-20, -15, -1], [20, 15, 1]), sleeve: cuboid([-10, -2, 1], [10, 2, 5]), insert: cuboid([200, -3, -3], [206, 3, 3]) };
  assert.equal(framedShare(eye, 'insert', cornered(parts)), 0);
  const strip = cornered({ strip: cuboid([-150, -3, -1], [150, 3, 1]) });
  const framed = framedShare(eye, 'strip', strip);
  assert.ok(framed > 0.5 && framed < 0.6, `${framed}`);
  // A 141 x 4 x 4 mm rod turned 45 degrees toward the eye, off the target to the left: its placed corners are all in
  // the frame (its far end 0.12 of the frame from the left edge), but its model-frame box reaches a near corner the rod
  // does not have, which the frame would cut.
  const s2 = Math.SQRT1_2, rod = cuboid([-70.7, -2, -2], [70.7, 2, 2], { r: [s2, 0, s2], u: [0, 1, 0], o: [-s2, 0, s2], centre: [-30, 0, 0] });
  const placed = cornered({ rod }), boxed = cornered({ rod }, false);
  assert.equal(framedShare(eye, 'rod', placed), 1);
  assert.ok(framedShare(eye, 'rod', boxed) < 0.95, `${framedShare(eye, 'rod', boxed)}`);
  // Nothing of a part behind the eye is framed.
  assert.equal(framedShare(eye, 'far', cornered({ far: cuboid([-10, -10, 250], [10, 10, 260]) })), 0);
});

test('the box tree finds the same nearest hit as the frame tool over every triangle, and a placed mesh in its own frame', () => {
  const tris = [...box([-10, -10, -10], [10, 10, 10]), ...box([20, -5, -5], [30, 5, 5]), ...box([-40, 0, 0], [-35, 30, 2])];
  const tree = meshTree(tris.flat(2), 2);
  let seed = 7;
  const random = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let i = 0; i < 300; i++) {
    const origin: Vec3 = [random() * 200, random() * 200, random() * 200], toward: Vec3 = [random() * 40, random() * 40, random() * 40];
    const d: Vec3 = [toward[0] - origin[0], toward[1] - origin[1], toward[2] - origin[2]], n = Math.hypot(...d);
    const direction: Vec3 = [d[0] / n, d[1] / n, d[2] / n];
    assert.equal(nearestHit(origin, direction, tree), rayTriangleDistance(origin, direction, tris.flat(2)));
  }
  // The same box placed 100 mm along x: the ray carried into its frame meets it at the model-frame distance.
  const shifted: PlacedMesh = { tree: meshTree(box([-1, -1, -1], [1, 1, 1]).flat(2)), inverse: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -100, 0, 0, 1] };
  assert.ok(Math.abs((partHit([100, 0, 50], [0, 0, -1], [shifted]) ?? 0) - 49) < 1e-9);
  assert.equal(partHit([0, 0, 50], [0, 0, -1], [shifted]), null);
  assert.equal(partHit([100, 0, 50], [0, 0, -1], [shifted], 40), null, 'not before the given length');
});

test('a seated screw is read by its head: its shank inside the plate hides it from every view, its head does not', () => {
  // A 6 mm plate with a through hole, and a 3 mm screw driven up (+z) from below: its 6 mm head sits under the plate,
  // its 30 mm shank fills the hole and runs on into a block above.
  const plate = { tris: box([-20, -20, 0], [20, 20, 6]), box: [[-20, -20, 0], [20, 20, 6]] as [Vec3, Vec3] };
  const above = { tris: box([-10, -10, 6], [10, 10, 40]), box: [[-10, -10, 6], [10, 10, 40]] as [Vec3, Vec3] };
  const screw = { tris: [...box([-3, -3, -2], [3, 3, 0]), ...box([-1.5, -1.5, 0], [1.5, 1.5, 30])], box: [[-3, -3, -2], [3, 3, 30]] as [Vec3, Vec3] };
  const unit3 = scene({ plate, above, screw });
  // The head end: the screw travelled toward +z, so its trailing end is the low face, half the head's width deep.
  const head = exposedEnd(screw.box, [0, 0, 12]);
  assert.deepEqual(head, [[-3, -3, -2], [3, 3, 1]]);
  assert.equal(exposedEnd(screw.box, [0, 0, -12])?.[0][2], 27, 'driven down, its head is the top end');
  assert.equal(exposedEnd(plate.box, [0, 0, 12]), null, 'a plate is not long along its travel');
  assert.equal(exposedEnd([[0, 0, 0], [6, 6, 6 * EXPOSED_END_ASPECT - 0.1]], [0, 0, 1]), null, 'a part just short of the aspect');
  assert.equal(exposedEnd(screw.box, [1, 1, 1]), null, 'a travel along no model axis');
  // From below the head faces the eye; from above everything is behind the plate and the block.
  const fromBelow = from([0.4, -0.5, -1]), fromAbove = from([0.4, -0.5, 1]);
  const whole = meshHiddenShare(fromBelow, 'screw', ['plate', 'above'], unit3), byHead = meshHiddenShare(fromBelow, 'screw', ['plate', 'above'], unit3, head ?? undefined);
  assert.ok(whole && byHead, 'both measured');
  assert.ok(whole.share >= HIDDEN_PART, `the whole screw reads hidden from below: ${whole.share}`);
  assert.ok(byHead.share < HIDDEN_PART, `its head is seen from below: ${byHead.share}`);
  assert.ok((meshHiddenShare(fromAbove, 'screw', ['plate', 'above'], unit3, head ?? undefined)?.share ?? 0) >= HIDDEN_PART, 'its head is hidden from above');
});

test('orthographic stops measure depth-offset parts with orthographic projection instead of perspective', () => {
  // Camera 200 mm out along +z looking at origin: at z = 0 the 4:3 reference half-width is ~84.08 mm.
  // A part at x = 100..110, z = -200..-190 is 400 mm from the eye: inside a perspective frustum (half-width ~168 mm),
  // but completely outside the orthographic frame (half-width ~84.08 mm).
  const dir: Vec3 = [0, 0, 1];
  const world = facing(dir);
  const persp = stopCamera({ eye: [0, 0, 200], target: [0, 0, 0], world, projection: 'perspective' });
  const ortho = stopCamera({ eye: [0, 0, 200], target: [0, 0, 0], world, projection: 'orthographic' });
  assert.equal(persp.orthographic, false);
  assert.equal(ortho.orthographic, true);
  // Build the offset part in the camera's own basis so roll cannot shift x.
  const part = cuboid([100, -5, -200], [110, 5, -190]);
  const sc = cornered({ part });
  assert.equal(framedShare(persp, 'part', sc), 1, 'perspective sees the far offset part wholly in frame');
  assert.equal(framedShare(ortho, 'part', sc), 0, 'orthographic clips the far offset part outside the frame');
  // Orthographic meshHiddenShare uses parallel rays even through samplingCamera (wholly in-frame part):
  // a blocker at the same lateral range [0..20] and closer in depth hides the back part cleanly under ortho,
  // whereas perspective fans rays outward so a closer same-width blocker covers a larger angular share.
  const back = cuboid([20, -5, -150], [30, 5, -140]);
  const front = cuboid([20, -5, 50], [30, 5, 60]);
  const parallel = cornered({ back, front });
  const orthoHidden = meshHiddenShare(ortho, 'back', ['front'], parallel);
  const perspHidden = meshHiddenShare(persp, 'back', ['front'], parallel);
  assert.ok(orthoHidden && orthoHidden.share >= 0.99, `orthographic parallel rays fully occlude aligned back part: ${JSON.stringify(orthoHidden)}`);
  assert.ok(perspHidden && perspHidden.share < 0.2, `perspective diverging rays look past the aligned front blocker: ${JSON.stringify(perspHidden)}`);
});

test('camera frame math covers aspect parsing, FOV scaling, projection metrics, aggregate fallbacks, rect unions, and rays', async () => {
  const cf = await import('../../server/frames/camera_frame.ts');
  const { numberValueOf } = await import('../../server/json_value.ts');
  const n = (v: unknown): number => numberValueOf(v);

  assert.deepEqual(cf.upOf([]), [0, 1, 0]);
  const qx90 = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const upX = cf.upOf(qx90);
  assert.ok(Math.abs(upX[0]) < 1e-12 && Math.abs(upX[1]) < 1e-12 && Math.abs(upX[2] + 1) < 1e-12);
  const qy90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const upY = cf.upOf(qy90);
  assert.ok(Math.abs(upY[1] - 1) < 1e-12);
  const qz90 = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const upZ = cf.upOf(qz90);
  assert.ok(Math.abs(upZ[0] - 1) < 1e-12 && Math.abs(upZ[1]) < 1e-12);
  const qMix = [0.2, 0.3, 0.4, Math.sqrt(1 - 0.04 - 0.09 - 0.16)];
  const upMix = cf.upOf(qMix);
  assert.ok(Math.abs(Math.hypot(...upMix) - 1) < 1e-12);

  assert.ok(Math.abs(cf.parseAspect(' 16:9 ') - 16 / 9) < 1e-12);
  assert.ok(Math.abs(cf.parseAspect('9:19.5') - 9 / 19.5) < 1e-12);
  assert.equal(cf.parseAspect('0.3'), 0.3);
  assert.equal(cf.parseAspect('8'), 8);
  for (const bad of ['0:9', '9:0', '-1:2', '1:-2', '16:9:4', 'abc']) {
    assert.throws(() => cf.parseAspect(bad), err => err instanceof cf.ArgumentTypeError && err.message.includes('--aspect must be W:H'));
  }
  for (const outOfRange of ['0.29', '8.01', 'Infinity', 'NaN']) {
    assert.throws(() => cf.parseAspect(outOfRange), err => err instanceof cf.ArgumentTypeError && err.message.includes('between 0.3 and 8'));
  }

  assert.ok(Math.abs(cf.referenceFovDegrees(16 / 9) - cf.FOV_DEGREES) < 1e-9);
  const portraitFov = cf.referenceFovDegrees(9 / 19.5);
  assert.ok(portraitFov > cf.FOV_DEGREES + 20);

  const m = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 10, 20, 30, 1];
  assert.deepEqual(cf.transformPoint([1, 2, 3], m), [12, 26, 42]);
  const corners = cf.bboxCorners([[1, 2, 3], [4, 5, 6]]);
  assert.equal(corners.length, 8);
  assert.deepEqual(corners[0], [1, 2, 3]);
  assert.deepEqual(corners[7], [4, 5, 6]);

  const wide = new cf.CameraFrame({
    target: [0, 0, 0], position: [0, 0, 200], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1],
    aspect: 16 / 9, fovDegrees: cf.FOV_DEGREES, tanVertical: cf.REFERENCE_TAN_HALF_V, tanHorizontal: cf.REFERENCE_TAN_HALF_V * (16 / 9),
    distance: 200, zoom: 1, margin: cf.FIT_MARGIN,
  });
  const wideJson = wide.toJson();
  assert.equal(wideJson['projection'], 'perspective');
  assert.ok(n(wideJson['extraWidthMm']) > 0);
  assert.equal(n(wideJson['extraHeightMm']), 0);
  const tallTanV = Math.tan(cf.radians(portraitFov * 0.5));
  const tallOrtho = new cf.CameraFrame({
    target: [0, 0, 0], position: [0, 0, 200], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1],
    aspect: 9 / 19.5, fovDegrees: portraitFov, tanVertical: tallTanV, tanHorizontal: tallTanV * (9 / 19.5),
    distance: 200, zoom: 1, margin: cf.FIT_MARGIN, orthographic: true,
  });
  const tallJson = tallOrtho.toJson();
  assert.equal(tallJson['projection'], 'orthographic');
  assert.ok(n(tallJson['extraHeightMm']) > 0);
  assert.equal(n(tallJson['extraWidthMm']), 0);

  assert.equal(cf.inFrameShare([0.2, 0.3, 0.8, 0.9]), 1);
  assert.equal(cf.inFrameShare([-0.5, 0, 0.5, 1]), 0.5);
  assert.equal(cf.inFrameShare([1.5, 0, 2, 1]), 0);
  assert.equal(cf.inFrameShare([0.5, 0.5, 0.5, 0.5]), 1);
  assert.equal(cf.inFrameShare([-0.1, 0.5, -0.1, 0.5]), 0);
  assert.equal(cf.inFrameShare([0, 1.1, 0, 1.1]), 0);
  assert.equal(cf.inFrameShare([0, 0, 0, 1]), 1);

  assert.equal(cf.projectedMetrics([])['screenBox'], null);
  assert.equal(cf.projectedMetrics([[0.5, 0.5, cf.NEAR], [Number.NaN, 0.5, 10]])['screenBox'], null);
  const oddMetrics = cf.projectedMetrics([[-0.5, 0.2, 30], [0.5, 0.8, 10], [1.2, 0.5, 20]]);
  assert.equal(n(oddMetrics['depth']), 20);
  assert.ok(Math.abs(n(oddMetrics['cornerInFrameFraction']) - 1 / 3) < 1e-6);
  assert.ok(n(oddMetrics['inFrameFraction']) > 0 && n(oddMetrics['inFrameFraction']) < 1);
  const evenMetrics = cf.projectedMetrics([[0.2, 0.2, 10], [0.4, 0.4, 20], [0.6, 0.6, 40], [0.8, 0.8, 30]]);
  assert.equal(n(evenMetrics['depth']), 25);
  const flatLine = cf.projectedMetrics([[0.5, 0.2, 10], [0.5, 0.8, 10]]);
  assert.equal(n(flatLine['inFrameFraction']), 0);
  const outsideBox = cf.projectedMetrics([[2, 2, 10], [3, 3, 20]]);
  assert.equal(outsideBox['clippedScreenBox'], null);

  assert.equal(cf.aggregateMetrics([])['screenBox'], null);
  assert.equal(cf.aggregateMetrics([{ screenBox: null }])['screenBox'], null);
  const agg = cf.aggregateMetrics([
    { screenBox: [0.1, 0.2, 0.5, 0.6], depth: 10, depthRank: 3 },
    { screenBox: [0.3, 0.1, 0.9, 0.8], depth: 30, depthRank: 1 },
  ]);
  assert.deepEqual((agg['screenBox'] as unknown[]).map(n), [0.1, 0.1, 0.9, 0.8]);
  assert.equal(n(agg['depth']), 20);
  assert.equal(agg['depthRank'], 2);
  assert.equal(agg['nearestDepthRank'], 1);
  const noDepthAgg = cf.aggregateMetrics([{ screenBox: [0.2, 0.2, 0.4, 0.4] }]);
  assert.equal(noDepthAgg['depth'], null);
  assert.equal(noDepthAgg['depthRank'], null);
  assert.equal(noDepthAgg['nearestDepthRank'], null);

  assert.equal(cf.rectUnionArea([]), 0);
  assert.equal(cf.rectUnionArea([[2, 2, 3, 3]], [0, 0, 1, 1]), 0);
  assert.ok(Math.abs(cf.rectUnionArea([
    [0, 0, 2, 2],
    [1, 0.5, 3, 1.5],
    [0, 3, 2, 4],
    [5, 0, 6, 1],
  ]) - (4 + 1 + 2 + 1)) < 1e-12);
  assert.ok(Math.abs(cf.rectUnionArea([[-1, -1, 0.5, 2], [0, 0, 2, 0.5]], [0, 0, 1, 1]) - 0.75) < 1e-12);

  const [perspOrigin, perspDir] = cf.rayForFrame(wide, 0.75, 0.25);
  assert.deepEqual(perspOrigin, [0, 0, 200]);
  assert.ok(Math.abs(Math.hypot(...perspDir) - 1) < 1e-12);
  assert.ok(perspDir[0] > 0 && perspDir[1] > 0 && perspDir[2] < 0);
  const orthoOut: Vec3 = [1 / 3, 2 / 3, 2 / 3];
  const orthoRight: Vec3 = [0, -Math.SQRT1_2, Math.SQRT1_2];
  const orthoUp: Vec3 = [4 / (3 * Math.SQRT2), -1 / (3 * Math.SQRT2), -1 / (3 * Math.SQRT2)];
  const obliqueOrtho = new cf.CameraFrame({
    target: [0, 0, 0], position: [100, 200, 200], right: orthoRight, up: orthoUp, outward: orthoOut,
    aspect: 9 / 19.5, fovDegrees: portraitFov, tanVertical: tallTanV, tanHorizontal: tallTanV * (9 / 19.5),
    distance: 200, zoom: 1, margin: cf.FIT_MARGIN, orthographic: true,
  });
  const [orthoOrigin, orthoDir] = cf.rayForFrame(obliqueOrtho, 0.75, 0.25);
  assert.deepEqual(orthoDir, [-1 / 3, -2 / 3, -2 / 3]);
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(dot(orthoOrigin, orthoRight) > 0 && dot(orthoOrigin, orthoUp) > 0);
  assert.ok(Math.abs(dot(orthoOrigin, orthoOut) - (200 + cf.FAR)) < 1e-6);

  assert.equal(cf.cornerDepths({ cornersNormalized: [[0, 0, 5], [0, 0, Number.NaN], [0, 0, 2]], depth: 9 }, Math.min), 2);
  assert.equal(cf.cornerDepths({ cornersNormalized: [], depth: 9 }, Math.min), 9);
});
