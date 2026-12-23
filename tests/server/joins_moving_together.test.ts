// Parts that move at the same time are checked against each other as the reader sees them move, not one after the other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { magazineQueuePlan } from '../../core/magazine-motion.ts';
import { must, numAt } from '../../server/checked.ts';
import { testing } from '../../server/joins/geometry.ts';
import { checkPhases, displacedOf, type Operation, presentOf } from '../../server/joins/operations.ts';
import type { Project } from '../../server/joins/project.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { add, sub, type Vec3 } from '../../server/joins/vec.ts';
import { blocking, box, design, type Json, modelOf, type Part, pageOf, place, played, sampleOf } from './joins_boxes.support.ts';

const small = (id: string, name: string, at: Vec3, size = 2, head?: Vec3): Part => ({ id, name, at, size: [size, size, size], ...(head ? { head } : {}) });
const atOnce = { fit: { teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } };
const fit = (base: string, inputs: Json[], more: Json = {}): Json => ({ id: 'fit', chapter: 'Fit', base: { part: { occ: [base] } }, inputs, ...more });
const input = (id: string, how: Json, more: Json = {}): Json => ({ part: { occ: [id] }, how, ...more });
const screwIn = (id: string, distance: number): Json => input(id, { kind: 'screw', distance });

type Pose = { offset: Vec3; angle?: number };
/** Exact distances, depths and common volumes of plain boxes, in place of the CAD kernel. */
function probeOf(project: Project, hinge: Operation['hinge'] = null) {
  const placed = (id: string, poses: Map<string, Pose>) => testing.poseBox(must(project.occ.get(id), id).box, poses.get(id)?.angle ? hinge : null, { angle: 0, ...poses.get(id) ?? { offset: [0, 0, 0] } });
  const each = <T>(poses: Map<string, Pose>, pairs: [string, string][], read: (laps: number[], volumes: number[]) => T) => new Map(pairs.map(([m, c]) => {
    const [a, b] = [placed(m, poses), placed(c, poses)], sides = [0, 1, 2];
    return [`${m}|${c}`, read(sides.map(i => Math.min(numAt(a.max, i), numAt(b.max, i)) - Math.max(numAt(a.min, i), numAt(b.min, i))), [a, b].map(own => sides.reduce((v, i) => v * (numAt(own.max, i) - numAt(own.min, i)), 1)))];
  }));
  return {
    measure: async (poses: Map<string, Pose>, pairs: [string, string][]) => each(poses, pairs, laps => Math.hypot(...laps.map(lap => Math.max(0, -lap)))),
    depth: async (poses: Map<string, Pose>, pairs: [string, string][]) => each(poses, pairs, laps => Math.max(0, Math.min(...laps))),
    common: async (poses: Map<string, Pose>, pairs: [string, string][]) => each(poses, pairs, (laps, volumes) => ({ volume: laps.reduce((v, lap) => v * Math.max(0, lap), 1), small: Math.min(...volumes) })),
  };
}
type Piece = ReturnType<typeof testing.piecesOf>[number];
const sweep = async (project: Project, { movers, op, phases }: Pick<Piece, 'movers' | 'op' | 'phases'>, hinge: Operation['hinge'] = null): Promise<string> => (await testing.sweepWith({ movers, present: presentOf(op), displaced: new Map(displacedOf(op)), phases, hinge,
  box: (id: string) => project.occ.get(id)?.box, turnsInto: new Set<string>(), deflects: () => false }, probeOf(project, hinge))).status;
const opsOf = (model: GraphModel, id = 'fit'): Operation[] => { assert.deepEqual(blocking(model), []); return must(sampleOf(model).operations.get(id), id); };
/** What the parts that move at once find when each pair is swept in relative motion. */
async function relative(parts: Part[], inputs: Json[]): Promise<string[]> {
  const project = design(parts), movers = parts.slice(1).map(p => p.id);
  const pieces = opsOf(modelOf(project, [fit(parts[0]?.id ?? '', inputs)], atOnce)).flatMap(op => testing.piecesOf(op)).filter(piece => presentOf(piece.op).length && presentOf(piece.op).every(id => movers.includes(id)));
  return Promise.all(pieces.map(piece => sweep(project, piece)));
}

