// What moves as one thing and what does not: riders, nuts, thick washers, two motors side by side, screws a page does not call screws.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildGuide, type Vec } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { type Asked, block, corners, faults, first, guideOf, made, plate, plays, s, screwed, screws, up, w, washers } from './joins_arrivals.support.ts';
import { arrivalFaults } from '../../server/joins/played_arrivals.ts';
import { blocking, connect, design, type Json, modelOf, place, type Part, planOf } from './joins_boxes.support.ts';
import { compileGraph } from '../../server/joins/compile.ts';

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

test('an axis that is a hair off straight is the same way for a push', () => {
  const rail = design([block('bed', [-30, 0, 0], [20, 200, 200]), block('bumper', [-3, 0, 0], [6, 15, 10]), block('s0', [-4, 0, 0], [10, 6, 6], [1, 6.87e-15, 8.46e-16])]), short = [['bumper', [1, 0, 0], 15], ['s0', 'axis', 25]] as const;
  assert.deepEqual(made([bed, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: short.map(([occ, dir, mm]) => ({ part: { occ: [occ] }, how: place(dir as string, mm), short: 5 })) }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: short.map(([occ]) => ({ occ: [occ] })) }], {}, rail).wrong, []);
});

test('what goes in and what comes off is told by the unit it belongs to, wherever that lies', () => {
  const machine = design([plate, ...washers.slice(0, 1), ...screws, block('cover', [0, -20, 6], [60, 20, 4])]), lying = (z: number, more: string[] = []): Asked => ({ lay: [[['plate', ...more], [0, 0, z]]], shows: ['plate', ...more] }), at = (z: number): Vec => [0, 0, z];
  const off = (order: string[]): string[] => last(faults([lying(-40, ['cover', ...s]), { ...lying(-40), moves: ['cover', ...across].map(id => [[id], at(-40), id === 'cover' ? undefined : turned, at(-10)]), order: one(order) }], machine), 'p1');
  assert.deepEqual([off(['cover', ...across]), off([...across, 'cover'])], [[], ['GOES_IN_TOO_EARLY p1']], 'the cover comes off first');
  const below = design([plate, block('w0', [-20, -20, -5.5], [8, 8, 1]), ...four('s', -2, [6, 6, 14], [0, 0, -1])]), into = (moves: NonNullable<Asked['moves']>, order: string[][]): string[] => faults([{ ...lying(100), moves, order }], below);
  assert.deepEqual(into(s.map(id => [[id], at(88), undefined, at(100)]), one(s)), ['PATTERN_ORDER p0'], 'screws the page does not call so');
  assert.ok(into([[['w0', 's0'], at(85), undefined, at(100)]], [['w0', 's0']]).length, 'a washer with its screw');
});

