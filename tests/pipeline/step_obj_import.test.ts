// STEP import checks.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { test } from 'node:test';
import { componentMeshes, joinedMesh, MESHES_FILE, nineDigits, objTextHash, readComponentMeshes, writeComponentMeshes, type ComponentMeshes } from '../../pipeline/component_meshes.ts';
import * as bom from '../../pipeline/bom_items.ts';
import * as manifestModule from '../../pipeline/project_manifest.ts';
import * as fidelity from '../../pipeline/source_fidelity.ts';
import { freshKernel, progress } from '../../pipeline/step_kernel.ts';
import * as stepImport from '../../pipeline/step_obj_import.ts';
import * as sx from '../../pipeline/step_structure_extract.ts';
import type { Body } from '../../pipeline/step_obj_import.ts';
import { at, got, must, numAt } from '../../server/checked.ts';
import { displayMaterialName } from '../../core/material-identity.ts';
import { parse, toFloat } from '../../server/storage_json.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { kernelSkip, writeAssemblyStep, writeBoxStep } from './step_kernel.support.ts';
import { CHORD_CAP_MM, DIAGONAL_DIVISOR, MESH_METHOD, chordToleranceMm } from '../../pipeline/mesh_rules.ts';
import { edgeToleranceMm, missesChord, ruleMesh } from '../../pipeline/step_obj_import.ts';
import { MAX_CHORD_DEGREES, MAX_RADIAL_NORMAL_ERROR_DEGREES, cylinderBandQuality } from '../../pipeline/render_mesh_quality.ts';
import { catalogueFile, readCatalogue } from '../../pipeline/standard_components.ts';
import type { Oc } from '../../pipeline/step_kernel.ts';
import type { TopoDS_Face, TopoDS_Shape } from '../../core/step-assembly/occt-types.js';
import type { AssemblyOccurrence, AssemblyProduct } from './step_kernel.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;
type Vec3 = [number, number, number];

/** The keys of source_contract.json this file reads. */
interface SourceContract { inputs: { step: { sha256: string } }; occurrences: { product_entry?: unknown }[]; components: Record<string, unknown> }

const readJson = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));

/** A shape written as a one-product STEP by the kernel. */
async function writeShapeStep(target: string, make: (oc: Oc) => TopoDS_Shape): Promise<void> {
  const oc = await freshKernel();
  const writer = new oc.STEPControl_Writer();
  writer.Transfer(make(oc), oc.STEPControl_StepModelType.STEPControl_AsIs, true, new oc.Message_ProgressRange());
  assert.equal(writer.Write('/shape.step'), oc.IFSelect_ReturnStatus.IFSelect_RetDone);
  fs.writeFileSync(target, oc.FS.readFile('/shape.step'));
}

function withTemp<T>(prefix: string, action: (root: string) => Promise<T> | T): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve(action(root)).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test('an empty shape has no local key', { skip }, async () => {
  const oc = await freshKernel();
  assert.equal(stepImport.localShapeKey(oc, new oc.TopoDS_Shape()), null);
});

test('OBJ units are assigned by containment and fail closed', { skip }, () => {
  const leaves = [
    { bbox: [[0, 0, 0], [10, 10, 10]], c: [5, 5, 5], source_path: 'outer' },
    { bbox: [[2, 2, 2], [8, 8, 8]], c: [5, 5, 5], source_path: 'inner' },
    { bbox: [[20, 20, 20], [21, 21, 21]], c: [20.5, 20.5, 20.5], source_path: 'near' },
  ];
  const units = [
    { index: 7, name: 'contained', bbox: [[3, 3, 3], [7, 7, 7]] },
    { index: 8, name: 'near', bbox: [[21.8, 20.2, 20.2], [22, 20.8, 20.8]] },
    { index: 9, name: 'miss', bbox: [[30, 30, 30], [31, 31, 31]] },
  ];
  let [assignments, misses] = stepImport.assignObjUnits(units, leaves, 1.0);
  assert.equal(assignments.size, 0, 'overlapping and nearest-only assignments must fail closed');
  assert.deepEqual(misses.map(row => row.index), [7, 8, 9]);
  assert.equal(at(misses, 0).disposition, 'ambiguous');
  [assignments, misses] = stepImport.assignObjUnits(units.slice(0, 1), leaves.slice(1, 2), 1.0);
  assert.deepEqual([...assignments], [[7, 0]]);
  assert.equal(misses.length, 0);
  // A body-named master OBJ: the screw's box sits inside the duct's box, so
  // containment lists both, and the screw's own extents pick its leaf.
  const nested = [
    { bbox: [[0, 0, 0], [100, 40, 60]], c: [50, 20, 30], source_path: 'duct' },
    { bbox: [[10, 10, 10], [16, 16, 30]], c: [13, 13, 20], source_path: 'screw' },
  ];
  const screw = [{ index: 3, name: 'Body1:4', bbox: [[10.02, 10.02, 10.02], [15.98, 15.98, 29.98]] }];
  const trace: Dict[] = [];
  [assignments, misses] = stepImport.assignObjUnits(screw, nested, 1.0, fidelity.BOUNDS_MM, trace);
  assert.deepEqual([...assignments], [[3, 1]], 'a nested body is placed by its own extents');
  assert.equal(misses.length, 0);
  assert.equal(at(trace, 0).disposition, 'size-unique');
  const twins = [...nested, { bbox: [[10, 10, 10], [16, 16, 30]], c: [13, 13, 20], source_path: 'screw-twin' }];
  [assignments, misses] = stepImport.assignObjUnits(screw, twins, 1.0);
  assert.equal(assignments.size, 0);
  assert.equal(at(misses, 0).disposition, 'ambiguous', 'two same-size leaves stay ambiguous');
  // Configurations of one source assembled in place: a unit named by the exact source path of one containing leaf is
  // that leaf. A name that matches none of them, or a partial name, stays ambiguous.
  const configured = [{ bbox: [[10, 10, 10], [16, 16, 30]], c: [13, 13, 20], source_path: 'A/plate' }, { bbox: [[10, 10, 10], [16, 16, 30]], c: [13, 13, 20], source_path: 'B/plate' }];
  const plate = (name: string) => [{ index: 5, name, bbox: [[10.02, 10.02, 10.02], [15.98, 15.98, 29.98]] }];
  const namedTrace: Dict[] = [];
  [assignments, misses] = stepImport.assignObjUnits(plate('B/plate'), configured, 1.0, fidelity.BOUNDS_MM, namedTrace);
  assert.deepEqual([...assignments], [[5, 1]], 'the named leaf of two in place');
  assert.equal(at(namedTrace, 0).disposition, 'named');
  for (const name of ['plate', 'C/plate']) {
    [assignments, misses] = stepImport.assignObjUnits(plate(name), configured, 1.0);
    assert.equal(assignments.size, 0, name);
    assert.equal(at(misses, 0).disposition, 'ambiguous', name);
  }
});

test('a reference box the optimal B-rep bounds left too large is read again from its STEP shape, only where it mismatches', { skip }, () => withTemp('builder-step-refine-', async root => {
  // The kernel's optimal box can keep a trimmed face's surface extremum outside its trim (a spring's trimmed BSpline
  // helix), larger than the part, and short of it elsewhere. Here a 20 x 30 x 10 box's reference stands 0.2 mm too far
  // out on +Y, as that spring's did, and 0.2 mm short on -Z: the new reference is the box's own, both ways.
  const source = path.join(root, 'box.step');
  await writeBoxStep(source);
  const document = await sx.readDocument(source);
  const [compByPath, products] = stepImport.leafProductsByPath(document);
  const [sourcePath, comp] = must([...compByPath][0], 'the box leaf');
  const leaf = (): stepImport.Leaf => ({ doc: 'box', source_path: sourcePath, path: sourcePath, comp, m: [1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], c: [15, 15.1, 5.1], bbox: [[5, 0, 0.2], [25, 30.2, 10]], product_entry: '' });
  const contractOf = (row: stepImport.Leaf): Dict => ({ occurrences: [{ path: row.path, bbox: row.bbox, c: row.c }] });
  const mismatch = { failures: [{ path: sourcePath, reason: 'source geometry mismatch' }] };
  const row = leaf(), contract = contractOf(row);
  const changed = stepImport.refineSourceBounds(document.oc, mismatch, contract, [row], products);
  assert.equal(changed.length, 1);
  // Placed 5 mm along X (translation in cm): the true box within the fine deflection, whatever the box it replaces.
  row.bbox.flat().forEach((value, i) => assert.ok(Math.abs(value - numAt([5, 0, 0, 25, 30, 10], i)) <= 0.0011, `${i}: ${value}`));
  const written = at((contract.occurrences as Dict[]), 0);
  const centre = (written.c as (number | { value: number })[]).map(v => typeof v === 'number' ? v : v.value);
  centre.forEach((value, i) => assert.ok(Math.abs(value - numAt([15, 15, 5], i)) <= 0.0011, `centre ${i}: ${value}`));
  // Another failure, or none, leaves the reference as it is.
  const other = leaf();
  assert.deepEqual(stepImport.refineSourceBounds(document.oc, { failures: [{ path: sourcePath, reason: 'missing occurrence' }] }, contractOf(other), [other], products), []);
  assert.deepEqual(other.bbox, [[5, 0, 0.2], [25, 30.2, 10]]);
}));

