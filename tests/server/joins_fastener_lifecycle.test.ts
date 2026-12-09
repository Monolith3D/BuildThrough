import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { Track } from '../../server/joins/compile.ts';
import { checkJoins, operationIdentity, testing } from '../../server/joins/geometry.ts';
import type { OpResult } from '../../server/joins/geometry.ts';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { memoryEngine } from './joins_memory_engine.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-fastener-lifecycle-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
const round = (v: readonly number[]): number[] => v.map(x => Math.round(x * 1e6) / 1e6 + 0);
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
function design(dataset: string, bodies: Record<string, Box>, connections: Connection[] = []): Project {
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds),
    fastener: id.startsWith('screw') ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    evaluator: null, factsHash: dataset, contentHash: dataset, deflectionFile: '', omitted: new Set() } as unknown as Project;
}
const connection = (screws = ['screw']): Connection => ({ id: 'joint', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
  ...screws.map(occId => ({ occId, role: 'fastener' as const })), { occId: 'body', role: 'clamped' }, { occId: 'receiver', role: 'threaded-into' },
] });
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}
const catalog = (p: Project): Catalog => ({ key: p.dataset, solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() });
const sample = (p: Project, g: Graph): SampleModel => {
  const sm = buildModel(p, g).samples[0];
  assert.ok(sm);
  assert.deepEqual(sm.problems.filter(x => !x.warning).map(x => `${x.code}: ${x.message}`), []);
  return sm;
};

test('a held screw may touch its declared thread on the final leg without being driven or excusing an earlier leg', async () => {
  const p = design('hand-start', { receiver: box([-5, -5, -8], [5, 5, 0]), screw: box([-1, -1, -6], [1, 1, 2]) }, [connection()]);
  const g = graph(p.dataset, [
    { id: 'put', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['screw'] }, held: true, how: { kind: 'path', via: [[15, 0, 20], [0, 0, 20]] } }], rests: { hand: true, reason: 'Hold the threaded receiver.' } },
    { id: 'drive', verb: 'retighten', base: { result: 'put' }, parts: [{ occ: ['screw'] }], distance: 2 },
  ]);
  const model = buildModel(p, g), sm = sample(p, g), op = sm.operations.get('put')?.[0];
  assert.ok(op);
  assert.equal(op.screw, false);
  assert.equal(op.phases.some(ph => ph.screwIn), false);
  assert.deepEqual(op.phases.map(ph => ph.permits.thread), [false, true]);
  assert.deepEqual([...testing.specOf(p, catalog(p), op).turnsInto], ['receiver'], 'thread contact must not depend on driver animation');
  const answer = await withGeometryEngine(memoryEngine(catalog(p)), () => checkJoins(p, model, ['put'], ['one'], { timeoutMs: 60000 }));
  const arrivals = (answer['results'] as { arrivals: OpResult[] }[]).flatMap(r => r.arrivals);
  assert.equal(arrivals[0]?.status, 'clear', JSON.stringify(arrivals));
  assert.deepEqual(arrivals[0]?.threadExcused, ['receiver']);
  const withoutThread = design('no-thread', Object.fromEntries([...p.occ].map(([id, o]) => [id, o.box])));
  const other = sample(withoutThread, g).operations.get('put')?.[0];
  assert.ok(other);
  assert.deepEqual([...testing.specOf(withoutThread, catalog(p), other).turnsInto], [], 'no invented thread partner');
  assert.notEqual(operationIdentity(p, sm, catalog(p), op), operationIdentity(withoutThread, sm, catalog(p), other), 'proof changes with the declared thread');
});

