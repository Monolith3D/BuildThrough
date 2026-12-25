import { bodiesOf, fastened, fromAside, goesAcross, goesFirst, holesOf, inTheWay, onOneLine, patternOrder, patternsOf, reach, standsClear, type Body, type Hole } from '../../core/arrivals.ts';
import type { BuildGuide, BuildPage, Guide, PartState } from '../../core/guide.ts';
import { markList, readList } from '../../core/guide-lists.ts';
import { courseOf, planPage, standsAt, type PartPlan } from '../../core/motion.ts';
import type { OrderingBox } from '../../core/playback-ordering.ts';
import { openBuild } from './camera_check.ts';
import type { Problem } from './model.ts';
import { clampedBy, type Project, type Sample } from './project.ts';
import { into, occName } from './util.ts';
import { add, type Box } from './vec.ts';

export type ArrivalCode = 'GOES_IN_TOGETHER' | 'GOES_IN_TOO_EARLY' | 'WAITS_IN_THE_WAY' | 'COMES_FROM_ASIDE' | 'PATTERN_ORDER' | 'UNIT_APART' | 'PART_FLICKERS';
export interface ArrivalFault { code: ArrivalCode; page: string; title: string; builds: number; sample: string; message: string; alternatives: string[] }

const AT_ONCE = 2, MOTOR_MM = 31, APART_MM = 1, TOUCH_MM = 0.6, STEPS = 20;
const WAY = 'name them together, in one input of a join or without an order on the page: the engine loads them from the seat outwards, one hole after another, a pattern across';
const boxed = ({ min, max }: Box, { at }: PartState): OrderingBox => [add(min, at), add(max, at)];
const touches = (a: OrderingBox, b: OrderingBox): boolean => [0, 1, 2].every(i => (a[0][i] ?? 0) <= (b[1][i] ?? 0) + TOUCH_MM && (b[0][i] ?? 0) <= (a[1][i] ?? 0) + TOUCH_MM);
const upright = (state: PartState): string => { const turned = state.turn && Math.abs(state.turn[3]) < 0.99999; return JSON.stringify([state.at.map(v => Math.round(v * 20) / 20 + 0), turned ? state.turn?.map(v => Math.round(v * 1e3) / 1e3 + 0) : null, turned ? state.about.map(v => Math.round(v * 20) / 20 + 0) : null]); };

const motor = (pattern: readonly Hole[]): boolean => pattern.some((a, i) => pattern.some((b, k) => k > i && Math.abs(Math.hypot(...a.at.map((v, axis) => v - (b.at[axis] ?? 0))) - MOTOR_MM) < 0.5));

type Note = (code: ArrivalCode, message: string, alternatives: string[]) => void;
interface Going { body: Body; begin: number; end: number; out: (ms: number) => number }

