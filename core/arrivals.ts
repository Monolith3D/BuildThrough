import { must } from './checked.js';
import { SEATED, type BuildPage, type PartState, type Quat, type Vec } from './guide.js';
import { beforePage } from './guide-past.js';
import type { OrderingBox } from './playback-ordering.js';

export const GAP_MM = 12;
export const standsClear = (mm: number): boolean => mm > 1.95;
const LINE_MM = 1, TOUCH_MM = 0.6, SLIP_MM = 5, COVER_MM = 0.3, ALONG = 0.98, STRAIGHT = 0.9999, PLANE_MM = 6, COMPACT = 0.2, NEIGHBOUR = 2.5;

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
export const cornersOf = ([min, max, corners]: OrderingBox): readonly (readonly number[])[] => corners ?? [0, 1, 2, 3, 4, 5, 6, 7].map(k => AXES.map(i => ((k >> i) & 1 ? max : min)[i] ?? 0));
export function shifted([min, max, corners]: OrderingBox, by: readonly number[]): OrderingBox {
  const to = (point: readonly number[]): number[] => point.map((v, i) => v + (by[i] ?? 0));
  return corners ? [to(min), to(max), corners.map(to)] : [to(min), to(max)];
}
export function joined(a: OrderingBox | null, b: OrderingBox | null): OrderingBox | null {
  if (!a || !b) return a ?? b;
  const min = AXES.map(i => Math.min(a[0][i] ?? 0, b[0][i] ?? 0)), max = AXES.map(i => Math.max(a[1][i] ?? 0, b[1][i] ?? 0));
  return a[2] ?? b[2] ? [min, max, [...cornersOf(a), ...cornersOf(b)]] : [min, max];
}
const touch = (a: OrderingBox, b: OrderingBox): boolean => AXES.every(i => (a[0][i] ?? 0) <= (b[1][i] ?? 0) + TOUCH_MM && (b[0][i] ?? 0) <= (a[1][i] ?? 0) + TOUCH_MM);
const comesHome = (own: readonly { home: boolean; screw: boolean; went: boolean; go: Vec; seat: OrderingBox | null }[]): boolean => { const seat = own.reduce<OrderingBox | null>((box, row) => joined(box, row.seat), null), side = seat ? Math.max(...AXES.map(i => (seat[1][i] ?? 0) - (seat[0][i] ?? 0))) : Infinity; return own.every(({ home, screw, went, go }) => home && (screw || !went || Math.hypot(...go) > side)); };
const across = (way: Vec): number[] => { const along = way.findIndex(v => Math.abs(v) > STRAIGHT); return AXES.filter(i => i !== along); };
export function reach(box: OrderingBox, way: Vec): [back: number, front: number] {
  if (across(way).length > 2) { const along = cornersOf(box).map(corner => dot(corner, way)); return [Math.min(...along), Math.max(...along)]; }
  return ([0, 1] as const).map(end => AXES.reduce<number>((sum, i) => sum + way[i] * (box[way[i] >= 0 ? end : end ? 0 : 1][i] ?? 0), 0)) as [number, number];
}
const compact = (box: OrderingBox, way: Vec): boolean => { const [x = 0, y = 0, tilted] = across(way).map(i => (box[1][i] ?? 0) - (box[0][i] ?? 0)); return tilted !== undefined || Math.abs(x - y) < COMPACT * Math.max(x, y); };
const beside = (at: readonly number[], from: readonly number[], way: Vec): number => { const off = AXES.map(i => (at[i] ?? 0) - (from[i] ?? 0)), along = dot(off, way); return Math.hypot(...off.map((v, i) => v - along * (way[i] ?? 0))); };
const offLine = (a: OrderingBox, b: OrderingBox, way: Vec): number => beside(middle(b), middle(a), way);
const onAxis = (a: OrderingBox, b: OrderingBox, way: Vec): boolean => compact(a, way) && compact(b, way) && offLine(a, b, way) < LINE_MM;
const sameWay = (a: Body, b: Body): a is Body & { way: Vec } => !!a.way && !!b.way && dot(a.way, b.way) > ALONG;
const inside = (a: OrderingBox, b: OrderingBox, way: Vec, through: boolean): boolean => {
  const [[backA, frontA], [backB, frontB]] = [reach(a, way), reach(b, way)], pierced = (frontA - frontB > TOUCH_MM && backB - backA > TOUCH_MM) || (frontB - frontA > TOUCH_MM && backA - backB > TOUCH_MM);
  return Math.min(frontA, frontB) - Math.max(backA, backB) > Math.min(frontA - backA, frontB - backB) / 2 && (through || !pierced);
};
export function goesFirst(a: Body, b: Body): 'surely' | 'likely' | null {
  if (!sameWay(a, b) || !a.seat || !b.seat) return null;
  const [back, front] = reach(a.seat, a.way), [topOfB, tipOfB] = reach(b.seat, a.way), deeper = back - topOfB, through = tipOfB > front + TOUCH_MM;
  if (back > tipOfB - TOUCH_MM) return 'surely';
  if (topOfB > front - TOUCH_MM || deeper < -TOUCH_MM || (deeper <= TOUCH_MM && !through) || (a.screw && !through)) return null;
  return b.screw && through ? 'surely' : 'likely';
}
export const onOneLine = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && onAxis(a.seat, b.seat, a.way);
export const fromAside = (screw: Body, flat: Body): boolean => {
  const { way, seat } = screw, { seat: own } = flat;
  if (!screw.screw || flat.screw || !way || !flat.way || !seat || !own || Math.abs(dot(way, flat.way)) > ALONG || !onAxis(seat, own, way)) return false;
  const [back, front] = reach(own, way);
  return front - back < Math.max(...across(way).map(i => (own[1][i] ?? 0) - (own[0][i] ?? 0))) / 2;
};
const widthOf = (box: OrderingBox, way: Vec): number => across(way).length > 2 ? Math.SQRT2 * Math.max(...cornersOf(box).map(corner => beside(corner, middle(box), way))) : Math.max(...across(way).map(i => (box[1][i] ?? 0) - (box[0][i] ?? 0)));
const roundsApart = (a: OrderingBox, b: OrderingBox, way: Vec, by: number): boolean => { const [one, two] = [widthOf(a, way), widthOf(b, way)]; return compact(a, way) && compact(b, way) && (across(way).length > 2 || Math.max(one, two) < 2 * Math.min(one, two)) && offLine(a, b, way) > (one + two) / 2 + by; };
export const inTheWay = (a: Body, b: Body): boolean => { const { seat: one } = a, { seat: two } = b; return sameWay(a, b) && !!one && !!two && !roundsApart(one, two, a.way, -COVER_MM) && (across(a.way).length > 2 || across(a.way).every(i => Math.min(one[1][i] ?? 0, two[1][i] ?? 0) - Math.max(one[0][i] ?? 0, two[0][i] ?? 0) > COVER_MM)); };

