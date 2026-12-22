// Path-belt model: the closed-loop solve, the length invariant under a radius
// change, a moving-node tension, project-owned planes, and the strict descriptor
// refusals. Pure geometry: no renderer, no project data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PathBeltError, assertPathBeltSolvable, pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor, HOLD_LENGTH, PATH_BELT_TOOTH_PITCH_MM
} from './belt-driver/path_belt_model.js';
import type { PathBeltDescriptor } from './belt-driver/path_belt_model.js';
import { tangentFromWraps, buildLoopPath } from './belt-driver/path_solver.js';
import type { ArcPrimitive, PathNode } from './belt-driver/path_solver.js';
import { beltConfig, beltDescriptor } from './belt-driver/index.js';
import { setConfiguration } from './state-configuration.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';

const MATERIAL_MM = 658.009;
const deg = (radians: number) => radians * 180 / Math.PI;

// A drafted closed Z loop, with a slack state
// that moves the front tensioner 5 mm in -Y and a seated state at the CAD seat.
function zLoop(overrides: Partial<Record<string, unknown>> = {}): unknown {
  return {
    kind: 'belt', model: 'path-belt', label: 'test z loop', topology: 'closed',
    plane: {zMm: -265.25, widthMm: 6},
    materialLengthMm: MATERIAL_MM,
    nodes: [
      {id: 'front_right', centreMm: [91, -91], radiusMm: 6.05, wrap: 'ccw'},
      {id: 'rear', centreMm: [0, 91], radiusMm: 6.05, wrap: 'ccw'},
      {id: 'front_left', centreMm: [-91, -91], radiusMm: 6.05, wrap: 'ccw'},
      {id: 'tensioner', centreMm: [0, -48], radiusMm: 5.69, wrap: 'cw'},
    ],
    commonRadius: {nodes: ['front_right', 'rear', 'front_left']},
    states: {
      slack: {offsets: {tensioner: [0, -5]}, commonRadiusMm: HOLD_LENGTH},
      seated: {offsets: {tensioner: [0, 0]}, commonRadiusMm: HOLD_LENGTH},
    },
    ...overrides,
  };
}

function zDescriptor(overrides: Partial<Record<string, unknown>> = {}): PathBeltDescriptor {
  return validatePathBeltDescriptor(zLoop(overrides), 'test z loop');
}

test('the closed loop solves with every seam arc and its loop length is the sum of its primitives', () => {
  const desc = zDescriptor();
  assertPathBeltSolvable(desc);
  const pose = pathBeltPose(desc, 'seated', 'seated', 1);
  const path = pose.geometry.path;
  const arcs = path.primitives.filter((primitive): primitive is ArcPrimitive => primitive.type === 'arc');
  const lines = path.primitives.filter(primitive => primitive.type === 'line');
  assert.equal(lines.length, 4, 'one tangent line per node pair, seam included');
  assert.equal(arcs.length, 4, 'every pulley wraps, the seam node included');
  assert.equal(arcs.at(-1)!.node, 'front_right', 'the seam node wraps last, so no arc is lost at the start');
  const sum = path.primitives.reduce((total, primitive) => total + primitive.length, 0);
  assert.ok(Math.abs(sum - path.totalLength) < 1e-9, 'the total is the sum of its primitives');
  for (let index = 1; index < path.primitives.length; index += 1) {
    const before = path.primitives[index - 1]!, after = path.primitives[index]!;
    const gap = Math.hypot(before.end[0] - after.start[0], before.end[1] - after.start[1]);
    assert.ok(gap < 1e-9, `primitive ${index} continues the one before it`);
  }
  const closing = Math.hypot(path.primitives.at(-1)!.end[0] - path.primitives[0]!.start[0], path.primitives.at(-1)!.end[1] - path.primitives[0]!.start[1]);
  assert.ok(closing < 1e-9, 'the loop closes on itself');
});

test('the seated loop reproduces the drafted wraps and length', () => {
  const pose = pathBeltPose(zDescriptor(), 'seated', 'seated', 1);
  const wraps = Object.fromEntries(pose.geometry.path.primitives
    .filter(primitive => primitive.type === 'arc')
    .map(primitive => [primitive.node, deg(Math.abs(primitive.sweep))]));
  assert.ok(Math.abs(wraps.rear! - 126.870) < 0.001, 'rear wraps 126.870 degrees');
  assert.ok(Math.abs(wraps.front_left! - 148.556) < 0.001, 'front left wraps 148.556 degrees');
  assert.ok(Math.abs(wraps.front_right! - 148.556) < 0.001, 'front right wraps 148.556 degrees');
  assert.ok(Math.abs(wraps.tensioner! - 63.981) < 0.001, 'the tensioner wraps 63.981 degrees, the other way');
  assert.ok(Math.abs(pose.geometry.loopLengthMm - MATERIAL_MM) < 1e-6, 'the seated loop is the drafted 658.009 mm');
});

