// What a reader sees go in, judged on what plays: the compiler gets it right by itself, and a guide that has it wrong is not written.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUIDE_FORMAT, type Guide, type GuidePage, type Vec } from '../../core/guide.ts';
import { publishedParts } from '../../core/guide-lists.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { arrivalFaults, arrivalProblems } from '../../server/joins/played_arrivals.ts';
import { bare, blocking, connect, design, type Json, modelOf, type Part, place } from './joins_boxes.support.ts';

const up: Vec = [0, 0, 30], corners = [[-20, -20], [20, -20], [20, 20], [-20, 20]] as const;
const plate: Part = { id: 'plate', name: 'plate', at: [0, 0, -2.5], size: [80, 80, 5] };
const washers = corners.map(([x, y], i): Part => ({ id: `w${i}`, name: 'washer', at: [x, y, 0.5], size: [8, 8, 1] })), screws = corners.map(([x, y], i): Part => ({ id: `s${i}`, name: 'screw', at: [x, y, -3], size: [6, 6, 14], head: [0, 0, 1] }));
const parts = [plate, ...washers, ...screws], project = design(parts), [w, s] = [washers, screws].map(own => own.map(({ id }) => id)) as [string[], string[]];

type Asked = { shows?: string[]; lay?: [parts: string[], at: Vec][]; moves?: [parts: string[], from?: Vec, how?: Json | undefined, to?: Vec][]; order?: string[][]; approved?: GuidePage['approved'] };
/** A part `s0@A` is part s0 of build A only, a part `tmpdup|c` a drawn copy. */
function guideOf(asked: readonly Asked[]): Guide {
  const ids = [...new Set(asked.flatMap(({ shows = [], moves = [], order = [] }) => [...shows, ...moves.flatMap(([own]) => own), ...order.flat()]))], lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(id => ids.indexOf(id))) - 1;
  const names = ids.map((id): Guide['parts'][number] => { const [part = '', build] = id.split('@'), key = part.includes('|') ? part : `occ|${part}`; return build ? [key, { v: { [build]: 'need' } }] : key; });
  const pages = asked.map(({ shows = [], lay = [], moves = [], order, approved }, i): GuidePage => ({ id: `p${i}`, stage: 0, title: `Page ${i}`, ms: 500, lead: 0, shows: list([...new Set([...shows, ...moves.flatMap(([own]) => own)])]), moving: list(moves.flatMap(([own]) => own)), lay: [...lay.map(([own, at]) => ({ of: list(own), at })), ...moves.flatMap(([own, from = up], k) => moves.slice(0, k).some(([other]) => other[0] === own[0]) ? [] : [{ of: list(own), at: from }])],
    moves: moves.map(([own, from = up, how, to = [0, 0, 0]], k) => ({ of: list(own), start: 0, ms: 500, from, to, cart: `m${k}`, ...(how ? { how } : {}) })), ...(order ? { order: order.map(list) } : {}), ...(approved ? { approved } : {}) }));
  return { format: GUIDE_FORMAT, rev: 1, parts: names, lists, atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages };
}
const faults = (asked: readonly Asked[], of = project): string[] => arrivalFaults(guideOf(asked), of, of.samples).map(({ code, page }) => `${code} ${page}`);
const first: Asked = { shows: ['plate'], moves: [[['plate']]] }, holes = (order?: string[][], how: Json = {}): Asked[] => [first, { shows: ['plate'], moves: [[w], [s, up, { screw: true, ...how }]], ...(order ? { order } : {}) }];
const oneByOne = (...order: number[]): string[][] => order.flatMap(i => [[`w${i}`], [`s${i}`]]);
const block = (id: string, [x, y, z]: Vec, size: Vec, head?: Vec): Part => ({ id, name: id.replace(/\d+$/, ''), at: [x, y, z], size, ...(head ? { head } : {}) });
/** Screws of a machine at these places, and what the gate says of a page that turns them in, in this order or in the engine's own. */
const screwed = (at: readonly (readonly [number, number])[], order?: number[]): string[] => { const own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])); return faults([{ moves: [[own.map(({ id }) => id), up, { screw: true }]], ...(order ? { order: order.map(i => [`s${i}`]) } : {}) }], design(own)); };

test('a page that only names four washers and four screws has nothing wrong with it, and a wrong order of its own has', () => {
  assert.deepEqual(faults(holes()), []);
  assert.deepEqual(faults(holes(oneByOne(0, 2, 1, 3))), []);
  assert.deepEqual(faults(holes([w, s])), ['GOES_IN_TOGETHER p1'], 'all washers at once, then all screws');
  assert.deepEqual(faults(holes([['w0', 's0'], ...oneByOne(2, 1, 3)])), ['GOES_IN_TOGETHER p1'], 'a washer with its screw');
  assert.deepEqual(faults(holes([['s0'], ['w0'], ...oneByOne(2, 1, 3)])), ['GOES_IN_TOO_EARLY p1']);
  assert.deepEqual(faults(holes(oneByOne(0, 1, 2, 3))), ['PATTERN_ORDER p1'], 'round the edge');
  assert.deepEqual(faults(holes(undefined, { gap: 0 })), ['WAITS_IN_THE_WAY p1'], 'a screw that waits against its washer');
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [[['w0'], [30, 0, 0]], [['s0'], up, { screw: true }]] }]), ['COMES_FROM_ASIDE p1']);
});

test('pieces of one axis are judged when they do not touch, on a tilted axis, and when the page does not say that one is a screw', () => {
  const rings = design([block('a', [0, 0, 0.5], [8, 8, 1]), block('b', [0, 0, 3.5], [8, 8, 1])]), load = (order?: string[][], from = up): string[] => faults([{ moves: [[['a'], up, order ? undefined : { gap: 0 }], [['b'], from, order ? undefined : { gap: 0 }]], ...(order ? { order } : {}) }], rings);
  assert.deepEqual([load([['a', 'b']]), load([['b'], ['a']]), load(undefined, [0, 0, 27]), load([['a'], ['b']])], [['GOES_IN_TOGETHER p0'], ['GOES_IN_TOO_EARLY p0'], ['WAITS_IN_THE_WAY p0'], []]);
  const tilted = design([block('w', [0, 0, 0], [6.4, 8, 6.4]), block('s', [-2.5, 0, -2.5], [14.1, 6, 14.1], [Math.SQRT1_2, 0, Math.SQRT1_2])]), turn = (order?: string[][]): string[] => faults([{ moves: [[['s'], [20, 0, 20], { screw: true }], [['w'], [20, 0, 20]]], ...(order ? { order } : {}) }], tilted);
  assert.deepEqual([turn([['s'], ['w']]), turn()], [['GOES_IN_TOO_EARLY p0'], []]);
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [0, 1, 2, 3].map(i => [[`w${i}`, `s${i}`]]) }]), ['PATTERN_ORDER p1'], 'a washer and its screw in one move load one after the other');
});

