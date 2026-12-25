import { asOne, bodiesOf, bolted, boltsOf, fromAside, GAP_MM, goesAcross, holesOf, inTheWay, isMotor, isNeeded, linesOf, mustGoFirst, oneByOne, onOneLine, patternOrder, patternsOf, platesOf, standsClear, stillAt, touches, wayOf, type Body, type Hole } from '../../core/arrivals.ts';
import { SEATED, type BuildGuide, type BuildPage, type Guide, type PartState, type Vec } from '../../core/guide.ts';
import { markList, readList } from '../../core/guide-lists.ts';
import { beforePage } from '../../core/guide-past.ts';
import { qrotate } from '../../core/gizmo-views.ts';
import { courseOf, planPage, standsAt, type PagePlan, type PartPlan } from '../../core/motion.ts';
import { cornersOf, dot, middle, outlineAt, reach, touch, type Outline } from '../../core/outlines.ts';
import { copyOutline, openBuild } from './camera_check.ts';
import type { Problem } from './model.ts';
import { cadOf, outlineOf, type Project, type Sample } from './project.ts';
import { into, occName } from './util.ts';

export type ArrivalCode = 'GOES_IN_TOGETHER' | 'GOES_IN_TOO_EARLY' | 'WAITS_IN_THE_WAY' | 'COMES_FROM_ASIDE' | 'PATTERN_ORDER' | 'UNIT_APART' | 'PART_FLICKERS';
export interface ArrivalFault { code: ArrivalCode; page: string; title: string; builds: number; sample: string; message: string; alternatives: string[] }

const AT_ONCE = 2, APART_MM = 1, STEPS = 20;
const MARK = 'say on their move that they are screws (how.screw), then the engine takes them one hole after another, across';
const WAY = 'name them together, in one input of a join or without an order on the page: the engine loads them from the seat outwards, one hole after another, a pattern across';
const approvedOf = ({ page, order }: BuildPage): Set<string> => new Set(page.approved ? order.flat() : []);
const upright = (state: PartState): string => { const turned = state.turn && Math.abs(state.turn[3]) < 0.99999; return JSON.stringify([state.at.map(v => Math.round(v * 20) / 20 + 0), turned ? state.turn?.map(v => Math.round(v * 1e3) / 1e3 + 0) : null, turned ? state.about.map(v => Math.round(v * 20) / 20 + 0) : null]); };

const sizeOf = (box: Outline): string => [0, 1, 2].map(i => ((box[1][i] ?? 0) - (box[0][i] ?? 0)).toFixed(1)).sort().join();
type Note = (code: ArrivalCode, message: string, alternatives: string[]) => void;
interface Going { body: Body; from: number; begin: number; end: number; at: (ms: number) => Vec }

