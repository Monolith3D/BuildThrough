// Pages and plans of a plate with four holes, for the tests of what goes in when.
import assert from 'node:assert/strict';
import { BuildGuide, GUIDE_FORMAT, type Guide, type GuidePage, type Vec } from '../../core/guide.ts';
import { publishedParts } from '../../core/guide-lists.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { arrivalFaults, arrivalProblems } from '../../server/joins/played_arrivals.ts';
import { bare, blocking, design, type Json, modelOf, type Part, planOf } from './joins_boxes.support.ts';

export const up: Vec = [0, 0, 30], corners = [[-20, -20], [20, -20], [20, 20], [-20, 20]] as const;
export const plate: Part = { id: 'plate', name: 'plate', at: [0, 0, -2.5], size: [80, 80, 5] };
export const washers = corners.map(([x, y], i): Part => ({ id: `w${i}`, name: 'washer', at: [x, y, 0.5], size: [8, 8, 1] })), screws = corners.map(([x, y], i): Part => ({ id: `s${i}`, name: 'screw', at: [x, y, -3], size: [6, 6, 14], head: [0, 0, 1] }));
export const parts = [plate, ...washers, ...screws], project = design(parts), [w, s] = [washers, screws].map(own => own.map(({ id }) => id)) as [string[], string[]];

export type Asked = { shows?: string[]; lay?: [parts: string[], at: Vec][]; moves?: [parts: string[], from?: Vec, how?: Json | undefined, to?: Vec, start?: number][]; order?: string[][]; approved?: GuidePage['approved'] };
/** A part `s0@A` is part s0 of build A only, a part `tmpdup|c` a drawn copy. */
export function guideOf(asked: readonly Asked[]): Guide {
  const ids = [...new Set(asked.flatMap(({ shows = [], moves = [], order = [] }) => [...shows, ...moves.flatMap(([own]) => own), ...order.flat()]))], lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(id => ids.indexOf(id))) - 1;
  const names = ids.map((id): Guide['parts'][number] => { const [part = '', build] = id.split('@'), key = part.includes('|') ? part : `occ|${part}`; return build ? [key, { v: { [build]: 'need' } }] : key; });
  const pages = asked.map(({ shows = [], lay = [], moves = [], order, approved }, i): GuidePage => ({ id: `p${i}`, stage: 0, title: `Page ${i}`, ms: 500, lead: 0, shows: list([...new Set([...shows, ...moves.flatMap(([own]) => own)])]), moving: list(moves.flatMap(([own]) => own)), lay: [...lay.map(([own, at]) => ({ of: list(own), at })), ...moves.flatMap(([own, from = up, , , start = 0], k) => start || moves.slice(0, k).some(([other, , , , from = 0]) => !from && other[0] === own[0]) ? [] : [{ of: list(own), at: from }])],
    moves: moves.map(([own, from = up, how, to = [0, 0, 0], start = 0], k) => ({ of: list(own), start, ms: 500, from, to, cart: `m${k}`, ...(how ? { how } : {}) })), ...(order ? { order: order.map(list) } : {}), ...(approved ? { approved } : {}) }));
  return { format: GUIDE_FORMAT, rev: 1, parts: names, lists, atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages };
}
export const faults = (asked: readonly Asked[], of = project): string[] => arrivalFaults(guideOf(asked), of, of.samples).map(({ code, page }) => `${code} ${page}`);
export const first: Asked = { shows: ['plate'], moves: [[['plate']]] }, holes = (order?: string[][], how: Json = {}): Asked[] => [first, { shows: ['plate'], moves: [[w], [s, up, { screw: true, ...how }]], ...(order ? { order } : {}) }];
export const oneByOne = (...order: number[]): string[][] => order.flatMap(i => [[`w${i}`], [`s${i}`]]);
export const block = (id: string, [x, y, z]: Vec, size: Vec, head?: Vec): Part => ({ id, name: id.replace(/\d+$/, ''), at: [x, y, z], size, ...(head ? { head } : {}) });
/** Screws of a machine at these places, and what the gate says of a page that turns them in, in this order or in the engine's own. */
export const screwed = (at: readonly (readonly [number, number])[], order?: number[]): string[] => { const own = at.map(([x, y], i) => block(`s${i}`, [x, y, -3], [6, 6, 14], [0, 0, 1])); return faults([{ moves: [[own.map(({ id }) => id), up, { screw: true }]], ...(order ? { order: order.map(i => [`s${i}`]) } : {}) }], design(own)); };
export const told = (wrong?: { alternatives: string[] }): string[][] | undefined => /this order: (.*)$/.exec(wrong?.alternatives.at(-1) ?? '')?.[1]?.split(' | ').map(id => [id]);
/** The guide of these joins over the four holes, the order of each page that has one, and what the gate says of it. */
export function made(joins: Json[], steps: Json = {}, of = project): { orders: string[][]; wrong: string[] } {
  const model = modelOf(of, joins, steps);
  assert.deepEqual(blocking(model), []);
  const { guide, pages } = compileGraph(model);
  return { orders: guide.pages.flatMap(({ order }) => order ? [order.map(at => bare(publishedParts(guide, at)).join('+'))] : []), wrong: arrivalProblems(guide, of, of.samples, new Map([...pages].map(([page, { join }]) => [page, join]))).map(({ code, join }) => `${code} ${join ?? ''}`) };
}
/** The order in which the pieces of the last page go in as the player plans it. What moves as one stands together. */
export function plays(asked: readonly Asked[], of = project): string[] {
  const page = must(new BuildGuide(guideOf(asked), { config: {}, has: () => true }).pages.at(-1), 'a page'), slots = new Map<number, string[]>();
  for (const [part, { begin }] of planOf(page, of).parts) slots.set(begin, [...slots.get(begin) ?? [], part]);
  return [...slots].sort(([a], [b]) => a - b).map(([, own]) => bare(own).join('+'));
}