test('a common radius addition preserves the loop length as the idler moves', () => {
  const desc = zDescriptor();
  const slack = pathBeltPose(desc, 'seated', 'slack', 1);
  assert.ok(slack.geometry.commonRadiusMm > 0.69 && slack.geometry.commonRadiusMm < 0.71,
    'the slack state takes about +0.6985 mm on each lead-screw pulley');
  assert.ok(Math.abs(slack.geometry.loopLengthMm - MATERIAL_MM) < 1e-9, 'the slack loop is still the material length');
  const eff = slack.geometry.nodes.filter(node => node.id !== 'tensioner').map(node => node.radius_mm);
  assert.ok(eff.every(radius => Math.abs(radius - eff[0]!) < 1e-12), 'the addition is common to all three pulleys');
  for (let step = 0; step <= 10; step += 1) {
    const frame = pathBeltPose(desc, 'seated', 'slack', step / 10);
    assert.ok(Math.abs(frame.geometry.lengthErrorMm!) < 1e-9, `frame ${step / 10}: the loop holds its length`);
  }
});

test('a numeric common radius on a closed loop is refused, because the loop length is fixed by its material', () => {
  assert.throws(() => zDescriptor({states: {seated: {offsets: {}, commonRadiusMm: 0.7}}}), /must be hold-length/);
});

test('a loop whose material cannot hold is refused by name, not solved wrongly', () => {
  const desc = zDescriptor({materialLengthMm: 600});
  assert.throws(() => pathBeltPose(desc, 'seated', 'seated', 1), (error: unknown) =>
    error instanceof PathBeltError && /cannot hold this loop/.test(error.message));
  assert.throws(() => assertPathBeltSolvable(desc), /State slack does not solve/);
});

test('a moving node tensions in any direction: the idler moves in Y and the route follows', () => {
  const desc = zDescriptor();
  const seated = pathBeltPose(desc, 'seated', 'seated', 1);
  const slack = pathBeltPose(desc, 'seated', 'slack', 1);
  const tensioner = (pose: typeof seated) => pose.geometry.nodes.find(node => node.id === 'tensioner')!.center_mm;
  assert.deepEqual(tensioner(seated), [0, -48]);
  assert.deepEqual(tensioner(slack), [0, -53]);
  const sideways = validatePathBeltDescriptor(zLoop({states: {
    seated: {offsets: {tensioner: [0, 0]}, commonRadiusMm: HOLD_LENGTH},
    sideways: {offsets: {tensioner: [3, 0]}, commonRadiusMm: HOLD_LENGTH},
  }}), 'sideways');
  const moved = pathBeltPose(sideways, 'seated', 'sideways', 1);
  assert.deepEqual(tensioner(moved), [3, -48], 'an offset in X moves the same node');
  assert.ok(Math.abs(moved.geometry.lengthErrorMm!) < 1e-9, 'and the loop still holds its length');
});

test('an open route threads by route progress and tensions a carriage end by its own offset', () => {
  const nodes = [
    {id: 'anchor_start', centreMm: [11.30, -0.06], radiusMm: 0},
    {id: 'idler', centreMm: [89.75, -5.75], radiusMm: 5.69, wrap: 'cw'},
    {id: 'motor', centreMm: [92, -92], radiusMm: 6.05, wrap: 'ccw'},
    {id: 'anchor_end', centreMm: [-2.25, -0.06], radiusMm: 0},
  ];
  const desc = validatePathBeltDescriptor({
    kind: 'belt', model: 'path-belt', topology: 'open', plane: {zMm: -10.5, widthMm: 6}, nodes,
    states: {
      start: {routeMm: 0},
      partial: {routeMm: 300},
      threaded: {routeMm: 1e9},
      relieved: {routeMm: 1e9, offsets: {anchor_start: [2, 0]}},
    },
  }, 'open');
  const start = pathBeltPose(desc, 'start', 'start', 1);
  assert.equal(start.routeMm, 0, 'nothing is threaded at the start state');
  const threaded = pathBeltPose(desc, 'start', 'threaded', 1);
  assert.equal(threaded.routeMm, threaded.totalLength, 'a route progress past the end threads the whole belt');
  const half = pathBeltPose(desc, 'start', 'partial', 0.5);
  assert.ok(Math.abs(half.routeMm - 150) < 1e-9, 'route progress interpolates linearly between states');
  const relieved = pathBeltPose(desc, 'threaded', 'relieved', 1);
  assert.ok(relieved.totalLength < threaded.totalLength - 1.9, 'relieving the carriage end by 2 mm shortens the route by about 2 mm');
});

test('the planes come from the descriptor, not a fixed assumption', () => {
  const upper = validatePathBeltDescriptor(zLoop({plane: {zMm: -31.5, widthMm: 6}}), 'lower');
  const other = validatePathBeltDescriptor(zLoop({plane: {zMm: -10.5, widthMm: 9}}), 'upper');
  assert.equal(upper.plane.zMm, -31.5);
  assert.equal(other.plane.zMm, -10.5);
  assert.equal(other.plane.widthMm, 9);
});

