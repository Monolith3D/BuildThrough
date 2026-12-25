import { bodiesOf, fastened, fromAside, GAP_MM, goesAcross, goesFirst, holesOf, inTheWay, isNeeded, mustGoFirst, oneByOne, onOneLine, patternOrder, patternsOf, platesOf, standsClear, stillAt, type Body, type Hole } from '../../core/arrivals.ts';
import type { BuildGuide, BuildPage, Guide, PartState } from '../../core/guide.ts';
import { markList, readList } from '../../core/guide-lists.ts';
import { beforePage } from '../../core/guide-past.ts';
import { courseOf, planPage, standsAt, type PagePlan, type PartPlan } from '../../core/motion.ts';
import { outlineAt, reach, touch, type Outline } from '../../core/outlines.ts';
import { copyOutline, openBuild } from './camera_check.ts';
import type { Problem } from './model.ts';
import { clampedBy, neededBy, outlineOf, type Project, type Sample } from './project.ts';
import { into, occName } from './util.ts';

export type ArrivalCode = 'GOES_IN_TOGETHER' | 'GOES_IN_TOO_EARLY' | 'WAITS_IN_THE_WAY' | 'COMES_FROM_ASIDE' | 'PATTERN_ORDER' | 'UNIT_APART' | 'PART_FLICKERS';
export interface ArrivalFault { code: ArrivalCode; page: string; title: string; builds: number; sample: string; message: string; alternatives: string[] }

const AT_ONCE = 2, MOTORS_MM = [26, 31, 47.14], APART_MM = 1, STEPS = 20;
const WAY = 'name them together, in one input of a join or without an order on the page: the engine loads them from the seat outwards, one hole after another, a pattern across';
const approvedOf = ({ page, order }: BuildPage): Set<string> => new Set(page.approved ? order.flat() : []);
const upright = (state: PartState): string => { const turned = state.turn && Math.abs(state.turn[3]) < 0.99999; return JSON.stringify([state.at.map(v => Math.round(v * 20) / 20 + 0), turned ? state.turn?.map(v => Math.round(v * 1e3) / 1e3 + 0) : null, turned ? state.about.map(v => Math.round(v * 20) / 20 + 0) : null]); };

const motor = (pattern: readonly Hole[]): boolean => pattern.some((a, i) => pattern.some((b, k) => k > i && MOTORS_MM.some(mm => Math.abs(Math.hypot(...a.at.map((v, axis) => v - (b.at[axis] ?? 0))) - mm) < 0.5)));

const sizeOf = (box: Outline): string => [0, 1, 2].map(i => ((box[1][i] ?? 0) - (box[0][i] ?? 0)).toFixed(1)).sort().join();
const builtBefore = ({ guide, page }: BuildPage, a: string, b: string): boolean => { const at = guide.guide.pages.indexOf(page); return guide.guide.carts.some(cart => cart.at.some(([from, list]) => { if (from >= at) return false; const parts = guide.parts(list); return parts.includes(a) && parts.includes(b); })); };
type Note = (code: ArrivalCode, message: string, alternatives: string[]) => void;
interface Going { body: Body; begin: number; end: number; out: (ms: number) => number }

