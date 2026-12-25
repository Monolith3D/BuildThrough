import { must } from './checked.js';
import { SEATED, type BuildMove, type BuildPage, type PartState, type Quat, type Vec } from './guide.js';
import { beforePage } from './guide-past.js';
import { dot, inOneChannel, joined, middle, offLine, onAxis, planeOf, reach, roundsApart, sidesOf, touch, TOUCH_MM, widthOf, type Outline } from './outlines.js';

export const GAP_MM = 12, AT_ONCE = 2;
export const standsClear = (mm: number): boolean => mm > 1.95;
const LINE_MM = 1, SLIP_MM = 5, STEP_MM = 1, ALONG = 0.98, PLANE_MM = 6, WIDE_MM = 0.2, WIDER = 1.2, THIN = 4, FULL = 4, NEIGHBOUR = 2.5, BROAD = 5, HEAD = 0.62, MOTORS_MM = [26, 31, 47.14];

export type BoxOf = (part: string, at: PartState) => Outline | null;
export type CadOf = (part: string) => Pick<Body, 'screw' | 'holds' | 'needs' | 'stud'>;
type Point = readonly [number, number];
export interface Body {
  parts: string[]; arrives: boolean; nearer?: boolean; screw: boolean; listed: number;
  way: Vec | null; aim?: Vec | null; seat: Outline | null; starts: Outline | null; head?: Outline | null; gap: number | null;
  own?: readonly Body[]; rides?: readonly Body[]; units?: readonly string[]; holds?: readonly string[]; needs?: readonly string[]; stud?: boolean;
}

const AXES = [0, 1, 2] as const;
const swings = (turn: readonly (Quat | null)[] | undefined): boolean => !!turn && turn.some(at => JSON.stringify(at) !== JSON.stringify(turn[0]));
const areaOf = ({ seat, way }: Pick<Body, 'seat' | 'way'>): number => { const [x, y] = seat && way ? sidesOf(seat, way) : [0, 0]; return x * y; };
const isWide = (body: Body): boolean => !body.screw || areaOf(body) > BROAD * areaOf({ seat: body.head ?? null, way: body.way });
const sameWay = (a: Body, b: Body): a is Body & { way: Vec } => !!a.way && !!b.way && dot(a.way, b.way) > ALONG;
const inside = (a: Outline, b: Outline, way: Vec, through: boolean): boolean => {
  const [[backA, frontA], [backB, frontB]] = [reach(a, way), reach(b, way)], pierced = (frontA - frontB > TOUCH_MM && backB - backA > TOUCH_MM) || (frontB - frontA > TOUCH_MM && backA - backB > TOUCH_MM);
  return Math.min(frontA, frontB) - Math.max(backA, backB) > Math.min(frontA - backA, frontB - backB) / 2 && (through || !pierced);
};
export const onOneLine = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && onAxis(a.seat, b.seat, a.way);
const isWasher = ({ seat: own, screw: turns }: Body, { screw, way, seat }: Body): boolean => {
  const under = way && seat && own ? reach(own, way)[0] - reach(seat, way)[0] : 0;
  return screw && !turns && !!way && !!seat && !!own && onAxis(seat, own, way) && under > TOUCH_MM && under < HEAD * widthOf(seat, way) && isFlat({ seat: own, way }) && areaOf({ seat: own, way }) < BROAD * areaOf({ seat, way });
};
export const fromAside = (screw: Body, flat: Body): boolean => !!screw.way && !!flat.way && dot(screw.way, flat.way) <= ALONG && isWasher(flat, screw);
export const inTheWay = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && inOneChannel(a.seat, b.seat, a.way);
const liesOver = (a: Body, b: Body, by = TOUCH_MM): boolean => sameWay(a, b) && !!a.seat && !!b.seat && reach(a.seat, a.way)[1] < reach(b.seat, a.way)[0] + by;
const goesOnto = (nut: Body, screw: Body): boolean => !!nut.way && !!screw.way && !!nut.seat && !!screw.seat && dot(nut.way, screw.way) < -ALONG && areaOf(nut) < BROAD * areaOf(screw) && offLine(nut.seat, screw.seat, screw.way) < widthOf(screw.seat, screw.way) / 2;
export const isNeeded = (part: Body, screw: Body): boolean => !!screw.needs?.some(id => part.parts.includes(id)) && !goesOnto(part, screw);
function drivenInto(screw: Body, post: Body, blind = false): boolean {
  if (!screw.way || !screw.seat || !post.seat) return false;
  const [head, tip] = reach(screw.seat, screw.way), [top, foot] = reach(post.seat, screw.way);
  return head < top - TOUCH_MM && tip > top + TOUCH_MM && (!blind || tip < foot - WIDE_MM) && widthOf(screw.seat, screw.way) < 2 * widthOf(post.seat, screw.way);
}
function goesFirst(a: Body, b: Body): boolean {
  if (isNeeded(a, b) || !sameWay(a, b) || !a.seat || !b.seat) return isNeeded(a, b);
  const [back, front] = reach(a.seat, a.way), [top, tip] = reach(b.seat, a.way), through = tip > front + TOUCH_MM, under = back - top, deeper = back > tip - TOUCH_MM;
  const first = deeper || top > front - TOUCH_MM || (through && b.stud) ? deeper : b.screw ? under > -TOUCH_MM && (through || !a.screw || drivenInto(b, a))
    : through && under > TOUCH_MM && under < widthOf(b.seat, a.way) && front - back < widthOf(a.seat, a.way) / THIN && onAxis(a.seat, b.seat, a.way);
  return first && (onAxis(a.seat, b.seat, a.way) || inOneChannel(a.seat, b.seat, a.way));
}
const relations = new WeakMap<Body, WeakMap<Body, boolean>>();
export const mustGoFirst = (a: Body, b: Body): boolean => { const known = relations.get(a) ?? must(relations.set(a, new WeakMap()).get(a), 'relations'), first = known.get(b) ?? (a.own ?? [a]).some(one => (b.own ?? [b]).some(other => goesFirst(one, other))); known.set(b, first); return first; };
function inTurn<T extends object>(all: readonly T[], first: (a: T, b: T) => unknown): T[] {
  const left = [...all], out: T[] = [], behind = new Map(all.map(one => [one, new Set(all.filter(other => other !== one && first(other, one)))]));
  for (let next = left[0]; next; next = left[0]) {
    next = left.find(one => !behind.get(one)?.size) ?? next;
    out.push(next);
    left.splice(left.indexOf(next), 1);
    for (const ahead of behind.values()) ahead.delete(next);
  }
  return out;
}

