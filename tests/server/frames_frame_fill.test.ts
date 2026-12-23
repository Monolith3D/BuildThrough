import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COVERAGE_GRID, frameCoverage, meshHiddenShare, meshTree } from '../../server/frames/mesh_visibility.ts';
import type { MeshScene, PlacedMesh } from '../../server/frames/mesh_visibility.ts';
import { CameraFrame, FIT_MARGIN, FOV_DEGREES, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, bboxCorners } from '../../server/frames/check_camera_frames.ts';
import type { Triangle } from '../../server/frames/check_camera_frames.ts';
import { flatPart, rankCameraCandidates, viewDirection } from '../../server/frames/propose_cameras.ts';
import { gizmoView } from '../../core/gizmo-views.ts';
import type { Vec3 } from '../../server/frames/camera_path.ts';

const unit = (a: Vec3): Vec3 => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
type Solid = Vec3[];
const solid = (lo: Vec3, hi: Vec3): Solid => bboxCorners([lo, hi]);
const shifted = (s: Solid, by: Vec3): Solid => s.map(p => [p[0] + by[0], p[1] + by[1], p[2] + by[2]] as Vec3);

function fitted(dir: Vec3, solids: readonly Solid[], up: Vec3 = [0, 0, 1], roll: 0 | 180 = 0): CameraFrame {
  const f = unit(dir), r0 = unit(cross(up, f)), u0 = cross(f, r0);
  const [right, upward]: [Vec3, Vec3] = roll ? [[-r0[0], -r0[1], -r0[2]], [-u0[0], -u0[1], -u0[2]]] : [r0, u0];
  const points = solids.flat();
  const xs = points.map(p => dot(p, right)), ys = points.map(p => dot(p, upward)), zs = points.map(p => dot(p, f));
  const mid = (v: number[]): number => (Math.min(...v) + Math.max(...v)) / 2;
  const cx = mid(xs), cy = mid(ys), cz = mid(zs);
  let need = 1;
  for (const p of points) need = Math.max(need, (dot(p, f) - cz) + Math.max(Math.abs(dot(p, right) - cx) / REFERENCE_TAN_HALF_H, Math.abs(dot(p, upward) - cy) / REFERENCE_TAN_HALF_V));
  const distance = need * FIT_MARGIN;
  const along = (scale: (axis: 0 | 1 | 2) => number): Vec3 => [scale(0), scale(1), scale(2)];
  const target = along(a => right[a] * cx + upward[a] * cy + f[a] * cz), position = along(a => target[a] + f[a] * distance);
  return new CameraFrame({ target, position, right, up: upward, outward: f, aspect: REFERENCE_FRAME_ASPECT, fovDegrees: FOV_DEGREES,
    tanVertical: REFERENCE_TAN_HALF_V, tanHorizontal: REFERENCE_TAN_HALF_H, distance, zoom: 1, margin: FIT_MARGIN });
}

test('the frame coverage of a box filling a known share of the frame, and of a solid behind the eye', () => {
  const square = solid([-50, -0.5, -50], [50, 0.5, 50]);
  const camera = fitted([0, -1, 0], [square]);
  const share = frameCoverage(camera, [square]);
  const expected = (1 / FIT_MARGIN) * (1 / FIT_MARGIN) * 0.75;
  assert.ok(Math.abs(share - expected) < 2 / COVERAGE_GRID[1], `${share} against ${expected}`);
  assert.equal(frameCoverage(camera, [square, square]), share);
  assert.equal(frameCoverage(camera, [shifted(square, [0, -10_000, 0])]), 0);
});

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function faces(lo: Vec3, hi: Vec3, open: string[] = []): Triangle[] {
  const corner = (x: number, y: number, z: number): Vec3 => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
  const all: [string, Vec3, Vec3, Vec3, Vec3][] = [
    ['-x', corner(0, 0, 0), corner(0, 1, 0), corner(0, 1, 1), corner(0, 0, 1)], ['+x', corner(1, 0, 0), corner(1, 1, 0), corner(1, 1, 1), corner(1, 0, 1)],
    ['-y', corner(0, 0, 0), corner(1, 0, 0), corner(1, 0, 1), corner(0, 0, 1)], ['+y', corner(0, 1, 0), corner(1, 1, 0), corner(1, 1, 1), corner(0, 1, 1)],
    ['-z', corner(0, 0, 0), corner(1, 0, 0), corner(1, 1, 0), corner(0, 1, 0)], ['+z', corner(0, 0, 1), corner(1, 0, 1), corner(1, 1, 1), corner(0, 1, 1)],
  ];
  return all.filter(([name]) => !open.includes(name)).flatMap(([, a, b, c, d]): Triangle[] => [[a, b, c], [a, c, d]]);
}
const top = (lo: Vec3, hi: Vec3): Triangle[] => faces(lo, hi, ['-x', '+x', '-y', '+y', '-z']);
const blockBox: [Vec3, Vec3] = [[-100, -10, -10], [100, 10, 10]], nutBox: [Vec3, Vec3] = [[-3.5, -3.5, 5], [3.5, 3.5, 9.5]];
const blockTris = [...faces(blockBox[0], blockBox[1], ['+z']), ...faces([-4, -4, 4], [4, 4, 10], ['+z']).map(([a, b, c]): Triangle => [a, c, b]),
  ...top([-100, -10, 10], [100, -4, 10]), ...top([-100, 4, 10], [100, 10, 10]), ...top([-100, -4, 10], [-4, 4, 10]), ...top([4, -4, 10], [100, 4, 10])];