/** Parts on a plane that leans over: where each stands on it, how far it reaches to its sides, and from where to where above it. */
function leaning(shapes: Record<string, [at: [number, number], half: [number, number], low: number, high: number]>): { machine: typeof project; from: Vec } {
  const n: Vec = [Math.sin(0.5), 0, Math.cos(0.5)], u: Vec = [n[2], 0, -n[0]], machine = design(Object.keys(shapes).map(id => block(id, [0, 0, 0], [1, 1, 1], ...(id.startsWith('s') ? [n] : []))));
  for (const [id, [[x, y], [a, b], low, high]] of Object.entries(shapes)) {
    const at = [0, 1, 2].map(i => u[i as 0] * x + (i === 1 ? y : 0) + n[i as 0] * (low + high) / 2) as Vec, half = [0, 1, 2].map(i => Math.abs(u[i as 0]) * a + (i === 1 ? b : 0) + Math.abs(n[i as 0]) * (high - low) / 2);
    Object.assign(must(machine.occ.get(id), id), { box: { min: at.map((v, i) => v - (half[i] ?? 0)), max: at.map((v, i) => v + (half[i] ?? 0)) }, local: { min: [-a, -b, (low - high) / 2], max: [a, b, (high - low) / 2] }, world: [0, 1, 2].map(i => [u[i as 0], i === 1 ? 1 : 0, n[i as 0], at[i as 0]]).concat([[0, 0, 0, 1]]) });
  }
  return { machine, from: n.map(v => v * 40) as Vec };
}
test('on a plane that leans over a part is as deep and as wide as its own shape, not as the upright box around it', () => {
  const hole = leaning({ s: [[0, 0], [3, 3], -10, 4], w: [[0, 0], [4, 4], 0, 1] }), turn = (order?: string[][]): string[] => faults([{ moves: [[['s'], hole.from, { screw: true }], [['w'], hole.from]], ...(order ? { order } : {}) }], hole.machine);
  assert.deepEqual([turn(), turn([['w'], ['s']]), turn([['s'], ['w']]), turn([['w', 's']])], [[], [], ['GOES_IN_TOO_EARLY p0'], ['GOES_IN_TOGETHER p0']]);
  const ends = corners.map(([x, y]) => [x * 2.1, y * 2.1] as [number, number]), lid = leaning({ plate: [[0, 0], [50, 50], -5, 0], clip: [[45, 45], [5, 5], 0, 5], ...Object.fromEntries(ends.map((at, i) => [`s${i}`, [at, [3, 3], -10, 4]])) }), fit = (order?: string[][]): string[] => faults([{ moves: [[['plate'], lid.from], [s, lid.from, { screw: true }]], ...(order ? { order } : {}) }], lid.machine);
  assert.deepEqual([fit(), fit([['plate', 's0'], ['s2'], ['s1'], ['s3']])], [[], ['GOES_IN_TOGETHER p0']], 'the corners of a lid are in the way of its screws');
  assert.deepEqual(faults([{ moves: [[['plate', 'clip'], lid.from]] }, { shows: ['plate', 'clip'], moves: [[['plate', 'clip'], lid.from]] }], lid.machine), [], 'a clip on the corner of the lid goes with it');
  const bar = leaning({ bar: [[0, 0], [60, 10], -5, 0], s: [[0, 35], [3, 3], -10, 4] });
  assert.deepEqual(faults([{ moves: [[['bar'], bar.from], [['s'], bar.from, { screw: true }]], order: [['bar', 's']] }], bar.machine), [], 'a screw beside a long bar is not in its way');
});

test('a row, a motor and a long rectangle are patterns too, and so are screws beside a closer pair', () => {
  const row = design([-30, -10, 10, 30].flatMap((x, i) => [block(`w${i}`, [x, 0, 0.5], [8, 8, 1]), block(`s${i}`, [x, 0, -3], [6, 6, 14], [0, 0, 1])])), rowed = (order?: string[][]): string[] => faults([{ moves: [[w], [s, up, { screw: true }]], ...(order ? { order } : {}) }], row);
  assert.deepEqual([rowed([...w, ...s].map(id => [id])), rowed(oneByOne(0, 1, 2, 3)), rowed()], [['GOES_IN_TOGETHER p0'], [], []], 'all washers of a row, then all its screws');
  for (const side of [26, 31, 47.14]) assert.deepEqual([screwed([[0, 0], [side, 0], [0, side]], [0, 1, 2]), screwed([[0, 0], [side, 0], [0, side]])], [['PATTERN_ORDER p0'], []], `a motor of ${side} mm`);
  const long = [[-50, -10], [50, -10], [50, 10], [-50, 10]] as const, beside = [...corners, [60, 0], [70, 0]] as const;
  assert.deepEqual([screwed(long, [0, 1, 2, 3]), screwed(long), screwed(beside, [0, 1, 2, 3, 4, 5]), screwed(beside)], [['PATTERN_ORDER p0'], [], ['PATTERN_ORDER p0'], []]);
  const flanges = design([[0, 0, -3], [0, 20, -3], [10, 0, 27], [10, 20, 27]].map((at, i) => block(`s${i}`, at as Vec, [6, 6, 14], [0, 0, 1])));
  assert.deepEqual(faults([{ moves: [[s, up, { screw: true }]], order: s.map(id => [id]) }], flanges), [], 'two flanges at two heights, one after the other');
});

/** The order the check tells the writer to give the page. */
const told = (wrong?: { alternatives: string[] }): string[][] | undefined => /this order: (.*)$/.exec(wrong?.alternatives.at(-1) ?? '')?.[1]?.split(' | ').map(id => [id]);

test('the screws of a motor keep their own cross when another like them stands nearby, also when the CAD says one part holds all', () => {
  for (const [motor, wrong] of [[[[0, 0], [31, 0], [31, 31], [0, 31]], [0, 1, 2, 3]], [[[0, 0], [31, 0], [0, 31]], [0, 1, 2]]] as [[number, number][], number[]][]) for (const other of [[90, 0], [60, 40], [-60, 0], [80, 80]] as [number, number][]) {
    const at = [...motor, other], last = motor.length, own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), held = connect(design([plate, ...own]), ...own.map(({ id }) => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'clamped' } })));
    const known = (order?: number[]): string[] => faults([first, { shows: ['plate'], moves: [[own.map(({ id }) => id), up, { screw: true }]], ...(order ? { order: order.map(i => [`s${i}`]) } : {}) }], held);
    assert.deepEqual([screwed(at), known(), screwed(at, [...wrong, last]), screwed(at, [last, ...wrong]), known([...wrong, last])], [[], [], ['PATTERN_ORDER p0'], ['PATTERN_ORDER p0'], ['PATTERN_ORDER p1']], `${last} screws and one at ${other.join()}`);
  }
});