test('parts that go in at once collide where their paths cross, and are not swept again where they stay apart', async () => {
  const cubes = (second: string): Part[] => [small('body', 'body', [0, 0, -50], 10), small('c1', 'cube', [10, 0, 0]), small('c2', second, [0, 10, 0])];
  const inputs = (dir: string): Json[] => [input('c1', place('-x', 20)), input('c2', place(dir, 20))];
  assert.deepEqual([await relative(cubes('block'), inputs('-y')), await relative(cubes('block'), inputs('+y')), await relative(cubes('cube'), inputs('-y'))], [['collision'], [], ['collision']], 'equal parts too');
});

test('they are swept at the speed they are played: a screw fast then slow, a placed part eased', async () => {
  // A quarter of the way through the screw is half way in and the cube a sixth: only there do they meet.
  assert.deepEqual(await relative([small('base', 'base', [0, 0, -50]), small('a', 'screw', [0, 0, 0], 0.2, [-1, 0, 0]), small('b', 'cube', [-10, 16.875, 0], 0.2)], [screwIn('a', 20), input('b', place('-y', 20))]), ['collision']);
  // They meet at the moment the screw slows down, between the steps of any even grid.
  assert.deepEqual(await relative([small('base', 'base', [0, 0, -50]), small('a', 'screw', [0, 0, 0], 0.01, [-1, 0, 0]), small('b', 'cube', [-5, 18.51851851851852, 0], 0.01)], [screwIn('a', 10), input('b', place('-y', 20))]), ['collision']);
});

test('a part that turns while it moves is swept on one clock', async () => {
  // A rod turns a quarter about its end while it comes down 20 mm. The stop is on that path a quarter of the way.
  const angle = 67.5 * Math.PI / 180, project = design([small('stop', 'stop', [49.9 * Math.cos(angle), 49.9 * Math.sin(angle), 15], 0.2), { id: 'rod', name: 'rod', at: [25, 0, 0], size: [50, 0.2, 0.2] }]);
  const op = must(opsOf(modelOf(project, [fit('stop', [input('rod', place('+z', 20, { rock: { axis: '+z', angle: 90, pivot: { part: { occ: ['rod'] }, at: [0, 0.5, 0.5] }, coupled: true } }))])]))[0], 'the rod');
  assert.equal(await sweep(project, { movers: op.movers, op, phases: checkPhases(op) }, op.hinge), 'collision');
});

test('parts that turn about one axis keep their distance only with the same progress', () => {
  const project = design([small('receiver', 'receiver', [0, 0, -30], 1), ...[-4, 4].map((y, i): Part => ({ id: `p${i}`, name: 'plate', at: [0, y, 0], size: [8, 2, 8] }))]);
  const meets = (point: Vec3 = [0, 0, 0], angle = 90, distance = 10): boolean => modelOf(project, [
    fit('receiver', [0, 1].map(i => input(`p${i}`, place('+z', i ? distance : 10, { rock: { axis: '+y', pivot: { part: { occ: [`p${i}`] }, point: i ? point : [0, 0, 0] }, angle: i ? angle : 90, coupled: true } })))),
    { id: 'install', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'fit', how: place('+z', 40) }] },
  ], atOnce).samples.some(sm => sm.problems.some(p => p.code === 'CONCURRENT_PATHS_MEET'));
  assert.deepEqual([meets(), meets([1, 0, 0]), meets([0, 0, 0], 45), meets([0, 0, 0], 90, 5)], [false, true, true, true]);
});

test('parts turned with their unit keep the order they are checked in', () => {
  const at: [string, Vec3][] = [['a', [10, 0, 0]], ['b', [0, 10, 0]], ['c', [50, 0, 0]], ['d', [100, 100, 0]]], from = (id: string, dir: string): Json => input(id, place(dir, 20));
  const guide = played(modelOf(design([small('base', 'base', [0, 0, -50]), ...at.map(([id, p]) => small(id, id, p))]), [fit('base', [from('c', '-x'), from('a', '-x'), from('b', '-y'), from('d', '-y')], { workingFrame: { axis: '+z', angle: 90, pivot: { part: { occ: ['base'] }, at: [0.5, 0.5, 0.5] } } })], { fit: { teaching: { batches: [[0, 1], [2, 3]], concurrent: [[0, 1]] } } }));
  const order = pageOf(guide, 'js_fit').moves.filter(move => move.from).flatMap(move => move.parts);
  assert.ok(order.indexOf('occ|c') < order.indexOf('occ|a') && order.indexOf('occ|b') < order.indexOf('occ|d'), order.join(' '));
});

