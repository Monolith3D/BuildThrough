// The turning picture of a part: how it turns, what it gives back when it closes, and when the dialog around it is drawn again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueSnapshot } from '../core/catalogue.js';

const THREE = await import('three');
const { ST } = await import('../core/state.js');
const { setModel } = await import('../core/state-model.js');
const { bomPreviewOrientation, catalogueToPaint, mountBomPreview } = await import('./bom-preview.js');

const turned = (ms: number) => bomPreviewOrientation(ms, new THREE.Quaternion());

test('the part starts as it is built in, and the same moment always shows the same side', () => {
  assert.deepEqual(turned(0).toArray(), [0, 0, 0, 1]);
  const held = new THREE.Quaternion(), before = bomPreviewOrientation(5123, held).toArray();
  assert.equal(bomPreviewOrientation(9000, held), held, 'the turn is written where it is asked for');
  assert.notDeepEqual(held.toArray(), before);
  assert.deepEqual(bomPreviewOrientation(5123, held).toArray(), before);
});

test('it turns evenly about an axis that keeps changing, and never grows', () => {
  const step = 1000 / 30;
  for (let frame = 0; frame <= 1800; frame++) assert.ok(Math.abs(turned(frame * step).length() - 1) < 1e-12, String(frame));
  const speeds = Array.from({ length: 1800 }, (_, frame) => {
    const { x, y, z, w } = turned(frame * step).invert().premultiply(turned((frame + 1) * step));
    return new THREE.Vector3(x, y, z).multiplyScalar(Math.sign(w)).normalize().multiplyScalar(2 * Math.acos(Math.min(1, Math.abs(w))) / (step / 1000));
  });
  assert.ok(Math.max(...speeds.map(speed => speed.length())) < 1.4, 'less than 81 degrees a second');
  assert.ok(Math.max(...speeds.slice(1).map((speed, i) => speed.distanceTo(speeds[i] as typeof speed))) < 0.04, 'no jump in speed or axis');
  assert.ok(Math.min(...speeds.map(speed => Math.abs(speed.clone().normalize().dot((speeds[0] as typeof speed).clone().normalize())))) < 0.1, 'the axis moves away from where it began');
});

test('every side can be read within twenty seconds', () => {
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(side => new THREE.Vector3(...side)), eye = new THREE.Vector3(-0.6124, 0.5, 0.6124).normalize();
  const views = Array.from({ length: 201 }, (_, i) => eye.clone().applyQuaternion(turned(i * 100).invert()));
  assert.deepEqual(sides.filter(side => !views.some(view => side.dot(view) > Math.cos(42 * Math.PI / 180))), []);
});

test('a picture that cannot be drawn is hidden and gives back everything made for it', () => {
  const given: string[] = [], geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial(), teeth = new THREE.InstancedMesh(geometry, material, 1);
  for (const [name, thing] of Object.entries({ geometry, material, teeth })) (thing as { addEventListener(type: 'dispose', listener: () => void): void }).addEventListener('dispose', () => { given.push(name); });
  class Canvas { parentElement = { hidden: false }; getContext = () => ({ createImageData: () => { throw new Error('no memory'); } }); }
  const canvas = new Canvas(), { warn } = console;
  Object.assign(globalThis, { HTMLCanvasElement: Canvas, document: { addEventListener: () => undefined, removeEventListener: () => undefined } });
  Object.assign(ST, { renderer: {}, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() });
  setModel('registry', new Map([['belt|a', { meshes: [], smartObject: { instance: { previewObject: () => ({ object: new THREE.Group().add(teeth), materials: [material], geometries: [geometry] }) } } }]]) as never);
  console.warn = () => undefined;
  try { mountBomPreview({ querySelector: () => canvas } as unknown as ParentNode, ['belt|a']); } finally { console.warn = warn; }
  assert.deepEqual([canvas.parentElement.hidden, given.sort()], [true, ['geometry', 'material', 'teeth']]);
});

test('a dialog is drawn again for a catalogue it has not shown, whoever stored it first', () => {
  const [old, fresh, same] = ['r0', 'r1', 'r1'].map(revision => ({ revision }) as unknown as CatalogueSnapshot) as [CatalogueSnapshot, CatalogueSnapshot, CatalogueSnapshot];
  assert.deepEqual([catalogueToPaint(null, fresh), catalogueToPaint(old, fresh), catalogueToPaint(same, fresh), catalogueToPaint(same, null)], [fresh, fresh, null, null]);
});
