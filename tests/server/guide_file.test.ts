// The guide file (server/guide_file.ts): the guide itself, one row for each page, part and list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Guide, GuidePage, PageMove } from '../../core/guide.ts';
import { guideOf } from '../../core/guide.support.ts';
import { must } from '../../server/checked.ts';
import { guideProblems, guideText, readGuide } from '../../server/guide_file.ts';

const move: PageMove = { of: 0, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 0], by: [0, null, null, null] };
const flat = { dims: [], values: [0] };
const guide = (): Guide => guideOf([
  { id: 'fit', stage: 'Work', title: 'Fit the pin', ms: 500, shows: ['occ|pin'], moves: [move], view: { r: [0, 0, 0, 1], z: 1.2 } },
  { id: 'look', stage: 'Work', title: 'Look at it', shows: ['occ|pin'], opens: ['occ|pin'], moving: [], work: 1 },
], { dataset: 'demo', rev: 7, sizes: { grid: { x: [1, 2] }, shifts: [[flat, flat, { dims: ['x'], values: [0, 1] }]] }, atoms: [[0, 'Pin']], copies: [{ id: 'more', of: 0, page: 1, copies: 1, offset: [0, 0, 9], by: [[0, null, { drive: { front: 'need' } }]] }] });

test('a guide written and read back is the same, one row for each page, part and list', () => {
  const own = guide(), text = guideText(own), rows = text.split('\n');
  assert.deepEqual(readGuide(text, 'demo'), own);
  assert.equal(guideText(readGuide(text, 'demo')), text);
  for (const row of [...own.pages, ...own.parts, ...own.lists]) assert.ok(rows.some(line => line.replace(/,$/, '') === JSON.stringify(row)), JSON.stringify(row));
});

