// More of the same parts, drawn beside the work.
// Run: node --test core/copies.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Quat, Vec } from './guide.ts';
import { model, open, pose, thing } from './model.support.ts';

const { must } = await import('./checked.ts');
const { copiesStandFor, geometryWindow } = await import('./copies.ts');
const { dress } = await import('./materials.ts');
const { openGuideOfBuild } = await import('./open-guide.ts');
const { showPage } = await import('./page-player.ts');
const { registerContextGenerator } = await import('./project-plugins.ts');
const { setAuthored } = await import('./state-authored.ts');
const { setConfiguration } = await import('./state-configuration.ts');
const { pages } = await import('./state-guide.ts');
const { MODEL_STATE, setModel } = await import('./state-model.ts');
const { setSettings } = await import('./state-settings.ts');

const HOME: Vec = [0, 0, 0], quarter: Quat = [0, 0, 0.707107, 0.707107];
const drawn = (id = 'more'): THREE.Mesh[] => MODEL_STATE.registry.get('tmpdup|' + id)?.meshes ?? [];
const spots = (): number[][] => drawn().map(({ position }) => position.toArray().map(Math.round));

test('copies lie one pitch apart beside their part, posed as it is on their page', () => {
  const { a } = model({ a: [1, 0, 0] });
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a'], copies: 2, offset: [5, 0, 0], lay: [{ parts: ['a'], at: [10, 0, 0], turn: quarter }] }] });
  showPage(0, 0);
  assert.deepEqual(drawn().map(pose), [[15, 1, 0, ...quarter], [20, 1, 0, ...quarter]]);
  assert.ok(drawn().every(copy => copy.visible && copy.geometry === a.geometry));
});

test('many copies fill a grid: the taught part first, then the rows behind it', () => {
  model({ a: HOME });
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a'], copies: 10, offset: [30, 0, 0], columns: 4, rowOffset: [0, -40, 0], slot: 2 }] });
  showPage(0, 0);
  assert.deepEqual([1, 2, 3, 10].map(n => spots()[n - 1]), [[60, 0, 0], [90, 0, 0], [0, -40, 0], [90, -80, 0]]);
});