test('a held screw carried into its later thread retains its offset through push, drive and two adjustment cycles', () => {
  const p = design('retained-cycles', { body: box([-5, -5, 0], [5, 5, 3]), screw: box([-1, -1, -6], [1, 1, 5]), receiver: box([-10, -10, -10], [10, 10, -6]) }, [connection()]);
  const joins: Json[] = [
    { id: 'put', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['screw'] }, held: true, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'install', base: { part: { occ: ['receiver'] } }, inputs: [{ result: 'put', short: 5, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'push', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['body'] }] },
    { id: 'drive', verb: 'retighten', base: { result: 'push' }, parts: [{ occ: ['screw'] }], distance: 2 },
  ];
  let base = 'drive';
  for (let i = 1; i <= 2; i++) {
    joins.push({ id: `loosen${i}`, verb: 'unscrew', base: { result: base }, parts: [{ occ: ['screw'] }], distance: i + 2 });
    joins.push({ id: `move${i}`, verb: 'actuate', base: { result: `loosen${i}` }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+x', distance: 2 } });
    joins.push({ id: `drive${i}`, verb: 'retighten', base: { result: `move${i}` }, parts: [{ occ: ['screw'] }], distance: i + 2 });
    base = `drive${i}`;
  }
  const g = graph(p.dataset, joins), model = buildModel(p, g), sm = sample(p, g);
  const install = sm.operations.get('install')?.find(o => o.movers.includes('screw'));
  assert.ok(install);
  const spec = testing.specOf(p, catalog(p), install);
  assert.deepEqual([...spec.turnsInto], ['receiver'], 'installation has the same thread contact as hand insertion');
  assert.equal(install.phases.at(-1)?.permits.thread, true);
  assert.equal(install.phases.some(ph => ph.screwIn), false);
  const push = sm.operations.get('push')?.find(o => o.movers.includes('screw'));
  assert.ok(push);
  assert.deepEqual([round(push.start.offset), round(push.end.offset)], [[0, 0, 7], [0, 0, 2]]);
  for (let i = 1; i <= 2; i++) {
    const move = sm.operations.get(`move${i}`) ?? [];
    assert.deepEqual(move.flatMap(o => o.movers), ['body'], 'loose screws stay in the stationary receiver');
    const drive = sm.operations.get(`drive${i}`)?.[0];
    assert.ok(drive);
    assert.deepEqual([round(drive.start.offset), round(drive.end.offset)], [[0, 0, i + 2], [0, 0, 0]], 'later cycles use their own stand-off at the receiver');
  }
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const tracks = Object.values((compiled.doc as { seq: { stageTimelines: Record<string, { segments: { stepKey: string; tracks: Track[] }[] }> } }).seq.stageTimelines).flatMap(t => t.segments);
  for (const key of ['put', 'install', 'push']) assert.ok(tracks.filter(s => s.stepKey.startsWith('js_' + key)).flatMap(s => s.tracks).filter(t => t.target === 'occ|screw').every(t => !t.behaviors?.screwIn), key);
});

for (const looseCount of [1, 2]) test(`cargo releases only after every screw is loose (${looseCount} of two)`, () => {
  const p = design(`cargo-${looseCount}`, { body: box([-5, -5, 0], [5, 5, 3]), receiver: box([-10, -10, -5], [10, 10, 0]), screw1: box([-3, -1, -3], [-1, 1, 5]), screw2: box([1, -1, -3], [3, 1, 5]) }, [connection(['screw1', 'screw2'])]);
  const g = graph(p.dataset, [
    { id: 'supplied', verb: 'given', parts: [{ occ: ['body', 'receiver', 'screw1', 'screw2'] }] },
    { id: 'loosen', verb: 'unscrew', base: { result: 'supplied' }, parts: [{ occ: looseCount === 1 ? ['screw1'] : ['screw1', 'screw2'] }], distance: 2 },
    { id: 'move', verb: 'actuate', base: { result: 'loosen' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+x', distance: 2 } },
  ]);
  const model = buildModel(p, g);
  if (looseCount === 1) assert.ok(model.samples.flatMap(s => s.problems).some(x => x.code === 'PARTIAL_MOVER' && x.warning), 'one driven screw still clamps, said as a finding');
  assert.deepEqual(sample(p, g).operations.get('move')?.flatMap(o => o.movers), ['body'], 'the move plays as the author wrote it');
});

for (const kind of ['unknown thread', 'earlier leg', 'sideways carry'] as const) test(kind === 'sideways carry' ? 'a held screw carried sideways plays as written and gets no thread allowance' : `loose fastener contact does not excuse an ${kind} collision`, async () => {
  const p = design(`blocked-${kind.replaceAll(' ', '-')}`, { receiver: box([-5, -5, -8], [5, 5, 0]), screw: box([-1, -1, -6], [1, 1, 2]) }, kind === 'unknown thread' ? [] : [connection()]);
  const joins: Json[] = [
    { id: 'put', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['screw'] }, held: true, how: kind === 'earlier leg' ? { kind: 'path', via: [[15, 0, 2], [0, 0, 2], [0, 0, 20]] } : { kind: 'place', dir: '+z', distance: 20 } }], rests: { hand: true, reason: 'Hold the receiver.' } },
    ...(kind === 'sideways carry' ? [{ id: 'slide', verb: 'actuate', base: { result: 'put' }, parts: [{ occ: ['screw'] }], motion: { kind: 'translate', dir: '+x', distance: 10 } }] : []),
    { id: 'drive', verb: 'retighten', base: { result: kind === 'sideways carry' ? 'slide' : 'put' }, parts: [{ occ: ['screw'] }], distance: 2 },
  ];
  const g = graph(p.dataset, joins), model = buildModel(p, g), sm = model.samples[0];
  assert.ok(sm);
  // A screw carried sideways plays as written, and gets no thread allowance on the way.
  if (kind === 'sideways carry') {
    const ops = sm.operations.get('slide') ?? [];
    assert.deepEqual(ops.flatMap(op => op.movers), ['screw']);
    assert.ok(ops.every(op => op.phases.every(ph => !ph.permits.thread)));
    return;
  }
  const id = 'put';
  const answer = await withGeometryEngine(memoryEngine(catalog(p)), () => checkJoins(p, model, [id], ['one'], { timeoutMs: 60000 }));
  const arrivals = (answer['results'] as { arrivals: OpResult[] }[]).flatMap(r => r.arrivals);
  assert.ok(arrivals.some(a => a.status === 'collision'), JSON.stringify(arrivals));
});


