// The one function that turns a guide and a build into the pages of that build.
// Run: node --test core/guide.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BuildGuide, GUIDE_FORMAT, readList, writeList, type Guide } from './guide.ts';

// 0 frame, 1 motor (front pulley first), 2 motor (last), 3 long screw, 4 short screw, 5 a copy of the screw
const guide: Guide = {
  format: GUIDE_FORMAT, rev: 1,
  parts: ['frame', ['motor', { drive: { front: 'need' } }], ['motor', { drive: { all: 'need' } }], 'long', 'short', 'tmpdup|more'],
  lists: [[0], [0, 1, 2], [1], [2], [0, -4], [3, 4], [5], [], [3]],
  atoms: [], hidden: [], drawn: [], stages: [{ id: 's', label: 'Motors', entry: 0 }],
  carts: [{ id: 'mount', name: 'Mount', unit: true, at: [[0, 0, null], [2, 1, null], [3, 4, 'machine']] }],
  copies: [{ id: 'more', of: 5, stage: 0, page: 3, copies: 1, offset: [0, 0, 9] }],
  pages: [
    { id: 'look', stage: 0, title: 'The frame', ms: 500, lead: 0, shows: 0, moving: 7, work: 0 },
    { id: 'front', stage: 0, title: 'Motor in front', ms: 500, lead: 500, shows: 1, moving: 2, moves: [{ of: 2, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 0] }], lay: [{ of: 2, at: [0, 0, 20] }] },
    { id: 'all', stage: 0, title: 'Motor on every corner', ms: 500, lead: 500, shows: 1, moving: 3, moves: [{ of: 3, start: 0, ms: 500, from: [0, 0, 37], to: [0, 0, 5], by: [0, 0, null, null] }], lay: [{ of: 3, at: [0, 0, 37], by: 0 }] },
    { id: 'screw', stage: 0, title: 'Screws', ms: 500, lead: 500, shows: 4, moving: 5, moves: [{ of: 5, start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], how: { screw: true } }] },
  ],
  shifts: [{ wide: 2 }],
};
const open = (drive: string, parts: string[], shift?: (by: Record<string, number>) => number[]) => new BuildGuide(guide, { config: { drive }, has: part => part === 'tmpdup|more' || parts.includes(part), ...(shift ? { shift } : {}) });

test('a build gets only the pages that have something of it', () => {
  assert.deepEqual(open('front', ['frame', 'motor', 'long']).pages.map(page => page.id), ['look', 'front', 'screw']);
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).pages.map(page => page.id), ['look', 'all', 'screw']);
  assert.deepEqual(open('all', ['frame']).pages.map(page => page.id), ['look'], 'without its parts a page is gone');
});

test('a guide that covers only some builds has no pages in the others', () => {
  const covering = { ...guide, covers: [{ drive: 'front', size: 'small' }] }, pagesOf = (config: Record<string, string>) => new BuildGuide(covering, { config, has: () => true }).pages.length;
  assert.ok(pagesOf({ drive: 'front', size: 'small' }) > 0);
  assert.equal(pagesOf({ drive: 'front', size: 'large' }), 0);
  assert.equal(pagesOf({}), 0);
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

test('what the guide draws itself is there by its cells, not by the list of parts', () => {
  const drawn = [{ key: 'belt|x', id: 'x', kind: 'belt', descriptor: '', initialState: '', stage: 0 }], holds = (drive: string): boolean => new BuildGuide({ ...guide, drawn, parts: [...guide.parts, ['belt|x', { drive: { front: 'need' } }]] }, { config: { drive }, has: () => false }).holds('belt|x');
  assert.deepEqual([holds('front'), holds('all')], [true, false]);
});

test('a page names nothing the build does not have, copies included', () => {
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).find('screw')?.moves[0]?.parts, ['short']);
  assert.deepEqual(open('all', ['frame', 'motor', 'short']).parts(6), ['tmpdup|more']);
  assert.deepEqual(open('all', ['frame', 'motor']).parts(6), [], 'a copy of parts that are not there is not there');
});

test('a prepared unit is what it is once the page is done', () => {
  const build = open('all', ['frame', 'motor', 'long']);
  assert.deepEqual(build.carts(build.find('look')).map(({ parts, inside }) => ({ parts, inside })), [{ parts: ['frame'], inside: null }]);
  assert.deepEqual(build.carts(build.find('screw')).map(({ parts, inside }) => ({ parts, inside })), [{ parts: ['frame', 'motor', 'long'], inside: 'machine' }]);
  assert.deepEqual(build.carts(null), []);
});

test('a chosen size moves the spots that follow it', () => {
  const page = open('all', ['frame', 'motor'], by => by['wide'] === 2 ? [0, 0, 100] : [0, 0, 0]).find('all');
  assert.deepEqual(page?.start('motor').at, [0, 0, 137]);
  assert.deepEqual(page?.end('motor').at, [0, 0, 105]);
});

test('lists are written short and read back the same', () => {
  for (const list of [[], [4], [1, 2, 3], [7, 3, 4, 5, 1, 2], [0, 2, 4, 5]]) assert.deepEqual(readList(writeList(list)), list);
  assert.deepEqual(writeList([3, 4, 5, 9]), [3, -2, 9]);
});
