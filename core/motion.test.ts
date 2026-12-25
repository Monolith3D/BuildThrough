// When things on a page play and where they are on the way.
// Run: node --test core/motion.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BuildGuide, GUIDE_FORMAT, type GuidePage, type PageLay, type PageMove, type PartState } from './guide.ts';
import { followsLegs, placeAt, planPage } from './motion.ts';

const parts = ['a', 'b', 'c', 'plate'], spots: Record<string, number> = { a: 0, b: 10, c: 20, plate: 0 };
const boxOf = (part: string, { at }: PartState): [number[], number[]] => { const x = spots[part] ?? 0; return [[x + at[0], at[1], at[2]], [x + 2 + at[0], 2 + at[1], 4 + at[2]]]; };
function page(moves: PageMove[], lay: PageLay[] = [], more: Partial<GuidePage> = {}) {
  const guide = new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists: [[0], [1], [2], [0, -2], [0, -3], [2, 0, 1], [], [1, 0]], atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }],
    pages: [{ id: 'p', stage: 0, title: 'P', ms: 500, lead: 0, shows: 4, moving: 3, moves, lay, ...more }] }, { config: {}, has: () => true });
  return guide.pages[0] as NonNullable<(typeof guide.pages)[0]>;
}
const down = (of: number, how: PageMove['how']): PageMove => ({ of, start: 0, ms: 500, from: [0, 0, 30], to: [0, 0, 0], cart: 'screws', ...(how ? { how } : {}) });
const up: PageLay[] = [{ of: 3, at: [0, 0, 30] }];

test('the lists of a page go in one after another, the parts of one list together', () => {
  const slotsOf = (...order: number[]) => { const { parts, span } = planPage(page([down(3, undefined)], up, { order }), boxOf); return [...['a', 'b', 'c'].map(part => parts.get(part)?.start), span]; };
  assert.deepEqual(slotsOf(3), [0, 0, 0, 500]);
  assert.deepEqual(slotsOf(2, 7), [500, 500, 0, 1000]);
  assert.deepEqual(slotsOf(6, 2, 0, 1), [500, 1000, 0, 1500], 'a list this build has no part of takes no time');
});

const line = (part: string, { at }: PartState): [number[], number[]] => boxOf('a', { at: [at[0], at[1], at[2] + (spots[part] ?? 0)], turn: null, about: [0, 0, 0] });
test('parts on one line wait behind the first, one gap apart, and side by side each waits at its own start', () => {
  const queues = (how: PageMove['how'], boxes: typeof boxOf) => { const { parts } = planPage(page([down(3, how)], up, { order: [0, 1, 2] }), boxes); return ['a', 'b', 'c'].map(part => parts.get(part)?.queue); }, rows = queues({ gap: 16 }, line);
  assert.deepEqual(rows.map(row => row?.offset), [0, 10, 20], 'each part is 4 long and 6 clear of the one before');
  assert.equal(rows[0]?.group, rows[2]?.group);
  assert.deepEqual([queues({ gap: 0 }, line), queues(undefined, boxOf)], [[null, null, null], [null, null, null]]);
});

test('a screw turns, a part that stays where it is does not', () => {
  const plan = planPage(page([down(0, { screw: true }), { ...down(1, { screw: true }), from: [0, 0, 0] }], [{ of: 0, at: [0, 0, 30] }], { moving: 3 }), boxOf);
  assert.equal(plan.parts.get('a')?.screw, true);
  assert.equal(plan.parts.get('b')?.screw, false);
});

test('a screw with a known thread gets the time its turns take, the next one waits for it', () => {
  const thread = { pitchMm: 0.8, travelMm: 4 }, stacked: typeof boxOf = (_part, state) => boxOf('a', state);
  const go = (z: number, travelMm: number) => planPage(page([{ ...down(3, { screw: true, thread: { ...thread, travelMm }, gap: 6 }), from: [0, 0, z] }], [{ of: 3, at: [0, 0, z] }], { order: [2, 0, 1] }), stacked);
  const plan = go(20, 4);
  assert.deepEqual(['c', 'a', 'b'].map(part => [plan.parts.get(part)?.start, plan.parts.get(part)?.ms]), [[0, 1500], [1500, 1500], [3000, 1500]], '5 turns of a quarter second and the way there');
  assert.equal(plan.span, 4500);
  assert.deepEqual(['c', 'a', 'b'].map(part => go(4, 40).parts.get(part)?.ms), [1250, 2500, 3750], 'a screw that waits behind another in the same thread turns further');
});

test('legs play one after another, and a turn goes about its point', () => {
  const legs = page([{ of: 0, start: 0, ms: 200, from: [0, 0, 30], to: [0, 0, 10] }, { of: 0, start: 200, ms: 300, from: [0, 0, 10], to: [0, 0, 0] }, { of: 1, start: 0, ms: 500, turn: [[0, 0, 0, 1], [0, 0, Math.SQRT1_2, Math.SQRT1_2]], about: { at: [5, 0, 0] } }], [{ of: 0, at: [0, 0, 30] }]);
  assert.equal(followsLegs(legs, 'a'), true);
  assert.deepEqual([0, 100, 200, 350, 500].map(ms => placeAt(legs, 'a', ms).at[2]), [30, 20, 10, 5, 0]);
  const turned = placeAt(legs, 'b', 500);
  assert.deepEqual(turned.about, [5, 0, 0]);
  assert.ok(Math.abs((turned.turn?.[2] ?? 0) - Math.SQRT1_2) < 1e-9);
  assert.equal(followsLegs(legs, 'b'), false);
});

test('a leg goes evenly, eases in and out, or takes the slow last stroke of a screw', () => {
  const at = (ease: NonNullable<PageMove['how']>['ease'], ms: number) => placeAt(page([{ ...down(0, ease && { ease }), from: [0, 0, 40] }]), 'a', ms).at[2];
  assert.deepEqual([at(undefined, 125), at('smooth', 125), at('screw', 250), at('screw', 500)], [30, 33.75, 5, 0]);
});

test('only the opening page of a guide, with nothing moving, slides in as a whole', () => {
  assert.equal(planPage(page([], [], { moving: 6, work: 4 }), boxOf).entrance, true);
  assert.equal(planPage(page([down(3, undefined)], up), boxOf).entrance, false);
  const pages: GuidePage[] = [{ id: 'other', stage: 0, title: '', ms: 500, lead: 0, shows: 0, moving: 0 }, { id: 'own', stage: 0, title: '', ms: 500, lead: 0, shows: 1, moving: 2, work: 1 }], open = (part: string) => new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists: [[0], [1], []], atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages }, { config: {}, has: key => key === part }).pages.map(own => [own.id, own.about.join(), planPage(own, boxOf).entrance]);
  assert.deepEqual([open('b'), open('a')], [[['own', 'b', true]], [['other', 'a', false]]], 'the first page is the first one this build plays');
});
