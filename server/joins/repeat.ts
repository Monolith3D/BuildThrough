import { viewOf, type Arrival, type GraphModel, type Instance, type NodeModel, type SampleModel } from './resolve.ts';
import { registryRow, type Project } from './project.ts';
import { geometryMeshes, type GeometryMeshes } from './mesh_library.ts';
import type { Mat } from '../numeric.ts';
import { boxDistance, boxVolume, cross, dot, invertRigid, len, mul, sub, transformDir, transformPoint, unit, type Box, type Vec3 } from './vec.ts';
import { at, numAt } from '../checked.ts';
import { into, isStandIn, memoWeak, occName, pushTo, realOf, sha256, toolOf } from './util.ts';
import { inspectsUnit, presentationOf } from './model.ts';

type Point2 = [number, number];
type Polygon2 = Point2[];
interface Triangle { points: [Vec3, Vec3, Vec3]; normal: Vec3 }
const PRECISION_MM = 1e-5;
const MAX_WORK = 8_000_000;
const MAX_PIECES = 4096;
const MAX_MEMOS = 2048;
const POSITION_MM = 0.1;
const ANGLE_RAD = Math.PI / 180;
const CONTACT_MM = 0.05;
const DIRECTIONS: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const symmetryLibs = new WeakMap<Project, { mesh: GeometryMeshes | null; matches: Map<string, boolean> }>();

const cross2 = (a: Point2, b: Point2, p: Point2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const polyArea = (poly: Polygon2): number => Math.abs(poly.reduce((n, a, i) => {
  const b = at(poly, (i + 1) % poly.length);
  return n + a[0] * b[1] - a[1] * b[0];
}, 0)) / 2;

function splitPoly(poly: Polygon2, a: Point2, b: Point2, sign: number): { inside: Polygon2; outside: Polygon2 } {
  const inside: Polygon2 = [], outside: Polygon2 = [];
  poly.forEach((p, i) => {
    const q = at(poly, (i + 1) % poly.length);
    const d = sign * cross2(a, b, p);
    const e = sign * cross2(a, b, q);
    const pin = d >= 0;
    const qin = e >= 0;
    (pin ? inside : outside).push(p);
    if (pin !== qin) {
      const t = d / (d - e);
      const hit: Point2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      inside.push(hit);
      outside.push(hit);
    }
  });
  return { inside, outside };
}

function subtractTri(poly: Polygon2, triangle: Polygon2): Polygon2[] {
  const pieces: Polygon2[] = [];
  const sign = cross2(at(triangle, 0), at(triangle, 1), at(triangle, 2)) >= 0 ? 1 : -1;
  let remaining = poly;
  for (let i = 0; i < 3 && remaining.length >= 3; i++) {
    const part = splitPoly(remaining, at(triangle, i), at(triangle, (i + 1) % 3), sign);
    if (part.outside.length >= 3 && polyArea(part.outside) > 1e-12) pieces.push(part.outside);
    remaining = part.inside;
  }
  return pieces;
}

function placedTriangles(raw: Float64Array, matrix: Mat): Triangle[] {
  const out: Triangle[] = [];
  for (let i = 0; i < raw.length; i += 9) {
    const pt = (n: number): Vec3 => transformPoint(matrix, [raw[i + n * 3] ?? NaN, raw[i + n * 3 + 1] ?? NaN, raw[i + n * 3 + 2] ?? NaN]);
    const points: [Vec3, Vec3, Vec3] = [pt(0), pt(1), pt(2)];
    if (points.some(p => p.some(v => !Number.isFinite(v)))) return [];
    const normal = cross(sub(points[1], points[0]), sub(points[2], points[0]));
    const length = len(normal);
    if (length > 1e-10) out.push({ points, normal: normal.map(v => v / length) as Vec3 });
  }
  return out;
}

function pointTriangleDistance(p: Point2, triangle: Polygon2): number {
  const sides = triangle.map((a, i) => cross2(a, at(triangle, (i + 1) % 3), p));
  if (sides.every(v => v >= 0) || sides.every(v => v <= 0)) return 0;
  return Math.min(...triangle.map((a, i) => {
    const b = at(triangle, (i + 1) % 3);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const sq = dx * dx + dy * dy;
    const t = sq ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / sq)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }));
}

