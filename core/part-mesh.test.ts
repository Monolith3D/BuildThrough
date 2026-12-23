// A frame walks the parts it shows, and parts of one finish share it until one of them looks different.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { setPartHighlight } from './appearance.js';
import { at } from './checked.js';
import { buildShared } from './loader.js';
import { dress } from './materials.js';
import { ModelGroup, narrowCells, returnToSharedFinish, takeOwnFinish, widenCells } from './part-mesh.js';
import { setModel } from './state-model.js';
import { ST, type BuilderRegistryEntry } from './state.js';
import { meshOpacity } from './util.js';

ST._selEm = new THREE.Color();
Object.assign(globalThis, { document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: () => 'rgb(120, 60, 200)' }) });

const PLACE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function model(names: readonly string[]) {
  const registry = new Map<string, BuilderRegistryEntry>(), mat = new THREE.MeshStandardMaterial({ name: 'black', color: 0x202020 });
  ST._m4 = new THREE.Matrix4();
  const cell = buildShared(names.map(occId => ({ occId, comp: 'bracket', m: PLACE })), new Map([['bracket', [{ geom: new THREE.BoxGeometry(), mat, meshIndex: 0 }]]]), registry) as ModelGroup;
  const root = new THREE.Group().add(cell);
  setModel('registry', registry);
  dress([root]);
  return { root, cell, parts: names.map(name => at(registry.get('occ|' + name)?.meshes ?? [], 0)) };
}
const finishOf = (mesh: THREE.Mesh) => mesh.material as THREE.MeshStandardMaterial;

test('a frame walks only the parts it shows, and everything else still finds them all', () => {
  const { root, cell, parts } = model(['a', 'b', 'c']), [a, b, c] = parts as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
  const walked = (): THREE.Object3D[] => { narrowCells(root); const seen = cell.children; widenCells(root); return [...seen]; };
  b.visible = false;
  assert.deepEqual(walked(), [a, c]);
  assert.deepEqual(cell.children, [a, b, c], 'outside a frame every part is there');
  b.visible = true;
  assert.deepEqual(walked(), [a, b, c], 'a part that shows again is walked again');
  const belt = new THREE.Mesh();
  cell.add(belt);
  belt.visible = false;
  assert.deepEqual(walked(), [a, b, c], 'a hidden object of another kind is not walked either');
  belt.visible = true;
  cell.remove(c);
  assert.deepEqual(walked(), [a, b, belt]);
});

test('a hidden part gets its place in the scene when it shows', () => {
  const { root, parts } = model(['a', 'b']), [, b] = parts as [THREE.Mesh, THREE.Mesh];
  b.visible = false;
  b.position.x = 7;
  root.updateMatrixWorld();
  b.visible = true;
  root.updateMatrixWorld();
  assert.equal(b.matrixWorld.elements[12], 7);
});

test('parts of one finish share it, and a lit part changes alone', () => {
  const { cell, parts } = model(['a', 'b']), [a, b] = parts as [THREE.Mesh, THREE.Mesh], black = finishOf(a);
  assert.equal(finishOf(b), black);
  const guest = new THREE.Mesh(a.geometry, a.material);
  guest.userData = { partKey: a.userData.partKey };
  cell.add(guest);
  takeOwnFinish(a);
  setPartHighlight(finishOf(a), 1);
  returnToSharedFinish(a);
  assert.notEqual(finishOf(a), black, 'a lit part keeps its own finish');
  assert.equal(finishOf(guest), finishOf(a), 'what a plugin drew with the finish of the part follows it');
  assert.equal(finishOf(b), black);
  assert.equal(black.emissive.getHex(), 0);
  setPartHighlight(finishOf(a), 0);
  returnToSharedFinish(a);
  assert.deepEqual([finishOf(a), finishOf(guest)], [black, black]);
});

test('a part that fades in changes alone and comes back to the shared finish', () => {
  const [a, b] = model(['a', 'b']).parts as [THREE.Mesh, THREE.Mesh], black = finishOf(a);
  meshOpacity(a, 0.4);
  assert.deepEqual([finishOf(a).opacity, finishOf(b).opacity], [0.4, 1]);
  const own = finishOf(a), { version } = own;
  assert.ok(version > black.version, 'the graphics card is told that it can be seen through');
  setPartHighlight(finishOf(a), 1);
  meshOpacity(a, 1);
  assert.notEqual(finishOf(a), black, 'it is still lit');
  setPartHighlight(finishOf(a), 0);
  meshOpacity(a, 1);
  assert.equal(finishOf(a), black);
  meshOpacity(a, 0.4);
  assert.equal(finishOf(a), own, 'the next fade wears the same finish again, nothing is made anew');
});