test('a plate goes in before the screws that go through it and after the nuts under it, wherever the page names it', () => {
  const n = corners.map((_, i) => `n${i}`), machine = design([...parts, ...corners.map(([x, y], i) => block(`n${i}`, [x, y, -6.5], [6, 6, 3]))]), pages = (names: string[][], order?: string[][]): string[] => faults([{ moves: names.map(own => [own, up, own[0]?.startsWith('s') ? { screw: true } : undefined]), ...(order ? { order } : {}) }], machine), last = (...own: string[]): string[][] => own.map(id => [id]);
  for (const names of [[w, s, ['plate']], [w, s, ['plate'], n], [['plate'], n, s, w], [['s2', 'w2', 'w3'], ['plate'], ['s0', 'w0', 's3', 'w1', 's1'], n]]) assert.deepEqual(pages(names), [], names.join(' then '));
  assert.deepEqual([pages([w, s, ['plate']], [...oneByOne(0, 2, 1, 3), ['plate']]), pages([w, s, ['plate'], n], last('plate', ...n, ...oneByOne(0, 2, 1, 3).flat())), pages([w, s, ['plate'], n], last(...n, 'plate', ...oneByOne(0, 2, 1, 3).flat()))], [['GOES_IN_TOO_EARLY p0'], ['GOES_IN_TOO_EARLY p0', 'GOES_IN_TOGETHER p0'], []]);
});

test('a cover over two screws of a flange that lets the two others through parts them into two pairs', () => {
  const flange = design([block('cover', [0, 0, 2], [80, 80, 4]), ...corners.map(([x, y], i) => block(`s${i}`, [x, y, i < 2 ? -5 : 0], [6, 6, 10], [0, 0, 1]))]), load = (order?: string[][]): string[] => faults([{ moves: [[['cover']], [s, up, { screw: true }]], ...(order ? { order } : {}) }], flange);
  assert.deepEqual([load(), load([['s0'], ['s1'], ['cover'], ['s2'], ['s3']]), load([['cover'], ['s0'], ['s1'], ['s2'], ['s3']])], [[], [], ['GOES_IN_TOO_EARLY p0']]);
});

test('a bracket over one screw and under the head of the next parts their pattern, whatever stands beside it', () => {
  const bracket = block('bracket', [0, -20, 4.5], [60, 20, 3]), tall = corners.map(([x, y], i) => block(`s${i}`, [x, y, i === 1 ? -1.5 : -4], [6, 6, i === 1 ? 17 : 12], [0, 0, 1])), stepped = design([plate, bracket, ...tall]);
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [[['bracket']], [s, up, { screw: true }]] }], stepped), []);
  assert.deepEqual(made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['bracket', ...s] }, how: place('+z', 30) }] }], {}, stepped).wrong, []);
});

test('a screw waits for the part the CAD says it goes into, from whatever side that part comes', () => {
  const machine = (): typeof project => design([plate, ...screws.map(screw => ({ ...screw, name: screw.id }))]), asked = (order?: string[][]): Asked[] => [{ moves: [[s, up, { screw: true }], [['plate'], [90, 0, 0]]], ...(order ? { order } : {}) }];
  assert.deepEqual(faults(asked(), machine()), [], 'nothing tells');
  for (const role of ['clamped', 'threaded-into']) {
    const full = connect(design([plate, ...washers, ...screws].map(part => ({ ...part, name: part.id }))), ...s.map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: role } }))), all = (order?: string[][]): Asked[] => [{ moves: [[w], [s, up, { screw: true }], [['plate'], [90, 0, 0]]], ...(order ? { order } : {}) }], [first] = arrivalFaults(guideOf(all()), full, full.samples);
    assert.deepEqual([first?.code, faults(all(told(first)), full)], ['GOES_IN_TOO_EARLY', []], 'the told order puts the washers after it too');
    const held = connect(machine(), ...s.map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: role } }))), [wrong] = arrivalFaults(guideOf(asked()), held, held.samples), order = told(wrong);
    assert.deepEqual([wrong?.code, order?.[0], faults(asked(order), held), faults(asked([['plate', 's0'], ['s2'], ['s1'], ['s3']]), held)], ['GOES_IN_TOO_EARLY', ['plate'], [], ['GOES_IN_TOO_EARLY p0']], role);
  }
});

test('an insert goes in after the part it is pressed into, named in any order', () => {
  const inserts = corners.map(([x, y], i): Part => ({ id: `i${i}`, name: `i${i}`, at: [x, y, -2], size: [5, 5, 4], axis: [0, 0, 1] })), held = (): typeof project => connect(design([block('bed', [0, 0, -15], [200, 200, 20]), plate, ...inserts]), ...inserts.map(({ id }) => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'threaded-into' } }))), own = inserts.map(({ id }) => id), page = (order: string[][]): string[] => faults([{ moves: [[['plate']], [own]], order }], held());
  assert.deepEqual([page([['plate'], ...own.map(id => [id])]), page([...own.map(id => [id]), ['plate']])], [[], ['GOES_IN_TOO_EARLY p0']]);
  assert.deepEqual(made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['bed'] } }, inputs: [{ part: { occ: [...own, 'plate'] }, how: place('+z', 30) }] }], {}, held()), { orders: [['plate', ...own]], wrong: [] });
});

test('a board and a nut go over a stud that stands already, and the stud itself never goes in before the base it ends in', () => {
  const machine = (post: Partial<Part>): typeof project => design([block('base', [0, 0, -10], [40, 40, 20]), { ...block('post', [0, 0, 2], [5, 5, 24]), ...post }, block('board', [0, 0, 8], [30, 30, 2]), block('nut', [0, 0, 10.5], [6, 6, 3])]);
  const load = (post: Partial<Part>, ...order: string[]): string[] => faults([{ moves: ['base', 'post', 'board', 'nut'].map(id => [[id], up, id === 'post' || id === 'nut' ? { screw: true } : undefined]), order: order.map(id => [id]) }], machine(post));
  const stud: Partial<Part> = { axis: [0, 0, 1] }, screw: Partial<Part> = { head: [0, 0, 1] };
  assert.deepEqual([load(stud, 'base', 'post', 'board', 'nut'), load(stud, 'base', 'board', 'post', 'nut'), load(stud, 'post', 'base', 'board', 'nut')], [[], [], ['GOES_IN_TOO_EARLY p0']]);
  assert.deepEqual(load(screw, 'base', 'post', 'board', 'nut'), ['GOES_IN_TOO_EARLY p0'], 'nothing goes over the head of a screw');
  const nameless = design([block('washer', [0, 0, 0.5], [7, 7, 0.5]), block('long', [0, 0, -11], [5.5, 5.5, 30])]), pair = (...order: string[]): string[] => faults([{ moves: [[['long']], [['washer']]], order: order.map(id => [id]) }], nameless);
  assert.deepEqual([pair('washer', 'long'), pair('long', 'washer')], [[], ['GOES_IN_TOO_EARLY p0']], 'a project that never said which parts are screws');
});

