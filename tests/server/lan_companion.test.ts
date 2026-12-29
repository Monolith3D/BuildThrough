// Local authoring with `--lan-readonly-port`: one process, a writable loopback listener and a read-only one on every
// interface (scripts/serve.ts, server/app_host.ts). What the network may read is tests/server/network_share.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bind, host, loadApp } from '../../server/app_host.ts';
import { must } from '../../server/checked.ts';
import { WINDOWS } from '../../server/files.ts';
import { lanPreviewPort, openLanPreview } from '../../scripts/serve.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const portOf = (server: http.Server): number => (server.address() as net.AddressInfo).port;
const status = (port: number, target: string, init?: RequestInit): Promise<number> => fetch(`http://127.0.0.1:${port}${target}`, init).then(async reply => {
  await reply.arrayBuffer();
  return reply.status;
});
const POST: RequestInit = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };

async function closed(...servers: (http.Server | null)[]): Promise<void> {
  for (const server of servers) {
    server?.closeAllConnections();
    await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve());
  }
}

/** A port nothing listens on, on any interface. */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>(resolve => probe.listen(0, '0.0.0.0', () => resolve()));
  const port = portOf(probe);
  await closed(probe);
  return port;
}

test('the network listener is read-only beside a local one that writes, also after a reload', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-two-listeners-')), extension = path.join(folder, 'probe.mjs');
  // One route under a folder the network may read, so only the mode of the request refuses it.
  fs.writeFileSync(extension, `const answer = context => context.sendJson(200, { probe: true });
export function register(host) { for (const method of ['GET', 'POST']) host.addRoute(method, '/builder/probe', answer); host.addClientModule('/ext/probe/client.js'); }
`);
  const app = await loadApp();
  app.configureServerMode({ readonly: false });
  await app.startExtensions([extension]);
  const local = await bind('127.0.0.1', 0), network = await bind('0.0.0.0', 0, true);
  const check = async (when: string): Promise<void> => {
    assert.equal(await status(portOf(network), '/builder.html'), 200, when);
    for (const [target, init] of [['/builder/probe', {}], ['/builder/probe', POST], ['/package.json', {}], ['/admin/memory', {}], ['/ext/manifest', {}], ['/admin/reload', POST],
      ['/catalogue-snapshot', POST], ['/variants/_sequence/alpha.json', { method: 'PUT', body: '{}' }], ['/builder.html', { method: 'DELETE' }]] as [string, RequestInit][]) {
      assert.equal(await status(portOf(network), target, init), 403, `${when}: ${init.method ?? 'GET'} ${target} on the network`);
    }
    for (const [target, init] of [['/builder/probe', {}], ['/builder/probe', POST], ['/package.json', {}], ['/admin/memory', {}], ['/ext/manifest', {}]] as [string, RequestInit][]) {
      assert.equal(await status(portOf(local), target, init), 200, `${when}: ${init.method ?? 'GET'} ${target} for the author`);
    }
  };
  try {
    await check('first load');
    assert.equal(await status(portOf(local), '/admin/reload', POST), 200);
    assert.notEqual(host.app, app, 'a fresh app answers now');
    await check('after a reload');
  } finally {
    await closed(local, network);
    await must(host.app, 'the app').close();
    host.app = null;
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('only local authoring that asks for a port opens the network preview', () => {
  assert.equal(lanPreviewPort(8790, false), 8790);
  assert.equal(lanPreviewPort(null, false), 0, 'off unless given');
  assert.equal(lanPreviewPort(0, false), 0);
  assert.equal(lanPreviewPort(8790, true), 0, 'a read-only server and a network preview open no second one');
});

test('an occupied port is named, and what listens there is left alone', async () => {
  const app = await loadApp(), other = http.createServer((_request, response) => response.end('another service'));
  await new Promise<void>(resolve => other.listen(0, '0.0.0.0', () => resolve()));
  const taken = portOf(other), line = (port: number): string => `  wifi    companion unavailable: port :${port} is occupied by another listener\n`;
  try {
    assert.deepEqual(await openLanPreview(taken, 0), { server: null, line: line(taken) });
    assert.equal(await (await fetch(`http://127.0.0.1:${taken}/`)).text(), 'another service');
    const own = await freePort();
    assert.deepEqual(await openLanPreview(own, own), { server: null, line: line(own) }, 'the port of the local server itself, whatever its address');
  } finally {
    await closed(other);
    await app.close();
    host.app = null;
  }
});

test('serve.ts answers both ports from one process and closes both', { timeout: 170000 }, async t => {
  const port = await freePort();
  const child = spawn(process.execPath, ['scripts/serve.ts', '--port', '0', '--lan-readonly-port', String(port)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  const ended = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
  let output = '';
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (/wifi .*\n/.test(output)) resolve();
    });
    void ended.then(code => reject(new Error(`serve.ts exited ${String(code)}: ${output}`)));
  });
  assert.match(output, /mode {4}LOCAL AUTHORING/);
  assert.match(output, new RegExp(`wifi {4}read-only companion http://.+:${port}/builder\\.html`));
  const local = Number(must(/open {4}http:\/\/\S+:(\d+)\//.exec(output), 'the local address')[1]);
  assert.deepEqual([await status(local, '/admin/memory'), await status(port, '/builder.html'), await status(port, '/admin/memory')], [200, 200, 403]);
  if (process.platform === 'linux') assert.equal(fs.readFileSync(`/proc/${String(child.pid)}/task/${String(child.pid)}/children`, 'utf8').trim(), '', 'no second server process');
  child.kill();
  const code = await ended;
  // Windows ends a process without its signal handler.
  if (!WINDOWS) assert.deepEqual([code, /stopped/.test(output)], [0, true]);
  for (const gone of [local, port]) await assert.rejects(status(gone, '/builder.html'), `port ${gone} closes with the server`);
});