function arrivals(page: BuildPage, plan: PagePlan, boxOf: (part: string, at: PartState) => Outline | null, heads: (part: string) => boolean, holds: (body: Body) => Pick<Body, 'holds' | 'needs'>, name: (parts: readonly string[]) => string, note: Note): void {
  const said = approvedOf(page), going: Going[] = bodiesOf(page, boxOf).flatMap(body => {
    const [first] = body.parts, own = first === undefined ? undefined : plan.parts.get(first), { way } = body;
    if (!body.arrives || body.parts.some(part => said.has(part)) || !first || !own || !way || !body.seat) return [];
    const course = courseOf(page, first, own), seat = page.end(first).at;
    const screw = body.screw || (body.parts.length === 1 && body.parts.some(heads));
    return [{ body: { ...body, screw, ...(screw ? holds(body) : {}) }, begin: own.begin, end: own.end, out: ms => { const { at } = standsAt(page, first, course, ms); return way.reduce((sum, v, i) => sum + v * ((seat[i] ?? 0) - (at[i] ?? 0)), 0); } }];
  });
  const { went, units } = beforePage(page), loose = (part: string): boolean => !went.has(part) && !units.has(part), alone = (body: Body, part: string): Body => ({ ...body, parts: [part], screw: heads(part), seat: boxOf(part, page.end(part)), starts: boxOf(part, page.start(part)) });
  for (const { body } of going) for (const screw of body.parts.length > 1 ? body.parts.filter(part => loose(part) && heads(part)) : []) {
    const under = body.parts.find(part => part !== screw && loose(part) && !heads(part) && onOneLine(alone(body, part), alone(body, screw)) && goesFirst(alone(body, part), alone(body, screw)) === 'surely');
    if (under && !builtBefore(page, under, screw)) note('GOES_IN_TOGETHER', `${name([under])} goes in as one thing with ${name([screw])}, which goes through it`, ['give each a move of its own, then they load one after the other']);
  }
  if (going.length < 2) return;
  const bodies = going.map(({ body }) => body), told: string[] = [], order = (): string => told[0] ??= `or give the page this order: ${oneByOne([...bodies].sort((a, b) => a.listed - b.listed)).map(({ parts }) => name(parts)).join(' | ')}`;
  const during = (a: Going, b: Going): boolean => Math.min(a.end, b.end) - Math.max(a.begin, b.begin) > 1, back = ({ body: { seat, way } }: Going): number => seat && way ? reach(seat, way)[0] : 0, front = ({ body: { seat, way } }: Going): number => seat && way ? reach(seat, way)[1] : 0;
  const moments = [...new Set(going.flatMap(({ begin, end }) => [0, 0.25, 0.5, 0.75].map(part => begin + (end - begin) * part)))];
  going.forEach((a, i) => { for (const b of going.slice(i + 1)) {
    if (!a.body.seat || !b.body.seat) continue;
    const aside = !touch(a.body.seat, b.body.seat) ? null : fromAside(a.body, b.body) ? [a, b] : fromAside(b.body, a.body) ? [b, a] : null;
    if (aside) note('COMES_FROM_ASIDE', `${name(aside[1]?.body.parts ?? [])} comes from another side than ${name(aside[0]?.body.parts ?? [])}, which goes through it`, ['let it wait on the axis of its screw, in front of it']);
    const pair = !touch(a.body.seat, b.body.seat) && sizeOf(a.body.seat) === sizeOf(b.body.seat), lined = onOneLine(a.body, b.body), beside = pair && (!lined || Math.max(back(a) - front(b), back(b) - front(a)) >= GAP_MM);
    const [ahead, behind] = a.begin <= b.begin ? [a, b] : [b, a], together = during(a, b) && !beside, inWay = inTheWay(a.body, b.body), screw = isNeeded(a.body, b.body) ? b : isNeeded(b.body, a.body) ? a : null, holder = screw === a ? b : a;
    if (screw && screw.begin < holder.end - 1) note('GOES_IN_TOO_EARLY', `${name(screw.body.parts)} starts to go in before ${name(holder.body.parts)} is in place, which it goes into`, [WAY, order()]);
    else if (lined && together) { const [inner, outer] = goesFirst(b.body, a.body) === 'surely' ? [b, a] : [a, b]; note('GOES_IN_TOGETHER', `${name(outer.body.parts)} goes in while ${name(inner.body.parts)} on the same axis is still on its way`, [WAY]); }
    else if (inWay && together) note('GOES_IN_TOGETHER', `${name(behind.body.parts)} and ${name(ahead.body.parts)} go in at the same moment on the same way, one into the other`, [WAY]);
    else if (!during(a, b) && mustGoFirst(behind.body, ahead.body)) note('GOES_IN_TOO_EARLY', `${name(ahead.body.parts)} goes in before ${name(behind.body.parts)}, which ${lined ? 'sits under it on the same axis' : 'lies under it or lets it through'}`, [WAY, order()]);
    if (inWay && !during(a, b) && moments.some(at => at < ahead.end && !standsClear(back(ahead) - ahead.out(at) - (front(behind) - behind.out(at))))) note('WAITS_IN_THE_WAY', `${name(behind.body.parts)} waits inside or beside ${name(ahead.body.parts)}, which goes in before it on the same way`, [WAY]);
  } });
  for (const at of new Set(going.map(({ begin }) => begin))) {
    const now = going.filter(({ begin, end }) => begin <= at + 1 && end > at + 1);
    for (const one of now) {
      const same = now.filter(({ body }) => body.way && one.body.way && body.way.reduce((sum, v, i) => sum + v * (one.body.way?.[i] ?? 0), 0) > 0.98);
      if (same.length > AT_ONCE && same[0] === one) note('GOES_IN_TOGETHER', `${same.length} pieces go in at the same moment from the same side (${name(same.flatMap(({ body }) => body.parts))}): two at most`, [WAY]);
    }
  }
  const plates = platesOf(bodies), whenOf = new Map(going.map(own => [own.body, own])), begins = (body: Body): number => whenOf.get(body)?.begin ?? 0;
  const parted = (hole: Hole): Hole[] => {
    const own = [...hole.bodies].sort((a, b) => begins(a) - begins(b)), cuts = own.flatMap((body, i) => { const before = own[i - 1]; return before && bodies.some(other => !own.includes(other) && begins(other) > begins(before) && begins(other) < begins(body) && mustGoFirst(before, other) && mustGoFirst(other, body)) ? [i] : []; });
    return cuts.length ? [0, ...cuts].flatMap((from, k) => holesOf(own.slice(from, cuts[k]))) : [hole];
  };
  for (const pattern of patternsOf(holesOf(bodies.filter(body => !plates.has(body))).flatMap(parted))) {
    if (pattern.length < 3 || !fastened(pattern)) continue;
    const holes = pattern.map(hole => { const own = hole.bodies.map(body => whenOf.get(body) as Going); return { hole, begin: Math.min(...own.map(({ begin }) => begin)), end: Math.max(...own.map(({ end }) => end)) }; }).sort((a, b) => a.begin - b.begin), names = (): string => name(pattern.flatMap(({ bodies }) => bodies.flatMap(({ parts }) => parts)));
    const line = patternOrder(pattern).row || (pattern.length === 3 && !motor(pattern)), open = Math.max(...holes.map(({ begin }) => holes.filter(own => own.begin <= begin + 1 && own.end > begin + 1).length));
    if (open > (line ? AT_ONCE : 1)) note('GOES_IN_TOGETHER', `the ${pattern.length} holes of one ${line ? 'row' : 'pattern'} are not finished one after another (${names()})`, [WAY]);
    else if (!line && !goesAcross(holes.map(({ hole }) => hole))) {
      const named = page.order.flat(), parts = pattern.flatMap(({ bodies }) => bodies.flatMap(body => body.parts)), marked = pattern.every(({ bodies }) => bodies.some(body => body.parts.some(part => page.movesOf(part).some(({ how }) => how.screw))));
      note('PATTERN_ORDER', `the ${pattern.length} holes of one pattern do not go across, opposite ones in pairs (${names()})`, [!marked ? 'say on their move that they are screws (how.screw), then the engine takes them across' : parts.some(part => named.includes(part)) ? WAY : 'the CAD says one part holds them all, which their places alone do not tell', order()]);
    }
  }
}