test('mounts side by side are patterns of their own, and what lies between two of them is none', () => {
  const four4 = (x: number, wide: number, high: number): [number, number][] => [[x, 0], [x + wide, 0], [x + wide, high], [x, high]], crossed = [0, 2, 1, 3, 4, 6, 5, 7];
  for (const [wide, high, pitch] of [[15, 20, 35], [16, 20, 41], [31, 31, 63], [40, 20, 50], [40, 20, 60]] as const) {
    const at = [...four4(0, wide, high), ...four4(pitch, wide, high)], own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), ids = own.map(({ id }) => id), mounts = ['a', 'b'].map((id, i) => block(id, [pitch * i + wide / 2, high / 2, 2], [wide + 8, high + 8, 4]));
    assert.deepEqual([screwed(at), screwed(at, crossed), screwed(at, [0, 1, 2, 3, 4, 6, 5, 7])], [[], [], ['PATTERN_ORDER p0']], `${wide} x ${high} at ${pitch}`);
    for (const held of [(i: number) => ({ [i < 4 ? 'a' : 'b']: 'clamped', frame: 'threaded-into' }), () => ({ frame: 'clamped' })]) {
      const machine = connect(design([block('frame', [pitch, 10, -10], [200, 60, 20]), ...mounts, ...own]), ...ids.map((id, i) => ({ kind: 'fastens', roles: { [id]: 'fastener', ...held(i) } }))), page = (order?: number[]): string[] => faults([{ shows: ['frame', 'a', 'b'], moves: [[ids, up, turned]], ...(order ? { order: one(order.map(i => `s${i}`)) } : {}) }], machine);
      assert.deepEqual([page(), page(crossed)], [[], []], `${wide} x ${high} at ${pitch}, held`);
    }
  }
  const long = [...four4(0, 20, 20), ...four4(60, 20, 20)], ends = long.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), whole = [0, 6, 3, 5, 1, 7, 2, 4], bars = ['a', 'b'].map((id, i) => block(id, [60 * i + 10, 10, 2], [28, 28, 4]));
  assert.deepEqual([screwed(long), screwed(long, crossed), screwed(long, whole), screwed(long, [0, 1, 4, 5, 6, 7, 2, 3])], [[], [], [], ['PATTERN_ORDER p0']], 'one plate or two, its places do not tell');
  const strip = ([[0, 0], [26, 0], [26, 87], [0, 87]] as const).map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), pairs = ['s2', 's3', 's1', 's0'], cover = connect(design([block('long', [13, 43, -2.5], [40, 100, 5]), ...strip]), ...strip.map(({ id }) => ({ kind: 'fastens', roles: { [id]: 'fastener', long: 'clamped' } })));
  assert.deepEqual([[[pairs]], pairs.map(id => [[id]])].map(named => plays([{ shows: ['long'], moves: named.map(([ids = []]) => [ids, up, turned]) }], design(strip))), [['s2', 's0', 's3', 's1'], pairs], 'four on a long plate go across by themselves, pair by pair only when each is named so');
  assert.deepEqual(faults([{ shows: ['long'], moves: [[pairs, up, turned]] }], cover), []);
  const under = strip.map(({ at: [x, y] }, i) => block(`w${i}`, [x, y, 0.5], [8, 8, 1])), both: Asked[] = [{ shows: ['long'], moves: [[['w0', 'w1', 'w3', 'w2'], up], [pairs, up, turned]] }];
  assert.deepEqual(plays(both, design([...strip, ...under])), ['w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3'], 'also with the washers in a move of their own');
  const two = connect(design([...bars, ...ends]), ...ends.map(({ id }, i) => ({ kind: 'fastens', roles: { [id]: 'fastener', [i < 4 ? 'a' : 'b']: 'clamped' } })));
  assert.deepEqual([crossed, whole].map(order => faults([{ shows: ['a', 'b'], moves: [[ends.map(({ id }) => id), up, turned]], order: one(order.map(i => `s${i}`)) }], two)), [[], ['PATTERN_ORDER p0']], 'the CAD does');
  const corner = (x: number, way: number): [number, number][] => [[x, 0], [x + 31 * way, 0], [x + 31 * way, 31]], motors: [number, number][] = [[0, 0], [31, 0], [31, 31], [62, 0], [62, 31], [93, 0]];
  assert.deepEqual([screwed(motors), screwed(motors, [0, 2, 1, 4, 5, 3]), screwed([...corner(0, 1), ...corner(200, 1)])], [[], [], []], 'two motors on three screws each');
});

test('only a washer under the head has to wait on the axis of its screw', () => {
  const side: Vec = [25, 0, 0], one2 = (flat: Part, screw: Part, from: Vec): string[] => faults([{ moves: [[[flat.id], from], [[screw.id], up, turned]], order: one([flat.id, screw.id]) }], design([flat, screw]));
  const long = block('s0', [0, 0, -2], [6, 6, 12], [0, 0, 1]);
  for (const [flat, screw] of [[block('nut', [0, 0, -5], [6.35, 5.5, 2.4]), long], [block('bearing', [0, 0, 0], [13, 13, 4]), block('s0', [0, 0, 0], [8.5, 8.5, 25], [0, 0, 1])], [block('clamp', [0, 0, -0.5], [20, 20, 5]), long]] as const) assert.deepEqual(one2(flat, screw, side), [], flat.id);
  for (const from of [side, [0, 0, -30]] as Vec[]) assert.deepEqual(one2(block('w0', [0, 0, 0.5], [8, 8, 1]), block('s0', [0, 0, -3], [6, 6, 14], [0, 0, 1]), from), ['COMES_FROM_ASIDE p0'], from.join());
});