test('set screws that ride along with their hub and only then turn in have nothing wrong with them', () => {
  const sides = [[3, 0], [-3, 0]] as const, hub = connect(design([block('hub', [0, 0, 5], [16, 16, 10]), ...sides.map(([x], i) => block(`s${i}`, [x, 0, 5], [2, 4, 4], [Math.sign(x), 0, 0]))]), ...sides.map((_, i) => ({ kind: 'fastens', roles: { [`s${i}`]: 'fastener', hub: 'threaded-into' } })));
  const guide = guideOf([{ moves: [[['hub'], up, undefined, [0, 0, 2]], ...sides.map(([x], i): NonNullable<Asked['moves']>[number] => [[`s${i}`], [x, 0, 30], undefined, [x, 0, 2]])] }, { moves: [[['hub'], [0, 0, 2]], ...sides.flatMap(([x], i): NonNullable<Asked['moves']> => [[[`s${i}`], [x, 0, 2], undefined, [x, 0, 0]], [[`s${i}`], [x, 0, 0], { screw: true }]])] }]);
  guide.pages[1]?.moves?.forEach(move => { if (move.how) move.start = 500; });
  assert.deepEqual(arrivalFaults(guide, hub, hub.samples), []);
});

test('where only the CAD says that far screws hold one part, the check gives the order to write', () => {
  const at = [[-60, -10], [0, -10], [60, -10], [60, 10], [0, 10], [-60, 10]] as const, own = at.map(([x, y], i): Part => ({ ...block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1]), name: `s${i}` })), ids = own.map(({ id }) => id), held = connect(design([...own, block('strip', [0, 0, -8], [130, 30, 4])]), ...ids.map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', strip: 'clamped' } })));
  const asked = (order?: string[][]): Asked[] => [{ moves: [[ids, up, { screw: true }]], ...(order ? { order } : {}) }], [wrong] = arrivalFaults(guideOf(asked()), held, held.samples), order = told(wrong);
  assert.deepEqual([wrong?.code, order?.length, faults(asked(order), held)], ['PATTERN_ORDER', 6, []]);
});

test('screws the page does not call screws are refused with the word that puts them right', () => {
  const [wrong, ...more] = arrivalFaults(guideOf([first, { shows: ['plate'], moves: [[s]] }]), project, project.samples);
  assert.deepEqual([wrong?.code, wrong?.alternatives.some(way => way.includes('how.screw')), more], ['PATTERN_ORDER', true, []]);
});

test('screws that were put on their washers or in their holes before still go in one hole after another, also when the page does not call them screws', () => {
  const all = [...w, ...s], pairs: Asked = { shows: ['plate', ...all], moves: [[w, [0, 0, 60], undefined, up], [s, [0, 0, 60], { screw: true }, up]] }, short: Asked = { shows: ['plate', ...all], moves: [[w], [s, up, { screw: true }, [0, 0, 5]]] };
  assert.deepEqual([faults([first, pairs, { shows: ['plate'], moves: [[all, up, { screw: true }]] }]), faults([first, pairs, { shows: ['plate'], moves: [[all]] }])], [[], ['GOES_IN_TOGETHER p2']]);
  assert.deepEqual([faults([first, short, { shows: ['plate', ...w], moves: [[s, [0, 0, 5], { screw: true }]] }]), faults([first, short, { shows: ['plate', ...w], moves: [[s, [0, 0, 5]]] }])], [[], ['GOES_IN_TOGETHER p2']]);
  assert.deepEqual(faults([first, pairs, { moves: [[['plate', ...all]]] }]), [], 'the plate carries its screws along');
  const home = (...order: string[][]): string[] => faults([first, short, { shows: ['plate', ...w], moves: [[s, [0, 0, 5]]], order }]);
  assert.deepEqual([home(['s0'], ['s2'], ['s1'], ['s3']), home(['s0'], ['s1'], ['s2'], ['s3']), home(['s0', 's1'], ['s2', 's3'])], [[], ['PATTERN_ORDER p2'], ['GOES_IN_TOGETHER p2']], 'the last few millimetres count too');
  const five: Vec = [0, 0, 5], whole: Asked = { shows: ['plate', ...all], moves: [[['plate']]] }, loosely = (...order: string[][]): string[] => faults([whole, { shows: ['plate'], moves: [[w, up, undefined, five], [s, up, { screw: true }, five]], ...(order.length ? { order } : {}) }]);
  assert.deepEqual([loosely(), loosely(w, s), loosely(['s0'], ['w0'], ...oneByOne(2, 1, 3))], [[], ['GOES_IN_TOGETHER p1'], ['GOES_IN_TOO_EARLY p1']], 'a picture of the whole before it makes no short load right');
  const legs = guideOf([whole, { shows: ['plate'], moves: [[w, [30, 0, 30], undefined, up], [s, [30, 0, 30], undefined, up], [w], [s, up, { screw: true }]], order: [w, s] }]);
  legs.pages[1]?.moves?.slice(2).forEach(move => { move.start = 500; });
  assert.deepEqual(arrivalFaults(legs, project, project.samples).map(({ code }) => code), ['GOES_IN_TOGETHER'], 'nor one that comes round a corner');
  const aside: Vec = [30, 0, 30], round = guideOf([first, { shows: ['plate', ...all], moves: [[w, [30, 0, 60], undefined, aside], [s, [30, 0, 60], { screw: true }, aside]] }, { shows: ['plate'], moves: [[all, aside, undefined, up], [all, up, { screw: true }]], order: [0, 1, 2, 3].map(i => [`w${i}`, `s${i}`]) }]);
  round.pages[2]?.moves?.slice(1).forEach(move => { move.start = 500; });
  assert.deepEqual(arrivalFaults(round, project, project.samples).map(({ code }) => code), ['PATTERN_ORDER'], 'pairs that come round a corner go across too');
  const n = corners.map((_, i) => `n${i}`), nutted = design([plate, ...screws, ...corners.map(([x, y], i) => block(`n${i}`, [x, y, -8.5], [10, 6, 3]))]), pair = (i: number): string[] => [`n${i}`, `s${i}`];
  const hung = (how?: Json, order?: string[][], to: Vec = [0, 0, 0]): string[] => faults([first, { shows: ['plate', ...n, ...s], moves: [[n, [0, 0, 60], undefined, up], [s, [0, 0, 60], { screw: true }, up]] }, { shows: ['plate'], moves: [[[...n, ...s], up, how, to]], ...(order ? { order } : {}) }], nutted);
  for (const how of [{ screw: true }, undefined]) assert.deepEqual([hung(how, [0, 2, 1, 3].map(pair)), hung(how, [0, 1, 2, 3].map(pair)), hung(how, [[...n, ...s]]), hung(how, [[...n, ...s]], five), hung(how, [n, s])], [[], ['PATTERN_ORDER p2'], ['GOES_IN_TOGETHER p2'], ['GOES_IN_TOGETHER p2'], ['GOES_IN_TOGETHER p2', 'UNIT_APART p2']], 'T-nuts on their screws');
  assert.deepEqual(hung({ screw: true }), []);
  const capped = design([plate, ...washers, ...screws, block('cover', [-20, -20, 6], [16, 16, 3])]), once = (order: string[][]): string[] => faults([first, { shows: ['plate', ...all], moves: [[w, [0, 0, 60], undefined, up], [s, [0, 0, 60], { screw: true }, up]] }, { shows: ['plate'], moves: [[['cover', ...all], up, { screw: true }]], order }], capped);
  assert.deepEqual([[0, 1, 2, 3], [0, 2, 1, 3]].map(turns => once([...turns.map(i => [`w${i}`, `s${i}`]), ['cover']])), [['PATTERN_ORDER p2'], []], 'a cover that moves with the screws is none');
  const three = w.slice(0, 3), mixed = (...order: number[]): string[] => faults([first, { shows: ['plate', ...three, ...s], moves: [[three, [0, 0, 60], undefined, up], [s, [0, 0, 60], { screw: true }, up]] }, { shows: ['plate'], moves: [[[...three, ...s], up, { screw: true }]], order: order.map(i => [...three.filter(id => id === `w${i}`), `s${i}`]) }]);
  assert.deepEqual([mixed(0, 2, 1, 3), mixed(0, 1, 2, 3)], [[], ['PATTERN_ORDER p2']], 'one screw without a washer belongs to the pattern');
});

