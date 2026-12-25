// A server other devices reach serves the Builder and its projects, nothing else of the checkout, and never writes
// (server/studio_app.ts). The project files here are synthetic, in a project folder beside a temporary data root that
// holds the site's documents and an author's note. The runtime and the files that must stay home are the checkout's own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { resolvePath } from '../../server/files.ts';
import { NO_GUIDE } from '../../server/guide_file.ts';
import * as app from '../../server/studio_app.ts';
import { reachesNetwork } from '../../scripts/serve.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';
import { writeProject } from '../project_folder.support.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '../..');
const savedProjects = projectsRoots();

afterEach(() => { configureProjects(savedProjects); });

/** A temporary data root and the project folder `alpha`. */
function syntheticRoot(): string {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-network-share-')));
  const alpha = writeProject(path.join(root, 'projects', 'alpha'), 'alpha', {
    'model/manifest.json': { alpha: true }, 'model/.env': 'TOKEN=placeholder', 'guide/sequence.json': { ...NO_GUIDE, dataset: 'alpha', rev: 2 }, 'guide/joins/graph.notes.json': { note: 'placeholder' },
  }, {}, { projectAvailability: true });
  for (const [rel, value] of [['_look/_global.json', { global: true }], ['_settings/builder.json', { projectAvailability: { gone: true } }], ['_pairs/index.json', []]] as const) {
    fs.mkdirSync(path.dirname(path.join(root, 'variants', rel)), { recursive: true });
    fs.writeFileSync(path.join(root, 'variants', rel), JSON.stringify(value));
  }
  configureProjects([alpha]);
  return root;
}

test('a network preview serves the runtime and the projects, and refuses the rest and every write', async () => {
  const root = syntheticRoot();
  const served = await serveApp({ root, shared: true });
  try {
    assert.equal(app.appState.readonly, true, 'a network preview is read-only');
    const get = async (target: string, method = 'GET'): Promise<number> => (await served.request(method, target)).status;
    for (const target of ['/', '/builder.html', '/assets/monolith-ui-contracts.css', '/variants/projects/alpha/manifest.json', '/variants/_sequence/alpha.json',
      '/variants/_look/_global.json', '/load-sequence?dataset=alpha',
      '/load-look?dataset=_global', '/load-settings']) {
      assert.equal(await get(target), 200, target);
    }
    assert.equal((await served.request('GET', '/variants/projects/alpha/manifest.json')).body.toString(), '{"alpha":true}', 'the project is read from its own folder');
    assert.deepEqual((await served.request('GET', '/')).body, (await served.request('GET', '/builder.html')).body, 'the bare address is the Builder page');
    const registry = (await served.request('GET', '/variants/_registry/datasets.json')).json.datasets as Dict;
    assert.deepEqual(Object.keys(registry), ['alpha']);
    const settings = (await served.request('GET', '/load-settings')).json.doc as Dict;
    assert.deepEqual(settings.projectAvailability, { alpha: true });
    for (const target of ['/.git/config', '/.gitignore', '/package.json', '/serve.ts', '/server/studio_app.ts', '/tests/server/http.support.ts',
      '/variants/projects/hidden/manifest.json', '/variants/_sequence/hidden.json', '/variants/projects/alpha/', '/variants/projects/alpha/.env',
      '/variants/_pairs/index.json', '/variants/_joins/alpha/graph.notes.json',
      '/variants/projects/alpha/%2e%2e/%2e%2e/%2e%2e/package.json', '/builder/%252egit/config', '/load-sequence?dataset=hidden',
      '/source-revisions?dataset=hidden', '/load-settings?name=other', '/admin/memory', '/ext/manifest']) {
      const reply = await served.request('GET', target);
      assert.deepEqual([reply.status, reply.json.error], [403, 'not shared with the network'], target);
    }
    assert.equal(await get('/package.json', 'HEAD'), 403);
    for (const [method, target] of [['POST', '/admin/reload'], ['POST', '/catalogue-snapshot'], ['PUT', '/variants/_sequence/alpha.json'], ['DELETE', '/builder.html']] as const) {
      assert.equal((await served.request(method, target, { body: {} })).status, 403, `${method} ${target}`);
    }
  } finally {
    await served.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.equal(app.appState.shared, false);
});

test('the local author on loopback still reads the files a network preview refuses', async () => {
  const root = syntheticRoot();
  const served = await serveApp({ root, readonly: true });
  try {
    assert.equal(((await served.request('GET', '/load-sequence?dataset=alpha')).json.doc as Dict).rev, 2);
    assert.equal((await served.request('GET', '/variants/_pairs/index.json')).status, 200);
  } finally {
    await served.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('only a loopback address or localhost keeps a server off the network', () => {
  for (const host of ['127.0.0.1', '127.0.0.2', '::1', 'localhost']) assert.equal(reachesNetwork(app, host), false, host);
  for (const host of ['0.0.0.0', '::', '192.168.1.20', 'builder.example']) assert.equal(reachesNetwork(app, host), true, host);
});

/** Run serve.ts until it prints its address, or until it exits. */
function serve(args: string[]): Promise<{ output: string; port: number; stop: () => void }> {
  const child = spawn(process.execPath, ['scripts/serve.ts', '--port', '0', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const open = /open {4}http:\/\/\S+:(\d+)\//.exec(output);
      if (open) resolve({ output, port: Number(open[1]), stop: () => child.kill() });
    });
    child.once('exit', () => resolve({ output, port: 0, stop: () => undefined }));
    child.once('error', reject);
  });
}

test('serve.ts on another host is a read-only network preview', { timeout: 120000 }, async () => {
  const preview = await serve(['--host', '0.0.0.0']);
  try {
    assert.match(preview.output, /mode {4}READ-ONLY network preview\n {2}share {3}the Builder and its projects\n/);
    assert.doesNotMatch(preview.output, /wifi/, 'no companion unless its port is asked for');
    const at = (target: string, init?: RequestInit): Promise<number> => fetch(`http://127.0.0.1:${preview.port}${target}`, init).then(reply => reply.status);
    assert.equal(await at('/builder.html'), 200);
    assert.equal(await at('/variants/_registry/datasets.json'), 200);
    assert.equal(await at('/package.json'), 403);
    assert.equal(await at('/admin/reload', { method: 'POST' }), 403);
  } finally {
    preview.stop();
  }
});