test('a STEP-only import writes the rebuild contract', { skip }, () => withTemp('builder-step-import-', async root => {
  const source = path.join(root, 'sample.step');
  const output = path.join(root, 'output');
  await writeBoxStep(source);
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, MESHES_FILE), 'an earlier import');
  const { meta, meshes } = await stepImport.importStep(source, output);
  assert.ok(!fs.existsSync(path.join(output, MESHES_FILE)), 'the meshes of an earlier import are gone');
  assert.equal(meta.mode, 'step');
  assert.equal(meta.mesh_rule, MESH_METHOD);
  assert.ok((meta.occurrences as number) >= 1);
  assert.ok((meta.unique_components as number) >= 1);
  assert.ok((meta.triangles as number) > 0);
  const occurrences = readJson(path.join(output, 'occurrences.json')) as Dict[];
  const componentMap = readJson(path.join(output, 'comp_obj_map.json')) as Record<string, string>;
  assert.equal(occurrences.length, meta.occurrences);
  assert.equal(Object.keys(componentMap).length, meta.unique_components);
  assert.deepEqual([...meshes.keys()], Object.keys(componentMap));
  for (const parts of meshes.values()) for (const mesh of parts) {
    assert.ok(mesh.vertices.length > 0 && mesh.faces.length > 0);
    assert.equal(mesh.normals?.length, mesh.vertices.length, 'every vertex has its normal');
  }
  assert.ok(!fs.readdirSync(output, { recursive: true }).some(name => /\.(obj|mtl)$/i.test(String(name))), 'no mesh is written as text');
  assert.equal((readJson(path.join(output, 'export_meta.json')) as Dict).master, 'sample.step');
  const contract = readJson(path.join(output, 'source_contract.json')) as SourceContract;
  assert.equal(contract.inputs.step.sha256, fidelity.sha256(source));
  assert.ok(at(contract.occurrences, 0).product_entry);
  assert.ok(Object.keys(contract.components).length);
  assert.equal((readJson(path.join(output, 'source_fidelity.json')) as Dict).ok, true);
}));

function body(faceMaterials: string[], transform: number[][] | null = null): Body {
  let vertices: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  if (transform) {
    const t = (r: number, k: number): number => numAt(at(transform, r), k);
    const row = (v: Vec3, r: number): number => t(r, 0) * v[0] + t(r, 1) * v[1] + t(r, 2) * v[2] + t(r, 3);
    vertices = vertices.map(v => [row(v, 0), row(v, 1), row(v, 2)]);
  }
  return {
    verts: Float64Array.from(vertices.flat()),
    normals: new Float64Array(0),
    tris: Int32Array.from([0, 1, 2]),
    face_materials: faceMaterials,
    material: stepImport.UNKNOWN_MATERIAL,
  };
}

test('a part with an unbound face stops intake', () => {
  assert.throws(() => stepImport.objComponent('Hybrid', [body(['Steel']), body(['_unmapped'])], new Map(), null, null), /Hybrid body 1 face 1: unbound appearance/);
  assert.throws(() => stepImport.objComponent('Hybrid', [body([''])], new Map(), null, null), /Hybrid body 0 face 1: unbound appearance/);
  assert.throws(() => stepImport.objComponent('Hybrid', [body(['Material_1'])], new Map(), null, null), /Hybrid body 0 face 1: unbound appearance/);
  assert.throws(() => stepImport.objComponent('Hybrid', [body(['Steel', 'Copper'])], new Map(), null, null), /1 faces but 2 appearance assignments/);
});

test('a component without a colour in the STEP takes the material most of its bodies have', () => {
  const { record, material: fallback, bodies, colours } = stepImport.objComponent('Hybrid', [
    body(['Stainless_Steel_-_Satin']),
    body(['Stainless_Steel_-_Satin']),
    body(['Resin_86FR']),
  ], new Map(), null, null);
  assert.deepEqual(componentMeshes(bodies, colours).map(mesh => [mesh.appearance, mesh.faces.length / 3]), [['Resin 86FR', 1], ['Stainless Steel - Satin', 2]]);
  assert.equal(fallback, 'Stainless Steel - Satin');
  assert.equal(record.fallback_appearance, 'Stainless Steel - Satin');
  assert.equal(record.fallback_source, 'obj_material');
  assert.deepEqual(record.materials, ['Resin 86FR', 'Stainless Steel - Satin']);
});

test('meshes keep the order, the rounding and the identity they had as OBJ text', () => withTemp('builder-component-meshes-', root => {
  assert.deepEqual([513 / 512, 515 / 512, 1 / 3, -1 / 3, 7, 1234567.125].map(nineDigits), [1.00195312, 1.00585938, 0.333333333, -0.333333333, 7, 1234567.12], 'a tie goes to the even digit');
  for (const value of [-0, Infinity, -Infinity, NaN]) assert.ok(Object.is(nineDigits(value), value));
  const verts = Float64Array.from([5, 5, 5, 0, 0, 0, 1, 0, 0, 0, 1 / 3, 0, 9, 9, 9]), normals = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0]);
  const plate = { verts, normals, tris: Int32Array.from([3, 1, 2, 0, 1, 2]), looks: ['Steel', 'Brass'] }, bare = { ...plate, normals: new Float64Array(0), tris: Int32Array.from([1, 2, 3]), looks: ['Steel'] };
  const meshes = componentMeshes([plate, bare], new Map([['Steel', [1 / 3, 0, 1]], ['Brass', [1, 1, 0]]]));
  const third = 0.333333333;
  assert.deepEqual(meshes, [
    { appearance: 'Brass', rgb: [1, 1, 0], vertices: Float64Array.from([5, 5, 5, 0, 0, 0, 1, 0, 0]), normals: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 1]), faces: Int32Array.from([0, 1, 2]) },
    { appearance: 'Steel', rgb: [0.333333, 0, 1], vertices: Float64Array.from([0, 0, 0, 1, 0, 0, 0, third, 0, 0, 0, 0, 1, 0, 0, 0, third, 0]), normals: null, faces: Int32Array.from([2, 0, 1, 3, 4, 5]) },
  ], 'the last finish first, only the corners it uses, and normals only where every face has them');
  assert.deepEqual([...joinedMesh(meshes).faces], [0, 1, 2, 5, 3, 4, 6, 7, 8]);
  assert.equal(objTextHash([plate, bare], 'Plate (1)', 'Plate_1'), crypto.createHash('sha256').update([
    'mtllib Plate_1.mtl', 'o Plate_1', 'g Plate_1__b0', 'v 5 5 5', 'v 0 0 0', 'v 1 0 0', 'v 0 0.333333333 0', 'v 9 9 9', 'vn 1 0 0', 'vn 0 0 1', 'vn 0 0 1', 'vn 0 0 1', 'vn 1 0 0',
    'usemtl Steel', 'f 4//4 2//2 3//3', 'usemtl Brass', 'f 1//1 2//2 3//3', 'g Plate_1__b1', 'v 5 5 5', 'v 0 0 0', 'v 1 0 0', 'v 0 0.333333333 0', 'v 9 9 9', 'usemtl Steel', 'f 7 8 9', '',
  ].join('\n')).digest('hex'));
  const stored: ComponentMeshes = new Map([['Plate', meshes]]);
  assert.throws(() => readComponentMeshes(root), /missing component meshes/);
  writeComponentMeshes(root, stored);
  assert.deepEqual(readComponentMeshes(root), stored);
  const file = path.join(root, MESHES_FILE), whole = fs.readFileSync(file);
  for (const bytes of [Buffer.alloc(0), whole.subarray(0, whole.length / 2)]) {
    fs.writeFileSync(file, bytes);
    assert.throws(() => readComponentMeshes(root), /component_meshes\.bin: cannot be read/);
  }
  for (const value of [null, { format: 'component-meshes-v0', meshes: stored }, { format: 'component-meshes-v1' }, { format: 'component-meshes-v1', meshes: { Plate: [] } }]) {
    fs.writeFileSync(file, v8.serialize(value));
    assert.throws(() => readComponentMeshes(root), /format must be component-meshes-v1/);
  }
}));

