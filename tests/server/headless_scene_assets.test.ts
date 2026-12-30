import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GuideCopy } from '../../core/guide.ts';
globalThis.location = { search: '', pathname: '/builder.html' } as Location;
const { bootHeadlessBuilder } = await import('../../server/frames/headless_builder.ts');
const { syncCopies } = await import('../../core/copies.ts');
const { guideOf } = await import('../../core/guide.support.ts');
const { pages } = await import('../../core/state-guide.ts');
const { MODEL_STATE } = await import('../../core/state-model.ts');
const { headlessProject } = await import('./headless_project.support.ts');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'headless-source-assets-')), manifest = headlessProject(root);
after(() => fs.rmSync(root, { recursive: true, force: true }));
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], registration = I.map((v, i) => i === 3 ? 12 : i === 7 ? -8 : v), id = 'occ_0123456789abcdefabcd', key = `occ|occ_narr_existing_${id}`;
const asset = path.join(root, 'variants/library/tool/asset.json'), sha = 'a'.repeat(64);
fs.mkdirSync(path.dirname(asset), { recursive: true });
fs.writeFileSync(asset, JSON.stringify({ format: 'monolith-scene-asset-v1', id: 'tool', label: 'Existing tool', source: { file: 'tool.step', sha256: sha }, library: `variants/library/tool/shared.${sha}.glb`, credit: { id: 'source', name: 'Source', source: 'https://example.org/source', licence: 'MIT', licenseUrl: 'https://example.org/license' }, parts: [{ id, geomId: 'geo_0123456789abcdef', comp: 'tool', name: 'Existing body', path: 'Existing+Body', m: I, bounds: [[-1, -1, -1], [1, 1, 1]] }] }));
fs.writeFileSync(path.join(root, 'variants/projects/fixture/smart_objects.json'), JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors: { existing: { kind: 'asset', role: 'narration', asset: 'variants/library/tool/asset.json', label: 'Existing tool', registration } } }));
// The decision matrix names the borrowed body, as it names the parts.
const matrixFile = path.join(root, 'variants/projects/fixture/decision_matrix.json'), matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8')) as { rows: unknown[] };
fs.writeFileSync(matrixFile, JSON.stringify({ ...matrix, rows: [...matrix.rows, { id: 'tool', name: 'Existing tool', section: 'parts', smartObjects: ['asset|existing'], cells: { type: { FL: 'need' } } }] }));
/** A guide of one page that moves the borrowed body, and shows the copies of it. */
const boot = ({ copies = [], ...options }: { copies?: GuideCopy[]; smartObjects?: unknown } = {}) => bootHeadlessBuilder('fixture', { root, ...options,
  guide: guideOf([{ id: 'move', stage: 'Work', title: 'Move the existing body', shows: [key, ...copies.map(copy => `tmpdup|${copy.id}`)], opens: [key], moving: [key] }], { copies }) });

test('a borrowed body is there with its own seat, and never one of the parts of the project', () => {
  const builder = boot(), entry = MODEL_STATE.registry.get(key);
  assert.ok(entry);
  assert.deepEqual([entry.narrationOnly, entry.sceneAsset?.descriptor, entry.meshes.length], [true, 'existing', 1]);
  assert.deepEqual(builder.manifest, manifest);
  const [mesh] = entry.meshes;
  assert.equal(mesh?.visible, false);
  assert.deepEqual([mesh?.position.toArray(), (mesh?.userData['seat'] as { toArray(): number[] }).toArray()], [[12, -8, 0], [12, -8, 0]]);
});

test('its page plays only in the builds that have it', () => {
  const builder = boot();
  for (const config of builder.configs) { builder.applyCode(builder.codeOf(config)); assert.equal(pages().length > 0, config['type'] === 'FL'); }
});

test('a copy finds its borrowed source', () => {
  boot({ copies: [{ id: 'existing-copy', of: 0, page: 0, copies: 1, offset: [50, 0, 0] }] });
  assert.deepEqual(syncCopies(), []);
  assert.deepEqual(MODEL_STATE.registry.get('tmpdup|existing-copy')?.narrationSourceKeys, [key]);
});

test('a boot without the descriptor drops the body, a missing catalogue is an error', () => {
  boot();
  assert.ok(MODEL_STATE.registry.has(key));
  boot({ smartObjects: { format: 'monolith-smart-objects-v1', descriptors: {} } });
  assert.equal(MODEL_STATE.registry.has(key), false);
  fs.renameSync(asset, `${asset}.held`);
  try { assert.throws(() => boot(), /ENOENT/); } finally { fs.renameSync(`${asset}.held`, asset); }
});
