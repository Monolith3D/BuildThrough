// What a reader sees go in, judged on what plays: the compiler gets it right by itself, and a guide that has it wrong is not written.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUIDE_FORMAT, type Guide, type GuidePage, type Vec } from '../../core/guide.ts';
import { publishedParts } from '../../core/guide-lists.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { arrivalFaults, arrivalProblems } from '../../server/joins/played_arrivals.ts';
import { bare, blocking, connect, design, type Json, modelOf, type Part, place } from './joins_boxes.support.ts';

const up: Vec = [0, 0, 30], corners = [[-20, -20], [20, -20], [20, 20], [-20, 20]] as const;
const plate: Part = { id: 'plate', name: 'plate', at: [0, 0, -2.5], size: [80, 80, 5] };
const washers = corners.map(([x, y], i): Part => ({ id: `w${i}`, name: 'washer', at: [x, y, 0.5], size: [8, 8, 1] })), screws = corners.map(([x, y], i): Part => ({ id: `s${i}`, name: 'screw', at: [x, y, -3], size: [6, 6, 14], head: [0, 0, 1] }));
const parts = [plate, ...washers, ...screws], project = design(parts), [w, s] = [washers, screws].map(own => own.map(({ id }) => id)) as [string[], string[]];

type Asked = { shows?: string[]; moves?: [parts: string[], from?: Vec, how?: Json | undefined, to?: Vec][]; order?: string[][]; approved?: GuidePage['approved'] };
function guideOf(asked: readonly Asked[]): Guide {
  const names = parts.map(({ id }) => `occ|${id}`), lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(id => names.indexOf(`occ|${id}`))) - 1;
  const pages = asked.map(({ shows = [], moves = [], order, approved }, i): GuidePage => ({ id: `p${i}`, stage: 0, title: `Page ${i}`, ms: 500, lead: 0, shows: list([...new Set([...shows, ...moves.flatMap(([own]) => own)])]), moving: list(moves.flatMap(([own]) => own)), lay: moves.map(([own, from = up]) => ({ of: list(own), at: from })),
    moves: moves.map(([own, from = up, how, to = [0, 0, 0]], k) => ({ of: list(own), start: 0, ms: 500, from, to, cart: `m${k}`, ...(how ? { how } : {}) })), ...(order ? { order: order.map(list) } : {}), ...(approved ? { approved } : {}) }));
  return { format: GUIDE_FORMAT, rev: 1, parts: names, lists, atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages };
}
const faults = (asked: readonly Asked[], of = project): string[] => arrivalFaults(guideOf(asked), of, of.samples).map(({ code, page }) => `${code} ${page}`);
const first: Asked = { shows: ['plate'], moves: [[['plate']]] }, holes = (order?: string[][], how: Json = {}): Asked[] => [first, { shows: ['plate'], moves: [[w], [s, up, { screw: true, ...how }]], ...(order ? { order } : {}) }];
const oneByOne = (...order: number[]): string[][] => order.flatMap(i => [[`w${i}`], [`s${i}`]]);

test('a page that only names four washers and four screws has nothing wrong with it, and a wrong order of its own has', () => {
  assert.deepEqual(faults(holes()), []);
  assert.deepEqual(faults(holes(oneByOne(0, 2, 1, 3))), []);
  assert.deepEqual(faults(holes([w, s])), ['GOES_IN_TOGETHER p1'], 'all washers at once, then all screws');
  assert.deepEqual(faults(holes([['w0', 's0'], ...oneByOne(2, 1, 3)])), ['GOES_IN_TOGETHER p1'], 'a washer with its screw');
  assert.deepEqual(faults(holes([['s0'], ['w0'], ...oneByOne(2, 1, 3)])), ['GOES_IN_TOO_EARLY p1']);
  assert.deepEqual(faults(holes(oneByOne(0, 1, 2, 3))), ['PATTERN_ORDER p1'], 'round the edge');
  assert.deepEqual(faults(holes(undefined, { gap: 0 })), ['WAITS_IN_THE_WAY p1'], 'a screw that waits against its washer');
  assert.deepEqual(faults([first, { shows: ['plate'], moves: [[['w0'], [30, 0, 0]], [['s0'], up, { screw: true }]] }]), ['COMES_FROM_ASIDE p1']);
});

