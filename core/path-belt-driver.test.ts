// A belt that follows a path, as the belt driver draws it. The path itself is tested in core/path-belt.test.ts.
// Run: node --test core/path-belt-driver.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadBeltDescriptorData, registerBeltModel, resolveToothedContacts } from './belt-driver/index.js';
import { pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor } from './belt-driver/path_belt_model.js';
import { SmartBeltSolver } from './belt-driver/path_solver.js';
import type { Owner } from './build-projects.js';
import { must } from './checked.js';
import { thing } from './model.support.ts';
import { smartObjectDriver } from './smart-objects.js';
import { loadedProject } from './state-doubles.support.ts';

const node = (id: string, centreMm: [number, number], radiusMm = 0, wrap?: 'cw' | 'ccw') => ({ id, centreMm, radiusMm, ...(wrap && { wrap }) });
const loop = {
  kind: 'belt', model: 'path-belt', topology: 'closed', plane: { zMm: -265.25, widthMm: 6 }, materialLengthMm: 658.009, appearance: { body: 'Rubber - Soft', teeth: 'Belt Tooth Face' },
  nodes: [node('right', [91, -91], 6.05, 'ccw'), node('rear', [0, 91], 6.05, 'ccw'), node('left', [-91, -91], 6.05, 'ccw'), node('tensioner', [0, -48], 5.69, 'cw')],
  commonRadius: { nodes: ['right', 'rear', 'left'] },
  states: { slack: { offsets: { tensioner: [0, -5] }, commonRadiusMm: 'hold-length' }, seated: { offsets: { tensioner: [0, 0] }, commonRadiusMm: 'hold-length' } },
};
const strand = {
  ...loop, topology: 'open', teethSide: 'right', materialLengthMm: undefined, commonRadius: undefined, states: { start: { routeMm: 0 }, seated: {} },
  nodes: [node('start', [-10, 0]), node('idler', [-70, -6], 5.69, 'ccw'), node('return', [-70, -60], 5.69, 'ccw'), node('motor', [-72, -72], 6.05, 'cw'), node('rear left', [-72, 72], 6.05, 'cw'), node('rear right', [72, 72], 6.05, 'cw'), node('joint', [72, 6], 6.05, 'cw'), node('end', [4, 0])],
};
const mirrored = { ...strand, teethSide: undefined, nodes: strand.nodes.map(({ centreMm: [x, y], wrap, ...rest }) => ({ ...rest, centreMm: [-x, y], ...(wrap && { wrap: wrap === 'cw' ? 'ccw' : 'cw' }) })) };

function belt(descriptor: object) {
  const project = { ...loadedProject('one', { smartObjects: { format: 'monolith-smart-objects-v1', descriptors: { belt: descriptor } } }), role: 'guide' as const, config: {} };
  const instance = must(must(smartObjectDriver('belt'), 'the belt driver').create({ record: thing('x', 'seated'), parent: new THREE.Group(), owner: () => ({ build: { projects: [project], pairs: [], choices: {}, size: {}, hidden: new Map() }, project, parts: [] }) }), 'a belt');
  return { instance, band: instance.meshes[0] as THREE.Mesh };
}

test('a belt lies in the plane and has the width its project gives it', () => {
  const { instance, band } = belt(loop);
  instance.apply('seated', 'seated', 1);
  const { min, max } = must(band.geometry.boundingBox, 'the box of the belt');
  assert.deepEqual([min.z, max.z], [-268.25, -262.25]);
});

test('a belt is drawn all the way from one state to the next, and Configure can read their order', () => {
  const { instance, band } = belt(loop);
  assert.deepEqual(instance.stateOrder?.(), ['slack', 'seated']);
  const drawn = [0, 0.5, 1].map(progress => { instance.apply('seated', 'slack', progress); return band.visible && band.geometry.drawRange.count > 0; });
  assert.deepEqual(drawn, [true, true, true]);
});

test('the ends of a belt guide the camera and are never seen themselves', () => {
  const ends = belt(strand).instance.meshes.slice(1);
  assert.equal(ends.length, 3);
  assert.ok(ends.every(({ material, userData }) => !(material as THREE.Material).visible && !userData.noFrame));
});

test('a belt that cannot close at a state is hidden and reported once, instead of drawn wrong', t => {
  const warned = t.mock.method(console, 'warn', () => undefined), { instance, band } = belt({ ...loop, materialLengthMm: 600 });
  instance.apply('seated', 'slack', 1);
  instance.apply('seated', 'slack', 0.5);
  assert.deepEqual([band.visible, instance.hasFailed?.(), warned.mock.callCount()], [false, true, 1]);
});

