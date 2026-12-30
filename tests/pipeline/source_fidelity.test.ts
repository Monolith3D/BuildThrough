// Regression fixtures for source fidelity, independent of any live project. The selective-recovery cases
// live in the recovery module's tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as assetIdentity from '../../pipeline/asset_identity.ts';
import * as fidelity from '../../pipeline/source_fidelity.ts';
import type { LibMesh, Library } from '../../pipeline/source_fidelity.ts';
import { freshKernel } from '../../pipeline/step_kernel.ts';
import type { Oc } from '../../pipeline/step_kernel.ts';
import type { XCAFDoc_ShapeTool } from '../../core/step-assembly/occt-types.js';
import * as importer from '../../pipeline/step_obj_import.ts';
import * as sx from '../../pipeline/step_structure_extract.ts';
import { at, f64At, got, must, numAt } from '../../server/checked.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { deepCopy, parse } from '../../server/storage_json.ts';
import { kernelSkip, writeBoxStep } from './step_kernel.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;

// The fixture rows and contract in the shape the tests below read and edit. Type aliases, not
// interfaces, so they stay assignable to the app's Record<string, unknown> parameters.
type MeshFrame = { schemaVersion: number; derivation: string; geometryId: string; geometryHash: string; referenceHash: string; matrixMm: number[] };
type Row = { path: string; comp: string; occId: string; geomId: string; componentId: string; m: number[]; c: number[]; meshFrame?: MeshFrame | null };
type SourceRow = Row & { bbox: [number[], number[]]; product_entry: string };
type Contract = {
  schemaVersion: number; kind: string; inputs: { step: { sha256: string } }; occurrences: SourceRow[];
  components: Record<string, { intakeMeshHash: string }>; meshFrames?: Record<string, MeshFrame | null | undefined>;
};

const BOX_VERTICES = [[-1, -2, -4], [-1, -2, 4], [-1, 2, -4], [-1, 2, 4], [1, -2, -4], [1, -2, 4], [1, 2, -4], [1, 2, 4]];
const BOX_FACES = [[1, 3, 0], [4, 1, 0], [0, 3, 2], [2, 4, 0], [1, 7, 3], [5, 1, 4], [5, 7, 1], [3, 7, 2], [6, 4, 2], [2, 7, 6], [6, 5, 4], [7, 5, 6]];

function mesh(vertices: number[][], faces: number[][]): LibMesh {
  return { vertices: Float64Array.from(vertices.flat()), faces: Int32Array.from(faces.flat()) };
}

function shifted(source: LibMesh, delta: number[]): LibMesh {
  return { vertices: source.vertices.map((value, index) => value + numAt(delta, index % 3)), faces: source.faces };
}

function fixture(comp = 'Fastener', shift = 0.0): [Contract, Row[], Library] {
  const box = mesh(BOX_VERTICES, BOX_FACES);
  const m = [1, 0, 0, shift / 10.0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const row: Row = {
    path: 'Assembly:1+Part:1', comp,
    occId: 'occ_first', geomId: 'geo_first', componentId: 'cmp_first', m, c: [shift, 0, 0],
  };
  const source: SourceRow = { ...deepCopy(row), bbox: [[-1 + shift, -2, -4], [1 + shift, 2, 4]], product_entry: '0:1:1' };
  const contract: Contract = {
    schemaVersion: 1, kind: 'studio-source-contract', inputs: { step: { sha256: 'fixture' } },
    occurrences: [source], components: { [comp]: { intakeMeshHash: fidelity.geometrySignature([box]) } },
  };
  return [contract, [row], new Map([[fidelity.componentKey(comp), [box]]])];
}

/** The keys of a written source_contract.json and obj_assignment.json that the tests read. */
interface WrittenContract { occurrences: { c: unknown[] }[] }
interface AssignmentTrace { assignments: Dict[] }

const readJson = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));

const metric = (report: Dict, key: string): number => numberValueOf((report.metrics as Dict)[key]);

