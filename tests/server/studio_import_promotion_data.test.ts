import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import * as builderImport from '../../pipeline/studio_import.ts';
import { StaleRevError } from '../../server/errors.ts';
import { prepareMatrixDoc } from '../../server/studio_file_transaction.ts';
import { runGreenImport } from './import_clean_room.support.ts';
import { DATASET, job, readJson, room, skip, type Dict } from './promotion.support.ts';

test('promotions and rollbacks keep the matrix revision monotonic', { skip }, async () => {
  const first = builderImport.promote(DATASET, job.job_id);
  const matrix = must(room.paths(DATASET).matrix, 'the matrix path');
  const before = readJson(matrix);
  assert.equal(before._rev, 1);
  const secondJob = await runGreenImport(DATASET, room.folder(DATASET));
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
  assert.deepEqual(room.datasets(DATASET), []);
});

test('a promotion that names no material bindings keeps the project\'s own for the materials it still has', { skip }, async () => {
  builderImport.promote(DATASET, job.job_id);
  const bindings = path.join(path.dirname(must(room.paths(DATASET).manifest, 'the manifest path')), 'material_bindings.json');
  const doc = readJson(bindings), source = Object.keys(doc.sourceMaterials as Dict);
  assert.ok(source.length, 'the import named no source material');
  fs.writeFileSync(bindings, JSON.stringify({ ...doc, bindings: { [must(source[0], 'a source material')]: 'n:steel-satin', 'n:gone-material': 'n:steel-satin' } }));
  const again = await runGreenImport(DATASET, room.folder(DATASET));
  assert.deepEqual(again.existing_material_bindings, { [must(source[0], 'a source material')]: 'n:steel-satin', 'n:gone-material': 'n:steel-satin' });
  builderImport.promote(DATASET, again.job_id);
  assert.deepEqual(readJson(bindings).bindings, { [must(source[0], 'a source material')]: 'n:steel-satin' });
});

test('a promotion makes the BOM with the project\'s own rules and leaves them as they are', { skip }, async () => {
  builderImport.promote(DATASET, job.job_id);
  const rules = path.join(path.dirname(must(room.paths(DATASET).manifest, 'the manifest path')), 'bom_rules.json');
  const authored = JSON.stringify({ categories: { default: 'Authored parts', order: ['Authored parts'], rules: [] } }, null, 1);
  fs.writeFileSync(rules, authored);
  builderImport.promote(DATASET, (await runGreenImport(DATASET, room.folder(DATASET))).job_id);
  assert.equal(fs.readFileSync(rules, 'utf8'), authored);
  const bom = readJson(path.join(must(room.paths(DATASET).derivedDir, 'the derived folder'), 'bom.json'));
  assert.match(JSON.stringify(bom), /Authored parts/, 'the promoted BOM uses the authored category');
});