const facedPoints = new WeakMap<Float64Array, Float64Array>();
const facesOnly = (raw: Float64Array): Float64Array => raw.filter((_, i, all) => {
  const n = i - i % 9, p = (k: number): Vec3 => [all[n + k] ?? NaN, all[n + k + 1] ?? NaN, all[n + k + 2] ?? NaN];
  return !(len(cross(sub(p(3), p(0)), sub(p(6), p(0)))) <= 1e-10);
});
function sameReach(points: Float64Array, left: Mat, right: Mat): boolean {
  const reach = (row: number[]): [number, number] => {
    const [a = 0, b = 0, c = 0, d = 0] = row;
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < points.length; i += 3) {
      const v = a * (points[i] as number) + b * (points[i + 1] as number) + c * (points[i + 2] as number) + d;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return [min, max];
  };
  return [0, 1, 2].every(axis => {
    const [min, max] = reach(at(left, axis)), [low, high] = reach(at(right, axis));
    return Math.abs(min - low) <= PRECISION_MM && Math.abs(max - high) <= PRECISION_MM;
  });
}

function surfaceEquivalent(raw: Float64Array, left: Mat, right: Mat): boolean {
  if (!raw.length || raw.length % 9 || !sameReach(memoWeak(facedPoints, raw, () => facesOnly(raw)), left, right)) return false;
  const a = placedTriangles(raw, left), b = placedTriangles(raw, right);
  if (!a.length || !b.length) return false;
  let work = 0;
  const covers = (source: Triangle[], target: Triangle[]): boolean => source.every(s => {
    const abs = s.normal.map(Math.abs);
    const axis = abs.indexOf(Math.max(...abs));
    const project = (p: Vec3): Point2 => p.filter((_, i) => i !== axis) as Point2;
    const coplanar: Polygon2[] = [];
    let pieces: Polygon2[] = [s.points.map(project)];
    for (const t of target) {
      if (++work > MAX_WORK) return false;
      if (Math.abs(Math.abs(dot(s.normal, t.normal)) - 1) > 1e-7 || t.points.some(p => Math.abs(dot(s.normal, sub(p, s.points[0]))) > PRECISION_MM)) continue;
      const other = t.points.map(project);
      coplanar.push(other);
      pieces = pieces.flatMap(p => subtractTri(p, other));
      if (pieces.length > MAX_PIECES) return false;
      if (!pieces.length) return true;
    }
    return pieces.every(poly => coplanar.some(other => poly.every(p => ++work <= MAX_WORK && pointTriangleDistance(p, other) <= PRECISION_MM)));
  });
  return covers(a, b) && covers(b, a);
}

export function sameGeometryPlacement(project: Project, geometry: string, left: Mat, right: Mat): boolean {
  const library = memoWeak(symmetryLibs, project, () => {
    let mesh: GeometryMeshes | null = null;
    try {
      const row = registryRow(project.dataset, project.root);
      if (row.manifest && row.lib) mesh = geometryMeshes(project, row.manifest, row.lib);
    } catch {}
    return { mesh, matches: new Map() };
  });
  if (!library.mesh) return false;
  const key = geometry + '|' + JSON.stringify(mul(invertRigid(left), right));
  const known = library.matches.get(key);
  if (known !== undefined) return known;
  const mesh = library.mesh(geometry);
  const same = !!mesh && surfaceEquivalent(mesh.tris, left, right);
  if (library.matches.size >= MAX_MEMOS) {
    const first = library.matches.keys().next().value;
    if (first !== undefined) library.matches.delete(first);
  }
  library.matches.set(key, same);
  return same;
}

