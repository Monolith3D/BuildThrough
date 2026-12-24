// More of the same parts, drawn beside the work.
// Run: node --test core/copies.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Quat, Vec } from './guide.js';
import { model, open, pose } from './model.support.ts';

const { must } = await import('./checked.js');
const { copiesStandFor } = await import('./copies.js');
const { dress } = await import('./materials.js');
const { showPage } = await import('./page-player.js');
const { setAuthored } = await import('./state-authored.js');
const { pages } = await import('./state-guide.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setSettings } = await import('./state-settings.js');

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