function withTemp<T>(prefix: string, action: (root: string) => Promise<T> | T): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve(action(root)).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test('a part keeps both finishes on the source faces through promotion', () => {
  const [contract, rows, library] = fixture('Bracket');
  const front = { ...mesh(BOX_VERTICES, BOX_FACES.slice(0, 6)), appearance: 'Brass' };
  const back = { ...mesh(BOX_VERTICES, BOX_FACES.slice(6)), appearance: 'Steel' };
  const groups = [front, back];
  Object.assign(must(contract.components['Bracket'], 'source'), { appearances: fidelity.faceAppearances(groups) });
  library.set('Bracket', groups);
  assert.equal(fidelity.validate(contract, rows, library).ok, true);
  back.appearance = 'Brass';
  assert.match(JSON.stringify(fidelity.validate(contract, rows, library).failures), /Bracket mesh 1 faces 1-6: expected Steel/);
  front.appearance = 'Steel';
  assert.equal(fidelity.validate(contract, rows, library).ok, false, 'swapping the two appearances is also a loss');
  front.appearance = 'Brass';
  back.appearance = 'Steel';
  [front.faces, back.faces] = [back.faces, front.faces];
  assert.equal(fidelity.validate(contract, rows, library).ok, false, 'keeping the names and exchanging the faces');
});

test('a mesh frame needs source authorization and unchanged geometry', { skip }, () => {
  const [contract, rows, library] = fixture();
  library.set('Fastener', [shifted(at(got(library, 'Fastener'), 0), [0.12, -0.03, 0.08])]);
  const signature = fidelity.geometrySignature(got(library, 'Fastener'));
  must(contract.components.Fastener, 'the Fastener component').intakeMeshHash = signature;
  at(rows, 0).meshFrame = {
    schemaVersion: 1, derivation: 'rigid-mesh-registration-v1', geometryId: at(rows, 0).geomId, geometryHash: signature,
    referenceHash: 'b'.repeat(64), matrixMm: [1, 0, 0, -0.12, 0, 1, 0, 0.03, 0, 0, 1, -0.08, 0, 0, 0, 1],
  };
  assert.equal(fidelity.validate(contract, rows, library).ok, false);
  contract.meshFrames = { [at(rows, 0).path]: deepCopy(at(rows, 0).meshFrame) };
  assert.equal(fidelity.validate(contract, rows, library).ok, true);
  const frame = must(at(rows, 0).meshFrame, 'the mesh frame');
  frame.matrixMm[3] = numAt(frame.matrixMm, 3) + 0.01;
  assert.equal(fidelity.validate(contract, rows, library).ok, false);
  at(rows, 0).meshFrame = null;
  assert.equal(fidelity.validate(contract, rows, library).ok, false);
});

test('valid rows in either unit pass and are not mutated', { skip }, () => {
  for (const shift of [0, 123.456]) {
    const [contract, rows, library] = fixture('Fastener', shift);
    const before = JSON.stringify([contract, rows]);
    assert.equal(fidelity.validate(contract, rows, library).ok, true);
    assert.equal(JSON.stringify([contract, rows]), before);
  }
});

test('a rewritten center does not certify a shift', { skip }, () => {
  for (const delta of [0.006, 0.05, 0.1, 0.2]) {
    const [contract, rows, library] = fixture();
    library.set('Fastener', [shifted(at(got(library, 'Fastener'), 0), [delta, 0, 0])]);
    at(rows, 0).c = [delta, 0, 0];
    const result = fidelity.validate(contract, rows, library);
    assert.equal(result.ok, false);
    assert.ok(Math.abs(metric(result, 'max_center_mm') - delta) < 1e-7);
  }
});

test('a sideways mesh under an exact world matrix is rejected', { skip }, () => {
  const [contract, rows, library] = fixture();
  const box = at(got(library, 'Fastener'), 0);
  const swapped = new Float64Array(box.vertices.length);
  for (let i = 0; i < swapped.length; i += 3) [swapped[i], swapped[i + 1], swapped[i + 2]] = [f64At(box.vertices, i + 2), f64At(box.vertices, i + 1), f64At(box.vertices, i)];
  library.set('Fastener', [{ vertices: swapped, faces: box.faces }]);
  const result = fidelity.validate(contract, rows, library);
  assert.equal(result.ok, false);
  assert.equal(metric(result, 'max_center_mm'), 0);
  assert.ok(metric(result, 'max_bounds_mm') > 1);
});

test('a changed shape with the same bounds is rejected after intake', { skip }, () => {
  const [contract, rows, library] = fixture();
  const box = at(got(library, 'Fastener'), 0);
  library.set('Fastener', [{ vertices: box.vertices, faces: box.faces.slice(0, -3) }]);
  const result = fidelity.validate(contract, rows, library);
  assert.equal(result.ok, false);
  assert.equal(metric(result, 'max_bounds_mm'), 0);
});