// Component keys. The runtime library is keyed by source_fidelity.componentKey of each component name, so two
// distinct products whose names reduce to one key (or to none) must still reach the library apart, under a name the
// next export of the same source gives them again.

/** The component names leafProductsByPath gives a written assembly, with each one's local shape bounds. */
async function componentsOf(root: string, products: AssemblyProduct[], occurrences: AssemblyOccurrence[]): Promise<Map<string, { bounds: number[] | null; source: string; paths: string[] }>> {
  const source = path.join(root, `assembly-${fs.readdirSync(root).length}.step`);
  await writeAssemblyStep(source, 'Root', products, occurrences);
  const document = await sx.readDocument(source);
  const [compByPath, found] = stepImport.leafProductsByPath(document);
  const out = new Map<string, { bounds: number[] | null; source: string; paths: string[] }>();
  for (const [comp, product] of found) out.set(comp, { bounds: stepImport.localShapeKey(document.oc, product.shape), source: product.source_name, paths: [] });
  for (const [leaf, comp] of compByPath) got(out, comp).paths.push(leaf);
  return out;
}

/** Every key non-empty and distinct, case-folded as the component OBJ files are named. */
function assertDistinctKeys(names: Iterable<string>): void {
  const comps = [...names];
  const keys = comps.map(comp => fidelity.componentKey(comp).toLowerCase());
  assert.ok(keys.every(key => key), `an empty component key among ${JSON.stringify(comps)}`);
  assert.equal(new Set(keys).size, keys.length, `component keys collide: ${JSON.stringify(comps)}`);
}

const QUESTION_MARKS: AssemblyProduct[] = [
  { key: 'q3', id: 'part-0001', name: '???', size: [10, 10, 10] },
  { key: 'q5', id: 'part-0002', name: '?? ??', size: [20, 10, 10] },
  { key: 'ball', id: '2026-07-29-11-02-12-826_5', name: '?????:1', size: [3, 3, 3] },
  { key: 'race', id: '2026-07-29-11-02-12-826_2', name: '?????? ???????????:1', size: [8, 8, 4] },
];

test('components whose names reduce to no key, or to one, take their STEP product ids and keep their names', { skip }, () => withTemp('builder-step-keys-empty-', async root => {
  const occurrences: AssemblyOccurrence[] = [
    { product: 'q3', name: '???:1', at: [0, 0, 0] }, { product: 'q5', name: '?? ??:1', at: [50, 0, 0] },
    { product: 'ball', name: '?????:1:1', at: [100, 0, 0] }, { product: 'ball', name: '?????:1:2', at: [110, 0, 0] },
    { product: 'race', name: '?????? ???????????:1:1', at: [150, 0, 0] },
  ];
  const comps = await componentsOf(root, QUESTION_MARKS, occurrences);
  assert.deepEqual([...comps.keys()].sort(), ['?? ??__part_0002', '?????:1__2026_07_29_11_02_12_826_5', '?????? ???????????:1__2026_07_29_11_02_12_826_2', '???__part_0001']);
  assertDistinctKeys(comps.keys());
  // The readable source name and the occurrence paths are the export's own.
  assert.equal(got(comps, '???__part_0001').source, '???');
  assert.deepEqual(got(comps, '?????:1__2026_07_29_11_02_12_826_5').paths.sort(), ['Root:1+?????:1:1', 'Root:1+?????:1:2']);
}));

test('two distinct names on one key take their product ids, or their geometry when the ids are shared', { skip }, () => withTemp('builder-step-keys-same-', async root => {
  const products: AssemblyProduct[] = [
    { key: 'nut', id: 'nut-a', name: 'M3 nut', size: [5, 5, 2] },
    { key: 'dash', id: 'nut-b', name: 'M3-nut', size: [6, 6, 2] },
    // A copied CAD component keeps its part number, so the product id cannot tell these apart.
    { key: 'p1', id: 'PL', name: 'Plate 1', size: [40, 40, 2] },
    { key: 'p2', id: 'PL', name: 'Plate-1', size: [40, 50, 2] },
    // Two products of one name are told apart as before tags existed: by parent hint and number.
    { key: 'a', id: 'BR-A', name: 'Bracket', size: [10, 20, 5] },
    { key: 'b', id: 'BR-B', name: 'Bracket', size: [30, 20, 5] },
  ];
  const occurrences: AssemblyOccurrence[] = products.map((product, index) => ({ product: product.key, name: `${product.name}:${index + 1}`, at: [index * 60, 0, 0] }));
  const comps = await componentsOf(root, products, occurrences);
  assertDistinctKeys(comps.keys());
  const named = [...comps.keys()].sort();
  assert.deepEqual(named.slice(0, 4), ['Bracket__Root', 'Bracket__Root_2', 'M3 nut__nut_a', 'M3-nut__nut_b']);
  assert.deepEqual(got(comps, 'M3 nut__nut_a').bounds, [0, 0, 0, 5, 5, 2]);
  const plates = named.slice(4);
  assert.deepEqual(plates.map(plate => plate.replace(/[0-9a-f]{12}$/, '#')), ['Plate 1__geo_#', 'Plate-1__geo_#']);
}));

test('generic SOLID products keep the parent hint, the names they had and their own BOM rows', { skip }, () => withTemp('builder-step-keys-solid-', async root => {
  // A milled CAD export names rail and extrusion bodies SOLID under named parents.
  const products: AssemblyProduct[] = [
    { key: 's1', id: 'SOLID', name: 'SOLID', size: [300, 9, 6] },
    { key: 's2', id: 'SOLID', name: 'SOLID', size: [300, 12, 8] },
    { key: 's3', id: 'SOLID', name: 'SOLID', size: [330, 20, 20] },
    { key: 's4', id: 'SOLID', name: 'SOLID', size: [330, 20, 21] },
    { key: 'rail9', id: 'rail_9_300mm', name: 'rail_9_300mm', children: [{ product: 's1', name: 'SOLID:1', at: [0, 0, 0] }] },
    { key: 'rail12', id: 'rail_12_300mm', name: 'rail_12_300mm', children: [{ product: 's2', name: 'SOLID:1', at: [0, 0, 0] }] },
    { key: 'ext', id: 'EX_2020_330', name: 'EX_2020_330', children: [{ product: 's3', name: 'SOLID:1', at: [0, 0, 0] }, { product: 's4', name: 'SOLID:2', at: [0, 30, 0] }] },
  ];
  const occurrences: AssemblyOccurrence[] = [
    { product: 'rail9', name: 'rail_9_300mm:1', at: [0, 0, 0] }, { product: 'rail9', name: 'rail_9_300mm:2', at: [0, 50, 0] },
    { product: 'rail12', name: 'rail_12_300mm:1', at: [0, 100, 0] }, { product: 'ext', name: 'EX_2020_330:1', at: [0, 150, 0] },
  ];
  const comps = await componentsOf(root, products, occurrences);
  assert.deepEqual([...comps.keys()].sort(), ['EX_2020_330__SOLID', 'EX_2020_330__SOLID_2', 'rail_12_300mm__SOLID', 'rail_9_300mm__SOLID']);
  const parts = [...comps].flatMap(([comp, { paths }]) => paths.map(leaf => {
    const rel = leaf.split('+').slice(1);
    return { occId: `occ_${leaf}`, comp, name: rel[rel.length - 1], rel, path: leaf, componentId: `cmp_${comp}`, geomId: `geo_${comp}` };
  }));
  const rows = (bom.bomItemsDocument(parts) as { data: { name: string; quantity: number }[] }).data;
  assert.deepEqual(rows.map(row => [row.name, row.quantity]).sort(), [['EX_2020_330', 2], ['rail_12_300mm', 1], ['rail_9_300mm', 2]]);
}));

