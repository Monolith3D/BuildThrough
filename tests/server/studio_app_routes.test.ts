// Configure over HTTP: Configure reads the registered mount and projects the
// project's sequence. Without a local extension
// the server answers none of the routes an extension may add.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { guideOf } from '../../core/guide.support.ts';
import { resolvePath } from '../../server/files.ts';
import { LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV, libraryPartNames } from '../../pipeline/standard_components.ts';
import { LIBRARY_PART_NAMES } from '../../core/dataset-schema.ts';
import * as app from '../../server/studio_app.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';
import { writeProject } from '../project_folder.support.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;
const savedProjects = projectsRoots();

afterEach(() => { configureProjects(savedProjects); });

const guideAt = (dataset: string, rev: number): Buffer => encoded(guideOf([{ id: 's1', stage: 'Bench', title: 'Seat it', shows: [] }], { dataset, rev }));
const encoded = (doc: unknown): Buffer => Buffer.from(JSON.stringify(doc), 'utf8');

test('the document routes answer the guide of the registered mount', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-guide-route-')));
  try {
    const alpha = writeProject(path.join(root, 'alpha'), 'alpha', { 'guide/sequence.json': guideAt('alpha', 3) }), sequence = path.join(alpha, 'guide/sequence.json');
    configureProjects([alpha]);
    const served = await serveApp({ root });
    try {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(sequence)).digest('hex');
      const reply = await served.request('GET', '/load-sequence?dataset=alpha'), guide = reply.json.doc as Dict;
      assert.equal(reply.status, 200, reply.body.toString());
      assert.equal(reply.headers['cache-control'], 'no-store');
      assert.deepEqual([guide.format, guide.rev, reply.json.sourceHash], ['buildthrough-guide-v1', 3, hash]);
      assert.deepEqual((await served.request('GET', '/variants/_sequence/alpha.json')).json, guide);
      // The freshness route answers the revision of the guide.
      assert.deepEqual((await served.request('GET', '/source-revisions?dataset=alpha')).json, { ok: true, doc: { sequence: 3 } });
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

test('a project is served at variants/ from its own folder', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-project-route-')));
  try {
    const served = await serveApp({ root });
    try {
      assert.deepEqual((await served.request('GET', '/variants/_registry/datasets.json')).json, { schemaVersion: 3, datasets: {} }, 'without a project the list is empty');
      configureProjects([writeProject(path.join(root, 'kept'), 'kept', { 'model/manifest.json': { kept: true }, 'guide/sequence.json': guideAt('kept', 7) }, {}, { projectAvailability: true })]);
      const rows = (await served.request('GET', '/variants/_registry/datasets.json')).json.datasets as Record<string, Dict>;
      assert.deepEqual([Object.keys(rows), rows.kept?.manifest], [['kept'], 'variants/projects/kept/manifest.json']);
      assert.equal((await served.request('GET', '/variants/projects/kept/manifest.json')).body.toString(), '{"kept":true}');
      assert.equal((await served.request('GET', '/variants/_sequence/kept.json')).json.rev, 7);
      assert.equal(((await served.request('GET', '/load-sequence?dataset=kept')).json.doc as Dict).rev, 7, 'the document routes read its folder too');
      const settings = ((await served.request('GET', '/load-settings?name=builder')).json.doc as Dict);
      assert.deepEqual(settings.projectAvailability, { kept: true }, 'its own settings reach the Builder');
      assert.deepEqual((await served.request('GET', '/variants/_settings/builder.json')).json, settings);
      // A review server's compiled sequences outside the data root are served from that folder, not refused.
      const compiled = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-compiled-sequences-')), kept = app.appState.sequenceDir;
      try {
        fs.writeFileSync(path.join(compiled, 'kept.json'), guideAt('kept', 9));
        app.appState.sequenceDir = compiled;
        const reply = await served.request('GET', '/load-sequence?dataset=kept');
        assert.equal(reply.status, 200, reply.body.toString());
        assert.equal((reply.json.doc as Dict).rev, 9);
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

test('builder.html lists absent optional project files and omits present ones', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-absent-files-')));
  try {
    configureProjects([writeProject(path.join(root, 'alpha'), 'alpha', { 'model/part_names.json': { version: 1, names: {} } })]);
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
      assert.ok(absent.includes('variants/projects/alpha/thumbnail.jpg'), 'missing thumbnail is listed');
      assert.ok(absent.includes('variants/projects/alpha/primer.json'), 'missing primer is listed');
      assert.ok(absent.includes('variants/projects/alpha/payload.json'), 'missing download sidecar is listed, so boot progress never asks for it');
      assert.ok(absent.includes('variants/_pairs/index.json'), 'missing pair index is listed');
    } finally {
      await served.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing global look and builder settings serve clean neutral defaults', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-neutral-defaults-')));
  try {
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
    configureProjects([writeProject(path.join(root, 'alpha'), 'alpha')]);
    process.env[STANDARD_COMPONENTS_ENV] = library;
    fs.mkdirSync(library, { recursive: true });
    fs.writeFileSync(path.join(library, 'catalogue.json'), encoded({ parts: { 'part-a': { name: 'Part A' } } }));
    const absentIn = (html: string): string[] => (JSON.parse(/id="builder-absent-files">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{"files":[]}') as { files: string[] }).files;
    for (const shared of [false, true]) {
      const served = await serveApp({ root, shared });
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