test('a declared short collar rides through two unit transfers and is pushed home in the receiver', () => {
  const p = design('short-collar-transport', { body: box([-2, -2, 0], [2, 2, 20]), collar: box([-6, -6, 10], [6, 6, 13]), dock: box([-10, -10, -2], [10, 10, 0]), receiver: box([-20, -20, -5], [20, 20, -2]) });
  const g = graph(p.dataset, [
    { id: 'prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['collar'] }, short: 2, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'merge', base: { part: { occ: ['dock'] } }, inputs: [{ result: 'prepare', how: { kind: 'place', dir: '+x', distance: 30 } }] },
    { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'merge', how: { kind: 'place', dir: '+y', distance: 40 } }] },
    { id: 'seat', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['collar'] }] },
  ]);
  const model = buildModel(p, g), sm = model.samples[0];
  assert.ok(sm);
  assert.deepEqual([...model.problems, ...sm.problems].filter(p => !p.warning), []);
  for (const id of ['merge', 'install']) {
    const ops: Operation[] = sm.operations.get(id) ?? [];
    const body = ops.find(o => o.movers.includes('body'));
    const collar = ops.find(o => o.movers.includes('collar'));
    assert.ok(body && collar, id);
    assert.deepEqual(round(collar.start.offset.map((v, k) => v - (body.start.offset[k] ?? 0))), [0, 0, 2], id + ' starts at its prepared offset');
    assert.deepEqual(round(collar.end.offset.map((v, k) => v - (body.end.offset[k] ?? 0))), [0, 0, 2], id + ' keeps its prepared offset');
    assert.equal(collar.phases.length, body.phases.length);
    collar.phases.forEach((ph, k) => assert.deepEqual(round(ph.to.offset.map((v, i) => v - (body.phases[k]?.to.offset[i] ?? NaN))), [0, 0, 2], id + ' follows every leg'));
  }
  const seat = sm.operations.get('seat')?.[0];
  assert.ok(seat);
  assert.deepEqual(seat.movers, ['collar']);
  assert.deepEqual([round(seat.start.offset), round(seat.end.offset)], [[0, 0, 2], [0, 0, 0]]);
  assert.deepEqual(compileGraph(model).errors, []);
});

test('pushing a short member home clears its retained offset before another unit transfer', () => {
  const p = design('short-collar-home', { body: box([-2, -2, 0], [2, 2, 20]), collar: box([-6, -6, 10], [6, 6, 13]), dock: box([-10, -10, -2], [10, 10, 0]), receiver: box([-20, -20, -5], [20, 20, -2]) });
  const g = graph(p.dataset, [
    { id: 'prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['collar'] }, short: 2, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'merge', base: { part: { occ: ['dock'] } }, inputs: [{ result: 'prepare', how: { kind: 'place', dir: '+x', distance: 30 } }] },
    { id: 'seat', verb: 'push', base: { result: 'merge' }, parts: [{ occ: ['collar'] }] },
    { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'seat', how: { kind: 'place', dir: '+y', distance: 40 } }] },
  ]);
  const sm = sample(p, g), install = sm.operations.get('install') ?? [];
  assert.ok(install.some(o => o.movers.includes('collar')));
  assert.ok(install.every(o => round(o.end.offset).every(v => v === 0)));
});

