// The authoring server keeps the read-only Wi-Fi companion alive when it is asked
// for one: 8785 loopback writable + the given port on every interface, read-only.
// The companion plan is a pure decision so it can be pinned without binding sockets.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { at, must } from '../../server/checked.ts';
import { lanCompanionPlan } from '../../server/studio_app.ts';
import net from 'node:net';
import http from 'node:http';
import { bind, host, loadApp } from '../../server/app_host.ts';
import { LanCompanionKeeper, lanPortInUse, serveHooks, lanCompanionAvailable } from '../../scripts/serve.ts';

const saved = { ...serveHooks };

afterEach(() => { Object.assign(serveHooks, saved); });

const local = { readonly: false, lanPort: 8790 };

test('ordinary local authoring starts no network listener', () => {
  assert.equal(lanCompanionPlan({ ...local, lanPort: null }), null);
});

test('an asked-for port starts the read-only companion, sharing what the author shares, and zero disables', () => {
  const plan = must(lanCompanionPlan(local), 'the companion plan');
  assert.equal(plan[0], process.execPath);
  assert.equal(path.basename(at(plan, 1)), 'serve.ts');
  assert.deepEqual(plan.slice(2), ['--host', '0.0.0.0', '--port', '8790', '--readonly']);
  assert.deepEqual(must(lanCompanionPlan({ ...local, lanPort: 8791, share: ['kept'] }), 'the companion plan').slice(2),
    ['--host', '0.0.0.0', '--port', '8791', '--readonly', '--share', 'kept']);
  assert.equal(lanCompanionPlan({ ...local, lanPort: 0 }), null);
});

test('only local authoring is a parent', () => {
  // The companion itself is read-only: it spawns no LAN server.
  assert.equal(lanCompanionPlan({ ...local, readonly: true }), null);
});

test('the companion is always read-only and bound to every interface', () => {
  const plan = must(lanCompanionPlan(local), 'the companion plan');
  assert.ok(plan.includes('--readonly'), 'every request counts as the local owner, so a LAN server must never write');
  assert.equal(plan[plan.indexOf('--host') + 1], '0.0.0.0');
});

class FakeProcess extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  terminated = false;

  die(): void {
    this.exitCode = 0;
  }

  kill(): boolean {
    this.terminated = true;
    this.exitCode = 0;
    setImmediate(() => this.emit('exit', 0, null));
    return true;
  }
}

function spawnInto(spawned: FakeProcess[]): typeof serveHooks.spawn {
  return () => {
    const child = new FakeProcess();
    spawned.push(child);
    // A stand-in with only the members the keeper reads.
    return child as unknown as ChildProcess;
  };
}

const keeper = (): LanCompanionKeeper => new LanCompanionKeeper(['node', 'serve.ts'], 8790, '.', 0.01);

test('it starts one, leaves it alone, and starts another when that one dies', async () => {
  const spawned: FakeProcess[] = [];
  serveHooks.portInUse = () => Promise.resolve(false);
  serveHooks.spawn = spawnInto(spawned);
  const kept = keeper();
  assert.equal(await kept.ensure(), 'started');
  assert.equal(await kept.ensure(), 'running', 'a live companion is left alone');
  at(spawned, 0).die();
  assert.equal(await kept.ensure(), 'restarted', 'one that died is started again');
  assert.equal(spawned.length, 2);
  await kept.close();
});

test('a companion somebody else runs is adopted and never killed', async () => {
  serveHooks.portInUse = () => Promise.resolve(true);
  serveHooks.companionAvailable = () => Promise.resolve(true);
  serveHooks.spawn = () => { throw new Error('never spawn over a live port'); };
  const kept = keeper();
  assert.equal(await kept.ensure(), 'adopted');
  await kept.close();
  assert.equal(kept.process, null, 'nothing of ours to stop, and the other server is left running');
});

test('closing stops the one it started', async () => {
  const spawned: FakeProcess[] = [];
  serveHooks.portInUse = () => Promise.resolve(false);
  serveHooks.spawn = spawnInto(spawned);
  const kept = keeper();
  await kept.ensure();
  await kept.close();
  assert.ok(at(spawned, 0).terminated);
});

