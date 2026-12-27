// A model split into files per choice opens as the same model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { smallModel as model } from '../small_model.ts';
import { encodeGlb } from '../../server/glb.ts';
import { readGlbBytes } from '../../pipeline/quantize_glb.ts';
import { choicesOfParts, geometryGroups, joinGeometry, packModel, splitGeometry } from '../../pipeline/geometry_files.ts';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} } as unknown as Storage;
globalThis.self = globalThis as unknown as typeof globalThis.self;
const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
const { buildMeshLib } = await import('../../core/meshlib.js');
const { GeometryFiles } = await import('../../core/geometry-files.js');
const { likelyShapes, loadShapes, missingShapes, openModel, takeArrivals } = await import('../../core/build-geometry.js');
const { setMatrix } = await import('../../core/state-matrix.js');
const { setModel } = await import('../../core/state-model.js');
const { setProject } = await import('../../core/state-project.js');
const { setConfiguration } = await import('../../core/state-configuration.js');
const { recipeSizer } = await import('../../core/recipe-sizer.js');

const parse = async (bytes: Uint8Array) => {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(new Uint8Array(bytes).buffer, '')).scene;
};
const opens = async (bytes: Uint8Array) => parse(zlib.gunzipSync(bytes));
const names = ['screw--0', 'screw--1', 'plate--0', 'motor--0'];
async function opened(groupOf: (mesh: string) => string) {
  const asked: string[] = [], { index, files } = splitGeometry(model(names), 'sample', groupOf);
  const scene = await opens(index), library = buildMeshLib(scene);
  const geometry = new GeometryFiles(scene, files.map((_, i) => String(i)), async path => { asked.push(path); return opens(files[Number(path)] as Buffer); });
  return { library, geometry, files, asked, before: buildMeshLib(await parse(model(names))) };
}

test('the index knows every shape, its exact size and its material, and draws nothing', async () => {
  const { library, before } = await opened(name => name);
  assert.deepEqual([...library.keys()], [...before.keys()]);
  for (const [name, shapes] of before) shapes.forEach((shape, i) => {
    const now = library.get(name)?.[i];
    shape.geom.computeBoundingBox();
    shape.geom.computeBoundingSphere();
    assert.deepEqual(now?.geom.boundingBox, shape.geom.boundingBox);
    assert.deepEqual(now?.geom.boundingSphere, shape.geom.boundingSphere);
    assert.equal(now?.geom.index?.count, 0);
    const { uuid: _a, ...was } = shape.mat.toJSON(), { uuid: _b, ...is } = now?.mat.toJSON() ?? { uuid: '' };
    assert.deepEqual(is, was);
  });
});

type Library = ReturnType<typeof buildMeshLib>;
function sameShapes(library: Library, before: Library): void {
  const order = (list: ArrayLike<number>) => Array.from({ length: list.length / 3 }, (_, t) => { const [a, b, c] = [0, 1, 2].map(i => list[t * 3 + i]); return [[a, b, c], [b, c, a], [c, a, b]].map(String).sort()[0]; });
  assert.deepEqual([...library.keys()], [...before.keys()]);
  for (const [name, shapes] of before) shapes.forEach((shape, i) => {
    const now = library.get(name)?.[i]?.geom;
    assert.deepEqual(now?.attributes.position?.array, shape.geom.attributes.position?.array);
    assert.deepEqual(now?.attributes.normal?.array, shape.geom.attributes.normal?.array);
    assert.deepEqual(order(now?.index?.array ?? []), order(shape.geom.index?.array ?? []));
  });
}

test('a loaded file fills the shapes in place, value for value', async () => {
  const { library, geometry, before } = await opened(name => name), held = library.get('screw')?.map(({ geom }) => geom);
  await Promise.all(geometry.missing(library.keys()).map(file => geometry.load(file)));
  assert.deepEqual(library.get('screw')?.map(({ geom }) => geom), held);
  sameShapes(library, before);
});

test('a packed model, and the files joined again, are the model they came from', async () => {
  const { index, files } = splitGeometry(model(names), 'sample', name => name), before = buildMeshLib(await parse(model(names)));
  sameShapes(buildMeshLib(await opens(packModel(model(names), 'sample'))), before);
  sameShapes(buildMeshLib(await parse(joinGeometry(index, files, 'sample'))), before);
  assert.throws(() => joinGeometry(index, files.slice(1), 'sample'), /in none of its files/);
});

type Primitive = { mode: number; indices?: number; targets?: object[] };
const altered = (change: (document: Record<string, unknown>, primitives: Primitive[]) => void): Buffer => {
  const [document, binary] = readGlbBytes(model(names), 'sample');
  change(document, (document.meshes as { primitives: Primitive[] }[]).flatMap(mesh => mesh.primitives));
  return encodeGlb(document, binary);
};

