// The packager compiles the Configure scene from the final public bytes and
// accounts for it in the payload and manifest (the packaging case of the
// Configure projection suite).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { isPackedSequenceDoc, packSequenceDoc } from '../../core/sequence-pack.ts';
import { must } from '../../server/checked.ts';

// The written documents, with the fields the test reads typed.
interface Scene { sourceHashes: Record<string, unknown> }
interface Payload { bytes: unknown; assets: { path: string; bytes: number }[] }

function encoded(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value) + '\n', 'utf8');
}

function sha(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

test('the package uses final public bytes and accounts for the artifact', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-configure-package-'));
  const root = path.join(directory, 'source'), out = path.join(directory, 'bundle');
  const packagerRoot = packager.packagerConfig.ROOT, registryRoot = dsreg.registryConfig.BUILDER_ROOT;
  packager.packagerConfig.ROOT = root;
  dsreg.registryConfig.BUILDER_ROOT = root;
  try {
    const sequenceSource = encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 7,
      dataset: 'alpha', seq: { steps: [], groups: [{ id: 'atom', name: 'Műhely 中文', members: ['occ|a'] }], roleGroup: {} } });
    const manifestSource = encoded({ parts: [{ occId: 'a', path: 'Station/Row/Part' }] });
    const registry = { datasets: { alpha: {
      project: 'alpha', seq: 'alpha', base: 'variants/projects/alpha/',
      manifest: 'variants/projects/alpha/manifest.json', lib: 'variants/projects/alpha/shared.glb',
      appearances: 'variants/projects/alpha/appearances.json', derivedDir: 'variants/projects/alpha/derived/', derived: {},
      matrix: null, form: null,
    } } } as unknown as dsreg.Registry;
    const write = (relative: string, content: Uint8Array): string => {
      const target = path.join(out, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
      return target;
    };
    write('variants/_registry/datasets.json', encoded(registry));
    const sequence = write('variants/_sequence/alpha.json', sequenceSource);
    write('variants/projects/alpha/manifest.json', manifestSource);
    write('variants/projects/alpha/payload.json', Buffer.from('{}'));
    // There is no private source tree to accidentally read or mutate.
    assert.ok(!fs.existsSync(root));
    assert.deepEqual(await packager.writeConfigureScenes(out, registry), ['variants/_configure/alpha.json']);
    const scenePath = path.join(out, 'variants/_configure/alpha.json');
    const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8')) as Scene;
    assert.equal(scene.sourceHashes.sequence, sha(fs.readFileSync(sequence)));
    let problems: string[] = [];
    assert.deepEqual(await packager.verifyConfigureScenes(out, problems), { datasets: ['alpha'] });
    assert.equal(problems.length, 0);
    packager.rebuildPayloadSidecars(out, registry);
    const payload = JSON.parse(fs.readFileSync(path.join(out, 'variants/projects/alpha/payload.json'), 'utf8')) as Payload;
    const entry = must(payload.assets.find(row => row.path === 'variants/_configure/alpha.json'), 'the Configure payload asset');
    assert.equal(entry.bytes, fs.statSync(scenePath).size);
    assert.equal(payload.bytes, payload.assets.reduce((sum, row) => sum + row.bytes, 0));
    const manifestRow = must(packager.manifest(out).find(row => row.path === 'variants/_configure/alpha.json'), 'the Configure manifest row');
    assert.equal(manifestRow.sha256, sha(fs.readFileSync(scenePath)));
    const original = fs.readFileSync(sequence);
    fs.writeFileSync(sequence, original.toString('utf8').replace('"atom"', '"otam"'));
    assert.deepEqual(await packager.verifyConfigureScenes(out, problems), { datasets: [] });
    assert.ok(problems.some(problem => problem.includes('sequence dependency changed')), problems.join(' | '));
    fs.writeFileSync(sequence, original);
    fs.unlinkSync(scenePath);
    problems = [];
    assert.deepEqual(await packager.verifyConfigureScenes(out, problems), { datasets: [] });
    assert.equal(problems.length, 1);
    assert.ok(String(problems[0]).includes('invalid Configure scene'));

    const occA = 'occ|synthetic_configure_component_a_01', occB = 'occ|synthetic_configure_component_b_02';
    const rawDoc = {
      version: 1, format: 'monolith-sequence-doc-v1', _rev: 9, dataset: 'alpha',
      seq: {
        steps: [
          { key: 's1', focus: [occA, occB, occA] },
          { key: 's2', focus: [occB, occA, occB] },
          { key: 's3', focus: [occA, occB] },
        ],
        groups: [{ id: 'atom', name: 'Grüppe 中文', members: [occA] }],
        roleGroup: {},
      },
    };
    const packedDoc = packSequenceDoc(rawDoc);
    assert.equal(isPackedSequenceDoc(packedDoc), true);
    write('variants/_sequence/alpha.json', encoded(packedDoc));
    const packedBytes = fs.readFileSync(sequence);
    assert.deepEqual(await packager.writeConfigureScenes(out, registry), ['variants/_configure/alpha.json']);
    const packedScene = JSON.parse(fs.readFileSync(scenePath, 'utf8')) as Scene;
    assert.equal(packedScene.sourceHashes.sequence, sha(packedBytes), 'Configure scene hashes the packaged compressed bytes');
    problems = [];
    assert.deepEqual(await packager.verifyConfigureScenes(out, problems), { datasets: ['alpha'] });
    assert.equal(problems.length, 0);
  } finally {
    packager.packagerConfig.ROOT = packagerRoot;
    dsreg.registryConfig.BUILDER_ROOT = registryRoot;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
