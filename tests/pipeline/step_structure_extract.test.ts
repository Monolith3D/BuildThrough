// Deterministic STEP structure extraction with generated geometry.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { freshKernel } from '../../pipeline/step_kernel.ts';
import * as structure from '../../pipeline/step_structure_extract.ts';
import { numberValueOf } from '../../server/json_value.ts';
import { dumps } from '../../server/storage_json.ts';
import { kernelSkip, writeBoxStep } from './step_kernel.support.ts';

const skip = kernelSkip();

type Dict = Record<string, unknown>;

test('an empty shape has no bounds', { skip }, async () => {
  const oc = await freshKernel();
  assert.equal(structure.bbox(oc, new oc.TopoDS_Shape(), [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]), null);
});

test('extraction is deterministic and well formed', { skip }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-step-structure-'));
  try {
    const source = path.join(temp, 'sample.step');
    await writeBoxStep(source);
    const first = await structure.extract(source);
    const second = await structure.extract(source);
    assert.equal(dumps(first, { sortKeys: true }), dumps(second, { sortKeys: true }));
    assert.deepEqual(structure.validatePayload(first), []);
    const occurrences = first.occurrences as Dict[];
    const leaves = occurrences.filter(row => row.is_leaf === true);
    assert.ok(leaves.length);
    assert.equal(new Set(occurrences.map(row => row.path)).size, occurrences.length);
    for (const row of occurrences) {
      const matrix = (row.m as unknown[]).map(numberValueOf);
      assert.deepEqual(matrix.slice(12), [0, 0, 0, 1]);
      assert.ok(matrix.every(Number.isFinite));
    }
    for (const row of leaves) {
      assert.ok((row.c as unknown[]).map(numberValueOf).every(Number.isFinite));
      assert.ok((row.bbox as unknown[][]).flat().map(numberValueOf).every(Number.isFinite));
    }
    assert.equal(first.doc, 'sample');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('STEP strings decode like the OpenCascade reader', { skip }, async () => {
  const { decodeStepString } = await import('../../pipeline/step_text.ts');
  assert.equal(decodeStepString("It''s"), "It's");
  assert.equal(decodeStepString('a\\X2\\00E9\\X0\\b'), 'aéb');
  assert.equal(decodeStepString('\\X\\E9'), 'é');
  assert.equal(decodeStepString('line\r\nbreak'), 'linebreak');
});