test('a new export of the same source gives every component the key it had', { skip }, () => withTemp('builder-step-keys-reexport-', async root => {
  const products: AssemblyProduct[] = [
    ...QUESTION_MARKS,
    { key: 'nut', id: 'nut-a', name: 'M3 nut', size: [5, 5, 2] },
    { key: 'dash', id: 'nut-b', name: 'M3-nut', size: [6, 6, 2] },
  ];
  const first = await componentsOf(root, products, [
    { product: 'nut', name: 'M3 nut:1', at: [0, 0, 0] }, { product: 'dash', name: 'M3-nut:1', at: [40, 0, 0] }, { product: 'nut', name: 'M3 nut:2', at: [80, 0, 0] },
    { product: 'q3', name: '???:1', at: [0, 50, 0] }, { product: 'q5', name: '?? ??:1', at: [0, 80, 0] },
    { product: 'ball', name: '?????:1:1', at: [0, 120, 0] }, { product: 'race', name: '?????? ???????????:1:1', at: [0, 150, 0] },
  ]);
  // The next export drops the first nut, moves parts and writes the products in another order.
  const second = await componentsOf(root, [...products].reverse(), [
    { product: 'race', name: '?????? ???????????:1:1', at: [5, 150, 0] }, { product: 'ball', name: '?????:1:1', at: [5, 120, 0] },
    { product: 'q5', name: '?? ??:1', at: [5, 80, 0] }, { product: 'q3', name: '???:1', at: [5, 50, 0] },
    { product: 'dash', name: 'M3-nut:1', at: [45, 0, 0] }, { product: 'nut', name: 'M3 nut:2', at: [85, 0, 0] },
  ]);
  assertDistinctKeys(first.keys());
  assert.deepEqual([...second.keys()].sort(), [...first.keys()].sort());
  for (const [comp, { bounds }] of first) assert.deepEqual(got(second, comp).bounds, bounds, `${comp} names other geometry in the new export`);
}));

// Real exports whose component keys must stay byte-identical to the intake before tags existed (origin/studio
// 8b267804): the path -> component listing's SHA-256 per STEP export, by the export's own SHA-256. The exports are
// private CAD, so the test reads them from STUDIO_KEY_PARITY_STEPS (paths separated by the platform delimiter) and
// skips without it.
const KEY_PARITY: Record<string, string> = {
  // Recorded milled assembly STEP export
  d29e1450a187721b3ba500b69e8203d67883d454bb3006f20778b3d1ce61fa8a: 'f4c96022821779ebd02e0f2172d0fa81d2283ddc1e23f4d190f4779489977009',
  // Recorded thermal assembly STEP export
  fd7ada29f1fa185c05f315da4b8f50366b5f28eed5e796d7155bbde7769e16ed: '6bdc737ed1bd46c04bd2a3fadad6efc8f3f9e20998c737f6db5237aa54e0f73f',
};
const parityExports = (process.env.STUDIO_KEY_PARITY_STEPS ?? '').split(path.delimiter).filter(Boolean);

test('real exports keep every component key they had before tags existed', { skip: skip || (parityExports.length ? false : 'no STUDIO_KEY_PARITY_STEPS exports here') }, async () => {
  for (const source of parityExports) {
    const expected = KEY_PARITY[fidelity.sha256(source)];
    assert.ok(expected, `${source} is not a recorded parity export`);
    const [compByPath] = stepImport.leafProductsByPath(await sx.readDocument(source));
    const listing = [...compByPath].sort(([a], [b]) => (a < b ? -1 : 1)).map(row => row.join('\t')).join('\n') + '\n';
    assert.equal(crypto.createHash('sha256').update(listing, 'utf8').digest('hex'), expected, `${path.basename(source)} component keys changed`);
  }
});

// Review round 6 of 45f2a4c2: a renamed part's geometry is its exact B-rep (brepSignature), compared B-rep against
// B-rep. A mirrored part is another part, and a new tessellation of one B-rep is the same part.
test('B-rep signatures tell a mirrored part apart and survive a STEP export and a new tessellation', { skip }, () => withTemp('builder-step-brep-', async root => {
  const oc = await freshKernel();
  const placed = (shape: import('../../core/step-assembly/occt-types.js').TopoDS_Shape, m: number[]) => {
    const t = new oc.gp_Trsf();
    t.SetValues(...(m as [number, number, number, number, number, number, number, number, number, number, number, number]));
    return new oc.BRepBuilderAPI_Transform(shape, t, true).Shape();
  };
  // A chiral part: three arms of 10, 20 and 30 mm along x, y and z.
  const arms = new oc.TopoDS_Compound();
  const builder = new oc.TopoDS_Builder();
  builder.MakeCompound(arms);
  builder.Add(arms, new oc.BRepPrimAPI_MakeBox(10, 1, 1).Shape());
  builder.Add(arms, placed(new oc.BRepPrimAPI_MakeBox(1, 20, 1).Shape(), [1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0]));
  builder.Add(arms, placed(new oc.BRepPrimAPI_MakeBox(1, 1, 30).Shape(), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1]));
  const left = must(stepImport.brepSignature(oc, arms), 'the left bracket');
  const turned = must(stepImport.brepSignature(oc, placed(arms, [0, -1, 0, 5, 1, 0, 0, 7, 0, 0, 1, -3])), 'the turned bracket');
  const right = must(stepImport.brepSignature(oc, placed(arms, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])), 'the mirrored bracket');
  assert.equal(manifestModule.brepAgreement(left, turned), true, 'a moved part read as another shape');
  assert.notEqual(left.chirality, 0);
  assert.equal(right.chirality, -left.chirality);
  assert.equal(manifestModule.brepAgreement(left, right), false, 'the mirrored part read as the same shape');

  // A 1 mm sphere through a STEP file: its B-rep signature is its own, while meshes at two deflections differ.
  const source = path.join(root, 'sphere.step');
  const writer = new oc.STEPControl_Writer();
  writer.Transfer(new oc.BRepPrimAPI_MakeSphere(1).Shape(), oc.STEPControl_StepModelType.STEPControl_AsIs, true, new oc.Message_ProgressRange());
  writer.Write('/sphere.step');
  fs.writeFileSync(source, oc.FS.readFile('/sphere.step'));
  oc.FS.unlink('/sphere.step');
  const document = await sx.readDocument(source);
  const sphere = must(stepImport.brepSignature(document.oc, must(document.free[0], 'the sphere').shape), 'the sphere signature');
  assert.notEqual(manifestModule.brepAgreement(sphere, must(stepImport.brepSignature(oc, new oc.BRepPrimAPI_MakeSphere(1).Shape()), 'the original sphere')), false, 'the STEP round trip changed the shape');

  const ones = Array.from({ length: 16 }, () => 1.0);
  const run = (newSignature: stepImport.BrepSignature, oldSignature: stepImport.BrepSignature): string | undefined => {
    const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_mesh_at_0_05', comp: 'LeftBracket', path: 'Doc+A+Part:1', c: [0, 0, 0] }] } };
    const [manifest] = manifestModule.buildManifest('demo', [{ path: 'Doc+A+Part:1', comp: 'RightBracket', c: [0, 0, 0], m: ones }],
      { RightBracket: { geomHash: 'mesh_at_0_001' } }, { RightBracket: 'part.obj' },
      { oldManifest, brep: new Map([['RightBracket', newSignature]]), oldBrep: new Map([['LeftBracket', oldSignature]]) });
    return (manifest as Record<string, { parts: { occId: string }[] }>)['demo:1']?.parts[0]?.occId;
  };
  assert.notEqual(run(right, left), 'old_0', 'a mirrored replacement kept the old identity');
  assert.equal(run(left, turned), 'old_0', 'a renamed part tessellated anew lost its identity');
  // A sphere's handedness cannot be decided, so its rename waits for the author (round 7), its shape agreeing.
  assert.equal(manifestModule.brepAgreement(sphere, sphere), null);
  assert.notEqual(run(sphere, sphere), 'old_0');
}));

test('the intake records each component B-rep signature in the source contract', { skip }, () => withTemp('builder-step-brep-contract-', async root => {
  const source = path.join(root, 'box.step');
  await writeBoxStep(source);
  await stepImport.importStep(source, path.join(root, 'out'));
  const contract = readJson(path.join(root, 'out', 'source_contract.json')) as { components: Record<string, { brep?: stepImport.BrepSignature }> };
  const signatures = Object.values(contract.components).map(row => row.brep);
  assert.equal(signatures.length, 1);
  const brep = must(signatures[0], 'the box signature');
  assert.ok(Math.abs(brep.volume - 6000) < 1e-6 && Math.abs(brep.area - 2200) < 1e-6, JSON.stringify(brep));
  assert.equal(manifestModule.brepSignatures(contract).size, 1);
}));

