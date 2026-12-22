// A project with sizes: what a chosen size does to the parts, the pages and the copies. Nothing is fetched for it.
// Run: node --test core/parametric-scene.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Quat, Vec } from './guide.js';
import type { SizeDocuments } from './size-documents.js';
import { must } from './checked.js';
import { at, model, open, type NamedPage } from './model.support.ts';

globalThis.window = {} as Window & typeof globalThis;
const { geometryArrived, setBuildState } = await import('./boot.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { SIZE_UNAVAILABLE_NOTICE, setParametricHooks } = await import('./parametric-scene.js');
const { PARAMETRIC_SURFACE, setSizeDocuments } = await import('./size-documents.js');
const { ST } = await import('./state.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { MODEL_STATE } = await import('./state-model.js');
const { syncTransparentEdges } = await import('./transparent-material.js');

setDimensionSurfaceGate({ available: () => true, offered: () => true });
const HOME: Vec = [0, 0, 0], STANDARD = { build_x: 250, build_y: 250, build_z: 250 }, steps = [250, 300, 350, 400, 450, 500, 550, 600];
const BOXES: Record<string, [size: Vec, seat: Vec]> = { post: [[20, 20, 430], [-195, -195, 215]], beam: [[300, 10, 10], [0, 0, 100]], nut: [[6, 6, 6], [150, 0, 50]], twin: [[6, 6, 6], [-150, 0, 50]], foot: [[10, 10, 10], [0, -195, 0]] };
const still = { dims: [], values: [0] }, along = (step: number) => ({ dims: ['build_x'], values: steps.map((_, i) => i * step) });
const DOCUMENTS = {
  recipe: {
    format: 'monolith-size-recipe-v1', axis: 'family', families: { A: { tree: 'T', size: STANDARD } },
    stretch: { box: { A: { min: [-205, -205, 0], max: [205, 205, 430] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 }, y: { build_y: 1 }, z: { build_z: 1 } } },
    parts: { A: { post: { x: 'min', y: 'min', z: ['min', 'max'] }, beam: { x: ['min', 'max'], y: 'mid', z: 'min' }, nut: { x: 'max', y: 'mid', z: 'min' }, twin: { x: 'min', y: 'mid', z: 'min' } } },
  },
  playback: { format: 'monolith-size-playback-v1', dataset: 'x', graphRev: 1, families: { A: { size: STANDARD, grid: { build_x: steps, build_y: steps, build_z: steps }, moves: [[along(10), still, still], [still, along(5), still]], poses: {}, pivots: {}, tracks: {} } } },
} as unknown as SizeDocuments;

const choose = (size: Partial<typeof STANDARD> = {}): void => { setConfiguration('cfgSize', { ...STANDARD, ...size }); setBuildState(null); };
function sized(pages: NamedPage[] = [{ id: 'one', shows: ['occ|nut'] }], fields: Parameters<typeof open>[1] = {}, documents: SizeDocuments | null = DOCUMENTS) {
  const meshes = model(Object.fromEntries(Object.entries(BOXES).map(([id, [, seat]]) => ['occ|' + id, seat])));
  for (const [id, [size, seat]] of Object.entries(BOXES)) {
    const entry = MODEL_STATE.registry.get('occ|' + id);
    if (entry) entry.m = [1, 0, 0, seat[0] / 10, 0, 1, 0, seat[1] / 10, 0, 0, 1, seat[2] / 10, 0, 0, 0, 1];
    (meshes['occ|' + id] as THREE.Mesh).geometry = new THREE.BoxGeometry(...size);
  }
  setMatrix('MAT', { axes: [{ id: 'family', values: [{ code: 'A', default: true }] }], rows: [], dimensions: Object.keys(STANDARD).map(id => ({ id, min: 250, max: 600, step: 50, default: 250, surface: PARAMETRIC_SURFACE })) } as never);
  setConfiguration('treeCfg', { family: 'A' });
  open(pages, { shifts: [{ A: 0 }, { A: 1 }], ...fields });
  setSizeDocuments(documents);
  choose();
  return (id: string) => meshes['occ|' + id] as THREE.Mesh;
}
/** From where to where a part reaches on an axis. */
const reach = (mesh: THREE.Mesh, axis: 'x' | 'y' | 'z'): number[] => { mesh.updateMatrixWorld(true); const { min, max } = new THREE.Box3().setFromObject(mesh); return [min[axis], max[axis]].map(Math.round); };

test('a chosen size moves some parts and stretches others, and the standard size puts them back', () => {
  const part = sized(), now = () => [reach(part('post'), 'x'), reach(part('beam'), 'x'), reach(part('nut'), 'x'), reach(part('post'), 'y'), reach(part('foot'), 'y')], standard = now(), shapes = ['post', 'beam'].map(id => part(id).geometry);
  choose({ build_x: 350, build_y: 300 });
  assert.deepEqual(now(), [[-255, -235], [-200, 200], [197, 203], [-230, -210], [-200, -190]], 'a part the sizes do not name stays');
  choose();
  assert.deepEqual(now(), standard);
  assert.deepEqual(['post', 'beam'].map(id => part(id).geometry), shapes);
});

test('a part that is on its way when the size changes keeps its distance from its seat', () => {
  const nut = sized()('nut');
  nut.position.y += 30;
  const spots = [{ build_x: 350 }, {}].map(size => { choose(size); return nut.position.toArray(); });
  assert.deepEqual(spots, [[200, 30, 50], [150, 30, 50]]);
});

test('the spots of a page follow the chosen size', () => {
  const nut = sized([{ id: 'one', shows: ['occ|nut'], moves: [{ parts: ['occ|nut'], start: 0, ms: 500, from: [0, 0, 30], to: [0, 0, 5], by: [null, 0, null, null] }] }])('nut');
  const ends = [{}, { build_x: 350 }, {}].map(size => { choose(size); return [at(0, 0, nut), at(0, 1, nut)].map(([pose]) => pose?.slice(0, 3)); });
  assert.deepEqual(ends, [[[150, 0, 80], [150, 0, 55]], [[200, 0, 80], [220, 0, 55]], [[150, 0, 80], [150, 0, 55]]]);
});

test('a part turns about its point on another part, wherever the size puts that one', () => {
  const quarter: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2], shows = ['occ|nut', 'occ|beam'];
  const beam = sized([{ id: 'one', shows, moves: [{ parts: ['occ|beam'], start: 0, ms: 500, turn: [[0, 0, 0, 1], quarter], about: { at: [150, 0, 50], on: 0, point: HOME } }] }])('beam');
  const spots = [{}, { build_x: 350 }].map(size => { choose(size); return at(0, 1, beam)[0]?.slice(0, 3); });
  assert.deepEqual(spots, [[150, -150, 100], [200, -200, 100]]);
});

test('copies follow the chosen size in their shape, their pitch and the place they stand for', () => {
  sized([{ id: 'one', shows: ['occ|beam', 'occ|nut', 'tmpdup|beside', 'tmpdup|there'] }], { copies: [
    { id: 'beside', parts: ['occ|beam'], copies: 1, offset: [0, 20, 0], by: [1, null] },
    { id: 'there', parts: ['occ|nut'], copies: 1, offset: HOME, destinations: [{ source: 'occ|nut', target: 'occ|twin' }] },
  ] });
  const drawn = [{}, { build_x: 350 }, {}].map(size => {
    choose(size);
    at(0, 0);
    const [beside, there] = ['beside', 'there'].map(id => MODEL_STATE.registry.get('tmpdup|' + id)?.meshes[0] as THREE.Mesh);
    return [reach(beside as THREE.Mesh, 'x'), beside?.position.y, there?.position.x];
  });
  assert.deepEqual(drawn, [[[-150, 150], 20, -150], [[-200, 200], 30, -200], [[-150, 150], 20, -150]]);
});

test('the edges drawn on a clear part are those of its chosen size', () => {
  const beam = sized()('beam');
  (beam.material as THREE.Material).opacity = 0.3;
  syncTransparentEdges(beam);
  const long = [{ build_x: 350 }, {}].map(size => { choose(size); const { geometry } = beam.children[0] as THREE.LineSegments; geometry.computeBoundingBox(); return geometry.boundingBox?.max.x; });
  assert.deepEqual(long, [200, 150]);
});

test('a project whose sizes cannot be drawn keeps its standard size, asks for nothing and says so in plain words', t => {
  const said: (string | null)[] = [], asked = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('no fetch')));
  setParametricHooks({ notice: text => { said.push(text); } });
  const nut = sized(undefined, undefined, null)('nut');
  choose({ build_x: 350 });
  assert.equal(nut.position.x, 150);
  choose();
  assert.deepEqual([said, asked.mock.callCount()], [[SIZE_UNAVAILABLE_NOTICE, null], 0]);
  assert.ok(!/[A-Z]{3,}|_|evaluat|model|server|scene|recipe/.test(SIZE_UNAVAILABLE_NOTICE));
});