function arrivals(page: BuildPage, plan: PagePlan, boxOf: (part: string, at: PartState) => Outline | null, screwsOf: (page: BuildPage, parts: readonly string[], way: Vec | null) => readonly string[], cad: (parts: readonly string[], screw: boolean) => Pick<Body, 'holds' | 'needs' | 'stud'>, name: (parts: readonly string[]) => string, note: Note): void {
  const { went, units: whole, built } = beforePage(page), loose = ({ parts }: Body): boolean => parts.every(part => !went.has(part) && !whole.has(part)), said = approvedOf(page), marked = (part: string): boolean => page.movesOf(part).some(({ how }) => how.screw);
  const blocks = bodiesOf(page, boxOf).flatMap(({ parts, rides = [], units = [], arrives, nearer = false, listed, gap, aim = null }) => [parts.filter(part => !rides.includes(part)), ...rides.map(part => [part])].map(all => {
    const way = wayOf(page, all[0] ?? ''), screws = screwsOf(page, all, way), bolts = boltsOf(all.map((part): Body => { const seat = boxOf(part, page.end(part)), screw = screws.includes(part); return { parts: [part], arrives: arrives || nearer, screw, listed, gap, aim, way, units, seat, starts: boxOf(part, page.start(part)), ...cad([part], screw) }; }));
    return { bolts, turned: screws.some(marked), lone: bolts.filter(bolt => bolt.filter(({ screw }) => screw).length === 1).length };
  }));
  const driven = blocks.reduce((sum, { lone }) => sum + lone, 0) > 1;
  const going: Going[] = blocks.flatMap(({ bolts, turned }) => (turned || driven ? bolts : [bolts.flat()]).map(asOne)).flatMap(body => {
    const [first = ''] = body.parts, own = plan.parts.get(first), lines = linesOf(page, first);
    if (!own || !body.way || !body.seat || !body.arrives || body.parts.some(part => said.has(part))) return [];
    const course = courseOf(page, first, own), seat = page.end(first).at;
    return [{ body, from: own.begin, begin: lines.length > 1 ? own.offset + (lines.at(-1)?.start ?? 0) : own.begin, end: own.end, at: ms => { const { at } = standsAt(page, first, course, ms); return at.map((v, i) => v - (seat[i] ?? 0)) as Vec; } }];
  });
  for (const { body: { own = [] } } of going) for (const screw of own.filter(piece => piece.screw && loose(piece))) {
    const under = own.find(piece => !piece.screw && loose(piece) && onOneLine(piece, screw) && mustGoFirst(piece, screw));
    if (under && !under.parts.some(part => built.get(part)?.some(id => screw.parts.some(other => built.get(other)?.includes(id))))) note('GOES_IN_TOGETHER', `${name(under.parts)} goes in as one thing with ${name(screw.parts)}, which goes through it`, ['give each a move of its own, then they load one after the other']);
  }
  if (going.length < 2) return;
  const bodies = going.map(({ body }) => body), told: string[] = [], order = (): string => told[0] ??= `or give the page this order: ${oneByOne([...bodies].sort((a, b) => a.listed - b.listed)).map(({ parts }) => name(parts)).join(' | ')}`;
  const unmarked = ({ screw, parts }: Body): boolean => screw && !parts.some(marked), advice = (own: readonly Body[]): string => own.some(unmarked) ? MARK : WAY;
  const during = (a: Going, b: Going): boolean => Math.min(a.end, b.end) - Math.max(a.begin, b.begin) > 1, back = ({ body: { seat } }: Going, way: Vec): number => seat ? reach(seat, way)[0] : 0, front = ({ body: { seat } }: Going, way: Vec): number => seat ? reach(seat, way)[1] : 0;
  const before = (one: Going, other: Going, at: number, way: Vec | null | undefined): number => way ? back(one, way) + dot(one.at(at), way) - front(other, way) - dot(other.at(at), way) : 0;
  const moments = [...new Set(going.flatMap(({ from, begin, end }) => [from, ...[0, 0.25, 0.5, 0.75, 1].map(part => begin + (end - begin) * part)]))];
  going.forEach((a, i) => { for (const b of going.slice(i + 1)) {
    if (!a.body.seat || !b.body.seat) continue;
    const aside = !touch(a.body.seat, b.body.seat) ? null : fromAside(a.body, b.body) ? [a, b] : fromAside(b.body, a.body) ? [b, a] : null;
    if (aside) note('COMES_FROM_ASIDE', `${name(aside[1]?.body.parts ?? [])} comes from another side than ${name(aside[0]?.body.parts ?? [])}, which goes through it`, ['let it wait on the axis of its screw, in front of it']);
    const lined = onOneLine(a.body, b.body), inWay = inTheWay(a.body, b.body), clear = (one: Going, other: Going): boolean => (!lined || before(one, other, plan.span, one.body.way) >= GAP_MM) && moments.every(at => standsClear(before(one, other, at, one.body.way)));
    const beside = !touch(a.body.seat, b.body.seat) && sizeOf(a.body.seat) === sizeOf(b.body.seat) && (!inWay || clear(a, b) || clear(b, a));
    const [ahead, behind] = a.begin <= b.begin ? [a, b] : [b, a], together = during(a, b) && !beside, screw = isNeeded(a.body, b.body) ? b : isNeeded(b.body, a.body) ? a : null, holder = screw === a ? b : a;
    if (screw && screw.begin < holder.end - 1) note('GOES_IN_TOO_EARLY', `${name(screw.body.parts)} starts to go in before ${name(holder.body.parts)} is in place, which it goes into`, [advice([a.body, b.body]), order()]);
    else if (lined && together) { const [inner, outer] = mustGoFirst(b.body, a.body) ? [b, a] : [a, b]; note('GOES_IN_TOGETHER', `${name(outer.body.parts)} goes in while ${name(inner.body.parts)} on the same axis is still on its way`, [advice([a.body, b.body])]); }
    else if (inWay && together) note('GOES_IN_TOGETHER', `${name(behind.body.parts)} and ${name(ahead.body.parts)} go in at the same moment on the same way, one into the other`, [advice([a.body, b.body])]);
    else if (!during(a, b) && mustGoFirst(behind.body, ahead.body)) note('GOES_IN_TOO_EARLY', `${name(ahead.body.parts)} goes in before ${name(behind.body.parts)}, which ${lined ? 'sits under it on the same axis' : 'lies under it or lets it through'}`, [advice([a.body, b.body]), order()]);
    if (inWay && !during(a, b) && moments.some(at => at < ahead.end && ![ahead.body.way, ahead.body.aim, behind.body.aim].some(way => standsClear(before(ahead, behind, at, way))))) note('WAITS_IN_THE_WAY', `${name(behind.body.parts)} waits inside or beside ${name(ahead.body.parts)}, which goes in before it on the same way`, [advice([a.body, b.body])]);
  } });
  for (const { begin, body: { way } } of going) {
    const same = going.filter(own => own.begin <= begin + 1 && own.end > begin + 1 && way && own.body.way && dot(own.body.way, way) > 0.98).map(({ body }) => body);
    if (same.length > AT_ONCE) note('GOES_IN_TOGETHER', `${same.length} pieces go in at the same moment from the same side (${name(same.flatMap(({ parts }) => parts))}): two at most`, [advice(same)]);
  }
  const plates = platesOf(bodies), whenOf = new Map(going.map(own => [own.body, own])), begins = (body: Body): number => whenOf.get(body)?.begin ?? 0;
  const parted = (hole: Hole): Hole[] => {
    const own = [...hole.bodies].sort((a, b) => begins(a) - begins(b)), cuts = own.flatMap((body, i) => { const before = own[i - 1]; return before && bodies.some(other => !own.includes(other) && begins(other) > begins(before) && begins(other) < begins(body) && mustGoFirst(before, other) && mustGoFirst(other, body)) ? [i] : []; });
    return cuts.length ? [0, ...cuts].flatMap((from, k) => holesOf(own.slice(from, cuts[k]))) : [hole];
  };
  for (const pattern of patternsOf(holesOf(bodies.filter(body => !plates.has(body))).flatMap(parted), [...plates])) {
    if (pattern.length < 3 || !pattern.every(bolted)) continue;
    const holes = pattern.map(hole => { const own = hole.bodies.map(body => whenOf.get(body) as Going); return { hole, begin: Math.min(...own.map(({ begin }) => begin)), end: Math.max(...own.map(({ end }) => end)) }; }).sort((a, b) => a.begin - b.begin), names = (): string => name(pattern.flatMap(({ bodies }) => bodies.flatMap(({ parts }) => parts)));
    const line = patternOrder(pattern).row || (pattern.length === 3 && !isMotor(pattern)), open = Math.max(...holes.map(({ begin }) => holes.filter(own => own.begin <= begin + 1 && own.end > begin + 1).length));
    if (open > (line ? AT_ONCE : 1)) note('GOES_IN_TOGETHER', `the ${pattern.length} holes of one ${line ? 'row' : 'pattern'} are not finished one after another (${names()})`, [advice(pattern.flatMap(hole => hole.bodies)), order()]);
    else if (!line && !goesAcross(holes.map(({ hole }) => hole))) {
      const own = pattern.flatMap(hole => hole.bodies), named = page.order.flat();
      note('PATTERN_ORDER', `the ${pattern.length} holes of one pattern do not go across, opposite ones in pairs (${names()})`, [own.some(unmarked) || own.some(({ parts }) => parts.some(part => named.includes(part))) ? advice(own) : 'the CAD says one part holds them all, which their places alone do not tell', order()]);
    }
  }
}