test('the teeth are periodic around the closed loop, the pitch fitting the loop length', () => {
  const pose = pathBeltPose(zDescriptor(), 'seated', 'seated', 1);
  const teeth = pathBeltTeeth(pose, zDescriptor());
  assert.equal(teeth.length, Math.round(MATERIAL_MM / PATH_BELT_TOOTH_PITCH_MM), 'the count is the loop length over the 2 mm pitch');
  const spacing = pose.totalLength / teeth.length;
  for (let index = 1; index < teeth.length; index += 1) {
    const gap = teeth[index]!.materialDistance - teeth[index - 1]!.materialDistance;
    assert.ok(Math.abs(gap - spacing) < 1e-9, 'every tooth sits one spacing from the last, seam included');
  }
});

test('the descriptor is validated strictly and every refusal names its field', () => {
  assert.throws(() => zDescriptor({topology: 'loop'}), /topology must be open or closed/);
  assert.throws(() => zDescriptor({unknownField: 1}), /unsupported fields: unknownField/);
  assert.throws(() => zDescriptor({materialLengthMm: undefined}), /materialLengthMm is required/);
  assert.throws(() => zDescriptor({nodes: [
    {id: 'a', centreMm: [0, 0], radiusMm: 5},
    {id: 'b', centreMm: [10, 0], radiusMm: 5, wrap: 'ccw'},
    {id: 'c', centreMm: [0, 10], radiusMm: 5, wrap: 'ccw'},
  ]}), /must name its wrap/);
  assert.throws(() => zDescriptor({nodes: [
    {id: 'a', centreMm: [0, 0], radiusMm: 0, wrap: 'ccw'},
    {id: 'b', centreMm: [10, 0], radiusMm: 5, wrap: 'ccw'},
    {id: 'c', centreMm: [0, 10], radiusMm: 0},
  ]}), /is a fixed point and takes no wrap/);
  assert.throws(() => zDescriptor({states: {seated: {offsets: {ghost: [0, 0]}, commonRadiusMm: HOLD_LENGTH}}}), /names unknown node ghost/);
  assert.throws(() => zDescriptor({states: {seated: {routeMm: 10, commonRadiusMm: HOLD_LENGTH}}}), /routeMm does not apply to a closed belt/);
  assert.throws(() => zDescriptor({states: {seated: {offsets: {}}}}), /must declare commonRadiusMm/);
  assert.throws(() => validatePathBeltDescriptor(zLoop({plane: {zMm: -265.25, widthMm: 0}})), /widthMm must be > 0/);
});

test('two wrap senses that name no common tangent are refused, not guessed', () => {
  const a: PathNode = {id: 'a', center_mm: [0, 0], radius_mm: 5};
  const b: PathNode = {id: 'b', center_mm: [0, 0.001], radius_mm: 5};
  assert.throws(() => tangentFromWraps(a, b, 'ccw', 'cw'), /not one/);
});

test('a loop builder refuses fewer than three nodes', () => {
  assert.throws(() => buildLoopPath([
    {id: 'a', center_mm: [0, 0], radius_mm: 0},
    {id: 'b', center_mm: [1, 0], radius_mm: 0},
  ], {tangents: [], arcsByNode: {}}), /at least three nodes/);
});

test('a belt is sized for the nearest build of a row that names it', () => {
  const before = { matrix: MATRIX_STATE.MAT, descriptors: MODEL_STATE.smartObjectDescriptors, build: MODEL_STATE.BUILD };
  const axes = [{id: 'drive', values: [{code: '2'}, {code: 'A'}]}, {id: 'width', values: [{code: '6'}, {code: '9'}]}];
  const row = (id: string, cells: Record<string, Record<string, string>>) => ({id, smartObjects: ['two-motor'], cells});
  setMatrix('MAT', {version: 1, axes, sections: [], rows: [row('narrow', {drive: {A: 'out'}, width: {6: 'need'}}), row('wide', {drive: {A: 'out'}, width: {9: 'need'}})]});
  setModel('smartObjectDescriptors', {format: 'monolith-smart-objects-v1', descriptors: {'two-motor': zLoop()}});
  setModel('BUILD', null);
  setConfiguration('treeCfg', {drive: '2', width: '9'});
  assert.deepEqual(beltConfig(beltDescriptor('two-motor')), {drive: '2', width: '9'}, 'a build that has the belt sizes it');
  setConfiguration('treeCfg', {drive: 'A', width: '9'});
  assert.deepEqual(beltConfig(beltDescriptor('two-motor')), {drive: '2', width: '9'}, 'in any other build it keeps the options its row accepts');
  setConfiguration('treeCfg', {});
  setMatrix('MAT', before.matrix); setModel('smartObjectDescriptors', before.descriptors); setModel('BUILD', before.build);
});
