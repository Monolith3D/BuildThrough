// The introduction's pure half: document validation, the state a page asks for, the plan of tweens
// between states, and the deterministic hash. Run from the repo root:
//   node core/introduction.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';

const {
  TWEEN_MS, easeInOutCubic, emptyState, hash01, introductionConcludes, introductionDocValid, nextOffered, pageSkipped, pageState, planSteps, revealPage, sequentialSlot, stepValue
} = await import('./introduction.js');

// ── document ──────────────────────────────────────────────────────────────────────────────────
const groups = { rails: ['Frames'], hardware: ['Front motor mounts', 'Rear motor mounts'], belts: ['Belt paths'], endstops: ['X endstop', 'Y endstop'], zjoints: ['Z joints'] };
type IntroductionDocument = import('./introduction.js').IntroductionDocument;
type IntroductionPage = import('./introduction.js').IntroductionPage;
const doc: IntroductionDocument = {
  version: 3,
  groups,
  pages: [
    { kicker: 'K', title: 'T', body: 'L' },
    { title: 'r', body: 'b', reveal: 'rails', selectors: ['type'] },
    { title: 'h', body: 'b', reveal: 'hardware', selectors: ['drive'] },
    { title: 'm', body: 'b', selectors: ['material'] },
    { title: 's', body: 'b', reveal: 'endstops', selectors: ['endstops'] },
    { title: 'z', body: 'b', reveal: 'zjoints', selectors: ['zmat', 'ztype'] },
    { title: 'c', body: 'b', reveal: 'belts', selectors: ['belt', 'shortshaft'] },
    { title: 'e', body: 'b', reveal: 'routing', cta: 'Go' }
  ]
};
test('document validation', () => {
assert.equal(introductionDocValid(doc), true);
assert.equal(introductionDocValid({ ...doc, pages: [{ ...doc.pages[0], selectors: ['type'] }, ...doc.pages.slice(1)] }), false, 'the first page asks nothing');
assert.equal(introductionDocValid({ ...doc, version: 2 }), false, 'only version 3');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0]] }), false, 'at least two pages');
assert.equal(introductionDocValid({ ...doc, pages: [{ title: 'T', body: 'L', reveal: 'rails' }, doc.pages[1]] }), false, 'the first page reveals nothing');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], doc.pages[4], doc.pages[1]] }), false, 'reveals keep their order');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], doc.pages[1], doc.pages[7]] }), false, 'the routing needs the belts before it');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 's', body: 'b', reveal: 'hardware', selectors: ['belt'] }] }), false, 'the belt width selector needs the belts');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], doc.pages[2], { title: 's', body: 'b', reveal: 'belts', selectors: ['zmat'] }] }), false, 'the Z-joint selectors need the joints');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 's', body: 'b', selectors: [''] }] }), false, 'a selector names an axis');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 's', body: 'b', selectors: [] }] }), false, 'a selectors list is not empty');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 's', body: 'b', selector: 'drive' }] }), false, 'the version 2 field is gone');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], doc.pages[2], { title: 's', body: 'b', selectors: ['drive'] }] }), false, 'an axis is asked once');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], doc.pages[1], doc.pages[1]] }), false, 'a group is revealed once');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 'c', body: 'b', reveal: 'rails', cta: 'Go' }, doc.pages[2]] }), false, 'the cta is the last page\'s');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: '', body: 'b' }] }), false, 'a page needs a title');
assert.equal(introductionDocValid({ ...doc, pages: [doc.pages[0], { title: 't', body: 'b', reveal: 'frame' }] }), false, 'only the known reveals');
assert.equal(introductionDocValid({ ...doc, extra: 1 }), false, 'no unknown fields');
assert.equal(introductionDocValid({ version: 3, groups, pages: [doc.pages[0], { title: 't', body: 'b' }] }), true, 'pages without reveals are fine');
// THE GROUPS ARE THE MATRIX'S SECTIONS (wired straight into the decision matrix)
assert.equal(introductionDocValid({ version: 3, pages: doc.pages }), false, 'a document names the sections its groups hold');
assert.equal(introductionDocValid({ version: 3, groups: { ...groups, zjoints: [] }, pages: doc.pages }), false, 'every group names at least one section');
assert.equal(introductionDocValid({ version: 3, groups: { ...groups, cta: ['X'] }, pages: doc.pages }), false, 'the way in is no part and holds no section');
assert.equal(introductionDocValid({ version: 3, groups: { ...groups, rails: [''] }, pages: doc.pages }), false, 'a section is named');
const { rails: _r, ...fewer } = groups;
assert.equal(introductionDocValid({ version: 3, groups: fewer, pages: doc.pages }), false, 'a page reveals only a group the document declares');
// PROJECT-NEUTRAL (works for any project while keeping the existing reveal behaviour)
const neutral: IntroductionPage[] = [at(doc.pages, 0), { title: 'h', body: 'b', reveal: 'hardware', selectors: ['size'] }, { title: 'm', body: 'b', selectors: ['mount'], cta: 'Go' }];
assert.equal(introductionDocValid({ version: 3, groups: { hardware: ['Heaters'] }, pages: neutral }), true, 'a document declares only the groups its project has');
assert.equal(introductionDocValid({ version: 3, groups: {}, pages: neutral }), false, 'at least one group');
assert.equal(introductionDocValid({ version: 3, groups: { hardware: ['Heaters'] }, pages: [doc.pages[0], { title: 'r', body: 'b', reveal: 'rails' }] }), false, 'no reveal of an undeclared group');
assert.equal(introductionDocValid({ version: 3, groups: { hardware: ['Heaters'] }, pages: [doc.pages[0], { title: 'c', body: 'b', reveal: 'routing', cta: 'Go' }] }), false, 'no routing without the belts');
assert.equal(introductionDocValid({ ...doc, anchor: 'MGN12H' }), true, 'an anchor names the part the way in stands on');
assert.equal(introductionDocValid({ ...doc, anchor: ' ' }), false, 'an anchor is a name');
assert.equal(introductionDocValid({ ...doc, anchor: 3 }), false, 'a name is text');
assert.deepEqual(pageState(neutral, 2).cta, { flight: 1, reveal: 1, tail: 1 }, 'the way in pours on its own page with no belts to route');
assert.deepEqual(pageState(neutral, 1).cta, { flight: 0, reveal: 0, tail: 0 }, 'and not before it');
assert.deepEqual(pageState(neutral, 2).hardware, { flight: 1, reveal: 1, tail: 1 }, 'a declared group stays in on the pages after it');
assert.equal(introductionDocValid(null), false);
assert.equal(introductionConcludes(doc), true, 'a document that asks is the guide');
assert.equal(introductionConcludes({ version: 3, groups, pages: [at(doc.pages, 0), { title: 't', body: 'b' }] }), false, 'one that asks nothing is not');
});