export const repeatPartType = (model: Pick<GraphModel, 'project'>, id: string): string => {
  const tool = toolOf(id), body = model.project.occ.get(realOf(id))?.geomId;
  return body ? (tool ? `${body}~${tool}` : body) : id;
};

export interface Witness { of: string; mapping: Map<string, string> }
export interface Copies {
  instances: Map<string, Witness>;
  windows: Map<string, Witness>;
  classes: Map<string, string[][]>
}
export const instanceKey = (join: string, instance: string): string => `${join}|${instance}`;
export const windowKey = (join: string, instance: string, order: number): string => `${join}|${instance}|${order}`;

function arrivalOf(sm: SampleModel, join: string, part: string): Arrival | null {
  for (let i = sm.walk.indexOf(join); i >= 0; i--) for (const inst of sm.nodes.get(at(sm.walk, i))?.instances ?? []) {
    const arrival = inst.arrivals.find(a => a.occ.includes(part) && !a.unit);
    if (arrival) return arrival;
  }
  return null;
}

function mainPart(model: GraphModel, parts: readonly string[]): string {
  const structural = parts.filter(p => !model.project.occ.get(p)?.fastener);
  const volume = (p: string): number => {
    const box = model.project.occ.get(p)?.local ?? model.project.occ.get(p)?.box;
    return box ? boxVolume(box) : 0;
  };
  return [...structural].sort((a, b) => volume(b) - volume(a) || (a < b ? -1 : 1))[0] ?? parts[0] ?? '';
}

const angleMatches = (a: Vec3, b: Vec3): boolean => len(sub(unit(a), unit(b))) <= 2 * Math.sin(ANGLE_RAD / 2);
const samePosition = (m: Mat, n: Mat): boolean => len(sub([numAt(at(m, 0), 3), numAt(at(m, 1), 3), numAt(at(m, 2), 3)], [numAt(at(n, 0), 3), numAt(at(n, 1), 3), numAt(at(n, 2), 3)])) <= POSITION_MM;
const sameOrientation = (m: Mat, n: Mat): boolean => DIRECTIONS.every(axis => angleMatches(transformDir(m, axis), transformDir(n, axis)));
const sameSeatOf = (m: Mat, n: Mat | undefined): boolean => !!n && samePosition(m, n) && sameOrientation(m, n);

export function differences(model: GraphModel, sm: SampleModel, join: string, first: readonly string[], actual: readonly string[], main: string, destination: string, lastArrival?: Pick<ReadonlyMap<string, Arrival>, 'get'>): { mapping: Map<string, string>; differs: string[] } {
  const name = (p: string): string => occName(model.project, p);
  const group = (ids: readonly string[]): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const p of ids) pushTo(out, repeatPartType(model, p), p);
    return out;
  };
  const expected = group(first);
  const found = group(actual);
  const out: string[] = [];
  const mapping = new Map<string, string>();
  const frame = sm.sample.seat(main), targetFrame = sm.sample.seat(destination);
  if (!frame || !targetFrame) return { mapping, differs: ['the main part has no CAD seat'] };
  const inverse = invertRigid(frame.world);
  const targetInverse = invertRigid(targetFrame.world);
  const seatDifference = (a: string, b: string): string | null => {
    const source = sm.sample.seat(a), target = sm.sample.seat(b);
    if (!source || !target) return 'has no CAD seat';
    const left = mul(inverse, source.world);
    const right = mul(targetInverse, target.world);
    const posOk = samePosition(left, right);
    if (!posOk || (!source.fastener && !target.fastener && !sameOrientation(left, right))) {
      const geometry = model.project.occ.get(realOf(a))?.geomId;
      if (!geometry || !sameGeometryPlacement(model.project, geometry, left, right)) return posOk ? 'has a different seat orientation' : 'has a different relative seat';
    }
    if ((source.fastener || target.fastener) && (!source.fastener || !target.fastener || !angleMatches(transformDir(inverse, source.fastener.axis), transformDir(targetInverse, target.fastener.axis)))) return 'has a different fastener axis';
    const turnA = lastArrival ? lastArrival.get(a) ?? null : arrivalOf(sm, join, a);
    const turnB = lastArrival ? lastArrival.get(b) ?? null : arrivalOf(sm, join, b);
    const from = turnA?.dir ?? null;
    const to = turnB?.dir ?? null;
    if (!!from !== !!to || (from && to && !angleMatches(transformDir(inverse, from), transformDir(targetInverse, to)))) return 'has a different approach axis';
    const hingeA = turnA?.hinge, hingeB = turnB?.hinge;
    if (!!hingeA !== !!hingeB || Boolean(turnA?.coupled) !== Boolean(turnB?.coupled) || (hingeA && hingeB && !sameTurn(turnIn(inverse, hingeA), turnIn(targetInverse, hingeB)))) return 'has a different turn';
    return null;
  };
  for (const type of new Set([...expected.keys(), ...found.keys()])) {
    const wanted = expected.get(type) ?? [];
    const got = found.get(type) ?? [];
    const remaining = [...got];
    if (wanted.length > got.length) out.push(got.length ? `missing ${wanted.length - got.length} ${name(at(wanted, 0))}` : `no ${name(at(wanted, 0))}`);
    if (got.length > wanted.length) out.push(`adds ${got.length - wanted.length} ${name(at(got, 0))}`);
    for (const part of wanted) {
      const index = remaining.findIndex(other => !seatDifference(part, other));
      if (index >= 0) {
        mapping.set(part, at(remaining, index));
        remaining.splice(index, 1);
        continue;
      }
      if (remaining.length && wanted.length === got.length) out.push(`${name(part)} ${seatDifference(part, at(remaining.splice(0, 1), 0))}`);
    }
  }
  return { mapping, differs: [...new Set(out)] };
}

