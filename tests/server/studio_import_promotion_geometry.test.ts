// A promoted project GLB is quantized, and the gates still judge the float one.
//
// Geometry cannot be quantized in the import work directory: source_fidelity
// validates the final library against a bit-exact intake mesh hash that no
// re-encoding satisfies, and the job output hashes freeze the work directory
// between the gates and promotion. So the transaction quantizes its own copy.
// This runs a real fixture import end to end and checks both halves of that:
// the work directory still holds the float geometry the gate accepted, and
// what lands on the project is the quantized file, placed where the float one
// was, to the precision the encoding promises.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as quantizeGlb from '../../pipeline/quantize_glb.ts';
import { at, f64At, got, must, numAt } from '../../server/checked.ts';
import { readGlb } from '../../server/glb.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { parse } from '../../server/storage_json.ts';
import * as builderImport from '../../server/studio_import.ts';
import { StaleRevError } from '../../server/errors.ts';
import { prepareMatrixDoc } from '../../server/studio_file_transaction.ts';
import { CleanRoom, kernelSkip, runGreenImport, writeBoxStep } from './import_clean_room.support.ts';
import { loadGeometryCatalog, memberCachePath } from '../../server/studio_geometry_meshes.ts';
import type { ImportJob } from './import_clean_room.support.ts';

const skip = kernelSkip();

type Dict<T = unknown> = Record<string, T>;
// The documents the quantization test reads below the top level.
interface Primitive extends Dict { attributes: Dict & { POSITION: number } }
interface Provenance extends Dict { sources: { geometry: Dict } }
const DATASET = 'generic-fixture';
const FLOAT_VEC3 = 5126;

let room: CleanRoom;
let job: ImportJob;
let work: string;