test('a screw that only the page calls one is judged like one the CAD names', () => {
  const bare2 = screws.map(({ head: _head, ...part }) => part), machine = design([plate, ...washers, ...bare2, block('other', [200, 0, 0], [6, 6, 14], [0, 0, 1])]), page = (order: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[w, up], [s, up, turned]], order }], machine);
  assert.deepEqual(page(across.flatMap(id => [[id.replace('s', 'w')], [id]])), []);
  for (const order of [one([...s.flatMap(id => [id.replace('s', 'w'), id])]), one([...w, ...across]), one(across.flatMap(id => [id, id.replace('s', 'w')]))]) assert.ok(page(order).length, order.join());
});

test('parts of one short move that do not touch go home one after another', () => {
  const near = (own: Part[]): string[] => { const ids = own.map(({ id }) => id), machine = design(own), asked: Asked[] = [{ moves: ids.map(id => [[id], up, undefined, five]), order: one(ids) }, { moves: [[ids, five]] }]; assert.deepEqual(last(faults(asked, machine), 'p1'), []); return plays(asked, machine); };
  const pinned = design([plate, ...washers, ...screws, block('pin', [-13, -20, -3], [6, 6, 14])]);
  assert.deepEqual([plays([first, { shows: ['plate'], moves: [[[...w, 'pin'], up], [s, up, turned]] }], pinned).slice(0, 2), faults([first, { shows: ['plate'], moves: [[[...w, 'pin'], up], [s, up, turned]] }], pinned)], [['w0', 's0'], []], 'a pin beside a washer leaves it to its screw');
  assert.deepEqual([near([plate, block('cover', [0, -20, 8], [60, 20, 4])]), near([-40, 0, 40].map((x, i) => block(`b${i}`, [x, 0, 2], [20, 20, 4])))], [['plate', 'cover'], ['b0', 'b1', 'b2']]);
});

test('four clips that each bring their screw along go in across', () => {
  const clips = four('f', -2.5, [16, 16, 5]), ride = corners.flatMap((_, i): NonNullable<Asked['moves']> => [[[`f${i}`], five, undefined, [0, 0, 0]], [[`s${i}`], [0, 0, 9], undefined, [0, 0, 4]], [[`s${i}`], [0, 0, 4], turned, [0, 0, 0], 500]]), machine = design([...clips, ...screws]);
  assert.deepEqual([plays([{ moves: ride }], machine), faults([{ moves: ride }], machine)], [['f0+s0', 'f2+s2', 'f1+s1', 'f3+s3'], []]);
});

test('a screw that overtakes its washer is no assembly carried as one, and a cover is none of it', () => {
  const low = [...washers, ...four('s', -4.25, [6, 6, 11.5], [0, 0, 1])], away = (ids: string[], z: number, to = up): NonNullable<Asked['moves']>[number] => [ids, to, ids[0]?.startsWith('s') ? turned : undefined, [0, 0, z]];
  const holesOf4 = across.map(id => [id.replace('s', 'w'), id]), staged: Asked = { shows: ['plate'], moves: [away(w, 2), away(s, 5)], order: one(holesOf4.flat()) };
  assert.ok(last(faults([first, staged, { shows: ['plate'], moves: [[w, [0, 0, 2]], [s, [0, 0, 5]]], order: holesOf4 }], design([plate, ...low])), 'p2').length);
  const covered = design([plate, ...low, block('cover', [0, -20, 3.5], [60, 20, 4])]), home: Asked = { shows: ['plate'], moves: [[['cover'], five], ...holesOf4.map((ids): NonNullable<Asked['moves']>[number] => [ids, five])] };
  assert.deepEqual(last(faults([first, { shows: ['plate'], moves: [away(w, 5), away(s, 5), away(['cover'], 5)], order: one([...holesOf4.flat(), 'cover']) }, home], covered), 'p2'), ['GOES_IN_TOGETHER p2']);
});