function turnIn(frame: Mat, hinge: { axis: Vec3; origin: Vec3; angle: number }): { axis: Vec3; origin: Vec3; angle: number } {
  const axis = transformDir(frame, hinge.axis);
  const origin = transformPoint(frame, hinge.origin);
  return hinge.angle < 0 ? { axis: [-axis[0], -axis[1], -axis[2]], origin, angle: -hinge.angle } : { axis, origin, angle: hinge.angle };
}
function sameTurn(a: { axis: Vec3; origin: Vec3; angle: number }, b: { axis: Vec3; origin: Vec3; angle: number }): boolean {
  if (Math.abs(a.angle - b.angle) > 1e-6 || !angleMatches(a.axis, b.axis)) return false;
  const offset = sub(b.origin, a.origin), along = dot(offset, a.axis);
  return len(sub(offset, [a.axis[0] * along, a.axis[1] * along, a.axis[2] * along])) <= POSITION_MM;
}

interface Around { has: (part: string) => boolean; standIns: readonly string[] }
const beside = new WeakMap<Project, Map<string, string[]>>();
function receiversOf(model: GraphModel, { sample }: SampleModel, window: readonly string[], around: Around): string[] {
  const { occ, connectionsOf } = model.project, { placed } = viewOf(model.project, sample), listed = new Set(window);
  const boxes = window.flatMap(p => sample.seat(p)?.box ?? []), tied = new Set(window.flatMap(p => (connectionsOf.get(p) ?? []).flatMap(c => c.members.map(m => m.occId))));
  const receives = (p: string, box: Box | undefined): boolean => !listed.has(p) && (tied.has(p) || (!!box && boxes.some(b => boxDistance(b, box) <= CONTACT_MM)));
  const inCad = (): string[] => [...occ].flatMap(([p, { box }]) => receives(p, box) ? [p] : []);
  const seated = (window.some(p => placed.has(realOf(p))) ? inCad() : into(memoWeak(beside, model.project, () => new Map<string, string[]>()), window.join('\0'), inCad)).filter(p => !placed.has(p));
  const moved = [...around.standIns, ...placed].filter(p => receives(p, sample.seat(p)?.box));
  return [...new Set([...seated, ...moved])].filter(p => around.has(p)).sort();
}

