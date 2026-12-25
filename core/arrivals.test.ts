// How pieces go in when a page only names them: what is one thing, what goes after what, and where the next one waits.
// Run: node --test core/arrivals.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bodiesOf, crissCross, slotsOf, waitsOf, type BoxOf } from './arrivals.ts';
import { must } from './checked.ts';
import { BuildGuide, GUIDE_FORMAT, type GuidePage, type PageMove, type Vec } from './guide.ts';

type Point = [number, number];
const corners: Point[] = [[-20, -20], [20, -20], [20, 20], [-20, 20]], out: Vec = [0, 0, 30];
/** Washers w0, w1.., screws s0, s1.. and feet f0, f1.. at holes of a plate, and the plate itself. A washer is 8 wide and 1 high, a screw 6 wide with its tip 10 under the plate's face, a foot 20 wide and higher than the head of its screw. */
const boxOf = (holes: readonly Point[]): BoxOf => (part, { at }) => {
  const [x, y] = part === 'plate' ? [0, 0] as Point : must(holes[Number(part.slice(1))], part), [half, low, high] = part === 'plate' ? [40, -5, 0] as const : part.startsWith('w') ? [4, 0, 1] as const : part.startsWith('f') ? [10, -2, 8] as const : [3, -10, 4] as const;
  return [[x - half + at[0], y - half + at[1], low + at[2]], [x + half + at[0], y + half + at[1], high + at[2]]];
};
interface Asked { moves: [parts: string[], from?: Vec, how?: PageMove['how']][]; order?: string[][]; shows?: string[]; follows?: true }
function pages(asked: readonly Asked[], units: Record<string, string[]> = {}) {
  const parts = [...new Set([...asked.flatMap(({ moves, shows = [] }) => [...moves.flatMap(([own]) => own), ...shows]), ...Object.values(units).flat()])], lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(part => parts.indexOf(part))) - 1;
  const own = asked.map(({ moves, order, shows = [], follows }, i): GuidePage => ({ id: `p${i}`, stage: 0, title: '', ms: 500, lead: 0, shows: list([...new Set([...shows, ...moves.flatMap(([of]) => of)])]), moving: list(moves.flatMap(([of]) => of)), lay: moves.map(([of, from = out]) => ({ of: list(of), at: from })),
    moves: moves.map(([of, from = out, how]) => ({ of: list(of), start: 0, ms: 500, from, to: [0, 0, 0], ...(how ? { how } : {}) })), ...(order ? { order: order.map(list) } : {}), ...(follows ? { follows } : {}) }));
  return new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists, atoms: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages: own, carts: Object.entries(units).map(([id, of]) => ({ id, unit: true, at: [[0, list(of), null]] })) }, { config: {}, has: () => true }).pages;
}
const goesIn = (asked: Asked, holes = corners): string[] => { const [page] = pages([asked]), own = must(page, 'a page'); return slotsOf(own, bodiesOf(own, boxOf(holes))).map(slot => slot.flatMap(({ parts }) => parts).join('+')); };
const waits = (screw: Vec, gap?: number): number => { const [page] = pages([{ moves: [[['w0']], [['s0'], screw, { screw: true, ...(gap === undefined ? {} : { gap }) }]] }]), own = must(page, 'a page'), all = waitsOf(slotsOf(own, bodiesOf(own, boxOf(corners)))); return must([...all].find(([{ parts }]) => parts.includes('s0')), 'the screw')[1].offset; };

test('a washer goes in before its screw, one hole is finished before the next, and four holes go across, whatever order they are named in', () => {
  const four = ['s0', 's1', 's2', 's3'], turned = { screw: true } as const, named: Asked['moves'] = [[four, out, turned], [['w0', 'w1', 'w2', 'w3']]];
  assert.deepEqual(goesIn({ moves: named }), ['w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3']);
  assert.deepEqual(goesIn({ moves: [[['plate']], [four, out, turned]] }), ['plate', 's0', 's2', 's1', 's3'], 'a plate the screws go through goes in where it is named');
  assert.deepEqual(goesIn({ moves: [[four]] }), four, 'pins and inserts are no bolt pattern');
  assert.deepEqual([['f0', 's0'], ['s0', 'f0']].map(([a, b]) => goesIn({ moves: [[[a as string], out, turned], [[b as string], out, turned]] })), [['f0', 's0'], ['s0', 'f0']], 'a foot around the head of its screw goes in where it is named');
  assert.deepEqual(goesIn({ moves: named, order: [['w1', 'w0']] }), ['w0+w1', 's0', 's1', 'w2', 's2', 'w3', 's3'], 'an order of the page comes first, one list together');
});

