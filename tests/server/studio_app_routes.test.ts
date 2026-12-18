// Configure over HTTP: Configure reads the registered mount and projects the
// project's sequence. Without a local extension
// the server answers none of the routes an extension may add.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, test } from 'node:test';
import { defaultDatasetRow, registryConfig } from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import { LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV, libraryPartNames } from '../../pipeline/standard_components.ts';
import { LIBRARY_PART_NAMES } from '../../core/dataset-schema.ts';
import * as app from '../../server/studio_app.ts';
import { closeCompilers } from '../../server/studio_configure.ts';
import { gateReady } from '../../server/studio_sequence_gate.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;
// The reply bodies the tests read below the top level.
interface ConfigureReply extends Dict { doc: Dict & { sourceHashes: Dict } }
const savedRegistry = { ...registryConfig };

before(async () => await gateReady());

afterEach(() => {
  Object.assign(registryConfig, savedRegistry);
  closeCompilers();
});

const encoded = (doc: unknown): Buffer => Buffer.from(JSON.stringify(doc), 'utf8');

test('Configure uses the registered mount', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-configure-route-')));
  try {
    const row: Dict = { ...defaultDatasetRow('alpha'), matrix: null, form: null, seq: 'alias' };
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, encoded({ schemaVersion: 3, datasets: { alpha: row } }));
    const manifestRel = row.manifest;
    if (typeof manifestRel !== 'string') throw new TypeError('the default row has no manifest path');
    const manifest = path.join(root, manifestRel);
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, '{}');
    const sequence = path.join(root, 'variants', '_sequence', 'alias.json');
    fs.mkdirSync(path.dirname(sequence), { recursive: true });
    fs.writeFileSync(sequence, encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 3,
      dataset: 'alias', seq: { steps: [{ key: 's1', title: 'Seat it', internalWorkflow: 'check the shim first' }], groups: [{ id: 'a', name: 'Curves', members: [] }], roleGroup: {} } }));
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = registry;
    const served = await serveApp({ root });
    try {
      const reply = await served.request('GET', '/load-configure?dataset=alpha');
      assert.equal(reply.status, 200, reply.body.toString());
      assert.equal(reply.headers['cache-control'], 'no-store');
      const scene = (reply.json as ConfigureReply).doc;
      assert.equal(scene.dataset, 'alpha');
      assert.equal(scene._rev, 3);
      const hash = crypto.createHash('sha256').update(fs.readFileSync(sequence)).digest('hex');
      assert.equal(scene.sourceHashes.sequence, hash);
      const guide = await served.request('GET', '/load-sequence?dataset=alias&surface=builder');
      assert.equal(guide.json.sourceHash, hash);
      const stepOf = (reply: { json: Dict }): Dict => ((reply.json.doc as Dict).seq as { steps: Dict[] }).steps[0] ?? {};
      assert.ok(!('internalWorkflow' in stepOf(guide)), 'the Builder surface answers the playback projection');
      const editor = await served.request('GET', '/load-sequence?dataset=alias');
      assert.ok(!('sourceHash' in editor.json), 'the editor document contract is unchanged');
      assert.equal(stepOf(editor).internalWorkflow, 'check the shim first', 'the editor document keeps the authoring note');
      // The freshness route answers both revisions.
      assert.deepEqual((await served.request('GET', '/source-revisions?dataset=alias')).json, { ok: true, doc: { project: null, sequence: 3 } });
      assert.equal((await served.request('GET', '/load-configure?dataset=missing')).status, 400);
    } finally {
      await served.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('without a local extension the server answers no review, channel or extension route', async () => {
  const served = await serveApp();
  try {
    for (const route of ['/review/list', '/review/batch?id=x', '/admin/unverified-batch?dataset=example', '/authoring/status?dataset=example&requestId=x', '/authoring/ready?dataset=example']) {
      assert.equal((await served.request('GET', route)).status, 404, route);
    }
    for (const route of ['/review/register', '/review/feedback', '/review/resolve', '/admin/unverified-batch', '/authoring/op', '/authoring/prepare', '/authoring/claim', '/authoring/ready', '/authoring/result']) {
      const reply = await served.request('POST', route, { body: {} });
      assert.deepEqual([reply.status, reply.json.error], [404, 'unknown endpoint'], route);
    }
    assert.equal((await served.request('GET', '/review.html')).status, 404);
    assert.equal((await served.request('GET', '/ext/manifest')).status, 404, 'no browser module is listed');
    assert.equal((await served.request('GET', '/ext/sample/module.js')).status, 404, 'no extension serves files');
  } finally {
    await served.close();
  }
});

test('a project the local registry lists is served at variants/ from its own folder', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-local-registry-route-')));
  try {
    const dir = 'variants/private/kept/';
    const row: Dict = { ...defaultDatasetRow('kept'), manifest: `${dir}projects/kept/manifest.json`, base: `${dir}projects/kept/`, lib: `${dir}projects/kept/shared.glb`,
      matrix: `${dir}projects/kept/decision_matrix.json`, appearances: `${dir}projects/kept/appearances.json`, derivedDir: `${dir}projects/kept/derived/` };
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, encoded({ schemaVersion: 3, datasets: { alpha: defaultDatasetRow('alpha') } }));
    const write = (rel: string, text: string): void => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    write(`${dir}projects/kept/manifest.json`, '{"kept":true}');
    write(`${dir}_sequence/kept.json`, encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 7, dataset: 'kept', seq: { steps: [], groups: [], roleGroup: {} } }).toString());
    write('variants/_sequence/alpha.json', encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 2, dataset: 'alpha', seq: { steps: [], groups: [], roleGroup: {} } }).toString());
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = registry;
    const served = await serveApp({ root });
    try {
      const tracked = await served.request('GET', '/variants/_registry/datasets.json');
      assert.deepEqual(Object.keys(tracked.json.datasets as Dict), ['alpha'], 'without a local registry the tracked file is served');
      fs.writeFileSync(path.join(root, 'core', 'datasets.local.json'), encoded({ schemaVersion: 3, datasets: { kept: row } }));
      const merged = await served.request('GET', '/variants/_registry/datasets.json');
      assert.equal(merged.status, 200);
      const rows = merged.json.datasets as Record<string, Dict>;
      assert.deepEqual(Object.keys(rows), ['alpha', 'kept']);
      assert.equal(rows.kept?.manifest, 'variants/projects/kept/manifest.json', 'the Builder reads it at variants/');
      assert.equal((await served.request('GET', '/variants/projects/kept/manifest.json')).body.toString(), '{"kept":true}');
      assert.equal((await served.request('GET', '/variants/_sequence/kept.json')).json._rev, 7);
      assert.equal(((await served.request('GET', '/load-sequence?dataset=kept')).json.doc as Dict)._rev, 7, 'the document routes read its folder too');
      assert.equal((await served.request('GET', '/variants/_sequence/alpha.json')).json._rev, 2, 'a tracked project is served as before');
      // Its settings entries beside the tracked settings reach the Builder by either way it asks for them.
      write('variants/_settings/builder.json', encoded({ projectAvailability: { alpha: true } }).toString());
      write('variants/_settings/builder.local.json', encoded({ projectAvailability: { kept: true, alpha: false } }).toString());
      const settings = ((await served.request('GET', '/load-settings?name=builder')).json.doc as Dict);
      assert.deepEqual(settings.projectAvailability, { alpha: true, kept: true }, 'the local entries are added and never change a tracked one');
      assert.deepEqual((await served.request('GET', '/variants/_settings/builder.json')).json, settings);
      // A review server's compiled sequences outside the data root are served from that folder, not refused.
      const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-compiled-sequences-')), kept = app.appState.sequenceDir;
      try {
        fs.writeFileSync(path.join(compiled, 'kept.json'), encoded({ version: 1, format: 'monolith-sequence-doc-v1', _rev: 9, dataset: 'kept', seq: { steps: [], groups: [], roleGroup: {} } }));
        app.appState.sequenceDir = compiled;
        const reply = await served.request('GET', '/load-sequence?dataset=kept&surface=builder');
        assert.equal(reply.status, 200, reply.body.toString());
        assert.equal((reply.json.doc as Dict)._rev, 9);
      } finally {
        app.appState.sequenceDir = kept;
        fs.rmSync(compiled, { recursive: true, force: true });
      }
    } finally {
      await served.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('builder.html lists absent optional project files and omits present or unshared ones', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-absent-files-')));
  try {
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, encoded({
      schemaVersion: 3,
      datasets: { alpha: defaultDatasetRow('alpha') },
    }));
    fs.writeFileSync(path.join(root, 'core', 'datasets.local.json'), encoded({
      schemaVersion: 3,
      datasets: { secret: defaultDatasetRow('secret') },
    }));
    const alphaDir = path.join(root, 'variants', 'projects', 'alpha');
    fs.mkdirSync(alphaDir, { recursive: true });
    fs.writeFileSync(path.join(alphaDir, 'part_names.json'), '{"version":1,"names":{}}');
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = registry;
    const parseAbsent = (html: string): string[] => {
      const match = /<script type="application\/json" id="builder-absent-files">([\s\S]*?)<\/script>/.exec(html);
      assert.ok(match && match[1], 'builder.html injects builder-absent-files');
      const doc = JSON.parse(match[1]) as { version: number; files: string[] };
      assert.equal(doc.version, 1);
      return doc.files;
    };
    const served = await serveApp({ root });
    try {
      const reply = await served.request('GET', '/builder.html');
      assert.equal(reply.status, 200);
      const absent = parseAbsent(reply.body.toString('utf8'));
      assert.ok(!absent.includes('variants/projects/alpha/part_names.json'), 'existing optional file is omitted');
      assert.ok(absent.includes('variants/projects/alpha/smart_objects.json'), 'missing optional JSON is listed');
      assert.ok(absent.includes('variants/projects/alpha/composition.json'), 'missing composition rules file is listed');
      assert.ok(absent.includes('variants/projects/alpha/thumbnail.jpg'), 'missing thumbnail is listed');
      assert.ok(absent.includes('variants/projects/alpha/primer.json'), 'missing primer is listed');
      assert.ok(absent.includes('variants/projects/alpha/payload.json'), 'missing download sidecar is listed, so boot progress never asks for it');
      assert.ok(absent.includes('variants/projects/secret/part_names.json'), 'local project missing file is listed locally');
      assert.ok(absent.includes('variants/_printers/bases.local.json'), 'missing printer bases index is listed');
    } finally {
      await served.close();
    }
    const sharedServed = await serveApp({ root, shared: [] });
    try {
      const reply = await sharedServed.request('GET', '/builder.html');
      assert.equal(reply.status, 200);
      const absent = parseAbsent(reply.body.toString('utf8'));
      assert.ok(absent.includes('variants/projects/alpha/smart_objects.json'), 'tracked project remains listed');
      assert.ok(!absent.some(entry => entry.includes('/secret/')), 'unshared local project paths are never leaked');
    } finally {
      await sharedServed.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing global look and builder settings serve clean neutral defaults', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-neutral-defaults-')));
  try {
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, encoded({ schemaVersion: 3, datasets: {} }));
    const served = await serveApp({ root });
    try {
      const lookApi = await served.request('GET', '/load-look?dataset=_global');
      assert.equal(lookApi.status, 200);
      assert.equal((lookApi.json.doc as Dict).version, 2);
      assert.deepEqual((lookApi.json.doc as Dict).mats, {});
      const lookStatic = await served.request('GET', '/variants/_look/_global.json');
      assert.equal(lookStatic.status, 200);
      assert.deepEqual(lookStatic.json.mats, {});
      const otherLook = await served.request('GET', '/load-look?dataset=missing');
      assert.equal(otherLook.status, 200);
      assert.equal(otherLook.json.doc, null);
      const settingsApi = await served.request('GET', '/load-settings?name=builder');
      assert.equal(settingsApi.status, 200);
      assert.deepEqual((settingsApi.json.doc as Dict).projectAvailability, {});
      const settingsStatic = await served.request('GET', '/variants/_settings/builder.json');
      assert.equal(settingsStatic.status, 200);
      assert.deepEqual(settingsStatic.json.projectAvailability, {});
    } finally {
      await served.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the dev server serves the shared component library names the packager ships only when the site turns them on, and lists them absent otherwise', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-library-names-')));
  const saved = process.env[STANDARD_COMPONENTS_ENV], savedSwitch = process.env[LIBRARY_PART_NAMES_ENV], library = path.join(root, 'library');
  try {
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, encoded({ schemaVersion: 3, datasets: { alpha: defaultDatasetRow('alpha') } }));
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = registry;
    process.env[STANDARD_COMPONENTS_ENV] = library;
    fs.mkdirSync(library, { recursive: true });
    fs.writeFileSync(path.join(library, 'catalogue.json'), encoded({ parts: { 'part-a': { name: 'Part A' } } }));
    const absentIn = (html: string): string[] => (JSON.parse(/id="builder-absent-files">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{"files":[]}') as { files: string[] }).files;
    for (const shared of [null, []]) {
      const served = await serveApp({ root, ...(shared ? { shared } : {}) });
      try {
        delete process.env[LIBRARY_PART_NAMES_ENV];
        assert.ok(absentIn((await served.request('GET', '/builder.html')).body.toString('utf8')).includes(LIBRARY_PART_NAMES), 'switched off, the browser is told not to ask');
        assert.equal((await served.request('GET', '/' + LIBRARY_PART_NAMES)).status, 404);
        process.env[LIBRARY_PART_NAMES_ENV] = '1';
        assert.ok(!absentIn((await served.request('GET', '/builder.html')).body.toString('utf8')).includes(LIBRARY_PART_NAMES));
        const reply = await served.request('GET', '/' + LIBRARY_PART_NAMES);
        assert.equal(reply.status, 200);
        assert.deepEqual(JSON.parse(reply.body.toString('utf8')), libraryPartNames());
      } finally {
        await served.close();
      }
    }
  } finally {
    if (saved === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = saved;
    if (savedSwitch === undefined) delete process.env[LIBRARY_PART_NAMES_ENV]; else process.env[LIBRARY_PART_NAMES_ENV] = savedSwitch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