test('a loopback-only listener is occupied even when the wildcard bind would succeed', async t => {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  // Keep the real loopback socket. Control only wildcard sharing, which differs
  // across platforms, so deleting the loopback connect makes this test fail.
  t.mock.method(net, 'createServer', () => Object.assign(new EventEmitter(), {
    listen(_port: number, address: string, onListen: () => void) {
      assert.equal(address, '0.0.0.0');
      setImmediate(onListen);
    },
    close(onClose: () => void) { onClose(); },
  }));
  try { assert.equal(await lanPortInUse((server.address() as net.AddressInfo).port), true); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('an available port reports unoccupied', async () => {
  assert.equal(await lanPortInUse(0), false);
});

test('a wildcard listener reports occupied without proving companion identity', async () => {
  const companion = net.createServer();
  await new Promise<void>(resolve => companion.listen(0, '0.0.0.0', () => resolve()));
  const port = (companion.address() as net.AddressInfo).port;
  try {
    assert.equal(await lanPortInUse(port), true);
  } finally {
    await new Promise<void>(resolve => companion.close(() => resolve()));
  }
});

async function builderListener(address: string, readonly: boolean, action: (port: number) => Promise<void>): Promise<void> {
  const app = await loadApp();
  app.configureServerMode({ readonly });
  const server = await bind(address, 0);
  try {
    await action((server.address() as net.AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    host.app = null;
  }
}

for (const [address, readonly, expected] of [
  ['127.0.0.1', true, 'blocked'],
  ['0.0.0.0', false, 'blocked'],
  ['0.0.0.0', true, 'adopted'],
] as const) {
  test(`a real Builder listener on ${address}, read-only ${readonly}, is ${expected}`, async () => {
    await builderListener(address, readonly, async port => {
      serveHooks.spawn = () => { throw new Error('never start over an occupied port'); };
      const kept = new LanCompanionKeeper(['node', 'serve.ts'], port, '.');
      assert.equal(await kept.ensure(), expected);
      await kept.close();
      assert.equal(kept.process, null, 'an external listener is never owned');
      assert.equal((await fetch(`http://127.0.0.1:${port}/.well-known/studio-companion`)).status, 200);
    });
  });
}

for (const address of ['127.0.0.1', '0.0.0.0']) {
  test(`an unrelated listener on ${address} blocks adoption and is never stopped`, async () => {
    const server = http.createServer((_request, response) => response.end('another service'));
    await new Promise<void>(resolve => server.listen(0, address, () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const kept = new LanCompanionKeeper(['node', 'serve.ts'], port, '.');
    serveHooks.spawn = () => { throw new Error('never spawn over another service'); };
    try {
      assert.equal(await kept.ensure(), 'blocked');
      await kept.close();
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'another service');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

const identity = JSON.stringify({ service: 'studio-lan-companion', version: 1, readonly: true, wildcard: true });

for (const [name, reply] of [
  ['malformed JSON', (_request: http.IncomingMessage, response: http.ServerResponse) => response.end('not JSON')],
  ['oversized body', (_request: http.IncomingMessage, response: http.ServerResponse) => response.end(identity + ' '.repeat(2048))],
  ['HTTP error', (_request: http.IncomingMessage, response: http.ServerResponse) => { response.statusCode = 503; response.end(identity); }],
  ['hung response', (_request: http.IncomingMessage, _response: http.ServerResponse) => {}],
] as const) {
  test(`the identity probe refuses ${name} within its deadline`, { timeout: 5000 }, async () => {
    const server = http.createServer(reply);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    try { assert.equal(await lanCompanionAvailable((server.address() as net.AddressInfo).port), false); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

test('the keeper retries a conflict and starts once the port becomes available', async () => {
  const spawned: FakeProcess[] = [];
  serveHooks.portInUse = () => Promise.resolve(true);
  serveHooks.companionAvailable = () => Promise.resolve(false);
  serveHooks.spawn = spawnInto(spawned);
  const kept = keeper();
  assert.equal(await kept.ensure(), 'blocked');
  assert.equal(spawned.length, 0);
  serveHooks.portInUse = () => Promise.resolve(false);
  assert.equal(await kept.ensure(), 'started');
  await kept.close();
  assert.ok(at(spawned, 0).terminated);
});

test('the watcher logs once when a conflict clears and keeps its child until close', async t => {
  const spawned: FakeProcess[] = [];
  let occupied = true;
  let output = '';
  serveHooks.portInUse = () => Promise.resolve(occupied);
  serveHooks.companionAvailable = () => Promise.resolve(false);
  serveHooks.spawn = spawnInto(spawned);
  serveHooks.log = text => { output += text; };
  const kept = keeper();
  const clock = t.mock.timers;
  clock.enable({ apis: ['setInterval'] });
  try {
    assert.equal(await kept.start(), 'blocked');
    occupied = false;
    clock.tick(10);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(spawned.length, 1);
    assert.match(output, /port conflict cleared; companion started/);
    clock.tick(10);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(output.match(/port conflict cleared/g)?.length, 1);
  } finally { await kept.close(); }
  assert.ok(at(spawned, 0).terminated);
});