test('a line of loose parts is checked where it waits, and refused where it would be fed past its seat', () => {
  const load = (carrier: string, distance: number, pieces: string[], base: Json): Json => ({ id: 'load', chapter: 'Load', base, inputs: [{ carrier: { occ: [carrier] }, stack: pieces.map(id => ({ occ: [id] })), how: { kind: 'stack', dir: '+z', distance, spread: 3 } }] });
  const project = design([box('carrier', 'carrier', 5, -1.5, [30, 10, 4]), small('q1', 'cube', [0, 0, 0]), small('q2', 'cube', [10, 0, 0])]);
  const ops = opsOf(modelOf(project, [load('carrier', 30, ['q1', 'q2'], { part: { occ: ['carrier'] } })]), 'load').filter(op => op.stack).sort((a, b) => a.sub - b.sub), first = ops.map(op => must(op.stack?.unstaged, 'where it waits'));
  const line = must(magazineQueuePlan(ops.map((op, i) => ({ travel: sub(op.end.offset, first[i] as Vec3), boxes: op.movers.map(id => { const { box: own } = must(project.occ.get(id), id); return [add(own.min, first[i] as Vec3), add(own.max, first[i] as Vec3)] as const; }) })), 3), 'the line').map(({ offset }) => offset);
  assert.deepEqual([line, ops.map((op, i) => sub(op.start.offset, first[i] as Vec3))], [[0, 5], [[0, 0, 0], [0, 0, 5]]], 'side by side, the second still waits further out');
  // On a 1 mm approach a 3 mm spread would feed the second piece past its seat.
  const rail = design([small('base', 'base', [0, 0, 0], 0.2), small('stop', 'stop', [10, 0, -2], 0.2), small('a', 'a', [0, 0, 0], 0.2), small('b', 'b', [10, 0, 0], 0.2), box('rail', 'rail', 5, 0, [12, 0.4, 0.4])]);
  assert.ok(blocking(modelOf(rail, [{ id: 'given', verb: 'given', parts: [{ occ: ['base', 'stop', 'rail'] }], workingFrame: { axis: '+y', angle: 90, pivot: { part: { occ: ['base'] }, at: [0.5, 0.5, 0.5] } } }, load('rail', 1, ['a', 'b'], { result: 'given' })])).includes('STACK_FEED_OVERSHOOT load'));
});

test('parts pushed home together are swept against what stands still, not against each other', async () => {
  const pushed = async (short: number, obstacle = false): Promise<{ found: string[]; ops: Operation[] }> => {
    const project = design([box('carrier', 'carrier', 0, -2, [20, 20, 2]), small('first', 'first', [0, 0, 0]), small('second', 'second', [0, 0, 2]), ...(obstacle ? [small('obstacle', 'obstacle', [0, 0, 2.5])] : [])]);
    const ops = opsOf(modelOf(project, [fit('carrier', [...(obstacle ? [input('obstacle', place('+x', 20))] : []), input('first', place('+z', 20), { short: 5 }), input('second', place('+z', 20), { short })]), { id: 'push', verb: 'push', chapter: 'Fit', base: { result: 'fit' }, parts: [{ occ: ['first', 'second'] }] }]), 'push');
    return { ops, found: await Promise.all(ops.flatMap(op => testing.piecesOf(op)).map(piece => sweep(project, piece))) };
  };
  const together = await pushed(5), blocked = await pushed(5, true), apart = await pushed(10);
  assert.ok(together.found.every(status => status === 'clear') && together.ops.every(op => presentOf(op).includes('carrier')));
  assert.ok(blocked.found.includes('collision'));
  assert.ok(apart.ops.some(op => op.concurrent?.length), 'at different speeds they are');
});