const deep = ({ seat, way }: Pick<Body, 'seat' | 'way'>): number => { const [back, front] = seat && way ? reach(seat, way) : [0, 0]; return front - back; };
const isFlat = (body: Pick<Body, 'seat' | 'way'>): boolean => !!body.seat && !!body.way && deep(body) < widthOf(body.seat, body.way) / THIN;
export function asOne(own: readonly Body[]): Body {
  const [first] = own as [Body], screws = own.filter(({ screw }) => screw), over = (of: 'seat' | 'starts'): Outline | null => own.reduce<Outline | null>((box, body) => joined(box, body[of]), null), gaps = own.flatMap(({ gap }) => gap ?? []);
  return { ...first, own, parts: own.flatMap(({ parts }) => parts), arrives: own.some(({ arrives }) => arrives), nearer: own.every(({ nearer }) => nearer), screw: screws.length === 1, listed: Math.min(...own.map(({ listed }) => listed)), seat: over('seat'), starts: over('starts'), gap: gaps.length ? Math.max(...gaps) : null, holds: own.flatMap(({ holds }) => holds ?? []), needs: own.flatMap(({ needs }) => needs ?? []), units: (first.units ?? []).filter(unit => own.every(({ units }) => units?.includes(unit))), head: screws.length > 1 ? over('seat') : (screws[0] ?? own.reduce((best, body) => deep(body) > deep(best) ? body : best)).seat };
}
export const stillAt = (page: BuildPage, goes = new Set(page.moving)): Vec[] =>
  [SEATED.at, ...(page.page.lay ?? []).flatMap(({ of }) => { const still = page.guide.parts(of).find(part => !goes.has(part)); return still === undefined ? [] : [page.start(still).at]; })];
