// The one function that turns a guide and a build into the pages of that build.
// Run: node --test core/guide.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BuildGuide, GUIDE_FORMAT, type Guide, type Vec } from './guide.ts';
import { readList, writeList } from './guide-lists.ts';
import { trackerFittedOwners } from './stage-tracker.ts';

// 0 frame, 1 motor (front pulley first), 2 motor (last), 3 long screw, 4 short screw, 5 a copy of the screw
const guide: Guide = {
  format: GUIDE_FORMAT, rev: 1,
  parts: ['frame', ['motor', { drive: { front: 'need' } }], ['motor', { drive: { all: 'need' } }], 'long', 'short', 'tmpdup|more'],
  lists: [[0], [0, 1, 2], [1], [2], [0, -4], [3, 4], [5], [], [3]],
  atoms: [], drawn: [], stages: [{ id: 's', label: 'Motors' }],
  carts: [{ id: 'mount', name: 'Mount', unit: true, at: [[0, 0, null], [2, 1, null], [3, 1, 'machine']] }, { id: 'machine', name: 'Machine', at: [[3, 4, null]] }],
  copies: [{ id: 'more', of: 5, page: 3, copies: 1, offset: [0, 0, 9] }],
  pages: [
    { id: 'look', stage: 0, title: 'The frame', ms: 500, lead: 0, shows: 0, moving: 7, work: 0 },
    { id: 'front', stage: 0, title: 'Motor in front', ms: 500, lead: 500, shows: 1, moving: 2, moves: [{ of: 2, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 0] }], lay: [{ of: 2, at: [0, 0, 20] }] },
    { id: 'all', stage: 0, title: 'Motor on every corner', ms: 500, lead: 500, shows: 1, moving: 3, moves: [{ of: 3, start: 0, ms: 500, from: [0, 0, 37], to: [0, 0, 5], by: [0, 0, null, null] }], lay: [{ of: 3, at: [0, 0, 37], by: 0 }] },
    { id: 'screw', stage: 0, title: 'Screws', ms: 500, lead: 500, shows: 4, moving: 5, moves: [{ of: 5, start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], how: { screw: true } }] },
  ],
  sizes: { grid: { width: [200, 300] }, shifts: [[{ dims: [], values: [0] }, { dims: [], values: [0] }, { dims: ['width'], values: [0, 100] }]] },
};
const open = (drive: string, parts: string[], size?: Record<string, number>) => new BuildGuide(guide, { config: { drive }, has: part => part === 'tmpdup|more' || parts.includes(part), size });

test('a build gets only the pages that have something of it', () => {
  assert.deepEqual(open('front', ['frame', 'motor', 'long']).pages.map(page => page.id), ['look', 'front', 'screw']);
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).pages.map(page => page.id), ['look', 'all', 'screw']);
  assert.deepEqual(open('all', ['frame']).pages.map(page => page.id), ['look'], 'without its parts a page is gone');
});

test('a build whose options have no guide has no pages, and still has its parts', () => {
  const build = new BuildGuide(guide, { config: { drive: 'front' }, guided: false, has: () => true });
  assert.deepEqual([build.pages, build.parts(1)], [[], ['frame', 'motor']]);
});

test('one part that goes in two ways is two atoms, and the matrix cells pick one', () => {
  const front = open('front', ['frame', 'motor', 'long']).find('front'), all = open('all', ['frame', 'motor', 'long']).find('all');
  assert.deepEqual(front?.moves.map(({ parts, from }) => ({ parts, from })), [{ parts: ['motor'], from: [0, 0, 20] }]);
  assert.deepEqual(all?.start('motor').at, [0, 0, 37]);
  assert.deepEqual(all?.end('motor').at, [0, 0, 5]);
  assert.equal(open('front', ['frame', 'motor']).find('all'), null);
});

test('a page that goes on from one the build skips starts a step of its own', () => {
  const pages = [['a', 1], ['b', 3, true], ['c', 0, true], ['d', 0, true]].map(([id, of, follows]) => ({ id: String(id), stage: 0, title: '', ms: 500, lead: 0, shows: 0, moving: Number(of), ...(follows ? { follows: true as const } : {}) }));
  const chain = (parts: string[]): [string, boolean][] => new BuildGuide({ ...guide, copies: [], pages }, { config: { drive: 'front' }, has: part => parts.includes(part) }).pages.map(page => [page.id, page.follows]);
  assert.deepEqual(chain(['frame', 'motor']), [['a', false], ['c', true], ['d', true]]);
  assert.deepEqual(new BuildGuide({ ...guide, copies: [], pages: pages.slice(1) }, { config: { drive: 'front' }, has: part => part === 'frame' }).pages.map(page => page.follows), [false, true]);
});

