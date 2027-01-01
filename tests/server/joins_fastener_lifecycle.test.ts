// A screw from the moment it is put in by hand until it clamps: what it may touch on the way, what carries it, what it
// holds while it is tight, and where a later push or retighten drives it from.
import assert from 'node:assert/strict';
import { fastenerAfter } from '../../server/joins/fastener.ts'
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { type Catalog, withGeometryEngine } from '../../server/joins/engine.ts';
import { checkJoins, operationIdentity, type OpResult, testing } from '../../server/joins/geometry.ts';
import type { Operation } from '../../server/joins/operations.ts';
import type { Project } from '../../server/joins/project.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { type Box, boxCenter, sub, type Vec3 } from '../../server/joins/vec.ts';
import { codes, connect, design as designOf, guideOf, type Json, modelOf, type Part, played, root, round, sampleOf } from './joins_boxes.support.ts';
import { memoryEngine } from './joins_memory_engine.ts';

process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
const box = (min: Vec3, max: Vec3): Box => ({ min, max });
type Held = Parameters<typeof connect>[1];
/** Parts by their bounds, a screw being anything named so, and what the CAD holds together. */
function design(dataset: string, bodies: Record<string, Box>, ...held: Held[]): Project {
  const parts = Object.entries(bodies).map(([id, b]): Part => ({ id, name: id, at: boxCenter(b), size: b.max.map((v, i) => v - (b.min[i] ?? 0)) as Vec3, ...(id.startsWith('screw') ? { head: [0, 0, 1] } : {}) }));
  return connect(Object.assign(designOf(parts), { dataset }), ...held);
}
const joint = (...screws: string[]): Held => ({ kind: 'fastens', roles: { ...Object.fromEntries((screws.length ? screws : ['screw']).map(id => [id, 'fastener'])), body: 'clamped', receiver: 'threaded-into' } });
const catalog = (p: Project): Catalog => ({ key: p.dataset, solids: new Map([...p.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() });
const sample = (p: Project, joins: Json[]): SampleModel => { const sm = sampleOf(modelOf(p, joins)); assert.deepEqual(codes(sm.problems.filter(x => !x.warning)), []); return sm; };
const arrivals = async (p: Project, joins: Json[]): Promise<OpResult[]> => ((await withGeometryEngine(memoryEngine(catalog(p)), () => checkJoins(p, modelOf(p, joins), ['put'], ['size=one'], { timeoutMs: 60000 })))['results'] as { arrivals: OpResult[] }[]).flatMap(r => r.arrivals);

const put = (base: string, part: string, how: Json, more: Json = {}): Json => ({ id: 'put', base: { part: { occ: [base] } }, inputs: [{ part: { occ: [part] }, how, ...more }] });
const on = (id: string, verb: string, result: string, part: string, more: Json = {}): Json => ({ id, verb, base: { result }, parts: [{ occ: [part] }], ...more });
const screw = (id: string, verb: string, result: string, distance: number): Json => on(id, verb, result, 'screw', { distance });
const slide = (id: string, result: string, part: string, dir: string, distance: number, more: Json = {}): Json => on(id, 'actuate', result, part, { motion: { kind: 'translate', dir, distance }, ...more });
const carry = (id: string, result: string, dir: string, distance: number, base: Json = { result: 'rest' }, more: Json = {}): Json => ({ id, base, inputs: [{ result, how: { kind: 'place', dir, distance }, ...more }] });
const hand = { rests: { hand: true, reason: 'Hold the threaded receiver.' } };
const own = (sm: SampleModel, id: string, part: string): Operation | undefined => sm.operations.get(id)?.find(op => op.movers.includes(part));
const went = (op: Operation | undefined): unknown[] => [round(op?.start.offset ?? []), round(op?.end.offset ?? [])];
const found = (sm: SampleModel, code: string): boolean => sm.problems.some(p => p.code === code);
const HOME = [0, 0, 0], threaded: Record<string, Box> = { receiver: box([-5, -5, -8], [5, 5, 0]), screw: box([-1, -1, -6], [1, 1, 2]) };

test('a held screw may touch its declared thread on its last leg, without being driven', async () => {
  const joins = [{ ...put('receiver', 'screw', { kind: 'path', via: [[15, 0, 20], [0, 0, 20]] }, { held: true }), ...hand }, screw('drive', 'retighten', 'put', 2)];
  const p = design('hand-start', threaded, joint()), sm = sample(p, joins), op = must(own(sm, 'put', 'screw'), 'the screw');
  assert.deepEqual([op.screw, op.phases.map(ph => [!!ph.screwIn, ph.permits.thread]), [...testing.specOf(p, catalog(p), op).turnsInto]], [false, [[false, false], [false, true]], ['receiver']]);
  const [answer] = await arrivals(p, joins);
  assert.deepEqual([answer?.status, answer?.threadExcused], ['clear', ['receiver']]);
  const bare = design('no-thread', threaded), plain = must(own(sample(bare, joins), 'put', 'screw'), 'the screw');
  assert.deepEqual([...testing.specOf(bare, catalog(p), plain).turnsInto], [], 'no thread is invented');
  assert.notEqual(operationIdentity(p, sm, catalog(p), op), operationIdentity(bare, sm, catalog(p), plain), 'the proof changes with the declared thread');
});

test('a held screw that meets no declared thread, or meets the part on an earlier leg, collides', async () => {
  const joins = (how: Json): Json[] => [{ ...put('receiver', 'screw', how, { held: true }), ...hand }, screw('drive', 'retighten', 'put', 2)];
  const straight = await arrivals(design('blocked-thread', threaded), joins({ kind: 'place', dir: '+z', distance: 20 })), early = await arrivals(design('blocked-leg', threaded, joint()), joins({ kind: 'path', via: [[15, 0, 2], [0, 0, 2], [0, 0, 20]] }));
  for (const answers of [straight, early]) assert.ok(answers.some(a => a.status === 'collision'), JSON.stringify(answers));
  const sideways = sampleOf(modelOf(design('sideways', threaded, joint()), [joins({ kind: 'place', dir: '+z', distance: 20 })[0] as Json, slide('slide', 'put', 'screw', '+x', 10), screw('drive', 'retighten', 'slide', 2)])).operations.get('slide') ?? [];
  assert.deepEqual([sideways.flatMap(op => op.movers), sideways.flatMap(op => op.phases.map(ph => ph.permits.thread)).includes(true)], [['screw'], false], 'carried sideways it plays as written, with no allowance');
});

test('a held screw carried into its later thread stands off through the push, the drive and two adjustments', () => {
  const p = design('retained-cycles', { body: box([-5, -5, 0], [5, 5, 3]), screw: box([-1, -1, -6], [1, 1, 5]), receiver: box([-10, -10, -10], [10, 10, -6]) }, joint());
  const cycle = (i: number, from: string): Json[] => [screw(`loosen${i}`, 'unscrew', from, i + 2), slide(`move${i}`, `loosen${i}`, 'body', '+x', 2), screw(`drive${i}`, 'retighten', `move${i}`, i + 2)];
  const joins = [put('body', 'screw', { kind: 'place', dir: '+z', distance: 30 }, { held: true }), carry('install', 'put', '+z', 30, { part: { occ: ['receiver'] } }, { short: 5 }), on('push', 'push', 'install', 'body'), screw('drive', 'retighten', 'push', 2), ...cycle(1, 'drive'), ...cycle(2, 'drive1')];
  const sm = sample(p, joins), install = must(own(sm, 'install', 'screw'), 'the screw');
  assert.deepEqual([[...testing.specOf(p, catalog(p), install).turnsInto], install.phases.at(-1)?.permits.thread, went(own(sm, 'push', 'screw'))], [['receiver'], true, [[0, 0, 7], [0, 0, 2]]]);
  for (const i of [1, 2]) assert.deepEqual([sm.operations.get(`move${i}`)?.flatMap(op => op.movers), went(own(sm, `drive${i}`, 'screw'))], [['body'], [[0, 0, i + 2], HOME]], 'the loose screw stays in the receiver');
  for (const page of played(modelOf(p, joins)).pages.filter(({ id }) => ['js_put', 'js_install', 'js_push'].includes(id))) assert.ok(page.movesOf('occ|screw').every(move => !move.how.screw), `nothing drives it on ${page.id}`);
});

test('two screws let go of what they clamp only when both are loose', () => {
  const p = design('cargo', { body: box([-5, -5, 0], [5, 5, 3]), receiver: box([-10, -10, -5], [10, 10, 0]), screw1: box([-3, -1, -3], [-1, 1, 5]), screw2: box([1, -1, -3], [3, 1, 5]) }, joint('screw1', 'screw2'));
  for (const loose of [['screw1'], ['screw1', 'screw2']]) {
    const sm = sample(p, [{ id: 'supplied', verb: 'given', parts: [{ occ: ['body', 'receiver', 'screw1', 'screw2'] }] }, { id: 'loosen', verb: 'unscrew', base: { result: 'supplied' }, parts: [{ occ: loose }], distance: 2 }, slide('move', 'loosen', 'body', '+x', 2)]);
    assert.deepEqual([found(sm, 'PARTIAL_MOVER'), sm.operations.get('move')?.flatMap(op => op.movers)], [loose.length === 1, ['body']], 'the move plays as written');
  }
});

const collared: Record<string, Box> = { body: box([-2, -2, 0], [2, 2, 20]), collar: box([-6, -6, 10], [6, 6, 13]), dock: box([-10, -10, -2], [10, 10, 0]), receiver: box([-20, -20, -5], [20, 20, -2]) };
const collar = (short?: number): Json => put('body', 'collar', { kind: 'place', dir: '+z', distance: 20 }, short === undefined ? {} : { short });

test('a collar put in short rides with its unit until it is pushed home, and then stays home', () => {
  const p = design('short-collar', collared), dock = carry('merge', 'put', '+x', 30, { part: { occ: ['dock'] } });
  const joins = [collar(2), dock, carry('install', 'merge', '+y', 40), on('seat', 'push', 'install', 'collar')], sm = sample(p, joins);
  for (const id of ['merge', 'install']) {
    const body = must(own(sm, id, 'body'), 'the body'), part = must(own(sm, id, 'collar'), 'the collar');
    assert.deepEqual(part.phases.map((ph, i) => [ph.from, ph.to].map((pose, end) => round(sub(pose.offset, must(body.phases[i], 'its leg')[end ? 'to' : 'from'].offset)))), body.phases.map(() => [[0, 0, 2], [0, 0, 2]]), `on every leg of ${id}`);
  }
  assert.deepEqual([sm.operations.get('seat')?.flatMap(op => op.movers), went(own(sm, 'seat', 'collar'))], [['collar'], [[0, 0, 2], HOME]]);
  played(modelOf(p, joins));
  const home = sample(p, [collar(2), dock, on('seat', 'push', 'merge', 'collar'), carry('install', 'seat', '+y', 40)]).operations.get('install') ?? [];
  assert.ok(home.some(op => op.movers.includes('collar')) && home.every(op => round(op.end.offset).every(v => v === 0)));
});

test('a part moved off its seat is carried on with its unit only when it was put in short, however little', () => {
  const p = design('undeclared-offset', { ...collared, receiver: box([-20, -20, -5], [20, 20, 0]) });
  assert.deepEqual([undefined, 1e-6].map(short => found(sampleOf(modelOf(p, [collar(short), slide('move', 'put', 'collar', '+z', 2), carry('install', 'move', '+x', 30)])), 'MIXED_POSE')), [true, false]);
});

for (const home of ['push', 'retighten']) test(`a short screw advances in stages through what is put before it, and clamps after a ${home}`, () => {
  const p = design('staged-standoff', { frame: box([-30, -30, -30], [30, 30, -20]), wall: box([-10, -10, -20], [10, 10, 0]), shim: box([-4, -4, -6], [4, 4, -5]), idler: box([-4, -4, -12], [4, 4, -6]), screw: box([-2, -2, -20], [2, 2, -5]) },
    { kind: 'fastens', status: 'inferred', roles: { screw: 'fastener', wall: home === 'retighten' ? 'threaded-into' : 'clamped', shim: 'clamped', idler: 'clamped' } });
  const advance = (id: string, result: string, distance: number): Json => slide(id, result, 'screw', '-z', distance, { returns: false }), layer = (id: string, result: string): Json => ({ id, base: { result }, inputs: [{ part: { occ: [id] }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
  const staged = [put('wall', 'screw', { kind: 'place', dir: '+z', distance: 30 }, { short: 20 }), layer('shim', 'put'), advance('one', 'shim', 6), layer('idler', 'one'), advance('two', 'idler', 7)], joins = [...staged, on('home', home, 'two', 'screw', home === 'retighten' ? { distance: 7 } : {})], sm = sample(p, joins);
  assert.deepEqual(['one', 'two', 'home'].map(id => [sm.operations.get(id)?.[0]?.movers, ...went(own(sm, id, 'screw'))]), [[['screw'], [0, 0, 20], [0, 0, 14]], [['screw'], [0, 0, 14], [0, 0, 7]], [['screw'], [0, 0, 7], HOME]]);
  assert.deepEqual([sm.nodes.get('home')?.instances[0]?.arrivals[0]?.distance, found(sm, 'CONNECTION_ORDER')], [7, false], 'started short, it clamped no layer on the way');
  assert.ok(sampleOf(modelOf(p, [...joins, advance('after', 'home', 1)])).problems.some(x => x.code === 'PARTIAL_MOVER' && x.join === 'after'), 'home, it clamps them');
  // Driven home or backed out to 3 mm instead, it is carried on where that left it.
  for (const [last, wanted] of [[joins, [[4, HOME]]], [[...staged, screw('home', 'unscrew', 'two', 3)], [[1, [0, 0, 3]], [3, HOME]]]] as [Json[], unknown][]) {
    const carried = sample(p, [...last, carry('install', 'home', '+x', 30)]);
    assert.deepEqual([found(carried, 'MIXED_POSE'), carried.operations.get('install')?.map(op => [op.movers.length, round(op.end.offset)]).sort()], [false, wanted]);
  }
});

test('a short screw its wall was moved up to has nothing left to drive, and is carried on seated', () => {
  const p = design('short-met', { frame: box([-30, -30, -30], [30, 30, -20]), wall: box([-10, -10, -20], [10, 10, 0]), screw: box([-2, -2, -20], [2, 2, -5]) }, { kind: 'fastens', status: 'inferred', roles: { screw: 'fastener', wall: 'threaded-into' } });
  const sm = sampleOf(modelOf(p, [put('wall', 'screw', { kind: 'place', dir: '+z', distance: 30 }, { short: 5 }), slide('lift', 'put', 'wall', '+z', 5, { returns: false }), screw('home', 'retighten', 'lift', 5), carry('install', 'home', '+x', 30)]));
  assert.deepEqual([codes(sm.problems.filter(x => !x.warning)), sm.operations.get('install')?.map(op => op.movers.length)], [['NOT_LOOSE home'], [2]]);
});

// Short is loose only for a screw put in on its own and not yet driven. What touches a tight one rides with it.
const unit: Json = { ...put('body', 'screw', { kind: 'screw', distance: 20 }), id: 'unit' }, inWall = (id: string): Json => carry(id, 'unit', '+z', 30, { part: { occ: ['wall'] } }, { short: 20 });
for (const [name, role, moving, joins] of [
  ['driven home by a retighten', 'clamped', ['screw'], [put('receiver', 'screw', { kind: 'place', dir: '+z', distance: 30 }, { short: 20 }), { id: 'plate', base: { result: 'put' }, inputs: [{ part: { occ: ['body'] }, blind: true, how: { kind: 'place', dir: '+x', distance: 30 } }] }, screw('drive', 'retighten', 'plate', 20)]],
  ['driven inside a unit that is short', 'clamped', ['screw'], [unit, inWall('drive')]],
  ['tightened again inside a unit that is short', 'threaded-into', ['body', 'screw'], [unit, inWall('install'), screw('loosen', 'unscrew', 'install', 2), screw('tighten', 'retighten', 'loosen', 2), { id: 'drive', base: { result: 'tighten' }, inputs: [{ part: { occ: ['collar'] }, how: { kind: 'place', dir: '+x', distance: 30 } }] }]],
] as [string, string, string[], Json[]][]) test(`a short screw still clamps once it is ${name}`, () => {
  const p = design(`short-clamps-${name}`, { wall: box([-10, -10, -10], [10, 10, -5]), receiver: box([-5, -5, -5], [5, 5, 0]), body: box([-5, -5, 0], [5, 5, 3]), screw: box([-1, -1, -3], [1, 1, 5]), collar: box([-2, -2, 24], [2, 2, 26]) }, { kind: 'fastens', roles: { screw: 'fastener', body: role } });
  const sm = sampleOf(modelOf(p, [...joins, { ...slide('move', 'drive', '', '-z', 1, { returns: false }), parts: [{ occ: moving }] }]));
  assert.deepEqual([codes(sm.problems.filter(x => !x.warning || x.code === 'PARTIAL_MOVER')), sm.operations.get('move')?.flatMap(op => op.movers).sort()], [['PARTIAL_MOVER move'], moving]);
});

test('a loosened bolt releases what it clamps while its nut stays, unless the nut is driven too', () => {
  const nutted = (roles: Record<string, string>): Project => {
    const p = design('threaded-nut', { body: box([-5, -5, 0], [5, 5, 3]), receiver: box([-10, -10, -5], [10, 10, 0]), nut: box([-2, -2, -3], [2, 2, -1]), screw: box([-1, -1, -3], [1, 1, 5]) }, { kind: 'fastens', roles: { screw: 'fastener', body: 'clamped', ...roles } });
    must(p.occ.get('nut'), 'nut').fastener = { axis: [0, 0, 1], head: null, inferredHead: [0, 0, 1], headFrom: 'the bolt head' };
    return p;
  };
  const opened = (p: Project, loose: boolean): SampleModel => sampleOf(modelOf(p, [{ id: 'fit', base: { result: 'rest' }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 10 } }, { part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] }, ...(loose ? [screw('loosen', 'unscrew', 'fit', 2)] : []), slide('open', loose ? 'loosen' : 'fit', 'body', '+z', 1)]));
  const nut = { nut: 'threaded-into' }, driven = { nut: 'fastener', receiver: 'threaded-into' }, free = opened(nutted(nut), true);
  assert.deepEqual([opened(nutted(nut), false), free, opened(nutted(driven), true)].map(sm => found(sm, 'PARTIAL_MOVER')), [true, false, true]);
  assert.deepEqual(free.operations.get('open')?.flatMap(op => op.movers), ['body']);
});

test('a held screw backed out further is carried where that left it, and driven home from there', () => {
  const p = design('held-unscrewed', { frame: box([-20, -20, -20], [20, 20, -10]), receiver: box([-5, -5, -10], [5, 5, 0]), screw: box([-1, -1, -6], [1, 1, 2]) }, joint());
  const sm = sample(p, [{ ...put('receiver', 'screw', { kind: 'place', dir: '+z', distance: 20 }, { held: true }), ...hand }, screw('loosen', 'unscrew', 'put', 3), carry('install', 'loosen', '+z', 30, { part: { occ: ['frame'] } }), screw('drive', 'retighten', 'install', 2)]), carried = own(sm, 'install', 'screw');
  assert.deepEqual([carried?.fastenerState, went(carried)[1], went(own(sm, 'drive', 'screw'))[0]], ['backed-out', [0, 0, 3], [0, 0, 3]]);
});

test('screws loosened or tightened in batches are taught one view each, and without batches in one step', () => {
  const p = design('fastener-teaching', { receiver: box([-1, -1, -1], [1, 1, 1]), body: box([-1, -1, -1], [1, 1, 1]), screw1: box([-1, -1, -1], [1, 1, 1]), screw2: box([-1, -1, -1], [1, 1, 1]) });
  const both = [{ occ: ['screw1', 'screw2'] }], each = [{ occ: ['screw1'] }, { occ: ['screw2'] }];
  const made = (parts: Json[], steps: Json) => (verb: string) => {
    const target = verb === 'unscrew' ? 'loosen' : 'tighten', work = (id: string, own: string, result: string): Json => ({ id, verb: own, base: { result }, parts: id === target ? parts : both, distance: 1 });
    const model = modelOf(p, [{ id: 'body', base: { result: 'rest' }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] }, { id: 'screws', base: { result: 'body' }, inputs: [{ part: both[0], how: { kind: 'screw', dir: '+z', distance: 10 } }] }, work('loosen', 'unscrew', 'screws'), work('tighten', 'retighten', 'loosen')], { [target]: steps });
    assert.deepEqual(presentationProblems(model.graph), []);
    return guideOf(model).steps.filter(step => step.join === target).map(step => step.title);
  };
  const reason = 'Show this end.', taught = { title: 'Work on the first end', heads: ['Work on the second end'], teaching: { batches: [[0], [1]] }, camera: { view: 'LEFT', reason, heads: { 1: { view: 'RIGHT', reason } } } };
  assert.deepEqual(['unscrew', 'retighten'].map(made(each, taught)), [['Work on the first end', 'Work on the second end'], ['Work on the first end', 'Work on the second end']]);
  for (const parts of [both, each]) assert.deepEqual(made(parts, { title: 'Tighten both' })('retighten'), ['Tighten both']);
});

test('earlier fastener states survive a push, a withdrawal and a move that leaves the screw behind', () => {
  const screw = { kind: 'screw', screw: true, unit: null } as const
  const started = fastenerAfter(undefined, { move: { ...screw, short: 5 }, offset: [0, 0, 5] })
  const advanced = fastenerAfter(started, { move: { ...screw, kind: 'actuate', screw: false }, travel: [0, 0, -3], offset: [0, 0, 2] })
  const seated = fastenerAfter(advanced, { move: { ...screw, kind: 'push' }, offset: [0, 0, 0] })
  const loose = fastenerAfter(seated, { move: { ...screw, kind: 'unscrew' }, offset: [0, 0, 3] })
  const stayed = fastenerAfter(loose, { stayed: true })
  const home = fastenerAfter(stayed, { move: { ...screw, kind: 'retighten' }, offset: [0, 0, 0] })
  assert.deepEqual(started, { short: [0, 0, 5] })
  assert.deepEqual(advanced, { short: [0, 0, 2] })
  assert.deepEqual(seated, { state: 'driven' })
  assert.deepEqual(loose, { state: 'backed-out', off: [0, 0, 3] })
  assert.deepEqual(stayed, { ...loose, leftBehind: true })
  assert.deepEqual(home, { state: 'driven', leftBehind: true })
})

test('after carrying a short screw the resolver and playback agree on the remaining push', () => {
  const p = design('carried-short', { ...threaded, frame: box([-10, -10, -12], [10, 10, -8]) })
  for (const advance of [4, 10]) {
    const sm = sampleOf(modelOf(p, [
      put('receiver', 'screw', { kind: 'place', dir: '+z', distance: 30 }, { short: 10 }),
      carry('install', 'put', '+x', 30),
      slide('advance', 'install', 'screw', '-z', advance, { returns: false }),
      on('home', 'push', 'advance', 'screw')
    ]))
    assert.deepEqual(codes(sm.problems.filter(x => !x.warning)), advance === 10 ? ['NOT_SHORT home'] : [])
    assert.equal(sm.nodes.get('home')?.instances[0]?.arrivals[0]?.distance, 10 - advance)
    assert.deepEqual(went(own(sm, 'advance', 'screw')), [[0, 0, 10], [0, 0, 10 - advance]])
    if (advance < 10) assert.deepEqual(went(own(sm, 'home', 'screw')), [[0, 0, 6], HOME])
  }
})