// ── which pages are offered ───────────────────────────────────────────────────────────────────
test('which pages are offered', () => {
const settledAll = () => true, settledNone = () => false, empty = () => true, full = () => false;
assert.equal(pageSkipped(at(doc.pages, 5), settledAll, empty), true, 'a page with settled selectors and no parts to show is skipped');
assert.equal(pageSkipped(at(doc.pages, 5), settledAll, full), false, 'joints in the build: shown even with nothing to ask');
assert.equal(pageSkipped(at(doc.pages, 5), settledNone, empty), false, 'something to ask: shown');
assert.equal(pageSkipped(at(doc.pages, 6), axis => axis === 'belt', empty), false, 'one of two selectors open: shown');
assert.equal(pageSkipped(at(doc.pages, 3), settledAll, full), true, 'a page of only settled selectors and no reveal is skipped');
assert.equal(pageSkipped({ title: 'r', body: 'b', reveal: 'rails' }, settledAll, empty), false, 'a page without selectors is never skipped');
assert.equal(pageSkipped(at(doc.pages, 7), settledAll, empty), false, 'nor the routing page');
const skip5 = (i: number) => i === 5;
assert.equal(nextOffered(doc.pages, 4, 1, skip5), 6, 'forward over the skipped page');
assert.equal(nextOffered(doc.pages, 6, -1, skip5), 4, 'and back over it');
assert.equal(nextOffered(doc.pages, 7, 1, skip5), 7, 'nowhere further: stays');
assert.equal(nextOffered(doc.pages, 0, -1, skip5), 0);
assert.equal(nextOffered(doc.pages, 0, 2, skip5), 2, 'two steps');
assert.equal(nextOffered(doc.pages, 4, 2, skip5), 7, 'two steps over a skipped page reach the end');
});