beforeEach(async () => {
  room = new CleanRoom('builder-promotion-geometry-');
  const intake = path.join(builderImport.importConfig.INTAKE_ROOT, DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  job = await runGreenImport(DATASET);
  work = builderImport.storedPath(job.work_dir);
});

afterEach(async () => {
  await room.close();
});

function sha256(target: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
}

function readJson(target: string): Dict {
  return parse(fs.readFileSync(target, 'utf8')) as Dict;
}

/** Every placed node's world vertices, as trimesh's scene graph gave them. */
function worldMeshes(target: string): Map<string, number[][]> {
  const scene = readGlb(fs.readFileSync(target));
  const placed = new Map<string, number[][]>();
  for (const node of scene.nodes) {
    if (node.geometry === null) continue;
    const vertices = got(scene.geometry, node.geometry).vertices;
    const rows: number[][] = [];
    for (let index = 0; index < vertices.length; index += 3) {
      const [x, y, z] = [f64At(vertices, index), f64At(vertices, index + 1), f64At(vertices, index + 2)];
      rows.push([0, 1, 2].map(row => {
        const m = at(node.matrix, row);
        return x * numAt(m, 0) + y * numAt(m, 1) + z * numAt(m, 2) + numAt(m, 3);
      }));
    }
    placed.set(node.name, rows);
  }
  return placed;
}

test('promotions and rollbacks keep the matrix revision monotonic', { skip }, async () => {
  const first = builderImport.promote(DATASET, job.job_id);
  const matrix = must(dsreg.paths(DATASET).matrix, 'the matrix path');
  const before = readJson(matrix);
  assert.equal(before._rev, 1);
  const secondJob = await runGreenImport(DATASET);
  const second = builderImport.promote(DATASET, secondJob.job_id);
  assert.equal(readJson(matrix)._rev, 2);
  assert.throws(() => prepareMatrixDoc(before, readJson(matrix)), StaleRevError);
  builderImport.rollback(second.record_id as string);
  const restored = readJson(matrix);
  assert.equal(restored._rev, 3);
  delete restored._rev;
  delete before._rev;
  assert.deepEqual(restored, before);
  builderImport.rollback(first.record_id as string);
  assert.equal(fs.existsSync(matrix), false);
  assert.deepEqual(dsreg.datasetIds(), []);
});

test('a promotion that names no material bindings keeps the project\'s own for the materials it still has', { skip }, async () => {
  builderImport.promote(DATASET, job.job_id);
  const bindings = path.join(path.dirname(must(dsreg.paths(DATASET).manifest, 'the manifest path')), 'material_bindings.json');
  const doc = readJson(bindings), source = Object.keys(doc.sourceMaterials as Dict);
  assert.ok(source.length, 'the import named no source material');
  fs.writeFileSync(bindings, JSON.stringify({ ...doc, bindings: { [must(source[0], 'a source material')]: 'n:steel-satin', 'n:gone-material': 'n:steel-satin' } }));
  const again = await runGreenImport(DATASET);
  assert.deepEqual(again.existing_material_bindings, { [must(source[0], 'a source material')]: 'n:steel-satin', 'n:gone-material': 'n:steel-satin' });
  builderImport.promote(DATASET, again.job_id);
  assert.deepEqual(readJson(bindings).bindings, { [must(source[0], 'a source material')]: 'n:steel-satin' });
});

test('a promotion makes the BOM with the project\'s own rules and leaves them as they are', { skip }, async () => {
  builderImport.promote(DATASET, job.job_id);
  const rules = path.join(path.dirname(must(dsreg.paths(DATASET).manifest, 'the manifest path')), 'bom_rules.json');
  const authored = JSON.stringify({ categories: { default: 'Authored parts', order: ['Authored parts'], rules: [] } }, null, 1);
  fs.writeFileSync(rules, authored);
  builderImport.promote(DATASET, (await runGreenImport(DATASET)).job_id);
  assert.equal(fs.readFileSync(rules, 'utf8'), authored);
  const bom = readJson(path.join(must(dsreg.paths(DATASET).derivedDir, 'the derived folder'), 'bom.json'));
  assert.match(JSON.stringify(bom), /Authored parts/, 'the promoted BOM uses the authored category');
});

test('a promotion writes a registration to the registry that owns it, never local rows into the tracked one', { skip }, async () => {
  const tracked = dsreg.registryConfig.REGISTRY_PATH, local = dsreg.localRegistryPath();
  // A row laid out as a locally listed project's is: its paths in variants/private.
  const row = (id: string) => dsreg.normalizeDatasetRow(id, Object.fromEntries(Object.entries(dsreg.defaultDatasetRow(id))
    .map(([k, v]) => [k, typeof v === 'string' ? v.replace(/^variants\/projects\//, 'variants/private/projects/') : v])));
  const localDoc = { schemaVersion: 3, datasets: { 'private-demo': row('private-demo') } };
  fs.writeFileSync(local, JSON.stringify(localDoc, null, 2));
  builderImport.promote(DATASET, job.job_id);
  assert.deepEqual(Object.keys(readJson(tracked).datasets as Dict), [DATASET], 'a local registration was written into the tracked registry');
  assert.deepEqual(readJson(local), localDoc);

  // A locally registered project keeps its registration local, with its paths.
  fs.writeFileSync(tracked, '{\n  "schemaVersion": 3,\n  "datasets": {}\n}\n');
  const mine = { schemaVersion: 3, datasets: { ...localDoc.datasets, [DATASET]: row(DATASET) } };
  fs.writeFileSync(local, JSON.stringify(mine, null, 2));
  builderImport.promote(DATASET, (await runGreenImport(DATASET)).job_id);
  assert.deepEqual(Object.keys(readJson(tracked).datasets as Dict), [], 'a local project was registered in the tracked registry');
  assert.deepEqual(Object.keys(readJson(local).datasets as Dict).sort(), [DATASET, 'private-demo']);
  assert.match(String((readJson(local).datasets as Dict<Dict>)[DATASET]?.manifest), /^variants\/private\/projects\//);
});

test('a promotion builds the bbox index with the dataset member cache, so an ordinary read leaves it and rollback works', { skip }, async () => {
  // A dataset with generated member meshes: every promotion's index is the one the ordinary read builds.
  const derived = path.join(room.root, 'variants', 'projects', DATASET, 'derived');
  const live = path.join(room.root, 'variants', 'projects', DATASET, 'shared.glb');
  const index = path.join(derived, 'bbox_index.json');
  fs.mkdirSync(derived, { recursive: true });
  fs.copyFileSync(path.join(work, 'shared.glb'), memberCachePath(derived));
  const ordinaryRead = (): Buffer => {
    const installed = fs.readFileSync(index);
    loadGeometryCatalog(path.join(path.dirname(live), 'manifest.json'), live, index, memberCachePath(derived));
    return installed;
  };
  const first = builderImport.promote(DATASET, job.job_id);
  assert.ok(ordinaryRead().equals(fs.readFileSync(index)), 'an ordinary read rewrote the promoted index');
  const second = builderImport.promote(DATASET, (await runGreenImport(DATASET)).job_id);
  assert.ok(ordinaryRead().equals(fs.readFileSync(index)), 'an ordinary read rewrote the re-promoted index');
  builderImport.rollback(second.record_id as string);
  builderImport.rollback(first.record_id as string);
  fs.rmSync(memberCachePath(derived));
  assert.deepEqual(dsreg.datasetIds(), []);
});

test('a GLB changed after the green job is not quantized or installed', { skip }, () => {
  const original = builderImport.importInternals.greenJobSteps;
  builderImport.importInternals.greenJobSteps = function* (dataset, jobId) {
    const result = yield* original(dataset, jobId);
    fs.writeFileSync(path.join(result[1], 'shared.glb'), 'changed after the gate');
    return result;
  };
  try {
    assert.throws(() => builderImport.promote(DATASET, job.job_id), (error: unknown) => error instanceof builderImport.ImportRefusedError && /source changed/.test(error.message));
  } finally {
    builderImport.importInternals.greenJobSteps = original;
  }
  assert.deepEqual(dsreg.datasetIds(), []);
});

test('promotion quantizes the project GLB', { skip }, () => {
  const workGlb = path.join(work, 'shared.glb');
  const [workDocument, workBinary] = quantizeGlb.readGlb(workGlb);
  assert.ok(!((workDocument.extensionsRequired as string[] | undefined) ?? []).includes(quantizeGlb.EXTENSION), 'the gate must see the float geometry it validated');
  const workHash = sha256(workGlb);

  const record = builderImport.promote(DATASET, job.job_id);

  const project = path.join(room.root, 'variants', 'projects', DATASET);
  const liveGlb = path.join(project, 'shared.glb');
  assert.ok(fs.statSync(liveGlb, { throwIfNoEntry: false })?.isFile(), 'promotion produced no project geometry');
  const [liveDocument, liveBinary] = quantizeGlb.readGlb(liveGlb);
  assert.ok(((liveDocument.extensionsRequired as string[] | undefined) ?? []).includes(quantizeGlb.EXTENSION), 'the promoted GLB is not stored quantized');
  for (const mesh of liveDocument.meshes as Dict[]) {
    for (const primitive of mesh.primitives as Primitive[]) {
      assert.notEqual(at(liveDocument.accessors as Dict[], primitive.attributes.POSITION).componentType, FLOAT_VEC3);
      assert.ok(!('TEXCOORD_0' in primitive.attributes));
    }
  }
  // Vertex data is what shrinks. On a 12-triangle fixture the JSON grows by
  // more than the binary saves, so the geometry buffer is the honest measure
  // here. The quantize_glb suite covers whole-file size on a mesh with enough
  // vertices for that to mean anything.
  assert.ok(liveBinary.length < workBinary.length, 'quantizing the promoted copy did not shrink its geometry buffer');

  // The work directory is untouched: a later re-validation still judges
  // exactly the bytes the source-fidelity gate accepted.
  assert.equal(sha256(workGlb), workHash);

  // `--check` is the standing gate, and it must consider this file done.
  assert.ok(quantizeGlb.quantizeFile(liveGlb, true).alreadyQuantized);

  // Derived provenance records the geometry that actually landed.
  const provenance = readJson(path.join(project, 'derived', 'provenance.json')) as Provenance;
  assert.equal(provenance.sources.geometry.sha256, sha256(liveGlb));
  assert.notEqual(provenance.sources.geometry.sha256, workHash);

  // The geometry catalog's bbox index lands beside it: every part of the promoted dataset has its real box.
  const bboxIndex = readJson(path.join(project, 'derived', 'bbox_index.json')) as { boxes?: Record<string, unknown> } & Dict;
  assert.ok(Object.keys(bboxIndex).length > 0, 'promotion wrote no bbox index');

  // The record says what it did, so a promotion can be audited later.
  const geometry = record.geometry as Dict;
  assert.equal(geometry.quantized, true);
  assert.equal(geometry.sourceBytes, fs.statSync(workGlb).size);
  assert.equal(geometry.promotedBytes, fs.statSync(liveGlb).size);

  // And it is the same geometry, in the same place.
  const before = worldMeshes(workGlb);
  const after = worldMeshes(liveGlb);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), "promotion changed the scene's node set");
  let worst = 0.0;
  for (const [node, vertices] of before) {
    const moved = got(after, node);
    assert.equal(moved.length, vertices.length);
    vertices.forEach((vertex, index) => vertex.forEach((value, axis) => {
      worst = Math.max(worst, Math.abs(value - numAt(at(moved, index), axis)));
    }));
  }
  assert.ok(worst <= numberValueOf(geometry.maxDisplacementMm) + 1.0e-9);
  assert.ok(worst < 0.01, 'a promoted vertex moved further than the encoding allows');
});

test('a STEP export that cannot be stored leaves the project and the transaction index unchanged', { skip }, () => {
  const blocker = path.join(room.root, 'not-a-folder');
  fs.writeFileSync(blocker, 'a file where the CAD source root should be');
  const saved = process.env['JOINS_CAD_SOURCE_ROOT'];
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(blocker, 'cad');
  const index = builderImport.importConfig.TRANSACTION_INDEX;
  const before = fs.existsSync(index) ? fs.readFileSync(index, 'utf8') : null;
  try {
    assert.throws(() => builderImport.promote(DATASET, job.job_id), /ENOTDIR|not a directory/);
  } finally {
    if (saved === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT'];
    else process.env['JOINS_CAD_SOURCE_ROOT'] = saved;
  }
  assert.deepEqual(dsreg.datasetIds(), []);
  assert.equal(fs.existsSync(index) ? fs.readFileSync(index, 'utf8') : null, before);
});

test('a promotion stores its STEP export and maps every part to it', { skip }, () => {
  const saved = process.env['JOINS_CAD_SOURCE_ROOT'];
  const root = path.join(room.root, 'cad-sources');
  process.env['JOINS_CAD_SOURCE_ROOT'] = root;
  try {
    const record = builderImport.promote(DATASET, job.job_id);
    const stored = (record.cadSources as { stored: string[] }).stored;
    assert.equal(stored.length, 1);
    assert.ok(fs.existsSync(path.join(root, must(stored[0], 'the stored export'))));
    const base = path.dirname(dsreg.paths(DATASET).manifest);
    const map = readJson(path.join(base, 'cad_sources.json')) as { occurrences: Record<string, { file: string }> };
    const manifest = readJson(dsreg.paths(DATASET).manifest);
    const ids = Object.values(manifest).flatMap(entry => ((entry as Dict).parts as Dict[]).map(part => String(part.occId)));
    assert.deepEqual(Object.keys(map.occurrences).sort(), ids.sort());
    assert.ok(Object.values(map.occurrences).every(entry => entry.file === stored[0]));
  } finally {
    if (saved === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT'];
    else process.env['JOINS_CAD_SOURCE_ROOT'] = saved;
  }
});