test('a page its owner wants otherwise passes with what was said and when, for the pieces of its own order only', () => {
  const [, page] = holes([['w0', 's0']]), approved = { said: 'Leave it', on: '2026-01-31' };
  assert.deepEqual(faults([first, { ...page, approved }]), []);
  assert.deepEqual(faults([first, { ...must(page, 'a page'), order: [['w0'], ['s0']], approved, moves: [[w], [s, up, { screw: true, gap: 0 }]] }]), ['WAITS_IN_THE_WAY p1'], 'the other three holes are judged');
});

test('the screws of two parts side by side go across as a whole or part by part', () => {
  const halves = [-1, 1].map((side): Part => ({ id: side < 0 ? 'left' : 'right', name: 'half', at: [side * 20, 0, -2.5], size: [38, 80, 5] })), order = oneByOne(0, 3, 1, 2);
  assert.deepEqual(faults(holes(order)), ['PATTERN_ORDER p1']);
  const both = connect(design([...parts, ...halves]), { kind: 'fastens', roles: { s0: 'fastener', s3: 'fastener', left: 'clamped' } }, { kind: 'fastens', roles: { s1: 'fastener', s2: 'fastener', right: 'clamped' } });
  assert.deepEqual([faults(holes(order), both), faults(holes(oneByOne(0, 2, 1, 3)), both)], [[], []]);
});

test('joined parts stay joined, and a part does not leave the picture and come back while the scene goes on', () => {
  const joined: Asked = { shows: ['plate', 'w0', 's0'], moves: [[['w0']], [['s0']]] };
  assert.deepEqual(faults([first, joined, { shows: ['plate'], moves: [[['w0', 's0'], [0, 0, 0], undefined, up]] }]), []);
  const lifted = (to: Vec): Asked => ({ shows: ['plate'], moves: [[['w0'], [0, 0, 0], undefined, up], [['s0'], [0, 0, 0], undefined, to]], order: [['w0'], ['s0']] });
  assert.deepEqual([faults([first, joined, lifted(up)]), faults([first, joined, lifted([0, 0, 60])])], [['UNIT_APART p2'], []], 'one after the other is wrong, taken apart on purpose is not');
  assert.deepEqual(faults([{ shows: ['plate', 'w0'] }, { shows: ['plate'] }, { shows: ['plate', 'w0'] }].map(own => ({ ...own, moves: [[['s0']]] }))), ['PART_FLICKERS p1']);
  assert.deepEqual(faults([{ shows: ['plate', 'w0'] }, { shows: ['s1'] }, { shows: ['plate', 'w0'] }]), [], 'another scene in between is no flicker');
});

test('one input of a join names a pattern in any order, and separate inputs in a wrong order are refused with the join and the page', () => {
  const load = (...inputs: string[][]) => modelOf(project, [{ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: inputs.map(occ => ({ part: { occ }, how: occ[0]?.startsWith('s') ? { kind: 'screw', distance: 30 } : place('+z', 30) })) }], inputs.length > 1 ? { load: { teaching: { batches: [inputs.map((_, i) => i)] } } } : {});
  const orderOf = (...inputs: string[][]) => { const model = load(...inputs); assert.deepEqual(blocking(model), []); const { guide, pages } = compileGraph(model); return { guide, pages, order: guide.pages.flatMap(({ order = [] }) => order.map(at => bare(publishedParts(guide, at)).join('+'))) }; };
  assert.deepEqual([orderOf(s).order, orderOf(['s3', 's1', 's0', 's2']).order], [['s0', 's2', 's1', 's3'], ['s3', 's1', 's0', 's2']], 'only a wrong order is put right');
  const { guide, pages, order } = orderOf(['s0'], ['s1'], ['s2'], ['s3']), wrong = arrivalProblems(guide, project, project.samples, new Map([...pages].map(([page, { join }]) => [page, join])));
  assert.deepEqual([order, wrong.map(({ code, join, sample }) => [code, join, sample])], [['s0', 's1', 's2', 's3'], [['PATTERN_ORDER', 'load', 'one']]]);
});