test('a build is judged by what stands in it, whichever build was looked at first', () => {
  const nuts = four('n', -6.5, [6.35, 5.5, 2.4]), n = nuts.map(({ id }) => id), machine = (configs: string[]): ReturnType<typeof design> => design([plate, ...nuts, ...screws], configs.map(v => ({ params: { v }, parts: ['plate', ...n, ...s].filter(id => v === 'with' || id !== 'plate') })));
  for (const configs of [['with', 'without'], ['without', 'with']]) {
    const own = machine(configs), asked = guideOf([{ shows: ['plate@with'], moves: [] }, { shows: ['plate@with'], moves: [[n], [s, up, turned]], order: one([...n, ...across]) }]);
    assert.deepEqual(arrivalFaults(asked, own, own.samples).map(({ code, page, builds, sample }) => [code, page, builds, sample]), [['GOES_IN_TOGETHER', 'p1', 1, 'without']], configs.join());
  }
});

test('all stacks of one batch are one line, across like the holes of one input', () => {
  const fits = (id: string, x: number, y: number, size: number, high: number): Part[] => [block(`w${id}`, [x, y, 0.5], [size + 2, size + 2, 1]), block(`s${id}`, [x, y, -high / 2 + 4], [size, size, high], [0, 0, 1])];
  const own = corners.flatMap(([x, y], i) => fits(`${i}`, x, y, 6, i < 2 ? 14 : 20)), stack = (...at: number[]): Json => ({ stack: [{ occ: at.map(i => `w${i}`) }, { occ: at.map(i => `s${i}`) }], how: { kind: 'stack', dir: '+z', distance: 40 } });
  const load = (parts2: Part[], inputs: Json[], batches: number[][]): { orders: string[][]; wrong: string[] } => made([{ ...bed, parts: ['bed', 'plate'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs }], { load: { teaching: { batches } } }, design([base, plate, ...parts2]));
  assert.deepEqual(load(own, [stack(0, 1), stack(2, 3)], [[0, 1]]), { orders: [[...across.flatMap(id => [id.replace('s', 'w'), id])]], wrong: [] });
  const flat = four('s', -0.8, [6, 6, 11.6], [0, 0, 1]), over = (blind: Json): string[][] => made([{ ...bed, parts: ['plate'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: [{ part: { occ: ['other', ...s] }, how: place('+z', 40) }, { part: { occ: ['slotted'] }, how: place('+z', 40), ...blind }] }], { load: { teaching: { batches: [[0, 1]] } } }, design([plate, block('slotted', [0, 0, 1], [60, 60, 2]), block('other', [0, 0, 20], [6, 6, 30]), ...flat])).orders;
  assert.deepEqual([over({}), over({ blind: true })].map(([order = []]) => [order.indexOf('slotted') < order.indexOf('s0'), order.at(-1)]), [[true, 's3'], [false, 'slotted']], 'a part that slides over the heads keeps its place after them');
  const three = [0, 1, 2].flatMap(i => fits(`${i}`, 25 * i - 25, 0, 6 + i, 14 + 2 * i));
  assert.deepEqual(load(three, [stack(0), stack(1), stack(2)], [[0, 1, 2]]), { orders: [['w0', 's0', 'w1', 's1', 'w2', 's2']], wrong: [] });
});

test('a nut that goes onto its screw from behind may come after it, a plate that the screws hold may not', () => {
  const nuts = four('n', -7.5, [15, 10, 4.5]), n = nuts.map(({ id }) => id), under = block('under', [0, 0, -7.5], [60, 60, 5]), behind: Vec = [0, 0, -30];
  const held = (into: Part[], nameOf: (i: number) => string): ReturnType<typeof design> => connect(design([plate, ...screws, ...into]), ...s.map((id, i) => ({ kind: 'bolted', roles: { [id]: 'fastener', plate: 'clamped', [nameOf(i)]: 'threaded-into' } })));
  const page = (ids: string[], machine: ReturnType<typeof design>, order?: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[s, up, turned], [ids, behind]], ...(order ? { order } : {}) }], machine), nutted = held(nuts, i => `n${i}`), plated = held([under], () => 'under');
  assert.deepEqual([page(n, nutted), page(n, nutted, one([...across, ...n])), page(n, nutted, one(across.flatMap(id => [id, id.replace('s', 'n')]))), page(n, nutted, one([...n, ...across]))], [[], [], [], []]);
  assert.deepEqual([page(['under'], plated, one([...across, 'under'])), page(['under'], plated, one(['under', ...across]))], [['GOES_IN_TOO_EARLY p1'], []]);
});

