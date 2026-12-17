// The global look a site serves while authoring and the one it packages come from one function: the look file
// with the site's shared material list drawn over it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { siteGlobalLook, withMaterialList } from '../../server/global_look.ts';
import { MATERIALS_ENV } from '../../server/project_files.ts';
import { resolvePath } from '../../server/files.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;
const write = (file: string, doc: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 1) + '\n');
};
const LIST = {
  about: 'extra fields are ignored',
  materials: {
    'finish-a': { name: 'Finish A', finish: { color: [0.1, 0.2, 0.3], metal: 0, rough: 0.8, opacity: 1 }, tools: { other: 'x' } },
    'finish-b': { finish: { color: [0.5, 0.5, 0.5], metal: 1, rough: 0.3 } },
  },
};
const LOOK = { version: 2, _rev: 4, exposure: 1.2, env: 0.9, light: { az: 10 }, lightV: 10, matV: 7,
  mats: { 'n:finish-b': { color: [0, 0, 0], metal: 0, rough: 1 }, 'n:kept': { color: [1, 1, 1], metal: 0, rough: 0.5 } },
  materialNames: { 'n:finish-b': 'Old name', 'n:kept': 'Kept' } };

async function withSite(action: (root: string, list: string) => Promise<void> | void, named = true): Promise<void> {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-global-look-')));
  const list = path.join(root, 'shared', 'materials.json');
  const saved = process.env[MATERIALS_ENV];
  write(list, LIST);
  write(path.join(root, 'core', 'datasets.registry.json'), { schemaVersion: 3, datasets: {} });
  if (named) process.env[MATERIALS_ENV] = list; else delete process.env[MATERIALS_ENV];
  try { await action(root, list); }
  finally {
    if (saved === undefined) delete process.env[MATERIALS_ENV]; else process.env[MATERIALS_ENV] = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('without a site material list nothing is built and the look file stays as it is', () => withSite(root => {
  assert.equal(siteGlobalLook(root, () => ({})), null);
}, false));

test('every listed material is drawn by its id over the look file, which keeps its lighting and other finishes', () => withSite(root => {
  write(path.join(root, 'variants', '_look', '_global.json'), LOOK);
  const doc = JSON.parse(JSON.stringify(siteGlobalLook(root, () => ({})))) as Dict & { mats: Dict; materialNames: Dict };
  assert.deepEqual(doc.mats['n:finish-a'], { color: [0.1, 0.2, 0.3], metal: 0, rough: 0.8, opacity: 1 });
  assert.deepEqual(doc.mats['n:finish-b'], { color: [0.5, 0.5, 0.5], metal: 1, rough: 0.3 });
  assert.deepEqual(doc.mats['n:kept'], LOOK.mats['n:kept']);
  assert.equal(doc.materialNames['n:finish-a'], 'Finish A');
  assert.equal(doc.materialNames['n:finish-b'], 'Old name', 'a list entry without a name keeps the look file name');
  assert.deepEqual(doc.light, LOOK.light);
  assert.equal(doc._rev, 4);
}));

test('a missing look file starts from the default look', () => withSite(root => {
  const doc = siteGlobalLook(root, () => ({ version: 2, mats: {}, materialNames: {} })) as Dict & { mats: Dict };
  assert.deepEqual(Object.keys(doc.mats).sort(), ['n:finish-a', 'n:finish-b']);
}));

test('a material list with a bad id or finish is refused by name', () => {
  assert.throws(() => withMaterialList({}, { materials: { 'Finish A': { finish: { color: [0, 0, 0], metal: 0, rough: 0 } } } }, 'list.json'), /list\.json: materials\["Finish A"\]: the id/);
  assert.throws(() => withMaterialList({}, { materials: { 'finish-a': { finish: { color: [0, 0], metal: 0, rough: 0 } } } }, 'list.json'), /materials\["finish-a"\]\.finish/);
  assert.throws(() => withMaterialList({}, { materials: { 'finish-a': { finish: { color: [0, 0, 0], metal: 2, rough: 0 } } } }, 'list.json'), /materials\["finish-a"\]\.finish/);
  assert.throws(() => withMaterialList({}, { other: {} }, 'list.json'), /list\.json: materials must be an object/);
});

test('the authoring server serves the same global look from its route and its file path', () => withSite(async root => {
  write(path.join(root, 'variants', '_look', '_global.json'), LOOK);
  const served = await serveApp({ root });
  try {
    const api = await served.request('GET', '/load-look?dataset=_global');
    assert.equal(api.status, 200);
    const fromApi = api.json.doc as Dict & { mats: Dict };
    assert.deepEqual(fromApi.mats['n:finish-a'], LIST.materials['finish-a'].finish);
    const file = await served.request('GET', '/variants/_look/_global.json');
    assert.equal(file.status, 200);
    assert.deepEqual(file.json, fromApi);
  } finally {
    await served.close();
  }
}));
