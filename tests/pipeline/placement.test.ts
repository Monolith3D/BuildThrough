// Project-neutral placement: the source pose and the optional rendered-mesh frame.
//
// Covered: the placement contract and the manifest writer's handling of an
// old mesh frame.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveMatrixMm } from '../../pipeline/placement.ts';
import { buildManifest } from '../../pipeline/project_manifest.ts';
import { InputError } from '../../server/errors.ts';
import { jsonEquals } from '../../server/json_value.ts';
import { at, numAt } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
// A mesh frame the tests corrupt one field at a time.
type MeshFrame = Dict & { matrixMm: number[] };
interface ManifestEntry { parts: Dict[] }

const eye = (): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function frame(matrix: number[] | null = null): MeshFrame {
  return {
    schemaVersion: 1, derivation: 'rigid-mesh-registration-v1', geometryId: 'geo_fixture',
    geometryHash: 'a'.repeat(64), referenceHash: 'b'.repeat(64),
    matrixMm: matrix === null ? eye() : [...matrix],
  };
}

function allClose(actual: number[], expected: number[]): void {
  // numpy.testing.assert_allclose defaults: rtol 1e-7, atol 0.
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => {
    const want = numAt(expected, index);
    assert.ok(Math.abs(value - want) <= 1e-7 * Math.abs(want), `${index}: ${value} != ${want}`);
  });
}

test('a legacy part is the identity frame, and composition keeps units and order', () => {
  const source = [0, -1, 0, 10, 1, 0, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1];
  const part: Dict = { m: [...source], geomId: 'geo_fixture' };
  assert.deepEqual(effectiveMatrixMm(part), [[0, -1, 0, 100], [1, 0, 0, 200], [0, 0, 1, 300], [0, 0, 0, 1]]);
  const correction = eye();
  correction[3] = 0.1;
  correction[7] = 0.2;
  correction[11] = 0.3;
  part.meshFrame = frame(correction);
  const before = structuredClone(part);
  const result = effectiveMatrixMm(part);
  allClose(result.slice(0, 3).map(row => numAt(row, 3)), [99.8, 200.1, 300.3]);
  assert.deepEqual(part, before);
});

test('an invalid frame is rejected instead of silently falling back', () => {
  const cases: [string, unknown][] = [
    ['schemaVersion', 2], ['schemaVersion', true], ['derivation', 'unknown'],
    ['geometryId', 'geo_other'], ['geometryHash', ''], ['referenceHash', 'abc'],
  ];
  for (const [field, value] of cases) {
    const part = { m: eye(), geomId: 'geo_fixture', meshFrame: frame() };
    part.meshFrame[field] = value;
    assert.throws(() => effectiveMatrixMm(part), InputError, `${field}=${String(value)}`);
  }
  for (const value of [null, [], {}]) {
    assert.throws(() => effectiveMatrixMm({ m: eye(), meshFrame: value }), InputError, JSON.stringify(value));
  }
  for (const value of [Number.NaN, -1.0, 2.0]) {
    const part = { m: eye(), geomId: 'geo_fixture', meshFrame: frame() };
    part.meshFrame.matrixMm[0] = value;
    assert.throws(() => effectiveMatrixMm(part), InputError, String(value));
  }
});

test('an import never replays an old mesh frame', () => {
  const occurrence: Dict = { path: 'Assembly:1+Part:1', comp: 'Fixture', m: eye(), c: [0, 0, 0] };
  const old = { 'demo:1': { parts: [{ ...occurrence, occId: 'occ_keep', sourcePath: occurrence.path, geomId: 'geo_fixture', meshFrame: frame() }] } };
  const identities = { Fixture: { geomHash: 'fixture' } };
  const objects = { Fixture: 'Fixture.obj' };
  let [result] = buildManifest('demo', [occurrence], identities, objects, { oldManifest: old });
  let part = at((result['demo:1'] as ManifestEntry).parts, 0);
  assert.ok(!('meshFrame' in part));
  occurrence.meshFrame = frame();
  [result] = buildManifest('demo', [occurrence], identities, objects, { oldManifest: old });
  part = at((result['demo:1'] as ManifestEntry).parts, 0);
  assert.ok(jsonEquals(part.meshFrame, frame()));
  assert.equal(part.occId, 'occ_keep');
});
