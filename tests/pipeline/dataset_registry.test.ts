// The rows of the project list: the Builder's reader and the packager judge them by one schema (core/dataset-schema.ts).
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as registry from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import { projectRow } from '../project_folder.support.ts';

type Dict = Record<string, unknown>;

test('a row is taken or refused, and told why', () => {
  const base = 'variants/projects/sample/';
  const check = (fields: Dict) => registry.validateRegistry({ schemaVersion: 3, datasets: { sample: projectRow('sample', { form: 'variants/_forms/sample.json', ...fields }) } });
  const valid: Dict[] = [
    {},
    { generated: 'frame' },
    { repo: 'example/project', repoLicense: 'MIT', description: 'One line.' },
    { partNames: false, stepAdapter: 'part-library', geometry: 'part-library' },
    { libParts: [base + 'shared.b.glb'], modelChunks: { [base + 'preview.glb']: [base + 'preview.a.glb', base + 'preview.b.glb'] } },
    { modelChunks: { [base + 'hardware.glb']: [base + 'hardware.a.glb'] } },
    { modelChunks: { [`variants/library/sample-asset/shared.${'0'.repeat(64)}.glb`]: [`variants/library/sample-asset/shared.${'1'.repeat(64)}.glb`] } },
    { sceneLibraries: [`variants/library/sample-asset/shared.${'0'.repeat(64)}.glb`] },
  ];
  for (const fields of valid) assert.equal(check(fields), true, JSON.stringify(fields));
  const invalid: [Dict, RegExp][] = [
    [{ seats: base + 'seats.json' }, /unknown fields: seats/],
    [{ compose: {} }, /unknown fields: compose/],
    [{ printer: {} }, /unknown fields: printer/],
    [{ obsolete: true }, /unknown fields: obsolete/],
    [{ base: 'variants/projects/other/' }, /base must be variants\/projects\/sample\//],
    [{ lib: 'variants/projects/other/shared.glb' }, /mesh library must be project-local/],
    [{ matrix: 'variants/projects/other/decision_matrix.json' }, /decision tree must be project-local/],
    [{ libParts: ['variants/projects/other/shared.b.glb'] }, /mesh library parts must be project-local/],
    [{ modelChunks: { [base + 'preview.glb']: [] } }, /a model and its addressed files/],
    [{ modelChunks: { [`variants/library/sample-asset/shared.${'0'.repeat(64)}.glb`]: [`variants/library/other-asset/shared.${'1'.repeat(64)}.glb`] } }, /a model and its addressed files/],
    [{ sceneLibraries: ['variants/library/sample-asset/shared.glb'] }, /sceneLibraries must name content-addressed/],
    [{ partNames: 'false' }, /partNames must be boolean/],
    [{ label: ' ' }, /missing label/],
    [{ form: '../outside.json' }, /invalid path field form/],
    [{ manifest: 99 }, /invalid path field manifest/],
    [{ project: 'sample' }, /unknown fields: project/],
    [{ generated: 'Not an id' }, /generated must be a generator id/],
    [{ repo: 'no-slash' }, /repo must be owner\/name/],
    [{ repoLicense: 'two\nlines' }, /repoLicense must be one short line/],
    [{ description: 'x'.repeat(201) }, /description longer than 200/],
    [{ derived: { bom: 'yes' } }, /derived.bom must be boolean/],
  ];
  for (const [fields, reason] of invalid) assert.throws(() => check(fields), reason, JSON.stringify(fields));
});

test('dataset registry helpers resolve ids, derived maps, file kinds and report paths', () => {
  assert.equal(registry.safeDatasetId(' Demo-One '), 'demo-one');
  for (const bad of ['', '   ', '-lead', 'bad_id', null]) {
    assert.throws(() => registry.safeDatasetId(bad), err => err instanceof registry.DatasetRegistryError && /dataset id must match/.test(err.message));
  }
  for (const [label, name] of [[null, 'Alpha Two'], ['   ', 'Alpha Two'], ['  Custom Name  ', 'Custom Name']] as const) assert.equal(registry.defaultRegistry('alpha-two', label).label, name);

  assert.throws(() => registry.normalizeDerived(null), /derived must be an object/);
  assert.throws(() => registry.normalizeDerived({ z: true, a: false }), /unknown derived keys: a, z/);
  assert.deepEqual(registry.normalizeDerived({ bom: true }), { bom: true, provenance: false });

  assert.throws(() => registry.validateRegistry(null), /registry root must be an object/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 2, datasets: {} }), /schemaVersion must be 3/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 3, datasets: [] }), /datasets must be an object/);
  assert.throws(() => registry.validateRegistry({ schemaVersion: 3, datasets: { Sample: projectRow('sample') } }), /invalid dataset id: Sample/);

  const listed = (more: Dict = {}) => ({ schemaVersion: 3, datasets: { sample: projectRow('sample', more) } }) as unknown as registry.Registry, own = listed();
  assert.deepEqual(registry.datasetIds(own), ['sample']);
  assert.equal(registry.resolveDatasetId('SAMPLE', own), 'sample');
  assert.throws(() => registry.resolveDatasetId('missing', own), /unknown dataset: missing/);

  const p = registry.paths('sample', own);
  assert.throws(() => p.derivedFile('ghost'), /sample: unknown derived artifact ghost/);
  assert.deepEqual((['manifest', 'meshLibrary', 'appearances', 'decisionTree', 'form', 'bom', 'materialBindings', 'sequence'] as const).map(kind => registry.datasetFile(p, kind)),
    [p.manifest, p.glb, p.appearances, p.matrix, null, p.derivedFile('bom'), path.join(p.root, 'material_bindings.json'), null]);
  assert.equal(registry.datasetFile(registry.paths('sample', listed({ derived: { bom: false } })), 'bom'), null);

  assert.equal(registry.pathForReport(path.join(registry.registryConfig.BUILDER_ROOT, 'core', 'datasets.ts')), 'core/datasets.ts');
  const outside = path.resolve(os.tmpdir(), 'outside-report-target.json');
  assert.equal(registry.pathForReport(outside), resolvePath(outside).split(path.sep).join('/'));
});

test('link names share one namespace with former names and project ids', () => {
  const a1 = projectRow('a1', { slug: 'desk', previousSlugs: ['table'] }), check = (other: Dict) => registry.validateRegistry({ schemaVersion: 3, datasets: { a1, b2: projectRow('b2', other) } });
  assert.equal(check({}), true);
  for (const slug of ['desk', 'table', 'a1']) assert.throws(() => check({ slug }), /link.*a1.*b2/);
  assert.throws(() => check({ previousSlugs: ['desk'] }), /link.*a1.*b2/);
  for (const fields of [{ slug: '' }, { slug: 'a+b' }, { previousSlugs: 'desk' }, { previousSlugs: ['a/b'] }]) assert.throws(() => check(fields), /slug/i);
});
