// Pieces that already wait a little above their seat, that come round a corner, ride along or stand beside a pattern: a push home is a load like any other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildGuide, type Vec } from '../../core/guide.ts';
import { courseOf, standsAt } from '../../core/motion.ts';
import { must } from '../../server/checked.ts';
import { arrivalFaults } from '../../server/joins/played_arrivals.ts';
import { type Asked, block, corners, faults, first, guideOf, made, plate, plays, s, screwed, screws, told, up, w, washers } from './joins_arrivals.support.ts';
import { blocking, connect, design, type Json, modelOf, place, planOf, played } from './joins_boxes.support.ts';

const five: Vec = [0, 0, 5], high: Vec = [0, 0, 8], aside: Vec = [30, 0, 30], turned = { screw: true } as const, across = ['s0', 's2', 's1', 's3'], one = (ids: readonly string[]): string[][] => ids.map(id => [id]);
const above = block('cover', [0, -20, 8], [60, 20, 4]), lying = block('cover', [0, -20, 6], [60, 20, 4]), covered = design([plate, ...washers, ...screws, above]), touching = design([plate, ...washers, ...screws, lying]);
const last = (lines: readonly string[], page: string): string[] => lines.filter(line => line.endsWith(page));

test('what lies over screws that wait short goes home after them, by itself and in every order a page gives', () => {
  for (const machine of [covered, touching]) {
    const near: Asked = { shows: ['plate'], moves: [[['cover'], up, undefined, five], [s, up, turned, five]], order: one([...across, 'cover']) }, home = (order?: string[][], from = five): Asked[] => [first, { ...near, moves: [[['cover'], up, undefined, from], [s, up, turned, from]] }, { shows: ['plate'], moves: [[['cover'], from], [s, from, turned]], ...(order ? { order } : {}) }];
    assert.deepEqual([faults(home(), machine), plays(home(), machine)], [[], [...across, 'cover']]);
    for (const from of [five, high]) for (const wrong of [one(['cover', ...across]), [['cover', 's0'], ...one(['s2', 's1', 's3'])], [['cover', ...s]]]) assert.ok(last(faults(home(wrong, from), machine), 'p2').length, JSON.stringify(wrong));
  }
  const both = (order?: string[][]): Asked[] => [{ moves: [[['plate'], up, undefined, [0, 0, 10]], [s, up, turned, five]], order: one(['plate', ...across]) }, { moves: [[['plate'], [0, 0, 10]], [s, five, turned]], ...(order ? { order } : {}) }];
  assert.deepEqual([last(faults(both(one([...across, 'plate']))), 'p1'), last(faults(both()), 'p1')], [['GOES_IN_TOO_EARLY p1'], []], 'the plate they go through first');
  const all: Asked[] = [{ moves: [[['plate', 'cover'], up, undefined, five], [s, up, turned, five]], order: one(['plate', ...across, 'cover']) }, { moves: [[['plate', 'cover'], five], [s, five, turned]], order: [['plate', 'cover', ...s]] }];
  assert.deepEqual(last(faults(all, covered), 'p1'), ['GOES_IN_TOGETHER p1'], 'a plate with its screws is one thing, what covers them is not');
});

test('a bracket on its own screws takes no screw of a pattern along', () => {
  const own = [-10, 10].map((x, i) => block(`a${i}`, [x + 120, 0, -3], [6, 6, 14], [0, 0, 1])), machine = design([plate, ...screws, block('bracket', [120, 0, 1], [40, 20, 3]), ...own]), bolts = ['a0', 'a1', ...s];
  for (const moves of [[[['bracket']], [bolts, up, turned]], [[['bracket', ...bolts]]]] as NonNullable<Asked['moves']>[]) {
    const home = (...order: string[][]): string[] => last(faults([first, { shows: ['plate'], moves: moves.map(([ids, , how]) => [ids, [0, 0, 60], how, up]) }, { shows: ['plate'], moves, order }], machine), 'p2');
    assert.deepEqual([home(['bracket', 'a0', 'a1', 's0'], ...one(['s1', 's2', 's3'])), home(['bracket', 'a0', 'a1'], ...one(across))], [['PATTERN_ORDER p2'], []]);
  }
});