test('a belt with a wrong description is refused by name', () => {
  assert.throws(() => belt({ ...loop, topology: 'figure-eight' }), /topology must be open or closed/);
  assert.throws(() => belt({ ...strand, teethSide: 'up' }), /teethSide must be left or right/);
  assert.throws(() => belt({ kind: 'belt', model: 'nobody' }), /unsupported belt model nobody/);
});

test('a project can bring its own belt model with its own data', async () => {
  const read: string[] = [], own = { meshes: [], apply: () => undefined };
  registerBeltModel('own', { create: () => own, loadData: async (descriptors, root, readJson) => { for (const { model, paths } of Object.values(descriptors)) if (model === 'own') await readJson(root + String(paths)); } });
  await loadBeltDescriptorData({ descriptors: { belt: { kind: 'belt', model: 'own', paths: 'own.json' } } }, 'project', url => { read.push(url); return Promise.resolve({}); });
  assert.deepEqual([read, belt({ kind: 'belt', model: 'own' }).instance], [['project/own.json'], own]);
});

test('every face of a belt looks outward, on either side of the teeth', () => {
  for (const descriptor of [loop, strand, mirrored]) {
    const { instance, band: { geometry } } = belt(descriptor);
    instance.apply('seated', 'seated', 1);
    const index = must(geometry.index, 'index'), corner = (name: string, i: number) => new THREE.Vector3().fromBufferAttribute(geometry.getAttribute(name), index.getX(i));
    let faces = 0;
    for (let i = 0; i < geometry.drawRange.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => corner('position', i + k)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3], out = b.sub(a).cross(c.sub(a));
      if (out.lengthSq() < 1e-14) continue;
      faces++;
      assert.ok([0, 1, 2].every(k => out.dot(corner('normal', i + k)) > 0), `face ${i / 3}`);
    }
    assert.ok(faces > 100);
  }
});

test('the teeth run on the toothed pulleys and the smooth back on the idlers', () => {
  for (const raw of [strand, mirrored]) {
    const descriptor = validatePathBeltDescriptor(raw), pose = pathBeltPose(descriptor, 'seated', 'seated', 1), { path } = pose.geometry, sides = new Map<string, Set<boolean>>();
    for (const { materialDistance, point, normal } of pathBeltTeeth(pose, descriptor)) {
      const around = must(path.primitives[SmartBeltSolver.pointAtDistance(path, materialDistance).primitiveIndex], 'primitive');
      if (around.type !== 'arc') continue;
      const inward = (point[0] - around.center[0]) * normal[0] + (point[1] - around.center[1]) * normal[1] < 0, kind = around.radius < 6 ? 'idler' : 'pulley';
      sides.set(kind, (sides.get(kind) ?? new Set()).add(inward));
    }
    assert.deepEqual([sides.get('pulley'), sides.get('idler')], [new Set([true]), new Set([false])]);
  }
});

test('a pulley takes along what sits in it off its axis, such as its set screws, and nothing it runs on or beside', () => {
  const part = (key: string, size: [number, number, number], [x, y, z]: [number, number, number], comp = key) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size)); mesh.position.set(x - 72, y - 72, z); return [key, { comp, meshes: [mesh], m: [0, 1, 0, -7.2, 0, 0, 1, -7.2, 1, 0, 0, -1, 0, 0, 0, 1] }] as unknown as Owner['parts'][number]; };
  const parts = [
    part('pulley', [15, 15, 16], [0, 0, 0]), part('set screw', [2.5, 4, 4], [5, 0, 5]), part('its twin', [4, 2.5, 4], [0, 5, 5]), part('longer set screw', [3.6, 4, 4], [5.9, 0, 5]),
    part('shaft', [5, 5, 60], [0, 0, 10]), part('shim', [8, 8, 0.5], [0, 0, 7]), part('shim beside it', [8, 8, 0.5], [0, 0, 8.3]), part('screw past its corner', [3, 3, 8], [6, 6, 0]), part('pin beside its rim', [3, 3, 8], [5, 5, 0]),
    part('mount', [60, 60, 20], [2, 2, 0]), part('set screw of another', [2.5, 4, 4], [45, 0, 5]),
  ];
  const { path } = pathBeltPose(validatePathBeltDescriptor(strand, 'd'), 'seated', 'seated', 1).geometry;
  assert.deepEqual([...resolveToothedContacts({ parts } as unknown as Owner, path, new THREE.Matrix4(), new THREE.Vector3(0, 0, 1), ['pulley'])], [['motor', 'pulley']]);
  assert.deepEqual(parts.flatMap(([, { turnsWith }]) => turnsWith ? [turnsWith] : []), [['set screw', 'its twin', 'longer set screw']]);
});
