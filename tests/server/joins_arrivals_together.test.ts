// What moves as one thing and what does not: riders, nuts, thick washers, two motors side by side, screws a page does not call screws.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildGuide, type Vec } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { type Asked, block, corners, faults, first, guideOf, made, plate, plays, s, screwed, screws, up, w, washers } from './joins_arrivals.support.ts';
import { design, type Json, place, type Part, planOf } from './joins_boxes.support.ts';

const five: Vec = [0, 0, 5], turned = { screw: true } as const, across = ['s0', 's2', 's1', 's3'], one = (ids: readonly string[]): string[][] => ids.map(id => [id]);
const four = (name: string, z: number, size: Vec, head?: Vec): Part[] => corners.map(([x, y], i) => block(`${name}${i}`, [x, y, z], size, head)), last = (lines: readonly string[], page: string): string[] => lines.filter(line => line.endsWith(page));
const bed: Json = { id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, base = block('bed', [0, 0, -30], [200, 200, 20]);
const pushed = (short: [string[], number][], own: Part[], shown?: Json): { orders: string[][]; wrong: string[] } =>
  made([bed, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: short.map(([occ, mm]) => ({ part: { occ }, how: place('+z', 40), short: mm })) }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: short.map(([occ]) => ({ occ })) }], { load: { teaching: { batches: [short.map((_, i) => i)], copies: false } }, home: { teaching: { batches: [short.map((_, i) => i)], copies: false }, ...shown } }, design([base, ...own]));

test('a screw that rides in its part is no obstacle on the way it goes with it', () => {
  const machine = design([block('f0', [-20, -20, -2.5], [16, 16, 5]), block('s0', [-20, -20, -3], [6, 6, 14], [0, 0, 1])]), home: Asked = { moves: [[['f0'], five], [['s0'], [0, 0, 9], undefined, [0, 0, 4]], [['s0'], [0, 0, 4], turned, [0, 0, 0], 500]] };
  for (const asked of [[home], [{ moves: [[['f0'], up, undefined, five], [['s0'], up, turned, [0, 0, 9]]], order: one(['f0', 's0']) }, home]] as Asked[][]) assert.deepEqual([plays(asked, machine), faults(asked, machine)], [['f0+s0'], []]);
});

test('nuts go in before the screws of their pattern, all first or each before its own', () => {
  const nuts = four('n', -6.5, [6.35, 5.5, 2.4]), n = nuts.map(({ id }) => id), machine = design([plate, ...nuts, ...screws]), page = (order?: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[n], [s, up, turned]], ...(order ? { order } : {}) }], machine);
  assert.deepEqual([page(), page(one([...n, ...across])), page(one(['n0', 's0', 'n2', 's2', 'n1', 's1', 'n3', 's3'])), page(one([...n, ...s]))], [[], [], [], ['PATTERN_ORDER p1']]);
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [[w], [s, up, turned]], order: one([...w, ...across]) }]), ['GOES_IN_TOGETHER p1'], 'washers are finished with their screw, hole by hole');
  for (const under of [nuts, four('n', -5.2, [8, 8, 1])]) {
    const strap = design([base, block('strap', [0, -20, -2], [60, 20, 4]), ...under, ...screws]), all = ['strap', ...n, ...s];
    assert.deepEqual([faults([{ moves: [[['strap']], [n], [s, up, turned]] }], strap), made([bed, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: [{ part: { occ: all }, how: place('+z', 40) }] }], {}, strap).wrong], [[], []], 'also with a strap over two of them');
  }
});

test('what hangs a little above its seat without a screw goes home one after another as well', () => {
  const feet = [-40, 0, 40].map((x, i) => block(`b${i}`, [x, 0, 2], [20, 20, 4])), b = feet.map(({ id }) => id), row = design([plate, ...feet]);
  for (const heights of [[5, 5, 5], [4, 6, 8]]) {
    const home: NonNullable<Asked['moves']> = b.map((id, i) => [[id], [0, 0, heights[i] ?? 0]]);
    assert.deepEqual(last(faults([first, { shows: ['plate'], moves: home.map(([ids, to]) => [ids, up, undefined, to as Vec]), order: one(b) }, { shows: ['plate'], moves: home }], row), 'p2'), []);
  }
  const housed = design([block('housing', [0, 0, 3.5], [40, 40, 7]), block('bearing', [0, 0, 3.5], [22, 22, 7])]), high: Vec = [0, 0, 10], near: Asked = { moves: [[['housing'], up, undefined, five], [['bearing'], [0, 0, 60], undefined, high]], order: [['housing'], ['bearing']] }, both: Asked = { moves: [[['bearing'], high], [['housing'], five]] };
  assert.deepEqual([plays([near, both], housed), last(faults([near, both], housed), 'p1')], [['housing', 'bearing'], []], 'the lower one first');
  assert.deepEqual(pushed([[b, 5]], feet), { orders: [b, b], wrong: [] });
  const stack = [plate, block('cover', [0, -20, 8], [60, 20, 4])];
  for (const short of [[[['plate', 'cover'], 5]], [[['plate'], 5], [['cover'], 5]]] as [string[], number][][]) assert.deepEqual(pushed(short, stack).orders.at(-1), ['plate', 'cover']);
});

