// How pieces go in when a page only names them: what is one thing, what goes after what, and where the next one waits.
// Run: node --test core/arrivals.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bodiesOf, crissCross, slotsOf, waitsOf, type BoxOf } from './arrivals.ts';
import { must } from './checked.ts';
import { BuildGuide, GUIDE_FORMAT, type GuidePage, type PageMove, type Vec } from './guide.ts';
import { inOneChannel, widthOf, type Outline } from './outlines.ts';

type Point = [number, number];
const corners: Point[] = [[-20, -20], [20, -20], [20, 20], [-20, 20]], out: Vec = [0, 0, 30];
/** Washers w0, w1.., hexagonal nuts n0.., screws s0.., feet f0.. and housings h0.. with a bearing r0.. inside at holes of a plate, and the plate itself: how far each reaches from its hole in x and y, and from where to where in z. The tip of a screw is 10 under the plate's face and ends inside the base, a foot is higher than the head of its screw. */
const SHAPES: Record<string, readonly [x: number, y: number, low: number, high: number]> = { p: [40, 40, -5, 0], b: [40, 40, -20, 0], w: [4, 4, 0, 1], n: [3.175, 2.75, 0, 2.4], f: [10, 10, -2, 8], h: [12, 12, -6, 6], r: [5, 5, 1, 4], s: [2.75, 2.75, -10, 4] };
const boxOf = (holes: readonly Point[]): BoxOf => (part, { at }) => {
  const [x, y] = part === 'plate' || part === 'base' ? [0, 0] as Point : must(holes[Number(part.slice(1))], part), [halfX, halfY, low, high] = must(SHAPES[part.charAt(0)], part);
  return [[x - halfX + at[0], y - halfY + at[1], low + at[2]], [x + halfX + at[0], y + halfY + at[1], high + at[2]]];
};
/** `held`: how high everything stands on the page, and where its moves end. */
interface Asked { moves: [parts: string[], from?: Vec, how?: PageMove['how'], to?: Vec, start?: number][]; order?: string[][]; shows?: string[]; follows?: true; held?: number }
/** `units`: what each holds from the first page on, from the second, and so on. */
function pages(asked: readonly Asked[], units: Record<string, string[][]> = {}) {
  const parts = [...new Set([...asked.flatMap(({ moves, shows = [] }) => [...moves.flatMap(([own]) => own), ...shows]), ...Object.values(units).flat(2)])], lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(part => parts.indexOf(part))) - 1;
  const own = asked.map(({ moves, order, shows = [], follows, held = 0 }, i): GuidePage => ({ id: `p${i}`, stage: 0, title: '', ms: 500, lead: 0, shows: list([...new Set([...shows, ...moves.flatMap(([of]) => of)])]), moving: list(moves.flatMap(([of]) => of)), lay: [...(held ? [{ of: list(shows), at: [0, 0, held] as Vec }] : []), ...moves.flatMap(([of, from = out, , , start = 0]) => start ? [] : [{ of: list(of), at: from }])],
    moves: moves.map(([of, from = out, how, to = [0, 0, held], start = 0]) => ({ of: list(of), start, ms: 500, from, to, ...(how ? { how } : {}) })), ...(order ? { order: order.map(list) } : {}), ...(follows ? { follows } : {}) }));
  return new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists, atoms: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages: own, carts: Object.entries(units).map(([id, of]) => ({ id, unit: true, at: of.map((held, i): [number, number, null] => [i, list(held), null]) })) }, { config: {}, has: () => true }).pages;
}
const slots = (asked: readonly Asked[], holes = corners): string[] => { const own = must(pages(asked).at(-1), 'a page'); return slotsOf(own, bodiesOf(own, boxOf(holes))).map(slot => slot.flatMap(({ parts }) => parts).join('+')); };
const goesIn = (asked: Asked, holes = corners): string[] => slots([asked], holes);
const waits = (screw: Vec, gap?: number): number => { const [page] = pages([{ moves: [[['w0']], [['s0'], screw, { screw: true, ...(gap === undefined ? {} : { gap }) }]] }]), own = must(page, 'a page'), all = waitsOf(slotsOf(own, bodiesOf(own, boxOf(corners)))); return must([...all].find(([{ parts }]) => parts.includes('s0')), 'the screw')[1].offset; };

