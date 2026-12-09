// Import-time decision-tree spine checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAD_SECTION, CAD_SUBASSEMBLY, importedMatrixStructure, reconcileMatrixWithManifest, seedMatrixFromManifest } from '../../server/studio_matrix_seed.ts';
import { at, must } from '../../server/checked.ts';
import { dumps, parse } from '../../server/storage_json.ts';

type Dict = Record<string, unknown>;
// The matrix document keys these tests read. Every other field stays unknown.
interface MatrixRow extends Dict { cells: Dict; sourcePath?: string }
interface MatrixDoc extends Dict { sections: Dict[]; rows: MatrixRow[] }
interface FixturePart { occId: string; rel: string[] }
interface Fixture { 'sample:1': { parts: FixturePart[] } }

function fixture(): Fixture {
  return {
    'sample:1': {
      parts: [
        { occId: 'occ_body', rel: ['_I_Core:1', 'Main_module:1', 'body:1'] },
        { occId: 'occ_cover', rel: ['_I_Core:1', 'Main_module:1', 'cover:1'] },
        { occId: 'occ_mount', rel: ['_II_Mount:1', 'Bracket:1', 'plate:1'] },
      ],
    },
  };
}

test('a new import has an unconfigured spine', () => {
  const document = seedMatrixFromManifest(fixture()) as MatrixDoc;
  assert.deepEqual(document.axes, []);
  assert.deepEqual(document.sections.map((section) => section.label), ['Core', 'Mount']);
  assert.deepEqual(document.rows.map((row) => row.name), ['Main module', 'Bracket']);
  assert.ok(document.rows.every((row) => Object.keys(row.cells).length === 0));
  assert.deepEqual(at(document.rows, 0).occurrences, ['occ_body', 'occ_cover']);
});

test('a re-import preserves authored options and rules', () => {
  const document = seedMatrixFromManifest(fixture()) as MatrixDoc;
  document.axes = [{ id: 'choice', values: [{ code: 'a', default: true }] }];
  at(document.rows, 0).cells = { choice: { a: 'need' } };
  document.sections.unshift({ id: 'manual', label: 'Manual' });
  document.rows.unshift({ id: 'manual_row', section: 'manual', name: 'Manual row', cells: {} });
  const changed = fixture();
  changed['sample:1'].parts.push({ occId: 'occ_cap', rel: ['_II_Mount:1', 'Top_cap:1', 'cap:1'] });
  const result = reconcileMatrixWithManifest(document, changed) as MatrixDoc;
  assert.deepEqual(result.axes, document.axes);
  assert.equal(at(result.rows, 0).id, 'manual_row');
  assert.deepEqual(must(result.rows.find((row) => row.name === 'Main module'), 'Main module row').cells, { choice: { a: 'need' } });
  assert.ok(result.rows.some((row) => row.name === 'Top cap'));
});

test('a native CAD row retires a temporary geometry fallback', () => {
  const document = seedMatrixFromManifest(fixture()) as MatrixDoc;
  document.rows.unshift({
    id: 'temporary_x_beam', section: 'manual', name: 'Temporary X beam', cells: {},
    occurrences: ['occ_legacy_beam'], supersededBySourcePath: '_XI_Frames+_X-extrusion_assembly',
  });
  const changed = fixture();
  changed['sample:1'].parts.push({ occId: 'occ_native_beam', rel: ['_XI_Frames:1', '_X-extrusion_assembly:5', 'beam:1'] });
  const result = reconcileMatrixWithManifest(document, changed) as MatrixDoc;
  assert.ok(!result.rows.some((row) => row.id === 'temporary_x_beam'));
  const native = result.rows.find((row) => row.sourcePath === '_XI_Frames+_X-extrusion_assembly');
  assert.deepEqual(must(native, 'native X beam row').occurrences, ['occ_native_beam']);
});

