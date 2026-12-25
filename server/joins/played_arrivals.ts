import { asOne, AT_ONCE, bodiesOf, bolted, boltsOf, fromAside, GAP_MM, goesAcross, holesOf, inTheWay, isMotor, isNeeded, layersOf, linesOf, mustGoFirst, oneByOne, oneScrewPerHole, onOneLine, patternOrder, patternsOf, platesOf, standsClear, stillAt, touches, wayOf, type Body, type BoxOf, type CadOf, type Hole } from '../../core/arrivals.ts';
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

const APART_MM = 1, STEPS = 20;
const MARK = 'say on their move that they are screws (how.screw), then the engine takes them one hole after another, across';
const WAY = 'name them together, in one input or batch of a join or without an order on the page: the engine loads them from the seat outwards, one hole after another, a pattern across';
const approvedOf = ({ page, order }: BuildPage): Set<string> => new Set(page.approved ? order.flat() : []);
const homeward = (page: BuildPage, part: string): Vec | null => { const way = wayOf(page, part), stands = stillAt(page), [from, to] = [page.start(part), page.end(part)].map(({ at }) => Math.min(...stands.map(still => Math.hypot(...still.map((v, i) => v - (at[i] ?? 0)))))) as [number, number]; return way && from < to - 1e-3 ? way.map(v => -v) as Vec : way; };
const standing = (page: BuildPage, boxOf: BoxOf): Body[] => { const goes = new Set(page.moving); return page.shows.flatMap(part => { const seat = goes.has(part) ? null : boxOf(part, page.end(part)); return seat ? [{ parts: [part], arrives: false, screw: false, listed: 0, way: null, seat, starts: null, gap: null }] : []; }); };
const upright = (state: PartState): string => { const turned = state.turn && Math.abs(state.turn[3]) < 0.99999; return JSON.stringify([state.at.map(v => Math.round(v * 20) / 20 + 0), turned ? state.turn?.map(v => Math.round(v * 1e3) / 1e3 + 0) : null, turned ? state.about.map(v => Math.round(v * 20) / 20 + 0) : null]); };

const sizeOf = (box: Outline): string => [0, 1, 2].map(i => ((box[1][i] ?? 0) - (box[0][i] ?? 0)).toFixed(1)).sort().join();
type Note = (code: ArrivalCode, message: string, alternatives: string[]) => void;
interface Going { body: Body; from: number; begin: number; end: number; at: (ms: number) => Vec }