test('a file with something missing is refused in plain words', () => {
  const refused = (change: (own: Guide, page: GuidePage) => void): string[] => { const own = guide(); change(own, must(own.pages[0], 'a page')); return guideProblems(JSON.parse(guideText(own))); };
  assert.deepEqual(refused(() => {}), []);
  assert.deepEqual(refused((_own, page) => { page.order = [0]; page.moves = [{ ...move, of: 1 }, { ...move, of: 1, start: 500 }]; }), [], 'a second leg follows the first');
  assert.deepEqual(refused(own => { must(own.copies[0], 'a copy').page = -1; }), [], 'the page of a copy can be held back');
  assert.deepEqual([[['loose', 'tight']], [['loose', 'loose']]].map(drawn => refused((_own, page) => { page.ms = 900; page.moves = [move]; page.drawn = drawn.map(([from = '', to = '']) => [0, from, to]); }).length), [0, 1], 'a belt that is pulled tight takes its time, one that only lies there does not');
  assert.deepEqual(refused((_own, page) => { page.ms = 900; delete page.moves; }), [], 'a page to look at stays as long as it says');
  assert.deepEqual(refused((_own, page) => { page.ms = 1000; page.moves = [{ ...move, of: 1 }, { ...move, of: 1, start: 500 }]; }), [], 'a page may say how long its legs take');
  assert.deepEqual(refused((_own, page) => { page.moves = [{ ...move, of: 1, ms: 180 }, { ...move, of: 1, start: 180, ms: 170 }, { ...move, of: 1, start: 350, ms: 250 }]; }), [], 'a piece may be quicker than a beat, its next leg follows at once');
  assert.deepEqual(refused((_own, page) => { page.ms = 400; page.moves = [{ ...move, ms: 400 }]; }), [], 'a page with one quick piece ends when that is in');
  for (const [said, change] of [
    ['page fit names list 99, which is missing', (_own, page) => { page.shows = 99; }],
    ['list 0 names part 99, which is missing', own => { own.lists[0] = [99]; }],
    ['page fit names stage 5, which is missing', (_own, page) => { page.stage = 5; }],
    ['page fit move 0 names size step 9, which is missing', (_own, page) => { page.moves = [{ ...move, by: [9, null, null, null] }]; }],
    ['page fit move 0 needs from and to, or a turn about a point', (_own, page) => { page.moves = [{ of: 0, start: 0, ms: 500 }]; }],
    ['page fit names list 99, which is missing', (_own, page) => { page.order = [99]; }],
    ['page fit move 0 says when it goes (pool, stagger): name the pieces, page.order says what goes after what, the engine does the rest', (_own, page) => { page.moves = [{ ...move, pool: 'row', how: { gap: 6, stagger: 500 } } as PageMove]; }],
    ['page fit takes 900 ms, its moves 500: a page that moves something has a time of its own only while something drawn on it changes', (_own, page) => { page.ms = 900; page.moves = [move]; }],
    ['page fit move 0 takes 3000 ms: a move takes 500 or less, a screw too, however many turns it makes', (_own, page) => { page.moves = [{ ...move, ms: 3000 }]; }],
    ['page fit move 0 takes 0 ms: a move takes 500 or less, a screw too, however many turns it makes', (_own, page) => { page.moves = [{ ...move, ms: 0 }]; }],
    ['page fit move 0 takes 200 ms: a move takes 500 or less, a screw too, however many turns it makes', (_own, page) => { page.moves = [{ ...move, ms: '200' as never }]; }],
    ['page fit move 0 starts at -500 ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends', (own, page) => { own.lists.push([]); page.moves = [{ ...move, of: own.lists.length - 1, start: -500 }]; }],
    ['page fit move 1 starts at 200 ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends', (_own, page) => { page.moves = [{ ...move, of: 1, ms: 200 }, { ...move, of: 1, start: '200' as never, ms: 200 }]; }],
    ['page fit move 1 starts at 500 ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends', (_own, page) => { page.moves = [{ ...move, of: 1, ms: 200 }, { ...move, of: 1, start: 500 }]; }],
    ['page fit move 0 starts at 500 ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends', (_own, page) => { page.moves = [{ ...move, of: 1, start: 500 }]; }],
    ['page fit move 1 starts at 500 ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends', (_own, page) => { page.moves = [{ of: 1, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 20] }, { ...move, of: 1, start: 500 }]; }],
    ['page fit is approved without what was said, the day (2026-01-31) and the order it is about', (_own, page) => { page.approved = { said: 'Leave it', on: 'last week' }; }],
    ['page look needs an id of its own', (_own, page) => { page.id = 'look'; }],
    ['page fit view must be 4 numbers', (_own, page) => { page.view = { r: [0, 0, 1] as never }; }],
    ['copy more names page 9, which is missing', own => { must(own.copies[0], 'a copy').page = 9; }],
    ['copy more names size step 9, which is missing', own => { must(own.copies[0], 'a copy').by = [[null, 9]]; }],
    ['copy more must mark choices need or out', own => { must(own.copies[0], 'a copy').by = [[0, null, { drive: { front: 'yes' as never } }]]; }],
    ['part 0 must mark choices need or out', own => { own.parts[0] = ['occ|pin', { drive: 'front' as never }]; }],
    ['part 0 needs a name', own => { own.parts[0] = ['' , {}]; }],
    ['size step 0 needs a table of its sizes for x, y and z', own => { must(own.sizes, 'sizes').grid = { x: [1, 2, 3] }; }],
    ['size step 0 needs a table of its sizes for x, y and z', own => { must(own.sizes, 'sizes').grid = {}; }],
  ] as [string, (own: Guide, page: GuidePage) => void][]) assert.deepEqual(refused(change), [said]);
  assert.deepEqual(guideProblems({ ...guide(), pages: undefined }), ['pages must be a list']);
  assert.deepEqual(guideProblems({ format: 'something else' }), ['format must be buildthrough-guide-v1']);
  assert.throws(() => readGuide('{}', 'demo'), /^Error: demo is not a guide: format must be buildthrough-guide-v1$/);
});