test('a mirrored part whose handedness cannot be decided is a rename candidate, never matched', { skip }, async () => {
  // Review round 7 of 6af8a362: three 10 x 4 x 1 mm blades at radius 10 mm, pitched 30 degrees, 120 degrees apart. Its
  // principal moments are degenerate, so no handedness decides it from its mirror image.
  const oc = await freshKernel();
  const move = (shape: import('../../core/step-assembly/occt-types.js').TopoDS_Shape, m: number[]) => {
    const t = new oc.gp_Trsf();
    t.SetValues(...(m as [number, number, number, number, number, number, number, number, number, number, number, number]));
    return new oc.BRepBuilderAPI_Transform(shape, t, true).Shape();
  };
  const fan = new oc.TopoDS_Compound();
  const builder = new oc.TopoDS_Builder();
  builder.MakeCompound(fan);
  const pitch = Math.PI / 6, c = Math.cos(pitch), s = Math.sin(pitch);
  for (let k = 0; k < 3; k++) {
    const angle = (2 * Math.PI * k) / 3, ca = Math.cos(angle), sa = Math.sin(angle);
    let blade = move(new oc.BRepPrimAPI_MakeBox(10, 4, 1).Shape(), [1, 0, 0, -5, 0, 1, 0, -2, 0, 0, 1, -0.5]);
    blade = move(blade, [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0]);
    blade = move(blade, [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0]);
    builder.Add(fan, move(blade, [ca, -sa, 0, 0, sa, ca, 0, 0, 0, 0, 1, 0]));
  }
  const left = must(stepImport.brepSignature(oc, fan), 'the left fan');
  const right = must(stepImport.brepSignature(oc, move(fan, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])), 'the mirrored fan');
  assert.equal(left.chirality, 0);
  assert.equal(manifestModule.brepAgreement(left, right), null);
  const ones = Array.from({ length: 16 }, () => 1.0);
  const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_left', comp: 'LeftBracket', path: 'Doc+A+Part:1', c: [0, 0, 0] }] } };
  const [manifest, report] = manifestModule.buildManifest('demo', [{ path: 'Doc+A+Part:1', comp: 'RightBracket', c: [0, 0, 0], m: ones }],
    { RightBracket: { geomHash: 'right' } }, { RightBracket: 'part.obj' },
    { oldManifest, brep: new Map([['RightBracket', right]]), oldBrep: new Map([['LeftBracket', left]]) });
  assert.notEqual((manifest as Record<string, { parts: { occId: string }[] }>)['demo:1']?.parts[0]?.occId, 'old_0', 'a mirrored replacement kept the old identity');
  const listed = (report.renameCandidates as { candidates: { occId: string; evidence: string }[] }[] | undefined)?.[0]?.candidates[0];
  assert.equal(listed?.occId, 'old_0');
  assert.match(listed?.evidence ?? '', /handedness cannot be decided/);
});

// The one export resolution (pipeline/mesh_rules.ts), as the STEP intake meshes by it: each body at its own
// component-local box diagonal / 6400, at most 0.01 mm, wherever it is placed, and a body without a box stops.
test('a body meshes at its own box diagonal / 6400, at most 0.01 mm, wherever it is placed', { skip }, async () => {
  assert.equal(chordToleranceMm(21.5870331), 21.587 / DIAGONAL_DIVISOR, 'the F695 diagonal, rounded as Fusion rounds its box');
  assert.equal(chordToleranceMm(300), CHORD_CAP_MM, 'a 300 mm extrusion meshes no coarser than the cap');
  assert.throws(() => chordToleranceMm(0), /no mesh tolerance/);
  const oc = await freshKernel();
  const cylinder = new oc.BRepPrimAPI_MakeCylinder(5, 20).Shape();
  const turn = new oc.gp_Trsf();
  turn.SetValues(0, -1, 0, 40, 1, 0, 0, -15, 0, 0, 1, 120);
  const placed = new oc.BRepBuilderAPI_Transform(cylinder, turn, true).Shape();
  const [here, there] = [ruleMesh(oc, cylinder), ruleMesh(oc, placed)];
  assert.equal(here.toleranceMm, chordToleranceMm(Math.hypot(10, 10, 20)));
  assert.equal(there.toleranceMm, here.toleranceMm, 'a placed body tessellates at its own tolerance');
  assert.equal(there.tris, here.tris);
});

test('curved faces shade smoothly, edges between faces stay sharp, and every surface lies within the rule', { skip }, () => withTemp('builder-step-normals-', async root => {
  const source = path.join(root, 'washer.step');
  await writeShapeStep(source, oc => new oc.BRepPrimAPI_MakeCylinder(5, 2).Shape());
  const { meshes } = await stepImport.importStep(source, path.join(root, 'out'));
  const { vertices, normals, faces } = must(must([...meshes.values()][0], 'the washer')[0], 'its only finish');
  const rows = (values: Float64Array) => Array.from({ length: values.length / 3 }, (_, i) => [...values.subarray(3 * i, 3 * i + 3)]);
  const v = rows(vertices), vn = rows(must(normals, 'its normals'));
  // The rim of the disc is the released meshes' F695 check: radial normals to a degree, no chord over six degrees.
  const band = must(cylinderBandQuality(vertices, must(normals, 'its normals'), Float64Array.from(faces)), 'the side band');
  assert.ok(band.maxRadialNormalErrorDegrees <= MAX_RADIAL_NORMAL_ERROR_DEGREES, `radial normal error ${band.maxRadialNormalErrorDegrees}`);
  assert.ok(band.maxChordDegrees <= MAX_CHORD_DEGREES, `chord ${band.maxChordDegrees}`);
  // The rim is two faces' vertices: the cap's axial normal and the side's radial one, a hard edge.
  const rim = v.findIndex(p => Math.abs(numAt(p, 2) - 0.2) < 1e-9 && Math.abs(Math.hypot(numAt(p, 0), numAt(p, 1)) - 0.5) < 1e-9);
  const normalsThere = new Set(v.flatMap((p, i) => (p.every((value, k) => value === numAt(must(v[rim], 'a rim vertex'), k)) ? [Math.round(numAt(must(vn[i], 'its normal'), 2))] : [])));
  assert.deepEqual([...normalsThere].sort(), [0, 1]);
  // OpenCascade's deflection alone leaves small spheres and tori coarse: the intake tightens its angle until they are in the rule.
  const oc = await freshKernel();
  const torus = new (oc as unknown as { BRepPrimAPI_MakeTorus: new (r1: number, r2: number, angle: number) => { Shape(): TopoDS_Shape } }).BRepPrimAPI_MakeTorus(14, 1.2, Math.PI / 2).Shape();
  // A 20 x 30 x 10 box with every edge rounded R1: small sphere corners and cylinder edges, as a printed part's fillets.
  type Fillets = { Add(r: number, edge: TopoDS_Shape): void; Shape(): TopoDS_Shape };
  const box = new oc.BRepPrimAPI_MakeBox(20, 30, 10).Shape(), rounded = new (oc as unknown as { BRepFilletAPI_MakeFillet: new (shape: TopoDS_Shape) => Fillets }).BRepFilletAPI_MakeFillet(box);
  const edges = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_EDGE);
  while (edges.More()) {
    rounded.Add(1, (oc.TopoDS as unknown as { Edge(shape: TopoDS_Shape): TopoDS_Shape }).Edge(edges.Current()));
    edges.Next();
  }
  const inner = (p: number[]): number[] => p.map((value, k) => Math.min(Math.max(value, 1), numAt([19, 29, 9], k)));
  for (const [shape, distance] of [[torus, (p: number[]) => Math.abs(Math.hypot(Math.hypot(numAt(p, 0), numAt(p, 1)) - 14, numAt(p, 2)) - 1.2)],
    [new oc.BRepPrimAPI_MakeSphere(5).Shape(), (p: number[]) => Math.abs(Math.hypot(numAt(p, 0), numAt(p, 1), numAt(p, 2)) - 5)],
    [rounded.Shape(), (p: number[]) => Math.abs(Math.hypot(...p.map((value, k) => value - numAt(inner(p), k))) - 1)]] as const) {
    const mesh = ruleMesh(oc, shape, face => String(new oc.BRepAdaptor_Surface(face, true).GetType()));
    const corner = (t: number, c: number): number[] => [0, 1, 2].map(k => mesh.vertices[((mesh.faces[t + c] ?? 0) - 1) * 3 + k] ?? NaN);
    let worst = 0;
    // The triangles of its curved faces, each judged at its centre.
    for (let t = 0; t < mesh.faces.length; t += 3) {
      if (!/Sphere|Torus|Cylinder/.test(mesh.materials[t / 3] ?? '')) continue;
      worst = Math.max(worst, distance([0, 1, 2].map(k => [0, 1, 2].reduce((sum, c) => sum + numAt(corner(t, c), k) / 3, 0))));
    }
    assert.ok(worst > 0, 'the curved face was judged');
    assert.ok(worst <= mesh.toleranceMm, `${worst} mm from the surface against ${mesh.toleranceMm}`);
  }
}));