type Again = (still: readonly Body[]) => Parameters<Note>[];
function arrivals(page: BuildPage, plan: PagePlan, boxOf: BoxOf, cad: CadOf, name: (parts: readonly string[]) => string, note: Note): Again | null {
  const { went, units: whole, built } = beforePage(page), loose = ({ parts }: Body): boolean => parts.every(part => !went.has(part) && !whole.has(part)), said = approvedOf(page), marked = (part: string): boolean => page.movesOf(part).some(({ how }) => how.screw), goes = (part: string): Vec => page.end(part).at.map((v, i) => v - (page.start(part).at[i] ?? 0)) as Vec;
  const known = bodiesOf(page, boxOf, cad), pieces = known.flatMap(({ own = [], rides = [] }) => [...own, ...rides]);
  const carried = (pieces.some(({ screw, parts }) => screw && !parts.some(marked)) ? bodiesOf(page, boxOf) : []).flatMap(({ parts, arrives, nearer = false }): Body[] => { const own = pieces.filter(({ parts: [part = ''] }) => parts.includes(part)); return own.some(({ screw }) => screw) && known.filter(body => body.own?.some(piece => own.includes(piece))).length > 1 && !parts.some(marked) && boltsOf(own).length < 2 && parts.every(part => Math.hypot(...goes(part).map((v, i) => v - (goes(parts[0] ?? '')[i] ?? 0))) < Math.max(1, Math.hypot(...goes(part)) / 5)) ? [{ ...asOne(own), arrives, nearer }] : []; });
  const bodies = [...carried, ...known.flatMap(({ rides = [], own = [], arrives, nearer = false }): Body[] => { const left = own.filter(piece => !carried.some(({ own: taken }) => taken?.includes(piece))); return left.length ? [{ ...asOne(left), arrives, nearer, rides }, ...rides] : []; })];
  const going: Going[] = bodies.flatMap(body => {
    const [first = ''] = body.parts, plans = body.parts.flatMap(part => plan.parts.get(part) ?? []), own = plan.parts.get(first), lines = linesOf(page, first);
    if (!own || !body.way || !body.seat || !(body.arrives || body.nearer) || body.parts.some(part => said.has(part))) return [];
    const course = courseOf(page, first, own), seat = page.end(first).at, begin = Math.min(...plans.map(({ begin: at }) => at));
    return [{ body, from: begin, begin: lines.length > 1 ? own.offset + (lines.at(-1)?.start ?? 0) : begin, end: Math.max(...plans.map(({ end }) => end)), at: ms => { const { at } = standsAt(page, first, course, ms); return at.map((v, i) => v - (seat[i] ?? 0)) as Vec; } }];
  });
  for (const { body: { own = [] } } of going) for (const screw of own.filter(piece => piece.screw && loose(piece))) {
    const under = own.find(piece => !piece.screw && loose(piece) && mustGoFirst(piece, screw));
    if (under && !under.parts.some(part => built.get(part)?.some(id => screw.parts.some(other => built.get(other)?.includes(id))))) note('GOES_IN_TOGETHER', `${name(under.parts)} goes in as one thing with ${name(screw.parts)}, which goes through it`, ['give each a move of its own, then they load one after the other']);
  }
  if (going.length < 2) return null;
  const all = going.map(({ body }) => body), told: string[] = [], order = (): string => told[0] ??= `or give the page this order: ${oneByOne([...all].sort((a, b) => a.listed - b.listed)).map(({ parts }) => name(parts)).join(' | ')}`;
  const unmarked = ({ screw, parts }: Body): boolean => screw && !parts.some(marked), advice = (own: readonly Body[]): string => own.some(unmarked) ? MARK : WAY;
  const during = (a: Going, b: Going): boolean => Math.min(a.end, b.end) - Math.max(a.begin, b.begin) > 1;
  const clearance = (one: Going, other: Going, way: Vec | null | undefined): ((at: number) => number) => {
    const gap = way ? Math.min(...(one.body.own ?? [one.body]).flatMap(p => (other.body.own ?? [other.body]).flatMap(q => inTheWay(p, q) ? [reach(p.seat as Outline, way)[0] - reach(q.seat as Outline, way)[1]] : []))) : 0;
    return at => way ? gap + dot(one.at(at), way) - dot(other.at(at), way) : 0;
  };
  const moments = [...new Set(going.flatMap(({ from, begin, end }) => [from, ...[0, 0.25, 0.5, 0.75, 1].map(part => begin + (end - begin) * part)]))];
  going.forEach((a, i) => { for (const b of going.slice(i + 1)) {
    if (!a.body.seat || !b.body.seat) continue;
    const aside = !touch(a.body.seat, b.body.seat) ? null : fromAside(a.body, b.body) ? [a, b] : fromAside(b.body, a.body) ? [b, a] : null;
    if (aside) note('COMES_FROM_ASIDE', `${name(aside[1]?.body.parts ?? [])} comes from another side than ${name(aside[0]?.body.parts ?? [])}, which goes through it`, ['let it wait on the axis of its screw, in front of it']);
    const lined = onOneLine(a.body, b.body), inWay = inTheWay(a.body, b.body), clear = (one: Going, other: Going): boolean => { const off = clearance(one, other, one.body.way); return (!lined || off(plan.span) >= GAP_MM) && moments.every(at => standsClear(off(at))); };
    const beside = !touch(a.body.seat, b.body.seat) && sizeOf(a.body.seat) === sizeOf(b.body.seat) && (!inWay || clear(a, b) || clear(b, a));
    const [ahead, behind] = a.begin <= b.begin ? [a, b] : [b, a], together = during(a, b) && !beside, screw = isNeeded(a.body, b.body) ? b : isNeeded(b.body, a.body) ? a : null, holder = screw === a ? b : a;
    if (screw && screw.begin < holder.end - 1) note('GOES_IN_TOO_EARLY', `${name(screw.body.parts)} starts to go in before ${name(holder.body.parts)} is in place, which it goes into`, [advice([a.body, b.body]), order()]);
    else if (lined && together) { const [inner, outer] = mustGoFirst(b.body, a.body) ? [b, a] : [a, b]; note('GOES_IN_TOGETHER', `${name(outer.body.parts)} goes in while ${name(inner.body.parts)} on the same axis is still on its way`, [advice([a.body, b.body])]); }
    else if (inWay && together) note('GOES_IN_TOGETHER', `${name(behind.body.parts)} and ${name(ahead.body.parts)} go in at the same moment on the same way, one into the other`, [advice([a.body, b.body])]);
    else if (!during(a, b) && mustGoFirst(behind.body, ahead.body)) note('GOES_IN_TOO_EARLY', `${name(ahead.body.parts)} goes in before ${name(behind.body.parts)}, which ${lined ? 'sits under it on the same axis' : 'lies under it or lets it through'}`, [advice([a.body, b.body]), order()]);
    const offs = inWay && !during(a, b) && !ahead.body.rides?.includes(behind.body) ? [ahead.body.way, ahead.body.aim, behind.body.aim].map(way => clearance(ahead, behind, way)) : [];
    if (offs.length && moments.some(at => at < ahead.end && !offs.some(off => standsClear(off(at))))) note('WAITS_IN_THE_WAY', `${name(behind.body.parts)} waits inside or beside ${name(ahead.body.parts)}, which goes in before it on the same way`, [advice([a.body, b.body])]);
  } });
  for (const { begin, body: { way } } of going) {
    const same = going.filter(own => own.begin <= begin + 1 && own.end > begin + 1 && way && own.body.way && dot(own.body.way, way) > 0.98).map(({ body }) => body);
    if (same.length > AT_ONCE) note('GOES_IN_TOGETHER', `${same.length} pieces go in at the same moment from the same side (${name(same.flatMap(({ parts }) => parts))}): two at most`, [advice(same)]);
  }
  const plates = platesOf(all), whenOf = new Map(going.map(own => [own.body, own])), driven = new Set(bodies.flatMap(({ way, rides = [] }) => rides.filter(ride => !way || !ride.way || dot(way, ride.way) < 0.98)));
  const timed = (pattern: readonly Hole[]): { hole: Hole; begin: number; end: number }[] => pattern.map(hole => { const own = hole.bodies.map(body => whenOf.get(body) as Going); return { hole, begin: Math.min(...own.map(({ begin }) => begin)), end: Math.max(...own.map(({ end }) => end)) }; }).sort((a, b) => a.begin - b.begin);
  const lines = holesOf(all.filter(body => !plates.has(body) && !driven.has(body)));
  const wrongWith: Again = still => { const slabs = [...plates, ...lines.flatMap(hole => still.map(body => ({ ...body, way: hole.bodies[0]?.way ?? null })).filter(slab => layersOf(hole, [slab]).length > 1))], layers = lines.flatMap(hole => layersOf(hole, slabs)), patterns = patternsOf(layers, slabs); return patterns.flatMap((pattern): Parameters<Note>[] => {
    if (pattern.length < 3 || !pattern.every(bolted)) return [];
    const holes = timed(pattern), own = pattern.flatMap(hole => hole.bodies), named = page.order.flat(), names = name(own.flatMap(({ parts }) => parts));
    const inWider = (): boolean => !isMotor(pattern) && patternsOf(layers, slabs, false).some(wider => pattern.length < wider.length && pattern.every(hole => wider.includes(hole)) && patterns.every(own => own.length === pattern.length || !own.some(hole => wider.includes(hole))) && !pattern[0]?.holds.some(part => pattern.every(({ holds }) => holds.includes(part)) && !wider.every(({ holds }) => holds.includes(part))) && goesAcross(timed(wider).map(({ hole }) => hole)));
    const line = patternOrder(pattern).row || (pattern.length === 3 && !isMotor(pattern)), open = Math.max(...holes.map(({ begin }) => holes.filter(other => other.begin <= begin + 1 && other.end > begin + 1).length));
    if (open > (line ? AT_ONCE : 1)) return [['GOES_IN_TOGETHER', `the ${pattern.length} holes of one ${line ? 'row' : 'pattern'} are not finished one after another (${names})`, [advice(own), order()]]];
    return line || goesAcross(holes.map(({ hole }) => hole)) || inWider() ? [] : [['PATTERN_ORDER', `the ${pattern.length} holes of one pattern do not go across, opposite ones in pairs (${names})`, [own.some(unmarked) || own.some(({ parts }) => parts.some(part => named.includes(part))) ? advice(own) : 'the CAD says one part holds them all, which their places alone do not tell', order()]]];
  }); };
  return wrongWith([]).length ? wrongWith : null;
}

