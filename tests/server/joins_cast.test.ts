// How far a part goes before it meets another one (scripts/joins_reads.py, cast_solids). The fixtures need the OCCT Python.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const python = process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? process.env['JOINS_OCCT_PYTHON'];

test('two equal rings on one axis meet where their faces do, and a sliding fit stays free', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, () => {
  const r = spawnSync(python ?? 'python3', ['-I', '-B', path.join(import.meta.dirname, 'joins_cast_check.py')], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  // Every corner of a ring lies over the rim of its twin, so only the middle of the faces tells that they meet.
  assert.deepEqual(JSON.parse(r.stdout), { sameShims: 73, turnedShim: 73, sameBushes: 35, sameBoxes: 17, boxesAside: 17, shaftThroughItsRing: null, shimBesideShim: null });
});