// A chord can hold at every triangle's centre and still sag past it at an edge's midpoint: small chamfer cones on a part did,
// 0.003659 mm against its 0.003539 mm rule, measured against its exact faces. A cone's apex, where the angle moves no point, is
// no miss, so it is not refined for nothing.
test('the chord check reads edge midpoints, and no miss at a cone apex', { skip }, async () => {
  const oc = await freshKernel();
  const meshAt = (shape: TopoDS_Shape, deflection: number): void => {
    const mesher = new oc.BRepMesh_IncrementalMesh(shape, deflection, false, Math.PI, true);
    mesher.Perform(progress(oc));
    mesher.delete();
  };
  // One face of a shape by its surface type, with its triangles' centres and edge midpoints.
  const faceOf = (shape: TopoDS_Shape, kind: string): { face: TopoDS_Face; centres: number[][]; midpoints: number[][] } => {
    const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    while (explorer.More() && String(new oc.BRepAdaptor_Surface(oc.TopoDS.Face(explorer.Current()), true).GetType()) !== kind) explorer.Next();
    const face = oc.TopoDS.Face(explorer.Current()), triangulation = must(oc.BRep_Tool.Triangulation(face, new oc.TopLoc_Location(), 0), `the ${kind} face's mesh`);
    const nodes = Array.from({ length: triangulation.NbNodes() }, (_, i) => { const node = triangulation.Node(i + 1); return [node.X(), node.Y(), node.Z()]; });
    const corners = Array.from({ length: triangulation.NbTriangles() }, (_, t) => [1, 2, 3].map(k => must(nodes[triangulation.Triangle(t + 1).Value(k) - 1], 'a corner')));
    const between = (rows: number[][]): number[] => [0, 1, 2].map(k => rows.reduce((sum, row) => sum + numAt(row, k) / rows.length, 0));
    return { face, centres: corners.map(between), midpoints: corners.flatMap(c => [[0, 1], [1, 2], [2, 0]].map(pair => between(pair.map(j => must(c[j], 'a corner'))))) };
  };
  // A disc's band meshed coarse: an edge's midpoint sags r(1 - cos(step / 2)), a triangle's centre about 8/9 of that.
  const disc = new oc.BRepPrimAPI_MakeCylinder(5, 2).Shape();
  meshAt(disc, 0.05);
  const band = faceOf(disc, 'GeomAbs_Cylinder'), sag = (p: number[]): number => Math.abs(Math.hypot(numAt(p, 0), numAt(p, 1)) - 5);
  const [centre, midpoint] = [band.centres, band.midpoints].map(rows => Math.max(...rows.map(sag))) as [number, number];
  assert.ok(centre < 0.95 * midpoint, `centres ${centre} mm, midpoints ${midpoint} mm`);
  assert.equal(missesChord(oc, band.face, 0.95 * midpoint), true, 'a midpoint past the chord is a miss, though every centre is within it');
  assert.equal(missesChord(oc, band.face, 1.01 * midpoint), false);
  // A pointed cone, its side line turned about the axis: its apex is a pole of the surface.
  const side = new oc.BRepBuilderAPI_MakeEdge(new oc.gp_Pnt(0, 0, 3), new oc.gp_Pnt(2, 0, 0)).Edge();
  const cone = new oc.BRepPrimAPI_MakeRevol(side, new oc.gp_Ax1(new oc.gp_Pnt(0, 0, 0), new oc.gp_Dir(0, 0, 1)), 2 * Math.PI, false).Shape();
  meshAt(cone, 0.003);
  const point = faceOf(cone, 'GeomAbs_Cone'), off = (p: number[]): number => Math.abs(3 * Math.hypot(numAt(p, 0), numAt(p, 1)) + 2 * numAt(p, 2) - 6) / Math.hypot(3, 2);
  assert.ok(Math.max(...[...point.centres, ...point.midpoints].map(off)) <= 0.003, 'the cone mesh is within its chord');
  assert.equal(missesChord(oc, point.face, 0.003), false, 'an apex is no miss');
});

// The rule measured as part owners measure it: every triangle's centre and edge midpoints against its own exact face.
// STUDIO_CHORD_STEPS lists real exports, such as the part whose chamfer cones passed the centre-only check, other printed parts
// or a worm. Three kinds of face are measured:
// - a face that winds several turns of a cylinder (a worm's crest and root) is judged against its own boundary at every turn of the
//   sample, because OpenCascade's point-to-face distance projects into one turn and reads a point on such a face as off it.
// - a face whose STEP edges lie farther from it than the chord is held to the chord plus that edge tolerance and named, not failed:
//   a mesh node on such an edge is already that far off the face, and no mesh of that file can do better.
// - a face that fails the B-rep check keeps the rule's mesh and is counted, not judged (refining one ran six hours into a WASM fault).
const chordExports = (process.env.STUDIO_CHORD_STEPS ?? '').split(path.delimiter).filter(Boolean);

/** OpenCascade calls the repository's binding types leave out: a reusable distance query, a surface's period, a curve on a face. */
interface Distance { LoadS1(s: TopoDS_Shape): void; LoadS2(s: TopoDS_Shape): void; Perform(r: unknown): void; Value(): number; delete(): void }
interface Kernel {
  BRepExtrema_DistShapeShape: new () => Distance;
  BRepAdaptor_Curve2d: new (e: TopoDS_Shape, f: TopoDS_Face) => { FirstParameter(): number; LastParameter(): number; Value(t: number): { X(): number; Y(): number } };
}
const kernel = (oc: Oc): Kernel => oc as unknown as Kernel;

/** A point's distance to a cylinder face that winds more than one turn, or null for any other face: its radial distance when, at some
 * whole turn, it falls inside the face's own boundary curves, else its distance to the face's edges. */
function multiTurnCylinderDistance(oc: Oc, face: TopoDS_Face): ((p: Vec3) => number) | null {
  const surface = new oc.BRepAdaptor_Surface(face, true) as unknown as InstanceType<Oc['BRepAdaptor_Surface']> & { IsUPeriodic(): boolean; UPeriod(): number };
  const [u0, u1] = [surface.FirstUParameter(), surface.LastUParameter()];
  if (String(surface.GetType()) !== 'GeomAbs_Cylinder' || !surface.IsUPeriodic() || u1 - u0 <= surface.UPeriod() + 1e-7) return null;
  const turn = surface.UPeriod(), radius = surface.Cylinder().Radius(), axis = surface.Cylinder().Axis();
  const xyz = (p: { X(): number; Y(): number; Z(): number }): Vec3 => [p.X(), p.Y(), p.Z()];
  const origin = xyz(axis.Location()), dir = xyz(axis.Direction());
  const dot = (a: number[], b: number[]): number => a.reduce((sum, value, k) => sum + value * numAt(b, k), 0);
  const from = (p: number[]): number[] => p.map((value, k) => value - numAt(origin, k));
  // The surface's own frame: u = 0 and a quarter turn, and the axial position of v = 0 and its sense, read from the surface itself.
  const at = (u: number, v: number): Vec3 => xyz(surface.Value(u, v));
  const radial = (u: number): number[] => { const w = from(at(u, 0)), along = dot(w, dir); return w.map((value, k) => (value - along * numAt(dir, k)) / radius); };
  const [ex, ey] = [radial(0), radial(turn / 4)], v0 = dot(from(at(0, 0)), dir), sense = Math.sign(dot(from(at(0, 1)), dir) - v0);
  // The face's boundary in its own parameters: every edge's curve on it, sampled.
  const segments: number[][] = [], edges = new oc.TopoDS_Compound(), builder = new oc.TopoDS_Builder();
  builder.MakeCompound(edges);
  const explorer = new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  while (explorer.More()) {
    const curve = new (kernel(oc).BRepAdaptor_Curve2d)(oc.TopoDS.Edge(explorer.Current()), face);
    const [a, b] = [curve.FirstParameter(), curve.LastParameter()], points = Array.from({ length: 65 }, (_, i) => { const q = curve.Value(a + ((b - a) * i) / 64); return [q.X(), q.Y()]; });
    for (let i = 1; i < points.length; i += 1) segments.push([...must(points[i - 1], 'a point'), ...must(points[i], 'a point')]);
    builder.Add(edges, explorer.Current());
    explorer.Next();
  }
  const inside = (u: number, v: number): boolean => segments.filter(([a1 = 0, b1 = 0, a2 = 0, b2 = 0]) => (b1 > v) !== (b2 > v) && u < a1 + ((v - b1) * (a2 - a1)) / (b2 - b1)).length % 2 === 1;
  const toEdges = new (kernel(oc).BRepExtrema_DistShapeShape)();
  toEdges.LoadS2(edges);
  return p => {
    const w = from(p), x = dot(w, ex), y = dot(w, ey), angle = Math.atan2(y, x), v = (dot(w, dir) - v0) * sense;
    for (let k = Math.ceil((u0 - 1e-7 - angle) / turn); angle + k * turn <= u1 + 1e-7; k += 1) if (inside(angle + k * turn, v)) return Math.abs(Math.hypot(x, y) - radius);
    return measureTo(oc, toEdges, p);
  };
}