const off = (still: Vec, { at }: PartState): number => Math.hypot(...still.map((v, i) => v - (at[i] ?? 0)));
const along = (from: Vec, to: Vec): Vec | null => { const way = to.map((v, i) => v - (from[i] ?? 0)) as Vec, far = Math.hypot(...way); return far > 1e-3 ? way.map(v => v / far) as Vec : null; };
export const linesOf = (page: BuildPage, part: string): readonly BuildMove[] => page.movesOf(part).filter(({ turn }) => !turn);
export const wayOf = (page: BuildPage, part: string): Vec | null => along(linesOf(page, part).at(-1)?.from ?? page.start(part).at, page.end(part).at);
export const oneScrewPerHole = (bodies: readonly Body[]): void => { for (const body of bodies.filter(one => one.screw && (isFlat(one) || bodies.some(other => other.screw && deep(other) > deep(one) && inTheWay(one, other) && !liesOver(one, other, -WIDE_MM) && !liesOver(other, one, -WIDE_MM) && !drivenInto(one, other) && !drivenInto(other, one, true))))) body.screw = false; };
export function bodiesOf(page: BuildPage, boxOf: BoxOf, cad?: CadOf): Body[] {
  const { last, there, went, units } = beforePage(page), named = new Map(page.order.flatMap((parts, slot) => parts.map(part => [part, slot] as const))), listed = new Map<string, number>();
  page.moves.forEach((move, i) => { for (const part of move.parts) if (!listed.has(part)) listed.set(part, i); });
  const stands = stillAt(page), rows = [...new Set(page.moving)].map((part, at) => {
    const moves = page.movesOf(part), lines = linesOf(page, part), start = page.start(part), end = page.end(part), home = stands.reduce((best, still) => off(still, end) < off(best, end) ? still : best), gaps = moves.flatMap(({ how }) => how.gap ?? []);
    return {
      parts: [part], at, moves, lines, go: end.at.map((v, i) => v - (start.at[i] ?? 0)) as Vec, screw: moves.some(({ how }) => how.screw), ...cad?.(part), slot: named.get(part), seen: last.has(part), went: went.has(part), units: [...units.get(part) ?? [], ...moves.flatMap(({ turn, about }) => !turn && about ? about.join() : [])], arrives: !there.has(part), home: off(home, end) < 0.01, nearer: off(home, end) < off(home, start) - 0.01, cart: moves.find(move => move.cart)?.cart ?? listed.get(part), listed: listed.get(part) ?? 0, seat: boxOf(part, end), starts: boxOf(part, start), way: wayOf(page, part), aim: along(start.at, lines[0]?.to ?? end.at), gap: gaps.length ? Math.max(...gaps) : null,
      path: JSON.stringify(moves.filter(move => move.from ?? swings(move.turn)).map(({ start: from, ms, turn, about }) => [from, ms, turn, turn && about])),
    };
  });
  type Row = typeof rows[number];
  oneScrewPerHole(rows);
  const washerOf = new Map(rows.map(row => [row, rows.find(screw => isWasher(row, screw))]));
  const slip = (a: Row, b: Row): number => Math.hypot(...a.go.map((v, i) => v - (b.go[i] ?? 0))), related = (a: Row, b: Row): boolean => mustGoFirst(a, b) || mustGoFirst(b, a), tied = new Set(rows.filter(row => rows.some(other => other !== row && other.screw && related(row, other)))), oneCart = (a: Row, b: Row): boolean => a.slot === b.slot && a.cart === b.cart && a.path === b.path && slip(a, b) < 0.05, joins = (a: Row, b: Row): boolean => a.slot === b.slot && a.arrives === b.arrives && !!a.seat && !!b.seat && touch(a.seat, b.seat) && !(a.way && roundsApart(a.seat, b.seat, a.way));
  const oneThing = (a: Row, b: Row): boolean => {
    if (a.slot !== b.slot || a.arrives !== b.arrives || a.path !== b.path) return false;
    if (a.units.some(unit => b.units.includes(unit)) || (a.seen && b.seen && (a.went || b.went) && (joins(a, b) || (b.screw && mustGoFirst(a, b)) || (a.screw && mustGoFirst(b, a))))) return slip(a, b) < (tied.has(a) || tied.has(b) ? STEP_MM : SLIP_MM);
    if (!joins(a, b)) return !a.seat && !b.seat && a.cart === b.cart;
    return oneCart(a, b) && washerOf.get(a) === washerOf.get(b) && !a.screw && !b.screw && !((tied.has(a) || tied.has(b)) && related(a, b)) && (!a.way || !onAxis(a.seat as Outline, b.seat as Outline, a.way) || inside(a.seat as Outline, b.seat as Outline, a.way, a.slot !== undefined));
  };
  const leg = ({ start, ms, from, to }: BuildMove): string => JSON.stringify([start, ms, to?.map((v, i) => Math.round(100 * (v - (from?.[i] ?? 0))))]), rides = new Map(rows.flatMap(row => { const [first, ...more] = row.lines, on = first && more.length ? rows.find(other => !other.screw && other.moves.length === 1 && other.lines[0] && leg(other.lines[0]) === leg(first) && joins(row, other)) : undefined; return on ? [[row, on] as const] : []; }));
  const things = gathered(rows.filter(row => !rides.has(row)), oneThing).flatMap(own => own.some(({ screw }) => screw) ? gathered(own, (a, b) => slip(a, b) < STEP_MM).flatMap(one => boltsOf(one)) : [own]), carts = gathered(things.filter(own => !own.some(row => row.screw || tied.has(row))).flat().filter(({ arrives, went }) => !arrives || went), oneCart).filter(cart => cart.some(({ went, nearer, go }) => (went && Math.hypot(...go) > GAP_MM) || !nearer));
  return gathered(things, (a, b) => carts.some(cart => [a, b].every(own => own.some(row => cart.includes(row))))).map(together => {
    const own = together.flat().sort((a, b) => a.at - b.at), [first] = own as [Row], more = rows.filter(row => own.includes(rides.get(row) as Row)), [rider] = more, body = { ...asOne(own), ...(rider?.screw && more.length === 1 && sameWay(rider, first) && !own.some(({ screw }) => screw) ? { screw: true, head: rider.seat } : {}) }, far = Math.hypot(...first.go), fromOutside = own.every(({ home }) => home) && !!body.seat && AXES.every(i => far > (body.seat?.[1][i] ?? 0) - (body.seat?.[0][i] ?? 0));
    return { ...body, parts: [...own, ...more].flatMap(({ parts }) => parts), rides: more, arrives: first.arrives || (!!body.nearer && (own.every(({ went }) => !went) || own.some(({ screw }) => screw) || fromOutside)) };
  });
}