// Even a staged offset below the 1e-6 seat tolerance is declared, and the mechanism travel adds to it.
for (const short of [undefined, 1e-6]) test(`${short ? 'a declared' : 'an undeclared'} displacement ${short ? 'carries in' : 'still refuses'} a mixed unit transfer`, () => {
  const p = design('undeclared-offset', { body: box([-2, -2, 0], [2, 2, 20]), collar: box([-6, -6, 10], [6, 6, 13]), receiver: box([-20, -20, -5], [20, 20, 0]) });
  const g = graph(p.dataset, [
    { id: 'prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['collar'] }, ...short ? { short } : {}, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'move', verb: 'actuate', base: { result: 'prepare' }, parts: [{ occ: ['collar'] }], motion: { kind: 'translate', dir: '+z', distance: 2 } },
    { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'move', how: { kind: 'place', dir: '+x', distance: 30 } }] },
  ]);
  const m = buildModel(p, g);
  assert.equal(m.samples.flatMap(s => s.problems).some(p => p.code === 'MIXED_POSE'), !short);
});


// A short fastener advances through layers joined between stages. Pushing or retightening it home restores its clamp.
for (const home of ['push', 'retighten'] as const) test(`a short fastener advances in two stages through a shim and an idler and clamps after ${home}`, () => {
  const p = design('staged-standoff', { frame: box([-30, -30, -30], [30, 30, -20]), wall: box([-10, -10, -20], [10, 10, 0]), shim: box([-4, -4, -6], [4, 4, -5]), idler: box([-4, -4, -12], [4, 4, -6]), screw: box([-2, -2, -20], [2, 2, -5]) },
    [{ id: 'stack', kind: 'fastens', status: 'inferred', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'wall', role: home === 'retighten' ? 'threaded-into' : 'clamped' }, ...['shim', 'idler'].map(occId => ({ occId, role: 'clamped' as const }))] }]);
  const advance = (id: string, base: string, distance: number): Json => ({ id, verb: 'actuate', base: { result: base }, parts: [{ occ: ['screw'] }], motion: { kind: 'translate', dir: '-z', distance }, returns: false });
  const joins: Json[] = [{ id: 'standoff', base: { part: { occ: ['wall'] } }, inputs: [{ part: { occ: ['screw'] }, short: 20, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    ...['shim', 'idler'].flatMap((piece, k) => [{ id: piece, base: { result: k ? 'one' : 'standoff' }, inputs: [{ part: { occ: [piece] }, how: { kind: 'place', dir: '+x', distance: 20 } }] }, advance(k ? 'two' : 'one', piece, 6 + k)]),
    { id: 'home', verb: home, base: { result: 'two' }, parts: [{ occ: ['screw'] }], ...home === 'retighten' ? { distance: 7 } : {} }];
  const sm = sample(p, graph(p.dataset, joins));
  assert.deepEqual(['one', 'two', 'home'].map(id => { const op = sm.operations.get(id)?.[0]; return [op?.movers, round(op?.start.offset ?? []), round(op?.end.offset ?? [])]; }),
    [[['screw'], [0, 0, 20], [0, 0, 14]], [['screw'], [0, 0, 14], [0, 0, 7]], [['screw'], [0, 0, 7], [0, 0, 0]]]);
  assert.equal(sm.nodes.get('home')?.instances[0]?.arrivals[0]?.distance, 7, 'seating drives home what is left');
  assert.ok(buildModel(p, graph(p.dataset, [...joins, advance('after', 'home', 1)])).samples[0]?.problems.some(x => x.code === 'PARTIAL_MOVER' && x.join === 'after'), 'home, it clamps the stack');
  assert.deepEqual(sm.problems.filter(x => x.code === 'CONNECTION_ORDER'), [], 'started short, it clamps no layer yet');
  // Its short stand ends where it is driven home, or where an unscrew backs it out to 3 mm instead: the unit is carried
  // on with it where that left it.
  for (const out of [0, 3]) {
    const last = out ? [...joins.slice(0, -1), { id: 'home', verb: 'unscrew', base: { result: 'two' }, parts: [{ occ: ['screw'] }], distance: out }] : joins;
    const carried = sample(p, graph(p.dataset, [...last, { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'home', how: { kind: 'place', dir: '+x', distance: 30 } }] }]));
    assert.deepEqual(carried.problems.filter(x => x.code === 'MIXED_POSE'), []);
    assert.deepEqual(carried.operations.get('install')?.map(o => [o.movers.length, round(o.end.offset)]).sort(), out ? [[1, [0, 0, out]], [3, [0, 0, 0]]] : [[4, [0, 0, 0]]]);
  }
});