test('a washer goes in before its screw, one hole is finished before the next, and four holes go across, whatever order they are named in', () => {
  const four = ['s0', 's1', 's2', 's3'], turned = { screw: true } as const, named: Asked['moves'] = [[four, out, turned], [['w0', 'w1', 'w2', 'w3']]];
  assert.deepEqual(goesIn({ moves: named }), ['w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3']);
  assert.deepEqual(goesIn({ moves: [[['plate']], [four, out, turned]] }), ['plate', 's0', 's2', 's1', 's3'], 'a plate the screws go through goes in where it is named');
  for (const under of ['plate', 'base']) for (const moves of [[...named, [[under]]], [[['s2'], out, turned], [[under]], [['s1', 's3', 's0'], out, turned]], [[four, out, turned], [[under]], [['w3', 'w1']]]] as Asked['moves'][]) {
    const order = goesIn({ moves });
    assert.deepEqual([order[0], order.filter(id => id.startsWith('s')).map(id => Number(id.slice(1)) % 2)], [under, order.indexOf('s0') < order.indexOf('s1') ? [0, 0, 1, 1] : [1, 1, 0, 0]], `${under}: ${order.join(' ')}`);
  }
  assert.deepEqual(goesIn({ moves: [[four]] }), four, 'pins and inserts are no bolt pattern');
  assert.deepEqual([['f0', 's0'], ['s0', 'f0']].map(([a, b]) => goesIn({ moves: [[[a as string], out, turned], [[b as string], out, turned]] })), [['f0', 's0'], ['s0', 'f0']], 'a foot around the head of its screw goes in where it is named');
  for (const own of [['h0', 'r0'], ['r0', 'h0'], ['s0', 'r0'], ['r0', 's0'], ['w0', 's0']]) assert.deepEqual(goesIn({ moves: own.map(id => [[id]]) }), own, 'nothing is sure, so the page has it its way');
  assert.deepEqual(goesIn({ moves: [[['s0']], [['w0']]] }), ['w0', 's0'], 'a thin ring under the end of something longer is the washer of a screw, whoever calls it one');
  assert.deepEqual(goesIn({ moves: named, order: [['w1', 'w0']] }), ['w0+w1', 's0', 'w2', 's2', 's1', 'w3', 's3'], 'an order of the page comes first, one list together, and the four holes still go across');
  assert.deepEqual(goesIn({ moves: [0, 1, 2, 3].map(i => [[`n${i}`, `s${i}`], out, turned]) }), ['n0', 's0', 'n2', 's2', 'n1', 's1', 'n3', 's3'], 'a hexagonal nut is as round as its screw');
  const tight = Array.from({ length: 12 }, (_, i): Point => [Math.cos(i * Math.PI / 6) * 16, Math.sin(i * Math.PI / 6) * 16]), order = goesIn({ moves: [[tight.map((_, i) => `s${i}`), out, turned], [tight.map((_, i) => `w${i}`)]] }, tight);
  assert.deepEqual([order.length, order.slice(0, 4), order.every((id, i) => i % 2 === 1 || order[i + 1] === id.replace('w', 's'))], [24, ['w0', 's0', 'w6', 's6'], true], 'round washers of a tight ring are pieces of their own, though their square outlines overlap');
});