test('what the guide draws itself is there as any part is: the build has it, and its cells fit', () => {
  const drawn = [{ key: 'belt|x', id: 'x', kind: 'belt', descriptor: '', initialState: '' }], holds = (drive: string, out: string[] = []): boolean => new BuildGuide({ ...guide, drawn, parts: [...guide.parts, ['belt|x', { drive: { front: 'need' } }]] }, { config: { drive }, has: key => !out.includes(key) }).holds('belt|x');
  assert.deepEqual([holds('front'), holds('all'), holds('front', ['belt|x'])], [true, false, false]);
});

test('a copy or a view that a page brings is in the builds that play such a page, and in no other', () => {
  const thing = (id: string, role?: 'narration') => ({ key: 'belt|' + id, id, kind: 'belt', descriptor: '', initialState: '', ...(role ? { role } : {}) });
  const own = { ...guide, parts: [...guide.parts, 'belt|view', 'belt|x'], drawn: [thing('view', 'narration'), thing('x')], lists: [...guide.lists, [0, 1, 5, 6]], pages: guide.pages.map(page => page.id === 'front' ? { ...page, shows: 9 } : page) };
  const holds = (drive: string): boolean[] => { const build = new BuildGuide(own, { config: { drive }, has: () => true }); return ['tmpdup|more', 'belt|view', 'belt|x'].map(key => build.holds(key)); };
  assert.deepEqual([holds('front'), holds('all')], [[true, true, true], [false, false, true]]);
});

test('a page names nothing the build does not have, copies included', () => {
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).find('screw')?.moves[0]?.parts, ['short']);
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).parts(6), ['tmpdup|more']);
  assert.deepEqual(open('all', ['frame', 'motor']).parts(6), [], 'a copy of parts that are not there is not there');
});

test('a prepared unit is what it is once the page is done', () => {
  const build = open('all', ['frame', 'motor', 'long']);
  assert.deepEqual(build.carts(build.find('look')).map(({ parts, inside }) => ({ parts, inside })), [{ parts: ['frame'], inside: null }]);
  assert.deepEqual(build.carts(build.find('screw')).map(({ parts, inside }) => ({ parts, inside })), [{ parts: ['frame', 'motor'], inside: 'machine' }, { parts: ['frame', 'motor', 'long'], inside: null }]);
  assert.deepEqual(build.carts(null), []);
});

test('a unit is inside the last one it went into that holds it in this build', () => {
  const own = { ...guide, carts: [{ id: 'motor', name: 'Motor', at: [[0, 9, null], [1, 9, 'front'], [2, 9, 'all']] }, { id: 'front', at: [[0, 10, null]] }, { id: 'all', at: [[0, 11, null]] }] as Guide['carts'], lists: [...guide.lists, [1, 2], [0, 1], [0, 2]] };
  const inside = (drive: string): unknown => { const build = new BuildGuide(own, { config: { drive }, has: () => true }); return build.pages.map(page => [page.id, build.carts(page).find(cart => cart.id === 'motor')?.inside]); };
  assert.deepEqual([inside('front'), inside('all')], [[['look', null], ['front', 'front'], ['screw', 'front']], [['look', null], ['all', 'all'], ['screw', 'all']]]);
});

test('a unit is inside the smallest one that holds it, also when another build puts it straight into the outer one', () => {
  const own = { ...guide, carts: [{ id: 'nut', name: 'Nut', unit: true, at: [[0, 8, null], [1, 8, 'arm'], [3, 8, 'frame']] }, { id: 'arm', name: 'Arm', unit: true, at: [[1, 9, null], [3, 9, 'frame']] }, { id: 'frame', name: 'Frame', unit: true, at: [[3, 4, null]] }] as Guide['carts'], lists: [...guide.lists, [2, 3]] };
  const build = new BuildGuide(own, { config: { drive: 'all' }, has: () => true }), carts = build.carts(build.find('screw'));
  assert.deepEqual(carts.map(cart => [cart.id, cart.inside]), [['nut', 'arm'], ['arm', 'frame'], ['frame', null]]);
  assert.deepEqual([...trackerFittedOwners(carts)].sort(), [['long', 'arm'], ['motor', 'arm']], 'and the arm stays one row');
});

test('a chosen size moves the spots that follow it, also between two offered sizes', () => {
  const at = (width?: number) => { const page = open('all', ['frame', 'motor'], width === undefined ? undefined : { width }).find('all'); return [page?.start('motor').at, page?.end('motor').at]; };
  assert.deepEqual([at(), at(300), at(250)], [[[0, 0, 37], [0, 0, 5]], [[0, 0, 137], [0, 0, 105]], [[0, 0, 87], [0, 0, 55]]]);
});

test('a copy takes the size step of the build it is drawn in', () => {
  const copy = { id: 'more', of: 5, page: 3, copies: 1, offset: [0, 0, 9] as [number, number, number], by: [[null, 0, { drive: { front: 'need' as const } }], [0, null, { drive: { all: 'need' as const } }]] as [number | null, number | null, { drive: Record<string, 'need'> }][] };
  assert.deepEqual(['front', 'all'].map(drive => open(drive, ['frame'], { width: 300 }).copyShift(copy)), [[null, [0, 0, 100]], [[0, 0, 100], null]]);
});