test('pieces that come round a corner are judged by their last leg, and only what makes the same first step rides along', () => {
  const legs = (ids: string[], from: Vec, how?: Json): NonNullable<Asked['moves']> => [[ids, from, undefined, [0, 0, from[2]]], [ids, [0, 0, from[2]], how, [0, 0, 0], 500]], loaded = ['plate', 'w0', 's0', 'w2', 's2', 'w1', 's1', 'w3', 's3'];
  const drop = (order?: string[][]): Asked[] => [{ shows: [...w, ...s], moves: [[['plate'], up, undefined, five]] }, { moves: [[['plate'], five], ...legs(w, aside), ...legs(s, aside, turned)], ...(order ? { order } : {}) }];
  assert.deepEqual([faults(drop()), plays(drop()), faults(drop([['plate', ...w, ...s]]))], [[], loaded, ['GOES_IN_TOGETHER p1']], 'the plate drops while all of them come from the side');
  const riding: Asked[] = [{ moves: [[['plate'], up, undefined, [0, 0, 2]], [s, up, turned, five]], order: one(['plate', ...across]) }, { moves: [[['plate'], [0, 0, 2]], [s, five, undefined, [0, 0, 3]], [s, [0, 0, 3], turned, [0, 0, 0], 500]] }];
  assert.ok(faults(riding).includes('GOES_IN_TOGETHER p1'), 'four that ride with their plate are not driven at once');
  for (const [washer, screw] of [[up, aside], [aside, [-30, 0, 30]]] as const) assert.deepEqual(faults([first, { shows: ['plate'], moves: [...(washer === up ? [[['w0']]] as NonNullable<Asked['moves']> : legs(['w0'], washer)), ...legs(['s0'], screw as Vec, turned)] }]), [], 'one that waits aside is not in the way');
  const near: Asked = { shows: ['plate'], moves: [[['cover'], [30, 0, 60], undefined, aside], [s, [30, 0, 60], turned, aside]], order: one([...across, 'cover']) };
  assert.deepEqual(faults([first, near, { shows: ['plate'], moves: [...legs(['cover'], aside), ...legs(s, aside, turned)], order: one([...across, 'cover']) }], touching), [], 'a cover that waited on the screws may stay behind them');
  const shuffled = (order: string[][]): string[] => faults([first, { shows: ['plate'], moves: [...legs(['w0'], aside), ...legs(['s0'], aside, turned).reverse()], order }]);
  assert.deepEqual([shuffled([['w0'], ['s0']]), shuffled([['s0'], ['w0']]), shuffled([['w0', 's0']])], [[], ['GOES_IN_TOO_EARLY p1'], ['GOES_IN_TOGETHER p1']], 'whatever leg the page names first');
});

test('what a push finds under, over and beside the screws goes home in its turn', () => {
  const bed: Json = { id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, base = block('bed', [0, 0, -30], [200, 200, 20]), bar = block('sideBar', [-26, 0, 0], [6, 50, 6]);
  const pushed = (deep: [string[], number, string?][], ...of: Parameters<typeof design>[0]): [string[] | undefined, string[]] => { const all = deep.flatMap(([occ]) => occ), { orders, wrong } = made([bed, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: deep.map(([occ, short, dir = '+z']) => ({ part: { occ }, how: place(dir, 40), short })) }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: all }] }], { home: { teaching: { batches: [[0]], copies: false } } }, design([base, ...of])); return [orders.at(-1), wrong.filter(line => line.endsWith('home'))]; };
  assert.deepEqual(pushed([[['plate', 'cover'], 5], [s, 10]], plate, ...screws, above), [['plate', ...across, 'cover'], []]);
  assert.deepEqual(pushed([[[...w, 'cover'], 5], [s, 10]], ...washers, ...screws, above), [[...across.flatMap(id => [id.replace('s', 'w'), id]), 'cover'], []]);
  const [order, wrong] = pushed([[['sideBar'], 5, '-x'], [s, 5]], plate, ...screws, bar);
  assert.deepEqual([order?.filter(id => id !== 'sideBar'), wrong], [across, []], 'another way in is another push');
  const short = screws.map(screw => ({ ...screw, at: [screw.at[0], screw.at[1], -1] as Vec, size: [6, 6, 10] as Vec }));
  for (const tall of [block('sleeve', [-20, -20, -1], [8, 8, 14]), block('sleeve', [-12.5, -20, -2], [9, 9, 16])]) assert.deepEqual(pushed([[['sleeve', ...s], 5]], plate, ...short, tall), [['s0+sleeve', 's2', 's1', 's3'], []], 'a hole is as wide as the head of its screw, whatever stands around it');
});

