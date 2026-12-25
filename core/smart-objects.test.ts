// Things a driver draws, such as belts: how they come into the model, and how Configure shows them.
// Run: node --test core/smart-objects.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { DrawnThing } from './guide.js';
import { draw, model, open, thing } from './model.support.ts';
import type { SmartObjectInstance } from './smart-objects.js';

const { applySmartObjectDrivenRotations, applySmartObjectsConfigureState, syncSmartObjectRegistry } = await import('./smart-objects.js');
const { putBack } = await import('./meshlib.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { narrates } = await import('./smart-descriptor.js');
const { showPage } = await import('./page-player.js');
const { setGuide } = await import('./state-guide.js');
const { MODEL_STATE } = await import('./state-model.js');

const box = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
const belt = (more: Partial<SmartObjectInstance> = {}): SmartObjectInstance => ({ meshes: [box()], apply: () => undefined, ...more });
const onePage = (drawn: DrawnThing[], shows = drawn.map(({ key }) => key)) => open([{ id: 'one', shows }], { drawn });

test('a drawn thing waits unseen for a page that shows it, is drawn once, and goes with its guide', () => {
  const { 'occ|old': old } = model({ 'occ|old': [0, 0, 0] }), place = old.parent;
  let thrownAway = 0;
  onePage([thing('x', 'loose')]);
  draw(() => belt({ dispose: () => { thrownAway++; } }));
  const mesh = MODEL_STATE.registry.get('belt|x')?.meshes[0];
  assert.deepEqual([mesh?.parent, mesh?.visible], [place, false]);
  syncSmartObjectRegistry();
  assert.deepEqual([MODEL_STATE.registry.size, thrownAway, mesh?.parent], [2, 1, null], 'drawn again, not twice');
  setGuide('GUIDE', null);
  syncSmartObjectRegistry();
  assert.deepEqual([...MODEL_STATE.registry.keys()], ['occ|old']);
});

test('a thing that cannot be drawn is left out and named', t => {
  t.mock.method(console, 'warn', () => undefined);
  model({});
  onePage([thing('ok', 'on'), thing('broken', 'on'), thing('empty', 'on'), thing('unknown', 'on', { key: 'lamp|unknown', kind: 'lamp' })]);
  draw(({ id }) => { if (id === 'broken') throw new Error('no path'); return (id === 'empty' ? null : belt()) as SmartObjectInstance; });
  assert.deepEqual(syncSmartObjectRegistry(), { objects: 1, errors: ['belt|broken: no path', 'belt|empty drew nothing', 'lamp|unknown has no registered lamp driver'] });
});

test('a thing left aside by a transition is back at its seat on the next page', () => {
  model({});
  onePage([thing('x', 'loose')]);
  const seated = box();
  seated.position.set(1, 2, 3);
  draw(() => belt({ meshes: [seated] }));
  seated.position.y += 1500;
  showPage(0, 1);
  assert.deepEqual(seated.position.toArray(), [1, 2, 3]);
});

test('a view of other parts beside the work does not turn the real ones', () => {
  const { 'occ|real': real } = model({ 'occ|real': [0, 0, 0] });
  onePage([thing('view', 'on', { role: 'narration' })]);
  draw(() => belt({ drivenRotations: () => [{ key: 'occ|real', axis: new THREE.Vector3(0, 0, 1), angle: 1 }] }));
  showPage(0, 1);
  assert.deepEqual([real.quaternion.w, MODEL_STATE.registry.get('belt|view')?.narrationOnly], [1, true]);
});

test('a belt turns the pulleys it runs over by how far it went, and back', () => {
  const { pulley } = model({ pulley: [0, 0, 0] });
  let angle = 0;
  onePage([thing('x', 'loose')], ['pulley', 'belt|x']);
  draw(() => belt({ followsCarriers: () => true, drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle }] }));
  const turned = [1, 1, 0.5, 0].map(now => { angle = now; showPage(0, 1); return Math.round(2e6 * Math.asin(pulley.quaternion.z)) / 1e6; });
  assert.deepEqual(turned, [1, 1, 0.5, 0]);
});