test('triangles without an index get one, in the order they are stored', async () => {
  const { index, files } = splitGeometry(altered((_, primitives) => { primitives.forEach(primitive => { delete primitive.indices; }); }), 'sample', name => name);
  assert.equal(files.length, 3);
  for (const shapes of buildMeshLib(await parse(joinGeometry(index, files, 'sample'))).values()) for (const { geom } of shapes) assert.deepEqual([...geom.index?.array ?? []], Array.from({ length: 60 }, (_, i) => i));
});

test('corners stored in one byte are widened, and an index asks for no extension it does not use', async () => {
  const small = altered(document => {
    for (const mesh of document.meshes as { primitives: { indices: number }[] }[]) for (const { indices } of mesh.primitives) Object.assign((document.accessors as object[])[indices] ?? {}, { componentType: 5121 });
    delete document.extensionsRequired;
  });
  const { index, files } = splitGeometry(small, 'sample', name => name), [head] = readGlbBytes(zlib.gunzipSync(index), 'index'), known = buildMeshLib(await parse(small));
  assert.equal('extensionsRequired' in head, false);
  sameShapes(buildMeshLib(await parse(joinGeometry(index, files, 'sample'))), known);
});

test('a model that is more than triangles ships whole', () => {
  for (const special of [altered((_, primitives) => { primitives.forEach(primitive => { primitive.mode = 1; }); }), altered(document => { document.images = [{ uri: 'data:,' }]; }),
    altered(document => { delete document.scenes; }), altered(document => { document.extensionsRequired = ['KHR_draco_mesh_compression']; }), altered((_, primitives) => { primitives.forEach(primitive => { primitive.targets = [{ POSITION: 1 }]; }); }), altered(document => { (document.accessors as { count: number }[]).forEach(accessor => { accessor.count = 2; }); })]) {
    const { index, files } = splitGeometry(special, 'sample', name => name);
    assert.deepEqual([files.length, zlib.gunzipSync(index).equals(special), joinGeometry(index, files, 'sample').equals(special)], [0, true, true]);
  }
});

test('a file over the limit is halved until it fits or holds one part', () => {
  const whole = splitGeometry(model(names), 'sample', () => 'all').files, limit = (whole[0] as Buffer).length - 1;
  assert.equal(whole.length, 1);
  const halves = splitGeometry(model(names), 'sample', () => 'all', limit).files;
  assert.equal(halves.length, 2);
  assert.ok(halves.every(file => file.length <= limit));
  assert.equal(splitGeometry(model(names), 'sample', () => 'all', 1).files.length, 4);
});

test('only the files of the wanted parts are asked for, and each one once', async () => {
  const { geometry, files, asked } = await opened(name => name === 'motor' ? 'motorised' : 'always'), wanted = geometry.missing(['motor']);
  assert.equal(files.length, 2);
  assert.equal(wanted.length, 1);
  await Promise.all([geometry.load(wanted[0] as string), geometry.load(wanted[0] as string)]);
  assert.deepEqual(geometry.missing(['motor']), []);
  assert.deepEqual(asked, wanted);
  assert.equal(geometry.missing(['screw', 'motor']).length, 1);
});

test('a file that failed can be asked for again', async () => {
  let broken = true;
  const { index, files } = splitGeometry(model(names), 'sample', () => 'all');
  const geometry = new GeometryFiles(await opens(index), ['one'], async () => { if (broken) throw new Error('offline'); return opens(files[0] as Buffer); });
  const [file] = geometry.missing(['plate']);
  await assert.rejects(geometry.load(file as string), /offline/);
  broken = false;
  await geometry.load(file as string);
  assert.deepEqual(geometry.missing(['plate']), []);
});

test('parts with the same open choices share a file', () => {
  const matrix = { axes: [{ id: 'drive', values: [{ code: 'A' }, { code: '2' }] }, { id: 'size', values: [{ code: 'S' }, { code: 'L' }] }], rows: [
    { occurrences: ['a'], cells: { drive: { A: 'need' } } }, { occurrences: ['b'], cells: { drive: { 2: 'out' } } }, { occurrences: ['c'], cells: {} },
    { occurrences: ['d'], cells: { size: { S: 'need' } } }, { kind: 'option', occurrences: ['a'], cells: { size: { L: 'out' } } }] };
  const choices = choicesOfParts(matrix);
  assert.deepEqual(choices('a'), choices('b'));
  assert.deepEqual(choices('unknown'), ['']);
  const group = geometryGroups([{ occurrence: 'a', mesh: 'belt' }, { occurrence: 'b', mesh: 'motor' }, { occurrence: 'a', mesh: 'nut' }, { occurrence: 'd', mesh: 'nut' }, { occurrence: 'c', mesh: 'frame' }, { occurrence: 'a', mesh: 'frame' }], matrix);
  assert.equal(group('belt'), group('motor'));
  assert.notEqual(group('belt'), group('nut'));
  assert.equal(group('frame'), 'every build');
  assert.equal(group('spare'), 'by name');
});