function arrivals(page: BuildPage, boxOf: (part: string, at: PartState) => OrderingBox | null, headed: (body: Body) => boolean, holds: (body: Body) => string, name: (parts: readonly string[]) => string, note: Note): void {
  const plan = planPage(page, boxOf), said = new Set(page.page.approved ? page.order.flat() : []), going: Going[] = bodiesOf(page, boxOf).flatMap(body => {
    const [first] = body.parts, own = first === undefined ? undefined : plan.parts.get(first), { way } = body;
    if (!body.arrives || body.parts.some(part => said.has(part)) || !first || !own || !way || !body.seat) return [];
    const course = courseOf(page, first, own), seat = page.end(first).at;
    return [{ body: { ...body, screw: body.screw || headed(body), holds: holds(body) }, begin: own.begin, end: own.end, out: ms => { const { at } = standsAt(page, first, course, ms); return way.reduce((sum, v, i) => sum + v * ((seat[i] ?? 0) - (at[i] ?? 0)), 0); } }];
  });
  if (going.length < 2) return;
  const during = (a: Going, b: Going): boolean => Math.min(a.end, b.end) - Math.max(a.begin, b.begin) > 1, back = ({ body: { seat, way } }: Going): number => seat && way ? reach(seat, way)[0] : 0, front = ({ body: { seat, way } }: Going): number => seat && way ? reach(seat, way)[1] : 0;
  going.forEach((a, i) => { for (const b of going.slice(i + 1)) {
    if (!a.body.seat || !b.body.seat || !touches(a.body.seat, b.body.seat)) continue;
    const aside = fromAside(a.body, b.body) ? [a, b] : fromAside(b.body, a.body) ? [b, a] : null;
    if (aside) note('COMES_FROM_ASIDE', `${name(aside[1]?.body.parts ?? [])} comes from another side than ${name(aside[0]?.body.parts ?? [])}, which goes through it`, ['let it wait on the axis of its screw, in front of it']);
    if (onOneLine(a.body, b.body)) {
      const [inner, outer] = goesFirst(b.body, a.body) === 'surely' ? [b, a] : [a, b];
      if (during(a, b)) note('GOES_IN_TOGETHER', `${name(outer.body.parts)} goes in while ${name(inner.body.parts)} on the same axis is still on its way`, [WAY]);
      else if (goesFirst(inner.body, outer.body) === 'surely' && outer.begin < inner.begin) note('GOES_IN_TOO_EARLY', `${name(outer.body.parts)} goes in before ${name(inner.body.parts)}, which sits under it on the same axis`, [WAY]);
    }
    if (inTheWay(a.body, b.body)) {
      const [ahead, behind] = a.begin <= b.begin ? [a, b] : [b, a];
      if (during(a, b)) note('GOES_IN_TOGETHER', `${name(behind.body.parts)} and ${name(ahead.body.parts)} go in at the same moment on the same way, one into the other`, [WAY]);
      else if (!standsClear(back(ahead) - ahead.out(0) - (front(behind) - behind.out(0)))) note('WAITS_IN_THE_WAY', `${name(behind.body.parts)} waits inside or beside ${name(ahead.body.parts)}, which goes in before it on the same way`, [WAY]);
    }
  } });
  for (const at of new Set(going.map(({ begin }) => begin))) {
    const now = going.filter(({ begin, end }) => begin <= at + 1 && end > at + 1);
    for (const one of now) {
      const same = now.filter(({ body }) => body.way && one.body.way && body.way.reduce((sum, v, i) => sum + v * (one.body.way?.[i] ?? 0), 0) > 0.98);
      if (same.length > AT_ONCE && same[0] === one) note('GOES_IN_TOGETHER', `${same.length} pieces go in at the same moment from the same side (${name(same.flatMap(({ body }) => body.parts))}): two at most`, [WAY]);
    }
  }
  const whenOf = new Map(going.map(own => [own.body, own]));
  for (const pattern of patternsOf(holesOf(going.map(({ body }) => body)))) {
    if (pattern.length < 3 || !fastened(pattern) || patternOrder(pattern).row || (pattern.length === 3 && !motor(pattern))) continue;
    const holes = pattern.map(hole => { const own = hole.bodies.map(body => whenOf.get(body) as Going); return { hole, begin: Math.min(...own.map(({ begin }) => begin)), end: Math.max(...own.map(({ end }) => end)) }; }).sort((a, b) => a.begin - b.begin), names = (): string => name(pattern.flatMap(({ bodies }) => bodies.flatMap(({ parts }) => parts)));
    if (holes.some((own, i) => i > 0 && own.begin < (holes[i - 1]?.end ?? 0) - 1)) note('GOES_IN_TOGETHER', `the ${pattern.length} holes of one pattern are not finished one after another (${names()})`, [WAY]);
    else if (!goesAcross(holes.map(({ hole }) => hole))) note('PATTERN_ORDER', `the ${pattern.length} holes of one pattern do not go across, opposite ones in pairs (${names()})`, [WAY]);
  }
}

function units(page: BuildPage, stood: (part: string) => string | null, boxOf: (part: string, at: PartState) => OrderingBox | null, name: (parts: readonly string[]) => string, note: Note): void {
  const plan = planPage(page, boxOf), groups = new Map<string, string[]>();
  for (const part of page.moving) { const last = stood(part); if (last !== null && plan.parts.has(part)) into(groups, `${last}>${upright(page.end(part))}`, () => []).push(part); }
  for (const parts of groups.values()) {
    const tracks = new Map<string, string[]>();
    for (const part of parts) { const { begin, end, offset } = plan.parts.get(part) as PartPlan; into(tracks, JSON.stringify([page.start(part).at, begin, end, offset, page.movesOf(part).map(({ from, to, turn, start }) => [from, to, turn, start])]), () => []).push(part); }
    if (tracks.size < 2) continue;
    const ways = [...tracks.values()].map(own => { const [part] = own as [string], course = courseOf(page, part, plan.parts.get(part) as PartPlan); return { own: own.flatMap(one => { const box = boxOf(one, page.start(one)); return box ? [{ one, box }] : []; }), at: Array.from({ length: STEPS + 1 }, (_, i) => standsAt(page, part, course, plan.span * i / STEPS).at) }; });
    for (const [i, a] of ways.entries()) for (const b of ways.slice(i + 1)) {
      const far = Math.max(...a.at.map((at, k) => Math.hypot(...at.map((v, axis) => v - (b.at[k]?.[axis] ?? 0))))), pair = far > APART_MM ? a.own.flatMap(({ one, box }) => { const other = b.own.find(own => touches(box, own.box)); return other ? [[one, other.one]] : []; })[0] : undefined;
      if (pair) { note('UNIT_APART', `${name(pair.slice(0, 1))} and ${name(pair.slice(1))} were joined on an earlier page and move ${far.toFixed(0)} mm apart here`, ['move them as one thing: one move, the same way']); return; }
    }
  }
}