test('what sits in a pulley goes round with it, and back', () => {
  const { screw } = model({ pulley: [10, 0, 0], screw: [14, 0, 0] });
  let angle = 0;
  Object.assign(MODEL_STATE.registry.get('pulley') ?? {}, { turnsWith: ['screw', 'gone'] });
  onePage([thing('x', 'loose')], ['pulley', 'screw', 'belt|x']);
  draw(() => belt({ followsCarriers: () => true, drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle }] }));
  const seen = [1, 1, 2, 0].map(quarters => { angle = quarters * Math.PI / 2; showPage(0, 1); return [...screw.position.toArray(), 2 * Math.asin(screw.quaternion.z) / (Math.PI / 2)].map(v => Math.round(v * 1e6) / 1e6 + 0); });
  assert.deepEqual(seen, [[10, 4, 0, 1], [10, 4, 0, 1], [6, 0, 0, 2], [14, 0, 0, 0]]);
});

test('a screw driven into a pulley goes in at its hole, whatever a belt or Configure had turned before', () => {
  const { pulley, screw } = model({ pulley: [10, 0, 0], screw: [14, 0, 0] }), quarter = Math.PI / 2;
  Object.assign(MODEL_STATE.registry.get('pulley') ?? {}, { turnsWith: ['screw'] });
  open([
    { id: 'lock', shows: ['pulley', 'screw'], moving: ['screw'], moves: [{ parts: ['screw'], start: 0, ms: 500, from: [6, 0, 0], to: [0, 0, 0], how: { screw: true } }] },
    { id: 'after', shows: ['pulley', 'screw'] },
    { id: 'belt', shows: ['pulley', 'screw', 'belt|x'] },
  ], { drawn: [thing('x', 'loose')] });
  draw(() => belt({ drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle: quarter }] }));
  const seen = (): number[] => [...screw.position.toArray(), pulley.quaternion.angleTo(new THREE.Quaternion()) / quarter].map(v => Math.round(v * 1e4) / 1e4 + 0);
  const at = (index: number, progress = 1): number[] => { showPage(index, progress); return seen(); };
  applyCanonicalConfigureState();
  assert.deepEqual([seen(), at(0, 0), at(0), at(1), at(2), at(0), at(1), at(2)], [[10, 4, 0, 1], [20, 0, 0, 0], [14, 0, 0, 0], [14, 0, 0, 0], [10, 4, 0, 1], [14, 0, 0, 0], [14, 0, 0, 0], [10, 4, 0, 1]]);
});

test('a copy of a pulley lies there as the pulley was made, whatever a belt had turned before, and stays so', () => {
  const { pulley } = model({ pulley: [10, 0, 0], screw: [14, 0, 0] }), quarter = Math.PI / 2;
  Object.assign(MODEL_STATE.registry.get('pulley') ?? {}, { turnsWith: ['screw'] });
  const build = (): void => {
    open([{ id: 'belt', shows: ['pulley', 'screw', 'belt|x'] }, { id: 'second', shows: ['pulley', 'screw', 'tmpdup|more'] }], { drawn: [thing('x', 'loose')], copies: [{ id: 'more', parts: ['pulley', 'screw'], copies: 1, offset: [50, 0, 0], page: 1 }] });
    draw(() => belt({ drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle: quarter }] }));
  };
  const copied = (): number[][] => (MODEL_STATE.registry.get('tmpdup|more')?.meshes ?? []).map(({ position, quaternion }) => [...position.toArray(), quaternion.angleTo(new THREE.Quaternion()) / quarter].map(v => Math.round(v * 1e4) / 1e4 + 0));
  build();
  const seen = [() => { showPage(0, 1); build(); }, applyCanonicalConfigureState, () => { applyCanonicalConfigureState(); build(); }].map(before => { before(); const turned = pulley.quaternion.w < 1; showPage(1, 1); return [turned, ...copied()]; });
  assert.deepEqual([seen, pulley.quaternion.w], [[1, 2, 3].map(() => [true, [60, 0, 0, 0], [64, 0, 0, 0]]), 1]);
});