test('pieces of one batch that stop short of their seats go in by where they stop, whatever way the last bit goes', () => {
  const heights = [-243, -170, -67, -27], stops = [14, 0, 2.5, 32], nuts = heights.map((z, i) => block(`n${i}`, [0, 0, z], [5, 5, 2])), via = [[[0, 0, 300], [0, 0, 14]], [], [[0, 0, 127], [0, 0, -2.5]], [[0, 0, 90], [0, 0, -32]]];
  const load = (order: number[]): string[][] => { const { orders, wrong } = made([{ ...bed, parts: ['rail'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: order.map(i => ({ part: { occ: [`n${i}`] }, ...(i === 1 ? { how: { kind: 'slide', dir: '+z', distance: 213 } } : { how: { kind: 'path', via: via[i] }, short: stops[i] }) })) }], { load: { teaching: { batches: [[0, 1, 2, 3]] } } }, design([block('rail', [20, 0, -150], [20, 20, 400]), ...nuts])); assert.deepEqual(wrong, []); return orders; };
  assert.deepEqual([load([0, 1, 2, 3]), load([3, 2, 1, 0])], [[['n0', 'n1', 'n2', 'n3']], [['n0', 'n1', 'n2', 'n3']]]);
});

test('posts, a board on them and the screws into the posts are three layers on one page', () => {
  const posts = four('p', 10, [5.5, 5.5, 20]), p = posts.map(({ id }) => id), board = block('board', [0, 0, 20.8], [60, 60, 1.6]), crossed = across.map(id => id.replace('s', 'p')), machine = design([plate, ...posts, board, ...four('s', 19.1, [6, 6, 11], [0, 0, 1])]);
  for (const moves of [[[p, up, turned], [['board'], up], [s, up, turned]], [[s, up, turned], [['board'], up], [p, up, turned]]] as NonNullable<Asked['moves']>[]) {
    const page = (order?: string[][]): Asked[] => [first, { shows: ['plate'], moves, ...(order ? { order } : {}) }];
    assert.deepEqual([plays(page(), machine), faults(page(), machine)], [[...crossed, 'board', ...across], []]);
    assert.deepEqual([one([...crossed, 'board', ...across]), one([...crossed, 'board', ...s]), one([...crossed, ...across, 'board'])].map(order => faults(page(order), machine)), [[], ['PATTERN_ORDER p1'], ['GOES_IN_TOO_EARLY p1']]);
  }
});

test('washers belong to the screw over them, whatever stands or was driven under them on the same axis', () => {
  const holesOf4 = (flat: string, screw: string): string[] => across.flatMap(id => [id.replace('s', flat), id.replace('s', screw)]), crossed = (name: string): string[] => across.map(id => id.replace('s', name));
  const board: Part[] = [...four('p', 6, [5.5, 5.5, 12], [0, 0, 1]), block('board', [0, 0, 12.8], [60, 60, 1.6]), ...four('v', 14, [7, 7, 0.8]), ...four('u', 12.6, [5.5, 5.5, 9], [0, 0, 1])];
  const deck = (low: number, high: number): Part[] => [...four('l', 4 - low / 2, [6, 6, low], [0, 0, 1]), block('deck', [0, 0, 37.5], [80, 80, 5]), ...four('v', 40.5, [8, 8, 1]), ...four('u', 45 - high / 2, [6, 6, high], [0, 0, 1])];
  for (const [own, lower, between] of [[board, 'p', 'board'], [deck(10, 16), 'l', 'deck'], [deck(12, 12), 'l', 'deck'], [deck(16, 10), 'l', 'deck']] as const) {
    const ids = own.map(({ id }) => id), kind = (name: string): string[] => ids.filter(id => id.startsWith(name) && id !== between), machine = design([base, plate, ...own]), right = [...crossed(lower), between, ...holesOf4('v', 'u')];
    for (const stands of [false, true]) {
      const page = (order?: string[]): Asked[] => [{ shows: ['plate', ...(stands ? [between] : [])], moves: [[kind(lower), up, turned], ...(stands ? [] : [[[between], up]] as NonNullable<Asked['moves']>), [kind('v'), up], [kind('u'), up, turned]], ...(order ? { order: one(order) } : {}) }], seen = (order: string[]): string[] => order.filter(id => !stands || id !== between);
      assert.deepEqual([faults(page(), machine), faults(page(seen(right)), machine)], [[], []], `${between} ${stands}`);
      if (!stands) assert.deepEqual(plays(page(), machine), right, between);
      for (const wrong of [[...crossed(lower), between, ...kind('v'), ...crossed('u')], [...crossed(lower), between, ...kind('u').flatMap(id => [id.replace('u', 'v'), id])]]) assert.ok(faults(page(seen(wrong)), machine).length, `${between} ${stands} ${wrong.join()}`);
    }
    const { orders, wrong } = made([{ ...bed, parts: ['bed', 'plate'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: [{ part: { occ: ids }, how: place('+z', 60) }] }], {}, machine);
    assert.deepEqual([orders.flat(), wrong], [right, []], `${between}, compiled`);
  }
});

test('two motors that look the same way are two patterns, also exactly their own width apart', () => {
  const at = [[0, 0], [31, 0], [31, 31], [62, 0], [93, 0], [93, 31]] as const, own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), ids = own.map(({ id }) => id), motors = ['a', 'b'].map((id, i) => block(id, [62 * i + 15.5, 15.5, -20], [42, 42, 30]));
  const held = connect(design([block('mount', [46.5, 15.5, 0], [120, 50, 4]), ...motors, ...own]), ...ids.map((id, i) => ({ kind: 'bolted', roles: { [id]: 'fastener', mount: 'clamped', [i < 3 ? 'a' : 'b']: 'threaded-into' } })));
  for (const machine of [design(own), held]) {
    const page = (order?: string[]): Asked[] => [{ shows: machine === held ? ['mount', 'a', 'b'] : [], moves: [[ids, up, turned]], ...(order ? { order: one(order) } : {}) }], textbook = ['s0', 's2', 's1', 's3', 's5', 's4'];
    assert.deepEqual([plays(page(), machine), faults(page(), machine), faults(page(textbook), machine), faults(page(ids), machine)], [textbook, [], [], ['PATTERN_ORDER p0']]);
  }
  const grid = [0, 1, 2, 3].flatMap(k => [[31 * k, 0], [31 * k, 31]] as [number, number][]);
  assert.deepEqual([screwed(grid), screwed(grid, [0, 3, 1, 2, 4, 7, 5, 6]), screwed(grid, [0, 1, 2, 3, 4, 5, 6, 7])], [[], [], ['PATTERN_ORDER p0']], 'the four screws of each as well');
});

test('four screws of a long plate go pair by pair only when every hole has a move of its own', () => {
  const strip = ([[0, 0], [26, 0], [26, 87], [0, 87]] as const).map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), flat = strip.map(({ at: [x, y] }, i) => block(`w${i}`, [x, y, 0.5], [8, 8, 1]));
  const machine = connect(design([block('long', [13, 43, -2.5], [40, 100, 5]), ...flat, ...strip]), ...strip.map(({ id }) => ({ kind: 'fastens', roles: { [id]: 'fastener', long: 'clamped' } })));
  for (const [moves, right] of [[[[['w0', 'w1'], up], [['s2', 's3', 's1', 's0'], up, turned]], ['w0', 's0', 's2', 'w1', 's1', 's3']], [[[['s0', 's1'], up, turned], [['s2', 's3'], up, turned]], across]] as [NonNullable<Asked['moves']>, string[]][]) {
    const asked = [{ shows: ['long'], moves }];
    assert.deepEqual([plays(asked, machine), faults(asked, machine)], [right, []]);
  }
});