test('a screw and the nut it goes into, both held short, are home together after one push', () => {
  const nut = block('n0', [-20, -20, -8.5], [10, 6, 3]), machine = connect(design([block('bed', [0, 0, -30], [200, 200, 20]), nut, ...screws.slice(0, 1)]), { kind: 'fastens', roles: { s0: 'fastener', n0: 'threaded-into' } }), short = (id: string): Json => ({ part: { occ: [id] }, how: place('+z', 70), short: 8 });
  const model = modelOf(machine, [{ id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: ['n0', 's0'].map(short) }, { id: 'home', verb: 'push', chapter: 'Build', base: { result: 'load' }, parts: [{ occ: ['s0', 'n0'] }] }]);
  assert.deepEqual(blocking(model), []);
  const pages = played(model).pages, stands = (at: number, id: string): Vec => { const page = must(pages.at(at), 'a page'); return page.end(`occ|${id}`).at; };
  assert.deepEqual([stands(-2, 'n0'), stands(-2, 's0'), stands(-1, 'n0'), stands(-1, 's0')], [high, high, [0, 0, 0], [0, 0, 0]]);
});

test('the check tells an order that passes, also when two parts that lie on each other were named as one', () => {
  const machine = connect(design([plate, ...screws, lying, block('lid', [0, -20, 10], [20, 10, 4])].map(part => ({ ...part, name: part.id }))), ...s.map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'threaded-into' } }))), asked = (order: string[][]): Asked[] => [{ moves: [[['lid', 'cover', ...s]], [['plate'], [90, 0, 0]]], order }];
  const order = must(arrivalFaults(guideOf(asked([['lid', 'cover', ...s], ['plate']])), machine, machine.samples).map(told).find(own => own), 'an order').map(([slot = '']) => slot.split(', '));
  assert.deepEqual([order[0], faults(asked(order), machine)], [['plate'], []]);
});

test('a strap over two screws of four, held by its own two, leaves the four one pattern', () => {
  const strap = block('strap', [0, -12.5, 6], [60, 26, 3]), own = [block('s4', [0, -20, 3.5], [6, 6, 12], [0, 0, 1]), block('s5', [0, -5, 3.5], [6, 6, 12], [0, 0, 1])], machine = design([plate, ...screws, strap, ...own]);
  const load = (order?: string[][]): Asked[] => [first, { shows: ['plate'], moves: [[['strap']], [[...s, 's4', 's5'], up, turned]], ...(order ? { order } : {}) }];
  assert.deepEqual([faults(load(), machine), plays(load(), machine)], [[], [...across, 'strap', 's4', 's5']]);
  for (const ends of [['s4', 's5'], ['s5', 's4']]) assert.deepEqual([faults(load(one([...across, 'strap', ...ends])), machine), faults(load(one(['s0', 's1', 's2', 's3', 'strap', ...ends])), machine)], [[], ['PATTERN_ORDER p1']]);
});

