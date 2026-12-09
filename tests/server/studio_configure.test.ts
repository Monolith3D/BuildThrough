// Configure transport uses real compiler results and the mounted source bytes.
// (The HTTP route test is in studio_app_routes.test.ts.)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as projection from '../../pipeline/builder_configure_projection.ts';
import type { ConfigureSources } from '../../pipeline/builder_configure_projection.ts';
import { at, must } from '../../server/checked.ts';
import * as service from '../../server/studio_configure.ts';
import { FileNotFoundError } from '../../server/errors.ts';

type Dict = Record<string, unknown>;
/** A compiled scene, with the fields the tests read typed. */
interface Scene extends Dict { groups: Dict[]; sourceHashes: Dict }
const ROOT = path.resolve(import.meta.dirname, '..', '..');

function encoded(doc: unknown): Buffer {
  return Buffer.from(JSON.stringify(doc), 'utf8');
}

function inputs(): ConfigureSources {
  return {
    dataset: 'alpha', sequenceDataset: 'alpha', matrix: null, manifest: Buffer.from('{}'),
    sequence: encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 3,
      dataset: 'alpha', seq: { steps: [], groups: [{ id: 'a', name: 'Curves', members: [] }], roleGroup: {} } }),
  };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-configure-'));
}

function sourceFiles(root: string): service.LoadSceneOptions {
  const source = inputs();
  const write = (name: string, data: Uint8Array): string => {
    const target = path.join(root, name + '.json');
    fs.writeFileSync(target, data);
    return target;
  };
  return {
    dataset: 'alpha', sequenceDataset: 'alpha',
    sequencePath: write('sequence', source.sequence),
    matrixPath: source.matrix === null ? null : write('matrix', source.matrix),
    manifestPath: write('manifest', source.manifest),
  };
}

beforeEach(() => service.closeCompilers());
afterEach(() => {
  service.closeCompilers();
  service.setAfterProjectionHook(null);
});

test('the compiler reuses exact snapshots and matches packaging', async () => {
  const source = inputs();
  const expected = await projection.projectScene(source);
  const worker = new service.ConfigureCompiler();
  try {
    assert.deepEqual(await worker.project(source), expected);
    assert.equal(worker.lastReused, false);
    assert.deepEqual(await worker.project(source), expected);
    assert.equal(worker.lastReused, true);
    assert.equal(worker.generation, 1);
    assert.ok(worker.loadedModules().includes(path.join(ROOT, 'core', 'configure-document.js')));
    // Results returned to consumers cannot mutate the serialized cache.
    const changed = await worker.project(source) as Scene;
    at(changed.groups, 0).name = 'local mutation';
    assert.deepEqual(await worker.project(source), expected);
    for (const [name, value] of [['sequence', Buffer.concat([source.sequence, Buffer.from(' ')])], ['matrix', Buffer.from('{}')], ['manifest', Buffer.from('{"other": []}')]] as const) {
      const newer = await worker.project({ ...source, [name]: value }) as Scene;
      assert.equal(worker.lastReused, false);
      assert.equal(newer.sourceHashes[name], crypto.createHash('sha256').update(value).digest('hex'));
    }
    // No revision bump or mtime change is needed to invalidate any dependency.
    assert.deepEqual(await worker.project(source), expected);
  } finally {
    worker.close();
  }
});

test('invalid input never becomes a cached scene', async () => {
  const worker = new service.ConfigureCompiler();
  try {
    for (let round = 0; round < 2; round += 1) {
      await assert.rejects(worker.project({ ...inputs(), sequence: Buffer.from('{') }), /JSON/);
    }
    assert.equal((await worker.project(inputs()))._rev, 3);
    assert.equal(worker.lastReused, false);
  } finally {
    worker.close();
  }
});

test('scene retention is bounded and eviction recompiles', async () => {
  const worker = new service.ConfigureCompiler();
  try {
    const first = inputs();
    const expected = await worker.project(first);
    for (let revision = 4; revision < 12; revision += 1) {
      const doc = JSON.parse(first.sequence.toString()) as Dict;
      doc._rev = revision;
      await worker.project({ ...first, sequence: encoded(doc) });
    }
    assert.deepEqual(await worker.project(first), expected);
    assert.equal(worker.lastReused, false);
    assert.deepEqual(await worker.project(first), expected);
    assert.equal(worker.lastReused, true);
  } finally {
    worker.close();
  }
});

test('a changed loaded module retires cached scenes', async () => {
  const runtimeRoot = tempDir();
  const original = new service.ConfigureCompiler();
  try {
    await original.project(inputs());
    for (const file of [...original.loadedModules(), path.join(ROOT, 'package.json')]) {
      const dest = path.join(runtimeRoot, path.relative(ROOT, file));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
    }
  } finally {
    original.close();
  }
  const worker = new service.ConfigureCompiler(runtimeRoot);
  try {
    const expected = await worker.project(inputs());
    assert.ok(worker.loadedModules().every(file => file.startsWith(runtimeRoot)), 'the copy is the code under test');
    assert.deepEqual(await worker.project(inputs()), expected);
    assert.equal(worker.lastReused, true);
    const dependency = path.join(runtimeRoot, 'core', 'configure-document.js');
    fs.appendFileSync(dependency, '\n// source changed\n');
    assert.deepEqual(await worker.project(inputs()), expected);
    assert.equal(worker.staleRestarts, 1);
    assert.equal(worker.generation, 2);
    assert.equal(worker.lastReused, false);
  } finally {
    worker.close();
    fs.rmSync(runtimeRoot, { recursive: true, force: true });
  }
});

test('mounted bytes, concurrent reads and a missing sequence', async () => {
  const root = tempDir();
  try {
    const files = sourceFiles(root);
    const scenes = await Promise.all([0, 1, 2, 3].map(() => service.loadScene(files)));
    for (const scene of scenes) assert.deepEqual(scene, scenes[0]);
    assert.equal(service.sharedCompiler().generation, 1);
    assert.equal(service.sharedCompiler().lastReused, true);
    fs.writeFileSync(files.sequencePath, fs.readFileSync(files.sequencePath, 'utf8').replace('Curves', 'Smooth'));
    const updated = must(await service.loadScene(files), 'the updated scene') as Scene;
    assert.equal(updated._rev, must(scenes[0], 'the first scene')._rev);
    assert.equal(at(updated.groups, 0).name, 'Smooth');
    fs.unlinkSync(files.sequencePath);
    assert.equal(await service.loadScene(files), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an edit during compilation refuses a stale scene', async () => {
  const root = tempDir();
  try {
    const files = sourceFiles(root);
    service.setAfterProjectionHook(() => fs.writeFileSync(files.manifestPath, '{"changed": []}'));
    await assert.rejects(service.loadScene(files), (error: unknown) => error instanceof service.ConfigureSourceChanged && /manifest changed/.test(error.message));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a missing dependency cannot fall back to a cached scene', async () => {
  const root = tempDir();
  try {
    const files = sourceFiles(root);
    await service.loadScene(files);
    fs.unlinkSync(files.manifestPath);
    await assert.rejects(service.loadScene(files), FileNotFoundError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
