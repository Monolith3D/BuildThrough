// Marks a page puts on faces of its parts, and faces with a finish of their own.
// Run: node --test core/face-highlights.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { model, open } from './model.support.ts';

const { reapplyLookMaterials } = await import('./appearance.js');
const { geometryArrived } = await import('./boot.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { syncFaceAppearances, syncFaceHighlights } = await import('./face-highlights.js');
const { collectMaterials } = await import('./materials.js');
const { showPage } = await import('./page-player.js');
const { ST } = await import('./state.js');
const { setSettings } = await import('./state-settings.js');
const { pages } = await import('./state-guide.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setSurfaces } = await import('./state-surfaces.js');
const { meshOpacity } = await import('./util.js');

const face = (more: Record<string, unknown> = {}) => ({ target: 'a', geometry: 'geo_a', faces: [0, 1], color: '#ff0000', ...more });
const marked = (faces: unknown[] = [face()]) => ({ id: 'mark', shows: ['a'], marks: [{ parts: ['a'], faces }] });
/** How many triangles each mark on a part covers. */
const marks = (mesh: Mesh): number[] => (mesh.children as Mesh[]).map(({ geometry }) => geometry.getAttribute('position').count / 3);
const mark = (index: number) => syncFaceHighlights(pages()[index] ?? null);
const groups = (list: Record<string, unknown>) => ({ format: 'monolith-face-groups-v1', groups: list }) as unknown as typeof MODEL_STATE.FACE_GROUPS;

test('a page marks faces of its parts, each once, and the next page takes the marks away', () => {
  const { a } = model({ a: [0, 0, 0] });
  open([marked([face({ faces: [1, 0, 1, -1, 99] })]), { id: 'next', shows: ['a'] }]);
  mark(0);
  assert.deepEqual(marks(a), [2]);
  mark(1);
  assert.deepEqual(marks(a), []);
});

test('a mark is no material of the look', () => {
  const { a } = model({ a: [0, 0, 0] });
  open([marked([face({ through: true })])]);
  mark(0);
  ST.pivot.add(ST.spreadRoot);
  setModel('matBuckets', []);
  collectMaterials();
  assert.deepEqual(MODEL_STATE.matBuckets.flatMap(({ mats }) => mats), [a.material]);
});

test('Configure shows no marks', () => {
  const { a } = model({ a: [0, 0, 0] });
  open([marked()]);
  mark(0);
  applyCanonicalConfigureState();
  assert.deepEqual(marks(a), []);
  setSurfaces('configOn', true);
  mark(0);
  assert.deepEqual(marks(a), []);
});

test('the copies of a marked part are marked too, but not one that is cut and has other faces', () => {
  const { a } = model({ a: [0, 0, 0], b: [0, 20, 0] });
  open([{ ...marked(), shows: ['a', 'b', 'tmpdup|more'] }], { copies: [{ id: 'more', parts: ['a', 'b'], copies: 2, offset: [30, 0, 0] }] });
  showPage(0, 0);
  const [whole, cut, ...ofB] = MODEL_STATE.registry.get('tmpdup|more')?.meshes ?? [];
  assert.ok(whole && cut && ofB.length === 2);
  cut.userData.narrationOwnedGeometry = true;
  mark(0);
  assert.deepEqual([a, whole, cut, ...ofB].map(mesh => marks(mesh).length), [1, 1, 0, 0, 0]);
});

test('a mark behind its part is drawn last and is never covered, other marks can be', () => {
  const { a } = model({ a: [0, 0, 0] });
  open([marked(), marked([face({ through: true })])]);
  const look = [0, 1].map(index => { mark(index); const [overlay] = a.children as Mesh[], { depthTest, transparent } = overlay?.material as MeshBasicMaterial; return { depthTest, transparent, order: overlay?.renderOrder ?? 0 }; });
  assert.deepEqual(look.map(({ depthTest, transparent }) => [depthTest, transparent]), [[true, false], [false, true]]);
  assert.ok((look[1]?.order ?? 0) > 1000 * (look[0]?.order ?? 0));
});

test('a mark can name a group of faces that the guide or the project lists', () => {
  const { a } = model({ a: [0, 0, 0] });
  setModel('FACE_GROUPS', groups({ rows: { geometry: 'geo_a', mesh: 0, ranges: [[2, 3], [8, 1]] } }));
  open([marked([face({ faces: undefined, group: 'pair' })]), marked([face({ faces: undefined, group: 'rows' })]), marked([face({ faces: undefined, group: 'nowhere' })])], { faceGroups: groups({ pair: { geometry: 'geo_a', mesh: 0, faces: [4, 5] } }) });
  assert.deepEqual([0, 1, 2].map(index => { mark(index); return marks(a); }), [[2], [4], []]);
});

test('a finish on a part that arrives late wears the look, and the one before it is forgotten', () => {
  const { a } = model({ a: [0, 0, 0] }), finish = () => (a.children[0] as Mesh).material as MeshStandardMaterial;
  setModel('FACE_GROUPS', groups({ logo: { geometry: 'geo_a', mesh: 0, faces: [0, 1], appearance: 'n:mirror' } }));
  setSettings('MATERIAL_REFERENCE_DOC', { version: 2, _rev: 1, exposure: 1, env: 1, lightV: 10, matV: 7, mats: { 'n:mirror': { color: [0.25, 0.5, 0.75], metal: 1, rough: 0.5, opacity: 1 } }, materialNames: {} });
  ST.scene = {} as typeof ST.scene;
  ST.pivot.add(ST.spreadRoot);
  setModel('matBuckets', []);
  syncFaceAppearances();
  collectMaterials();
  reapplyLookMaterials();
  const before = finish(), buckets = MODEL_STATE.matBuckets.slice(), gathered = () => MODEL_STATE.matBuckets.flatMap(({ mats }) => mats);
  assert.ok(gathered().includes(before));
  geometryArrived();
  assert.deepEqual([finish() === before, finish().color.toArray(), gathered().includes(before), gathered().includes(finish())], [false, [0.25, 0.5, 0.75], false, true]);
  assert.deepEqual(MODEL_STATE.matBuckets, buckets, 'nothing else is gathered again');
  setSettings('MATERIAL_REFERENCE_DOC', null);
});

test('a face with a finish of its own has it on every part of that shape, fades with the part and outlasts the marks', () => {
  const { a, twin, b } = model({ a: [0, 0, 0], twin: [20, 0, 0], b: [40, 0, 0] }), entry = MODEL_STATE.registry.get('twin');
  if (entry) entry.geomId = 'geo_a';
  setModel('FACE_GROUPS', groups({ logo: { geometry: 'geo_a', mesh: 0, faces: [0, 1], appearance: 'n:mirror' }, plain: { geometry: 'geo_a', mesh: 0, faces: [2] }, wrong: { geometry: 'geo_b', mesh: 0, faces: [0], appearance: 'Mirror' } }));
  open([marked(), { id: 'next', shows: ['a'] }]);
  syncFaceAppearances();
  syncFaceAppearances();
  assert.deepEqual([a, twin, b].map(marks), [[2], [2], []]);
  mark(0);
  assert.deepEqual(marks(a), [2, 2]);
  mark(1);
  const finish = (a.children[0] as Mesh).material as MeshStandardMaterial;
  assert.deepEqual([a.children.length, finish.name], [1, 'Mirror']);
  assert.deepEqual([0.3, 1].map(opacity => { meshOpacity(a, opacity); return [finish.opacity, finish.transparent]; }), [[0.3, true], [1, false]]);
});
