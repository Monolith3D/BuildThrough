import { must } from './checked.js';
import type { BuildPage, PartState, Quat, Vec } from './guide.js';
import { occurrenceSlotRepresentative } from './instance.js';
import type { OrderingBox } from './playback-ordering.js';

export const GAP_MM = 12;
export const standsClear = (mm: number): boolean => mm > 1.95;
const LINE_MM = 1, TOUCH_MM = 0.6, SLIP_MM = 5, COVER_MM = 0.3, ALONG = 0.98, PLANE_MM = 6, ROUND = 0.06, NEIGHBOUR = 2.5;

export type BoxOf = (part: string, at: PartState) => OrderingBox | null;
type Point = readonly [number, number];
export interface Body {
  parts: string[];
  arrives: boolean;
  screw: boolean;
  listed: number;
  way: Vec | null;
  seat: OrderingBox | null;
  starts: OrderingBox | null;
  gap: number | null;
  holds?: string;
}

const AXES = [0, 1, 2] as const;
const dot = (a: readonly number[], b: readonly number[]): number => AXES.reduce<number>((sum, i) => sum + (a[i] ?? 0) * (b[i] ?? 0), 0);
const swings = (turn: readonly (Quat | null)[] | undefined): boolean => !!turn && turn.some(at => JSON.stringify(at) !== JSON.stringify(turn[0]));
const middle = (box: OrderingBox): Vec => AXES.map(i => ((box[0][i] ?? 0) + (box[1][i] ?? 0)) / 2) as Vec;
const joined = (a: OrderingBox | null, b: OrderingBox | null): OrderingBox | null => a && b ? [AXES.map(i => Math.min(a[0][i] ?? 0, b[0][i] ?? 0)), AXES.map(i => Math.max(a[1][i] ?? 0, b[1][i] ?? 0))] : a ?? b;
const touch = (a: OrderingBox, b: OrderingBox): boolean => AXES.every(i => (a[0][i] ?? 0) <= (b[1][i] ?? 0) + TOUCH_MM && (b[0][i] ?? 0) <= (a[1][i] ?? 0) + TOUCH_MM);
const across = (way: Vec): number[] => { const along = way.findIndex(v => Math.abs(v) > ALONG); return AXES.filter(i => i !== along); };
export const reach = (box: OrderingBox, way: Vec): [back: number, front: number] => ([0, 1] as const).map(end => AXES.reduce<number>((sum, i) => sum + way[i] * (box[way[i] >= 0 ? end : end ? 0 : 1][i] ?? 0), 0)) as [number, number];
const isRound = (box: OrderingBox, way: Vec): boolean => { const [x = 0, y = 0, more] = across(way).map(i => (box[1][i] ?? 0) - (box[0][i] ?? 0)); return more === undefined && Math.abs(x - y) < ROUND * Math.max(x, y); };
const offLine = (a: OrderingBox, b: OrderingBox, way: Vec): number => { const from = middle(a), off = middle(b).map((v, i) => v - (from[i] ?? 0)), along = dot(off, way); return Math.hypot(...off.map((v, i) => v - along * (way[i] ?? 0))); };
const sameWay = (a: Body, b: Body): a is Body & { way: Vec } => !!a.way && !!b.way && dot(a.way, b.way) > ALONG;
const nested = (a: OrderingBox, b: OrderingBox, way: Vec): boolean => { const [one, two] = [reach(a, way), reach(b, way)]; return Math.min(one[1], two[1]) - Math.max(one[0], two[0]) > Math.min(one[1] - one[0], two[1] - two[0]) / 2; };
export function goesFirst(a: Body, b: Body): 'surely' | 'likely' | null {
  if (!sameWay(a, b) || !a.seat || !b.seat) return null;
  const [back, front] = reach(a.seat, a.way), [topOfB, tipOfB] = reach(b.seat, a.way), deeper = back - topOfB, through = tipOfB > front + TOUCH_MM;
  if (back > tipOfB - TOUCH_MM) return 'surely';
  if (topOfB > front - TOUCH_MM || deeper < -TOUCH_MM || (deeper <= TOUCH_MM && !through) || (a.screw && !through)) return null;
  return b.screw && through ? 'surely' : 'likely';
}
export const onOneLine = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && isRound(a.seat, a.way) && isRound(b.seat, a.way) && offLine(a.seat, b.seat, a.way) < LINE_MM;
export const fromAside = (screw: Body, flat: Body): boolean => {
  const { way, seat } = screw, { seat: own } = flat;
  if (!screw.screw || flat.screw || !way || !flat.way || !seat || !own || Math.abs(dot(way, flat.way)) > ALONG || !isRound(own, way) || offLine(seat, own, way) > LINE_MM) return false;
  const [back, front] = reach(own, way);
  return front - back < Math.max(...across(way).map(i => (own[1][i] ?? 0) - (own[0][i] ?? 0))) / 2;
};
export const inTheWay = (a: Body, b: Body): boolean => { const { seat: one } = a, { seat: two } = b; return sameWay(a, b) && !!one && !!two && across(a.way).every(i => Math.min(one[1][i] ?? 0, two[1][i] ?? 0) - Math.max(one[0][i] ?? 0, two[0][i] ?? 0) > COVER_MM); };