export function crissCross(points: readonly Point[]): { row: boolean; across: boolean; suggested: number[] } {
  const n = points.length, order = points.map((_, i) => i), mean = (k: 0 | 1): number => points.reduce((sum, p) => sum + p[k], 0) / n, c: Point = [mean(0), mean(1)], away = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]), point = (i: number): Point => must(points[i], 'a pattern point');
  let sxx = 0, syy = 0, sxy = 0, radius = 0;
  for (const p of points) { const x = p[0] - c[0], y = p[1] - c[1]; sxx += x * x; syy += y * y; sxy += x * y; radius = Math.max(radius, Math.hypot(x, y)); }
  const half = (sxx + syy) / 2 / n, spread = Math.sqrt(((sxx - syy) / 2 / n) ** 2 + (sxy / n) ** 2), lies = Math.atan2(2 * sxy, sxx - syy) / 2, turned = points.map(([x, y]): Point => [x * Math.cos(lies) + y * Math.sin(lies), y * Math.cos(lies) - x * Math.sin(lies)]);
  const beside = turned.some((a, i) => turned.some((b, k) => k > i && Math.abs(a[0] - b[0]) < Math.abs(a[1] - b[1])));
  if (!beside && Math.sqrt(Math.max(0, half - spread)) < Math.max(2, 0.12 * Math.sqrt(Math.max(0, half + spread)))) return { row: true, across: true, suggested: order };
  if (n === 3) {
    const sides = ([[0, 1], [1, 2], [0, 2]] as const).map(ends => ({ ends, length: away(point(ends[0]), point(ends[1])) })).sort((a, b) => b.length - a.length), [long, one, two] = sides as [typeof sides[0], typeof sides[0], typeof sides[0]], corner = order.filter(i => !long.ends.some(end => end === i));
    if (Math.abs(one.length - two.length) > 0.05 * one.length || Math.abs(long.length - one.length * Math.SQRT2) > 0.05 * long.length) return { row: false, across: true, suggested: order };
    return { row: false, across: corner[0] === 2, suggested: [...long.ends, ...corner] };
  }
  const tol = Math.max(1, 0.1 * radius), central = order.filter(i => away(point(i), c) < 0.15 * radius), ring = order.filter(i => !central.includes(i)), circle = ring.length >= 6 && ring.every(i => away(point(i), c) > 0.9 * radius);
  const next = (done: readonly number[], left: readonly number[]): number[] => {
    const [x, y] = point(done.at(-1) ?? 0), off = (i: number): number => done.length % 2 ? away(point(i), [2 * c[0] - x, 2 * c[1] - y]) : circle && done.length ? -Math.min(...done.map(k => away(point(i), point(k)))) : 0, best = Math.min(...left.map(off));
    return left.filter(i => off(i) <= best + tol);
  };
  const left = [...ring], done: number[] = [];
  for (let [pick] = left; pick !== undefined; [pick] = next(done, left)) { done.push(pick); left.splice(left.indexOf(pick), 1); }
  return { row: false, across: ring.every((i, k) => next(ring.slice(0, k), ring.slice(k)).includes(i)), suggested: [...central, ...done] };
}

export interface Hole { bodies: Body[]; at: Vec; wide: number; holds: readonly string[] }
export function holesOf(bodies: readonly Body[]): Hole[] {
  return gathered(bodies, onOneLine).map(line => {
    const own = inTurn(line, mustGoFirst), { way = null, seat = null, head = seat } = own.at(-1) ?? {}, mid = head ? middle(head) : [0, 0, 0] as Vec, out = way && head ? reach(head, way)[0] - dot(mid, way) : 0;
    return { bodies: own, at: mid.map((v, i) => v + out * (way?.[i] ?? 0)) as Vec, wide: way && head ? widthOf(head, way) : 0, holds: own.flatMap(body => body.holds ?? []) };
  });
}