test('lists are written short and read back the same', () => {
  for (const list of [[], [4], [1, 2, 3], [7, 3, 4, 5, 1, 2], [0, 2, 4, 5]]) assert.deepEqual(readList(writeList(list)), list);
  assert.deepEqual(writeList([3, 4, 5, 9]), [3, -2, 9]);
});

test('a page knows whether a part of it ends at its place, or all of it lies at the bench', () => {
  const page = { stage: 0, title: 'Page', ms: 500, lead: 0, shows: 0, moving: 1 }, up: Vec = [0, 0, 90];
  const build = new BuildGuide({ ...guide, parts: ['occ|plate', 'occ|screw', 'tmpdup|more'], lists: [[0, 1], [1], [0], [0, 1, 2]], carts: [], copies: [{ id: 'more', of: 0, page: 3, copies: 1, offset: [0, 0, 9] }], pages: [
    { ...page, id: 'lies', lay: [{ of: 0, at: up }] },
    { ...page, id: 'joined', lay: [{ of: 2, at: up }, { of: 1, at: [0, 0, 120] }], moves: [{ of: 1, start: 0, ms: 500, from: [0, 0, 120], to: up }] },
    { ...page, id: 'turned', lay: [{ of: 0, turn: [1, 0, 0, 0] }] },
    { ...page, id: 'copied', shows: 3, lay: [{ of: 0, at: up }] },
    { ...page, id: 'fitted', lay: [{ of: 0, at: up }], moves: [{ of: 1, start: 0, ms: 500, from: up, to: [0, 0, 0] }] },
    { ...page, id: 'prepared', stage: 1 },
  ], stages: [{ id: 's', label: 'Motors' }, { id: 'p', label: 'Prepare the parts', phase: 'Prepare' }] }, { config: {}, has: () => true });
  assert.deepEqual(build.pages.map(({ id, inPlace }) => [id, inPlace]), [['lies', false], ['joined', false], ['turned', false], ['copied', false], ['fitted', true], ['prepared', false]], 'a stage that prepares plays at the bench, also where its parts lie as they will sit');
});

test('a part that is longer at its leading end starts that much further out, with all that goes in with it', () => {
  const page = { stage: 0, title: 'x', ms: 500, lead: 0, shows: 0, moving: 0 }, up: Vec = [0, 0, -40], seat: Vec = [0, 0, 0];
  const own: Guide = { ...guide, parts: ['screw', 'body', 'plate'], lists: [[0, 1, 2], [0], [1], [0, 1]], copies: [], carts: [], pages: [
    { ...page, id: 'below', lay: [{ of: 1, at: up }, { of: 2, at: up }], moves: [{ of: 1, start: 0, ms: 500, from: up, to: seat }, { of: 2, start: 0, ms: 500, from: up, to: seat }] },
    { ...page, id: 'above', lay: [{ of: 1, at: [0, 0, 40] }], moves: [{ of: 1, start: 0, ms: 500, from: [0, 0, 40], to: seat }] },
    { ...page, id: 'aside', lay: [{ of: 1, at: [30, 0, 0] }], moves: [{ of: 1, start: 0, ms: 500, from: [30, 0, 0], to: seat }] },
    { ...page, id: 'out', moves: [{ of: 1, start: 0, ms: 500, from: seat, to: up }] },
    { ...page, id: 'turns', lay: [{ of: 1, at: up }], moves: [{ of: 1, start: 0, ms: 500, from: up, to: seat }, { of: 1, start: 0, ms: 500, turn: [[0, 0, 0, 1], [0, 0, 1, 0]], about: { at: seat } }] },
  ] };
  const starts = (lo: number, hi: number) => { const built = new BuildGuide(own, { config: {}, has: () => true, grown: part => part === 'screw' ? { min: [0, 0, lo], max: [0, 0, hi] } : { min: [0, 0, 0], max: [0, 0, 0] } }); return built.pages.map(at => [at.start('screw').at, at.start('body').at]); };
  const same = [[up, up], [[0, 0, 40], seat], [[30, 0, 0], seat], [seat, seat], [up, seat]];
  assert.deepEqual(starts(0, 0), same, 'at the modelled size');
  assert.deepEqual(starts(0, 350), [[[0, 0, -390], [0, 0, -390]], ...same.slice(1)], 'longer at the top: only the move that goes up');
  assert.deepEqual(starts(-350, 0), [[up, up], [[0, 0, 390], seat], ...same.slice(2)], 'longer at the bottom: only the move that goes down');
  assert.deepEqual(starts(0, -100), same, 'shorter');
  assert.deepEqual(starts(250, 250), same, 'moved, and as long as before');
  const page0 = new BuildGuide(own, { config: {}, has: () => true, grown: () => ({ min: [0, 0, 0], max: [0, 0, 350] }) }).pages[0];
  assert.deepEqual([page0?.moves[0]?.from, page0?.end('screw').at], [[0, 0, -390], seat], 'the move starts there and ends where it did');
});
