// Real compiler and dependency checks for the Configure projection. No mocked JS verdicts.
// (The packaging test moves with the packager, Phase 6.)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import * as projection from '../../pipeline/builder_configure_projection.ts';
import type { ConfigureSources } from '../../pipeline/builder_configure_projection.ts';
import { at } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
// The documents the tests read below the top level.
interface Scene extends Dict { groups: Dict[] }
interface SequenceSource extends Dict { seq: Dict & { steps: unknown[] } }

function encoded(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value) + '\n', 'utf8');
}

function inputs(): ConfigureSources {
  return {
    dataset: 'alpha',
    sequence: encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 7,
      dataset: 'alpha', seq: { steps: [], groups: [{ id: 'atom', name: 'Műhely 中文', members: ['occ|a'] }], roleGroup: {} } }),
    matrix: null,
    manifest: encoded({ parts: [{ occId: 'a', path: 'Station/Row/Part' }] }),
  };
}

function sha(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function replaceBytes(data: Uint8Array, from: string, to: string): Buffer {
  return Buffer.from(Buffer.from(data).toString('utf8').replace(from, to), 'utf8');
}

test('projection is deterministic, detached and byte bound', async () => {
  const source = inputs();
  const before = { ...source, sequence: Buffer.from(source.sequence), manifest: Buffer.from(source.manifest) };
  const scene = await projection.projectScene(source) as Scene;
  assert.deepEqual(await projection.projectScene(source), scene);
  assert.deepEqual(source, before);
  assert.equal(scene._rev, 7);
  assert.equal(scene.stepCount, 0);
  assert.equal(at(scene.groups, 0).name, 'Műhely 中文');
  for (const key of ['seq', 'steps', 'stageTimelines']) assert.ok(!(key in scene));
  assert.deepEqual(scene.sourceHashes, {
    sequence: sha(source.sequence), matrix: sha(Buffer.from('null')), manifest: sha(source.manifest),
  });
  await projection.verifyScene({ ...source, scene: encoded(scene) });
});

for (const dependency of ['sequence', 'matrix', 'manifest'] as const) {
  test(`same-revision replacement of the ${dependency} invalidates the scene`, async () => {
    const source = inputs();
    if (dependency === 'matrix') source.matrix = Buffer.from('{"tag":"a"}');
    const scene = encoded(await projection.projectScene(source));
    if (dependency === 'sequence') source.sequence = replaceBytes(source.sequence, '"atom"', '"otam"');
    else if (dependency === 'matrix') source.matrix = Buffer.from('{"tag":"b"}');
    else source.manifest = replaceBytes(source.manifest, '"a"', '"b"');
    await assert.rejects(projection.verifyScene({ ...source, scene }), new RegExp(dependency + ' dependency changed'));
  });
}

test('schema, identity and input failures are not scenes', async () => {
  const source = inputs();
  const scene: Dict = await projection.projectScene(source);
  for (const candidate of [{ ...scene, dataset: 'wrong' }, { ...scene, steps: [] }, { ...scene, sourceHashes: {} }]) {
    await assert.rejects(projection.verifyScene({ ...source, scene: encoded(candidate) }), /Configure (dataset mismatch|scene document)/);
  }
  await assert.rejects(projection.projectScene({ ...source, dataset: 'wrong' }), /sequence dataset mismatch/);
  for (const [key, value] of [['sequence', 'null'], ['sequence', '{'], ['matrix', '[]'], ['manifest', 'null']] as const) {
    await assert.rejects(projection.projectScene({ ...source, [key]: Buffer.from(value) }), Error);
  }
  const invalid = JSON.parse(Buffer.from(source.sequence).toString('utf8')) as SequenceSource;
  invalid.version = 2;
  invalid.format = 'monolith-sequence-doc-v2';
  invalid.seq.steps = [{ key: 'bad', stageId: 'missing' }];
  await assert.rejects(projection.projectScene({ ...source, sequence: encoded(invalid) }), /Invalid Configure source/);
});

test('a registry sequence alias keeps the dataset identity', async () => {
  const source = { ...inputs(), dataset: 'alias', sequenceDataset: 'alpha' };
  const scene: Dict = await projection.projectScene(source);
  assert.equal(scene.dataset, 'alias');
  await projection.verifyScene({ ...source, scene: encoded(scene) });
});