export const layersOf = ({ bodies }: Hole, plates: Iterable<Body>): Hole[] => [0, ...bodies.flatMap((body, i) => i && [...plates].some(plate => mustGoFirst(bodies[i - 1] as Body, plate) && mustGoFirst(plate, body)) ? [i] : [])].flatMap((from, k, cuts) => holesOf(bodies.slice(from, cuts[k + 1])));

const apart = (a: Hole, b: Hole): number => Math.hypot(...a.at.map((v, i) => v - (b.at[i] ?? 0)));
const isFar = (a: Hole, b: Hole, mm: number): boolean => Math.abs(apart(a, b) - mm) < 0.5;
export const isMotor = (own: readonly Hole[]): boolean => own.length === FULL ? own.some(one => isMotor(own.filter(hole => hole !== one))) : own.length === 3 && own.some(a => { const [b, c] = own.filter(hole => hole !== a) as [Hole, Hole]; return MOTORS_MM.some(mm => isFar(a, b, mm) && isFar(a, c, mm) && isFar(b, c, mm * Math.SQRT2)); });
const onPlane = (a: Hole, b: Hole): boolean => { const way = a.bodies[0]?.way; return !!way && Math.abs(dot(a.at, way) - dot(b.at, way)) <= PLANE_MM; };
export const bolted = ({ bodies }: Hole): boolean => bodies.some(({ screw }) => screw);
const alike = (a: Hole, b: Hole): boolean => { const [one, two] = [a.bodies[0], b.bodies[0]]; return !!one && !!two && sameWay(one, two) && Math.abs(a.wide - b.wide) < WIDE_MM && bolted(a) === bolted(b); };
const flat = (holes: readonly Hole[]): Point[] => { const [one, two] = planeOf(holes[0]?.bodies[0]?.way ?? [0, 0, 1]); return holes.map(({ at }) => [dot(at, one), dot(at, two)]); };
export function gathered<T extends object>(all: readonly T[], together: (a: T, b: T) => boolean): T[][] {
  const left = [...all], groups: T[][] = [];
  for (let first = left.shift(); first; first = left.shift()) {
    const group = [first];
    for (const one of group) for (const other of [...left]) if (together(one, other)) { group.push(other); left.splice(left.indexOf(other), 1); }
    groups.push(group);
  }
  return groups;
}
function shapesOf(all: readonly Hole[], level: (a: Hole, b: Hole) => boolean, facts = true): Hole[][] {
  const points = new Map(flat(all).map((at, i) => [all[i] as Hole, at])), from = ([x, y]: Point, hole: Hole): number => { const [u, v] = points.get(hole) as Point; return Math.hypot(u - x, v - y); };
  const pairs = all.length < 25 ? all.flatMap((a, i) => all.slice(i + 1).flatMap((b): { ends: Hole[]; mid: Point; wide: number }[] => { const [[x, y], [u, v]] = [points.get(a), points.get(b)] as [Point, Point]; return level(a, b) ? [{ ends: [a, b], mid: [(x + u) / 2, (y + v) / 2], wide: Math.hypot(x - u, y - v) }] : []; })) : [];
  const rounds = gathered(pairs, (a, b) => Math.abs(a.wide - b.wide) < LINE_MM && a.ends.every(one => b.ends.every(other => level(one, other))) && Math.hypot(a.mid[0] - b.mid[0], a.mid[1] - b.mid[1]) < LINE_MM / 2).flatMap(own => own[0] && own.length > 1 && new Set(own.flatMap(({ ends }) => ends)).size === 2 * own.length ? [{ ...own[0], own: own.flatMap(({ ends }) => ends) }] : []);
  const corners = pairs.flatMap(pair => all.flatMap(a => !pair.ends.includes(a) && pair.ends.every(end => level(a, end) && apart(a, end) < pair.wide) && isMotor([a, ...pair.ends]) && !rounds.some(({ own }) => [a, ...pair.ends].every(hole => own.includes(hole))) ? [{ ...pair, own: [a, ...pair.ends] }] : []));
  const others = (own: readonly Hole[]): Hole[] => all.filter(one => !own.includes(one) && own.every(hole => level(one, hole))), near = (own: readonly Hole[]): number => LINE_MM + Math.min(...own.flatMap(a => own.flatMap(b => a === b ? [] : apart(a, b))));
  const shapes = [...rounds, ...corners].filter(({ own, mid, wide }) => others(own).every(one => from(mid, one) > wide / 2 + LINE_MM));
  type Shape = typeof shapes[number];
  const factsOf = ({ bodies }: Hole): string[] => facts ? bodies.flatMap(({ holds = [], needs = [] }) => [...holds, ...needs]) : [], sharedBy = ([one, ...more]: readonly Hole[], of: (hole: Hole) => readonly string[]): number => one ? of(one).filter(part => more.every(hole => of(hole).includes(part))).length : 0;
  const alikeIn = (a: Shape, b: Shape): boolean => a.own.length === b.own.length && Math.abs(a.wide - b.wide) < WIDE_MM && Math.abs(near(a.own) - near(b.own)) < WIDE_MM, beside = ({ own }: Shape): Shape[] => shapes.filter(other => !other.own.some(hole => own.includes(hole)));
  const covers = (left: readonly Hole[]): Shape[][] => { const [hole] = left; return hole ? shapes.filter(({ own }) => own.includes(hole) && own.every(one => left.includes(one))).flatMap(shape => covers(left.filter(one => !shape.own.includes(one))).map(more => [shape, ...more])) : [[]]; };
  const whole = new Set(gathered(shapes, (a, b) => !beside(a).includes(b)).flatMap(own => { const holes = [...new Set(own.flatMap(shape => shape.own))], all = facts && sharedBy(holes, hole => hole.holds) ? [] : covers(holes); return all.length === 1 ? all.flat() : []; }));
  const surer = (shape: Shape, than: Shape): number => 1000 * sharedBy(shape.own, factsOf) + 100 * Number(whole.has(shape)) + (alikeIn(shape, than) ? 0 : 10 * Number(isMotor(shape.own)) + beside(shape).filter(other => alikeIn(shape, other)).length), strays = (shape: Shape): Hole[] => others(shape.own).filter(one => !beside(shape).some(({ own }) => own.includes(one)) && shape.own.some(hole => apart(hole, one) <= near(shape.own)));
  return shapes.flatMap(shape => shapes.every(other => other === shape || beside(shape).includes(other) || surer(shape, other) > surer(other, shape)) && (isMotor(shape.own) || strays(shape).length < shape.own.length) ? [shape.own] : []);
}
function cut(groups: readonly Hole[][], plates: Iterable<Body>): Hole[][] {
  const top = ({ bodies }: Hole): number => Math.min(...bodies.map(({ head, seat, way }) => { const box = head ?? seat; return box && way ? reach(box, way)[0] : 0; })), off = (one: Hole, all: readonly Hole[]): number => Math.min(...all.map(other => Math.abs(top(one) - top(other))));
  return [...plates].reduce<Hole[][]>((left, plate) => left.flatMap(own => {
    const [under, over] = [own.filter(({ bodies }) => bodies.every(body => mustGoFirst(body, plate))), own.filter(({ bodies }) => bodies.every(body => mustGoFirst(plate, body)))], first = own.filter(one => !over.includes(one) && (under.includes(one) || off(one, under) <= off(one, over)));
    return under.length && over.length ? [first, own.filter(one => !first.includes(one))] : [own];
  }), [...groups]);
}
export function patternsOf(holes: readonly Hole[], plates: Iterable<Body> = [], shaped = true): Hole[][] {
  const found = new Set<Hole[]>(), sides = new Map(holes.map(({ bodies }, i) => [holes[i] as Hole, [...plates].map(plate => Number(bodies.every(body => mustGoFirst(plate, body))) - Number(bodies.every(body => mustGoFirst(body, plate))))]));
  const level = (a: Hole, b: Hole): boolean => onPlane(a, b) && !sides.get(a)?.some((side, i) => side * (sides.get(b)?.[i] ?? 0) < 0), alone = (a: Hole, b: Hole): boolean => !!sides.get(a)?.some((side, i) => side > 0 && (sides.get(b)?.[i] ?? 0) <= 0);
  const places = gathered(holes, alike).flatMap(all => {
    const own = shaped ? shapesOf(all, level) : [], loose = all.filter(hole => !own.flat().includes(hole)), next = new Map(loose.map(hole => [hole, Math.min(...loose.flatMap(other => other !== hole && level(hole, other) ? apart(hole, other) : []))]));
    for (const one of own) found.add(one);
    return [...own, ...gathered(loose, (a, b) => level(a, b) && !(alone(a, b) && alone(b, a)) && apart(a, b) <= NEIGHBOUR * Math.min(next.get(a) ?? 0, next.get(b) ?? 0))];
  });
  const onePart = (a: Hole[], b: Hole[]): boolean => !found.has(a) && !found.has(b) && Math.min(a.length, b.length) < FULL && a.some(one => b.some(other => one.holds.length > 0 && one.holds.length === other.holds.length && one.holds.every(part => other.holds.includes(part)) && alike(one, other) && level(one, other)));
  const whole = gathered(places, onePart).map(own => own.flat().sort((a, b) => holes.indexOf(a) - holes.indexOf(b)));
  return cut(whole, plates).flatMap(part => whole.includes(part) ? [part] : patternsOf(part, [], shaped));
}
export const patternOrder = (pattern: readonly Hole[]): ReturnType<typeof crissCross> => crissCross(flat(pattern));
export function goesAcross(pattern: readonly Hole[], inPairs = true): boolean {
  const right = (holes: readonly Hole[]): boolean => holes.length < 3 || patternOrder(holes).across, held = [...new Set(pattern.flatMap(({ holds }) => holds))].map(part => pattern.filter(({ holds }) => holds.includes(part)));
  const [a, b, c, d, ...more] = pattern, twoPairs = inPairs && !!a && !!b && !!c && !!d && !more.length && !held.some(({ length }) => length > 2) && Math.max(apart(a, b), apart(c, d)) * NEIGHBOUR < Math.min(apart(a, c), apart(b, c));
  const whole = held.filter(own => !held.some(other => other.length > own.length && own.every(hole => other.includes(hole)))), inOneGo = (own: readonly Hole[]): boolean => pattern.indexOf(own.at(-1) as Hole) - pattern.indexOf(own[0] as Hole) < own.length;
  return right(pattern) || twoPairs || [whole, shapesOf(pattern, () => true, false).map(own => pattern.filter(hole => own.includes(hole)))].some(groups => new Set(groups.flat()).size >= Math.max(FULL, pattern.length - 1) && groups.every(own => right(own) && inOneGo(own)));
}

