// A server other devices reach serves the Builder and the shared projects, nothing else of the checkout, and never
// writes (server/network_share.ts). The project files here are synthetic, in a temporary data root: a tracked
// project, a locally listed one shared with --share and one that is not, a placeholder credential, the local
// settings, printer index and author notes. The runtime and the files that must stay home are the checkout's own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { defaultDatasetRow, registryConfig } from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import * as app from '../../server/studio_app.ts';
import { reachesNetwork } from '../../scripts/serve.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '../..');
const savedRegistry = { ...registryConfig };

afterEach(() => { Object.assign(registryConfig, savedRegistry); });

/** A temporary data root: alpha tracked, kept and hidden listed locally in their private folders. */
function syntheticRoot(): string {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-network-share-')));
  const write = (rel: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const local = (id: string): Dict => {
    const base = `variants/private/${id}/projects/${id}/`;
    return { ...defaultDatasetRow(id), manifest: `${base}manifest.json`, base, lib: `${base}shared.glb`, matrix: `${base}decision_matrix.json`,
      appearances: `${base}appearances.json`, derivedDir: `${base}derived/` };
  };
  const sequence = (dataset: string, rev: number): Dict => ({ version: 1, format: 'monolith-sequence-doc-v1', _rev: rev, dataset, seq: { steps: [], groups: [], roleGroup: {} } });
  write('core/datasets.registry.json', { schemaVersion: 3, datasets: { alpha: defaultDatasetRow('alpha') } });
  write('core/datasets.local.json', { schemaVersion: 3, datasets: { kept: local('kept'), hidden: local('hidden') } });
  write('variants/projects/alpha/manifest.json', '{"alpha":true}');
  write('variants/projects/alpha/.env', 'TOKEN=placeholder');
  write('variants/_sequence/alpha.json', sequence('alpha', 2));
  write('variants/_look/_global.json', '{"global":true}');
  for (const [id, rev] of [['kept', 7], ['hidden', 8]] as const) {
    write(`variants/private/${id}/projects/${id}/manifest.json`, `{"${id}":true}`);
    write(`variants/private/${id}/_sequence/${id}.json`, sequence(id, rev));
  }
  write('variants/_settings/builder.json', { projectAvailability: { alpha: true } });
  write('variants/_settings/builder.local.json', { projectAvailability: { kept: true, hidden: true } });
  write('variants/_printers/bases.local.json', '{"bases":{}}');
  write('variants/_joins/alpha/graph.notes.json', '{"note":"placeholder"}');
  registryConfig.BUILDER_ROOT = root;
  registryConfig.REGISTRY_PATH = path.join(root, 'core', 'datasets.registry.json');
  return root;
}

test('a network preview serves the runtime and the shared projects, and refuses the rest and every write', async () => {
  const root = syntheticRoot();
  const served = await serveApp({ root, shared: ['kept'] });
  try {
    assert.equal(app.appState.readonly, true, 'a network preview is read-only');
    const get = async (target: string, method = 'GET'): Promise<number> => (await served.request(method, target)).status;
    for (const target of ['/', '/builder.html', '/assets/monolith-ui-contracts.css', '/variants/projects/alpha/manifest.json', '/variants/_sequence/alpha.json',
      '/variants/projects/kept/manifest.json', '/variants/_sequence/kept.json', '/variants/_look/_global.json', '/load-sequence?dataset=kept',
      '/load-look?dataset=_global', '/load-settings']) {
      assert.equal(await get(target), 200, target);
    }
    assert.equal((await served.request('GET', '/variants/projects/kept/manifest.json')).body.toString(), '{"kept":true}', 'the shared project is read from its own folder');
    assert.deepEqual((await served.request('GET', '/')).body, (await served.request('GET', '/builder.html')).body, 'the bare address is the Builder page');
    const registry = (await served.request('GET', '/variants/_registry/datasets.json')).json.datasets as Dict;
    assert.deepEqual(Object.keys(registry), ['alpha', 'kept'], 'the registry lists the shared projects only');
    const settings = (await served.request('GET', '/load-settings')).json.doc as Dict;
    assert.deepEqual(settings.projectAvailability, { alpha: true, kept: true }, 'local settings reach it for the shared projects only');
    for (const target of ['/.git/config', '/.gitignore', '/package.json', '/serve.ts', '/server/studio_app.ts', '/tests/server/http.support.ts',
      '/core/datasets.local.json', '/variants/private/kept/projects/kept/manifest.json', '/variants/private/hidden/projects/hidden/manifest.json',
      '/variants/projects/hidden/manifest.json', '/variants/_sequence/hidden.json', '/variants/projects/alpha/', '/variants/projects/alpha/.env',
      '/variants/_settings/builder.local.json', '/variants/_printers/bases.local.json', '/variants/_joins/alpha/graph.notes.json',
      '/variants/projects/alpha/%2e%2e/%2e%2e/%2e%2e/package.json', '/builder/%252egit/config', '/load-sequence?dataset=hidden',
      '/load-configure?dataset=hidden', '/source-revisions?dataset=hidden', '/load-settings?name=builder.local', '/admin/memory', '/ext/manifest']) {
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
  assert.equal(app.appState.shared, null);
});

test('the local author on loopback still reads every project of the checkout', async () => {
  const root = syntheticRoot();
  const served = await serveApp({ root, readonly: true });
  try {
    assert.equal(((await served.request('GET', '/load-sequence?dataset=hidden')).json.doc as Dict)._rev, 8);
    assert.equal((await served.request('GET', '/variants/projects/hidden/manifest.json')).status, 200);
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
  const env = { ...process.env };
  delete env['MONOLITH_STUDIO_LOCAL_REGISTRY'];
  const child = spawn(process.execPath, ['scripts/serve.ts', '--port', '0', ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] });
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

test('serve.ts on another host is a read-only network preview, and --share names a listed dataset', { timeout: 120000 }, async () => {
  const preview = await serve(['--host', '0.0.0.0']);
  try {
    assert.match(preview.output, /mode {4}READ-ONLY network preview\n {2}share {3}the Builder and the tracked projects\n/);
    assert.doesNotMatch(preview.output, /wifi/, 'no companion unless its port is asked for');
    const at = (target: string, init?: RequestInit): Promise<number> => fetch(`http://127.0.0.1:${preview.port}${target}`, init).then(reply => reply.status);
    assert.equal(await at('/builder.html'), 200);
    assert.equal(await at('/variants/_registry/datasets.json'), 200);
    assert.equal(await at('/package.json'), 403);
    assert.equal(await at('/admin/reload', { method: 'POST' }), 403);
  } finally {
    preview.stop();
  }
  const unlisted = await serve(['--readonly', '--host', '0.0.0.0', '--share', 'not-listed']);
  assert.match(unlisted.output, /ERROR: --share not-listed: the local registry lists no such dataset/);
  assert.equal(unlisted.port, 0, 'it does not start');
});