test('metadata is checked separately', { skip }, () => {
  const [contract, rows, library] = fixture();
  at(rows, 0).c[0] = 0.13;
  const result = fidelity.validate(contract, rows, library);
  assert.equal(result.ok, false);
  assert.equal(metric(result, 'max_center_mm'), 0);
  assert.equal(fidelity.validate(contract, rows, library, true, false).ok, true);
});

test('missing hardware is never ignored', { skip }, () => {
  const [contract, rows, library] = fixture('_M3x8 SHCS');
  assert.equal(fidelity.validate(contract, rows, library).ok, true);
  const report = fidelity.validate(contract, [], library);
  assert.equal(report.ok, false);
  assert.equal(at(report.failures as Dict[], 0).reason, 'missing source occurrence');
});

test('extra and duplicate occurrences', { skip }, () => {
  const [contract, rows, library] = fixture();
  assert.throws(() => fidelity.validate(contract, [...rows, ...rows], library), /duplicate source paths/);
  const extra = { ...deepCopy(at(rows, 0)), path: 'Other:1', occId: 'occ_other' };
  assert.equal(fidelity.validate(contract, [...rows, extra], library).ok, false);
});

test('a bad matrix or a changed binding fails', { skip }, () => {
  for (const alteration of ['scale', 'translation', 'nan', 'comp']) {
    const [contract, rows, library] = fixture();
    if (alteration === 'comp') at(rows, 0).comp = 'Other';
    else at(rows, 0).m[alteration === 'scale' ? 0 : 3] = alteration === 'nan' ? NaN : 2;
    assert.equal(fidelity.validate(contract, rows, library).ok, false);
  }
});

test('the mesh signature survives material splits and reindexing, not winding', { skip }, () => {
  const box = mesh(BOX_VERTICES, BOX_FACES);
  const original = fidelity.geometrySignature([box]);
  assert.equal(original, fidelity.geometrySignature([mesh(BOX_VERTICES, BOX_FACES.slice(2)), mesh(BOX_VERTICES, BOX_FACES.slice(0, 2))]));
  const reversed = [...BOX_VERTICES].reverse();
  const remapped = [...BOX_FACES].reverse().map(face => face.map(index => BOX_VERTICES.length - 1 - index));
  assert.equal(original, fidelity.geometrySignature([mesh(reversed, remapped)]));
  assert.notEqual(original, fidelity.geometrySignature([mesh(BOX_VERTICES, BOX_FACES.map(face => [...face].reverse()))]), 'winding must remain intact');
});

// The glTF keys the GLB fixture builds and the tests edit.
type GltfNode = { name: string; children?: number[]; mesh?: number; translation?: number[] };
type GltfDoc = {
  asset: { version: string }; scene: number; scenes: { nodes: number[] }[]; nodes: GltfNode[];
  meshes: Dict[]; materials: Dict[]; accessors: Dict[]; bufferViews: Dict[]; buffers: Dict[];
};

function writeGlb(target: string, document: GltfDoc, binary: Buffer): void {
  const out = { ...document, buffers: [{ byteLength: binary.length }] };
  let json = Buffer.from(JSON.stringify(out), 'utf8');
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const bin = Buffer.concat([binary, Buffer.alloc((4 - binary.length % 4) % 4)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (kind: number, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(kind, 4);
    return Buffer.concat([head, body]);
  };
  fs.writeFileSync(target, Buffer.concat([header, chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]));
}

/** test_selective_project_recovery.sample_glb: one triangle per component under a world node. */
function sampleGlb(components: string[]): [GltfDoc, Buffer] {
  const worldChildren: number[] = [];
  const document: GltfDoc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'world', children: worldChildren }], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
  const parts: Buffer[] = [];
  let length = 0;
  const add = (bytes: Buffer): number => {
    const pad = (4 - length % 4) % 4;
    if (pad) { parts.push(Buffer.alloc(pad)); length += pad; }
    const offset = length;
    parts.push(bytes);
    length += bytes.length;
    return offset;
  };
  components.forEach((component, index) => {
    const positions = Buffer.alloc(36);
    [0, 0, 0, 1 + index, 0, 0, 0, 1, 0].forEach((value, k) => positions.writeFloatLE(value, k * 4));
    const positionOffset = add(positions);
    document.bufferViews.push({ buffer: 0, byteOffset: positionOffset, byteLength: 36 });
    document.accessors.push({ bufferView: document.bufferViews.length - 1, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1 + index, 1, 0] });
    const indices = Buffer.alloc(6);
    [0, 1, 2].forEach((value, k) => indices.writeUInt16LE(value, k * 2));
    const indexOffset = add(indices);
    document.bufferViews.push({ buffer: 0, byteOffset: indexOffset, byteLength: 6 });
    document.accessors.push({ bufferView: document.bufferViews.length - 1, componentType: 5123, count: 3, type: 'SCALAR' });
    document.materials.push({ name: `materials-${component}` });
    document.meshes.push({ name: component, primitives: [{ attributes: { POSITION: document.accessors.length - 2 }, indices: document.accessors.length - 1, material: document.materials.length - 1 }] });
    document.nodes.push({ name: component, mesh: document.meshes.length - 1 });
    worldChildren.push(document.nodes.length - 1);
  });
  return [document, Buffer.concat(parts)];
}