test('a part whose triangles come later takes the size that is chosen by then, with its outline', () => {
  const beam = sized()('beam'), shape = beam.geometry, triangles = shape.getAttribute('position'), arrives = (): void => { shape.setAttribute('position', triangles); geometryArrived(); setBuildState(null); };
  (beam.material as THREE.Material).opacity = 0.3;
  shape.setAttribute('position', new THREE.BufferAttribute(new Float32Array(), 3));
  shape.boundingBox = null;
  choose({ build_x: 450 });
  choose({ build_x: 350 });
  syncTransparentEdges(beam);
  arrives();
  const { geometry: outline } = beam.children[0] as THREE.LineSegments;
  outline.computeBoundingBox();
  assert.deepEqual([reach(beam, 'x'), outline.boundingBox?.max.x], [[-200, 200], 200]);
  choose();
  assert.deepEqual([reach(beam, 'x'), beam.geometry], [[-150, 150], shape]);
});

test('triangles that arrive late are stretched, for the copies of the part too, and the picture is drawn again', () => {
  const part = sized([{ id: 'one', shows: ['occ|beam', 'tmpdup|beside'] }], { copies: [{ id: 'beside', parts: ['occ|beam'], copies: 1, offset: [0, 50, 0] }] }), beam = part('beam'), shape = beam.geometry, triangles = shape.getAttribute('position');
  shape.setAttribute('position', new THREE.BufferAttribute(new Float32Array(), 3));
  shape.boundingBox = null;
  choose({ build_x: 350 });
  at(0, 0);
  shape.setAttribute('position', triangles);
  ST.needsRender = 0;
  geometryArrived();
  setBuildState(null);
  assert.ok(ST.needsRender > 0);
  at(0, 0);
  assert.deepEqual([beam, must(MODEL_STATE.registry.get('tmpdup|beside')?.meshes[0], 'the copy')].map(mesh => reach(mesh, 'x')), [[-200, 200], [-200, 200]]);
});