test('a push with a name for the nuts and one for the screws drives each screw with its nut', () => {
  const nuts = four('n', -7.5, [10, 6, 3]), short = four('s', 0, [6, 6, 8], [0, 0, 1]), n = nuts.map(({ id }) => id);
  assert.deepEqual(pushed([[n, 5], [s, 5]], [...nuts, ...short], { labels: { 0: 'Nut', 1: 'Screw' } }).wrong, []);
});

test('a cover goes on after all screws it lies over, also where it touches what stands around one of them', () => {
  const sleeved = [...screws, block('sleeve', [-20, -20, 2], [10, 10, 4]), block('cover', [0, -20, 6], [60, 20, 4])], low = [...washers.map(part => ({ ...part, at: [part.at[0], part.at[1], 0.5] as Vec })), ...four('s', -4.25, [6, 6, 11.5], [0, 0, 1]), block('cover', [0, -20, 3.5], [60, 20, 4])];
  for (const [own, bolts] of [[sleeved, ['s0+sleeve', 's2', 's1', 's3']], [low, ['s0+w0', 's2+w2', 's1+w1', 's3+w3']]] as const) {
    const ids = own.map(({ id }) => id), machine = design([plate, ...own]), marked = (from: Vec, to: Vec): NonNullable<Asked['moves']> => [[ids.filter(id => !id.startsWith('s') || id === 'sleeve'), from, undefined, to], [s, from, turned, to]];
    const home: Asked[] = [first, { shows: ['plate'], moves: marked(up, five), order: one([...ids.filter(id => id !== 'cover' && !s.includes(id)), ...across, 'cover']) }, { shows: ['plate'], moves: marked(five, [0, 0, 0]) }];
    assert.deepEqual([plays(home, machine), last(faults(home, machine), 'p2')], [[...bolts, 'cover'], []]);
    assert.deepEqual(pushed([[ids, 5]], own).orders.at(-1), [...bolts, 'cover']);
  }
  const shimmed = [block('shim', [0, -20, 1], [60, 20, 2]), ...corners.map(([x, y], i) => block(`s${i}`, [x, y, i < 2 ? -3.8 : -5.8], [6, 6, 12.4], [0, 0, 1])), block('cover', [0, -20, 4.4], [60, 20, 4])];
  assert.deepEqual(pushed([[shimmed.map(({ id }) => id), 5]], shimmed).orders.at(-1), ['s0+s1+shim', 's2', 's3', 'cover'], 'flat heads leave the cover almost on the shim under them');
});

test('a bracket on two screws of its own leaves the pattern beside it alone', () => {
  const own = [block('bracket', [-43.15, -20, 1], [39.7, 20, 3]), ...[-53, -33].map((x, i) => block(`a${i}`, [x, -20, -3], [6, 6, 14], [0, 0, 1]))], moves = (from: Vec, to: Vec): NonNullable<Asked['moves']> => [[['bracket'], from, undefined, to], [['a0', 'a1', ...s], from, turned, to]];
  const home: Asked[] = [first, { shows: ['plate'], moves: moves(up, five), order: one(['bracket', 'a0', 'a1', ...across]) }, { shows: ['plate'], moves: moves(five, [0, 0, 0]) }], machine = design([plate, ...screws, ...own]);
  assert.deepEqual([plays(home, machine), last(faults(home, machine), 'p2')], [['a0+a1+bracket', ...across], []]);
  assert.deepEqual(pushed([[['bracket', 'a0', 'a1', ...s], 5]], [...screws, ...own]).orders.at(-1), ['a0+a1+bracket', ...across]);
});

