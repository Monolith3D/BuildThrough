// Import records stay portable and materials are discovered at the review
// boundary. The fidelity and promotion suites run a full green import in their
// own files (studio_import_fidelity.test.ts, studio_import_promotion_data.test.ts,
// and studio_import_promotion_geometry.test.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { got } from '../../server/checked.ts';
import { resolvePath } from '../../server/files.ts';
import { dumps, plain } from '../../server/storage_json.ts';
import { discoverImportMaterials, importConfig, rel, storedPath } from '../../pipeline/studio_import.ts';

const savedImport = { ...importConfig };

afterEach(() => {
  Object.assign(importConfig, savedImport);
});

function withTemp(prefix: string, action: (root: string) => void): void {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('absolute import sources stay outside the checkout', () => withTemp('builder-import-paths-', root => {
  importConfig.BUILDER_DIR = path.join(root, 'checkout');
  for (const name of ['source.step', 'source.obj', 'appearances.json']) {
    const source = path.join(root, name);
    fs.writeFileSync(source, name);
    assert.equal(storedPath(source), source);
    assert.equal(storedPath(rel(source)), source);
    assert.equal(fs.readFileSync(storedPath(source), 'utf8'), name);
  }
}));

test('relative import sources resolve from the checkout', () => withTemp('builder-import-relative-', root => {
  importConfig.BUILDER_DIR = path.join(root, 'checkout');
  assert.equal(storedPath('sources/source.step'), path.join(importConfig.BUILDER_DIR, 'sources', 'source.step'));
}));

test('import records remain portable after local state leaves the repository', () => withTemp('builder-import-state-', root => {
  const builder = path.join(root, 'Studio');
  const intake = path.join(root, 'private', 'intake');
  const transactions = path.join(root, 'private', 'transactions');
  fs.mkdirSync(builder);
  fs.mkdirSync(intake, { recursive: true });
  fs.mkdirSync(transactions, { recursive: true });
  Object.assign(importConfig, { BUILDER_DIR: builder, INTAKE_ROOT: intake, TRANSACTION_ROOT: transactions });
  const work = path.join(intake, 'example', '.out', 'job');
  const backup = path.join(transactions, 'promote', 'backups', 'part.json');
  assert.equal(rel(work), 'state:intake/example/.out/job');
  assert.equal(rel(backup), 'state:transactions/promote/backups/part.json');
  assert.equal(storedPath('state:intake/example/.out/job'), work);
  assert.equal(storedPath('state:transactions/promote/backups/part.json'), backup);
  assert.equal(storedPath('pipeline/_intake/example/.out/job'), work);
  assert.equal(storedPath('variants/.transactions/promote/backups/part.json'), backup);
  importConfig.INTAKE_ROOT = path.join(builder, 'pipeline', '_intake');
  importConfig.TRANSACTION_ROOT = path.join(builder, 'variants', '.transactions');
  assert.equal(rel(path.join(importConfig.INTAKE_ROOT, 'example', 'source.step')), 'pipeline/_intake/example/source.step');
}));

test('material discovery reports every imported material with its PBR defaults and uses', () => withTemp('builder-import-materials-', work => {
  fs.writeFileSync(path.join(work, 'appearances.json'), dumps({
    schema: 1,
    materials: {
      'Aluminum - Satin': { pbr: { baseColorFactor: [0.4, 0.5, 0.6, 1], metallicFactor: 1, roughnessFactor: 0.25 }, assignments: { body: 3, face: 12 } },
      'ABS (Black)': { pbr: { baseColorFactor: [0.02, 0.02, 0.02, 1], metallicFactor: 0, roughnessFactor: 0.55 }, assignments: { body: 2 } },
    },
    aliases: {},
  }));
  const byId = new Map(discoverImportMaterials(work).map(row => [row.sourceId as string, row]));
  assert.deepEqual(new Set(byId.keys()), new Set(['n:aluminum-satin', 'n:abs-black']));
  assert.equal(plain((got(byId, 'n:aluminum-satin').values as Record<string, unknown>).rough), 0.25);
  assert.equal(plain(got(byId, 'n:aluminum-satin').uses), 15);
}));