function joinedApart(page: BuildPage, plan: PagePlan, stood: (part: string) => string | null, boxOf: BoxOf, cad: CadOf, name: (parts: readonly string[]) => string, note: Note): void {
  const groups = new Map<string, string[]>(), { went, units } = beforePage(page), said = approvedOf(page);
  for (const part of page.moving) { const last = said.has(part) ? null : stood(part); if (last !== null && plan.parts.has(part)) into(groups, `${last}>${upright(page.end(part))}`, () => []).push(part); }
  for (const parts of groups.values()) {
    const tracks = new Map<string, string[]>();
    for (const part of parts) { const { begin, end, offset } = plan.parts.get(part) as PartPlan; into(tracks, JSON.stringify([page.start(part).at, begin, end, offset, page.movesOf(part).map(({ from, to, turn, about, start }) => [from, to, turn, about, start])]), () => []).push(part); }
    if (tracks.size < 2) continue;
    const ways = [...tracks.values()].map(own => { const [part] = own as [string], course = courseOf(page, part, plan.parts.get(part) as PartPlan), way = homeward(page, part); return { own: own.flatMap((one): Body[] => { const seat = boxOf(one, page.start(one)); return seat ? [{ parts: [one], arrives: true, screw: cad(one).screw, listed: 0, way, units: units.get(one) ?? [], seat, starts: null, gap: null }] : []; }), mid: boxOf(part, SEATED), at: Array.from({ length: STEPS + 1 }, (_, i) => standsAt(page, part, course, plan.span * i / STEPS)) }; }), all = ways.flatMap(({ own }) => own);
    oneScrewPerHole(all);
    const bolts = boltsOf(all);
    for (const [i, a] of ways.entries()) for (const b of ways.slice(i + 1)) {
      const far = Math.max(...[a, b].flatMap(({ mid }) => mid ? cornersOf(mid).flatMap(corner => a.at.map((state, k) => { const [one, two] = [state, b.at[k] as PartState].map(at => middle(outlineAt([corner, corner], at))) as [Vec, Vec]; return Math.hypot(...one.map((v, i) => v - (two[i] ?? 0))); })) : [])), pair = far > APART_MM ? a.own.flatMap(one => { const other = b.own.find(own => [...one.parts, ...own.parts].some(part => went.has(part)) && touches(one, own) && bolts.some(bolt => bolt.includes(one) && bolt.includes(own))); return other ? [[one, other]] : []; })[0] : undefined;
      if (pair) { note('UNIT_APART', `${pair.map(({ parts }) => name(parts)).join(' and ')} were joined on an earlier page and move ${far.toFixed(0)} mm apart here`, ['move them as one thing: one move, the same way']); return; }
    }
  }
}