test('a build whose own parts of the page go in wrong is found behind builds that are fine', () => {
  const both = design(parts, ['A', 'B'].map(v => ({ params: { v }, parts: parts.map(({ id }) => id) }))), page = (how: Json, from: Vec = up): Asked[] => [first, { shows: ['plate'], moves: [[['w0@A']], [['w0@B'], from], [['s0@A'], up, { screw: true }], [['s0@B'], up, { screw: true, ...how }]] }];
  assert.deepEqual([page({}), page({ gap: 0 }), page({}, [30, 0, 0])].map(asked => arrivalFaults(guideOf(asked), both, both.samples).map(({ code, sample, builds }) => [code, sample, builds])), [[], [['WAITS_IN_THE_WAY', 'B', 1]], [['COMES_FROM_ASIDE', 'B', 1]]]);
});

test('a build is judged by what it went through before, and by what stands still in it', () => {
  const both = design(parts, ['A', 'B'].map(v => ({ params: { v }, parts: parts.map(({ id }) => id) }))), codesOf = (asked: Asked[], ...builds: number[]): string[] => arrivalFaults(guideOf(asked), both, builds.map(i => must(both.samples[i], 'a build'))).map(({ code, sample }) => `${code} ${sample}`);
  const joinedInA: Asked[] = [{ shows: ['plate', 'w0', 's0'], moves: [[['plate']], [['w0@A', 's0@A']]] }, { shows: ['plate'], moves: [[['w0', 's0']]], order: [['w0', 's0']] }];
  assert.deepEqual([codesOf(joinedInA, 1), codesOf(joinedInA, 0, 1)], [['GOES_IN_TOGETHER B'], ['GOES_IN_TOGETHER B']]);
  const high: Vec = [0, 0, -40], from: Vec = [0, 0, -10], heldInA: Asked[] = [{ shows: ['plate', ...w, ...s], moves: [[['plate']]] }, { shows: ['plate@A'], lay: [[['plate@A'], high]], moves: [[w, from, undefined, high], [s, from, { screw: true }, high]], order: [w, s] }];
  assert.deepEqual([codesOf(heldInA, 0), codesOf(heldInA, 1, 0)], [['GOES_IN_TOGETHER A'], ['GOES_IN_TOGETHER A']]);
});

test('two pieces of one kind may go in at once behind each other, never inside each other', () => {
  const load = (gap: number, from: Vec = up): string[] => faults([{ moves: [[['p0'], from], [['p1']]], order: [['p0', 'p1']] }], design([block('p0', [0, 0, 2.5], [100, 50, 5]), block('p1', [0, 0, 7.5 + gap], [100, 50, 5])]));
  assert.deepEqual([load(7), load(1), load(7, [0, 0, 40]), load(7, [0, 0, 70])], [[], ['GOES_IN_TOGETHER p0'], ['GOES_IN_TOGETHER p0'], ['GOES_IN_TOGETHER p0']], 'nor through each other');
});

test('washers of two holes that nearly meet are not joined to each other', () => {
  const near = design([0, 9.2].flatMap((x, i) => [block(`w${i}`, [x, 0, 0.5], [9, 9, 1]), block(`s${i}`, [x, 0, -3], [6, 6, 14], [0, 0, 1])])), both = [['w0', 'w1'], ['s0', 's1']] as [string[], string[]];
  assert.deepEqual(faults([{ moves: both.map((own, i): NonNullable<Asked['moves']>[number] => [own, [0, 0, 60], i ? { screw: true } : undefined, up]) }, { moves: both.map((own, i): NonNullable<Asked['moves']>[number] => [own, up, i ? { screw: true } : undefined]) }], near), []);
});

test('joined parts that turn one after the other come apart', () => {
  const beside = design([block('a', [0, 0, 0], [10, 10, 10]), block('b', [10, 0, 0], [10, 10, 10])]), stacked = design([block('a', [0, 0, 0], [100, 40, 5]), block('b', [0, 0, 5], [40, 100, 5])]), turned = (both: typeof project, order?: string[][]): string[] => { const guide = guideOf([{ moves: [[['a']], [['b']]] }, { moves: [[['a', 'b'], [0, 0, 0]]], ...(order ? { order } : {}) }]); must(guide.pages[1], 'the page').moves = [{ of: must(guide.pages[1]?.moves?.[0], 'its move').of, start: 0, ms: 500, turn: [[0, 0, 0, 1], [0, 0, Math.SQRT1_2, Math.SQRT1_2]], about: { at: [0, 0, 0] }, cart: 'm0' }]; return arrivalFaults(guide, both, both.samples).map(({ code }) => code); };
  for (const both of [beside, stacked]) assert.deepEqual([turned(both), turned(both, [['a'], ['b']])], [[], ['UNIT_APART']]);
});

test('drawn copies are judged where they stand', () => {
  const guide = guideOf([first, { shows: ['plate'], moves: [[['tmpdup|c']], [['s2'], up, { screw: true }]], order: [['tmpdup|c', 's2']] }]), at = guide.lists.push([guide.parts.push('occ|w0') - 1]) - 1, copied = (offset: Vec): string[] => arrivalFaults({ ...guide, copies: [{ id: 'c', of: at, page: 1, copies: 1, offset }] }, project, project.samples).map(({ code }) => code);
  assert.deepEqual([copied([40, 40, 0]), copied([0, 40, 0])], [['GOES_IN_TOGETHER'], []], 'the copy of a washer under the screw of its own hole, and at another hole');
});