test('clips that come from the side and bring their screws along are ordered by their own way', () => {
  const clips = four('f', -2.5, [16, 16, 5]), aside: Vec = [20, 0, 0], ride = corners.flatMap((_, i): NonNullable<Asked['moves']> => [[[`f${i}`], aside, undefined, [0, 0, 0]], [[`s${i}`], [20, 0, 4], undefined, [0, 0, 4]], [[`s${i}`], [0, 0, 4], turned, [0, 0, 0], 500]]), machine = design([...clips, ...screws]);
  assert.deepEqual([plays([{ moves: ride }], machine), faults([{ moves: ride }], machine)], [['f0+s0', 'f3+s3', 'f1+s1', 'f2+s2'], []]);
});

test('a stack that is in no batch keeps to itself beside a batch', () => {
  const [brA, brB, other] = [[-50, 'brA'], [50, 'brB'], [90, 'other']].map(([x, id]) => block(id as string, [x as number, 0, 2], [16, 60, 4])) as [Part, Part, Part], stack = (...at: number[]): Json => ({ stack: [{ occ: at.map(i => `w${i}`) }, { occ: at.map(i => `s${i}`) }], how: { kind: 'stack', dir: '+z', distance: 40 } }), put = ({ id }: Part): Json => ({ part: { occ: [id] }, how: place('+z', 40) });
  for (const [inputs, batches] of [[[put(brA), put(brB), stack(0, 1), stack(2, 3)], [[0, 1]]], [[stack(0, 1), put(other), put(brA), stack(2, 3)], [[1, 2]]]] as const) {
    const { orders, wrong } = made([{ ...bed, parts: ['bed', 'plate'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: [...inputs] }], { load: { teaching: { batches: batches.map(own => [...own]) } } }, design([base, plate, brA, brB, other, ...washers, ...screws]));
    assert.deepEqual([orders.filter(order => order.length > 2), wrong], [[['w0', 's0', 'w1', 's1'], ['w2', 's2', 'w3', 's3']], []]);
  }
});

test('what waits as one thing is measured piece by piece, not by the box around it', () => {
  const nuts = four('n', -7.5, [10, 6, 3]), caps = four('s', 1.5, [12, 12, 5], [0, 0, 1]), n = nuts.map(({ id }) => id), high: [string[], number][] = [[['n0', 'n1', 'n3'], 2], [['plate', 'n2', 's2'], 5], [['s1'], 8], [['s0', 's3'], 10]];
  const { orders, wrong } = pushed(high, [plate, ...nuts, ...caps]);
  assert.deepEqual([wrong, orders.at(-1)?.indexOf('n2+plate+s2'), n.length], [[], 3, 4]);
});

test('screws from above and nuts from below, all held short, are home after one push', () => {
  const nuts = four('n', -3, [5, 5, 4]), own = [plate, block('lid', [0, 0, 1], [60, 60, 2]), ...nuts, ...four('s', 1, [6, 6, 10], [0, 0, 1])], loose = own.slice(1).map(({ id }) => id);
  const machine = connect(design(own), ...s.map((id, i) => ({ kind: 'fastens', roles: { [id]: 'fastener', lid: 'clamped', [`n${i}`]: 'threaded-into' } })));
  const model = modelOf(machine, [{ ...bed, parts: ['plate'] }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: loose.map(id => ({ part: { occ: [id] }, how: place(id.startsWith('n') ? '-z' : '+z', 40), short: 3 })) }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: loose }] }]);
  assert.deepEqual(blocking(model), []);
  const page = must(new BuildGuide(compileGraph(model).guide, { config: {}, has: () => true }).pages.at(-1), 'the push');
  assert.deepEqual(page.moving.filter(part => page.end(part).at.some(v => Math.abs(v) > 1e-6)), []);
});
