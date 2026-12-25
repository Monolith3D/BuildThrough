import { bodiesOf, slotsOf, waitsOf, type BoxOf } from './arrivals.js';
import { SEATED, type BuildMove, type BuildPage, type PartState, type Quat, type Vec } from './guide.js';
import { ease, screwProgress, screwRunMs, screwTimeSplit, type ScrewThread } from './motion-progress.js';
import { magazineFeed, magazineQueuePose } from './magazine-motion.js';

export const REACHED = 0.999;
export interface Queue { group: number; offset: number; feed: (readonly [start: number, by: number, ms: number])[] }
export interface PartPlan {
  slot: number;
  start: number;
  ms: number;
  offset: number;
  begin: number;
  end: number;
  screw: boolean;
  thread?: ScrewThread | undefined;
  queue: Queue | null;
}
export interface PagePlan { span: number; parts: ReadonlyMap<string, PartPlan>; entrance: boolean }

const travel = (a: Vec, b: Vec): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const turns = (move: BuildMove): boolean => move.turn !== undefined;
export const runMs = ({ ms, from, to, how: { thread } }: BuildMove, further = 0): number => thread && from && to ? screwRunMs(ms, travel(from, to) + further, thread) : Math.max(1, ms);
const path = (move: BuildMove): unknown[] => [move.from, move.to, move.turn, move.about];
const goes = (move: BuildMove): boolean => move.turn ? !same(move.turn[0], move.turn[1]) || (move.turn[2] !== undefined && !same(move.turn[2], move.turn[0])) : !same(move.from, move.to);
export const matters = (move: BuildMove, all: readonly BuildMove[]): boolean => goes(move) || move.start > 0 || all.some(other => other !== move && turns(other) === turns(move) && !same(path(other), path(move)));