export const arrivalProblems = (guide: Guide, project: Project, samples: readonly Sample[], joinOf: ReadonlyMap<string, string>): Problem[] =>
  arrivalFaults(guide, project, samples).map(({ code, page, title, builds, sample, message, alternatives }) => { const join = joinOf.get(page); return { code, ...(join ? { join } : {}), sample, subject: page, message: `${page} "${title}" in ${builds} of ${samples.length} builds: ${message}`, alternatives }; });

export function arrivalFaults(guide: Guide, project: Project, samples: readonly Sample[]): ArrivalFault[] {
  type Found = { code: ArrivalCode; message: string; alternatives: string[] };
  const found = new Map<string, ArrivalFault>(), looked = new Map<string, Found[]>(), spots = new Map<object, number>(), heads = (part: string): boolean => part.startsWith('occ|') && !!project.occ.get(part.slice(4))?.fastener?.head, headed = ({ parts }: Body): boolean => parts.length === 1 && parts.some(heads), holds = ({ parts, screw }: Body): string => screw || parts.some(heads) ? parts.flatMap(part => part.startsWith('occ|') ? clampedBy(project, part.slice(4)) : []).join() : '', name = (parts: readonly string[]): string => { const all = [...new Set(parts.map(part => part.startsWith('occ|') ? occName(project, part.slice(4)) : part))]; return all.slice(0, 4).join(', ') + (all.length > 4 ? ` and ${all.length - 4} more` : ''); };
  const leaving = new Map<string, number[]>(), leaves = (before: BuildPage, page: BuildPage): number[] => into(leaving, `${before.id}>${page.id}`, () => { const on = new Uint8Array(guide.parts.length); markList(guide.lists[page.page.shows] ?? [], on); return readList(guide.lists[before.page.shows] ?? []).filter(at => !on[at]); });
  for (const sample of samples) {
    const open: BuildGuide = openBuild(guide, { sample } as Parameters<typeof openBuild>[1]), { pages } = open, seatOf = (part: string): { box: Box } | undefined => part.startsWith('occ|') ? sample.seat(part.slice(4)) : undefined, boxOf = (part: string, at: PartState): OrderingBox | null => { const seat = seatOf(part); return seat ? boxed(seat.box, at) : null; };
    pages.forEach((page, i) => {
      const faults: Found[] = [], before = pages[i - 1];
      if (page.moving.length > 1) {
        const { last, there } = open.lastShown(page), stood = (part: string): string | null => { const at = last.get(part), own = at === undefined ? undefined : pages[at]; return own ? `${at} ${upright(own.end(part))}` : null; };
        const look = [page.id, page.order.join(';'), ...page.moving.map(part => { const seat = seatOf(part); return `${part} ${seat ? into(spots, seat, () => spots.size) : ''} ${there.has(part)} ${stood(part)}`; })].join('|');
        faults.push(...into(looked, look, () => { const own: Found[] = [], note: Note = (code, message, alternatives) => { if (!own.some(fault => fault.code === code)) own.push({ code, message, alternatives }); }; arrivals(page, boxOf, headed, holds, name, note); units(page, stood, boxOf, name, note); return own; }));
      }
      if (before?.stage === page.stage) {
        const gone = leaves(before, page).flatMap(at => open.part(at) ?? []), own = gone.length ? new Set(page.shows) : null;
        if (own && before.shows.some(part => own.has(part))) {
          const left = gone.filter(part => !own.has(part)), back = new Set<string>();
          for (let k = i + 1; left.length > back.size && pages[k]?.stage === page.stage; k++) { const later = new Set(pages[k]?.shows); for (const part of left) if (later.has(part)) back.add(part); }
          if (back.size) faults.push({ code: 'PART_FLICKERS', message: `${name([...back])} leaves the picture on this page and is back later, although the scene goes on`, alternatives: ['show it here as well, or leave it out until it is needed'] });
        }
      }
      for (const { code, message, alternatives } of faults) { const key = `${code} ${page.id}`, fault = found.get(key); if (fault) fault.builds++; else found.set(key, { code, page: page.id, title: page.title, builds: 1, sample: sample.label, message, alternatives }); }
    });
  }
  return [...found.values()];
}