test('a page its owner wants otherwise passes with what was said and when, for the pieces of its own order only', () => {
  const [, page] = holes([['w0', 's0']]), approved = { said: 'Leave it', on: '2026-01-31' };
  assert.deepEqual(faults([first, { ...page, approved }]), []);
  assert.deepEqual(faults([first, { ...must(page, 'a page'), order: [['w0'], ['s0']], approved, moves: [[w], [s, up, { screw: true, gap: 0 }]] }]), ['WAITS_IN_THE_WAY p1'], 'the other three holes are judged');
});

test('the screws of two parts side by side go across as a whole or part by part', () => {
  const halves = [-1, 1].map((side): Part => ({ id: side < 0 ? 'left' : 'right', name: 'half', at: [side * 20, 0, -2.5], size: [38, 80, 5] })), order = oneByOne(0, 3, 1, 2);
  assert.deepEqual(faults(holes(order)), ['PATTERN_ORDER p1']);
  const both = connect(design([...parts, ...halves]), { kind: 'fastens', roles: { s0: 'fastener', s3: 'fastener', left: 'clamped' } }, { kind: 'fastens', roles: { s1: 'fastener', s2: 'fastener', right: 'clamped' } });
  assert.deepEqual([faults(holes(order), both), faults(holes(oneByOne(0, 2, 1, 3)), both)], [[], []]);
  const turns = oneByOne(0, 1, 2, 3);
  assert.deepEqual(faults(holes(turns), both), ['PATTERN_ORDER p1'], 'not from one part to the other and back');
  const motor = connect(design([[0, 0], [31, 0], [0, 31]].map(([x = 0, y = 0], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1]))), ...[0, 1].map(i => ({ kind: 'fastens', roles: { [`s${i}`]: 'fastener', clip: 'clamped' } })));
  assert.deepEqual(faults([{ moves: [[s.slice(0, 3), up, { screw: true }]], order: [['s0'], ['s1'], ['s2']] }], motor), ['PATTERN_ORDER p0'], 'a clip under two screws of a motor does not part it');
  const clipped = connect(design([...parts, block('clip', [0, 20, 2], [60, 10, 1])]), ...s.map((id, i) => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'clamped', ...(i > 1 ? { clip: 'clamped' } : {}) } })));
  assert.deepEqual([faults(holes(oneByOne(0, 1, 2, 3)), clipped), faults(holes(oneByOne(0, 2, 1, 3)), clipped)], [['PATTERN_ORDER p1'], []], 'a clip under two of them does not part what the plate holds together');
});

test('joined parts stay joined, and a part does not leave the picture and come back while the scene goes on', () => {
  const joined: Asked = { shows: ['plate', 'w0', 's0'], moves: [[['w0']], [['s0']]] };
  assert.deepEqual(faults([first, joined, { shows: ['plate'], moves: [[['w0', 's0'], [0, 0, 0], undefined, up]] }]), []);
  const lifted = (to: Vec): Asked => ({ shows: ['plate'], moves: [[['w0'], [0, 0, 0], undefined, up], [['s0'], [0, 0, 0], undefined, to]], order: [['w0'], ['s0']] });
  assert.deepEqual([faults([first, joined, lifted(up)]), faults([first, joined, lifted([0, 0, 60])])], [['UNIT_APART p2'], []], 'one after the other is wrong, taken apart on purpose is not');
  assert.deepEqual(faults([first, joined, { ...lifted(up), approved: { said: 'The washer first, on purpose', on: '2026-01-31' } }]), [], 'nor what the owner wants so');
  assert.deepEqual(faults([{ shows: ['plate', 'w0'] }, { shows: ['plate'] }, { shows: ['plate', 'w0'] }].map(own => ({ ...own, moves: [[['s0']]] }))), ['PART_FLICKERS p1']);
  assert.deepEqual(faults([{ shows: ['plate', 'w0'] }, { shows: ['s1'] }, { shows: ['plate', 'w0'] }]), [], 'another scene in between is no flicker');
});

/** The guide of these joins over the four holes, the order of each page that has one, and what the gate says of it. */
function made(joins: Json[], steps: Json = {}, of = project): { orders: string[][]; wrong: string[] } {
  const model = modelOf(of, joins, steps);
  assert.deepEqual(blocking(model), []);
  const { guide, pages } = compileGraph(model);
  return { orders: guide.pages.flatMap(({ order }) => order ? [order.map(at => bare(publishedParts(guide, at)).join('+'))] : []), wrong: arrivalProblems(guide, of, of.samples, new Map([...pages].map(([page, { join }]) => [page, join]))).map(({ code, join }) => `${code} ${join ?? ''}`) };
}
const pin = block('pin', [8, 3, 1], [6, 6, 6]), across = [0, 2, 1, 3].flatMap(i => [`w${i}`, `s${i}`]), stacked = (washer: string[], screw: string[]): Json => ({ stack: [{ occ: washer }, { occ: screw }], how: { kind: 'stack', dir: '+z', distance: 30 } });

test('a stack over four holes loads one hole after another, across, also when each hole is its own', () => {
  const input = stacked(w, s), apart = design(parts.map(part => part.id.startsWith('w') ? { ...part, name: `washer ${part.id}` } : part));
  for (const [of, teaching] of [[project, {}], [project, { load: { teaching: { batches: [[0]], copies: false } } }], [apart, {}]] as const) assert.deepEqual(made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [input] }], teaching, of), { orders: [across], wrong: [] });
});

test('on a unit that lies turned on the bench the pieces load along the axis they have there', () => {
  for (const [axis, angle] of [['+x', 90], ['+x', 180], ['+y', 30]] as const) {
    const bench: Json = { id: 'bench', verb: 'given', parts: ['plate'], chapter: 'Build', workingFrame: { axis, angle, pivot: { part: { occ: ['plate'] }, at: [0.5, 0.5, 0.5] } } }, load: Json = { id: 'load', chapter: 'Build', base: { result: 'bench' }, inputs: [stacked(w, s)] };
    assert.deepEqual(made([bench, load], { load: { teaching: { batches: [[0]], copies: false } } }), { orders: [across], wrong: [] }, `${axis} ${angle}`);
  }
});

test('screws put in loose go across, and so they do when they are tightened', () => {
  const load: Json = { id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: s }, how: place('+z', 30), held: true }] }, tight: Json = { id: 'tight', verb: 'retighten', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: s }], distance: 4 };
  assert.deepEqual(made([load, tight], {}, design([plate, ...screws])), { orders: [['s0', 's2', 's1', 's3'], ['s0', 's2', 's1', 's3']], wrong: [] });
});