test('what the page before already showed goes in one hole after another too, and only a push on what stands there goes at once', () => {
  const [ws, ss] = ['w', 's'].map(kind => corners.map((_, i) => kind + String(i))) as [string[], string[]], whole: Asked = { moves: [[['plate']]], shows: [...ws, ...ss] }, turned = { screw: true } as const;
  assert.deepEqual(slots([whole, { moves: [[ws], [ss, out, turned]] }]), ['w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3'], 'a picture of the whole is no assembly step');
  assert.deepEqual(slots([whole, { moves: [[ss, [0, 0, 5], turned]] }]), ['s0', 's2', 's1', 's3'], 'screws driven home');
  assert.deepEqual(slots([{ moves: [[ss, out, turned]], held: 5 }, { moves: [[ss, [0, 0, 5], turned]] }]), ['s0', 's2', 's1', 's3'], 'screws put in short on one page and driven home on the next');
  assert.deepEqual(slots([whole, { moves: [[ss, [0, 0, 12]]] }]), ss, 'screws that start less far out than they are long, though the page does not call them screws');
  assert.deepEqual(slots([{ moves: [[['plate']], [ws]] }, { moves: [[ws, [0, 0, 5]]] }]), ['w0+w1+w2+w3']);
  assert.deepEqual(slots([whole, { moves: [[ws, [0, 0, 70]], [ss, [0, 0, 70], turned]], held: 40, shows: ['plate'] }]), ['w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3'], 'onto a plate that is held up');
  assert.deepEqual(slots([{ moves: [[['f0']], [['s0'], out, turned]] }, { moves: [[['f0'], [0, 0, 5]], [['s0'], [0, 0, 4], turned, [0, 0, 0], 500], [['s0'], [0, 0, 9], undefined, [0, 0, 4]]] }]), ['f0+s0'], 'a screw that first slides along with its foot, then turns in, goes with it');
});

test('screws a finished unit still holds short are driven home one after another, across', () => {
  const ss = corners.map((_, i) => `s${i}`), own = must(pages([{ moves: [[['plate']], [ss, out, { screw: true }]], held: 5 }, { shows: ['plate'], moves: [[ss, [0, 0, 5], { screw: true }]] }], { bracket: [['plate', ...ss]] }).at(-1), 'a page');
  assert.deepEqual(slotsOf(own, bodiesOf(own, boxOf(corners))).map(slot => slot.flatMap(({ parts }) => parts).join('+')), ['s0', 's2', 's1', 's3']);
});

test('what a unit holds moves as one thing only when nothing of the unit stays behind, and what went in earlier slides on together in one move', () => {
  const ws = corners.map((_, i) => `w${i}`), ss = corners.map((_, i) => `s${i}`), turned = { screw: true } as const, five: Vec = [0, 0, 5], short: Asked = { moves: [[['plate']], [ws], [ss, out, turned]], held: 5 }, units = { bracket: [['plate', ...ws, ...ss]] };
  const last = (page: Asked): string[] => { const own = must(pages([short, page], units).at(-1), 'a page'); return slotsOf(own, bodiesOf(own, boxOf(corners))).map(slot => slot.flatMap(({ parts }) => parts).join('+')); };
  assert.deepEqual([last({ shows: ['plate'], moves: [[ws, five], [ss, five, turned]] }), last({ moves: [[['plate', ...ws, ...ss], five]] }).length], [[0, 2, 1, 3].map(i => `w${i}+s${i}`), 1]);
  assert.deepEqual(slots([{ moves: [[ws]] }, { moves: [[['f0']]] }, { shows: ['f0'], moves: [[ws, [0, 0, 60]]] }]), ['w0+w1+w2+w3']);
});

test('pieces that move a little or a lot off a straight line are still seen for what they are', () => {
  const tight = Array.from({ length: 12 }, (_, i): Point => [Math.cos(i * Math.PI / 6) * 16, Math.sin(i * Math.PI / 6) * 16]), order = goesIn({ moves: [[tight.map((_, i) => `s${i}`), [0.63, 0, 30], { screw: true }], [tight.map((_, i) => `w${i}`), [0.63, 0, 30]]] }, tight);
  assert.deepEqual([order.length, order.every((id, i) => i % 2 === 1 || order[i + 1] === id.replace('w', 's'))], [24, true], 'a tight ring, 1.2 degrees off');
  const page = must(pages([{ moves: [[['bar', 'clip'], [20, 0, 20]]] }]).at(-1), 'a page'), lying: BoxOf = (part, { at }) => { const [x, y, z, a, b, c] = part === 'bar' ? [0, 0, 0, 50, 5, 2.5] : [5, 0, 5, 5, 5, 2.5]; return [[x - a + at[0], y - b + at[1], z - c + at[2]], [x + a + at[0], y + b + at[1], z + c + at[2]]]; };
  assert.equal(bodiesOf(page, lying).length, 1, 'a clip on a bar goes along with it, also slantwise');
  const slant: Vec = [0.5, 0.5, Math.SQRT1_2], bar: Outline = [[-50, -5, -2.5], [50, 5, 2.5]], screw: Outline = [[22, 22, -5], [28, 28, 5]];
  assert.deepEqual([inOneChannel(bar, screw, slant), inOneChannel(screw, bar, slant)], [false, false], 'whichever is asked first');
  assert.equal(widthOf([[0, 0, 0], [10, 10, 10]], [1, 1, 1].map(v => v / Math.sqrt(3)) as Vec).toFixed(1), '16.3', 'a cube along its own diagonal');
});