test('the GLB reader uses bound nodes, not orphan mesh names', { skip }, () => withTemp('builder-fidelity-glb-', root => {
  const target = path.join(root, 'library.glb');
  const [doc, binary] = sampleGlb(['First', 'Second']);
  at(doc.nodes, 1).mesh = 1;
  at(doc.nodes, 0).children = [1];
  writeGlb(target, doc, binary);
  const library = fidelity.glbLibrary(target);
  assert.deepEqual([...library.keys()], ['First']);
  const vertices = at(got(library, 'First'), 0).vertices;
  assert.equal(Math.max(f64At(vertices, 0), f64At(vertices, 3), f64At(vertices, 6)), 2);
  at(doc.nodes, 1).translation = [0.1, 0, 0];
  writeGlb(target, doc, binary);
  assert.throws(() => fidelity.glbLibrary(target), /nonidentity/);
  delete at(doc.nodes, 1).translation;
  at(doc.nodes, 1).mesh = -1;
  writeGlb(target, doc, binary);
  assert.throws(() => fidelity.glbLibrary(target), /invalid meshes index/);
}));

test('the source contract is mandatory', { skip }, () => {
  const [, rows, library] = fixture();
  assert.throws(() => fidelity.validate({}, rows, library), /source contract/);
});

test('OBJ equivalence needs the same native product and frame', { skip }, () => {
  const [contract] = fixture();
  const leaf = { ...at(contract.occurrences, 0), source_path: 'First' };
  const other = { ...deepCopy(leaf), source_path: 'Second' };
  const unit = { index: 0, bbox: leaf.bbox };
  const trace: Dict[] = [];
  let [assigned, misses] = importer.assignObjUnits([unit], [leaf, other], 1.0, fidelity.BOUNDS_MM, trace);
  assert.deepEqual([...assigned], [[0, 0]]);
  assert.equal(misses.length, 0);
  assert.equal((at(trace, 0).candidates as unknown[]).length, 2);
  other.product_entry = '0:1:2';
  [assigned, misses] = importer.assignObjUnits([unit], [leaf, other], 1.0);
  assert.equal(assigned.size, 0);
  assert.equal(at(misses, 0).disposition, 'ambiguous');
});

test('intake keeps the source truth when the generated mesh is shifted', { skip }, () => withTemp('builder-fidelity-shift-', async root => {
  const original = importer.importHooks.writeStepFallbackComponent;
  importer.importHooks.writeStepFallbackComponent = (document, comp, product, target) => {
    const [vertices, record, count, material] = original(document, comp, product, target);
    const content = fs.readFileSync(target, 'utf8').split('\n');
    const lines = content.map(line => {
      if (!line.startsWith('v ')) return line;
      const coords = line.split(/\s+/);
      coords[1] = String(Number(coords[1]) + 0.02);
      return coords.join(' ');
    });
    fs.writeFileSync(target, lines.join('\n'));
    return [vertices.map((value, index) => (index % 3 === 0 ? value + 0.02 : value)), record, count, material];
  };
  try {
    await writeBoxStep(path.join(root, 'source.step'));
    await assert.rejects(importer.importStep(path.join(root, 'source.step'), path.join(root, 'candidate')), /source fidelity failed/);
  } finally {
    importer.importHooks.writeStepFallbackComponent = original;
  }
  const contract = readJson(path.join(root, 'candidate', fidelity.CONTRACT_FILE)) as WrittenContract;
  assert.deepEqual(at(contract.occurrences, 0).c.map(numberValueOf), [10, 15, 5]);
  assert.equal(fs.existsSync(path.join(root, 'candidate', 'export_meta.json')), false);
}));