function windowWitness(model: GraphModel, sm: SampleModel, join: string, first: readonly string[], copy: readonly string[], firstReceivers: () => readonly string[], copyAround: Around, lastArrival?: Pick<ReadonlyMap<string, Arrival>, 'get'>): { mapping: Map<string, string>; differs: string[] } {
  const main = mainPart(model, first);
  const anchor = copy.find(p => repeatPartType(model, p) === repeatPartType(model, main));
  if (!anchor) return { mapping: new Map(), differs: ['no part of the type of its first window'] };
  const parts = differences(model, sm, join, first, copy, main, anchor, lastArrival);
  if (parts.differs.length) return parts;
  const a = sm.sample.seat(main);
  const b = sm.sample.seat(anchor);
  const T = a && b ? mul(b.world, invertRigid(a.world)) : null;
  if (!T) return { mapping: new Map(), differs: ['no CAD seat'] };
  const r1 = firstReceivers();
  const rk = receiversOf(model, sm, copy, copyAround);
  const mapping = new Map(parts.mapping);
  const left = new Set(rk);
  for (const r of r1) {
    const seat = sm.sample.seat(r), image = seat ? mul(T, seat.world) : null;
    const match = image ? [...left].find(q => q !== r && repeatPartType(model, q) === repeatPartType(model, r) && sameSeatOf(image, sm.sample.seat(q)?.world)) : undefined;
    if (!match) return { mapping: new Map(), differs: [`its receiver ${model.project.occ.get(r)?.name ?? r} does not map onto a receiver of its own${rk.includes(r) ? ' (one part receives both)' : ''}`] };
    left.delete(match);
    mapping.set(r, match);
  }
  if (left.size) return { mapping: new Map(), differs: [`it rests on ${[...left].map(q => model.project.occ.get(q)?.name ?? q).join(', ')}, which its first window does not`] };
  return { mapping, differs: [] };
}

function unitMotionsDiffer(sm: SampleModel, a: Instance, b: Instance, mainA: string, mainB: string): boolean {
  const fa = sm.sample.seat(mainA), fb = sm.sample.seat(mainB);
  if (!fa || !fb) return true;
  const ia = invertRigid(fa.world), ib = invertRigid(fb.world);
  const units = (inst: Instance): Arrival[] => inst.arrivals.filter(x => x.kind === 'unit').sort((x, y) => x.order - y.order || x.input - y.input);
  const ua = units(a), ub = units(b);
  return ua.length !== ub.length || ua.some((x, k) => {
    const y = ub[k] as Arrival;
    return x.input !== y.input || !!x.rocking !== !!y.rocking || Boolean(x.coupled) !== Boolean(y.coupled) || !!x.slideIn !== !!y.slideIn
      || !!x.dir !== !!y.dir || (!!x.dir && !!y.dir && !angleMatches(transformDir(ia, x.dir), transformDir(ib, y.dir)))
      || x.legs.length !== y.legs.length || x.legs.some((v, i) => len(sub(transformDir(ia, v), transformDir(ib, y.legs[i] as Vec3))) > POSITION_MM)
      || !!x.hinge !== !!y.hinge || (!!x.hinge && !!y.hinge && !sameTurn(turnIn(ia, x.hinge), turnIn(ib, y.hinge)));
  });
}

function workDiffers(node: NodeModel, a: Instance, b: Instance, mapping: ReadonlyMap<string, string>): boolean {
  const work = (inst: Instance, part: (p: string) => string | undefined): string[] => (node.preparation ?? []).filter(p => p.instance === inst.id)
    .flatMap(p => p.faces.map(([face, groups]) => JSON.stringify([p.id, part(face) ?? null, [...groups].sort()]))).sort();
  const first = work(a, p => mapping.get(p)), second = work(b, p => p);
  return !first.length || first.length !== second.length || first.some((x, i) => x !== second[i]);
}