export function bodiesOf(page: BuildPage, boxOf: BoxOf): Body[] {
  const { last, there, units } = page.guide.lastShown(page), named = new Map(page.order.flatMap((parts, slot) => parts.map(part => [part, slot] as const))), listed = new Map<string, number>();
  page.moves.forEach((move, i) => { for (const part of move.parts) if (!listed.has(part)) listed.set(part, i); });
  const rows = [...new Set(page.moving)].map(part => {
    const moves = page.movesOf(part), start = page.start(part), end = page.end(part), way = end.at.map((v, i) => v - (start.at[i] ?? 0)) as Vec, far = Math.hypot(...way);
    return {
      part, moves, go: way, screw: moves.some(({ how }) => how.screw), slot: named.get(part), seen: last.has(part), units: units.get(part) ?? [], arrives: !there.has(part), cart: moves.find(move => move.cart)?.cart ?? listed.get(part), seat: boxOf(part, end), starts: boxOf(part, start), way: far > 1e-3 ? way.map(v => v / far) as Vec : null,
      path: JSON.stringify(moves.filter(move => move.from ?? swings(move.turn)).map(({ start: from, ms, turn, about }) => [from, ms, turn, turn && about])),
    };
  });
  type Row = typeof rows[number];
  const root = rows.map((_, i) => i), find = (i: number): number => { let at = i; while (root[at] !== at) at = root[at] as number; return at; }, meet = (i: number, j: number): void => { root[find(j)] = find(i); };
  const oneThing = (a: Row, b: Row): boolean => {
    const slip = Math.hypot(...a.go.map((v, i) => v - (b.go[i] ?? 0)));
    if (a.slot !== b.slot || a.arrives !== b.arrives) return false;
    if (a.units.some(unit => b.units.includes(unit))) return slip < SLIP_MM;
    if (!a.seat || !b.seat || !touch(a.seat, b.seat)) return !a.seat && !b.seat && a.cart === b.cart;
    if (a.seen && b.seen) return slip < SLIP_MM;
    const lined = a.way && isRound(a.seat, a.way) && isRound(b.seat, a.way) && offLine(a.seat, b.seat, a.way) < LINE_MM;
    return slip < 0.05 && a.cart === b.cart && (!lined || (!a.screw && !b.screw && nested(a.seat, b.seat, a.way as Vec)));
  };
  const alike = new Map<string, number[]>(), places = new Map<string, number>();
  rows.forEach(({ part, path }, i) => {
    const place = occurrenceSlotRepresentative(part), twin = places.get(place);
    if (twin === undefined) places.set(place, i); else meet(twin, i);
    for (const j of alike.get(path) ?? []) if (find(i) !== find(j) && oneThing(rows[j] as Row, rows[i] as Row)) meet(j, i);
    alike.set(path, [...alike.get(path) ?? [], i]);
  });
  const bodies = new Map<number, Row[]>();
  rows.forEach((row, i) => { const at = find(i), own = bodies.get(at); if (own) own.push(row); else bodies.set(at, [row]); });
  return [...bodies.values()].map(own => {
    const first = own[0] as Row, gaps = own.flatMap(({ moves }) => moves.flatMap(({ how }) => how.gap ?? []));
    return { parts: own.map(({ part }) => part), arrives: own.every(({ arrives }) => arrives), screw: own.some(({ screw }) => screw), listed: Math.min(...own.map(({ part }) => listed.get(part) ?? 0)), way: first.way, seat: own.reduce<OrderingBox | null>((box, { seat }) => joined(box, seat), null), starts: own.reduce<OrderingBox | null>((box, { starts }) => joined(box, starts), null), gap: gaps.length ? Math.max(...gaps) : null };
  });
}