// ── page states ───────────────────────────────────────────────────────────────────────────────
test('page states', () => {
assert.deepEqual(pageState(doc.pages, 0), emptyState());
assert.deepEqual(pageState(doc.pages, 1), { ...emptyState(), rails: { flight: 1, reveal: 1, tail: 1 } });
assert.deepEqual(pageState(doc.pages, 3), pageState(doc.pages, 2), 'a selector page without a reveal asks for the same state');
assert.deepEqual(pageState(doc.pages, 4).endstops, { flight: 1, reveal: 1, tail: 1 }, 'the endstops in');
assert.deepEqual(pageState(doc.pages, 5).zjoints, { flight: 1, reveal: 1, tail: 1 }, 'the joints in');
assert.deepEqual(pageState(doc.pages, 5).belts, { flight: 0, reveal: 0, tail: 0 }, 'the belts not yet: they come last');
assert.deepEqual(pageState(doc.pages, 6).belts, { flight: 1, reveal: 1, tail: 0 }, 'the coils, not yet routed');
assert.deepEqual(pageState(doc.pages, 7).belts, { flight: 1, reveal: 1, tail: 1 }, 'routed');
assert.deepEqual(pageState(doc.pages, 9), pageState(doc.pages, 7), 'past the end is the end');
assert.equal(revealPage(doc.pages, 'belts'), 6);
assert.equal(revealPage(doc.pages, 'routing'), 7);
assert.equal(revealPage([at(doc.pages, 0)], 'belts'), -1);
});