test('screws and stacks that went in short are pushed home hole by hole, across', () => {
  const push = (input: Json, ...parts: string[]): ReturnType<typeof made> => made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ ...input, short: 5 }] }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: parts }] }]);
  const loose = push({ part: { occ: s }, how: place('+z', 30) }, ...s), stacks = push(stacked(w, s), ...w, ...s);
  assert.deepEqual([loose.orders.at(-1), loose.wrong, stacks.orders.at(-1), stacks.wrong], [['s0', 's2', 's1', 's3'], [], [0, 2, 1, 3].map(i => `s${i}+w${i}`), []]);
});

test('a T-nut goes in and is pushed home with its own screw, and what stands beside the screws before them', () => {
  const nuts = corners.map(([x, y], i) => block(`n${i}`, [x, y, -8.5], [10, 6, 3])), n = nuts.map(({ id }) => id), short = (input: Json, of: typeof project, ...parts: string[]): ReturnType<typeof made> => made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ ...input, short: 5 }] }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: parts }] }], {}, of);
  const loaded = short(stacked(n, s), design([plate, ...nuts, ...screws]), ...n, ...s), [beside, touching] = [pin, block('pin', [-14, -20, 1], [6, 6, 6])].map(own => short({ part: { occ: ['pin', ...s] }, how: place('+z', 30) }, design([plate, own, ...screws]), 'pin', ...s));
  assert.deepEqual([loaded.orders, loaded.wrong], [[[0, 2, 1, 3].flatMap(i => [`n${i}`, `s${i}`]), [0, 2, 1, 3].map(i => `n${i}+s${i}`)], []]);
  assert.deepEqual([beside?.orders.at(-1), beside?.wrong, touching?.orders.at(-1), touching?.wrong], [['pin', 's0', 's2', 's1', 's3'], [], ['pin+s0', 's2', 's1', 's3'], []]);
});

test('parts that stand at different heights, under a cover or in the air are pushed home in their turn', () => {
  const bed: Part = { id: 'bed', name: 'bed', at: [0, 0, -30], size: [200, 200, 20] }, given: Json = { id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, on = { result: 'bed' }, home = (of: string, ...parts: string[]): Json => ({ id: 'home', verb: 'push', chapter: 'Build', base: { result: of }, parts: [{ occ: parts }] });
  const short = (deep: Record<number, string[]>, ...parts: string[]): Json[] => [given, { id: 'load', chapter: 'Build', base: on, inputs: Object.entries(deep).map(([mm, occ]) => ({ part: { occ }, how: place('+z', 40), short: Number(mm) })) }, home('load', ...parts)];
  const cover = block('cover', [0, -20, 8], [60, 20, 4]), pins = [0, 1, 2].map(i => block(`p${i}`, [i * 20 - 20, 0, -17], [6, 6, 6])), across = ['s0', 's2', 's1', 's3'];
  const pushed = (joins: Json[], ...of: Part[]): [string[] | undefined, string[]] => { const { orders, wrong } = made(joins, { home: { teaching: { batches: [[0]], copies: false } } }, design([bed, ...of])); return [orders.at(-1), wrong.filter(line => line.endsWith('home'))]; };
  assert.deepEqual(pushed(short({ 5: ['cover', ...s] }, 'cover', ...s), ...screws, cover), [[...across, 'cover'], []]);
  assert.deepEqual(pushed(short({ 5: ['p0'], 9: ['p1'], 13: ['p2'] }, 'p0', 'p1', 'p2'), ...pins), [['p0', 'p1', 'p2'], []]);
  assert.deepEqual(pushed(short({ 10: ['plate'], 5: s }, 'plate', ...s), plate, ...screws), [['plate', ...across], []]);
  for (const own of [s, [...w, ...s]]) assert.deepEqual(pushed([{ id: 'air', verb: 'given', parts: [{ occ: own }], how: place('+z', 30), chapter: 'Build' }, home('air', ...own)], ...washers.filter(({ id }) => own.includes(id)), ...screws), [own === s ? across : [0, 2, 1, 3].flatMap(i => [`w${i}`, `s${i}`]), []]);
  const three = w.slice(1), lying = block('cover', [0, -20, 6], [60, 20, 4]), lid = block('lid', [0, -20, 10], [20, 10, 4]), knob = block('knob', [-20, -20, 6], [8, 8, 4]);
  assert.deepEqual(pushed(short({ 5: three, 10: s }, ...three, ...s), ...washers.slice(1), ...screws), [['w1+w2+w3', ...across], []], 'a screw without a washer waits for its turn');
  assert.deepEqual(pushed(short({ 5: ['lid', 'cover', ...s] }, 'lid', 'cover', ...s), ...screws, lying, lid), [[...across, 'cover+lid'], []], 'what lies on two screws waits for all of them');
  const low = screws.map(part => part.id === 's1' ? { ...part, at: [20, -20, -4] as Vec } : part);
  assert.deepEqual(pushed(short({ 5: ['cover', ...s] }, 'cover', ...s), ...low, lying), [[...across, 'cover'], []], 'also when it touches only one of them');
  assert.deepEqual(pushed(short({ 5: ['knob', ...s] }, 'knob', ...s), ...screws, knob), [['knob+s0', 's2', 's1', 's3'], []], 'what sits on one screw goes with it');
  const n = corners.map((_, i) => `n${i}`), deep = corners.map(([x, y], i) => block(`n${i}`, [x, y, -17], [10, 6, 3]));
  assert.deepEqual(pushed(short({ 5: [...n, 'pin', ...s] }, ...n, 'pin', ...s), ...deep, ...screws, block('pin', [-14, -20, 1], [9, 9, 6])), [[...n, 'pin+s0', 's2', 's1', 's3'], []], 'a screw is no plate, whatever hangs on it');
});

test('a bracket that hangs on its own two screws goes home as one thing, and the loose screws beside it hole by hole', () => {
  const far = [-10, 10].map((x, i) => block(`a${i}`, [x + 120, 0, -3], [6, 6, 14], [0, 0, 1])), a = ['a0', 'a1'], machine = design([plate, ...screws, block('bracket', [120, 0, 1], [40, 20, 3]), ...far]), all = ['bracket', ...a, ...s];
  const once = (...order: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[all, [0, 0, 60], undefined, up]] }, { shows: ['plate'], moves: [[all, up]], order }], machine).filter(line => line.endsWith('p2'));
  assert.deepEqual([once(all), once(['bracket', ...a], ...[0, 2, 1, 3].map(i => [`s${i}`]))], [['GOES_IN_TOGETHER p2'], []]);
  const { orders, wrong } = made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: all }, how: place('+z', 30), short: 5 }] }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: all }] }], {}, machine);
  assert.deepEqual([orders.at(-1), wrong], [['a0+a1+bracket', 's0', 's2', 's1', 's3'], []]);
});