/** An XCAF STEP written by the kernel: `build` adds labels to the document's shape tool. */
async function writeXcafStep(target: string, build: (oc: Oc, shapes: XCAFDoc_ShapeTool) => void): Promise<void> {
  const oc = await freshKernel();
  const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('XmlXCAF', true));
  const shapes = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
  build(oc, shapes);
  shapes.UpdateAssemblies();
  const writer = new oc.STEPCAFControl_Writer();
  writer.SetNameMode(true);
  writer.SetColorMode(true);
  assert.ok(writer.Perform(doc, '/fixture.step', new oc.Message_ProgressRange()));
  fs.writeFileSync(target, oc.FS.readFile('/fixture.step'));
}

test('native products with identical names and bounds stay distinct', { skip }, () => withTemp('builder-fidelity-names-', async root => {
  const source = path.join(root, 'same-bounds.step');
  await writeXcafStep(source, (oc, shapes) => {
    const box = new oc.BRepPrimAPI_MakeBox(20, 30, 10).Shape();
    const cut = new oc.BRepAlgoAPI_Cut(box, new oc.BRepPrimAPI_MakeBox(5, 5, 5).Shape(), new oc.Message_ProgressRange()).Shape();
    for (const shape of [box, cut]) oc.TDataStd_Name.Set(shapes.AddShape(shape, false, true), new oc.TCollection_ExtendedString('SameName', true));
  });
  const document = await sx.readDocument(source);
  const [mapping, products] = importer.leafProductsByPath(document);
  assert.equal(mapping.size, 2);
  assert.equal(products.size, 2);
  const [first, second] = [...products.values()];
  assert.deepEqual(importer.localShapeKey(document.oc, must(first, 'the first product').shape), importer.localShapeKey(document.oc, must(second, 'the second product').shape));
  assert.notEqual(must(first, 'the first product').shape_key, must(second, 'the second product').shape_key);
}));

test('a STEP and OBJ round trip keeps material and frame', { skip }, () => withTemp('builder-fidelity-obj-', async root => {
  await writeBoxStep(path.join(root, 'source.step'));
  const corners = [[0, 0, 0], [20, 0, 0], [20, 30, 0], [0, 30, 0], [0, 0, 10], [20, 0, 10], [20, 30, 10], [0, 30, 10]];
  const faces = [[1, 3, 2], [1, 4, 3], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8]];
  const obj = ['mtllib source.mtl', 'usemtl Test_Metal', ...corners.map(v => `v ${v.join(' ')}`), ...faces.map(f => `f ${f.join(' ')}`)].join('\n') + '\n';
  fs.writeFileSync(path.join(root, 'source.obj'), obj);
  fs.writeFileSync(path.join(root, 'source.mtl'), 'newmtl Test_Metal\nKd 0.2 0.3 0.4\n');
  const result = await importer.importStep(path.join(root, 'source.step'), path.join(root, 'out'), { objPath: path.join(root, 'source.obj') });
  assert.equal(result.mode, 'step+obj');
  assert.equal((result.obj_import as Dict).assigned_units, 1);
  const records = Object.values(result.product_materials as Dict) as Dict[];
  assert.deepEqual(at(records, 0).materials, ['Test Metal']);
  const trace = readJson(path.join(root, 'out', 'obj_assignment.json')) as AssignmentTrace;
  assert.equal(at(trace.assignments, 0).disposition, 'unique');
  const saved = readJson(path.join(root, 'out', fidelity.CONTRACT_FILE)) as Dict;
  const component = at(Object.values(saved.components as Dict), 0) as Dict;
  assert.deepEqual(component.appearances, [{ name: 'Test Metal', faces: 12 }]);
  fs.writeFileSync(path.join(root, 'source.obj'), obj.replace('usemtl Test_Metal', ''));
  await assert.rejects(importer.importStep(path.join(root, 'source.step'), path.join(root, 'bad'), {
    objPath: path.join(root, 'source.obj')
  }), /body 0 face 1: unbound appearance/);
}));