test('copies show on their own pages, and only of the parts this build has', () => {
  model({ a: HOME, b: [0, 20, 0] });
  const show = (has?: (key: string) => boolean) => {
    open([{ id: 'one', shows: ['a', 'b'] }, { id: 'two', shows: ['a', 'b', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a', 'b'], copies: 1, offset: [50, 0, 0], standsFor: ['a', 'b', 'a'], page: 1 }] }, has);
    return [0, 1].map(index => { showPage(index, 0); return drawn().filter(({ visible }) => visible).length; });
  };
  assert.deepEqual(show(), [0, 2]);
  assert.deepEqual(copiesStandFor(must(pages()[1], 'two')), ['a', 'b'], 'each real part they stand for counts once');
  assert.deepEqual(show(key => key !== 'b'), [0, 1]);
  assert.deepEqual(copiesStandFor(must(pages()[1], 'two')), ['a']);
  open([{ id: 'one', shows: ['b'] }, { id: 'two', shows: ['b', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a'], copies: 1, offset: [50, 0, 0], standsFor: ['b'], page: 1 }] }, key => key !== 'a');
  assert.deepEqual(copiesStandFor(must(pages()[1], 'two')), [], 'a copy whose own parts are missing stands for nothing');
});

test('a copy for another place lies there, turned as the part in that place', () => {
  const { there } = model({ a: HOME, there: [-150, 0, 50] });
  there.quaternion.set(...quarter).normalize();
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a'], copies: 1, offset: HOME, destinations: [{ source: 'a', target: 'there' }] }] });
  showPage(0, 0);
  assert.deepEqual(drawn().map(pose), [[-150, 0, 50, ...quarter]]);
});

test('a copy that looks at one corner is cut to it, and a build without that corner has no such copy', () => {
  model({ a: HOME });
  registerContextGenerator({ id: 'corner', smartKind: 'corner', clipWindow: (_: unknown, { side }: Record<string, string>) => side === 'left' ? { min: [-9, -9, -9], max: [0, 9, 9] } : null } as never);
  const show = (side: string): number[][] => {
    setConfiguration('treeCfg', { side });
    open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a'], copies: 1, offset: HOME, clip: 'corner|x' }], drawn: [thing('x', 'on', { key: 'corner|x', kind: 'corner' })] });
    openGuideOfBuild();
    showPage(0, 0);
    return drawn().map(({ geometry }) => { geometry.computeBoundingBox(); return [geometry.boundingBox?.min.x ?? 0, geometry.boundingBox?.max.x ?? 0]; });
  };
  assert.deepEqual(show('left'), [[-5, 0]]);
  assert.deepEqual(show('right'), []);
});

/** The faces of a cut part that lie in the cut at height `z`, by their middles and their area together. */
function section(source: THREE.BufferGeometry, z: number, box: [Vec, Vec]) {
  const p = geometryWindow(source, new THREE.Matrix4(), { min: box[0], max: box[1] }).getAttribute('position'), corner = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i), middles: THREE.Vector3[] = [];
  let area = 0;
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
    if ([a, b, c].some(point => Math.abs(point.z - z) > 1e-6)) continue;
    middles.push(a.clone().add(b).add(c).divideScalar(3));
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return { area, middles };
}
test('a cut is closed with the real section of the part, and its holes stay open', () => {
  assert.ok(Math.abs(section(new THREE.BoxGeometry(100, 3, 400), 10, [[-20, -3, -10], [20, 3, 10]]).area - 120) < 1e-5, '40 wide and 3 thick');
  const ring = section(new THREE.TorusGeometry(10, 3, 8, 32), 0, [[-20, -20, 0], [20, 20, 2]]);
  assert.ok(Math.abs(ring.area - 32 * Math.sin(Math.PI / 16) * (13 ** 2 - 7 ** 2) / 2) < 1e-3);
  assert.ok(ring.middles.every(({ x, y }) => Math.hypot(x, y) > 6.9));
});

test('cutting a copy leaves its part whole and keeps what its surface needs', () => {
  const source = new THREE.BoxGeometry(191.5, 3, 403), before = [...source.getAttribute('position').array], placement = new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(195, -215, 0);
  const cut = geometryWindow(source, placement, { min: [190, -240, -20], max: [200, -180, 20] }), box = cut.boundingBox?.clone().applyMatrix4(placement), { count } = cut.getAttribute('position');
  assert.deepEqual([box?.min.toArray(), box?.max.toArray()].map(corner => corner?.map(Math.round)), [[194, -240, -20], [197, -180, 20]]);
  assert.deepEqual([cut.getAttribute('normal').count, cut.getAttribute('uv').count, cut.groups.length > 0], [count, count, true]);
  assert.deepEqual([...source.getAttribute('position').array], before);
  assert.equal(geometryWindow(source, placement, { min: [1000, 1000, 1000], max: [1001, 1001, 1001] }).getAttribute('position').count, 0);
});

const library = (mats: Record<string, number[]>) => { setSettings('MATERIAL_REFERENCE_DOC', { version: 2, mats: Object.fromEntries(Object.entries(mats).map(([id, color]) => [id, { color }])) }); };
const paint = ({ material }: THREE.Mesh): string => (material as THREE.MeshStandardMaterial).color.getHexString();
const oneCopy = { copies: [{ id: 'more', parts: ['a'], copies: 2, offset: [0, 25, 0] as Vec }] };

test('a copy has the finish of its part, also when the part is lit up just then, and is thrown away when the next build draws its own', () => {
  const { a } = model({ a: HOME }), own = a.material as THREE.MeshStandardMaterial;
  own.name = 'Red';
  library({ 'n:red': [0.8, 0.1, 0.1] });
  dress([a]);
  const red = paint(a);
  own.color.set(0xffffff);
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], oneCopy);
  showPage(0, 0);
  const before = drawn();
  assert.deepEqual(before.map(paint), [red, red]);
  let thrownAway = 0;
  before.forEach(copy => { (copy.material as THREE.Material).addEventListener('dispose', () => { thrownAway++; }); });
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], oneCopy);
  showPage(0, 0);
  assert.deepEqual([thrownAway, before.some(({ parent }) => parent), drawn().length], [2, false, 2]);
});

test('a copy has the finish chosen for the part itself', () => {
  const { a } = model({ a: HOME });
  (a.material as THREE.Material).name = 'Steel Raw';
  library({ 'n:steel-raw': [1, 1, 1], 'n:steel-satin': [0.5, 0.5, 0.5], 'n:black': [0, 0, 0] });
  setModel('MATERIAL_BINDINGS', { 'n:steel-raw': 'n:steel-satin' });
  setAuthored('AUTHORED', { geometryAppearances: { geo_a: { slots: { 'n:steel-raw': 'n:black' } } } } as unknown as Parameters<typeof setAuthored<'AUTHORED'>>[1]);
  open([{ id: 'one', shows: ['a', 'tmpdup|more'] }], oneCopy);
  showPage(0, 0);
  assert.deepEqual(drawn().map(paint), ['000000', '000000']);
  setModel('MATERIAL_BINDINGS', {});
  setAuthored('AUTHORED', { geometryAppearances: {} } as unknown as Parameters<typeof setAuthored<'AUTHORED'>>[1]);
  setSettings('MATERIAL_REFERENCE_DOC', null);
});