test('a short screw its receiver was moved up to is carried on after a retighten with nothing left to drive', () => {
  const p = design('short-met', { frame: box([-30, -30, -30], [30, 30, -20]), wall: box([-10, -10, -20], [10, 10, 0]), screw: box([-2, -2, -20], [2, 2, -5]) },
    [{ id: 'stack', kind: 'fastens', status: 'inferred', axis: null, pattern: '', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'wall', role: 'threaded-into' }] }]);
  const sm = buildModel(p, graph(p.dataset, [
    { id: 'standoff', base: { part: { occ: ['wall'] } }, inputs: [{ part: { occ: ['screw'] }, short: 5, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'lift', verb: 'actuate', base: { result: 'standoff' }, parts: [{ occ: ['wall'] }], motion: { kind: 'translate', dir: '+z', distance: 5 }, returns: false },
    { id: 'home', verb: 'retighten', base: { result: 'lift' }, parts: [{ occ: ['screw'] }], distance: 5 },
    { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'home', how: { kind: 'place', dir: '+x', distance: 30 } }] },
  ])).samples[0];
  assert.deepEqual(sm?.problems.filter(x => !x.warning).map(x => `${x.code} ${x.join}`), ['NOT_LOOSE home']);
  assert.deepEqual(sm?.operations.get('install')?.map(o => o.movers.length), [2], 'its short stand ended where the wall met it');
});

