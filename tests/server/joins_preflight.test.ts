import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { emptyGraph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { checkJoins, closeSession, testing } from '../../server/joins/geometry.ts';
import type { CheckProgress, JoinSampleResult } from '../../server/joins/geometry.ts';
import { FlattenWorker, GeometryUnavailable, currentLane, knownCatalog, solidCatalog, testingWorker } from '../../server/joins/solidcraft.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { withLock, LockBusy } from '../../server/joins/locks.ts';
import { takeLock } from '../../server/files.ts';
import { storePlan } from './stored_plan.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-preflight-'));
const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
/** Moves performance.now() forward for the code under test, so a time budget runs out without waiting for it. */
function movedClock(t: TestContext): (ms: number) => void {
  const real = performance.now.bind(performance);
  let ahead = 0;
  t.mock.method(performance, 'now', () => real() + ahead);
  return ms => { ahead += ms; };
}
process.env['JOINS_STORE_DIR'] = path.join(root, 'graph');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(async () => { await closeSession(); fs.rmSync(root, { recursive: true, force: true }); });

const project = await loadProject('enclosure');
const families = [...project.checkSamples.keys()];
const fixed = project.checkSamples.get('family=FI'), flying = project.checkSamples.get('family=FL');
assert.ok(fixed && flying);
const uniqueParts = (sample: typeof fixed, other: typeof fixed): [string, string] => {
  const [base, input] = [...sample.occIds].filter(id => !other.occIds.has(id) && !project.occ.get(id)?.fastener);
  assert.ok(base && input);
  return [base, input];
};
const fixedParts = uniqueParts(fixed, flying), flyingParts = uniqueParts(flying, fixed);
assert.equal(fixedParts.length, 2); assert.equal(flyingParts.length, 2);
function fixture(both = false) {
  const graph = emptyGraph('enclosure');
  graph.joins = [
    { id: 'base', verb: 'given', parts: [{ occ: [fixedParts[0], ...(both ? [flyingParts[0]] : [])] }] },
    { id: 'fit', verb: 'join', base: { result: 'base' }, inputs: [{ part: { occ: [fixedParts[1], ...(both ? [flyingParts[1]] : [])] }, how: { kind: 'place', dir: '+x', distance: 10 } }] },
  ];
  return buildModel(project, graph);
}
const missing = (): Catalog => ({ key: 'missing', solids: new Map(), missing: new Map() });

test('catalog preparation skips inactive configurations and reports before awaiting source work', async () => {
  const model = fixture(), calls: string[] = [], events: CheckProgress[] = [];
  const result = await checkJoins(project, model, ['base', 'fit'], families, { timeoutMs: 1000, onProgress: event => events.push(event) }, async (_project, sample, deadline) => {
    assert.equal(events.at(-1)?.phase, 'catalog');
    assert.ok(deadline !== undefined && deadline > performance.now());
    calls.push(sample.family); return missing();
  });
  assert.deepEqual(calls, ['family=FI']);
  const rows = result['results'] as JoinSampleResult[];
  assert.ok(rows.some(row => row.join === 'base' && row.status === 'clear' && !row.arrivals.length));
  assert.ok(rows.some(row => row.join === 'fit' && row.status === 'unchecked'));
  const joins = events.filter(event => event.phase !== 'catalog');
  assert.deepEqual(joins.map(event => event.done), joins.map((_, i) => i + 1));
  assert.ok(events.every((event, i) => event.done >= (events[i - 1]?.done ?? 0)));
});

test('all active configured families remain in physical preflight', async () => {
  const calls: string[] = [];
  const result = await checkJoins(project, fixture(true), ['fit'], families, { timeoutMs: 1000 }, async (_project, sample) => { calls.push(sample.family); return missing(); });
  assert.deepEqual(new Set(calls), new Set(families));
  assert.equal((result['results'] as JoinSampleResult[]).filter(row => row.join === 'fit' && row.status === 'unchecked').length, families.length);
});

test('a context-only check prepares no catalogs', async () => {
  const calls: string[] = [];
  const result = await checkJoins(project, fixture(true), ['base'], families, { timeoutMs: 1000 }, async (_project, sample) => { calls.push(sample.family); return missing(); });
  assert.deepEqual(calls, []);
  assert.ok((result['results'] as JoinSampleResult[]).every(row => row.status === 'clear' && !row.arrivals.length));
});

