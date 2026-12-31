// A project with sizes: what a chosen size does to the parts, the pages and the copies. Nothing is fetched for it.
// Run: node --test core/sizing.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Guide, Quat, Vec } from './guide.js';
import type { SizeRecipe } from './size-recipe.js';
import { must } from './checked.js';
import { at, model, open, type NamedPage } from './model.support.ts';

globalThis.window = {} as Window & typeof globalThis;
const { geometryArrived, setBuildState } = await import('./boot.js');
const { currentBuild } = await import('./build-projects.js');
const { arrangePages } = await import('./build-scene.js');
const { recipeSizer, sizeShapes } = await import('./recipe-sizer.js');
const { forgetOpenGuide, openGuideOfBuild } = await import('./open-guide.js');
const { boxAsLoaded, readSizes, registerSizer, sizedBoxKey, sizerFor, sizeUndrawn, SIZE_UNAVAILABLE_NOTICE } = await import('./sizing.js');
const { ST } = await import('./state.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { datasetRow, partialBuild } = await import('./state-doubles.support.ts');
const { setProject } = await import('./state-project.js');
const { syncTransparentEdges } = await import('./transparent-material.js');
const HOME: Vec = [0, 0, 0], STANDARD = { build_x: 250, build_y: 250, build_z: 250 }, steps = [250, 300, 350, 400, 450, 500, 550, 600];
const BOXES: Record<string, [size: Vec, seat: Vec]> = { post: [[20, 20, 430], [-195, -195, 215]], beam: [[300, 10, 10], [0, 0, 100]], nut: [[6, 6, 6], [150, 0, 50]], twin: [[6, 6, 6], [-150, 0, 50]], foot: [[10, 10, 10], [0, -195, 0]] };
const still = { dims: [], values: [0] }, along = (step: number) => ({ dims: ['build_x'], values: steps.map((_, i) => i * step) });
const RECIPE: SizeRecipe = {
  format: 'monolith-size-recipe-v1', axis: 'family', families: { A: { tree: 'T', size: STANDARD } },
  stretch: { box: { A: { min: [-205, -205, 0], max: [205, 205, 430] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 }, y: { build_y: 1 }, z: { build_z: 1 } } },
  parts: { A: { post: { x: 'min', y: 'min', z: ['min', 'max'] }, beam: { x: ['min', 'max'], y: 'mid', z: 'min' }, nut: { x: 'max', y: 'mid', z: 'min' }, twin: { x: 'min', y: 'mid', z: 'min' } } },
};
const sizes: NonNullable<Guide['sizes']> = { grid: { build_x: steps, build_y: steps, build_z: steps }, shifts: [[along(10), still, still], [still, along(5), still]] };

const choose = (size: Partial<typeof STANDARD> = {}): void => { setConfiguration('cfgSize', { ...STANDARD, ...size }); setBuildState(null); arrangePages(); };
function sized(pages: NamedPage[] = [{ id: 'one', shows: ['occ|nut'] }], fields: Parameters<typeof open>[1] = {}, recipe: SizeRecipe | null = RECIPE) {
  const meshes = model(Object.fromEntries(Object.entries(BOXES).map(([id, [, seat]]) => ['occ|' + id, seat])));
  for (const [id, [size, seat]] of Object.entries(BOXES)) {
    const entry = MODEL_STATE.registry.get('occ|' + id);
    if (entry) entry.m = [1, 0, 0, seat[0] / 10, 0, 1, 0, seat[1] / 10, 0, 0, 1, seat[2] / 10, 0, 0, 0, 1];
    const shape = (meshes['occ|' + id] as THREE.Mesh).geometry = new THREE.BoxGeometry(...size);
    if (entry) entry.shapes = [shape];
  }
  setMatrix('MAT', { axes: [{ id: 'family', values: [{ code: 'A', default: true }] }], rows: [], dimensions: Object.keys(STANDARD).map(id => ({ id, min: 250, max: 600, step: 50, default: 250 })) } as never);
  setConfiguration('treeCfg', { family: 'A' });
  open(pages, { sizes, ...fields });
  setProject('DS', datasetRow({ sizes: recipeSizer.file }));
  setMatrix('SIZES', { sizer: recipeSizer, doc: recipe });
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

test('a part that has its own shape for a size is drawn with it, in the place the size gives the part', () => {
  const A = must(RECIPE.parts['A'], 'the family'), shape = { dim: 'build_x', at: [350], of: ['wide'] };
  const beam = sized(undefined, undefined, { ...RECIPE, parts: { A: { ...A, beam: { ...must(A['beam'], 'the beam'), shape } } } })('beam'), own = beam.geometry;
  const wide = new THREE.BoxGeometry(400, 10, 10).translate(200, 0, 0), ends = () => beam.userData.ends?.boundingBox?.max.x;
  sizeShapes.set(must(currentBuild().projects[0], 'the project').id, new Map([['wide', [{ geom: wide, mat: beam.material as THREE.Material, meshIndex: 0 }]]]));
  choose({ build_x: 350 });
  assert.deepEqual([beam.geometry === wide, reach(beam, 'x'), ends()], [true, [-200, 200], 400], 'wherever the origin of that shape is, and the ends of the part lie on those of the shape');
  choose({ build_x: 400 });
  assert.deepEqual([reach(beam, 'x'), ends()], [[-225, 225], undefined], 'a size without a shape is stretched');
  choose();
  assert.deepEqual([beam.geometry === own, reach(beam, 'x'), ends()], [true, [-150, 150], undefined]);
  sizeShapes.clear();
});

test('Configure can tell how far the model reaches at the chosen size', () => {
  sized();
  const boxes = [{}, { build_x: 350 }, { build_x: 350 }, { build_x: 400 }, {}].map(size => { choose(size); return sizedBoxKey(); });
  assert.deepEqual(boxes.map((box, i) => boxes.indexOf(box) === i), [true, true, false, true, false]);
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
    { id: 'beside', parts: ['occ|beam'], copies: 1, offset: [0, 20, 0], by: [[1, null]] },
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
  let line: { textContent?: string } | null = null;
  const asked = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('no fetch')));
  globalThis.document = { getElementById: () => line, createElement: () => ({ style: {}, setAttribute() {}, remove() { line = null; } }), body: { appendChild(own: typeof line) { line = own; } } } as unknown as Document;
  try {
    const nut = sized(undefined, undefined, null)('nut');
    choose({ build_x: 350 });
    assert.deepEqual([nut.position.x, (line as { textContent?: string } | null)?.textContent], [150, SIZE_UNAVAILABLE_NOTICE]);
    assert.equal(GUIDE_STATE.OPEN?.shift(0), null);
    choose();
    assert.deepEqual([line, asked.mock.callCount()], [null, 0]);
  } finally { Reflect.deleteProperty(globalThis, 'document'); }
  assert.ok(!/[A-Z]{3,}|_|evaluat|model|server|scene|recipe/.test(SIZE_UNAVAILABLE_NOTICE));
});