test('a build asks for the files of the parts it draws, and the next choice only for what it adds', async () => {
  const part = (occId: string, comp: string) => ({ occId, comp });
  const matrix = { axes: [{ id: 'drive', values: [{ code: 'A' }, { code: '2' }] }], rows: [{ occurrences: ['a'], cells: { drive: { A: 'need' } } }, { occurrences: ['b'], cells: { drive: { 2: 'need' } } }, { occurrences: ['c'], cells: {} }] };
  const parts = [part('a', 'motor'), part('b', 'screw'), part('c', 'plate')], group = geometryGroups(parts.map(({ occId, comp }) => ({ occurrence: occId, mesh: comp })), matrix);
  const { index, files } = splitGeometry(model(names), 'sample', group), asked: string[] = [];
  const loader = { loadAsync: async (path: string) => { asked.push(path); return { scene: await opens(path === 'index' ? index : files[Number(path)] as Buffer) }; } };
  setProject('projKey', 'sample');
  setMatrix('MAT', matrix as never);
  setModel('MANIFEST', { all: { parts } });
  setConfiguration('treeCfg', { drive: 'A' });
  await openModel(loader, 'sample', ['index', '0', '1', '2'], Promise.resolve(parts.map(({ occId, comp }) => [occId, comp] as const)));
  const first = missingShapes('configure'), other = missingShapes('configure', { drive: '2' });
  assert.equal(first.length, 2);
  assert.equal(takeArrivals(), false);
  const shown: number[] = [];
  await loadShapes(first, ({ fraction }) => { if (fraction !== null) shown.push(fraction); });
  assert.equal(takeArrivals(), true);
  assert.deepEqual(missingShapes('configure'), []);
  assert.deepEqual(asked, ['index', ...first.map(({ path }) => path)]);
  const added = missingShapes('configure', { drive: '2' });
  assert.equal(added.length, 1);
  assert.ok(other.some(({ path }) => path === added[0]?.path));
  assert.deepEqual([...likelyShapes()].flat().map(({ path }) => path), added.map(({ path }) => path));
  assert.deepEqual(missingShapes('everything').map(({ path }) => path), added.map(({ path }) => path));
});

test('a build at another size also asks for the shape its part has there, and for no other', async () => {
  const library = splitGeometry(model(names), 'sample', () => 'all'), shapes = splitGeometry(model(['plate_350', 'plate_400']), 'shapes', shape => shape), paths = (size: number): string[] => {
    setConfiguration('cfgSize', { build_x: size });
    return missingShapes('configure', { drive: 'A' }).map(({ path }) => path);
  };
  const loaderOf = ({ index, files }: typeof library, name: string) => ({ loadAsync: async (path: string) => ({ scene: await opens(path === name ? index : files[Number(path.slice(name.length))] as Buffer) }) });
  await openModel(loaderOf(library, 'l'), 'sample', ['l', 'l0'], Promise.resolve([['c', 'plate']]));
  await openModel(loaderOf(shapes, 's'), 'sample/size_shapes.glb', ['s', 's0', 's1'], Promise.resolve([]));
  setMatrix('MAT', { axes: [{ id: 'drive', values: [{ code: 'A' }] }], rows: [], dimensions: [{ id: 'build_x', min: 300, max: 400, step: 50, default: 300 }] } as never);
  setModel('MANIFEST', { all: { parts: [{ occId: 'c', comp: 'plate' }] } });
  setMatrix('SIZES', { sizer: recipeSizer, doc: { format: 'monolith-size-recipe-v1', axis: 'drive', families: { A: { tree: 'T', size: { build_x: 300 } } },
    stretch: { box: { A: { min: [-150, 0, 0], max: [150, 10, 10] } }, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 } } },
    parts: { A: { c: { x: ['min', 'max'], y: 'mid', z: 'min', shape: { dim: 'build_x', at: [350, 400], of: ['plate_350', 'plate_400'] } } } } } });
  assert.deepEqual([300, 350, 400].map(paths), [['l0'], ['l0', 's0'], ['l0', 's1']]);
});