test('repeated product bounds keep each translation', { skip }, () => withTemp('builder-fidelity-repeat-', async root => {
  const source = path.join(root, 'repeated.step');
  await writeXcafStep(source, (oc, shapes) => {
    const product = shapes.AddShape(new oc.BRepPrimAPI_MakeBox(20, 30, 10).Shape(), false, true);
    const assembly = shapes.NewShape();
    for (const x of [0, 100, 200]) {
      const transform = new oc.gp_Trsf();
      transform.SetTranslation(new oc.gp_Vec(x, 0, 0));
      shapes.AddComponent(assembly, product, new oc.TopLoc_Location(transform));
    }
  });
  const payload = await sx.extract(source);
  const leaves = (payload.occurrences as Dict[]).filter(row => row.is_leaf);
  assert.equal(leaves.length, 3);
  const centres = leaves.map(row => (row.c as unknown[]).map(numberValueOf)).sort((a, b) => numAt(a, 0) - numAt(b, 0));
  assert.deepEqual(centres, [[10, 15, 5], [110, 15, 5], [210, 15, 5]]);
}));

test('hardware is in the identity anomaly scope', { skip }, () => {
  const [, rows] = fixture('_M3x8 SHCS');
  const report = assetIdentity.detectAnomalies(rows, {});
  assert.deepEqual((report.hard as Dict).missingGeom, ['_M3x8 SHCS']);
});

test('a component meshed from its STEP shape is allowed its tessellation deflection, and no more', { skip }, () => {
  const validateShifted = (shiftMm: number, tessellationMm?: number): Dict => {
    const [contract, rows, library] = fixture();
    library.set('Fastener', [shifted(at(got(library, 'Fastener'), 0), [shiftMm, 0, 0])]);
    const recorded: Dict = tessellationMm === undefined ? contract : { ...contract, tessellationMm: { Fastener: tessellationMm } };
    return fidelity.validate(recorded, rows, library, false);
  };
  const mismatches = (report: Dict): number => ((report.failures ?? []) as Dict[]).filter(f => f.reason === 'source geometry mismatch').length;
  // A curved extremum of a 0.05 mm tessellation can fall 0.03 mm short of the exact box.
  assert.equal(mismatches(validateShifted(0.03)), 1);
  assert.equal(mismatches(validateShifted(0.03, 0.05)), 0);
  // A real placement or shape error larger than the deflection still fails.
  assert.equal(mismatches(validateShifted(0.2, 0.05)), 1);
  // Only a recorded positive number is an allowance.
  assert.equal(fidelity.tessellationOf({ tessellationMm: { Fastener: -1 } }, 'Fastener'), 0);
  assert.equal(fidelity.tessellationOf({}, 'Fastener'), 0);
});

test('a promoted two-tone part can be packed after quantization but both face assignments still matter', () => withTemp('builder-fidelity-two-tone-', async root => {
  const { buildGeometry } = await import('../../pipeline/build_studio_assets.ts');
  const { quantizeFile, readGlb, writeGlb } = await import('../../pipeline/quantize_glb.ts');
  const { checkPartAppearances } = await import('../../pipeline/package_builder_deploy.ts');
  const dir = path.join(root, 'components'), map = { Motor: 'Motor.obj' };
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'Motor.mtl'), 'newmtl Brass\nKd 0.9 0.6 0.4\nnewmtl Steel\nKd 0.6 0.6 0.6\n');
  fs.writeFileSync(path.join(dir, map.Motor), [
    'mtllib Motor.mtl', 'o Motor', 'v 0 0 0', 'v 0.135 1 0', 'v 1 0 0', 'v 1 0.44 1',
    'usemtl Brass', 'f 1 2 3', 'usemtl Steel', 'f 2 3 4', ''
  ].join('\n'));
  const appearances = fidelity.faceAppearances(got(fidelity.objLibrary(root, map), 'Motor'));
  fs.writeFileSync(path.join(root, fidelity.CONTRACT_FILE), JSON.stringify({ components: { Motor: { appearances } } }));
  buildGeometry(map, null, { root, log: () => undefined });
  const original = path.join(root, 'shared.glb'), live = path.join(root, 'live.glb');
  fs.copyFileSync(original, live);
  assert.ok(quantizeFile(live).maxDisplacementMm > 0);
  checkPartAppearances(root, original, live);
  checkPartAppearances(root, live, live);
  const [doc, bin] = readGlb(live);
  const groups = (doc.meshes as { primitives: { material: number; attributes: Dict }[] }[]).map(mesh => at(mesh.primitives, 0));
  const nodes = (doc.nodes as Dict[]).filter(node => node.mesh !== undefined);
  const swap = () => {
    [at(nodes, 0).matrix, at(nodes, 1).matrix] = [at(nodes, 1).matrix, at(nodes, 0).matrix];
    [at(groups, 0).attributes, at(groups, 1).attributes] = [at(groups, 1).attributes, at(groups, 0).attributes];
    writeGlb(live, doc, bin);
  };
  swap();
  assert.throws(() => checkPartAppearances(root, live, live), /Motor mesh 0 faces 1-1: different faces carry/);
  swap();
  at(groups, 1).material = at(groups, 0).material;
  writeGlb(live, doc, bin);
  assert.throws(() => checkPartAppearances(root, live, live), /Motor mesh 1 faces 1-1: expected (Brass|Steel)/);
}));