test('a row goes from one end to the other, two diagonal corners of a motor come first, another triangle stays as named', () => {
  const screws = (n: number): Asked => ({ moves: [[Array.from({ length: n }, (_, i) => `s${i}`), out, { screw: true }]] });
  assert.deepEqual(goesIn(screws(4), [[24, 0], [-8, 0], [8, 0], [-24, 0]]), ['s0', 's2', 's1', 's3']);
  assert.deepEqual(goesIn(screws(3), [[0, 0], [31, 0], [0, 31]]), ['s1', 's2', 's0']);
  assert.deepEqual(goesIn(screws(3), [[0, -25], [16, 3], [-16, 3]]), ['s0', 's1', 's2']);
});

test('a screw waits 12 mm clear of its washer, and stays where the page puts it when that is clear already', () => {
  assert.deepEqual([out, [0, 0, 42], [0, 0, 43], [0, 0, 60]].map(from => waits(from as Vec)), [23, 11, 0, 0]);
  assert.deepEqual([waits([0, 0, 43], 6), waits([0, 0, 60], 0)], [4, 0], 'a distance the page names is kept');
});

test('what was built or seen together before moves as one thing, a washer and a screw that only now arrive do not', () => {
  const both: Asked = { moves: [[['w0', 's0'], out, { screw: true }]] }, bodies = (asked: readonly Asked[], units = {}): number => { const page = must(pages(asked, units).at(-1), 'a page'); return bodiesOf(page, boxOf(corners)).length; };
  assert.equal(bodies([{ moves: [[['plate']]] }, both]), 2);
  assert.equal(bodies([{ moves: [[['plate']]] }, both], { shaft: ['w0', 's0'] }), 1, 'a unit of an earlier page, though a copy of it was shown');
  assert.equal(bodies([{ moves: [[['plate']]], shows: ['w0', 's0'] }, both]), 1);
  assert.deepEqual([[[['w0', 's0']]], [[['w0']], [['s0']]], [[['f0', 'w1']]]].map(moves => bodies([{ moves } as Asked])), [1, 2, 2], 'solids of one move that sit inside each other are one part');
});

test('the order of a pattern: pairs of opposites, a star from six on, the middle first', () => {
  const ring = (n: number): Point[] => Array.from({ length: n }, (_, i) => [Math.cos(2 * Math.PI * i / n) * 30, Math.sin(2 * Math.PI * i / n) * 30]), wrong = (points: readonly Point[], order: readonly number[]): boolean => crissCross(order.map(i => must(points[i], 'a point'))).violations > 0;
  assert.deepEqual([[0, 1, 2, 3, 4, 5], [0, 3, 4, 1, 2, 5]].map(order => wrong(ring(6), order)), [true, false]);
  assert.deepEqual([[0, 4, 2, 6, 1, 5, 3, 7], [0, 4, 1, 5, 2, 6, 3, 7]].map(order => wrong(ring(8), order)), [false, true], 'the second pair beside the first is not across');
  const { suggested } = crissCross(ring(8));
  assert.deepEqual([suggested[0], wrong(ring(8), suggested)], [0, false]);
  assert.deepEqual(crissCross([[-20, -20], [20, -20], [0, 0], [20, 20], [-20, 20]]).suggested, [2, 0, 3, 1, 4]);
  assert.equal(wrong([[-30, -10], [0, -10], [30, -10], [30, 10], [0, 10], [-30, 10]], [0, 3, 1, 4, 2, 5]), false, 'three a side');
  assert.equal(crissCross([[0, 0], [10, 0.5], [20, -0.5], [30, 0]]).row, true);
});