function fromOneEnd(pattern: readonly Hole[]): Hole[] {
  const points = flat(pattern), [x, y] = ([0, 1] as const).map(k => Math.max(...points.map(p => p[k])) - Math.min(...points.map(p => p[k]))) as [number, number], along = x >= y ? 0 : 1, at = (hole: Hole): number => (points[pattern.indexOf(hole)] as Point)[along], sorted = [...pattern].sort((a, b) => at(a) - at(b));
  return sorted.indexOf(pattern[0] as Hole) >= pattern.length / 2 ? sorted.reverse() : sorted;
}
function holeByHole(run: readonly Body[], patterns: readonly Hole[][], rows: (row: readonly Hole[]) => readonly Hole[]): Body[] {
  const own = patterns.filter(([hole]) => run.includes(hole?.bodies[0] as Body)), holes = own.flat().sort((a, b) => run.indexOf(a.bodies[0] as Body) - run.indexOf(b.bodies[0] as Body)), at = new Map(holes.map((hole, i) => [hole, i]));
  for (const pattern of own.map(all => holes.filter(hole => all.includes(hole)))) if (pattern.length > 2) {
    const { row, suggested } = patternOrder(pattern), each = new Set(pattern.map(({ bodies }) => bodies.map(({ listed }) => listed).join())).size === pattern.length, order = row ? rows(pattern) : goesAcross(pattern, each) || !pattern.every(bolted) ? pattern : suggested.map(i => pattern[i] as Hole), first = holes.indexOf(pattern[0] as Hole);
    const places = pattern.map((hole, i) => row || (each && order === pattern) || (pattern.length < FULL && !isMotor(pattern)) ? holes.indexOf(hole) : first + i / holes.length);
    order.forEach((hole, i) => { at.set(hole, places[i] ?? 0); });
  }
  return own.length ? holes.sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0)).flatMap(hole => hole.bodies) : [...run];
}