test('reconciling keeps authored rows and ids for known CAD sections', () => {
  const part = (source: string, occurrence: string): Dict => ({ occId: occurrence, sourcePath: source, rel: source.split('+').slice(1) });
  const existing = {
    version: 1,
    axes: [{ id: 'drive' }],
    sections: [{ id: 'sec_axes', label: 'X axes', sourceType: CAD_SECTION, sourcePath: '_I_X_axes' }],
    rows: [{
      id: 'sub_kit', name: 'Kit X axis', section: 'sec_axes', sourceType: CAD_SUBASSEMBLY, sourcePath: '_I_X_axes+_9_Kit_X_axis',
      cells: { drive: { 2: 'need' } }, occurrences: ['occ_old'],
    }],
  };
  const manifest = {
    'example:1': {
      parts: [
        part('Document:1+Milled_Assemblies:1+_I_X_axes:1+_9_Kit_X_axis:1+Bolt:1', 'occ_new'),
        part('Document:1+Milled_Assemblies:1+_I_X_axes:1+_10_Kit_X_axis:1+Bolt:2', 'occ_added'),
        part('Document:1+Testing:1+Fixture:1+Bolt:3', 'occ_fixture'),
      ],
    },
  };
  const reconciled = reconcileMatrixWithManifest(existing, manifest) as MatrixDoc;
  const rows = Object.fromEntries(reconciled.rows.map((row) => [String(row.sourcePath), row]));
  assert.deepEqual(reconciled.sections.map((section) => section.sourcePath), ['_I_X_axes']);
  assert.deepEqual(Object.keys(rows).sort(), ['_I_X_axes+_10_Kit_X_axis', '_I_X_axes+_9_Kit_X_axis']);
  assert.equal(must(rows['_I_X_axes+_9_Kit_X_axis'], '_I_X_axes+_9_Kit_X_axis').id, 'sub_kit');
  assert.deepEqual(must(rows['_I_X_axes+_9_Kit_X_axis'], '_I_X_axes+_9_Kit_X_axis').cells, { drive: { 2: 'need' } });
  assert.deepEqual(must(rows['_I_X_axes+_9_Kit_X_axis'], '_I_X_axes+_9_Kit_X_axis').occurrences, ['occ_new']);
  assert.deepEqual(must(rows['_I_X_axes+_10_Kit_X_axis'], '_I_X_axes+_10_Kit_X_axis').cells, {});
  const seeded = seedMatrixFromManifest(manifest) as MatrixDoc;
  assert.deepEqual(new Set(seeded.sections.map((section) => section.sourcePath)), new Set(['Milled_Assemblies', 'Testing']));
});

test('a re-import keeps stored key order when fields are missing', () => {
  for (const [source, expected] of [
    ['{}', '{"version":1,"axes":[],"sections":[],"rows":[]}'],
    ['{"sections":[]}', '{"sections":[],"version":1,"axes":[],"rows":[]}'],
    ['{"rows":false}', '{"rows":[],"version":1,"axes":[],"sections":[]}'],
    ['{"9":null,"2":null}', '{"9":null,"2":null,"version":1,"axes":[],"sections":[],"rows":[]}'],
    ['{"__proto__":{"rows":[{"id":"ghost"}]}}', '{"version":1,"axes":[],"sections":[],"rows":[]}'],
  ] as const) {
    assert.equal(dumps(reconcileMatrixWithManifest(parse(source), {}), { separators: [',', ':'] }), expected);
  }
});

test('an own __proto__ manifest dataset keeps its section and occurrences', () => {
  const manifest = parse('{"__proto__":{"parts":[{"occId":"p","rel":["_II_Proto","Part"]}]},"v1":{"parts":[{"occId":"f","rel":["_I_Frame","Part"]}]}}');
  for (const document of [seedMatrixFromManifest(manifest), importedMatrixStructure(manifest)]) {
    const result = document as MatrixDoc;
    assert.deepEqual(result.sections.map((section) => section.label), ['Frame', 'Proto']);
    assert.deepEqual(result.rows.map((row) => row.occurrences), [['f'], ['p']]);
  }
});