function screwsAtOnce(page: BuildPage, plan: PagePlan, boxOf: (part: string, at: PartState) => Outline | null, heads: (part: string) => boolean, name: (parts: readonly string[]) => string, note: Note): void {
  if (page.moving.filter(heads).length <= AT_ONCE) return;
  const said = approvedOf(page), stands = stillAt(page), moments = new Map<number, Body[]>();
  for (const part of page.moving) {
    const own = plan.parts.get(part), to = page.end(part), from = page.start(part), go = to.at.map((v, i) => v - (from.at[i] ?? 0)), far = Math.hypot(...go);
    if (own && far > 1e-3 && !said.has(part) && stands.some(at => at.every((v, i) => Math.abs(v - (to.at[i] ?? 0)) < 0.01))) into(moments, own.begin, () => []).push({ parts: [part], arrives: true, screw: heads(part), listed: 0, way: go.map(v => v / far) as Body['way'], seat: boxOf(part, to), starts: null, gap: null });
  }
  for (const going of moments.values()) {
    const loose = going.filter(({ screw }) => screw).filter(screw => !going.some(part => !part.screw && part.seat && screw.seat && touch(part.seat, screw.seat) && !onOneLine(part, screw)));
    if (loose.length > AT_ONCE) note('GOES_IN_TOGETHER', `${loose.length} screws go in at the same moment, and nothing that moves with them holds them together (${name(loose.flatMap(({ parts }) => parts))})`, ['say on their move that they are screws (how.screw), then the engine drives them one hole after another']);
  }
}

function joinedApart(page: BuildPage, plan: PagePlan, stood: (part: string) => string | null, boxOf: (part: string, at: PartState) => Outline | null, heads: (part: string) => boolean, name: (parts: readonly string[]) => string, note: Note): void {
  const groups = new Map<string, string[]>(), { went } = beforePage(page), said = approvedOf(page), screw = (part: string): boolean => heads(part) || page.movesOf(part).some(({ how }) => how.screw);
  for (const part of page.moving) { const last = said.has(part) ? null : stood(part); if (last !== null && plan.parts.has(part)) into(groups, `${last}>${upright(page.end(part))}`, () => []).push(part); }
  for (const parts of groups.values()) {
    const tracks = new Map<string, string[]>();
    for (const part of parts) { const { begin, end, offset } = plan.parts.get(part) as PartPlan; into(tracks, JSON.stringify([page.start(part).at, begin, end, offset, page.movesOf(part).map(({ from, to, turn, start }) => [from, to, turn, start])]), () => []).push(part); }
    if (tracks.size < 2) continue;
    const ways = [...tracks.values()].map(own => { const [part] = own as [string], course = courseOf(page, part, plan.parts.get(part) as PartPlan); return { own: own.flatMap(one => { const box = boxOf(one, page.start(one)); return box ? [{ one, box }] : []; }), at: Array.from({ length: STEPS + 1 }, (_, i) => standsAt(page, part, course, plan.span * i / STEPS).at) }; });
    for (const [i, a] of ways.entries()) for (const b of ways.slice(i + 1)) {
      const far = Math.max(...a.at.map((at, k) => Math.hypot(...at.map((v, axis) => v - (b.at[k]?.[axis] ?? 0))))), pair = far > APART_MM ? a.own.flatMap(({ one, box }) => { const other = b.own.find(own => (went.has(one) || went.has(own.one)) && !(screw(one) && screw(own.one)) && touch(box, own.box)); return other ? [[one, other.one]] : []; })[0] : undefined;
      if (pair) { note('UNIT_APART', `${name(pair.slice(0, 1))} and ${name(pair.slice(1))} were joined on an earlier page and move ${far.toFixed(0)} mm apart here`, ['move them as one thing: one move, the same way']); return; }
    }
  }
}