const placed = new Map<string, PlacedMesh[]>([['block', [{ tree: meshTree(blockTris.flat(2)), inverse: IDENTITY_MATRIX }]], ['nut', [{ tree: meshTree(faces(nutBox[0], nutBox[1]).flat(2)), inverse: IDENTITY_MATRIX }]]]);
const seated: MeshScene = { boxes: new Map([['block', blockBox], ['nut', nutBox]]), meshes: key => placed.get(key) ?? null };

test('a view that hides the seated nut loses in Tier 1 to one that shows it through the pocket opening', () => {
  const solids = [bboxCorners(blockBox), bboxCorners(nutBox)];
  const below = fitted([0, -1, -1], solids), above = fitted([0.3, -0.4, 1], solids, [0, 1, 0]);
  const hiddenBelow = meshHiddenShare(below, 'nut', ['block'], seated)?.share ?? 0;
  const hiddenAbove = meshHiddenShare(above, 'nut', ['block'], seated)?.share ?? 0;
  assert.ok(hiddenBelow > 0.9 && hiddenAbove < 0.35, `below=${hiddenBelow}, above=${hiddenAbove}`);
  const ranked = rankCameraCandidates([
    { view: 'GROUND(BOTTOM):FRONT+BOTTOM', zoom: 1, belowBench: true, hiddenMoversStart: 1, hiddenMoversFinish: 1, hiddenReceivers: 0, cutMovers: 0, cutReceivers: 0, maxHiddenShare: hiddenBelow, onYZPlane: true, symmetric: true, previousView: 'GROUND(BOTTOM):FRONT+BOTTOM' },
    { view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', zoom: 1, belowBench: false, hiddenMoversStart: 0, hiddenMoversFinish: 0, hiddenReceivers: 0, cutMovers: 0, cutReceivers: 0, maxHiddenShare: hiddenAbove, onYZPlane: false, symmetric: true, previousView: 'GROUND(BOTTOM):FRONT+BOTTOM' },
  ]);
  assert.equal(ranked[0]?.view, 'GROUND(BOTTOM):FRONT+RIGHT+TOP');
  assert.equal(ranked[0]?.tier1Pass, true);
});

test('flatPart identifies broad-face parts', () => {
  const plate: [Vec3, Vec3] = [[0, 0, 0], [70, 45, 6]], sleeve: [Vec3, Vec3] = [[10, 10, 6], [16, 16, 31]], screw: [Vec3, Vec3] = [[30, 20, -4], [36, 26, 0]];
  assert.deepEqual(flatPart([['sleeve', sleeve], ['plate', plate], ['screw', screw]]), { key: 'plate', normal: [0, 0, 1] });
  assert.equal(flatPart([['motor', [[0, 0, 0], [42, 42, 40]]], ['plate', [[0, 0, 40], [40, 30, 46]]]]), null);
  assert.equal(flatPart([['block', [[0, 0, 0], [40, 20, 10]]]]), null);

  const facing = (name: string): number => { const q = gizmoView(name) ?? []; return Math.abs(viewDirection([q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1])[2]); };
  assert.ok(Math.abs(facing('FRONT+RIGHT+TOP') - 1 / Math.sqrt(3)) < 1e-3 && facing('FRONT+RIGHT') < 1e-3 && Math.abs(facing('FRONT+TOP') - Math.SQRT1_2) < 1e-3);
});
