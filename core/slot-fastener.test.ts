// The slot rule: a slot screw is the clamped stack plus 5 mm in the slot, rounded UP to a stock length.
// The guard half: every panel screw the frame rule picks, on every family, tier, panel and gasket, is
// the rule's screw, reaches the full 5 mm and is the shortest stock length that does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  M5_STOCK_LENGTHS_MM, SLOT_ENGAGEMENT_MM, screwLengthOf, slotEngagementMm, slotM5Bhcs, slotScrewLengthMm, slotScrewNeedMm, slotScrewProblems
} from './slot-fastener.ts';

test('the engagement is 5 mm and 12 mm is ordinary stock', () => {
  assert.equal(SLOT_ENGAGEMENT_MM, 5);
  assert.deepEqual([...M5_STOCK_LENGTHS_MM], [8, 10, 12, 16, 20, 25, 30]);
  assert.ok(!M5_STOCK_LENGTHS_MM.includes(14) && !M5_STOCK_LENGTHS_MM.includes(22), '14 and 22 mm are not on the list');
});

test('today\'s three frame stacks land on stock exactly', () => {
  assert.deepEqual([3, 5, 7].map(stack => slotM5Bhcs(stack)), ['M5x8 BHCS', 'M5x10 BHCS', 'M5x12 BHCS']);
  assert.deepEqual([3, 5, 7].map(stack => slotEngagementMm(slotScrewLengthMm(stack), stack)), [5, 5, 5]);
});

test('a stack between stock lengths rounds UP, so the engagement is never short', () => {
  assert.equal(slotScrewNeedMm(4), 9);
  assert.equal(slotScrewLengthMm(4), 10, '9 mm needed is bought as 10');
  assert.equal(slotScrewLengthMm(2), 8, '7 mm needed is bought as 8');
  assert.equal(slotScrewLengthMm(8), 16, '13 mm needed is bought as 16, never 14');
  assert.equal(slotScrewLengthMm(12), 20, '17 mm needed is bought as 20');
  for (let stack = 0; stack <= 25; stack += 0.5) {
    const length = slotScrewLengthMm(stack);
    assert.ok(slotEngagementMm(length, stack) >= SLOT_ENGAGEMENT_MM, `${stack} mm stack reaches the full engagement`);
    const shorter = M5_STOCK_LENGTHS_MM.filter(candidate => candidate < length);
    assert.ok(shorter.every(candidate => slotEngagementMm(candidate, stack) < SLOT_ENGAGEMENT_MM), `${stack} mm stack takes the shortest length that reaches`);
  }
});

test('no stock length long enough is a refusal, not a short screw', () => {
  assert.throws(() => slotScrewLengthMm(26), /no stock length reaches 31 mm/);
  assert.throws(() => slotScrewLengthMm(-1), /zero or more/);
});

test('the guard names a screw that falls short, is not stock, or is longer than the rule', () => {
  assert.deepEqual(slotScrewProblems(12, 7), []);
  assert.match(slotScrewProblems(10, 7).join(' '), /reaches 3 mm into the slot, under the 5 mm engagement/);
  assert.match(slotScrewProblems(14, 7).join(' '), /14 mm is not a stock length/);
  assert.match(slotScrewProblems(16, 7).join(' '), /a 7 mm stack takes 12 mm by the slot rule, not 16 mm/);
  assert.equal(screwLengthOf('M5x12 BHCS'), 12);
  assert.equal(screwLengthOf('T-nut M5'), null);
});

test('guard: every panel and gasket stack uses the slot rule\'s panel screw', () => {
  let checked = 0;
  for (const panelThickness of [3, 4, 5]) for (const gasket of [0, 1, 2]) {
    const stack = panelThickness + gasket;
    const panelScrew = slotM5Bhcs(stack);
    const length = screwLengthOf(panelScrew);
    assert.ok(length !== null, `${panelScrew} names a length`);
    assert.deepEqual(slotScrewProblems(length, stack), [], `${panelThickness}+${gasket}: ${panelScrew}`);
    checked++;
  }
  assert.equal(checked, 9);
});