export const arrivalProblems = (guide: Guide, project: Project, samples: readonly Sample[], joinOf: ReadonlyMap<string, string>): Problem[] =>
  arrivalFaults(guide, project, samples).map(({ code, page, title, builds, sample, message, alternatives }) => { const join = joinOf.get(page); return { code, ...(join ? { join } : {}), sample, subject: page, message: `${page} "${title}" in ${builds} of ${samples.length} builds: ${message}`, alternatives }; });

export function arrivalFaults(guide: Guide, project: Project, samples: readonly Sample[]): ArrivalFault[] {
  type Found = { code: ArrivalCode; message: string; alternatives: string[] };
  const found = new Map<string, ArrivalFault>(), looked = new Map<string, Found[]>(), spots = new Map<object, number>(), heads = (part: string): boolean => part.startsWith('occ|') && !!project.occ.get(part.slice(4))?.fastener?.head, holds = ({ parts }: Body): Pick<Body, 'holds' | 'needs'> => { const [holds, needs] = [clampedBy, neededBy].map(by => parts.flatMap(part => part.startsWith('occ|') ? by(project, part.slice(4)).map(id => `occ|${id}`) : [])) as [string[], string[]]; return { holds, needs }; }, name = (parts: readonly string[]): string => { const all = [...new Set(parts.map(part => part.startsWith('occ|') ? occName(project, part.slice(4)) : part))]; return all.slice(0, 4).join(', ') + (all.length > 4 ? ` and ${all.length - 4} more` : ''); };
  const leaving = new Map<string, number[]>(), leaves = (before: BuildPage, page: BuildPage): number[] => into(leaving, `${before.id}>${page.id}`, () => { const on = new Uint8Array(guide.parts.length); markList(guide.lists[page.page.shows] ?? [], on); return readList(guide.lists[before.page.shows] ?? []).filter(at => !on[at]); });
  for (const sample of samples) {
    const open: BuildGuide = openBuild(guide, { sample } as Parameters<typeof openBuild>[1]), { pages } = open, copies = new Map<string, Outline | null>();
    const outline = (part: string): Outline | null => { const seat = part.startsWith('occ|') ? sample.seat(part.slice(4)) : undefined; return seat ? outlineOf(seat) : part.startsWith('occ|') ? null : into(copies, part, () => copyOutline(open, part, outline)); };
    const boxOf = (part: string, state: PartState): Outline | null => { const box = outline(part); return box && outlineAt(box, state); };
    pages.forEach((page, i) => {
      const faults: Found[] = [], before = pages[i - 1];
      if (page.moving.length > 1) {
        const { last, there, went, units } = beforePage(page), stood = (part: string): string | null => { const at = last.get(part), own = at === undefined ? undefined : pages[at]; return own ? `${at} ${upright(own.end(part))}` : null; };
        const look = JSON.stringify([page.id, page.order, stillAt(page), page.moves.map(({ parts, from, to, turn, about, start, cart, how }) => [parts, from, to, turn, about, start, cart, how]), page.moving.map(part => { const box = outline(part); return [part, box ? into(spots, box, () => spots.size) : '', page.start(part), there.has(part), went.has(part), stood(part), units.get(part)]; })]);
        faults.push(...into(looked, look, () => { const own: Found[] = [], plan = planPage(page, boxOf), note: Note = (code, message, alternatives) => { if (!own.some(fault => fault.code === code)) own.push({ code, message, alternatives }); }; arrivals(page, plan, boxOf, heads, holds, name, note); screwsAtOnce(page, plan, boxOf, heads, name, note); joinedApart(page, plan, stood, boxOf, heads, name, note); return own; }));
      }
      if (before?.stage === page.stage && !page.page.approved) {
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