test('a row goes from one end to the other, two diagonal corners of a motor come first, another triangle stays as named', () => {
  const screws = (n: number): Asked => ({ moves: [[Array.from({ length: n }, (_, i) => `s${i}`), out, { screw: true }]] });
  assert.deepEqual(goesIn(screws(4), [[24, 0], [-8, 0], [8, 0], [-24, 0]]), ['s0', 's2', 's1', 's3']);
  assert.deepEqual(goesIn(screws(3), [[0, 0], [31, 0], [0, 31]]), ['s1', 's2', 's0']);
  assert.deepEqual(goesIn(screws(3), [[0, -25], [16, 3], [-16, 3]]), ['s0', 's1', 's2']);
});

test('washers that a page put on their screws go in with them, hole by hole, whatever move they are named in', () => {
  const [ws, ss] = ['w', 's'].map(kind => corners.map((_, i) => kind + String(i))) as [string[], string[]], high: Vec = [0, 0, 60], turned = { screw: true } as const, put: Asked = { moves: [[ws, high], [ss, high, turned]], held: 12 }, pairs = [0, 2, 1, 3].map(i => `w${i}+s${i}`);
  const goes = (moves: Asked['moves']): string[] => slots([put, { moves }]).map(slot => slot.split('+').sort((a, b) => a < b ? 1 : -1).join('+'));
  assert.deepEqual(goes([[ws, [0, 0, 12]], [ss, [0, 0, 12], turned]]), pairs, 'the washers in a move of their own');
  assert.deepEqual(goes(corners.flatMap((_, i): Asked['moves'] => [[[`w${i}`], [0, 0, 12]], [[`s${i}`], [0, 0, 12], turned]])), pairs, 'each in its own, less far than the screw is long');
});

test('a pattern on a tilted plane goes across like one on a flat plate', () => {
  const page = must(pages([{ moves: [[['s0', 's1', 's2', 's3'], [21, 21, 0], { screw: true }]] }]).at(-1), 'a page'), order = (centres: Vec[], from: Vec = [21, 21, 0]): string[] => { const own = must(pages([{ moves: [[centres.map((_, i) => `s${i}`), from, { screw: true }]] }]).at(-1), 'a page'), cube: BoxOf = (part, { at }) => { const c = must(centres[Number(part.slice(1))], part); return [c.map((v, i) => v - 3 + (at[i] ?? 0)), c.map((v, i) => v + 3 + (at[i] ?? 0))]; }; return slotsOf(own, bodiesOf(own, cube)).map(slot => slot.flatMap(({ parts }) => parts).join('+')); };
  assert.equal(page.moving.length, 4);
  assert.deepEqual(order([[-10, 10, -20], [10, -10, -20], [10, -10, 20], [-10, 10, 20]]), ['s0', 's2', 's1', 's3']);
  assert.deepEqual(order([[0, 0, 0], [21.92, 0, -21.92], [0, 31, 0]], [21, 0, 21]), ['s1', 's2', 's0'], 'the diagonal pair of a motor first');
});

