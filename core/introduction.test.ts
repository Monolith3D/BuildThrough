// The introduction's pure half: which documents open, which pages are offered, what a page shows and how a joined
// choice is written to its fields. Run from the repo root:
//   node core/introduction.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choiceOf, codeOfChoice, fieldsOf, introductionConcludes, introductionDocValid, nextOffered, pageSkipped, shownAt, type IntroductionDocument, type IntroductionPage } from './introduction.js';
import { at, must } from './checked.js';

const doc: IntroductionDocument = {
  version: 4,
  groups: { frame: ['Frame'], mounts: ['Front mounts', 'Rear mounts'], switches: ['Switches'], belts: ['Belt paths'] },
  choices: [{ id: 'stops', label: 'End stops', fields: ['front', 'rear'], values: [{ code: 'Y', label: 'Switches', parts: ['Y', 'Y'] }, { code: 'N', label: 'None', parts: ['N', 'N'] }] }],
  anchor: 'Carriage',
  pages: [
    { kicker: 'K', title: 'T', body: 'L' },
    { title: 'f', body: 'b', reveal: 'frame', selectors: ['type'] },
    { title: 'm', body: 'b', reveal: 'mounts', selectors: ['drive'] },
    { title: 'c', body: 'b', selectors: ['material'] },
    { title: 's', body: 'b', reveal: 'switches', selectors: ['stops'] },
    { title: 'b', body: 'b', reveal: 'belts', selectors: ['width', 'path'] },
    { title: 'e', body: 'b', route: true, cta: 'Go' },
  ],
};
const page = (index: number): IntroductionPage => at(doc.pages, index), pages = (...list: object[]): object => ({ ...doc, pages: list });

test('a document opens when every page can be shown', () => {
  assert.equal(introductionDocValid(doc), true);
  assert.equal(introductionDocValid({ version: 4, groups: { parts: ['Heaters'] }, pages: [page(0), { title: 's', body: 'b', reveal: 'parts', selectors: ['size'], cta: 'Go' }] }), true, 'a project names its own groups, choices and anchor are its to give');
  for (const [name, broken] of Object.entries({
    'another version': { ...doc, version: 3 }, 'an unknown field': { ...doc, extra: 1 }, 'an anchor without a name': { ...doc, anchor: ' ' },
    'no groups': { ...doc, groups: {} }, 'a group without a section': { ...doc, groups: { ...doc.groups, belts: [] } }, 'a section without a name': { ...doc, groups: { ...doc.groups, belts: [''] } },
    'one page': pages(page(0)), 'a first page that asks': pages({ ...page(0), selectors: ['type'] }, page(1)), 'a first page that shows a group': pages({ ...page(0), reveal: 'frame' }, page(1)),
    'a page without a title': pages(page(0), { title: '', body: 'b' }), 'an unknown page field': pages(page(0), { ...page(1), selector: 'type' }), 'an empty list of choices': pages(page(0), { ...page(1), selectors: [] }),
    'a group the document does not name': pages(page(0), { ...page(1), reveal: 'doors' }), 'a group shown twice': pages(page(0), page(1), { ...page(2), reveal: 'frame' }),
    'a choice asked twice': pages(page(0), page(1), { ...page(2), selectors: ['type'] }), 'belts laid twice': pages(page(0), { ...page(6), cta: undefined, title: 'x' }, page(6)), 'a way in before the end': pages(page(0), { ...page(1), cta: 'Go' }, page(2)),
    ...Object.fromEntries(Object.entries({
      'a part too few': [{ code: 'Y', label: 'Switches', parts: ['Y'] }], 'one code for two values': [{ code: 'Y', label: 'Switches', parts: ['Y', 'Y'] }, { code: 'Y', label: 'None', parts: ['N', 'N'] }],
      'the same parts twice': [{ code: 'Y', label: 'Switches', parts: ['Y', 'Y'] }, { code: 'N', label: 'None', parts: ['Y', 'Y'] }],
    }).map(([name, values]) => ['a joined choice with ' + name, { ...doc, choices: [{ ...at(doc.choices ?? [], 0), values }] }])),
    'a joined choice that names a field twice': { ...doc, choices: [{ ...at(doc.choices ?? [], 0), fields: ['front', 'front'] }] },
  })) assert.equal(introductionDocValid(JSON.parse(JSON.stringify(broken))), false, name);
  assert.equal(introductionDocValid(null), false);
  assert.equal(introductionConcludes(doc), true, 'a document that asks is the guide');
  assert.equal(introductionConcludes({ ...doc, pages: [page(0), { title: 't', body: 'b' }] }), false, 'one that asks nothing is not');
});

test('a page with nothing to ask and nothing to show is passed over', () => {
  const yes = () => true, no = () => false;
  assert.equal(pageSkipped(page(4), yes, yes), true, 'settled, and its group is not in the build');
  assert.equal(pageSkipped(page(4), yes, no), false, 'its group is in the build');
  assert.equal(pageSkipped(page(4), no, yes), false, 'something to ask');
  assert.equal(pageSkipped(page(5), axis => axis === 'width', yes), false, 'one of two choices is open');
  assert.equal(pageSkipped(page(3), yes, no), true, 'only settled choices');
  assert.equal(pageSkipped({ title: 'f', body: 'b', reveal: 'frame' }, yes, yes), false, 'a page that asks nothing is always offered');
  assert.equal(pageSkipped({ ...page(6), selectors: ['type'] }, yes, yes), false, 'and so is the one that lays the belts');
  const four = (i: number) => i === 4;
  assert.deepEqual([nextOffered(doc.pages, 3, 1, four), nextOffered(doc.pages, 5, -1, four), nextOffered(doc.pages, 6, 1, four), nextOffered(doc.pages, 0, -1, four), nextOffered(doc.pages, 0, 2, four), nextOffered(doc.pages, 3, 2, four)], [5, 3, 6, 0, 2, 6]);
});

test('a page shows its group and everything before it', () => {
  const shown = (index: number) => { const { groups, routed } = shownAt(doc.pages, index); return [[...groups].join(' '), routed]; };
  assert.deepEqual([0, 1, 3, 4, 5, 6, 9].map(shown), [['', false], ['frame', false], ['frame mounts', false], ['frame mounts switches', false], ['frame mounts switches belts', false], ['frame mounts switches belts', true], ['frame mounts switches belts', true]]);
});

test('a joined choice stands for its fields', () => {
  const stops = must(choiceOf(doc, 'stops'), 'the joined choice');
  assert.deepEqual([fieldsOf(doc, 'stops', 'N'), fieldsOf(doc, 'drive', 'A')], [{ front: 'N', rear: 'N' }, { drive: 'A' }]);
  assert.deepEqual([{ front: 'N', rear: 'N' }, { front: 'Y', rear: 'N' }].map(config => codeOfChoice(stops, config)), ['N', 'Y'], 'a mixed pair reads as the first value');
  assert.deepEqual([choiceOf(doc, 'drive'), choiceOf(null, 'stops')], [undefined, undefined]);
});