function workedDiffers(node: NodeModel, a: Instance, b: Instance, mapping: ReadonlyMap<string, string>): boolean {
  const first = (node.worked?.get(a.id) ?? []).map(p => mapping.get(p) ?? '').sort();
  const second = [...(node.worked?.get(b.id) ?? [])].sort();
  return first.length !== second.length || first.some((x, i) => x !== second[i]);
}

interface Alike { classes: string[][]; instances: Map<string, Witness>; grouped: boolean }
function alikeIn(model: GraphModel, sm: SampleModel, node: NodeModel, lastArrival: Pick<ReadonlyMap<string, Arrival>, 'get'>): Alike {
  const id = node.join.id, inUnit = inspectsUnit(node.join);
  const idle = (i: Instance): boolean => ((node.join.verb === 'actuate' || node.join.verb === 'unscrew' || node.join.verb === 'retighten') && !i.arrivals.length)
    || (inUnit && !!node.join.parts?.length && !node.worked?.has(i.id));
  if (node.join.verb !== 'join' && node.join.verb !== 'tool' && node.join.verb !== 'push' && node.join.verb !== 'prepare' && !inUnit) {
    return { classes: node.instances.filter(i => !idle(i)).map(i => [i.id]), instances: new Map(), grouped: false };
  }
  const classes: Instance[][] = [], instances = new Map<string, Witness>();
  for (const inst of [...node.instances].filter(i => !idle(i)).sort((a, b) => a.index - b.index)) {
    let placed = false;
    for (const cls of classes) {
      const rep = at(cls, 0);
      const repMain = rep.origin[0] ?? mainPart(model, rep.partsAfter);
      const instMain = inst.origin[0] ?? mainPart(model, inst.partsAfter);
      const w = differences(model, sm, id, rep.partsAfter, inst.partsAfter, repMain, instMain, lastArrival);
      if (w.differs.length || w.mapping.size !== rep.partsAfter.length || unitMotionsDiffer(sm, rep, inst, repMain, instMain)) continue;
      if (node.join.verb === 'prepare' && workDiffers(node, rep, inst, w.mapping)) continue;
      if (inUnit && (workedDiffers(node, rep, inst, w.mapping) || (!!node.join.operations?.length && workDiffers(node, rep, inst, w.mapping)))) continue;
      cls.push(inst);
      instances.set(instanceKey(id, inst.id), { of: rep.id, mapping: w.mapping });
      placed = true;
      break;
    }
    if (!placed) classes.push([inst]);
  }
  return { classes: classes.map(c => c.map(i => i.id)), instances, grouped: true };
}

export interface JoinCopies { classes: string[][]; instances: [string, Witness][]; windows: [string, Witness][] }
interface Reading { trail: [(at: CopiesAt) => unknown, unknown][]; copies: JoinCopies }
interface CopiesAt { node: NodeModel; last: ReadonlyMap<string, Arrival>; present: SampleModel['present'] }
export interface KnownCopies { of: WeakMap<NodeModel, Reading[]>; facts: Map<string, JoinCopies> }
export const freshCopies = (): KnownCopies => ({ of: new WeakMap(), facts: new Map() });
export const copiesFrom = (own: ReadonlyMap<string, JoinCopies>): Copies => ({ classes: new Map([...own].map(([id, { classes }]) => [id, classes])), instances: new Map([...own.values()].flatMap(({ instances }) => instances)), windows: new Map([...own.values()].flatMap(({ windows }) => windows)) });