export function stillAt(page: BuildPage): Vec[] {
  const goes = new Set(page.moving);
  return [SEATED.at, ...(page.page.lay ?? []).flatMap(({ of }) => { const still = page.guide.parts(of).find(part => !goes.has(part)); return still === undefined ? [] : [page.start(still).at]; })];
}
export function bodiesOf(page: BuildPage, boxOf: BoxOf): Body[] {
  const { last, there, went, units } = beforePage(page), named = new Map(page.order.flatMap((parts, slot) => parts.map(part => [part, slot] as const))), listed = new Map<string, number>();
  page.moves.forEach((move, i) => { for (const part of move.parts) if (!listed.has(part)) listed.set(part, i); });
  const stands = stillAt(page), rows = [...new Set(page.moving)].map(part => {
    const moves = page.movesOf(part), start = page.start(part), end = page.end(part), way = end.at.map((v, i) => v - (start.at[i] ?? 0)) as Vec, far = Math.hypot(...way);
    return {
      part, moves, go: way, around: moves.find(({ turn, about }) => !turn && about)?.about?.join(), screw: moves.some(({ how }) => how.screw), slot: named.get(part), seen: last.has(part), went: went.has(part), units: units.get(part) ?? [], there: there.has(part), home: moves.filter(({ turn }) => !turn).length === 1 && stands.some(at => at.every((v, i) => Math.abs(v - (end.at[i] ?? 0)) < 0.01)), cart: moves.find(move => move.cart)?.cart ?? listed.get(part), seat: boxOf(part, end), starts: boxOf(part, start), way: far > 1e-3 ? way.map(v => v / far) as Vec : null,
      path: JSON.stringify(moves.filter(move => move.from ?? swings(move.turn)).map(({ start: from, ms, turn, about }) => [from, ms, turn, turn && about])),
    };
  });
  type Row = typeof rows[number];
  const root = rows.map((_, i) => i), find = (i: number): number => { let at = i; while (root[at] !== at) at = root[at] as number; return at; }, meet = (i: number, j: number): void => { root[find(j)] = find(i); };
  const oneThing = (a: Row, b: Row): boolean => {
    const slip = Math.hypot(...a.go.map((v, i) => v - (b.go[i] ?? 0)));
    if (a.slot !== b.slot || a.there !== b.there) return false;
    const built = a.went || b.went, along = a.cart === b.cart && slip < 0.05;
    if (along && a.around !== undefined && a.around === b.around) return true;
    if (a.units.some(unit => b.units.includes(unit))) return slip < SLIP_MM;
    if (a.screw && b.screw && !(a.seat && b.seat && a.way && onAxis(a.seat, b.seat, a.way))) return false;
    if (along && a.there && (!comesHome([a]) || !comesHome([b]) || (built && !a.screw && !b.screw))) return true;
    if (!a.seat || !b.seat || !touch(a.seat, b.seat) || (a.way && roundsApart(a.seat, b.seat, a.way, 0))) return !a.seat && !b.seat && a.cart === b.cart;
    if (a.seen && b.seen && built) return slip < SLIP_MM;
    if (!along || a.screw || b.screw) return false;
    return !a.way || !onAxis(a.seat, b.seat, a.way) || inside(a.seat, b.seat, a.way, a.slot !== undefined);
  };
  const alike = new Map<string, number[]>();
  rows.forEach(({ path }, i) => {
    for (const j of alike.get(path) ?? []) if (find(i) !== find(j) && oneThing(rows[j] as Row, rows[i] as Row)) meet(j, i);
    alike.set(path, [...alike.get(path) ?? [], i]);
  });
  const bodies = new Map<number, Row[]>();
  rows.forEach((row, i) => { const at = find(i), own = bodies.get(at); if (own) own.push(row); else bodies.set(at, [row]); });
  return [...bodies.values()].map(own => {
    const first = own[0] as Row, gaps = own.flatMap(({ moves }) => moves.flatMap(({ how }) => how.gap ?? [])), seat = own.reduce<OrderingBox | null>((box, row) => joined(box, row.seat), null);
    return { parts: own.map(({ part }) => part), arrives: !first.there || comesHome(own), screw: own.some(({ screw }) => screw), listed: Math.min(...own.map(({ part }) => listed.get(part) ?? 0)), way: first.way, seat, starts: own.reduce<OrderingBox | null>((box, { starts }) => joined(box, starts), null), gap: gaps.length ? Math.max(...gaps) : null };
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
  const circle = ring.length >= 6 && ring.every(i => away(point(i), c) > 0.9 * radius);
  for (let k = 0; k + 1 < ring.length; k += 2) {
    const a = must(ring[k], 'a ring screw'), b = must(ring[k + 1], 'a ring screw');
    checks++;
    if (away(point(b), mirror(a)) > nearest(mirror(a), ring.slice(k + 1)) + tol) violations++;
    if (circle && k >= 2) {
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
    else if (last !== undefined && circle) { const most = Math.max(...left.map(j => clear(j, done))); pick = left.find(j => clear(j, done) >= most - tol) ?? first; }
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
    return { bodies: own, at: own[0]?.seat ? middle(own[0].seat) : [0, 0, 0], kind: [own[0]?.way?.map(v => v.toFixed(1)).join(), ...own.map(size)].join('|'), holds: own.flatMap(body => body.holds || []).join() };
  });
}

const apart = (a: Hole, b: Hole): number => Math.hypot(...a.at.map((v, i) => v - (b.at[i] ?? 0)));
const level = (a: Hole, b: Hole): boolean => { const way = a.bodies[0]?.way; return !!way && Math.abs(dot(a.at, way) - dot(b.at, way)) <= PLANE_MM; };
const rectangle = ([a, b]: readonly Hole[], [c, d]: readonly Hole[]): boolean => !!a && !!b && !!c && !!d && a.kind === c.kind && level(a, c) && [apart(a, b) - apart(c, d), apart(a, c) - apart(b, d), apart(a, d) - apart(b, c)].every(off => Math.abs(off) < LINE_MM);
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function flat(holes: readonly Hole[]): Point[] {
  const way = holes[0]?.bodies[0]?.way, [x = 0, y = 1, tilted] = way ? across(way) : [0, 1];
  if (!way || tilted === undefined) return holes.map(({ at }) => [at[x] ?? 0, at[y] ?? 0]);
  const least = way.map(Math.abs).indexOf(Math.min(...way.map(Math.abs))), side = cross(way, AXES.map(i => i === least ? 1 : 0) as Vec), long = Math.hypot(...side), one = side.map(v => v / long) as Vec, two = cross(way, one);
  return holes.map(({ at }) => [dot(at, one), dot(at, two)]);
}
export function patternsOf(holes: readonly Hole[]): Hole[][] {
  const kinds = new Map<string, Hole[]>(), out: Hole[][] = [];
  for (const hole of holes) kinds.set(hole.kind, [...kinds.get(hole.kind) ?? [], hole]);
  for (const alike of kinds.values()) {
    const left = [...alike], next = new Map(alike.map(hole => [hole, Math.min(...alike.flatMap(other => other !== hole && level(hole, other) ? apart(hole, other) : []))]));
    const together = (a: Hole, b: Hole): boolean => level(a, b) && (apart(a, b) <= NEIGHBOUR * Math.min(next.get(a) ?? 0, next.get(b) ?? 0) || (a.holds !== '' && a.holds === b.holds));
    for (let first = left.shift(); first; first = left.shift()) {
      const group = [first];
      for (const hole of group) for (const other of [...left]) if (together(hole, other)) { group.push(other); left.splice(left.indexOf(other), 1); }
      out.push(group.sort((a, b) => alike.indexOf(a) - alike.indexOf(b)));
    }
  }
  const pairs = out.filter(group => group.length === 2), faces = new Map(pairs.map(pair => [pair, pairs.filter(other => other !== pair && rectangle(pair, other))]));
  pairs.forEach((pair, i) => {
    const [other, ...more] = faces.get(pair) ?? [];
    if (!other || more.length || faces.get(other)?.length !== 1 || pairs.indexOf(other) < i) return;
    out.splice(out.indexOf(other), 1);
    pair.push(...other);
    pair.sort((a, b) => holes.indexOf(a) - holes.indexOf(b));
  });
  return out;
}
export const fastened = (pattern: readonly Hole[]): boolean => pattern.every(({ bodies }) => bodies.some(({ screw }) => screw));
export const patternOrder = (pattern: readonly Hole[]): ReturnType<typeof crissCross> => crissCross(flat(pattern));
export function goesAcross(pattern: readonly Hole[]): boolean {
  const right = (holes: readonly Hole[]): boolean => holes.length < 3 || patternOrder(holes).violations === 0, held = [...new Set(pattern.map(({ holds }) => holds))];
  const [a, b, c, d, ...more] = pattern, twoPairs = !!a && !!b && !!c && !!d && !more.length && Math.max(apart(a, b), apart(c, d)) * NEIGHBOUR < Math.min(apart(a, c), apart(b, c));
  return right(pattern) || twoPairs || (held.length > 1 && held.every(part => right(pattern.filter(({ holds }) => holds === part))));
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

export interface Wait { group: number; offset: number; stands: number[]; behind: Set<Body> }
export function waitsOf(slots: readonly (readonly Body[])[]): Map<Body, Wait> {
  const waits = new Map<Body, Wait>(), slotOf = new Map(slots.flatMap((slot, n) => slot.map(body => [body, n] as const)));
  let groups = 0;
  slots.forEach((slot, n) => { for (const body of slot) {
    const next = slots.slice(0, n).flat().filter(other => inTheWay(other, body)), behind = new Set(next.flatMap(other => [...waits.get(other)?.behind ?? [], other])), { way, starts } = body, front = way && starts ? reach(starts, way)[1] : 0, gap = body.gap ?? GAP_MM;
    const further = (other: Body): number => { const clear = way && other.starts ? reach(other.starts, way)[0] - front : 0; return body.gap === null && standsClear(clear) ? 0 : Math.max(0, gap - clear); };
    const need = (k: number): number => Math.max(0, ...next.flatMap(other => (slotOf.get(other) ?? 0) >= k ? [(waits.get(other)?.stands[k] ?? 0) + further(other)] : [])), stands = [need(0)];
    for (let k = 1; k <= n; k++) { const before = stands[k - 1] ?? 0; stands.push(gap > 0 && slots[k - 1]?.some(other => behind.has(other)) ? Math.max(need(k), before - gap) : before); }
    waits.set(body, { group: waits.get(next[0] as Body)?.group ?? groups++, offset: stands[0] ?? 0, stands, behind });
  } });
  return waits;
}
