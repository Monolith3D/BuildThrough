// Where a move begins: a unit picked up where it stands, and parts that wait in line before they are loaded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAt } from '../../core/motion.ts';
import { must, numAt } from '../../server/checked.ts';
import { operationIdentity, testing } from '../../server/joins/geometry.ts';
import { checkPhases, displacedOf, type Operation, operationSignature, type Phase, presentOf } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { add, type Box, sub, type Vec3 } from '../../server/joins/vec.ts';
import { blocking, box, codes, design, type Json, modelOf, movedBy, type Part, pageOf, place, planOf, played, round, sampleOf, went } from './joins_boxes.support.ts';

type Poses = Map<string, { offset: Vec3 }>;
/** Sweeps parts that only slide, by their boxes. */
async function sweep(boxOf: (id: string) => Box, movers: string[], present: string[], phases: Phase[], displaced: Map<string, Vec3> = new Map()): Promise<string> {
  const read = (measure: (gaps: number[]) => number) => async (poses: Poses, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => {
    const [a, b] = [m, c].map(boxOf) as [Box, Box], [x, y] = [m, c].map(id => poses.get(id)?.offset ?? [0, 0, 0]) as [Vec3, Vec3];
    return [`${m}|${c}`, measure([0, 1, 2].map(i => Math.max(numAt(a.min, i) + numAt(x, i) - numAt(b.max, i) - numAt(y, i), numAt(b.min, i) + numAt(y, i) - numAt(a.max, i) - numAt(x, i))))];
  }));
  return (await testing.sweepWith({ movers, present, displaced, phases, hinge: null, box: boxOf, turnsInto: new Set<string>(), deflects: () => false }, { measure: read(gaps => Math.hypot(...gaps.map(gap => Math.max(0, gap)))), depth: read(gaps => Math.max(0, Math.min(...gaps.map(gap => -gap)))) } as never)).status;
}

/** A pin loaded with a line of members, alone or in one batch between a clamp and a cover. A clamp that is `blind` keeps its written place, before the members that have to pass it. */
function queued(count: number, { mixed = false, spread = 12, blind = true } = {}) {
  const parts: Part[] = [box('pin', 'pin', 250, count * 2, [2, 2, count * 4 + 2]), ...Array.from({ length: count }, (_, i) => box(`member${i}`, `member${i}`, 250, i * 4, [2, 2, 2])), ...(mixed ? [box('clamp', 'clamp', 250, count * 4 + 4, [2, 2, 2]), box('cover', 'cover', 250, count * 4 + 8, [2, 2, 2])] : [])];
  const line: Json = { carrier: { occ: ['pin'] }, stack: Array.from({ length: count }, (_, i) => ({ occ: [`member${i}`] })), how: { kind: 'stack', dir: '+z', distance: 26, spread } }, put = (id: string): Json => ({ part: { occ: [id] }, how: place('+z', 26) });
  const project = design(parts), model = modelOf(project, [{ id: 'load', chapter: 'Load', base: { part: { occ: ['pin'] } }, inputs: mixed ? [{ ...put('clamp'), blind }, line, put('cover')] : [line] }, { id: 'carry', chapter: 'Install', verb: 'actuate', base: { result: 'load' }, motion: { kind: 'translate', dir: '+x', distance: 40 } }],
    mixed ? { load: { teaching: { batches: [[0, 1, 2]], magazine: false } } } : {});
  return { project, model, ops: must(sampleOf(model).operations.get('load'), 'the load') };
}
const waitsAt = (op: Operation, id: string): Vec3 => add(must(new Map(displacedOf(op)).get(id), id), op.frame);

for (const count of [3, 7]) test(`${count} parts in line go in one by one, checked where each one waits, and are carried on as one`, () => {
  const { project, model, ops } = queued(count), guide = played(model), page = pageOf(guide, 'js_load'), plan = planOf(page, project).parts;
  assert.equal(guide.pages.filter(own => own.id.startsWith('js_load')).length, 1);
  ops.forEach((op, i) => {
    const id = must(op.movers[0], 'the part'), { start, queue } = must(plan.get(`occ|${id}`), id), [from, to] = went(page, id);
    assert.deepEqual([start, queue?.feed.length, to], [i * 500, i, round(op.end.offset)]);
    assert.deepEqual(round(op.start.offset), round(add(from, [0, 0, queue?.offset ?? 0])), 'it is checked where the reader sees it wait');
    if (i) assert.ok(op.start.offset[2] - must(ops[i - 1], 'before').start.offset[2] + 2 >= 12 - 1e-6, '12 mm clear of the one before');
    for (const later of ops.slice(i + 1)) assert.deepEqual([presentOf(op).includes(must(later.movers[0], 'later')), round(waitsAt(op, must(later.movers[0], 'later')))], [true, round(later.start.offset)], 'and checked against those behind it');
  });
  assert.ok(pageOf(guide, 'js_carry').moves.every(({ how }) => !how.screw) && pageOf(guide, 'js_carry').order.length === 1);
});

