import { must } from './checked.js';
import { SEATED, type BuildPage, type PartState, type Quat, type Vec } from './guide.js';
import { beforePage } from './guide-past.js';
import { dot, inOneChannel, joined, middle, onAxis, planeOf, reach, roundsApart, sidesOf, touch, TOUCH_MM, widthOf, type Outline } from './outlines.js';

export const GAP_MM = 12;
export const standsClear = (mm: number): boolean => mm > 1.95;
const LINE_MM = 1, SLIP_MM = 5, ALONG = 0.98, PLANE_MM = 6, WIDE_MM = 0.2, WIDER = 1.2, THIN = 4, FULL = 4, NEIGHBOUR = 2.5, MOTORS_MM = [26, 31, 47.14];

export type BoxOf = (part: string, at: PartState) => Outline | null;
type Point = readonly [number, number];
export interface Body {
  parts: string[]; arrives: boolean; nearer?: boolean; screw: boolean; listed: number;
  way: Vec | null; aim?: Vec | null; seat: Outline | null; starts: Outline | null; head?: Outline | null; gap: number | null;
  holds?: readonly string[]; needs?: readonly string[]; stud?: boolean;
}

const AXES = [0, 1, 2] as const;
const swings = (turn: readonly (Quat | null)[] | undefined): boolean => !!turn && turn.some(at => JSON.stringify(at) !== JSON.stringify(turn[0]));
function comesHome(own: readonly { home: boolean; nearer: boolean; screw: boolean; went: boolean; go: Vec; seat: Outline | null }[]): boolean {
  const seat = own.reduce<Outline | null>((box, row) => joined(box, row.seat), null), far = Math.hypot(...own[0]?.go ?? [0]);
  return own.every(({ nearer }) => nearer) && (own.every(({ went }) => !went) || own.some(({ screw }) => screw) || (own.every(({ home }) => home) && !!seat && AXES.every(i => far > (seat[1][i] ?? 0) - (seat[0][i] ?? 0))));
}
const sameWay = (a: Body, b: Body): a is Body & { way: Vec } => !!a.way && !!b.way && dot(a.way, b.way) > ALONG;
const inside = (a: Outline, b: Outline, way: Vec, through: boolean): boolean => {
  const [[backA, frontA], [backB, frontB]] = [reach(a, way), reach(b, way)], pierced = (frontA - frontB > TOUCH_MM && backB - backA > TOUCH_MM) || (frontB - frontA > TOUCH_MM && backA - backB > TOUCH_MM);
  return Math.min(frontA, frontB) - Math.max(backA, backB) > Math.min(frontA - backA, frontB - backB) / 2 && (through || !pierced);
};
const flatOn = (seat: Outline, way: Vec): boolean => { const [back, front] = reach(seat, way); return front - back < widthOf(seat, way) / 2; };
export const onOneLine = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && onAxis(a.seat, b.seat, a.way);
export const fromAside = (screw: Body, flat: Body): boolean => {
  const { way, seat } = screw, { seat: own } = flat;
  return screw.screw && !flat.screw && !!way && !!flat.way && !!seat && !!own && Math.abs(dot(way, flat.way)) <= ALONG && onAxis(seat, own, way) && flatOn(own, way);
};
export const inTheWay = (a: Body, b: Body): boolean => sameWay(a, b) && !!a.seat && !!b.seat && inOneChannel(a.seat, b.seat, a.way);
export const isNeeded = (part: Body, screw: Body): boolean => !!screw.needs?.some(id => part.parts.includes(id));
export function mustGoFirst(a: Body, b: Body): boolean {
  if (isNeeded(a, b) || !sameWay(a, b) || !a.seat || !b.seat || !(onAxis(a.seat, b.seat, a.way) || inOneChannel(a.seat, b.seat, a.way))) return isNeeded(a, b);
  const [back, front] = reach(a.seat, a.way), [top, tip] = reach(b.seat, a.way), through = tip > front + TOUCH_MM, under = back - top;
  if (back > tip - TOUCH_MM || top > front - TOUCH_MM || (through && b.stud)) return back > tip - TOUCH_MM;
  if (b.screw) return through ? under > -TOUCH_MM : under > TOUCH_MM && !a.screw;
  return through && under > TOUCH_MM && under < widthOf(b.seat, a.way) && front - back < widthOf(a.seat, a.way) / THIN && onAxis(a.seat, b.seat, a.way);
}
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