test('a pulley no belt runs over is at rest, on a page and in Configure', () => {
  const { pulley } = model({ pulley: [0, 0, 0] }), turned = () => Math.round(2e6 * Math.asin(pulley.quaternion.z)) / 1e6;
  open([{ id: 'driven', shows: ['pulley', 'belt|x'] }, { id: 'alone', shows: ['pulley'] }], { drawn: [thing('x', 'loose')] });
  draw(() => belt({ drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle: 1 }] }));
  const seen = [0, 1, 0].map(index => { showPage(index, 1); return turned(); });
  applyCanonicalConfigureState();
  const inConfigure = turned();
  open([{ id: 'driven', shows: ['pulley', 'belt|x'] }], { drawn: [thing('x', 'loose')], cells: { 'belt|x': { drive: { other: 'need' } } } });
  applyCanonicalConfigureState();
  assert.deepEqual([seen, inConfigure, turned()], [[1, 0, 1], 1, 0]);
});

test('a pulley that a step had turned before the first belt ran over it is put back as it was made', () => {
  const { pulley } = model({ pulley: [0, 0, 0] }), at = (angle: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
  pulley.userData.baseQuat = pulley.quaternion.clone();
  pulley.quaternion.copy(at(2));
  applySmartObjectDrivenRotations(belt({ drivenRotations: () => [{ key: 'pulley', axis: new THREE.Vector3(0, 0, 1), angle: 1 }] }));
  const turned = pulley.quaternion.angleTo(at(3));
  putBack(pulley);
  assert.deepEqual([turned, pulley.quaternion.angleTo(at(0))].map(angle => Math.round(angle * 1e4)), [0, 0]);
});

const elsewhere = { cells: { 'belt|x': { drive: { other: 'need' as const } } } };
/** The state Configure shows after pages that pull a belt tight and let it go a little again. */
function inConfigure(order?: string[], more = {}, states: readonly (readonly [string, string])[] = [['loose', 'threaded'], ['threaded', 'tight'], ['tight', 'threaded']]): string | undefined {
  let shown: string | undefined;
  model({ pin: [0, 0, 0] });
  const shows = ['pin', 'belt|x'];
  open([{ id: 'still', shows }, ...states.map(([from, to], i) => ({ id: 'p' + i, shows, drawn: [['belt|x', from, to] as [string, string, string]] }))], { drawn: [thing('x', 'loose')], ...more });
  draw(() => belt({ apply: (_from, to) => { shown = to; }, ...(order && { stateOrder: () => order }) }));
  applySmartObjectsConfigureState();
  return shown;
}
test('Configure shows a belt as far along as this build ever brings it', () => {
  assert.equal(inConfigure(['loose', 'threaded', 'tight']), 'tight');
  assert.equal(inConfigure(), 'threaded', 'without an order of states the last page counts');
  assert.equal(inConfigure(['something', 'else']), 'threaded');
  assert.equal(inConfigure(['loose', 'threaded', 'tight'], {}, []), 'tight', 'a belt no page of the build moves is shown finished');
  assert.equal(inConfigure(['loose', 'threaded', 'tight'], elsewhere), undefined, 'a belt this build does not have is not solved');
});

test('Configure hides a belt by itself, or in a build without it', () => {
  model({ pin: [0, 0, 0] });
  const shown = (excluded?: (key: string) => boolean, more = {}) => {
    open([{ id: 'one', shows: ['pin', 'belt|x'] }], { drawn: [thing('x', 'loose')], ...more });
    draw(() => belt());
    applySmartObjectsConfigureState(excluded);
    return MODEL_STATE.registry.get('belt|x')?.meshes[0]?.visible;
  };
  assert.deepEqual([shown(), shown(key => key === 'pin'), shown(key => key === 'belt|x'), shown(undefined, elsewhere)], [true, true, false, false]);
});

test('a drawn part takes the narration role of its descriptor, unless it has its own', () => {
  const table = { view: { role: 'narration' }, copy: { extends: 'view' } };
  assert.deepEqual([narrates({ descriptor: 'view' }, table), narrates({ descriptor: 'copy' }, table), narrates({ role: 'build', descriptor: 'view' }, table), narrates({ descriptor: 'belt' }, table), narrates({ descriptor: 'view' }, undefined)], [true, true, false, false, false]);
});