/** A point's distance to the shape a reusable distance query holds, with every object made for it freed. */
function measureTo(oc: Oc, query: Distance, [x, y, z]: Vec3): number {
  const point = new oc.gp_Pnt(x, y, z), maker = new oc.BRepBuilderAPI_MakeVertex(point), vertex = maker.Vertex(), range = progress(oc);
  query.LoadS1(vertex);
  query.Perform(range);
  const value = query.Value();
  for (const made of [range, vertex, maker, point]) made.delete();
  return value;
}

test('every valid surface of real exports lies within the rule at centres and edge midpoints', { skip: skip || (chordExports.length ? false : 'no STUDIO_CHORD_STEPS exports here') }, async t => {
  const over: string[] = [];
  for (const source of chordExports) {
    const document = await sx.readDocument(source), oc = document.oc;
    for (const [comp, product] of stepImport.leafProductsByPath(document)[1]) {
      const faces: TopoDS_Face[] = [], explorer = new oc.TopExp_Explorer(product.shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      while (explorer.More()) {
        faces.push(oc.TopoDS.Face(explorer.Current()));
        explorer.Next();
      }
      const mesh = ruleMesh(oc, product.shape, face => String(faces.findIndex(other => other.IsSame(face))));
      if (mesh.invalidFaces) t.diagnostic(`${path.basename(source)} ${comp}: ${mesh.invalidFaces} faces fail the B-rep check and keep the rule's mesh`);
      const samples = new Map<number, Vec3[]>();
      for (let at = 0; at < mesh.faces.length; at += 3) {
        const corner = (c: number): number[] => [0, 1, 2].map(k => mesh.vertices[((mesh.faces[at + c] ?? 0) - 1) * 3 + k] ?? NaN), index = Number(mesh.materials[at / 3]);
        const rows = samples.get(index) ?? samples.set(index, []).get(index) ?? [];
        for (const w of [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]]) rows.push([0, 1, 2].map(k => w.reduce((sum, weight, c) => sum + weight * numAt(corner(c), k), 0)) as Vec3);
      }
      for (const [index, points] of samples) {
        const face = must(faces[index], 'the face of a triangle'), check = new oc.BRepCheck_Analyzer(face, true), valid = check.IsValid();
        check.delete();
        if (!valid) continue;
        const turns = multiTurnCylinderDistance(oc, face), own = new (kernel(oc).BRepExtrema_DistShapeShape)();
        own.LoadS2(face);
        const worst = points.reduce((most, p) => Math.max(most, turns ? turns(p) : measureTo(oc, own, p)), 0);
        own.delete();
        const edges = edgeToleranceMm(oc, face), limit = edges > mesh.toleranceMm ? mesh.toleranceMm + edges : mesh.toleranceMm;
        const label = `${path.basename(source)} ${comp} face ${index + 1} (${String(new oc.BRepAdaptor_Surface(face, true).GetType()).replace('GeomAbs_', '')}${turns ? ', several turns' : ''})`;
        if (edges > mesh.toleranceMm && worst > mesh.toleranceMm) t.diagnostic(`${label}: ${worst.toFixed(6)} mm, its edges up to ${edges.toFixed(6)} mm off it, held to ${limit.toFixed(6)} mm`);
        if (worst > limit) over.push(`${label}: ${worst} mm against ${limit}`);
      }
    }
  }
  assert.deepEqual(over, [], 'faces past their chord');
});

test('every body and face keeps its STEP colour, and the finish the file names', { skip }, () => withTemp('builder-step-looks-', async root => {
  // A grey box with one face painted red, as a two-tone part's STEP carries it.
  const oc = await freshKernel();
  const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('XmlXCAF', true));
  const shapes = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main()), paint = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main());
  const box = new oc.BRepPrimAPI_MakeBox(20, 30, 10).Shape(), label = shapes.AddShape(box, false, false);
  oc.TDataStd_Name.Set(label, new oc.TCollection_ExtendedString('Two tone', true));
  paint.SetColor(label, new oc.Quantity_ColorRGBA(0.2, 0.2, 0.2, 1), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
  paint.SetColor(shapes.AddSubShape(label, new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_FACE).Current()), new oc.Quantity_ColorRGBA(0.8, 0, 0, 1), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
  shapes.UpdateAssemblies();
  const writer = new oc.STEPCAFControl_Writer();
  writer.SetNameMode(true);
  writer.SetColorMode(true);
  assert.ok(writer.Perform(doc, '/two-tone.step', new oc.Message_ProgressRange()));
  const written = Buffer.from(oc.FS.readFile('/two-tone.step')).toString('latin1');
  const worn = async (grey: string, red: string): Promise<Record<string, number>> => {
    const out = path.join(root, crypto.randomUUID()), step = path.join(root, 'two-tone.step');
    fs.writeFileSync(step, written.replace(/COLOUR_RGB\('',([\d.]+)/g, (_, r: string) => `COLOUR_RGB('${Number(r) > 0.5 ? red : grey}',${r}`), 'latin1');
    const { meta, meshes } = await stepImport.importStep(step, out), counts = new Map<string, number>();
    for (const mesh of got(meshes, 'Two tone')) counts.set(mesh.appearance, mesh.faces.length / 3);
    assert.deepEqual(((meta.product_materials as Dict)['Two tone'] as Dict).materials, [...counts.keys()].sort());
    return Object.fromEntries(counts);
  };
  await worn('Dark_Grey', 'Steel_-_Satin');
  await worn('Dark_Grey', 'Dark Grey');
  const colours = await worn('', '');
  assert.deepEqual(Object.entries(colours).map(([name, n]) => [name.slice(0, 12), n]).sort(), [['Source_Color', 10], ['Source_Color', 2]], 'one face of two triangles red, five grey');
  assert.deepEqual(await worn('alu-anodized-grey', 'Steel - Satin'), { 'alu-anodized-grey': 10, 'Steel - Satin': 2 }, 'a finish the file names is kept');
  assert.deepEqual(await worn('Colour', 'Colour'), colours, 'a name that stands for two colours is no finish');
  assert.deepEqual(await worn('Custom(51,51,51)', 'Custom(204,0,0)'), colours, 'a colour spelled out is no finish');
  assert.deepEqual(['alu-anodized-grey', 'Steel_-_Satin', 'Steel  -Satin'].map(displayMaterialName), ['alu-anodized-grey', 'Steel - Satin', 'Steel - Satin'], 'a hyphen inside a name stays');
}));

async function linkedAssembly(step: string, data: Buffer, component: string, painted = false): Promise<void> {
  const oc = await freshKernel();
  oc.FS.writeFile('/part.step', data);
  const reader = new oc.STEPControl_Reader();
  reader.ReadFile('/part.step');
  reader.TransferRoots(new oc.Message_ProgressRange());
  const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('XmlXCAF', true)), shapes = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
  const name = (label: ReturnType<typeof shapes.NewShape>, text: string): unknown => oc.TDataStd_Name.Set(label, new oc.TCollection_ExtendedString(text, true));
  const part = shapes.AddShape(reader.Shape(1), false, false), assembly = shapes.NewShape();
  name(part, component);
  name(assembly, 'Test');
  if (painted) {
    const cap = shapes.AddShape(new oc.BRepPrimAPI_MakeBox(10, 10, 10).Shape(), false, false);
    name(cap, 'Cap');
    oc.XCAFDoc_DocumentTool.ColorTool(doc.Main()).SetColor(cap, new oc.Quantity_ColorRGBA(0.2, 0.2, 0.2, 1), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    name(shapes.AddComponent(assembly, cap, new oc.TopLoc_Location()), 'Cap:1');
  }
  name(shapes.AddComponent(assembly, part, new oc.TopLoc_Location()), component + ':1');
  shapes.UpdateAssemblies();
  const writer = new oc.STEPCAFControl_Writer();
  writer.SetNameMode(true);
  writer.SetColorMode(true);
  assert.ok(writer.Perform(doc, '/assembly.step', new oc.Message_ProgressRange()));
  const written = Buffer.from(oc.FS.readFile('/assembly.step')).toString('latin1');
  fs.writeFileSync(step, painted ? written.replaceAll("COLOUR_RGB('',", "COLOUR_RGB('Steel - Satin',") : written, 'latin1');
}

