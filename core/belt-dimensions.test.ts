import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { at, must } from './checked.js';
import { setModel } from './state-model.js';
import { smartObjectDriver } from './smart-objects.js';
import { createInstalledXYBelt } from './belt-driver/xy_belt_model.js';
import { GT2_PROFILE } from './belt-driver/xy_belt_data.js';
import { ZBeltModel, createInstalledZBelt } from './belt-driver/z_belt_model.js';
import { pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor } from './belt-driver/path_belt_model.js';
import { SmartBeltSolver } from './belt-driver/path_solver.js';
import type { BeltPath } from './belt-driver/path_solver.js';

globalThis.location = { search: '', pathname: '/builder.html' } as Location;

const close = (actual: number, expected: number, label: string, tolerance = 1e-5) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual} != ${expected}`);

// Synthetic path belts of the kind a project describes in its smart_objects.json: two open XY belts on
// mirrored routes, each backed onto a 10 mm smooth idler (radius 5.69) and toothed onto 20T pulleys
// (radius 6.05), and one closed Z loop. Plain numbers, no project's data.
const plane = (zMm: number) => ({zMm, widthMm: 6});
const appearance = {body: 'Rubber - Soft', teeth: 'Belt Tooth Face'};
const XY_LOWER = {
  kind: 'belt', model: 'path-belt', label: 'test XY belt, lower plane', topology: 'open', plane: plane(-30), appearance, teethSide: 'right',
  nodes: [
    {id: 'anchor_left', centreMm: [-10, 0], radiusMm: 0},
    {id: 'left_idler', centreMm: [-70, -6], radiusMm: 5.69, wrap: 'ccw'},
    {id: 'left_return', centreMm: [-70, -60], radiusMm: 5.69, wrap: 'ccw'},
    {id: 'left_motor', centreMm: [-72, -72], radiusMm: 6.05, wrap: 'cw'},
    {id: 'left_rear', centreMm: [-72, 72], radiusMm: 6.05, wrap: 'cw'},
    {id: 'right_rear', centreMm: [72, 72], radiusMm: 6.05, wrap: 'cw'},
    {id: 'right_joint', centreMm: [72, 6], radiusMm: 6.05, wrap: 'cw'},
    {id: 'anchor_right', centreMm: [4, 0], radiusMm: 0},
  ],
  states: {start: {routeMm: 0}, tensioned: {}},
};
type TestNode = {id: string; centreMm: number[]; radiusMm: number; wrap?: string};
const XY_UPPER = {
  ...XY_LOWER, label: 'test XY belt, upper plane', plane: plane(-10), teethSide: undefined,
  nodes: (XY_LOWER.nodes as TestNode[]).map(node => ({...node, id: 'upper_' + node.id, centreMm: [-(node.centreMm[0] ?? 0), node.centreMm[1] ?? 0],
    ...(node.wrap ? {wrap: node.wrap === 'cw' ? 'ccw' : 'cw'} : {})})),
};
const Z_LOOP = {
  kind: 'belt', model: 'path-belt', label: 'test closed Z belt', topology: 'closed', plane: plane(-260), appearance, materialLengthMm: 658.009,
  nodes: [
    {id: 'z_front_right', centreMm: [91, -91], radiusMm: 6.05, wrap: 'ccw'},
    {id: 'z_rear', centreMm: [0, 91], radiusMm: 6.05, wrap: 'ccw'},
    {id: 'z_front_left', centreMm: [-91, -91], radiusMm: 6.05, wrap: 'ccw'},
    {id: 'z_tensioner', centreMm: [0, -48], radiusMm: 5.69, wrap: 'cw'},
  ],
  states: {tensioned: {}},
};
const PATH_BELTS: Record<string, unknown> = {'test/xy-belt-upper-v1': XY_UPPER, 'test/xy-belt-lower-v1': XY_LOWER, 'test/z-belt-v1': Z_LOOP};

test('both renderers use the 1.38 mm GT2 envelope with 0.63 mm backing and 0.75 mm teeth', () => {
  close(GT2_PROFILE.backingDepthMm, 0.63, 'XY backing');
  close(GT2_PROFILE.toothDepthMm, 0.75, 'XY tooth');
  close(ZBeltModel.spec.backingDepth, 0.63, 'Z backing');
  close(ZBeltModel.spec.toothDepth, 0.75, 'Z tooth');
  const path: BeltPath = {nodes: [], tangents: [], totalLength: 30, primitives: [
    {type: 'line', fromNode: 'a', toNode: 'b', start: [0, 0], end: [30, 0], length: 30}
  ]};
  const ribbon = createInstalledXYBelt(path, 6);
  const points = ribbon.geometry.getAttribute('position');
  const ys = Array.from({ length: points.count }, (_, i) => points.getY(i));
  close(Math.min(...ys), -0.69, 'back from envelope centre');
  close(Math.max(...ys), -0.06, 'tooth root from envelope centre');
  const teeth = must(ribbon.children.find(c => c instanceof THREE.InstancedMesh), 'teeth');
  const matrix = new THREE.Matrix4();
  teeth.getMatrixAt(0, matrix);
  const tip = new THREE.Vector3(0.375, 0, 0).applyMatrix4(matrix);
  close(tip.y, 0.69, 'tooth tip');
  close(tip.y - Math.min(...ys), 1.38, 'complete rendered envelope');
  const toothGeometry = teeth.geometry as THREE.BufferGeometry;
  assert.equal(must(toothGeometry.index, 'tooth indices').count / 3, 12, 'the tooth stays a twelve-triangle box');
});

test('Z, XY and path ribbons wind outward for both tooth sides', () => {
  const outward = (ribbon: THREE.Mesh, label: string) => {
    const geometry = ribbon.geometry;
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    const indices = must(geometry.index, 'ribbon indices');
    let checked = 0;
    for (let i = 0; i < Math.min(indices.count, geometry.drawRange.count); i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i + 1));
      const c = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i + 2));
      const face = b.sub(a).cross(c.sub(a));
      if (face.lengthSq() < 1e-14) continue;
      for (let j = i; j < i + 3; j++) {
        const stored = new THREE.Vector3().fromBufferAttribute(normals, indices.getX(j));
        assert.ok(face.dot(stored) > 0, `${label} triangle ${i / 3} faces its stored normals`);
      }
      checked++;
    }
    assert.ok(checked > 100, `${label} checked the routed ribbon faces`);
  };
  outward(createInstalledZBelt({}, 0), 'installed Z');
  setModel('smartObjectDescriptors', {format: 'monolith-smart-objects-v1', descriptors: PATH_BELTS});
  const driver = must(smartObjectDriver('belt'), 'belt driver');
  for (const id of Object.keys(PATH_BELTS)) {
    const instance = must(driver.create({record: {id, kind: 'belt', descriptor: id, initialState: 'tensioned', stepStates: {}}, stageId: 'test', vi: 0, parent: new THREE.Group()}), 'path belt');
    instance.apply('tensioned', 'tensioned', 1);
    outward(at(instance.meshes, 0), id);
    instance.dispose?.();
  }
});

test('Z tooth frames follow the circular wraps rather than their sampling chords', () => {
  const frame = ZBeltModel.frame(1);
  const pose = ZBeltModel.pose(frame.travel, 1, 0, frame.threaded, frame.closure);
  let checked = 0;
  for (const tooth of ZBeltModel.teeth(pose.samples, pose.materialLength, pose.path)) {
    const arc = at(pose.path.primitives, tooth.primitiveIndex);
    if (arc.type !== 'arc') continue;
    const radial: [number, number] = [tooth.point[0] - arc.center[0], tooth.point[1] - arc.center[1]];
    close(radial[0] * tooth.normal[1] - radial[1] * tooth.normal[0], 0, 'Z radial normal', 1e-8);
    close(Math.hypot(...radial), 6.74, 'Z source outer radius');
    checked++;
  }
  assert.ok(checked > 10);
});

test('a lower path belt mirrors the tooth side, including the 10 mm smooth idlers', () => {
  for (const id of ['test/xy-belt-upper-v1', 'test/xy-belt-lower-v1']) {
    const descriptor = validatePathBeltDescriptor(PATH_BELTS[id]);
    const pose = pathBeltPose(descriptor, 'tensioned', 'tensioned', 1);
    for (const tooth of pathBeltTeeth(pose, descriptor)) {
      const at = SmartBeltSolver.pointAtDistance(pose.geometry.path, tooth.materialDistance);
      const primitive = must(pose.geometry.path.primitives[at.primitiveIndex], 'tooth primitive');
      if (primitive.type !== 'arc') continue;
      const radial: [number, number] = [tooth.point[0] - primitive.center[0], tooth.point[1] - primitive.center[1]];
      close(radial[0] * tooth.normal[1] - radial[1] * tooth.normal[0], 0, `${id} radial`, 1e-8);
      const dot = radial[0] * tooth.normal[0] + radial[1] * tooth.normal[1];
      assert.equal(dot > 0, primitive.radius < 6, `${id}: back contacts the 10 mm smooth idler, teeth contact the 20T pulley`);
    }
  }
  const lower = validatePathBeltDescriptor(XY_LOWER);
  assert.throws(() => validatePathBeltDescriptor({...lower, teethSide: 'up'}), /teethSide must be left or right/);
});