export const longest = (boxes: readonly (Outline | null)[], way: Vec | null): Outline | null => boxes.reduce((best, box) => { const [one, two] = [best, box].map(own => { const [back, front] = own && way ? reach(own, way) : [0, 0]; return front - back; }) as [number, number]; return two > one ? box : best; }, boxes[0] ?? null);
export const stillAt = (page: BuildPage, goes = new Set(page.moving)): Vec[] =>
  [SEATED.at, ...(page.page.lay ?? []).flatMap(({ of }) => { const still = page.guide.parts(of).find(part => !goes.has(part)); return still === undefined ? [] : [page.start(still).at]; })];
const offHome = (stands: readonly Vec[], { at }: PartState): number => Math.min(...stands.map(still => Math.hypot(...still.map((v, i) => v - (at[i] ?? 0)))));
const along = (from: Vec, to: Vec): Vec | null => { const way = to.map((v, i) => v - (from[i] ?? 0)) as Vec, far = Math.hypot(...way); return far > 1e-3 ? way.map(v => v / far) as Vec : null; };
export function bodiesOf(page: BuildPage, boxOf: BoxOf): Body[] {
  const { last, there, went, units } = beforePage(page), named = new Map(page.order.flatMap((parts, slot) => parts.map(part => [part, slot] as const))), listed = new Map<string, number>();
  page.moves.forEach((move, i) => { for (const part of move.parts) if (!listed.has(part)) listed.set(part, i); });
  const stands = stillAt(page), rows = [...new Set(page.moving)].map((part, at) => {
    const moves = page.movesOf(part), lines = moves.filter(({ turn }) => !turn), start = page.start(part), end = page.end(part), way = along(lines.at(-1)?.from ?? start.at, end.at), off = offHome(stands, end);
    return {
      part, at, moves, legs: lines.length, go: end.at.map((v, i) => v - (start.at[i] ?? 0)) as Vec, around: moves.find(({ turn, about }) => !turn && about)?.about?.join(), screw: moves.some(({ how }) => how.screw), slot: named.get(part), seen: last.has(part), went: went.has(part), units: units.get(part) ?? [], there: there.has(part), home: off < 0.01, nearer: off < offHome(stands, start) - 0.01, cart: moves.find(move => move.cart)?.cart ?? listed.get(part), seat: boxOf(part, end), starts: boxOf(part, start), way, aim: along(start.at, lines[0]?.to ?? end.at),
      path: JSON.stringify(moves.filter(move => move.from ?? swings(move.turn)).map(({ start: from, ms, turn, about }) => [from, ms, turn, turn && about])),
    };
  });
  type Row = typeof rows[number];
  for (const row of rows) if (row.legs > 1 && rows.some(({ went, screw, path, seat }) => went && !screw && path !== row.path && !!seat && !!row.seat && touch(seat, row.seat))) row.nearer = false;
  const slip = (a: Row, b: Row): number => Math.hypot(...a.go.map((v, i) => v - (b.go[i] ?? 0))), oneCart = (a: Row, b: Row): boolean => a.slot === b.slot && a.cart === b.cart && a.path === b.path && slip(a, b) < 0.05;
  const oneThing = (a: Row, b: Row): boolean => {
    if (a.slot !== b.slot || a.there !== b.there) return false;
    const along = oneCart(a, b);
    if (along && a.around !== undefined && a.around === b.around) return true;
    if (a.screw && b.screw && !(a.seat && b.seat && a.way && inOneChannel(a.seat, b.seat, a.way))) return false;
    if (a.units.some(unit => b.units.includes(unit))) return slip(a, b) < SLIP_MM;
    if (!a.seat || !b.seat || !touch(a.seat, b.seat) || (a.way && roundsApart(a.seat, b.seat, a.way))) return !a.seat && !b.seat && a.cart === b.cart;
    if (a.seen && b.seen && (a.went || b.went)) return slip(a, b) < SLIP_MM;
    if (!along || a.screw || b.screw) return false;
    return !a.way || !onAxis(a.seat, b.seat, a.way) || inside(a.seat, b.seat, a.way, a.slot !== undefined);
  };
  const things = gathered(rows, (a, b) => a.path === b.path && oneThing(a, b)), carts = gathered(things.filter(own => !own.some(({ screw }) => screw)).flat().filter(({ there, went }) => there || went), oneCart).filter(cart => cart.some(({ went, nearer }) => went || !nearer));
  return gathered(things, (a, b) => carts.some(cart => [a, b].every(own => own.some(row => cart.includes(row))))).map(all => {
    const own = all.flat().sort((a, b) => a.at - b.at), first = own[0] as Row, gaps = own.flatMap(({ moves }) => moves.flatMap(({ how }) => how.gap ?? [])), seat = own.reduce<Outline | null>((box, row) => joined(box, row.seat), null);
    return { parts: own.map(({ part }) => part), arrives: !first.there || comesHome(own), nearer: own.every(({ nearer }) => nearer), screw: own.some(({ screw }) => screw), listed: Math.min(...own.map(({ part }) => listed.get(part) ?? 0)), way: first.way, aim: first.aim, seat, head: longest(own.map(row => row.seat), first.way), starts: own.reduce<Outline | null>((box, { starts }) => joined(box, starts), null), gap: gaps.length ? Math.max(...gaps) : null };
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
  const lines: Body[][] = [];
  for (const body of bodies) { const line = lines.find(([first]) => first && onOneLine(first, body)); if (line) line.push(body); else lines.push([body]); }
  return lines.map(line => {
    const own = inTurn(line, mustGoFirst), { way = null, seat = null, head = seat } = own.at(-1) ?? {}, mid = head ? middle(head) : [0, 0, 0] as Vec, out = way && head ? reach(head, way)[0] - dot(mid, way) : 0;
    return { bodies: own, at: mid.map((v, i) => v + out * (way?.[i] ?? 0)) as Vec, wide: way && head ? widthOf(head, way) : 0, holds: own.flatMap(body => body.holds ?? []) };
  });
}

const apart = (a: Hole, b: Hole): number => Math.hypot(...a.at.map((v, i) => v - (b.at[i] ?? 0)));
export const onMotor = (a: Hole, b: Hole): boolean => MOTORS_MM.some(mm => Math.abs(apart(a, b) - mm) < 0.5);
const level = (a: Hole, b: Hole): boolean => { const way = a.bodies[0]?.way; return !!way && Math.abs(dot(a.at, way) - dot(b.at, way)) <= PLANE_MM; };
export const bolted = ({ bodies }: Hole): boolean => bodies.some(({ screw }) => screw);
const alike = (a: Hole, b: Hole): boolean => { const [one, two] = [a.bodies[0], b.bodies[0]]; return !!one && !!two && sameWay(one, two) && Math.abs(a.wide - b.wide) < WIDE_MM && bolted(a) === bolted(b); };
const rectangle = ([a, b]: readonly Hole[], [c, d]: readonly Hole[]): boolean => !!a && !!b && !!c && !!d && alike(a, c) && level(a, c) && [apart(a, b) - apart(c, d), apart(a, c) - apart(b, d), apart(a, d) - apart(b, c)].every(off => Math.abs(off) < LINE_MM);
const flat = (holes: readonly Hole[]): Point[] => { const [one, two] = planeOf(holes[0]?.bodies[0]?.way ?? [0, 0, 1]); return holes.map(({ at }) => [dot(at, one), dot(at, two)]); };
function gathered<T extends object>(all: readonly T[], together: (a: T, b: T) => boolean): T[][] {
  const left = [...all], groups: T[][] = [];
  for (let first = left.shift(); first; first = left.shift()) {
    const group = [first];
    for (const one of group) for (const other of [...left]) if (together(one, other)) { group.push(other); left.splice(left.indexOf(other), 1); }
    groups.push(group);
  }
  return groups;
}
function ownParts(place: Hole[], found: Set<Hole[]>): Hole[][] {
  const shaped = (own: Hole[]): boolean => {
    const [a, b, c, d] = own as [Hole, Hole, Hole, Hole?], far = d ? apart(a, d) : apart(b, c);
    return (d ? rectangle([a, b], [c, d]) : !patternOrder(own).across) && ((onMotor(a, b) && onMotor(a, c)) || place.every(other => own.includes(other) || own.every(one => apart(one, other) > far)));
  };
  const sets = [FULL, 3].reduce<Hole[][]>((all, size) => place.length < size ? all : [...all, ...place.map(hole => [...place].sort((a, b) => apart(hole, a) - apart(hole, b)).slice(0, size)).filter(own => !own.some(hole => all.flat().includes(hole)) && shaped(own))], []);
  const same = (a: Hole[], b: Hole[]): boolean => a.every(hole => b.includes(hole)), own = sets.filter((one, i) => sets.findIndex(other => same(one, other)) === i && sets.every(other => same(one, other) || !other.some(hole => one.includes(hole))));
  for (const one of own) found.add(one);
  const rest = place.filter(hole => !own.flat().includes(hole));
  return rest.length ? [...own, rest] : own;
}
function cut<T>(groups: readonly T[][], plates: Iterable<Body>, of: (one: T) => readonly Body[]): T[][] {
  let left = [...groups];
  for (const plate of plates) left = left.flatMap(own => {
    const under = own.filter(one => of(one).every(body => mustGoFirst(body, plate)));
    return under.length && own.some(one => of(one).every(body => mustGoFirst(plate, body))) ? [under, own.filter(one => !under.includes(one))] : [own];
  });
  return left;
}
export function patternsOf(holes: readonly Hole[], plates: Iterable<Body> = []): Hole[][] {
  const found = new Set<Hole[]>(), inOrder = (own: Hole[][]): Hole[] => own.flat().sort((a, b) => holes.indexOf(a) - holes.indexOf(b));
  const places = gathered(holes, alike).flatMap(own => {
    const next = new Map(own.map(hole => [hole, Math.min(...own.flatMap(other => other !== hole && level(hole, other) ? apart(hole, other) : []))]));
    return gathered(own, (a, b) => level(a, b) && apart(a, b) <= NEIGHBOUR * Math.min(next.get(a) ?? 0, next.get(b) ?? 0)).flatMap(place => ownParts(place, found));
  });
  const onePart = (a: Hole[], b: Hole[]): boolean => !found.has(a) && !found.has(b) && Math.min(a.length, b.length) < FULL && a.some(one => b.some(other => one.holds.some(part => other.holds.includes(part)) && alike(one, other) && level(one, other)));
  const out = gathered(places, onePart).map(inOrder), faces = (pair: Hole[]): Hole[][] => out.filter(other => other !== pair && pair.length + other.length === 4 && other.length === 2 && rectangle(pair, other));
  return cut(gathered(out, (a, b) => faces(a)[0] === b && faces(a).length === 1 && faces(b).length === 1).map(inOrder), plates, ({ bodies }) => bodies);
}
export const patternOrder = (pattern: readonly Hole[]): ReturnType<typeof crissCross> => crissCross(flat(pattern));
export function goesAcross(pattern: readonly Hole[]): boolean {
  const right = (holes: readonly Hole[]): boolean => holes.length < 3 || patternOrder(holes).across, held = [...new Set(pattern.flatMap(({ holds }) => holds))].map(part => pattern.filter(({ holds }) => holds.includes(part)));
  const [a, b, c, d, ...more] = pattern, twoPairs = !!a && !!b && !!c && !!d && !more.length && !held.some(({ length }) => length > 2) && Math.max(apart(a, b), apart(c, d)) * NEIGHBOUR < Math.min(apart(a, c), apart(b, c));
  const whole = held.filter(own => !held.some(other => other.length > own.length && own.every(hole => other.includes(hole)))), inOneGo = (own: readonly Hole[]): boolean => pattern.indexOf(own.at(-1) as Hole) - pattern.indexOf(own[0] as Hole) < own.length;
  return right(pattern) || twoPairs || (new Set(whole.flat()).size >= Math.max(FULL, pattern.length - 1) && whole.every(own => right(own) && inOneGo(own)));
}

function fromOneEnd(pattern: readonly Hole[]): Hole[] {
  const points = flat(pattern), [x, y] = ([0, 1] as const).map(k => Math.max(...points.map(p => p[k])) - Math.min(...points.map(p => p[k]))) as [number, number], along = x >= y ? 0 : 1, at = (hole: Hole): number => (points[pattern.indexOf(hole)] as Point)[along], sorted = [...pattern].sort((a, b) => at(a) - at(b));
  return sorted.indexOf(pattern[0] as Hole) >= pattern.length / 2 ? sorted.reverse() : sorted;
}
function holeByHole(bodies: readonly Body[], rows: (row: readonly Hole[]) => readonly Hole[]): Body[] {
  const holes = holesOf(bodies), out = [...holes];
  for (const pattern of patternsOf(holes)) if (pattern.length > 2) {
    const { row, suggested } = patternOrder(pattern), order = row ? rows(pattern) : goesAcross(pattern) || !pattern.every(bolted) ? pattern : suggested.map(i => pattern[i] as Hole);
    pattern.map(hole => holes.indexOf(hole)).forEach((at, i) => { out[at] = order[i] as Hole; });
  }
  return out.flatMap(hole => hole.bodies);
}

export const touches = (a: Body, b: Body): boolean => !!a.seat && !!b.seat && touch(a.seat, b.seat) && !(a.way && roundsApart(a.seat, b.seat, a.way));
export function boltsOf(bodies: readonly Body[]): Body[][] {
  const screws = bodies.filter(({ screw, parts }) => screw && parts.length === 1), covers = new Set<Body>(), rest: Body[] = [];
  let bolts: Body[][] = screws.map(screw => [screw]);
  const join = (own: readonly Body[], to: readonly Body[][]): void => { if (to[0] && to.length === 1) to[0].push(...own); else bolts = [...bolts.filter(bolt => !to.includes(bolt)), [...own, ...to.flat()]]; };
  for (const body of bodies) if (!screws.includes(body)) {
    const near = screws.filter(screw => touches(body, screw)), held = near.filter(screw => !mustGoFirst(screw, body)), own = held.filter(screw => inTheWay(body, screw));
    if (held.length) join([body], bolts.filter(bolt => (own.length === 1 ? own : held).some(screw => bolt.includes(screw)))); else rest.push(body);
    if (!held.length && screws.filter(screw => mustGoFirst(screw, body)).length > 1) covers.add(body);
  }
  for (const group of gathered(rest, touches)) join(group, group.some(body => covers.has(body)) ? [] : bolts.filter(bolt => bolt.some(piece => group.some(body => touches(body, piece)))));
  return bolts;
}
export function platesOf(bodies: readonly Body[]): Set<Body> {
  const size = ({ seat, way }: Body): number => { const [x, y] = seat && way ? sidesOf(seat, way) : [0, 0]; return x * y; }, wide = ({ screw, head, seat, way }: Body): boolean => { const own = head ?? seat; return !screw || (!!own && !!way && flatOn(own, way)); };
  return new Set(bodies.filter(body => bodies.some(other => other !== body && (onOneLine(body, other) ? wide(body) && other.screw && mustGoFirst(other, body) : isNeeded(body, other) || (inTheWay(body, other) && wide(body) && size(body) > WIDER * size(other))))));
}
export function oneByOne(bodies: readonly Body[], rows: (row: readonly Hole[]) => readonly Hole[] = row => row): Body[] {
  const plates = platesOf(bodies), turns = inTurn(bodies, mustGoFirst), last = (own: readonly Body[]): number => Math.max(...own.map(body => bodies.indexOf(body))), out: Body[][] = [[]];
  const patterns = plates.size ? patternsOf(holesOf(turns.filter(body => !plates.has(body))), plates).map(pattern => pattern.flatMap(hole => hole.bodies)) : [turns];
  const blocks = cut([...[...plates].map(plate => [plate]), ...patterns], plates, body => [body]).sort((a, b) => last(a) - last(b));
  for (const own of inTurn(blocks, (a, b) => a.some(one => b.some(other => mustGoFirst(one, other))))) if (plates.has(own[0] as Body)) out.push(own, []); else out.at(-1)?.push(...own);
  return inTurn(out.flatMap(run => holeByHole(run, rows)), mustGoFirst);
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
    const next = slots.slice(0, n).flat().filter(other => inTheWay(other, body)), behind = new Set(next.flatMap(other => [...waits.get(other)?.behind ?? [], other])), { aim = body.way, starts } = body, front = aim && starts ? reach(starts, aim)[1] : 0, gap = body.gap ?? GAP_MM;
    const further = (other: Body): number => { const clear = aim && other.starts ? reach(other.starts, aim)[0] - front : 0; return body.gap === null && standsClear(clear) ? 0 : Math.max(0, gap - clear); };
    const need = (k: number): number => Math.max(0, ...next.flatMap(other => (slotOf.get(other) ?? 0) >= k ? [(waits.get(other)?.stands[k] ?? 0) + further(other)] : [])), stands = [need(0)];
    for (let k = 1; k <= n; k++) { const before = stands[k - 1] ?? 0; stands.push(gap > 0 && slots[k - 1]?.some(other => behind.has(other)) ? Math.max(need(k), before - gap) : before); }
    waits.set(body, { group: waits.get(next[0] as Body)?.group ?? groups++, offset: stands[0] ?? 0, stands, behind });
  } });
  return waits;
}