test('a screw that hangs above its T-nut without touching it is still the screw of its hole', () => {
  const long = (i: number): number => i === 1 ? 7 : 14, nutted = design([plate, ...corners.flatMap(([x, y], i) => [block(`s${i}`, [x, y, 4 - long(i) / 2], [6, 6, long(i)], [0, 0, 1]), block(`n${i}`, [x, y, i === 1 ? -4 : -9], [10, 6, 3])])]);
  const pushed = (...order: number[]): string[] => { const own = corners.flatMap((_, i) => [`s${i}`, `n${i}`]), at = (id: string, mm: number): Vec => [0, 0, id.startsWith('s') ? mm + 4 : mm]; const guide = guideOf([first, { shows: ['plate'], moves: own.map(id => [[id], at(id, 60), undefined, at(id, 4)]) }, { shows: ['plate'], moves: own.map(id => [[id], at(id, 4), undefined, at(id, 0)]), order: order.map(i => [`s${i}`, `n${i}`]) }]); guide.pages[2]?.moves?.forEach((move, k) => { move.cart = `m${k >> 1}`; }); return arrivalFaults(guide, nutted, nutted.samples).flatMap(({ code, page }) => page === 'p2' ? [code] : []); };
  assert.deepEqual([pushed(0, 1, 2, 3), pushed(0, 2, 1, 3)], [['PATTERN_ORDER'], []]);
});

test('two clamps on a screw each and the bearing between them are one thing', () => {
  const held = design([plate, block('a', [-10, 0, 5], [10, 10, 10]), block('b', [10, 0, 5], [10, 10, 10]), block('bearing', [0, 0, 5], [10, 10, 6]), block('s0', [-10, 0, 4], [6, 6, 14], [0, 0, 1]), block('s1', [10, 0, 4], [6, 6, 14], [0, 0, 1])]), all = ['a', 'b', 'bearing', 's0', 's1'];
  const installed = (order?: string[][]): string[] => faults([first, { moves: all.map((id): NonNullable<Asked['moves']>[number] => [[id], id === 'bearing' ? [0, 30, 60] : [0, 0, 90], id.startsWith('s') ? { screw: true } : undefined, [0, 0, 60]]), order: all.map(id => [id]) }, { shows: ['plate'], moves: [[all, [0, 0, 60]]], ...(order ? { order } : {}) }], held).filter(line => line.endsWith('p2'));
  assert.deepEqual([installed(), installed([['a', 's0'], ['b', 's1'], ['bearing']])], [[], ['UNIT_APART p2']]);
});

test('what covers some screws of a pattern goes on after all of them, and a pin among them is no screw', () => {
  for (const cover of [block('cover', [0, -20, 8], [60, 20, 4]), block('cover', [20, -20, 8], [12, 12, 3])]) {
    const machine = design([...parts, cover]), load = (order?: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[['cover']], [w], [s, up, { screw: true }]], ...(order ? { order } : {}) }], machine);
    assert.deepEqual([load(), load([...oneByOne(0, 2, 1, 3), ['cover']]), load([...oneByOne(0, 1, 2, 3), ['cover']]), load([['cover'], ...oneByOne(0, 2, 1, 3)])], [[], [], ['PATTERN_ORDER p1'], ['GOES_IN_TOO_EARLY p1']]);
    assert.deepEqual(made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['cover', ...w, ...s] }, how: place('+z', 30) }] }], {}, machine), { orders: [[...across, 'cover']], wrong: [] });
  }
  const layers = [block('cover', [0, -20, 8], [60, 20, 4]), block('lid', [0, -20, 12], [20, 10, 4]), block('pin', [0, -20, 11], [4, 4, 8])], high = design([...parts, ...layers].map(part => ({ ...part, name: part.id }))), named = ['lid', 'pin', 'cover', ...s];
  const [wrong] = arrivalFaults(guideOf([first, { shows: ['plate'], moves: [[['lid']], [s, up, { screw: true }]], order: [['lid'], ...s.map(id => [id])] }, ]), high, high.samples);
  assert.deepEqual([faults([first, { shows: ['plate'], moves: named.map(id => [[id], up, id.startsWith('s') ? { screw: true } : undefined]) }], high), wrong?.code], [[], 'PATTERN_ORDER'], 'a lid on the cover waits for the cover, and so for the screws');
  assert.deepEqual(made([{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: named }, how: place('+z', 30) }] }], {}, design([plate, ...screws, ...layers])).wrong, []);
  const pinned = (order?: string[][]): string[] => faults([{ moves: [[['plate', 'pin']], [w], [s, up, { screw: true }]], ...(order ? { order: [['plate', 'pin'], ...order] } : {}) }], design([...parts, pin]));
  assert.deepEqual([pinned(), pinned(oneByOne(0, 1, 2, 3)), pinned([w, s])], [[], ['PATTERN_ORDER p0'], ['GOES_IN_TOGETHER p0']]);
});

test('hardware that waits in the air while the part before it goes in was not joined there', () => {
  const bed: Part = { id: 'bed', name: 'bed', at: [0, 0, -15], size: [80, 80, 20] }, joins: Json[] = [{ id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, { id: 'close', chapter: 'Build', base: { result: 'bed' }, inputs: [{ part: { occ: ['plate'] }, how: place('+z', 60) }] }, { id: 'turn', chapter: 'Build', base: { result: 'close' }, inputs: [stacked(['w0'], ['s0'])] }];
  assert.deepEqual(made(joins, { turn: { continues: 'close' } }, design([...parts, bed])), { orders: [['plate'], ['w0', 's0']], wrong: [] });
});

test('one input of a join names a pattern in any order, and separate inputs in a wrong order are refused with the join and the page', () => {
  const load = (...inputs: string[][]) => modelOf(project, [{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: inputs.map(occ => ({ part: { occ }, how: occ[0]?.startsWith('s') ? { kind: 'screw', distance: 30 } : place('+z', 30) })) }], inputs.length > 1 ? { load: { teaching: { batches: [inputs.map((_, i) => i)] } } } : {});
  const orderOf = (...inputs: string[][]) => { const model = load(...inputs); assert.deepEqual(blocking(model), []); const { guide, pages } = compileGraph(model); return { guide, pages, order: guide.pages.flatMap(({ order = [] }) => order.map(at => bare(publishedParts(guide, at)).join('+'))) }; };
  assert.deepEqual([orderOf(s).order, orderOf(['s3', 's1', 's0', 's2']).order], [['s0', 's2', 's1', 's3'], ['s3', 's1', 's0', 's2']], 'only a wrong order is put right');
  const { guide, pages, order } = orderOf(['s0'], ['s1'], ['s2'], ['s3']), wrong = arrivalProblems(guide, project, project.samples, new Map([...pages].map(([page, { join }]) => [page, join])));
  assert.deepEqual([order, wrong.map(({ code, join, sample }) => [code, join, sample])], [['s0', 's1', 's2', 's3'], [['PATTERN_ORDER', 'load', 'one']]]);
});