test('expired source preparation starts no further catalogs and leaves required operations unchecked', async t => {
  let calls = 0;
  const pass = movedClock(t);
  const result = await checkJoins(project, fixture(true), ['fit'], families, { timeoutMs: 1 }, async () => { calls++; pass(10); throw new GeometryUnavailable('source budget expired'); });
  assert.ok(calls <= 1);
  const rows = result['results'] as JoinSampleResult[];
  assert.equal(rows.length, families.length);
  assert.ok(rows.every(row => row.status === 'unchecked' && row.arrivals.some(arrival => /budget/i.test(arrival.reason ?? ''))));
});

test('catalog failures remain explicit and do not turn physical operations into zero-arrival passes', async () => {
  const result = await checkJoins(project, fixture(), ['fit'], families, { timeoutMs: 1000 }, async () => { throw new GeometryUnavailable('source fixture is unavailable'); });
  const rows = result['results'] as JoinSampleResult[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, 'unchecked');
  assert.match(rows[0]?.arrivals[0]?.reason ?? '', /source fixture is unavailable/);
});

test('worker readiness consumes the request budget', async () => {
  const worker = new FlattenWorker(() => ({ file: process.execPath, args: ['-e', 'setTimeout(() => console.log(JSON.stringify({ready:true})), 300); process.stdin.on("data", () => console.log(JSON.stringify({ok:true})))'] }));
  try { await assert.rejects(worker.request({ catalog: true }, 40), GeometryUnavailable); }
  finally { worker.kill(); }
});

test('worker startup and reply share one budget', async () => {
  const worker = new FlattenWorker(() => ({ file: process.execPath, args: ['-e', 'setTimeout(() => console.log(JSON.stringify({ready:true})), 100); process.stdin.on("data", () => setTimeout(() => console.log(JSON.stringify({ok:true})), 100))'] }));
  try { await assert.rejects(worker.request({ catalog: true }, 150), GeometryUnavailable); }
  finally { worker.kill(); }
});

test('cache lock waiting observes its remaining budget before an unrelated later release', { timeout: 5000 }, async t => {
  const lock = path.join(root, 'budget.lock'), release = takeLock(lock); assert.ok(release);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let outcome = 'waiting';
  void withLock(lock, async () => true, 40).then(() => { outcome = 'locked'; }, (error: unknown) => { outcome = error instanceof LockBusy ? 'busy' : String(error); });
  try {
    t.mock.timers.tick(39); await turn();
    assert.equal(outcome, 'waiting', 'inside its 40 ms budget it keeps waiting');
    t.mock.timers.tick(1); await turn();
    assert.equal(outcome, 'busy', 'at 40 ms it gives up, with the lock still held');
  } finally { release(); }
});

test('exact measurement receives the remaining budget without a five-second floor', async () => {
  let timeout = 0;
  const sc = { batch: async (_commands: unknown[], timeoutMs: number) => { timeout = timeoutMs; return [{ distance_mm: 1 }]; } };
  const geometry = { occurrence: new Map([['a', { bodies: ['A'] }], ['b', { bodies: ['B'] }]]) };
  await testing.distances(sc as never, geometry as never, [], [['a', 'b']], performance.now() + 40);
  assert.ok(timeout > 0 && timeout <= 40);
});


test('the catalog passes its request deadline into the shared cache lock', { timeout: 5000 }, async t => {
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(root, 'sources');
  let file = '';
  try {
    for (let attempt = 0; attempt < 200 && !file; attempt++) {
      try { file = testingWorker.catalogFile(project, fixed); }
      catch (error) {
        const missingFile = /the CAD source (.+) is missing/.exec(String(error instanceof Error ? error.message : error))?.[1];
        if (!missingFile) throw error;
        fs.mkdirSync(path.dirname(missingFile), { recursive: true }); fs.writeFileSync(missingFile, 'stand-in source');
      }
    }
    assert.ok(file);
    const release = takeLock(file + '.lock'); assert.ok(release);
    const frozen = Math.floor(performance.now());
    t.mock.method(performance, 'now', () => frozen);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    try {
      for (const budget of [100, 250]) {
        let outcome = 'waiting';
        void solidCatalog(project, fixed, frozen + budget).then(() => { outcome = 'cataloged'; }, (error: unknown) => { outcome = error instanceof LockBusy ? 'busy' : String(error); });
        t.mock.timers.tick(budget - 1); await turn();
        assert.equal(outcome, 'waiting', `one millisecond before its ${String(budget)} ms request deadline the catalog still waits for the lock`);
        t.mock.timers.tick(1); await turn();
        assert.equal(outcome, 'busy', `at its ${String(budget)} ms request deadline it gives up, with the lock still held`);
      }
    } finally { release(); }
    assert.equal(testingWorker.running(), false);
  } finally { delete process.env['JOINS_CAD_SOURCE_ROOT']; }
});