// Short of a seat is loose only for a part put in on its own and not yet driven: a retighten drives it home, and a unit
// put in short keeps the fasteners driven inside it, short with it after a retighten in it, so what touches them there rides.
for (const mode of ['retightened home', 'driven in a short unit', 'retightened in a short unit'] as const) test(`a short fastener still clamps: ${mode}`, () => {
  const p = design('short-clamps-' + mode, { wall: box([-10, -10, -10], [10, 10, -5]), receiver: box([-5, -5, -5], [5, 5, 0]), body: box([-5, -5, 0], [5, 5, 3]), screw: box([-1, -1, -3], [1, 1, 5]), collar: box([-2, -2, 24], [2, 2, 26]) },
    [{ ...connection(), members: [{ occId: 'screw', role: 'fastener' }, { occId: 'body', role: mode === 'retightened in a short unit' ? 'threaded-into' : 'clamped' }] }]);
  const inUnit: Json[] = [
    { id: 'unit', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] },
    { id: mode === 'driven in a short unit' ? 'drive' : 'install', base: { part: { occ: ['wall'] } }, inputs: [{ result: 'unit', short: 20, how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ];
  const joins: Json[] = mode === 'retightened home' ? [
    { id: 'put', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['screw'] }, short: 20, how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'plate', base: { result: 'put' }, inputs: [{ part: { occ: ['body'] }, blind: true, how: { kind: 'place', dir: '+x', distance: 30 } }] },
    { id: 'drive', verb: 'retighten', base: { result: 'plate' }, parts: [{ occ: ['screw'] }], distance: 20 },
  ] : mode === 'driven in a short unit' ? inUnit : [...inUnit,
    { id: 'loosen', verb: 'unscrew', base: { result: 'install' }, parts: [{ occ: ['screw'] }], distance: 2 },
    { id: 'tighten', verb: 'retighten', base: { result: 'loosen' }, parts: [{ occ: ['screw'] }], distance: 2 },
    { id: 'drive', base: { result: 'tighten' }, inputs: [{ part: { occ: ['collar'] }, how: { kind: 'place', dir: '+x', distance: 30 } }] },
  ];
  const parts = mode === 'retightened in a short unit' ? ['body', 'screw'] : ['screw'];
  const sm = buildModel(p, graph(p.dataset, [...joins, { id: 'move', verb: 'actuate', base: { result: 'drive' }, parts: [{ occ: parts }], motion: { kind: 'translate', dir: '-z', distance: 1 }, returns: false }])).samples[0];
  assert.deepEqual(sm?.problems.filter(x => !x.warning || x.code === 'PARTIAL_MOVER').map(x => `${x.code} ${x.join}`), ['PARTIAL_MOVER move'], 'its clamp holds, and what touches it rides');
  assert.deepEqual(sm?.operations.get('move')?.flatMap(o => o.movers).sort(), [...parts].sort(), 'the move plays as the author wrote it');
});

for (const loose of [false, true]) test(`a threaded mating nut is a receiver when releasing its clamp (${loose ? 'loose' : 'tight'} bolt)`, () => {
  const c: Connection = { id: 'bolt-nut', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw', role: 'fastener' }, { occId: 'body', role: 'clamped' }, { occId: 'nut', role: 'threaded-into' },
  ] };
  const p = design('threaded-nut-release-' + loose, { body: box([-5, -5, 0], [5, 5, 3]), receiver: box([-10, -10, -5], [10, 10, 0]),
    nut: box([-2, -2, -3], [2, 2, -1]), screw: box([-1, -1, -3], [1, 1, 5]) }, [c]);
  const nut = p.occ.get('nut'); assert.ok(nut);
  nut.fastener = { axis: [0, 0, 1], head: null, inferredHead: [0, 0, 1], headFrom: 'the bolt head' };
  const joins: Json[] = [
    { id: 'fit', base: { result: 'rest' }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 10 } },
      { part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] },
    ...(loose ? [{ id: 'loosen', verb: 'unscrew', base: { result: 'fit' }, parts: [{ occ: ['screw'] }], distance: 2 }] : []),
    { id: 'open', verb: 'actuate', base: { result: loose ? 'loosen' : 'fit' }, parts: [{ occ: ['body'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } },
  ];
  const model = buildModel(p, graph(p.dataset, joins));
  const blocked = model.samples.flatMap(sm => sm.problems).some(p => p.code === 'PARTIAL_MOVER');
  assert.equal(blocked, !loose, 'the bolt releases its clamp, while the threaded nut stays in the fixed receiver');
  if (loose) assert.deepEqual(sample(p, graph(p.dataset, joins)).operations.get('open')?.flatMap(op => op.movers), ['body']);
  if (loose) {
    // A nut explicitly used as another driving fastener still has to be released.
    c.members = [...c.members.filter(m => m.occId !== 'nut'), { occId: 'nut', role: 'fastener' }, { occId: 'receiver', role: 'threaded-into' }];
    const drivenNut = buildModel(p, graph(p.dataset, joins));
    assert.ok(drivenNut.samples.some(sm => sm.problems.some(p => p.code === 'PARTIAL_MOVER')), 'a driving nut is not exempted');
  }
});

test('a held screw unscrewed further out is carried in its unit where the unscrew left it', () => {
  const p = design('held-unscrewed', { frame: box([-20, -20, -20], [20, 20, -10]), receiver: box([-5, -5, -10], [5, 5, 0]), screw: box([-1, -1, -6], [1, 1, 2]) }, [connection()]);
  const ops = sample(p, graph(p.dataset, [
    { id: 'put', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['screw'] }, held: true, how: { kind: 'place', dir: '+z', distance: 20 } }], rests: { hand: true, reason: 'Hold the receiver.' } },
    { id: 'loosen', verb: 'unscrew', base: { result: 'put' }, parts: [{ occ: ['screw'] }], distance: 3 },
    { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'loosen', how: { kind: 'place', dir: '+z', distance: 30 } }] },
    { id: 'drive', verb: 'retighten', base: { result: 'install' }, parts: [{ occ: ['screw'] }], distance: 2 },
  ])).operations, carried = ops.get('install')?.find(o => o.movers.includes('screw'));
  assert.deepEqual([carried?.fastenerState, round(carried?.end.offset ?? []), round(ops.get('drive')?.[0]?.start.offset ?? [])], ['backed-out', [0, 0, 3], [0, 0, 3]], 'held 2 mm out by its retighten, backed out to 3 mm, carried and driven home from there');
});