test('a stray screw beside a motor, a square or a ring belongs to nobody, and a triangle that is no motor takes no screw out of its pattern', () => {
  const ring = Array.from({ length: 8 }, (_, i): [number, number] => [Math.round(300 * Math.cos(i * Math.PI / 4)) / 10, Math.round(300 * Math.sin(i * Math.PI / 4)) / 10]);
  for (const [holes, right, wrong, strays] of [[[[0, 0], [31, 0], [0, 31]], [1, 2, 0], [0, 1, 2], [[-20, 0], [-15.4, -4.5]]], [[[0, 0], [47.14, 0], [0, 47.14]], [1, 2, 0], [1, 0, 2], [[-15.4, -4.5]]], [[[0, 0], [50, 0], [50, 60], [0, 60]], [0, 2, 1, 3], [0, 1, 2, 3], [[-12, -12], [-15, -1]]], [ring, [0, 4, 2, 6, 1, 5, 3, 7], [0, 1, 2, 3, 4, 5, 6, 7], [[48, 0]]]] as [[number, number][], number[], number[], [number, number][]][]) for (const stray of strays) {
    const at = [...holes, stray], n = holes.length;
    assert.deepEqual([screwed(at), screwed(at, [...right, n]), screwed(at, [n, ...right]), screwed(at, [...wrong, n])], [[], [], [], ['PATTERN_ORDER p0']], `${n} holes and one at ${stray.join()}`);
  }
  const at = [[0, 0], [20, 0], [0, 20], [55, 0]] as const, own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])), machine = connect(design([plate, ...own]), ...s.map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'clamped' } })));
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [[s, up, turned]], order: one(s) }], machine), ['PATTERN_ORDER p1']);
});

test('a flat screw is no plate, a washer is none either, and washers named in one move with their plate go on after it', () => {
  const low = corners.map(([x, y], i) => block(`s${i}`, [x, y, 1.5], [12, 12, 5], [0, 0, 1])), nuts = corners.map(([x, y], i) => block(`n${i}`, [x, y, -6.5], [10, 6, 3])), n = nuts.map(({ id }) => id), thumbs = design([plate, ...low, ...nuts]);
  const load = (order?: string[][]): string[] => faults([first, { shows: ['plate'], moves: [[n], [s, up, turned]], ...(order ? { order } : {}) }], thumbs);
  assert.deepEqual([load(), load(one([...n, ...across])), load(one([...n, ...s]))], [[], [], ['PATTERN_ORDER p1']]);
  const nutted = design([...corners.map(([x, y], i) => block(`w${i}`, [x, y, 0.5], [9, 9, 1])), ...screws, ...nuts]), all: Asked[] = [{ moves: [[n], [w], [s, up, turned]] }];
  assert.deepEqual([faults(all, nutted), plays(all, nutted).filter(id => !id.startsWith('n'))], [[], across.flatMap(id => [id.replace('s', 'w'), id])], 'a nut under the screw does not make its washer a plate');
  const named: Asked[] = [{ moves: [[['plate', ...w]], [s, up, turned]] }];
  assert.deepEqual([faults(named), plays(named)], [[], ['plate', ...across.flatMap(id => [id.replace('s', 'w'), id])]]);
});

test('a washer that hangs on its screw keeps step with it all the way down', () => {
  const machine = design([plate, ...washers, ...screws]), guide = guideOf([first, { shows: ['plate'], moves: [[w, [0, 0, 80], undefined, [0, 0, 50]], [s, [0, 0, 80], turned, [0, 0, 50]]] }, { shows: ['plate'], moves: [[w, [0, 0, 50]], [s, [0, 0, 50], turned]] }]), page = must(new BuildGuide(guide, { config: {}, has: () => true }).pages.at(-1), 'a page'), plan = planOf(page, machine);
  assert.deepEqual(arrivalFaults(guide, machine, machine.samples), []);
  for (let i = 0; i <= 40; i++) { const [washer, screw] = ['w0', 's0'].map(id => standsAt(page, `occ|${id}`, courseOf(page, `occ|${id}`, must(plan.parts.get(`occ|${id}`), id)), plan.span * i / 40).at[2]) as [number, number]; assert.ok(Math.abs(washer - screw) < 1e-6, `${washer} and ${screw} at ${i}`); }
});