const tNut = catalogueFile('parts/m5-2020-drop-in-t-nut.step');
test('a part its source names by library id or Fusion lineage is the library part, and a name alone stays embedded', { skip: skip || (tNut ? false : 'no standard-components T-nut STEP in this checkout') }, () => withTemp('builder-step-library-', async root => {
  const record = must(readCatalogue()['m5-2020-drop-in-t-nut'], 'the T-nut record');
  const step = path.join(root, 'nut.step'), sidecar = path.join(root, 'nut.occurrences.json');
  await linkedAssembly(step, must(tNut, 'the T-nut STEP'), 'M5 2020 drop-in T-nut');
  const meta = async (row: Dict | null): Promise<Dict> => {
    if (row) fs.writeFileSync(sidecar, JSON.stringify({ occurrences: [{ path: 'M5 2020 drop-in T-nut:1', component: 'M5 2020 drop-in T-nut', ...row }] }));
    const out = path.join(root, `out-${crypto.randomUUID()}`);
    return (await stepImport.importStep(step, out, row ? { occurrencesPath: sidecar } : {})).meta.product_materials as Dict;
  };
  const byLineage = must((await meta({ lineage: String(record.source?.lineage) }))['M5 2020 drop-in T-nut'], 'the nut') as Dict;
  assert.equal(byLineage.source, 'library');
  assert.equal(byLineage.library, 'm5-2020-drop-in-t-nut');
  assert.deepEqual(byLineage.materials, record.appearances, 'its looks are the library record\'s');
  assert.ok(numberValueOf(byLineage.box_offset_mm) <= fidelity.BOUNDS_MM && numberValueOf(byLineage.volume_offset_mm) <= fidelity.BOUNDS_MM);
  const byId = must((await meta({ library: 'm5-2020-drop-in-t-nut' }))['M5 2020 drop-in T-nut'], 'the nut') as Dict;
  assert.equal(byId.library, 'm5-2020-drop-in-t-nut');
  const named = must((await meta(null))['M5 2020 drop-in T-nut'], 'the nut') as Dict;
  assert.equal(named.source, 'step', 'a name alone places no library part');
  assert.equal(named.library_kind, 'fastener', 'the library says what kind of part it is');
  assert.ok(((named.library_candidate as Dict).ids as string[]).includes('m5-2020-drop-in-t-nut'));
  await assert.rejects(meta({ library: 'm5x40-shcs' }), /library appearances unavailable.*cleared terms/);
}));

for (const cleared of [false, true]) test(cleared ? 'a library GLB without materials names the unbound face' : 'uncleared lineage leaves the embedded part in place', { skip }, () => withTemp('builder-library-claim-', async root => {
  const { smallModel } = await import('../small_model.ts');
  const { readGlbBytes, writeGlb } = await import('../../pipeline/quantize_glb.ts');
  const step = path.join(root, 'box.step'), occurrencesPath = path.join(root, 'links.json');
  await writeAssemblyStep(step, 'Root', [{ key: 'a', id: 'embedded', name: 'Box', size: [10, 10, 10] }], [{ product: 'a', name: 'Box:1', at: [0, 0, 0] }]);
  fs.writeFileSync(occurrencesPath, JSON.stringify({ occurrences: [{ path: 'Box:1', lineage: 'abc' }] }));
  const part = { source: { lineage: 'abc' }, terms: cleared ? { licence: 'CC0' } : {}, glb: 'box.glb', boundsMm: [0, 0, 0, 10, 10, 10] };
  fs.writeFileSync(path.join(root, 'catalogue.json'), JSON.stringify({ parts: { cube: part } }));
  const [doc, bin] = readGlbBytes(smallModel(['Box']), 'Box');
  delete doc.materials;
  (doc.asset as Dict).extras = { meshMethod: MESH_METHOD, units: 'cm', frame: 'component', faces: [1] };
  writeGlb(path.join(root, 'box.glb'), doc, bin);
  const old = process.env.BUILDER_STANDARD_COMPONENTS;
  process.env.BUILDER_STANDARD_COMPONENTS = root;
  try {
    const intake = stepImport.importStep(step, path.join(root, 'out'), { occurrencesPath });
    if (cleared) await assert.rejects(intake, /cube: unbound library appearance at face 1/);
    else assert.equal((((await intake).meta.product_materials as Dict).Box as Dict).source, 'step');
  } finally {
    if (old === undefined) delete process.env.BUILDER_STANDARD_COMPONENTS;
    else process.env.BUILDER_STANDARD_COMPONENTS = old;
  }
}));

const screw = catalogueFile('parts/m3x8-shcs.step');
const screwSkip = skip || (screw ? false : 'no standard-components M3x8 screw in this checkout');

test('an earlier Steel - Satin STEP part leaves the linked M3x8 SHCS in steel-satin', { skip: screwSkip }, () => withTemp('builder-steel-', async root => {
  const { buildGeometry } = await import('../../pipeline/build_studio_assets.ts');
  const { checkPartAppearances } = await import('../../pipeline/package_builder_deploy.ts');
  const step = path.join(root, 'assembly.step'), occurrencesPath = path.join(root, 'links.json'), out = path.join(root, 'out');
  await linkedAssembly(step, must(screw, 'screw'), 'M3x8 SHCS', true);
  fs.writeFileSync(occurrencesPath, JSON.stringify({ occurrences: [{ path: 'M3x8 SHCS:1', library: 'm3x8-shcs' }] }));
  const { meta, meshes } = await stepImport.importStep(step, out, { occurrencesPath });
  const names = (part: string) => new Set(got(meshes, part).map(mesh => mesh.appearance));
  assert.equal(((meta.product_materials as Dict)['M3x8 SHCS'] as Dict).library, 'm3x8-shcs');
  assert.deepEqual(names('Cap'), new Set(['Steel - Satin']));
  assert.deepEqual(names('M3x8 SHCS'), new Set(['steel-satin']));
  const { output } = buildGeometry(meshes, null, { root: out });
  fs.copyFileSync(path.join(out, 'export_meta.json'), path.join(out, 'import_meta.json'));
  checkPartAppearances(out, output, output);
}));

test('a linked screw keeps decimal glTF colours in its meshes and the GLB', { skip: screwSkip }, () => withTemp('builder-colour-', async root => {
  const { readGlbBytes, writeGlb } = await import('../../pipeline/quantize_glb.ts');
  const { buildGeometry } = await import('../../pipeline/build_studio_assets.ts');
  const step = path.join(root, 'assembly.step'), out = path.join(root, 'out');
  await linkedAssembly(step, must(screw, 'screw'), 'm3x8-shcs');
  const [doc, bin] = readGlbBytes(must(catalogueFile('parts/m3x8-shcs.glb'), 'screw GLB'), 'screw');
  const pbr = (model: Dict) => at(model.materials as Dict[], 0).pbrMetallicRoughness as Dict;
  pbr(doc).baseColorFactor = [1, 0.2, 0, 1].map(v => toFloat(v));
  writeGlb(path.join(root, 'part.glb'), doc, bin);
  fs.writeFileSync(path.join(root, 'catalogue.json'), JSON.stringify({ parts: { 'm3x8-shcs': { ...readCatalogue()['m3x8-shcs'], glb: 'part.glb' } } }));
  const old = process.env.BUILDER_STANDARD_COMPONENTS;
  process.env.BUILDER_STANDARD_COMPONENTS = root;
  try {
    const { meshes } = await stepImport.importStep(step, out);
    assert.deepEqual(got(meshes, 'm3x8-shcs').map(mesh => mesh.rgb), [[1, 0.2, 0]]);
    const { output } = buildGeometry(meshes, null, { root: out });
    assert.deepEqual((pbr(fidelity.readGlb(output)[0]).baseColorFactor as unknown[]).map(numberValueOf), [1, 0.2, 0, 1]);
  } finally {
    if (old === undefined) delete process.env.BUILDER_STANDARD_COMPONENTS;
    else process.env.BUILDER_STANDARD_COMPONENTS = old;
  }
}));

test('a scene prefix keeps the linked screw finish', { skip: screwSkip }, () => withTemp('builder-prefix-', async root => {
  const { execFileSync } = await import('node:child_process');
  const step = path.join(root, 'assembly.step'), input = path.join(root, 'input.json');
  await linkedAssembly(step, must(screw, 'screw'), 'm3x8-shcs');
  const credit = { id: 'donor', name: 'Donor', source: 'https://example.org/donor', licence: 'CC0', licenseUrl: 'https://example.org/license' };
  fs.writeFileSync(input, JSON.stringify({ id: 'fixture', label: 'Fixture', root, scratch: root, step, credit }));
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../../pipeline/scene_asset_intake.ts'), input]);
  const [doc] = fidelity.readGlb(path.join(root, 'fixture', 'shared.glb'));
  assert.ok((doc.nodes as Dict[]).some(node => node.name === 'fixture_m3x8_shcs'));
  const material = at(doc.materials as Dict[], 0);
  assert.equal(material.name, 'steel-satin');
  assert.equal(numberValueOf((material.pbrMetallicRoughness as Dict).roughnessFactor), 0.1);
}));