export function crissCross(points: readonly Point[]): { row: boolean; violations: number; checks: number; suggested: number[]; central: number[] } {
  const n = points.length, order = points.map((_, i) => i), mean = (k: 0 | 1): number => points.reduce((sum, p) => sum + p[k], 0) / n, c: Point = [mean(0), mean(1)], away = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]), point = (i: number): Point => must(points[i], 'a pattern point');
  let sxx = 0, syy = 0, sxy = 0, radius = 0;
  for (const p of points) { const x = p[0] - c[0], y = p[1] - c[1]; sxx += x * x; syy += y * y; sxy += x * y; radius = Math.max(radius, Math.hypot(x, y)); }
  const half = (sxx + syy) / 2 / n, spread = Math.sqrt(((sxx - syy) / 2 / n) ** 2 + (sxy / n) ** 2);
  if (Math.sqrt(Math.max(0, half - spread)) < Math.max(2, 0.12 * Math.sqrt(Math.max(0, half + spread)))) return { row: true, violations: 0, checks: 0, suggested: order, central: [] };
  if (n === 3) {
    const sides = ([[0, 1], [1, 2], [0, 2]] as const).map(([i, j]) => ({ i, j, length: away(point(i), point(j)) })).sort((a, b) => b.length - a.length), [long, one, two] = sides as [typeof sides[0], typeof sides[0], typeof sides[0]];
    if (Math.abs(one.length - two.length) > 0.05 * one.length || Math.abs(long.length - one.length * Math.SQRT2) > 0.05 * long.length) return { row: false, violations: 0, checks: 0, suggested: order, central: [] };
    const pair: number[] = [long.i, long.j].sort((a, b) => a - b), rest = order.filter(i => !pair.includes(i));
    return { row: false, violations: pair.includes(0) && pair.includes(1) ? 0 : 1, checks: 1, suggested: [...pair, ...rest], central: [] };
  }
  const tol = Math.max(1, 0.1 * radius), central = order.filter(i => away(point(i), c) < 0.15 * radius), ring = order.filter(i => !central.includes(i));
  const mirror = (i: number): Point => [2 * c[0] - point(i)[0], 2 * c[1] - point(i)[1]], nearest = (to: Point, among: readonly number[]): number => Math.min(...among.map(j => away(point(j), to))), clear = (j: number, done: readonly number[]): number => Math.min(...done.map(k => away(point(j), point(k))));
  let violations = 0, checks = 0;
  for (let k = 0; k + 1 < ring.length; k += 2) {
    const a = must(ring[k], 'a ring screw'), b = must(ring[k + 1], 'a ring screw');
    checks++;
    if (away(point(b), mirror(a)) > nearest(mirror(a), ring.slice(k + 1)) + tol) violations++;
    if (ring.length >= 6 && k >= 2) {
      const done = ring.slice(0, k);
      checks++;
      if (clear(a, done) < Math.max(...ring.slice(k).map(j => clear(j, done))) - tol) violations++;
    }
  }
  const left = [...ring], done: number[] = [];
  for (let first = left[0]; first !== undefined; first = left[0]) {
    let pick = first;
    const last = done.at(-1);
    if (last !== undefined && done.length % 2 === 1) { const m = mirror(last), best = nearest(m, left); pick = left.find(j => away(point(j), m) <= best + tol) ?? first; }
    else if (last !== undefined && ring.length >= 6) { const most = Math.max(...left.map(j => clear(j, done))); pick = left.find(j => clear(j, done) >= most - tol) ?? first; }
    done.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return { row: false, violations, checks, suggested: [...central, ...done], central };
}

export interface Hole { bodies: Body[]; at: Vec; kind: string; holds: string }
export function holesOf(bodies: readonly Body[]): Hole[] {
  const lines: Body[][] = [];
  for (const body of bodies) { const line = lines.find(([first]) => first && onOneLine(first, body)); if (line) line.push(body); else lines.push([body]); }
  return lines.map(line => {
    const own: Body[] = [], left = [...line], size = ({ seat }: Body): string => seat ? AXES.map(i => ((seat[1][i] ?? 0) - (seat[0][i] ?? 0)).toFixed(1)).sort().join() : '';
    for (let next = left[0]; next; next = left[0]) { next = left.find(body => !left.some(other => other !== body && goesFirst(other, body))) ?? next; own.push(next); left.splice(left.indexOf(next), 1); }
    return { bodies: own, at: own[0]?.seat ? middle(own[0].seat) : [0, 0, 0], kind: [own[0]?.way?.map(v => v.toFixed(1)).join(), ...own.map(size)].join('|'), holds: own.map(body => body.holds ?? '').join('|') };
  });
}

