// The guide file (server/guide_file.ts): the guide itself, one row for each page, part and list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Guide, GuidePage, PageMove } from '../../core/guide.ts';
import { guideOf } from '../../core/guide.support.ts';
import { must } from '../../server/checked.ts';
import { guideProblems, guideText, readGuide } from '../../server/guide_file.ts';

const move: PageMove = { of: 0, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 0], by: [0, null, null, null] };
const guide = (): Guide => guideOf([
  { id: 'fit', stage: 'Work', title: 'Fit the pin', shows: ['occ|pin'], moves: [move], view: { r: [0, 0, 0, 1], z: 1.2 } },
  { id: 'look', stage: 'Work', title: 'Look at it', shows: ['occ|pin'], opens: ['occ|pin'], moving: [], work: 1 },
], { dataset: 'demo', rev: 7, sizes: { grid: { x: [1, 2] }, shifts: [[[0, 1], [0, 1], [0, 1]] as never] }, atoms: [[0, 'Pin']] });

test('a guide written and read back is the same, one row for each page, part and list', () => {
  const own = guide(), text = guideText(own), rows = text.split('\n');
  assert.deepEqual(readGuide(text, 'demo'), own);
  assert.equal(guideText(readGuide(text, 'demo')), text);
  for (const row of [...own.pages, ...own.parts, ...own.lists]) assert.ok(rows.some(line => line.replace(/,$/, '') === JSON.stringify(row)), JSON.stringify(row));
});

test('a file with something missing is refused in plain words', () => {
  const refused = (change: (own: Guide, page: GuidePage) => void): string[] => { const own = guide(); change(own, must(own.pages[0], 'a page')); return guideProblems(JSON.parse(guideText(own))); };
  assert.deepEqual(refused(() => {}), []);
  for (const [said, change] of [
    ['page fit names list 99, which is missing', (_own, page) => { page.shows = 99; }],
    ['list 0 names part 99, which is missing', own => { own.lists[0] = [99]; }],
    ['page fit names stage 5, which is missing', (_own, page) => { page.stage = 5; }],
    ['page fit move 0 names size step 9, which is missing', (_own, page) => { page.moves = [{ ...move, by: [9, null, null, null] }]; }],
    ['page fit move 0 needs from and to, or a turn about a point', (_own, page) => { page.moves = [{ of: 0, start: 0, ms: 500 }]; }],
    ['page look needs an id of its own', (_own, page) => { page.id = 'look'; }],
    ['page fit view must be 4 numbers', (_own, page) => { page.view = { r: [0, 0, 1] as never }; }],
  ] as [string, (own: Guide, page: GuidePage) => void][]) assert.deepEqual(refused(change), [said]);
  assert.deepEqual(guideProblems({ ...guide(), pages: undefined }), ['pages must be a list']);
  assert.deepEqual(guideProblems({ format: 'something else' }), ['format must be buildthrough-guide-v1']);
  assert.throws(() => readGuide('{}', 'demo'), /^Error: demo is not a guide: format must be buildthrough-guide-v1$/);
});
