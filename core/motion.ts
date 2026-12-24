import { occurrenceSlotRepresentative } from './instance.js';
import { SEATED, type BuildMove, type BuildPage, type PartState, type Quat, type Vec } from './guide.js';
import { ease, screwProgress, screwRunMs, type ScrewThread } from './motion-progress.js';
import { magazineFeed, magazineQueuePlan, magazineQueuePose, safeMagazineStagger } from './magazine-motion.js';
import { playbackParticipantLeaders, playbackParticipantSlots, playbackSpatialOrder, type OrderingBox } from './playback-ordering.js';

export const REACHED = 0.999;
export type BoxOf = (part: string, at: PartState) => OrderingBox | null;
export interface Queue { group: string; ahead: number[]; ms: number; gap: number; offset: number }
export interface PartPlan {
  slot: number;
  start: number;
  ms: number;
  stagger: number;
  offset: number;
  begin: number;
  end: number;
  screw: boolean;
  queue: Queue | null;
}
export interface PagePlan { span: number; parts: ReadonlyMap<string, PartPlan>; entrance: boolean }

interface Beat { pool: string | null; part: string; start: number; ms: number; moves: BuildMove[]; groups: string[]; stagger: number; queue: boolean; gap: number }
interface Extent { lo: number; hi: number }

const travel = (a: Vec, b: Vec): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const turns = (move: BuildMove): boolean => move.turn !== undefined;
export const runMs = ({ ms, from, to, how: { thread } }: BuildMove, further = 0): number => thread && from && to ? screwRunMs(ms, travel(from, to) + further, thread) : Math.max(1, ms);
const path = (move: BuildMove): unknown[] => [move.from, move.to, move.turn, move.about];
const goes = (move: BuildMove): boolean => move.turn ? !same(move.turn[0], move.turn[1]) || (move.turn[2] !== undefined && !same(move.turn[2], move.turn[0])) : !same(move.from, move.to);
export const matters = (move: BuildMove, all: readonly BuildMove[]): boolean => goes(move) || move.start > 0 || all.some(other => other !== move && turns(other) === turns(move) && !same(path(other), path(move)));

function beatsOf(page: BuildPage): Beat[] {
  const beats = new Map<string, Beat>();
  const add = (pool: string | null, part: string, move: BuildMove): void => {
    const start = move.start || 0, ms = move.ms || 1, name = [pool ?? part, start, ms].join('|');
    let beat = beats.get(name);
    if (!beat) beats.set(name, beat = { pool, part, start, ms, moves: [], groups: [], stagger: 0, queue: false, gap: 0 });
    beat.moves.push(move);
    if (move.how.stagger !== undefined) beat.stagger = move.how.stagger;
    if (move.how.queue) beat.queue = true;
    if (move.how.gap !== undefined) beat.gap = move.how.gap;
  };
  for (const move of page.moves) {
    const pool = move.pool ? 'xf|' + move.pool : move.cart ? 'set|' + move.cart : null;
    if (pool) add(pool, move.parts[0] as string, move); else for (const part of move.parts) add(null, part, { ...move, parts: [part] });
  }
  for (const beat of beats.values()) if (beat.pool?.startsWith('xf|')) {
    const written = (page.page.moves ?? []).filter(({ pool, start, ms }) => 'xf|' + pool === beat.pool && (start || 0) === beat.start && (ms || 1) === beat.ms), carts = new Set(written.map(({ cart }) => cart));
    const riding = new Set(written.flatMap(({ slot, cart }) => slot && slot !== cart && carts.has(slot) ? [cart] : []));
    beat.groups = [...carts].filter((cart): cart is string => !!cart && !riding.has(cart));
  }
  return [...beats.values()].sort((a, b) => a.start - b.start || a.part.localeCompare(b.part));
}

function writtenOrder(beat: Beat, members: readonly string[]): string[] {
  const present = new Set(members), orders = new Map<string, { order: readonly string[]; named: number; first: number }>();
  for (const { how: { order }, parts } of beat.moves) {
    if (!order || !parts.some(part => present.has(part))) continue;
    const name = order.join();
    if (!orders.has(name)) orders.set(name, { order, named: order.filter(part => present.has(part)).length, first: orders.size });
  }
  return [...new Set([...orders.values()].sort((a, b) => b.named - a.named || a.first - b.first).flatMap(({ order }) => order))];
}