export const touches = (a: Body, b: Body): boolean => !!a.seat && !!b.seat && touch(a.seat, b.seat) && !(a.way && roundsApart(a.seat, b.seat, a.way));
export function boltsOf<T extends Body>(bodies: readonly T[]): T[][] {
  if (bodies[0]?.units?.some(unit => bodies.every(({ units }) => units?.includes(unit)))) return [[...bodies]];
  const screws = bodies.filter(({ screw, parts }) => screw && parts.length === 1), heldBy = new Map(bodies.map(body => {
    const near = screws.filter(screw => touches(body, screw) && !liesOver(body, screw)), above = screws.filter(screw => mustGoFirst(body, screw)), held = near.length || above.length > 1 ? near : above, own = held.filter(screw => inTheWay(body, screw));
    return [body, own.length ? own : held];
  })), covers = (a: T, b: T): boolean => liesOver(a, b) && !!heldBy.get(b)?.some(screw => liesOver(a, screw) && inTheWay(a, screw));
  return gathered(bodies, (a, b) => screws.includes(a) || screws.includes(b) ? !!(heldBy.get(a)?.includes(b) || heldBy.get(b)?.includes(a)) && (!screws.includes(a) || !screws.includes(b) || drivenInto(a, b) || drivenInto(b, a)) : touches(a, b) && !covers(a, b) && !covers(b, a));
}
export function platesOf(bodies: readonly Body[]): Set<Body> {
  return new Set(bodies.filter(body => bodies.some(other => other !== body && (onOneLine(body, other) ? isWide(body) && other.screw && mustGoFirst(other, body) && !bodies.some(screw => screw.screw && onOneLine(body, screw) && mustGoFirst(body, screw)) : isNeeded(body, other) || ((other.screw || !bodies.some(screw => screw.screw && onOneLine(body, screw))) && inTheWay(body, other) && isWide(body) && areaOf(body) > WIDER * areaOf(other) && offLine((body.head ?? body.seat) as Outline, other.seat as Outline, body.way as Vec) > LINE_MM)))));
}
export function oneByOne(bodies: readonly Body[], rows: (row: readonly Hole[]) => readonly Hole[] = row => row): Body[] {
  const plates = platesOf(bodies), turns = inTurn(bodies, mustGoFirst), last = (own: readonly Body[]): number => Math.max(...own.map(body => bodies.indexOf(body))), out: Body[][] = [[]], before = (a: readonly Body[], b: readonly Body[]): boolean => a !== b && a.some(one => b.some(other => mustGoFirst(one, other)));
  const patterns = patternsOf(holesOf(turns.filter(body => !plates.has(body))).flatMap(hole => layersOf(hole, plates)), plates), all = patterns.map(pattern => pattern.flatMap(hole => hole.bodies)), loose = !plates.size && !all.some(a => all.some(b => before(a, b)));
  const blocks = [...[...plates].map(plate => [plate]), ...(loose ? [turns] : all)].sort((a, b) => last(a) - last(b));
  for (const own of inTurn(blocks, before)) if (plates.has(own[0] as Body)) out.push(own, []); else out.at(-1)?.push(...own);
  return inTurn(out.flatMap(run => holeByHole(run, patterns, rows)), mustGoFirst);
}

