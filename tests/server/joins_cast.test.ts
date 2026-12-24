// How far a part goes before it meets another one (scripts/joins_reads.py, cast_solids). The fixtures need the OCCT Python.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const python = process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? process.env['JOINS_OCCT_PYTHON'];

test('equal rings meet where their faces do, a nut stays in its slot, and what slides or is pressed in leaves its seat', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, () => {
  const r = spawnSync(python ?? 'python3', ['-I', '-B', path.join(import.meta.dirname, 'joins_cast_check.py')], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  // Every corner of a ring lies over the rim of its twin, so only the middle of the faces tells that they meet.
  // A part that touches at its seat is let slide along it, but not through a face that stands across its way, however thin.
  assert.deepEqual(JSON.parse(r.stdout), {
    sameShims: 73, turnedShim: 73, sameBushes: 35, sameBoxes: 17, boxesAside: 17, shaftThroughItsRing: null, shimBesideShim: null,
    // Lips of 0.8, 1.1, 1.5, 2 and 3 mm.
    nutUnderItsLips: [0, 0, 0, 0, 0], nutDrawnIntoItsLips: [0, 0, 0, 0, 0], nutBelowItsLips: [0.3, 0.3, 0.3, 0.3, 0.3], boxAgainstABoard: 0, boxAgainstASheet: 0, setScrewAcrossItsHole: [0, 0],
    shaftInItsBore: null, pressedShafts: [null, null, null], insertInItsPocket: null, ringedScrewInItsHole: null, screwOffItsPlate: null,
  });
});