test('a part whose triangles come later takes the size that is chosen by then, with its outline', () => {
  const beam = sized()('beam'), shape = beam.geometry, triangles = shape.getAttribute('position'), arrives = (): void => { shape.setAttribute('position', triangles); geometryArrived(); arrangePages(); };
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

test('the sizes of a project are read by the sizer of the file it names, and a missing or wrong file leaves the standard size', async t => {
  const told = t.mock.method(console, 'warn', () => undefined), files: Record<string, unknown> = { 'p/good/own.json': { fits: true, shapes: ['bar_long'] }, 'p/wrong/own.json': {} };
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve({ ok: url in files, status: url in files ? 200 : url.includes('/none/') ? 404 : 500, json: () => Promise.resolve(files[url]) }));
  const custom = { file: 'own.json', onPages: false, calculatesShapes: true, shapes: (doc: unknown) => (doc as { shapes?: string[] }).shapes ?? [], problems: (doc: unknown) => (doc as { fits?: boolean }).fits ? [] : ['does not fit'], at: () => null };
  registerSizer(custom);
  assert.deepEqual([sizerFor('own.json'), sizerFor(recipeSizer.file), sizerFor('other.json'), sizerFor(undefined)], [custom, recipeSizer, null, null]);
  assert.deepEqual([...(recipeSizer.shapes?.(RECIPE) ?? [])], []);
  const read = async (folder: string, file = 'own.json') => { const sizes = await readSizes({ base: 'p/' + folder, sizes: file }); return sizes && [sizes.sizer.file, sizes.doc, !!sizes.failure]; };
  assert.deepEqual([await read('good'), await read('none'), await read('good', 'other.json')], [['own.json', { fits: true, shapes: ['bar_long'] }, false], ['own.json', null, false], null]);
  assert.equal(await readSizes({ base: 'p/good' }), null, 'a project that names no file has none');
  assert.equal(told.mock.callCount(), 0);
  assert.deepEqual([await read('wrong'), await read('broken'), told.mock.callCount()], [['own.json', null, true], ['own.json', null, true], 2]);
});

test('a part whose file is still to come keeps its own shape until its triangles are there', () => {
  const beam = sized()('beam'), shape = beam.geometry, index = shape.index;
  shape.setIndex([]);
  choose({ build_x: 350 });
  assert.equal(beam.geometry, shape, 'the file fills the shape the part shows');
  shape.setIndex(index);
  geometryArrived();
  arrangePages();
  assert.deepEqual(reach(beam, 'x'), [-200, 200]);
});

test('a point on a part follows the size before the triangles of the part are there', () => {
  const nut = sized()('nut'), entry = must(MODEL_STATE.registry.get('occ|nut'), 'nut'), shape = must(entry.shapes?.[0], 'its shape'), triangles = shape.getAttribute('position');
  choose({ build_x: 350 });
  shape.deleteAttribute('position');
  shape.boundingBox = null;
  const spot = () => must(GUIDE_STATE.OPEN?.build.spot, 'the spots')('occ|nut', [0, 0, 0]);
  assert.deepEqual(spot(), [200, 0, 50]);
  assert.equal(shape.boundingBox, null, 'and no empty box is remembered');
  shape.setAttribute('position', triangles);
  assert.deepEqual([spot(), nut.position.x], [[200, 0, 50], 200]);
});

test('triangles that arrive late are stretched, for the copies of the part too, and the picture is drawn again', () => {
  const part = sized([{ id: 'one', shows: ['occ|beam', 'tmpdup|beside'] }], { copies: [{ id: 'beside', parts: ['occ|beam'], copies: 1, offset: [0, 50, 0] }] }), beam = part('beam'), triangles = beam.geometry.getAttribute('position');
  beam.geometry.deleteAttribute('position');
  choose({ build_x: 350 });
  at(0, 0);
  beam.geometry.setAttribute('position', triangles);
  beam.geometry.boundingBox = null;
  ST.needsRender = 0;
  geometryArrived();
  assert.ok(ST.needsRender > 0);
  arrangePages();
  const copy = must(MODEL_STATE.registry.get('tmpdup|beside')?.meshes[0], 'the copy');
  assert.deepEqual([reach(beam, 'x'), reach(copy, 'x')], [[-200, 200], [-200, 200]]);
});

test('without a sizing file only a size somebody chose is missing', () => {
  sized();
  setMatrix('SIZES', { sizer: recipeSizer, doc: null });
  const build = (size: Record<string, number>) => sizeUndrawn({ ...currentBuild(), size });
  assert.deepEqual([{}, STANDARD, { build_x: 350 }].map(build), [false, false, true]);
  setMatrix('SIZES', null);
  assert.deepEqual([{}, STANDARD, { build_x: 350 }].map(build), [false, false, true], 'also when nothing knows how to size the project');
});

test('a part with a shape that is still empty keeps the box of its other shapes', () => {
  sized();
  const entry = must(MODEL_STATE.registry.get('occ|nut'), 'nut');
  entry.shapes?.push(new THREE.BufferGeometry());
  assert.deepEqual(boxAsLoaded(entry), { min: [147, -3, 47], max: [153, 3, 53] });
});

test('a project without a guide takes the chosen size too', () => {
  const nut = sized()('nut'), pick = (size: Partial<typeof STANDARD>): number => { setConfiguration('cfgSize', { ...STANDARD, ...size }); setBuildState(partialBuild({ config: { family: 'A' }, out: new Set() })); arrangePages(); return nut.position.x; };
  setGuide('GUIDE', null);
  assert.deepEqual([{ build_x: 350 }, {}, { build_x: 450 }].map(pick), [200, 150, 250]);
  setModel('BUILD', null);
});

test('the guide and its size are opened for the same choices', () => {
  sized();
  setMatrix('SIZES', { sizer: recipeSizer, doc: { ...RECIPE, families: { ...RECIPE.families, B: { tree: 'T', size: { ...STANDARD, build_x: 300 } } }, stretch: { ...RECIPE.stretch, box: { ...RECIPE.stretch.box, B: must(RECIPE.stretch.box['A'], 'its box') } }, parts: { ...RECIPE.parts, B: {} } } });
  setConfiguration('cfgSize', { ...STANDARD, build_x: 300 });
  setModel('BUILD', partialBuild({ config: { family: 'B' }, out: new Set() }));
  forgetOpenGuide();
  openGuideOfBuild();
  assert.deepEqual([GUIDE_STATE.OPEN?.build.config, GUIDE_STATE.OPEN?.build.size], [{ family: 'B' }, null], 'the standard size of B is no change');
  setModel('BUILD', null);
});

test('only positive whole quantities enter the guide and a missing quantity stays one', async () => {
  const { BuildGuide } = await import('./guide.js'), { guideOf } = await import('./guide.support.ts');
  const shows = ['zero', 'negative', 'infinite', 'nan', 'fractional', 'normal'];
  const quantities = new Map([0, -2, Infinity, NaN, 1.5].map((n, i) => [must(shows[i], 'part'), n]));
  const guide = new BuildGuide(guideOf([{ stage: 'One', id: 'one', shows }]), { config: {}, has: () => true, quantities });
  assert.deepEqual(guide.pages[0]?.moving, ['normal']);
  assert.equal(guide.count(shows), 1);
});

test('a part that grows ahead of itself starts further out at that size, before its triangles are there too', () => {
  const page = (id: string, from: Vec): NamedPage => ({ id, shows: ['occ|post'], moves: [{ parts: ['occ|post'], start: 0, ms: 500, from, to: HOME }] });
  sized([page('up', [0, 0, -500]), page('down', [0, 0, 500])]);
  const starts = () => (GUIDE_STATE.OPEN?.pages ?? []).map(own => own.start('occ|post').at[2]);
  assert.deepEqual(starts(), [-500, 500]);
  choose({ build_z: 437 });
  assert.deepEqual(starts(), [-687, 500]);
  must(must(MODEL_STATE.registry.get('occ|post'), 'post').shapes?.[0], 'its shape').deleteAttribute('position');
  forgetOpenGuide();
  openGuideOfBuild();
  assert.deepEqual(starts(), [-687, 500]);
});
