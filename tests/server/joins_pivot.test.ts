// The point a part turns about, written as a fraction of the part's own bounds or as a point in its CAD.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import type { WorkingFrame } from '../../server/joins/model.ts';
import { resizedSeat, type Sample, type Seat } from '../../server/joins/project.ts';
import { physicalRotation } from '../../server/joins/resolve.ts';
import { type Box, boxCenter, transformBox, transformPoint, type Vec3 } from '../../server/joins/vec.ts';
import type { Problem } from '../../server/joins/model.ts';
import { box, design, graphOf, type Json, modelOf, place, sampleOf, shapeProblems } from './joins_boxes.support.ts';

const quarter: WorkingFrame = { axis: '+y', angle: 90, pivot: { part: { occ: ['plate'] }, at: [0.25, 0.5, 0] } }, project = design([box('plate', 'plate'), box('rail', 'rail', 0, -200)]);
const joins = [{ id: 'sheet', verb: 'given', parts: ['plate'], chapter: 'Bench', workingFrame: quarter }] as unknown as Json[];
const at = (x: number, y: number, z: number): number[][] => [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
/** The build with its plate given these bounds in its own CAD and placed like this. */
function seated(local: Box, world: number[][]): { sample: Sample; seat: Seat & { local: Box } } {
  const seat = { local, world, box: transformBox(world, local), center: transformPoint(world, boxCenter(local)), fastener: null }, own = must(project.samples[0], 'the build');
  return { seat, sample: { ...own, seat: id => id === 'plate' ? seat : own.seat(id) } };
}
/** How a plate given like that is turned, and what is said about it. */
function turned(sample: Sample, frame: WorkingFrame) {
  const problems: Problem[] = [], rotation = must(physicalRotation(project, graphOf(joins), sample, frame, ['plate'], 'sheet', problems), 'its turn');
  return { ...rotation, said: problems.map(p => [p.code, p.warning]) };
}
const near = (a: readonly number[], b: readonly number[]): void => { assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? 0)) < 1e-3), `${a.join()} is not ${b.join()}`); };
const small = seated({ min: [250, 0, 0], max: [500, 100, 2] }, at(-250, 50, 20)), large = seated({ min: [600, 0, 0], max: [1200, 100, 2] }, at(-775, 50, 20));

test('a pivot is one fraction inside the part or one point, never both', () => {
  const said = (pivot: Json): number[] => { const frame = { axis: '+x', angle: 90, pivot }; return [{ id: 'sheet', verb: 'given', parts: ['plate'], workingFrame: frame }, { id: 'fit', base: { part: 'rail' }, inputs: [{ part: 'plate', how: place('+z', 20, { align: frame }) }] }].map(join => shapeProblems(join).filter(p => p.code === 'BAD_SHAPE').length); };
  for (const fraction of [[0, 0.5, 1], [0.5, 0.5, 0]]) assert.deepEqual(said({ part: 'plate', at: fraction }), [0, 0]);
  for (const pivot of [{ at: [-0.01, 0.5, 0] }, { at: [0.5, 1.01, 0] }, { at: [0, 0, NaN] }, { at: [0, Infinity, 0] }, { at: [0, 0] }, { at: ['0', 0, 0] }, { at: [0, 0, 0], point: [0, 0, 0] }, {}]) assert.ok(said({ part: 'plate', ...pivot }).every(n => n > 0), JSON.stringify(pivot));
});

test('a fraction stays at the same place of a part whose CAD is another size, while a point turns where it is written', () => {
  for (const { sample, seat } of [small, large]) {
    const { said, local, matrix, pivot } = turned(sample, quarter), { min, max } = seat.local;
    assert.deepEqual(said, []);
    near(local, [min[0] + 0.25 * (max[0] - min[0]), 50, 0]);
    near(transformPoint(matrix, pivot), pivot);
    near(turned(sample, { ...quarter, pivot: { part: { occ: ['plate'] }, at: [0.5, 0.5, 0] } }).pivot, [seat.center[0], seat.center[1], seat.box.min[2]]);
    const flat = transformBox(must(sampleOf(modelOf(project, joins, {}, [sample])).frames.get('sheet#0')?.rotation, 'its turn').matrix, seat.box);
    assert.ok(Math.abs(flat.max[0] - flat.min[0] - 2) < 1e-6, 'a quarter about y stands the plate up');
  }
  const point: WorkingFrame = { ...quarter, pivot: { part: { occ: ['plate'] }, point: [312.5, 50, 0] } };
  near(turned(large.sample, point).local, [312.5, 50, 0]);
  assert.deepEqual([turned(small.sample, point).said, turned(large.sample, point).said], [[], [['PIVOT_OFF_PART', true]]], 'and is warned about where it misses the part');
});

test('a part that lies turned or aslant keeps its own bounds, resized too', () => {
  const local: Box = { min: [10, 20, 30], max: [260, 120, 32] }, c = Math.SQRT1_2;
  for (const world of [[[0, -1, 0, 70], [1, 0, 0, 80], [0, 0, 1, 90], [0, 0, 0, 1]], [[c, -c, 0, 70], [c, c, 0, 80], [0, 0, 1, 90], [0, 0, 0, 1]]]) {
    const { sample, seat } = seated(local, world), { said, local: own, pivot } = turned(sample, quarter);
    assert.deepEqual(said, []);
    near(own, [72.5, 70, 30]);
    near(pivot, transformPoint(world, [72.5, 70, 30]));
    const by = (v: Vec3): Vec3 => v.map(n => n + 10) as Vec3, moved = must(resizedSeat(seat, { min: by(seat.box.min), max: by(seat.box.max) }, [10, 10, 10]).local, 'its bounds');
    near([...moved.min, ...moved.max], [...local.min, ...local.max]);
  }
});