test('in a mixed batch every part is checked against all that still wait, whichever input they come with', async () => {
  const { model, ops } = queued(3, { mixed: true }), clamp = must(ops[0], 'the clamp');
  assert.deepEqual([clamp.movers, queued(3, { mixed: true, blind: false }).ops.map(op => op.movers.join())], [['clamp'], ['member0', 'member1', 'member2', 'clamp', 'cover']], 'by itself the batch goes in from the seat outwards');
  assert.deepEqual(movedBy(played(model))[0], ['clamp cover member0 member1 member2']);
  assert.ok(ops.slice(0, -1).every(op => presentOf(op).includes('cover')));
  assert.deepEqual(round(waitsAt(clamp, 'cover')), round(must(ops.at(-1), 'the cover').start.offset));
  assert.equal(await sweep(id => must(sampleOf(model).sample.seat(id), id).box, clamp.movers, ['member0'], checkPhases(clamp), new Map(displacedOf(clamp))), 'collision', 'a part that waits in the way is met');
  const identities = [queued(3, { spread: 3 }), queued(3), queued(3, { mixed: true })].map(own => own.ops.map(op => operationIdentity(own.model.project, sampleOf(own.model), { key: 'test', solids: new Map(), missing: new Map() }, op)).join());
  assert.equal(new Set(identities).size, 3, 'how the parts wait is part of what was proven');
});

const lift = [{ from: 'start', at: [0, 0, 40] }, { from: 'start', at: [20, 0, 40] }, [0, 0, 60], [0, 0, 20]];
const picked = (via: unknown[] = lift, chapter = 'Fit', width = 20): GraphModel => modelOf(design([box('body', 'body', 100, 5, [width, 10, 10]), box('nut', 'nut', 100, 12, [2, 2, 2]), box('receiver', 'receiver', 0, 5, [2, 2, 2])]), [
  { id: 'prepare', chapter: 'Bench', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['nut'] }, how: place('+z', 10) }] }, { id: 'receiver', chapter, verb: 'given', parts: [{ occ: ['receiver'] }] }, { id: 'install', chapter, base: { result: 'receiver' }, inputs: [{ result: 'prepare', how: { kind: 'path', via } }] },
]);
const installOf = (model: GraphModel): Operation => must(sampleOf(model).operations.get('install')?.[0], 'the install');

test('a unit is picked up where it stands, in the same or a later chapter, and shown on every leg it is checked on', () => {
  for (const chapter of ['Bench', 'Fit']) {
    const model = picked(lift, chapter), op = installOf(model), pages = played(model).pages.filter(page => page.id.startsWith('js_install'));
    assert.deepEqual(op.start.offset, sampleOf(model).posesBefore.get('install')?.get('body'));
    assert.deepEqual(op.phases.map((ph, i) => round(sub(ph.to.offset, i < 2 ? op.start.offset : op.frame))), [[0, 0, 40], [20, 0, 40], [0, 0, 60], [0, 0, 20], [0, 0, 0]]);
    assert.deepEqual([pages.length, checkPhases(op).length], [5, 5]);
    pages.forEach((page, i) => { const { from, to } = must(op.phases[i], 'its leg'); assert.deepEqual(round(placeAt(page, 'occ|body', page.ms / 2).at), round(from.offset.map((v, k) => (v + numAt(to.offset, k)) / 2))); });
  }
});

test('a pickup does not depend on the size of the unit, and every written offset counts', () => {
  const op = installOf(picked()), wide = installOf(picked(lift, 'Fit', 80));
  assert.deepEqual([wide.start.offset, operationSignature(wide)], [op.start.offset, operationSignature(op)]);
  for (const via of [[{ from: 'start', at: [0, 0, 41] }, ...lift.slice(1)], [...lift.slice(0, 2), [0, 0, 61], [0, 0, 20]]]) assert.notEqual(operationSignature(installOf(picked(via))), operationSignature(op));
  for (const via of [[{ from: 'start', at: [0, 0, NaN] }], [{ from: 'other', at: [0, 0, 40] }], [[0, 0, 60], { from: 'start', at: [0, 0, 40] }], [{ from: 'start', at: [0, 0, 0] }]]) assert.ok(codes(sampleOf(picked(via)).problems).some(code => /^(BAD_DIRECTION|ZERO_MOVE)/.test(code)), JSON.stringify(via));
  assert.deepEqual(blocking(picked()), []);
});

test('an obstacle halfway up the pickup is met', async () => {
  const leg = must(checkPhases(installOf(picked())).at(-1), 'the lift'), cube = (at: Vec3): Box => ({ min: sub(at, [0.5, 0.5, 0.5]), max: add(at, [0.5, 0.5, 0.5]) });
  assert.deepEqual(await Promise.all([0, 10].map(aside => sweep(id => cube(id === 'block' ? add(leg.to.offset, [aside, 0, 20]) : [0, 0, 0]), ['body'], ['block'], [leg]))), ['collision', 'clear']);
});