test('a missing finish names the unassigned faces', () => {
  const [contract, rows, library] = fixture('Bracket');
  const groups = got(library, 'Bracket');
  Object.assign(must(contract.components['Bracket'], 'source'), { appearances: fidelity.faceAppearances(groups.map(m => ({ ...m, appearance: 'Steel' }))) });
  assert.match(JSON.stringify(fidelity.validate(contract, rows, library).failures), /Bracket mesh 0 faces 1-12: expected Steel, got no appearance/);
});

test('project aliases and PBR values apply only to project parts', () => withTemp('builder-finish-', async root => {
  const { buildGeometry } = await import('../../pipeline/build_studio_assets.ts');
  fs.mkdirSync(path.join(root, 'components'));
  fs.writeFileSync(path.join(root, 'components', 'cap.obj'), 'mtllib cap.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl Steel\nf 1 2 3\n');
  fs.writeFileSync(path.join(root, 'components', 'cap.mtl'), 'newmtl Steel\nKd 0.6 0.6 0.6\n');
  fs.writeFileSync(path.join(root, 'export_meta.json'), JSON.stringify({ product_materials: { Nut: { source: 'library', library: 'nut' } } }));
  const map = { Nut: 'cap.obj', Cap: 'cap.obj' }, options = { root, log: () => undefined };
  const materials = () => (fidelity.readGlb(path.join(root, 'shared.glb'))[0].materials as Dict[]);
  buildGeometry(map, null, options);
  const original = at(materials(), 0);
  for (const target of ['Steel', 'Red']) {
    const pbr = { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0, roughnessFactor: 1 };
    buildGeometry(map, { schema: 1, aliases: { steel: target }, materials: { [target]: { pbr } } }, options);
    const looks = materials();
    assert.equal(at(looks, 0).name, target);
    assert.notDeepEqual(at(looks, 0), original);
    assert.deepEqual(looks[1], original);
  }
  const finishes = { Steel: { pbr: { baseColorFactor: [0, 0, 1, 1], metallicFactor: 1, roughnessFactor: 0.21 } } };
  fs.writeFileSync(path.join(root, 'export_meta.json'), JSON.stringify({ product_materials: { Nut: { library: 'nut', finishes } } }));
  buildGeometry(map, { schema: 1, materials: {}, aliases: { steel: 'Red' } }, options);
  const nut = at(materials(), 1);
  assert.equal(nut.name, 'Steel');
  assert.equal((nut.pbrMetallicRoughness as Dict).roughnessFactor, 0.21);
  assert.deepEqual(((nut.pbrMetallicRoughness as Dict).baseColorFactor as unknown[]).map(numberValueOf), [0, 0, 1, 1]);
}));

for (const single of [true, false]) test(single ? 'legacy parts keep even their only finish' : 'legacy finish names use the same spelling on both sides', () => withTemp('builder-legacy-', async root => {
  const { checkPartAppearances } = await import('../../pipeline/package_builder_deploy.ts');
  const model = path.join(root, 'shared.glb'), [doc, bin] = sampleGlb(single ? ['Nut'] : ['Nut--0', 'Nut--1']);
  at(doc.materials, 0).name = 'Dark_Steel';
  if (!single) at(doc.materials, 1).name = 'White  -Satin';
  writeGlb(model, doc, bin);
  const materials = single ? ['Brass'] : ['Dark Steel', 'White - Satin'];
  fs.writeFileSync(path.join(root, 'import_meta.json'), JSON.stringify({ product_materials: { Nut: { materials } } }));
  if (single) assert.throws(() => checkPartAppearances(root, model, model), /Nut.*Brass/);
  else checkPartAppearances(root, model, model);
}));