function joinedApart(page: BuildPage, plan: PagePlan, stood: (part: string) => string | null, boxOf: (part: string, at: PartState) => Outline | null, screwsOf: (page: BuildPage, parts: readonly string[], way: Vec | null) => readonly string[], name: (parts: readonly string[]) => string, note: Note): void {
  const groups = new Map<string, string[]>(), { went, units } = beforePage(page), said = approvedOf(page);
  for (const part of page.moving) { const last = said.has(part) ? null : stood(part); if (last !== null && plan.parts.has(part)) into(groups, `${last}>${upright(page.end(part))}`, () => []).push(part); }
  for (const parts of groups.values()) {
    const tracks = new Map<string, string[]>();
    for (const part of parts) { const { begin, end, offset } = plan.parts.get(part) as PartPlan; into(tracks, JSON.stringify([page.start(part).at, begin, end, offset, page.movesOf(part).map(({ from, to, turn, about, start }) => [from, to, turn, about, start])]), () => []).push(part); }
    if (tracks.size < 2) continue;
    const ways = [...tracks.values()].map(own => { const [part] = own as [string], course = courseOf(page, part, plan.parts.get(part) as PartPlan), way = wayOf(page, part), screws = screwsOf(page, own, way); return { own: own.flatMap((one): Body[] => { const seat = boxOf(one, page.start(one)); return seat ? [{ parts: [one], arrives: true, screw: screws.includes(one), listed: 0, way, units: units.get(one) ?? [], seat, starts: null, gap: null }] : []; }), mid: boxOf(part, SEATED), at: Array.from({ length: STEPS + 1 }, (_, i) => standsAt(page, part, course, plan.span * i / STEPS)) }; }), bolts = boltsOf(ways.flatMap(({ own }) => own));
    for (const [i, a] of ways.entries()) for (const b of ways.slice(i + 1)) {
      const far = Math.max(...[a, b].flatMap(({ mid }) => mid ? cornersOf(mid).flatMap(corner => a.at.map((state, k) => { const [one, two] = [state, b.at[k] as PartState].map(at => middle(outlineAt([corner, corner], at))) as [Vec, Vec]; return Math.hypot(...one.map((v, i) => v - (two[i] ?? 0))); })) : [])), pair = far > APART_MM ? a.own.flatMap(one => { const other = b.own.find(own => [...one.parts, ...own.parts].some(part => went.has(part)) && !(one.screw && own.screw) && touches(one, own) && bolts.some(bolt => bolt.includes(one) && bolt.includes(own))); return other ? [[one, other]] : []; })[0] : undefined;
      if (pair) { note('UNIT_APART', `${pair.map(({ parts }) => name(parts)).join(' and ')} were joined on an earlier page and move ${far.toFixed(0)} mm apart here`, ['move them as one thing: one move, the same way']); return; }
    }
  }
}