export function copiesOf(model: GraphModel, sm: SampleModel, known: KnownCopies = freshCopies()): Map<string, JoinCopies> {
  const out = new Map<string, JoinCopies>(), last = new Map<string, Arrival>(), hasTool = model.graph.joins.some(j => j.verb === 'tool'), { placed } = viewOf(model.project, sm.sample), around = [...placed].join(' ');
  for (const id of sm.walk) {
    const node = sm.nodes.get(id);
    if (node) for (const { arrivals } of [...node.instances].reverse()) for (const arrival of [...arrivals].reverse()) if (!arrival.unit) for (const p of arrival.occ) last.set(p, arrival);
    if (!node?.exists || node.join.verb === 'given' || node.join.verb === 'reference') continue;
    const alone = presentationOf(model.graph, id).teaching?.copies === false, at: CopiesAt = { node, last, present: sm.present }, list = memoWeak(known.of, node, () => []);
    let own = list.find(({ trail }) => trail.every(([read, seen]) => read(at) === seen));
    if (!own) {
      const trail: Reading['trail'] = [[() => `${alone}|${hasTool}|${around}`, `${alone}|${hasTool}|${around}`]], look = <T>(read: (at: CopiesAt) => T): T => { const seen = read(at); trail.push([read, seen]); return seen; };
      const copies = readCopies(model, sm, node, alone, hasTool, look);
      list.push(own = { trail, copies: into(known.facts, sha256(JSON.stringify([copies.classes, ...[copies.instances, copies.windows].map(all => all.map(([key, { of, mapping }]) => [key, of, ...mapping]))])), () => copies) });
    }
    out.set(id, own.copies);
  }
  return out;
}

function readCopies(model: GraphModel, sm: SampleModel, node: NodeModel, alone: boolean, hasTool: boolean, look: <T>(read: (at: CopiesAt) => T) => T): JoinCopies {
  const { id } = node.join, lastArrival: Pick<ReadonlyMap<string, Arrival>, 'get'> = { get: part => look(({ last }) => last.get(part)) }, own = alikeIn(model, sm, node, lastArrival), windows = new Map<string, Witness>();
  if (own.grouped && !alone) for (const inst of node.instances) {
    if (own.instances.has(instanceKey(id, inst.id))) continue;
    const orders = [...new Set(inst.arrivals.map(a => a.order))].sort((a, b) => a - b);
    const windowOf = (order: number): string[] => inst.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
    const inputOf = (order: number): number[] => [...new Set(inst.arrivals.filter(a => a.order === order).map(a => a.input))];
    const last = orders.length ? inputOf(at(orders, orders.length - 1)) : [];
    if (last.length !== 1 || inst.arrivals.some(a => a.kind === 'unit')) continue;
    const mine = orders.filter(o => inputOf(o).length === 1 && inputOf(o)[0] === last[0]);
    const tail: number[] = [];
    for (let i = orders.length - 1; i >= 0 && mine.includes(at(orders, i)); i--) tail.unshift(at(orders, i));
    const firstOrder = mine[0];
    if (firstOrder === undefined || !tail.length || at(tail, tail.length - 1) === firstOrder) continue;
    const key = `${id}|${inst.id}`, around = (order: number): Around => ({
      has: p => inst.baseParts.includes(p) || inst.startParts.includes(p) || inst.arrivals.some(a => a.order < order && a.occ.includes(p)) || look(({ present }) => !!present.get(key)?.has(p)),
      standIns: hasTool ? [...look(({ present }) => [...present.get(key) ?? []].filter(isStandIn).join(' ')).split(' ').filter(Boolean), ...[...inst.baseParts, ...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)].filter(isStandIn)] : [],
    });
    const firstWindow = windowOf(firstOrder);
    let r1: string[] | undefined;
    const firstReceivers = (): readonly string[] => r1 ??= receiversOf(model, sm, firstWindow, around(firstOrder));
    for (let t = tail.length - 1; t >= 0; t--) {
      const order = at(tail, t);
      if (order === firstOrder) break;
      const w = windowWitness(model, sm, id, firstWindow, windowOf(order), firstReceivers, around(order), lastArrival);
      if (w.differs.length) break;
      windows.set(windowKey(id, inst.id, order), { of: windowKey(id, inst.id, firstOrder), mapping: w.mapping });
    }
  }
  return { classes: own.classes, instances: [...own.instances], windows: [...windows] };
}

export const isCopy = (copies: Copies | undefined, join: string, instance: string, order: number): boolean => !!copies && (copies.instances.has(instanceKey(join, instance)) || copies.windows.has(windowKey(join, instance, order)));