const flat = (holes: readonly Hole[]): Point[] => { const way = holes[0]?.bodies[0]?.way; const [x = 0, y = 1] = way ? across(way) : [0, 1]; return holes.map(({ at }) => [at[x] ?? 0, at[y] ?? 0]); };
export function patternsOf(holes: readonly Hole[]): Hole[][] {
  const kinds = new Map<string, Hole[]>(), out: Hole[][] = [];
  for (const hole of holes) kinds.set(hole.kind, [...kinds.get(hole.kind) ?? [], hole]);
  for (const alike of kinds.values()) {
    const way = alike[0]?.bodies[0]?.way, apart = (a: Hole, b: Hole): number => Math.hypot(...a.at.map((v, i) => v - (b.at[i] ?? 0))), left = [...alike];
    const near = NEIGHBOUR * Math.min(...alike.flatMap((hole, i) => alike.slice(i + 1).map(other => apart(hole, other))));
    for (let first = left.shift(); first; first = left.shift()) {
      const group = [first];
      for (const hole of group) for (const other of [...left]) if (way && Math.abs(dot(hole.at, way) - dot(other.at, way)) <= PLANE_MM && apart(hole, other) <= near) { group.push(other); left.splice(left.indexOf(other), 1); }
      out.push(group.sort((a, b) => alike.indexOf(a) - alike.indexOf(b)));
    }
  }
  return out;
}
export const fastened = (pattern: readonly Hole[]): boolean => pattern.every(({ bodies }) => bodies.some(({ screw }) => screw));
export const patternOrder = (pattern: readonly Hole[]): ReturnType<typeof crissCross> => crissCross(flat(pattern));
export function goesAcross(pattern: readonly Hole[]): boolean {
  const right = (holes: readonly Hole[]): boolean => holes.length < 3 || patternOrder(holes).violations === 0, held = [...new Set(pattern.map(({ holds }) => holds))];
  return right(pattern) || (held.length > 1 && held.every(part => right(pattern.filter(({ holds }) => holds === part))));
}

function fromOneEnd(pattern: readonly Hole[]): Hole[] {
  const points = flat(pattern), [x, y] = ([0, 1] as const).map(k => Math.max(...points.map(p => p[k])) - Math.min(...points.map(p => p[k]))) as [number, number], along = x >= y ? 0 : 1, at = (hole: Hole): number => (points[pattern.indexOf(hole)] as Point)[along], sorted = [...pattern].sort((a, b) => at(a) - at(b));
  return sorted.indexOf(pattern[0] as Hole) >= pattern.length / 2 ? sorted.reverse() : sorted;
}
function holeByHole(bodies: readonly Body[], rows: (row: readonly Hole[]) => readonly Hole[]): Body[] {
  const holes = holesOf(bodies), out = [...holes];
  for (const pattern of patternsOf(holes)) if (pattern.length > 2) {
    const { row, suggested } = patternOrder(pattern), order = row ? rows(pattern) : goesAcross(pattern) || !fastened(pattern) ? pattern : suggested.map(i => pattern[i] as Hole);
    pattern.map(hole => holes.indexOf(hole)).forEach((at, i) => { out[at] = order[i] as Hole; });
  }
  return out.flatMap(hole => hole.bodies);
}

export function oneByOne(bodies: readonly Body[], rows: (row: readonly Hole[]) => readonly Hole[] = row => row): Body[] {
  const size = ({ seat, way }: Body): number => seat && way ? across(way).reduce((area, i) => area * ((seat[1][i] ?? 0) - (seat[0][i] ?? 0)), 1) : 0, wide = (body: Body): boolean => bodies.some(other => other !== body && !onOneLine(body, other) && inTheWay(body, other) && size(body) > size(other)), out: Body[] = [];
  let run: Body[] = [];
  for (const body of bodies) if (wide(body)) { out.push(...holeByHole(run, rows), body); run = []; } else run.push(body);
  return [...out, ...holeByHole(run, rows)];
}

export function slotsOf(page: BuildPage, bodies: readonly Body[]): Body[][] {
  const named: Body[][] = page.order.map(parts => { const own = new Set(parts); return bodies.filter(body => body.parts.some(part => own.has(part))); }).filter(slot => slot.length > 0), taken = new Set(named.flat()), rest = bodies.filter(body => !taken.has(body)).sort((a, b) => a.listed - b.listed), there = rest.filter(body => !body.arrives);
  return [...named, ...(there.length ? [there] : []), ...oneByOne(rest.filter(body => body.arrives), fromOneEnd).map(body => [body])];
}

export interface Wait { group: number; ahead: Body[]; offset: number; gap: number }
export function waitsOf(slots: readonly (readonly Body[])[]): Map<Body, Wait> {
  const waits = new Map<Body, Wait>();
  let groups = 0;
  slots.forEach((slot, n) => { for (const body of slot) {
    const next = slots.slice(0, n).flat().filter(other => inTheWay(other, body)), ahead = [...new Set(next.flatMap(other => [...waits.get(other)?.ahead ?? [], other]))], { way, starts } = body, front = way && starts ? reach(starts, way)[1] : 0, gap = body.gap ?? GAP_MM;
    const further = (clear: number): number => body.gap === null && standsClear(clear) ? 0 : Math.max(0, gap - clear);
    const offset = Math.max(0, ...next.map(other => (waits.get(other)?.offset ?? 0) + further((way && other.starts ? reach(other.starts, way)[0] : front) - front)));
    waits.set(body, { group: waits.get(next[0] as Body)?.group ?? groups++, ahead: gap > 0 && offset > 0 ? ahead : [], offset, gap });
  } });
  return waits;
}