export const arrivalProblems = (guide: Guide, project: Project, samples: readonly Sample[], joinOf: ReadonlyMap<string, string>): Problem[] =>
  arrivalFaults(guide, project, samples).map(({ code, page, title, builds, sample, message, alternatives }) => { const join = joinOf.get(page); return { code, ...(join ? { join } : {}), sample, subject: page, message: `${page} "${title}" in ${builds} of ${samples.length} builds: ${message}`, alternatives }; });

export function arrivalFaults(guide: Guide, project: Project, samples: readonly Sample[]): ArrivalFault[] {
  type Found = { code: ArrivalCode; message: string; alternatives: string[] };
  const found = new Map<string, ArrivalFault>(), looked = new Map<string, Found[]>(), spots = new Map<object, number>(), factOf = (part: string): { head: Vec | null } | null | undefined => part.startsWith('occ|') ? project.occ.get(part.slice(4))?.fastener : null, screwsOf = (page: BuildPage, parts: readonly string[], way: Vec | null): string[] => {
    const heads = parts.filter(part => { const head = factOf(part)?.head, { turn } = page.end(part); return !!head && (!way || dot(turn ? qrotate(turn, head) : head, way) < -0.9); });
    return heads.length ? heads : parts.filter(part => page.movesOf(part).some(({ how }) => how.screw) && (factOf(part) ?? cadOf(project, [part], false).stud !== true));
  }, name = (parts: readonly string[]): string => { const all = [...new Set(parts.map(part => part.startsWith('occ|') ? occName(project, part.slice(4)) : part))]; return all.slice(0, 4).join(', ') + (all.length > 4 ? ` and ${all.length - 4} more` : ''); };
  const leaving = new Map<string, number[]>(), leaves = (before: BuildPage, page: BuildPage): number[] => into(leaving, `${before.id}>${page.id}`, () => { const on = new Uint8Array(guide.parts.length); markList(guide.lists[page.page.shows] ?? [], on); return readList(guide.lists[before.page.shows] ?? []).filter(at => !on[at]); });
  for (const sample of samples) {
    const open: BuildGuide = openBuild(guide, { sample } as Parameters<typeof openBuild>[1]), { pages } = open, copies = new Map<string, Outline | null>();
    const outline = (part: string): Outline | null => { const seat = part.startsWith('occ|') ? sample.seat(part.slice(4)) : undefined; return seat ? outlineOf(seat) : part.startsWith('occ|') ? null : into(copies, part, () => copyOutline(open, part, outline)); };
    const boxOf = (part: string, state: PartState): Outline | null => { const box = outline(part); return box && outlineAt(box, state); };
    pages.forEach((page, i) => {
      const faults: Found[] = [], before = pages[i - 1];
      if (page.moving.length > 1) {
        const { last, there, went, units, built } = beforePage(page), stood = (part: string): string | null => { const at = last.get(part), own = at === undefined ? undefined : pages[at]; return own ? `${at} ${upright(own.end(part))}` : null; };
        const look = JSON.stringify([page.id, page.order, stillAt(page), page.moves.map(({ parts, from, to, turn, about, start, cart, how }) => [parts, from, to, turn, about, start, cart, how]), page.moving.map(part => { const box = outline(part); return [part, box ? into(spots, box, () => spots.size) : '', page.start(part), there.has(part), went.has(part), stood(part), units.get(part), built.get(part)]; })]);
        faults.push(...into(looked, look, () => { const own: Found[] = [], plan = planPage(page, boxOf), note: Note = (code, message, alternatives) => { if (!own.some(fault => fault.code === code)) own.push({ code, message, alternatives }); }; arrivals(page, plan, boxOf, screwsOf, (parts, screw) => cadOf(project, parts, screw), name, note); joinedApart(page, plan, stood, boxOf, screwsOf, name, note); return own; }));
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
