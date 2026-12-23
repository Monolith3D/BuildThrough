// When things on a page play and where they are on the way.
// Run: node --test core/motion.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BuildGuide, GUIDE_FORMAT, type GuidePage, type PageLay, type PageMove, type PartState } from './guide.ts';
import { followsLegs, placeAt, planPage } from './motion.ts';

const parts = ['a', 'b', 'c', 'plate'], spots: Record<string, number> = { a: 0, b: 10, c: 20, plate: 0 };
const boxOf = (part: string, { at }: PartState): [number[], number[]] => { const x = spots[part] ?? 0; return [[x + at[0], at[1], at[2]], [x + 2 + at[0], 2 + at[1], 4 + at[2]]]; };
function page(moves: PageMove[], lay: PageLay[] = [], more: Partial<GuidePage> = {}) {
  const guide = new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists: [[0], [1], [2], [0, -2], [0, -3], [2, 0, 1], [], [1, 0]], atoms: [], hidden: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }],
    pages: [{ id: 'p', stage: 0, title: 'P', ms: 500, lead: 0, shows: 4, moving: 3, moves, lay, ...more }] }, { config: {}, has: () => true });
  return guide.pages[0] as NonNullable<(typeof guide.pages)[0]>;
}
const down = (of: number, how: PageMove['how']): PageMove => ({ of, start: 0, ms: 500, from: [0, 0, 30], to: [0, 0, 0], cart: 'screws', ...(how ? { how } : {}) });
const up: PageLay[] = [{ of: 3, at: [0, 0, 30] }];

test('parts that go together share one slot of time, a stagger puts them one after another', () => {
  const together = planPage(page([down(3, undefined)], up), boxOf), apart = planPage(page([down(3, { stagger: 200 })], up), boxOf);
  assert.deepEqual([...together.parts.values()].map(({ start }) => start), [0, 0, 0]);
  assert.equal(together.span, 500);
  assert.deepEqual(['a', 'b', 'c'].map(part => apart.parts.get(part)?.start).sort(), [0, 200, 400]);
  assert.equal(apart.span, 900);
});

test('a written order goes before the order of places', () => {
  const plan = planPage(page([down(3, { stagger: 100, order: 5 })], up), boxOf);
  assert.deepEqual(['c', 'a', 'b'].map(part => plan.parts.get(part)?.slot), [0, 1, 2]);
});

test('without a written order the part that ends furthest along goes first', () => {
  const along: PageMove = { ...down(3, { stagger: 100 }), from: [-30, 0, 0] }, plan = planPage(page([along], [{ of: 3, at: [-30, 0, 0] }]), boxOf);
  assert.deepEqual(['c', 'b', 'a'].map(part => plan.parts.get(part)?.slot), [0, 1, 2]);
});

test('of two written orders the one that names more of the parts on the page counts', () => {
  const plan = planPage(page([down(0, { stagger: 100, order: 7 }), down(3, { stagger: 100, order: 5 })], up), boxOf);
  assert.deepEqual(['c', 'a', 'b'].map(part => plan.parts.get(part)?.slot), [0, 1, 2]);
});

test('a screw held in a unit goes in with that unit', () => {
  const go = (of: number, cart: string, slot?: string): PageMove => ({ ...down(of, { stagger: 500 }), pool: 'pair', cart, ...(slot ? { slot } : {}) });
  const plan = planPage(page([go(0, 'rail'), go(1, 'unit'), go(2, 'held', 'unit')], up), boxOf);
  assert.deepEqual(['a', 'b', 'c'].map(part => plan.parts.get(part)?.slot), [0, 1, 1]);
});

test('the screws of one group go in together, also in a build that has no other group of the step', () => {
  const go = (of: number, cart: string): PageMove => ({ ...down(of, { stagger: 500 }), pool: 'step', cart });
  const startsOf = (...moves: PageMove[]) => { const { parts } = planPage(page(moves, up), boxOf); return ['a', 'b'].map(part => parts.get(part)?.start); };
  assert.deepEqual(startsOf(go(7, 'screws'), go(2, 'clamps')), [0, 0]);
  assert.deepEqual(startsOf(go(7, 'screws'), go(6, 'clamps')), [0, 0], 'this build has no clamps');
  assert.deepEqual(startsOf(go(7, 'screws')).sort(), [0, 500], 'the only group of a step goes in one by one');
});

test('a waiting row lines up behind the first part, one gap apart', () => {
  const plan = planPage(page([down(3, { stagger: 500, queue: true, gap: 6, order: 5 })], up), boxOf), rows = ['c', 'a', 'b'].map(part => plan.parts.get(part)?.queue);
  assert.deepEqual(rows.map(row => row?.offset), [0, 10, 20], 'each part is 4 long');
  assert.equal(rows[0]?.group, rows[2]?.group);
});

test('a screw turns, a part that stays where it is does not', () => {
  const plan = planPage(page([down(0, { screw: true }), { ...down(1, { screw: true }), from: [0, 0, 0] }], [{ of: 0, at: [0, 0, 30] }], { moving: 3 }), boxOf);
  assert.equal(plan.parts.get('a')?.screw, true);
  assert.equal(plan.parts.get('b')?.screw, false);
});

test('a screw with a known thread gets the time its turns take, the next one waits for it', () => {
  const thread = { pitchMm: 0.8, travelMm: 4 }, near30 = [{ of: 3, at: [0, 0, 20] }] as PageLay[], near4 = [{ of: 3, at: [0, 0, 4] }] as PageLay[];
  const go = (z: number, travelMm: number): PageMove => ({ ...down(3, { screw: true, thread: { ...thread, travelMm }, stagger: 500, queue: true, gap: 6, order: 5 }), from: [0, 0, z] });
  const plan = planPage(page([go(20, 4)], near30), boxOf), row = ['c', 'a', 'b'].map(part => plan.parts.get(part));
  assert.deepEqual(row.map(part => [part?.start, part?.ms]), [[0, 1500], [1500, 1500], [3000, 1500]], '5 turns of a quarter second and the way there');
  assert.equal(plan.span, 4500);
  const deep = planPage(page([go(4, 40)], near4), boxOf);
  assert.deepEqual(['c', 'a', 'b'].map(part => deep.parts.get(part)?.ms), [1250, 2500, 3750], 'a screw that waits behind another in the same thread turns further');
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
  const pages: GuidePage[] = [{ id: 'other', stage: 0, title: '', ms: 500, lead: 0, shows: 0, moving: 0 }, { id: 'own', stage: 0, title: '', ms: 500, lead: 0, shows: 1, moving: 2, work: 1 }], open = (part: string) => new BuildGuide({ format: GUIDE_FORMAT, rev: 1, parts, lists: [[0], [1], []], atoms: [], hidden: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages }, { config: {}, has: key => key === part }).pages.map(own => [own.id, own.about.join(), planPage(own, boxOf).entrance]);
  assert.deepEqual([open('b'), open('a')], [[['own', 'b', true]], [['other', 'a', false]]], 'the first page is the first one this build plays');
});