// ── plans ─────────────────────────────────────────────────────────────────────────────────────
test('plans', () => {
const forward = planSteps(pageState(doc.pages, 0), pageState(doc.pages, 2));
assert.deepEqual(forward.map(s => s.group + '.' + s.key), ['rails.flight', 'rails.reveal', 'rails.tail', 'hardware.flight', 'hardware.reveal', 'hardware.tail'], 'earlier groups first, flight then reveal then tail');
assert.equal(at(forward, 0).ms, TWEEN_MS.flight);
assert.equal(at(forward, 2).ms, 0, "a tail that is not the belts' takes no time");
assert.deepEqual(planSteps(pageState(doc.pages, 6), pageState(doc.pages, 7)).map(s => [s.group + '.' + s.key, s.ms]), [['belts.tail', TWEEN_MS.tail], ['cta.flight', TWEEN_MS.flight], ['cta.reveal', TWEEN_MS.reveal], ['cta.tail', 0]], 'the routing page plays the tail, and pours the way in');
assert.deepEqual(planSteps(pageState(doc.pages, 4), pageState(doc.pages, 6)).map(s => s.group + '.' + s.key), ['zjoints.flight', 'zjoints.reveal', 'zjoints.tail', 'belts.flight', 'belts.reveal'], 'over the skipped joints page: the joints, then the coils');
assert.deepEqual(pageState(doc.pages, 7).cta, { flight: 1, reveal: 1, tail: 1 }, 'the way in is poured on the routing page'); assert.deepEqual(pageState(doc.pages, 6).cta, { flight: 0, reveal: 0, tail: 0 }, 'and not before');
const back = planSteps(pageState(doc.pages, 7), pageState(doc.pages, 1));
assert.deepEqual(back.map(s => s.group + '.' + s.key), ['cta.reveal', 'cta.flight', 'cta.tail', 'belts.reveal', 'belts.flight', 'belts.tail', 'zjoints.reveal', 'zjoints.flight', 'zjoints.tail', 'endstops.reveal', 'endstops.flight', 'endstops.tail', 'hardware.reveal', 'hardware.flight', 'hardware.tail'], 'later groups first, reveal then flight, the tail dropped last: a belt turns to fluid in whatever state it is in');
assert.ok(back.every(s => s.key !== 'tail' || s.ms === 0), 'a tail coming apart takes no time: the belt is never unwound');
const unwound = planSteps(pageState(doc.pages, 7), pageState(doc.pages, 6), true);
assert.deepEqual(unwound.map(s => [s.group + '.' + s.key, s.ms]), [['cta.tail', 0], ['cta.reveal', TWEEN_MS.reveal], ['cta.flight', TWEEN_MS.flight], ['belts.tail', TWEEN_MS.tail]], 'one step back from the routing takes the way in apart and unwinds the belts at their pace');
assert.deepEqual(planSteps(pageState(doc.pages, 2), pageState(doc.pages, 2)), [], 'nothing to do');
const mid = { ...emptyState(), rails: { flight: 0.4, reveal: 0, tail: 0 } };
const resume = planSteps(mid, pageState(doc.pages, 1));
assert.equal(at(resume, 0).from, 0.4);
assert.ok(Math.abs(at(resume, 0).ms - TWEEN_MS.flight * 0.6) < 1e-9, 'an interrupted step resumes at its own pace');
const retreat = planSteps(mid, emptyState());
assert.deepEqual(retreat.map(s => [s.group, s.key, s.from, s.to]), [['rails', 'flight', 0.4, 0]]);
// a swap: the hardware comes apart and back while the rails stay
const apart = { ...pageState(doc.pages, 2), hardware: { flight: 0, reveal: 0, tail: 0 } };
assert.deepEqual(planSteps(pageState(doc.pages, 2), apart).map(s => s.group + '.' + s.key), ['hardware.reveal', 'hardware.flight', 'hardware.tail']);
});

// ── step values ───────────────────────────────────────────────────────────────────────────────
test('step values', () => {
const flight: import('./introduction.js').TweenStep = { group: 'rails', key: 'flight', from: 0, to: 1, ms: 1 };
assert.equal(stepValue(flight, 0.25), 0.25, 'the flight is linear: the grains ease themselves');
assert.equal(stepValue({ ...flight, key: 'reveal' }, 0.5), 0.5);
assert.ok(stepValue({ ...flight, ease: 'in' }, 0.5) < 0.5 && stepValue({ ...flight, ease: 'out' }, 0.5) > 0.5, 'a remould leg eases in or out: no stop in the puddle');
assert.equal(stepValue({ ...flight, ease: 'in' }, 1), 1); assert.equal(stepValue({ ...flight, ease: 'out' }, 1), 1);
assert.ok(stepValue({ ...flight, key: 'tail' }, 0.25) < 0.25, 'the tail eases in');
assert.equal(stepValue({ ...flight, from: 1, to: 0 }, 1), 0);
assert.equal(stepValue(flight, 2), 1, 'clamped');
});

// ── the rest ──────────────────────────────────────────────────────────────────────────────────
test('the rest', () => {
assert.equal(easeInOutCubic(0), 0); assert.equal(easeInOutCubic(1), 1); assert.equal(easeInOutCubic(0.5), 0.5);
assert.deepEqual([0, 1, 2].map(i => sequentialSlot(0.5, i, 3)), [1, 0.5, 0], 'the second of three is half way at t=0.5');
assert.equal(sequentialSlot(1, 2, 3), 1);
assert.equal(hash01(7, 3), hash01(7, 3), 'deterministic');
assert.notEqual(hash01(7, 3), hash01(8, 3));
assert.ok(hash01(123456, 9) >= 0 && hash01(123456, 9) < 1);
});