export const arrivalProblems = (guide: Guide, project: Project, samples: readonly Sample[], joinOf: ReadonlyMap<string, string>): Problem[] =>
  arrivalFaults(guide, project, samples).map(({ code, page, title, builds, sample, message, alternatives }) => { const join = joinOf.get(page); return { code, ...(join ? { join } : {}), sample, subject: page, message: `${page} "${title}" in ${builds} of ${samples.length} builds: ${message}`, alternatives }; });

export function arrivalFaults(guide: Guide, project: Project, samples: readonly Sample[]): ArrivalFault[] {
  type Found = { code: ArrivalCode; message: string; alternatives: string[] };
  const found = new Map<string, ArrivalFault>(), looked = new Map<string, { own: Found[]; again: Again | null }>(), noting = (own: Found[]): Note => (code, message, alternatives) => { if (!own.some(fault => fault.code === code)) own.push({ code, message, alternatives }); }, spots = new Map<object, number>(), cadOn = (page: BuildPage): CadOf => part => {
    const fact = part.startsWith('occ|') ? project.occ.get(part.slice(4))?.fastener : null, way = homeward(page, part), { turn } = page.end(part), said = page.movesOf(part).some(({ how }) => how.screw);
    const screw = said || (!!fact?.head && (!way || dot(turn ? qrotate(turn, fact.head) : fact.head, way) < -0.9));
    return { screw, ...cadOf(project, [part], screw) };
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
        const { own, again } = into(looked, look, () => { const all: Found[] = [], plan = planPage(page, boxOf), more = arrivals(page, plan, boxOf, cadOn(page), name, noting(all)); joinedApart(page, plan, stood, boxOf, cadOn(page), name, noting(all)); return { own: all, again: more }; });
        faults.push(...own);
        if (again) for (const wrong of again(standing(page, boxOf))) noting(faults)(...wrong);
      }
      if (before?.stage === page.stage && !page.page.approved) {
        const gone = leaves(before, page).flatMap(at => open.part(at) ?? []), own = gone.length ? new Set(page.shows) : null;
        if (own && 2 * before.shows.filter(part => own.has(part)).length > own.size) {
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