test('two motors side by side are two patterns, one finished before the next', () => {
  const motor = (x: number): [number, number][] => [[x, 0], [x + 31, 0], [x + 31, 31], [x, 31]], both = [...motor(0), ...motor(90)], corner: [number, number][] = [[0, 0], [31, 0], [31, 31], [80, 0], [80, 31], [111, 0]];
  assert.deepEqual([screwed(both), screwed(both, [0, 2, 1, 3, 4, 6, 5, 7]), screwed(both, [0, 1, 2, 3, 4, 6, 5, 7]), screwed(corner), screwed(corner, [0, 2, 1, 4, 5, 3])], [[], [], ['PATTERN_ORDER p0'], [], []]);
  const machine = design(both.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])));
  assert.deepEqual(plays([{ moves: [[both.map((_, i) => `s${i}`), up, turned]] }], machine), ['s0', 's2', 's1', 's3', 's4', 's6', 's5', 's7']);
  const fan = (x: number): [number, number][] => [[x, 0], [x + 40, 0], [x + 40, 40], [x, 40]];
  assert.deepEqual(screwed([...fan(0), ...fan(62), [122, 0], [142, 0], [162, 0]]), [], 'the screws of the one are no strays beside the other');
  const planes = [...([[-20, -10], [20, -10], [20, 10], [-20, 10]] as const).map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), ...[-22.36, 22.36].map((y, i) => block(`b${i}`, [0, y, 17], [6, 6, 14], [0, 0, 1]))], ids = planes.map(({ id }) => id);
  const level = (order?: string[]): string[] => faults([{ moves: [[ids, up, turned]], ...(order ? { order: one(order) } : {}) }], design(planes));
  assert.deepEqual([level(), level([...across, 'b0', 'b1'])], [[], []], 'what lies 20 mm higher is no part of the ring');
});

test('screws that a page does not call screws are judged like screws, unless the whole hangs together', () => {
  const nuts = four('n', -7.5, [10, 6, 3]), short = four('s', 0, [6, 6, 8], [0, 0, 1]), over = (z: number): Part => block('cover', [0, -20, z], [60, 20, 4]), low = (ids: string[], to: Vec = five): Asked => ({ moves: ids.map(id => [[id], up, id.startsWith('s') ? turned : undefined, to]), order: one(ids) });
  for (const z of [6, 8]) {
    const all = ['plate', 'cover', ...s], machine = design([plate, ...screws, over(z)]);
    assert.ok(last(faults([low(['plate', ...across, 'cover']), { moves: [[all, five]], order: [all] }], machine), 'p1').length, 'a cover with the screws under it');
    assert.ok(faults([{ moves: [[all, up]] }], machine).length);
  }
  assert.ok(faults([{ moves: [[['plate', ...s], up]] }], design([plate, ...screws])).length, 'four loose screws with their plate');
  const pairs = (order?: string[][]): Asked[] => [{ moves: [0, 2, 1, 3].map(i => [[`n${i}`, `s${i}`], up]), ...(order ? { order } : {}) }], bolts = design([...nuts, ...short]);
  assert.deepEqual([plays(pairs(), bolts).some(slot => slot.includes('+')), faults(pairs(), bolts).length, faults(pairs([0, 2, 1, 3].map(i => [`n${i}`, `s${i}`])), bolts).length > 0], [false, 0, true], 'loose nuts with their screws');
  assert.ok(faults([{ moves: [[['plate', ...w], up], [s, up]], order: [['plate', ...w], ...one(across)] }]).length, 'four loose washers with their plate');
  const bar = design([plate, ...screws, block('sideBar', [-26, 0, 0], [6, 50, 6])]);
  assert.ok(last(faults([{ shows: ['plate'], moves: [[['sideBar'], [-60, 0, 0], undefined, [-3, 0, 0]], ...across.map((id): NonNullable<Asked['moves']>[number] => [[id], up, turned, [0, 0, 3]])], order: one(['sideBar', ...across]) }, { shows: ['plate'], moves: [[['sideBar'], [-3, 0, 0]], [s, [0, 0, 3]]] }], bar), 'p1').length, 'four driven at once beside a bar that comes from the side');
});

test('what shares a motion with a slow screw is home when the screw is', () => {
  const thread = { screw: true, thread: { pitchMm: 0.5, travelMm: 8 } }, high: Vec = [0, 0, 50], machine = design([...washers.slice(0, 1), ...screws.slice(0, 1)]), page = must(new BuildGuide(guideOf([{ moves: [[['w0'], [0, 0, 80], undefined, high], [['s0'], [0, 0, 80], turned, high]], order: one(['w0', 's0']) }, { moves: [[['w0'], high], [['s0'], high, thread]] }]), { config: {}, has: () => true }).pages[1], 'the page'), { parts } = planOf(page, machine);
  assert.deepEqual([parts.get('occ|w0')?.end, parts.get('occ|w0')?.ms], [parts.get('occ|s0')?.end, parts.get('occ|s0')?.ms]);
});

test('a cover that comes off before the screws under it is not torn from them', () => {
  const machine = design([plate, ...screws, block('cover', [0, -20, 6], [60, 20, 4])]), off = (order: string[]): string[] => faults([first, { shows: ['plate'], moves: [[['cover']], [s, up, turned]], order: one([...across, 'cover']) }, { shows: ['plate'], moves: ['cover', ...across].map(id => [[id], [0, 0, 0], id === 'cover' ? undefined : turned, up]), order: one(order) }], machine);
  assert.deepEqual(last(off(['cover', ...across]), 'p2'), []);
});