/** A real stored catalog and kept answers, with no native worker or extra catalog injection. */
function cachedFixture(label: string, overlap = false) {
  const sample = fixed; assert.ok(sample);
  const previous = process.env['JOINS_CAD_SOURCE_ROOT'];
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(root, 'cached-sources');
  testingWorker.forgetCatalogs();
  let file = '';
  for (let attempt = 0; attempt < 200 && !file; attempt++) {
    try { file = testingWorker.catalogFile(project, sample); }
    catch (error) {
      const missingFile = /the CAD source (.+) is missing/.exec(error instanceof Error ? error.message : String(error))?.[1];
      if (!missingFile) throw error;
      fs.mkdirSync(path.dirname(missingFile), { recursive: true }); fs.writeFileSync(missingFile, 'stored source fixture');
    }
  }
  assert.ok(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const solids: Record<string, { hash: string; matrix: number[]; box: number[] }[]> = {};
  for (const id of sample.occIds) {
    const seat = sample.seat(id);
    if (seat) solids[id] = [{ hash: `${label}:${id}`, matrix: seat.world.flat(), box: overlap ? [0, 0, 0, 10, 10, 10] : [...seat.box.min, ...seat.box.max] }];
  }
  fs.writeFileSync(file, JSON.stringify({ solids, why: {} }));
  const catalog = knownCatalog(project, sample); assert.ok(catalog);
  const model = fixture(), sm = model.samples.find(candidate => candidate.sample === sample); assert.ok(sm);
  const seedAnswers = () => {
    for (const op of sm.operations.get('fit') ?? []) for (const piece of testing.piecesOf(op)) {
      const key = testing.keyOf(project, sm, catalog, op, piece.movers); assert.ok(key);
      writeAnswer('enclosure', key.key, { status: 'clear', probes: 0, findings: [], seat: [], deflection: [], thread: [], contact: [], excusedNames: [] });
    }
  };
  const restore = () => {
    if (previous === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT']; else process.env['JOINS_CAD_SOURCE_ROOT'] = previous;
    testingWorker.forgetCatalogs();
  };
  return { catalog, model, sm, seedAnswers, restore };
}

test('a context-only request retains earlier family coverage from its stored catalog and answers', async () => {
  const f = cachedFixture('kept-family');
  try {
    f.seedAnswers();
    const read: string[] = [], get = f.sm.states.get.bind(f.sm.states);
    f.sm.states.get = key => { read.push(key); return get(key); };
    const result = await checkJoins(project, f.model, ['base'], ['family=FI'], { timeoutMs: 1000 });
    assert.ok(!f.model.steps.some(step => step.join === 'fit' && read.includes(step.key)), 'its support walk ends at the last join it answers');
    assert.equal((result['families'] as { status: string }[])[0]?.status, 'checked');
    assert.equal(testingWorker.running(), false);
  } finally { f.restore(); }
});

test('a catalog that this request does not need is not described as a failed source read', async () => {
  const result = await checkJoins(project, fixture(), ['base'], ['family=FI'], { timeoutMs: 1000 });
  assert.match((result['families'] as { status: string }[])[0]?.status ?? '', /not read by this check/);
});

test('an expired worker is detached before the next request and its late exit cannot consume that reply', async () => {
  let starts = 0;
  const worker = new FlattenWorker(() => ({ file: process.execPath, args: ['-e', ++starts === 1
    ? 'process.on("SIGTERM", () => setTimeout(() => process.exit(), 100)); console.log(JSON.stringify({ready:true})); process.stdin.resume()'
    : 'console.log(JSON.stringify({ready:true})); process.stdin.on("data", () => setTimeout(() => console.log(JSON.stringify({ok:true})), 300))'] }));
  try {
    await assert.rejects(worker.request({ catalog: true }, 100), GeometryUnavailable);
    assert.equal((await worker.request({ catalog: true }, 1500))['ok'], true);
    assert.equal(starts, 2);
  } finally { worker.kill(); }
});

test('mesh preparation can exceed an arrival budget and remain available to the next sweep', async t => {
  const f = cachedFixture('slow-preparation', true), lane = currentLane(), previousWorker = lane.worker, pass = movedClock(t);
  const previousLanes = process.env['JOINS_LANES']; process.env['JOINS_LANES'] = '1';
  class SlowMeshes extends FlattenWorker {
    scenes = 0;
    override async request(body: Record<string, unknown>, timeoutMs = 600000): Promise<Record<string, unknown>> {
      const pairs = body['pairs'] as unknown[] ?? [];
      if (body['scene']) {
        this.scenes++;
        pass(Math.min(150, timeoutMs));
        if (timeoutMs < 150) throw new GeometryUnavailable('mesh preparation exhausted the native wait');
        return { ok: true, meshed: Object.keys(body['occ'] as Record<string, unknown>) };
      }
      if (body['fit']) return {ok:true,fits:pairs.map(()=>({fits:false}))};
      if (body['bounds']) return { ok: true, lb: pairs.map(() => 1), ub: pairs.map(() => 1), overlap: pairs.map(() => false) };
      if (body['advance']) return { ok: true, events: pairs.map(() => ({ apart: true, at: 1 })), calls: { swept: 1, bounds: 0 } };
      throw new Error('unexpected native question in mesh preparation fixture: ' + JSON.stringify(body));
    }
  }
  const worker = new SlowMeshes(); lane.worker = worker;
  try {
    const first = await checkJoins(project, f.model, ['fit'], ['family=FI'], { timeoutMs: 2000, arrivalTimeoutMs: 80 });
    assert.match((first['results'] as JoinSampleResult[])[0]?.arrivals[0]?.reason ?? '', /time budget ran out/);
    const loaded = worker.scenes; assert.ok(loaded > 0);
    const second = await checkJoins(project, f.model, ['fit'], ['family=FI'], { timeoutMs: 2000, arrivalTimeoutMs: 80 });
    assert.equal((second['results'] as JoinSampleResult[])[0]?.arrivals[0]?.status, 'clear', JSON.stringify(second));
    assert.equal(worker.scenes, loaded, 'prepared meshes survive the arrival timeout');
  } finally {
    await closeSession(); lane.worker = previousWorker; f.restore();
    if (previousLanes === undefined) delete process.env['JOINS_LANES']; else process.env['JOINS_LANES'] = previousLanes;
  }
});

test('MCP catalog and join notifications all advance the transport progress counter', () => {
  const store = path.join(root, 'mcp-progress'), dir = path.join(store, 'enclosure'); fs.mkdirSync(dir, { recursive: true });
  storePlan(path.join(dir, 'graph.json'), fixture().graph);
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joins_verify', arguments: { mode: 'check', dataset: 'enclosure', config: 'FI', join: 'fit', timeoutMs: 1000 }, _meta: { progressToken: 'preflight' } } };
  const proc = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], { input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 15000, env: { ...process.env, JOINS_STORE_DIR: store } });
  assert.equal(proc.status, 0, proc.stderr);
  const messages = proc.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line) as { method?: string; params?: { progress: number; total: number } });
  const progress = messages.filter(message => message.method === 'notifications/progress').map(message => message.params);
  assert.ok(progress.length >= 3, proc.stdout);
  assert.ok(progress.every((p, i) => p && p.progress > (progress[i - 1]?.progress ?? 0) && p.total >= p.progress), JSON.stringify(progress));
});

test('the selected default engine forwards the request deadline before scene preparation', async () => {
  const { withGeometry } = await import('../../server/joins/engine.ts');
  const f = cachedFixture('expired-scene');
  let entered = false;
  try {
    await assert.rejects(withGeometry(project, f.sm.sample, f.catalog, () => { entered = true; return Promise.resolve(); }, performance.now() - 1), GeometryUnavailable);
    assert.equal(entered, false);
  } finally { await closeSession(); f.restore(); }
});