test('screws in two planes are two pairs, however they lie to each other', () => {
  const own = must(pages([{ moves: [[['s0', 's1', 's2', 's3'], out, { screw: true }]] }]).at(-1), 'a page'), at: Vec[] = [[0, 0, -3], [0, 20, -3], [10, 0, 27], [10, 20, 27]], cube: BoxOf = (part, { at: by }) => { const c = must(at[Number(part.slice(1))], part); return [c.map((v, i) => v - 3 + (by[i] ?? 0)), c.map((v, i) => v + 3 + (by[i] ?? 0))]; };
  assert.deepEqual(slotsOf(own, bodiesOf(own, cube)).map(slot => slot.flatMap(({ parts }) => parts).join('+')), ['s0', 's1', 's2', 's3']);
});

test('a screw waits 12 mm clear of its washer, and stays where the page puts it when that is clear already', () => {
  assert.deepEqual([out, [0, 0, 42], [0, 0, 43], [0, 0, 60]].map(from => waits(from as Vec)), [23, 11, 0, 0]);
  assert.deepEqual([waits([0, 0, 43], 6), waits([0, 0, 60], 0)], [4, 0], 'a distance the page names is kept');
});

test('what was built or seen together before moves as one thing, a washer and a screw that only now arrive do not', () => {
  const both: Asked = { moves: [[['w0', 's0'], out, { screw: true }]] }, bodies = (asked: readonly Asked[], units = {}): number => { const page = must(pages(asked, units).at(-1), 'a page'); return bodiesOf(page, boxOf(corners)).length; };
  assert.equal(bodies([{ moves: [[['plate']]] }, both]), 2);
  assert.equal(bodies([{ moves: [[['plate']]] }, both], { shaft: [['w0', 's0']] }), 1, 'a unit of an earlier page, though a copy of it was shown');
  assert.equal(bodies([{ moves: [[['plate']]] }, { ...both, shows: ['s1'] }], { shaft: [['w0', 's0'], ['w0', 's0', 's1']] }), 1, 'what it gets only now does not hold it back');
  assert.equal(bodies([{ moves: [[['w0']], [['s0']]] }, both]), 1);
  assert.equal(bodies([{ moves: [[['plate']]], shows: ['w0', 's0'] }, { ...both, follows: true }]), 2, 'what waited in the air on the page before is not joined yet');
  assert.deepEqual([[[['f0', 's0']]], [[['f0']], [['s0']]], [[['f0', 'w1']]]].map(moves => bodies([{ moves } as Asked])), [1, 2, 2], 'solids of one move that sit inside each other are one part');
  assert.deepEqual([undefined, [['w0', 's0']]].map(order => bodies([{ moves: [[['w0', 's0']]], ...(order ? { order } : {}) }])), [2, 1], 'a pin through a ring is a part of its own unless the page names them in one list');
});

test('the order of a pattern: pairs of opposites, a star from six on, the middle first', () => {
  const ring = (n: number): Point[] => Array.from({ length: n }, (_, i) => [Math.cos(2 * Math.PI * i / n) * 30, Math.sin(2 * Math.PI * i / n) * 30]), wrong = (points: readonly Point[], order: readonly number[]): boolean => crissCross(order.map(i => must(points[i], 'a point'))).across === false;
  assert.deepEqual([[0, 1, 2, 3, 4, 5], [0, 3, 4, 1, 2, 5]].map(order => wrong(ring(6), order)), [true, false]);
  assert.deepEqual([[0, 4, 2, 6, 1, 5, 3, 7], [0, 4, 1, 5, 2, 6, 3, 7]].map(order => wrong(ring(8), order)), [false, true], 'the second pair beside the first is not across');
  const { suggested } = crissCross(ring(8));
  assert.deepEqual([suggested[0], wrong(ring(8), suggested)], [0, false]);
  assert.deepEqual(crissCross([[-20, -20], [20, -20], [0, 0], [20, 20], [-20, 20]]).suggested, [2, 0, 3, 1, 4]);
  assert.equal(wrong([[-30, -10], [0, -10], [30, -10], [30, 10], [0, 10], [-30, 10]], [0, 3, 1, 4, 2, 5]), false, 'three a side');
  assert.equal(crissCross([[0, 0], [10, 0.5], [20, -0.5], [30, 0]]).row, true);
});