function slotOffsets(extents: ReadonlyMap<number, Extent>, count: number, { start, ms }: Beat, stagger: number): number[] {
  const of = (slot: number): Extent => extents.get(slot) ?? { lo: start, hi: start + ms }, past = (slot: number): boolean => of(slot).lo < start - 1e-9 || of(slot).hi > start + ms + 1e-9;
  const long = stagger > 0 && Array.from({ length: count }, (_, slot) => slot).some(past), offsets: number[] = [];
  for (let slot = 0; slot < count; slot++) {
    const before = offsets[slot - 1] ?? 0;
    offsets.push(!long ? slot * stagger : slot === 0 ? 0 : past(slot - 1) || past(slot) ? Math.max(before + stagger, before + of(slot - 1).hi - of(slot).lo) : before + stagger);
  }
  return offsets;
}

export function planPage(page: BuildPage, boxOf: BoxOf): PagePlan {
  const beats = beatsOf(page), moving = new Set(page.moving), slots = new Map<string, number>([...moving].map(part => [part, 0]));
  const own = new Map<string, Beat>(), staggerOf = (beat: Beat): number => safeMagazineStagger(beat.ms, beat.stagger, beat.queue || beat.gap > 0);
  const queues = new Map<string, { order: Map<number, { order: number; offset: number }>; gap: number }>(), queued = new Map<string, { gap: number; parts: Set<string> }>(), waitsIn = new Map<string, string>();
  for (const beat of beats) {
    const members = [...new Set(beat.moves.flatMap(move => move.parts))].filter(part => moving.has(part));
    for (const move of beat.moves) for (const part of move.parts) { const now = own.get(part); if (!now || (!turns(move) && !now.moves.some(m => !turns(m) && m.parts.includes(part)))) own.set(part, beat); }
    if (!members.length) continue;
    const groups = beat.pool?.startsWith('xf|') && beat.groups.length > 1 ? beat.groups : [], groupOf = new Map<string, string>();
    if (groups.length) for (const move of beat.moves) {
      const group = move.slot && beat.groups.includes(move.slot) ? move.slot : move.cart;
      if (group) for (const part of move.parts) if (!groupOf.has(part) || group !== move.cart) groupOf.set(part, group);
    }
    const waits = beat.queue || beat.gap > 0, participants = members.map(id => ({ id, representative: occurrenceSlotRepresentative(id), group: groupOf.get(id) ?? '' }));
    const placed = playbackSpatialOrder(playbackParticipantLeaders(participants).map(id => ({ id, b0: boxOf(id, page.start(id)), b1: boxOf(id, page.end(id)) })), waits);
    playbackParticipantSlots(participants, placed, { groups, participantOrder: writtenOrder(beat, members) }).slots.forEach((slot, part) => slots.set(part, slot));
    if (beat.pool && beat.gap > 0) queued.set(beat.pool, { gap: beat.gap, parts: new Set(members) });
    if (beat.pool && waits) for (const part of members) if (!waitsIn.has(part)) waitsIn.set(part, beat.pool);
  }
  const goesFar = (part: string): boolean => travel(page.start(part).at, page.end(part).at) > 1e-3;
  for (const [pool, { gap, parts }] of queued) {
    const rows = new Map<number, string[]>();
    for (const [part, slot] of slots) if (parts.has(part) && goesFar(part)) { const row = rows.get(slot); if (row) row.push(part); else rows.set(slot, [part]); }
    const ordered = [...rows].sort((a, b) => a[0] - b[0]);
    const line = magazineQueuePlan(ordered.map(([, row]) => {
      const { at } = page.start(row[0] as string), to = page.end(row[0] as string).at;
      return { travel: to.map((v, i) => v - (at[i] ?? 0)), boxes: row.flatMap(part => { const box = boxOf(part, page.start(part)); return box ? [box] : []; }) };
    }), gap);
    if (line) queues.set(pool, { gap, order: new Map(ordered.map(([slot], order) => [slot, { order, offset: line[order]?.offset ?? 0 }])) });
  }
  const extents = new Map<string, Extent>(), pools = new Map<Beat, { extents: Map<number, Extent>; count: number }>();
  const beatOf = (part: string): Beat => own.get(part) ?? { pool: null, part, start: 0, ms: page.ms, moves: [], groups: [], stagger: 0, queue: false, gap: 0 };
  const plain = new Map<string, Beat>(), timed = (part: string): Beat => own.get(part) ?? plain.get(part) ?? (plain.set(part, beatOf(part)), plain.get(part) as Beat);
  const queueOf = (part: string, slot: number): { group: string; ahead: number[]; gap: number; order: number; offset: number } | null => {
    const group = waitsIn.get(part) ?? '', queue = queues.get(group), wait = queue?.order.get(slot);
    return queue && wait && staggerOf(timed(part)) > 0 && goesFar(part) ? { group, ahead: [...queue.order.keys()].slice(0, wait.order), gap: queue.gap, ...wait } : null;
  };
  const runs = new Map([...slots].map(([part, slot]) => {
    const queue = queueOf(part, slot), behind = queue ? queue.offset - queue.order * queue.gap : 0;
    return [part, Math.max(timed(part).ms, ...page.movesOf(part).filter(move => move.how.thread).map(move => runMs(move, behind)))] as const;
  }));
  for (const [part, slot] of slots) {
    const beat = timed(part), moves = page.movesOf(part), extent = { lo: beat.start, hi: beat.start + (runs.get(part) ?? beat.ms) };
    for (const move of moves) if (matters(move, moves)) { extent.lo = Math.min(extent.lo, Math.max(0, move.start)); extent.hi = Math.max(extent.hi, Math.max(0, move.start) + runMs(move)); }
    extents.set(part, extent);
    const pool = pools.get(beat) ?? { extents: new Map<number, Extent>(), count: 0 }, at = pool.extents.get(slot);
    pool.extents.set(slot, at ? { lo: Math.min(at.lo, extent.lo), hi: Math.max(at.hi, extent.hi) } : extent);
    pool.count = Math.max(pool.count, slot + 1);
    pools.set(beat, pool);
  }
  const offsets = new Map([...pools].map(([beat, pool]) => [beat, slotOffsets(pool.extents, pool.count, beat, staggerOf(beat))]));
  const parts = new Map<string, PartPlan>();
  let span = page.ms;
  for (const [part, slot] of slots) {
    const beat = timed(part), extent = extents.get(part) as Extent, stagger = staggerOf(beat), offset = offsets.get(beat)?.[slot] ?? slot * stagger, start = beat.start + offset;
    const ms = runs.get(part) ?? beat.ms, queue = queueOf(part, slot);
    const plan: PartPlan = {
      slot, start, ms, stagger, offset, begin: Math.min(start, offset + extent.lo), end: Math.max(start + ms, offset + extent.hi),
      screw: page.movesOf(part).some(move => move.how.screw) && goesFar(part),
      queue: queue && { group: queue.group, ahead: queue.ahead.map(before => beat.start + (offsets.get(beat)?.[before] ?? before * stagger)), ms: beat.ms, gap: queue.gap, offset: queue.offset },
    };
    parts.set(part, plan);
    span = Math.max(span, plan.end);
  }
  for (const { key, start, ms } of page.drawn) if (ms > 0) {
    parts.set(key, { slot: 0, start, ms, stagger: 0, offset: 0, begin: start, end: start + ms, screw: false, queue: null });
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
  for (const move of [...page.movesOf(part)].sort((a, b) => a.start - b.start)) {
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
  return { p0, p1, far, plan, legs: followsLegs(page, part), turns: lies !== null || moves.some(turns), screw: plan.screw && far > 1e-3, thread: moves.find(move => !turns(move) && move.how.thread)?.how.thread };
}

export function standsAt(page: BuildPage, part: string, { p0, p1, plan, legs, turns: turned, screw, thread }: Course, tt: number, together: number | null = null): PartState & { from: Vec; time: number; progress: number } {
  const time = Math.max(0, Math.min(1, (tt - plan.start) / Math.max(1, plan.ms))), state = legs || turned ? placeAt(page, part, tt - Math.max(0, plan.offset)) : SEATED, { queue } = plan;
  const from = queue ? magazineQueuePose(p0, p1, queue.offset, together === null ? magazineFeed(tt, queue.ms, queue.ahead) * queue.gap : 0) as Vec : p0;
  const way = travel(legs ? p0 : from, p1), progress = together ?? (!screw ? ease(time) : way > 1e-9 ? screwProgress(time, way, thread) : 1);
  return { at: legs ? state.at : [mix(from[0], p1[0], progress), mix(from[1], p1[1], progress), mix(from[2], p1[2], progress)], turn: turned ? state.turn : null, about: state.about, from, time, progress };
}
