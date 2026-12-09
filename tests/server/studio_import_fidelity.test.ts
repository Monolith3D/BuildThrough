// Source-fidelity refusal must happen before any live-package replacement.
//
// Each case runs a real green import of a box STEP in a clean Builder root, then
// tampers with one thing and requires the promotion boundary to refuse it with
// the registry untouched and no project written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as quantizeGlb from '../../pipeline/quantize_glb.ts';
import * as fidelity from '../../pipeline/source_fidelity.ts';
import { at, got } from '../../server/checked.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { dumps, parse, toFloat } from '../../server/storage_json.ts';
import * as builderImport from '../../server/studio_import.ts';
import { CleanRoom, kernelSkip, runGreenImport, writeBoxStep } from './import_clean_room.support.ts';
import type { ImportJob } from './import_clean_room.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;
// The glTF records the axis-permutation test walks.
interface Accessor extends Dict { bufferView: number; byteOffset?: number; count: number }
interface BufferView extends Dict { byteOffset?: number; byteStride?: number }
const DATASET = 'generic-fixture';

let room: CleanRoom;
let intake: string;
let job: ImportJob;
let work: string;
let registry: Buffer;

beforeEach(async () => {
  room = new CleanRoom('builder-fidelity-promotion-');
  intake = path.join(builderImport.importConfig.INTAKE_ROOT, DATASET);
  fs.mkdirSync(intake);
  await writeBoxStep(path.join(intake, 'source.step'));
  job = await runGreenImport(DATASET);
  work = builderImport.storedPath(job.work_dir);
  registry = fs.readFileSync(path.join(room.root, 'core', 'datasets.registry.json'));
});

afterEach(async () => {
  await room.close();
});

function assertUnpromoted(): void {
  assert.deepEqual(fs.readFileSync(path.join(room.root, 'core', 'datasets.registry.json')), registry);
  assert.equal(fs.existsSync(path.join(room.root, 'variants', 'projects')), false);
}

function readJson(target: string): Dict {
  return parse(fs.readFileSync(target, 'utf8')) as Dict;
}

test('the final library and not the intermediate OBJ is checked', { skip }, () => {
  const glb = path.join(work, 'shared.glb');
  const [document, binary] = quantizeGlb.readGlb(glb);
  // A local 90-degree axis permutation preserves the center only for a
  // centered shape. This fixture also proves no OBJ-based gate can see it.
  const data = Buffer.from(binary);
  for (const accessor of document.accessors as Accessor[]) {
    if (accessor.type !== 'VEC3' || accessor.componentType !== 5126) continue;
    const view = at(document.bufferViews as BufferView[], accessor.bufferView);
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    for (let index = 0; index < accessor.count; index++) {
      const offset = start + index * (view.byteStride ?? 12);
      const [x, y, z] = [data.readFloatLE(offset), data.readFloatLE(offset + 4), data.readFloatLE(offset + 8)];
      data.writeFloatLE(z, offset);
      data.writeFloatLE(y, offset + 4);
      data.writeFloatLE(x, offset + 8);
    }
  }
  quantizeGlb.writeGlb(glb, document, data);
  const report = builderImport.runGate1Stage(work);
  assert.equal(report.ok, false);
  // Even a stale caller claiming green and refreshing output hashes cannot
  // skip the independent source-to-final check at the promotion boundary.
  got(builderImport.importInternals.jobs, job.job_id).output_hashes = builderImport.importInternals.jobOutputHashes(work);
  assert.throws(() => builderImport.promote(DATASET, job.job_id), (error: unknown) => error instanceof builderImport.ImportRefusedError && /source fidelity failed/.test(error.message));
  assertUnpromoted();
});

test('a legacy green job must be reimported', { skip }, () => {
  delete got(builderImport.importInternals.jobs, job.job_id).source_fidelity_version;
  assert.throws(() => builderImport.promote(DATASET, job.job_id), (error: unknown) => error instanceof builderImport.ImportRefusedError && /legacy import/.test(error.message));
  assertUnpromoted();
});

test('a changed input cannot be promoted', { skip }, () => {
  fs.appendFileSync(path.join(intake, 'source.step'), '\n');
  assert.throws(() => builderImport.promote(DATASET, job.job_id), (error: unknown) => error instanceof builderImport.ImportRefusedError && /CAD inputs changed/.test(error.message));
  assertUnpromoted();
});

test('a changed contract cannot redefine truth', { skip }, () => {
  const target = path.join(work, fidelity.CONTRACT_FILE);
  const contract = readJson(target);
  const centre = at(contract.occurrences as Dict[], 0).c as unknown[];
  centre[0] = toFloat(numberValueOf(centre[0]) + 1);
  fs.writeFileSync(target, dumps(contract));
  assert.throws(() => builderImport.runGate1Stage(work), (error: unknown) => error instanceof builderImport.StageFailed && /source contract/.test(error.message));
  assertUnpromoted();
});

test('a missing occurrence fails even with a matching intermediate manifest', { skip }, () => {
  const target = path.join(work, 'manifest.json');
  const manifest = readJson(target);
  (at(Object.values(manifest), 0) as Dict).parts = [];
  fs.writeFileSync(target, dumps(manifest));
  fs.writeFileSync(path.join(work, 'occurrences.json'), '[]');
  assert.equal(builderImport.runGate1Stage(work).ok, false);
  assertUnpromoted();
});

test('the copy-time hash check happens before the first replacement', { skip }, () => {
  const source = path.join(room.root, 'candidate.txt');
  const target = path.join(room.root, 'existing.txt');
  fs.writeFileSync(source, 'validated');
  fs.writeFileSync(target, 'existing project');
  const expected = fidelity.sha256(source);
  fs.writeFileSync(source, 'changed after validation');
  assert.throws(() => builderImport.importInternals.applyTransaction([[source, target]], path.join(room.root, 'transaction'), {
    expectedHashes: new Map([[source, expected]]),
  }), (error: unknown) => error instanceof builderImport.ImportRefusedError && /source changed/.test(error.message));
  assert.equal(fs.readFileSync(target, 'utf8'), 'existing project');
  assertUnpromoted();
});