export function planPage(page: BuildPage, boxOf: BoxOf): PagePlan {
  const bodies = bodiesOf(page, boxOf), parts = new Map<string, PartPlan>(), goesFar = (part: string): boolean => travel(page.start(part).at, page.end(part).at) > 1e-3;
  const legsOf = (part: string): readonly BuildMove[] => { const moves = page.movesOf(part); return moves.filter(move => matters(move, moves)); }, stands = bodies.filter(body => !body.parts.some(part => legsOf(part).length)), slots = slotsOf(page, bodies.filter(body => !stands.includes(body))), waits = waitsOf(slots), startOf: number[] = [], goesOf: number[] = [];
  let from = 0, span = page.ms;
  for (const part of stands.flatMap(body => body.parts)) parts.set(part, { slot: 0, start: 0, ms: page.ms, offset: 0, begin: 0, end: page.ms, screw: false, queue: null });
  slots.forEach((slot, n) => {
    let next = from;
    startOf[n] = goesOf[n] = from;
    for (const body of slot) {
      const wait = waits.get(body) as NonNullable<ReturnType<typeof waits.get>>, behind = wait.stands[n] ?? 0;
      const rows = body.parts.map(part => {
        const moves = page.movesOf(part), own = moves.find(move => !turns(move)) ?? moves[0], start = own?.start ?? 0, ms = Math.max(own?.ms ?? page.ms, ...moves.filter(move => move.how.thread).map(move => runMs(move, behind))), legs = legsOf(part);
        return { part, moves, start, ms, lo: Math.min(start, ...legs.map(move => move.start)), hi: Math.max(start + ms, ...legs.map(move => move.start + runMs(move))) };
      }), lo = Math.min(...rows.map(row => row.lo)), offset = from - lo, driven = rows.filter(({ part, moves }) => !body.rides?.some(({ parts: own }) => own.includes(part)) && moves.some(({ how }) => how.screw)), thread = driven.flatMap(({ moves }) => moves.flatMap(({ how }) => how.thread ?? []))[0], turned = driven.filter(({ part }) => screwTimeSplit(travel(page.start(part).at, page.end(part).at) + behind, thread) !== null), longest = Math.max(0, ...turned.map(({ ms }) => ms));
      for (const row of rows) parts.set(row.part, {
        slot: n, start: row.start + offset, ms: Math.max(row.ms, longest), offset, begin: row.lo + offset, end: Math.max(row.hi, row.start + longest) + offset, screw: (turned.length > 0 || row.moves.some(({ how }) => how.screw)) && goesFar(row.part), thread,
        queue: wait.offset || slots.some(own => own.some(other => waits.get(other)?.offset && waits.get(other)?.behind.has(body))) ? { group: wait.group, offset: wait.offset, feed: wait.stands.slice(1).flatMap((stands, k) => { const by = (wait.stands[k] ?? 0) - stands, goes = goesOf[k] ?? 0; return by > 0 ? [[goes, by, (startOf[k + 1] ?? from) - goes] as const] : []; }) } : null,
      });
      next = Math.max(next, ...rows.map(row => row.hi + offset));
      const slides = rows.flatMap(row => row.moves.flatMap(move => turns(move) ? [] : move.start));
      if (slides.length) goesOf[n] = Math.max(goesOf[n] ?? 0, Math.min(...slides) + offset);
    }
    from = next;
  });
  span = Math.max(span, from);
  for (const { key, start, ms } of page.drawn) if (ms > 0) {
    parts.set(key, { slot: 0, start, ms, offset: 0, begin: start, end: start + ms, screw: false, queue: null });
    span = Math.max(span, start + ms);
  }
  return { span: Math.max(1, span), parts, entrance: page.first && !page.moving.length && !page.marks.some(mark => mark.faces.length) && page.shows.length > 0 };
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export function turnBetween(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = dot < 0 ? -1 : 1;
  dot *= sign;
  const angle = Math.acos(Math.min(1, dot)), sin = Math.sin(angle), flat = dot > 0.9995;
  const wa = flat ? 1 - t : Math.sin((1 - t) * angle) / sin, wb = (flat ? t : Math.sin(t * angle) / sin) * sign;
  const out = a.map((v, i) => v * wa + (b[i] ?? 0) * wb), length = Math.hypot(...out) || 1;
  return out.map(v => v / length) as Quat;
}

export function placeAt(page: BuildPage, part: string, ms: number): PartState {
  const state = { ...page.start(part) }, time = Math.max(0, ms);
  for (const move of page.movesOf(part)) {
    if (time < move.start) continue;
    let done = Math.max(0, Math.min(1, (time - Math.max(0, move.start)) / runMs(move)));
    if (move.turn) {
      const [from, to, mid] = move.turn;
      state.turn = !mid ? turnBetween(from, to, done) : done <= 0.5 ? turnBetween(from, mid, done * 2) : turnBetween(mid, to, (done - 0.5) * 2);
      state.about = move.about ?? SEATED.about;
    } else if (move.from && move.to) {
      const { from, to } = move;
      if (move.how.ease === 'smooth') done = ease(done); else if (move.how.ease === 'screw') done = screwProgress(done, travel(from, to), move.how.thread);
      state.at = [mix(from[0], to[0], done), mix(from[1], to[1], done), mix(from[2], to[2], done)];
    }
  }
  return state;
}

export function followsLegs(page: BuildPage, part: string): boolean {
  const moves = page.movesOf(part), legs = moves.filter(move => !turns(move));
  return legs.some(move => move.how.ease !== undefined) || (legs.length > 0 && moves.some(move => turns(move) && matters(move, moves))) || legs.length > 1 || legs.some(move => move.start !== 0 || Math.abs((move.ms || page.ms) - page.ms) > 1e-6);
}

export interface Course { p0: Vec; p1: Vec; far: number; plan: PartPlan; legs: boolean; turns: boolean; screw: boolean; thread: ScrewThread | undefined }
export function courseOf(page: BuildPage, part: string, plan: PartPlan): Course {
  const { at: p0, turn: lies } = page.start(part), p1 = page.end(part).at, far = travel(p0, p1), moves = page.movesOf(part);
  return { p0, p1, far, plan, legs: followsLegs(page, part), turns: lies !== null || moves.some(turns), screw: plan.screw && far > 1e-3, thread: plan.thread ?? moves.find(move => !turns(move) && move.how.thread)?.how.thread };
}

export function standsAt(page: BuildPage, part: string, { p0, p1, plan, legs, turns: turned, screw, thread }: Course, tt: number, together: number | null = null): PartState & { from: Vec; time: number; progress: number } {
  const time = Math.max(0, Math.min(1, (tt - plan.start) / Math.max(1, plan.ms))), state = legs || turned ? placeAt(page, part, tt - Math.max(0, plan.offset)) : SEATED, { queue } = plan;
  const first = legs && queue ? page.movesOf(part).find(move => move.from && move.to) : undefined, from = queue ? magazineQueuePose(p0, first?.to ?? p1, queue.offset, together === null ? magazineFeed(tt, queue.feed) : 0) : p0;
  const way = travel(legs ? p0 : from, p1), progress = together ?? (!screw ? ease(time) : way > 1e-9 ? screwProgress(time, way, thread) : 1);
  if (legs && queue?.offset) {
    const left = first ? 1 - Math.max(0, Math.min(1, (tt - plan.offset - first.start) / runMs(first))) : 0;
    return { at: state.at.map((v, i) => v + ((from[i] ?? 0) - p0[i as 0 | 1 | 2]) * left) as Vec, turn: turned ? state.turn : null, about: state.about, from, time, progress };
  }
  return { at: legs ? state.at : [mix(from[0], p1[0], progress), mix(from[1], p1[1], progress), mix(from[2], p1[2], progress)], turn: turned ? state.turn : null, about: state.about, from, time, progress };
}