export function slotsOf(page: BuildPage, bodies: readonly Body[]): Body[][] {
  const far = ({ parts: [part = ''] }: Body): number => off(page.end(part).at, page.start(part)), named: Body[][] = page.order.map(parts => { const own = new Set(parts); return bodies.filter(body => body.parts.some(part => own.has(part))); }).filter(slot => slot.length > 0), taken = new Set(named.flat()), rest = bodies.filter(body => !taken.has(body)).sort((a, b) => a.listed - b.listed), idle = rest.filter(body => !body.arrives && !rest.some(other => other !== body && (mustGoFirst(other, body) || (other.arrives && mustGoFirst(body, other))))), home = idle.filter(({ nearer }) => nearer).sort((a, b) => far(a) - far(b));
  const there = home.length > AT_ONCE || home.some(body => home.some(other => other !== body && inTheWay(body, other))) ? idle.filter(body => !home.includes(body)) : idle;
  return [...named, ...(there.length ? [there] : []), ...oneByOne([...home, ...rest.filter(body => !home.includes(body))].filter(body => !there.includes(body)), fromOneEnd).map(body => [body])];
}

export interface Wait { group: number; offset: number; stands: number[]; behind: Set<Body> }
export function waitsOf(slots: readonly (readonly Body[])[]): Map<Body, Wait> {
  const waits = new Map<Body, Wait>(), slotOf = new Map(slots.flatMap((slot, n) => slot.map(body => [body, n] as const)));
  let groups = 0;
  slots.forEach((slot, n) => { for (const body of slot) {
    const next = slots.slice(0, n).flat().filter(other => inTheWay(other, body)), behind = new Set(next.flatMap(other => [...waits.get(other)?.behind ?? [], other])), { aim = body.way, starts } = body, front = aim && starts ? reach(starts, aim)[1] : 0, gap = body.gap ?? GAP_MM;
    const further = (other: Body): number => { const clear = aim && other.starts ? reach(other.starts, aim)[0] - front : 0; return body.gap === null && standsClear(clear) ? 0 : Math.max(0, gap - clear); };
    const need = (k: number): number => Math.max(0, ...next.flatMap(other => (slotOf.get(other) ?? 0) >= k ? [(waits.get(other)?.stands[k] ?? 0) + further(other)] : [])), stands = [need(0)];
    for (let k = 1; k <= n; k++) { const before = stands[k - 1] ?? 0; stands.push(gap > 0 && slots[k - 1]?.some(other => behind.has(other)) ? Math.max(need(k), before - gap) : before); }
    waits.set(body, { group: waits.get(next[0] as Body)?.group ?? groups++, offset: stands[0] ?? 0, stands, behind });
  } });
  return waits;
}
