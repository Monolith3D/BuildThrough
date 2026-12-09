import type { Arrival, GraphModel, Instance, NodeModel, SampleModel } from './resolve.ts';
import type { Vec3 } from './vec.ts';
import type { Mat } from '../numeric.ts';
import { boxDistance, dot, invertRigid, len, mul, sub, transformDir, transformPoint, unit } from './vec.ts';
import { at, numAt } from '../checked.ts';
import { realOf, toolOf } from './tools.ts';
import { inspectsUnit, presentationOf } from './model.ts';
import { sameGeometryPlacement } from './symmetry.ts';

const POSITION_MM = 0.1;
const ANGLE_RAD = Math.PI / 180;
const DIRECTIONS: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const CONTACT_MM = 0.05;

export const repeatPartType = (model: Pick<GraphModel, 'project'>, id: string): string => {
  const tool = toolOf(id), body = model.project.occ.get(realOf(id))?.geomId;
  return body ? (tool ? `${body}~${tool}` : body) : id;
};

export interface Witness { of: string; mapping: Map<string, string> }
export interface Copies { instances: Map<string, Witness>; windows: Map<string, Witness>; classes: Map<string, string[][]> }
export const instanceKey = (join: string, instance: string): string => `${join}|${instance}`;
export const windowKey = (join: string, instance: string, order: number): string => `${join}|${instance}|${order}`;

function arrivalOf(sm: SampleModel, join: string, part: string): Arrival | null {
  for (let i = sm.walk.indexOf(join); i >= 0; i--) {
    for (const inst of sm.nodes.get(at(sm.walk, i))?.instances ?? []) {
      const arrival = inst.arrivals.find(a => a.occ.includes(part) && !a.unit);
      if (arrival) return arrival;
    }
  }
  return null;
}
const approach = (sm: SampleModel, join: string, part: string): Vec3 | null => arrivalOf(sm, join, part)?.dir ?? null;

function mainPart(model: GraphModel, parts: readonly string[]): string {
  const structural = parts.filter(p => !model.project.occ.get(p)?.fastener);
  const volume = (p: string): number => {
    const box = model.project.occ.get(p)?.local ?? model.project.occ.get(p)?.box;
    return box ? box.max.reduce((v, x, i) => v * (x - numAt(box.min, i)), 1) : 0;
  };
  return [...structural].sort((a, b) => volume(b) - volume(a) || (a < b ? -1 : 1))[0] ?? parts[0] ?? '';
}

const angleMatches = (a: Vec3, b: Vec3): boolean => len(sub(unit(a), unit(b))) <= 2 * Math.sin(ANGLE_RAD / 2);

export function differences(model: GraphModel, sm: SampleModel, join: string, first: readonly string[], actual: readonly string[], main: string, destination: string): { mapping: Map<string, string>; differs: string[] } {
  const name = (p: string): string => model.project.occ.get(p)?.name ?? p;
  const group = (ids: readonly string[]): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const p of ids) { const type = repeatPartType(model, p); out.set(type, [...(out.get(type) ?? []), p]); }
    return out;
  };
  const expected = group(first), found = group(actual), out: string[] = [], mapping = new Map<string, string>();
  const frame = sm.sample.seat(main), targetFrame = sm.sample.seat(destination);
  if (!frame || !targetFrame) return { mapping, differs: ['the main part has no CAD seat'] };
  const inverse = invertRigid(frame.world), targetInverse = invertRigid(targetFrame.world);
  const seatDifference = (a: string, b: string): string | null => {
    const source = sm.sample.seat(a), target = sm.sample.seat(b);
    if (!source || !target) return 'has no CAD seat';
    const left = mul(inverse, source.world), right = mul(targetInverse, target.world);
    const sameSeat=len(sub(left.slice(0,3).map(row=>numAt(row,3)) as Vec3,right.slice(0,3).map(row=>numAt(row,3)) as Vec3))<=POSITION_MM;
    const sameOrientation=DIRECTIONS.every(axis=>angleMatches(transformDir(left,axis),transformDir(right,axis)));
    if(!sameSeat||(!source.fastener&&!target.fastener&&!sameOrientation)){
      const geometry=model.project.occ.get(realOf(a))?.geomId;
      if(!geometry||!sameGeometryPlacement(model.project,geometry,left,right))return sameSeat?'has a different seat orientation':'has a different relative seat';
    }
    if (source.fastener || target.fastener) {
      if (!source.fastener || !target.fastener || !angleMatches(transformDir(inverse, source.fastener.axis), transformDir(targetInverse, target.fastener.axis))) return 'has a different fastener axis';
    }
    const from = approach(sm, join, a), to = approach(sm, join, b);
    if (!!from !== !!to || (from && to && !angleMatches(transformDir(inverse, from), transformDir(targetInverse, to)))) return 'has a different approach axis';
    const turnA = arrivalOf(sm, join, a), turnB = arrivalOf(sm, join, b), hingeA = turnA?.hinge, hingeB = turnB?.hinge;
    if (!!hingeA !== !!hingeB || (turnA?.coupled || false) !== (turnB?.coupled || false)) return 'has a different turn';
    if (hingeA && hingeB && !sameTurn(turnIn(inverse, hingeA), turnIn(targetInverse, hingeB))) return 'has a different turn';
    return null;
  };
  for (const type of new Set([...expected.keys(), ...found.keys()])) {
    const wanted = expected.get(type) ?? [], got = found.get(type) ?? [];
    if (wanted.length > got.length) out.push(got.length ? `missing ${wanted.length - got.length} ${name(at(wanted, 0))}` : `no ${name(at(wanted, 0))}`);
    if (got.length > wanted.length) out.push(`adds ${got.length - wanted.length} ${name(at(got, 0))}`);
    const remaining = [...got];
    for (const part of wanted) {
      const index = remaining.findIndex(other => !seatDifference(part, other));
      if (index >= 0) { mapping.set(part, at(remaining, index)); remaining.splice(index, 1); continue; }
      if (remaining.length && wanted.length === got.length) out.push(`${name(part)} ${seatDifference(part, at(remaining.splice(0, 1), 0))}`);
    }
  }
  return { mapping, differs: [...new Set(out)] };
}

function turnIn(frame: Mat, hinge: { axis: Vec3; origin: Vec3; angle: number }): { axis: Vec3; origin: Vec3; angle: number } {
  const axis = transformDir(frame, hinge.axis), origin = transformPoint(frame, hinge.origin);
  return hinge.angle < 0 ? { axis: [-axis[0], -axis[1], -axis[2]], origin, angle: -hinge.angle } : { axis, origin, angle: hinge.angle };
}
function sameTurn(a: { axis: Vec3; origin: Vec3; angle: number }, b: { axis: Vec3; origin: Vec3; angle: number }): boolean {
  if (Math.abs(a.angle - b.angle) > 1e-6 || !angleMatches(a.axis, b.axis)) return false;
  const offset = sub(b.origin, a.origin), along = dot(offset, a.axis);
  return len(sub(offset, [a.axis[0] * along, a.axis[1] * along, a.axis[2] * along])) <= POSITION_MM;
}

const carry = (sm: SampleModel, from: string, to: string): Mat | null => {
  const a = sm.sample.seat(from), b = sm.sample.seat(to);
  return a && b ? mul(b.world, invertRigid(a.world)) : null;
};
const sameSeat = (m: Mat, n: Mat): boolean => len(sub([numAt(at(m, 0), 3), numAt(at(m, 1), 3), numAt(at(m, 2), 3)], [numAt(at(n, 0), 3), numAt(at(n, 1), 3), numAt(at(n, 2), 3)])) <= POSITION_MM
  && DIRECTIONS.every(axis => angleMatches(transformDir(m, axis), transformDir(n, axis)));
const sameSeatOf = (m: Mat, n: Mat | undefined): boolean => !!n && sameSeat(m, n);

function receiversOf(model: GraphModel, sm: SampleModel, window: readonly string[], around: Iterable<string>): string[] {
  const mine = new Set(window), out = new Set<string>();
  const tied = new Set(window.flatMap(p => (model.project.connectionsOf.get(p) ?? []).flatMap(c => c.members.map(m => m.occId))));
  for (const p of around) {
    if (mine.has(p)) continue;
    const box = sm.sample.seat(p)?.box;
    if (tied.has(p) || (box && window.some(w => { const b = sm.sample.seat(w)?.box; return !!b && boxDistance(b, box) <= CONTACT_MM; }))) out.add(p);
  }
  return [...out].sort();
}

function windowWitness(model: GraphModel, sm: SampleModel, join: string, first: readonly string[], copy: readonly string[], firstAround: Iterable<string>, copyAround: Iterable<string>): { mapping: Map<string, string>; differs: string[] } {
  const main = mainPart(model, first);
  const anchor = copy.find(p => repeatPartType(model, p) === repeatPartType(model, main));
  if (!anchor) return { mapping: new Map(), differs: ['no part of the type of its first window'] };
  const parts = differences(model, sm, join, first, copy, main, anchor);
  if (parts.differs.length) return parts;
  const T = carry(sm, main, anchor);
  if (!T) return { mapping: new Map(), differs: ['no CAD seat'] };
  const r1 = receiversOf(model, sm, first, firstAround), rk = receiversOf(model, sm, copy, copyAround);
  const mapping = new Map(parts.mapping), left = new Set(rk);
  for (const r of r1) {
    const seat = sm.sample.seat(r);
    const image = seat ? mul(T, seat.world) : null;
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
  if (ua.length !== ub.length) return true;
  return ua.some((x, k) => {
    const y = ub[k] as Arrival;
    if (x.input !== y.input || !!x.rocking !== !!y.rocking || (x.coupled || false) !== (y.coupled || false) || !!x.slideIn !== !!y.slideIn) return true;
    if (!!x.dir !== !!y.dir || (x.dir && y.dir && !angleMatches(transformDir(ia, x.dir), transformDir(ib, y.dir)))) return true;
    if (x.legs.length !== y.legs.length || x.legs.some((v, i) => len(sub(transformDir(ia, v), transformDir(ib, y.legs[i] as Vec3))) > POSITION_MM)) return true;
    if (!!x.hinge !== !!y.hinge) return true;
    return !!x.hinge && !!y.hinge && !sameTurn(turnIn(ia, x.hinge), turnIn(ib, y.hinge));
  });
}

function workDiffers(node: NodeModel, a: Instance, b: Instance, mapping: ReadonlyMap<string, string>): boolean {
  const work = (inst: Instance, part: (p: string) => string | undefined): string[] => (node.preparation ?? []).filter(p => p.instance === inst.id)
    .flatMap(p => p.faces.map(([face, groups]) => JSON.stringify([p.id, part(face) ?? null, [...groups].sort()]))).sort();
  const first = work(a, p => mapping.get(p)), second = work(b, p => p);
  return !first.length || first.length !== second.length || first.some((x, i) => x !== second[i]);
}

function workedDiffers(node: NodeModel, a: Instance, b: Instance, mapping: ReadonlyMap<string, string>): boolean {
  const first = (node.worked?.get(a.id) ?? []).map(p => mapping.get(p) ?? '').sort(), second = [...(node.worked?.get(b.id) ?? [])].sort();
  return first.length !== second.length || first.some((x, i) => x !== second[i]);
}

export function copiesOf(model: GraphModel, sm: SampleModel): Copies {
  const copies: Copies = { instances: new Map(), windows: new Map(), classes: new Map() };
  for (const id of sm.walk) {
    const node = sm.nodes.get(id);
    if (!node?.exists || node.join.verb === 'given' || node.join.verb === 'reference') continue;
    const inUnit = inspectsUnit(node.join);
    const idle = (i: Instance): boolean => ((node.join.verb === 'actuate' || node.join.verb === 'unscrew' || node.join.verb === 'retighten') && !i.arrivals.length)
      || (inUnit && !!node.join.parts?.length && !node.worked?.has(i.id));
    if (node.join.verb !== 'join' && node.join.verb !== 'tool' && node.join.verb !== 'push' && node.join.verb !== 'prepare' && !inUnit) { copies.classes.set(id, node.instances.filter(i => !idle(i)).map(i => [i.id])); continue; }
    const classes: Instance[][] = [];
    for (const inst of [...node.instances].filter(i => !idle(i)).sort((a, b) => a.index - b.index)) {
      let placed = false;
      for (const cls of classes) {
        const rep = at(cls, 0);
        const repMain = rep.origin[0] ?? mainPart(model, rep.partsAfter), instMain = inst.origin[0] ?? mainPart(model, inst.partsAfter);
        const w = differences(model, sm, id, rep.partsAfter, inst.partsAfter, repMain, instMain);
        if (w.differs.length || w.mapping.size !== rep.partsAfter.length) continue;
        if (unitMotionsDiffer(sm, rep, inst, repMain, instMain)) continue;
        if (node.join.verb === 'prepare' && workDiffers(node, rep, inst, w.mapping)) continue;
        if (inUnit && (workedDiffers(node, rep, inst, w.mapping) || (!!node.join.operations?.length && workDiffers(node, rep, inst, w.mapping)))) continue;
        cls.push(inst);
        copies.instances.set(instanceKey(id, inst.id), { of: rep.id, mapping: w.mapping });
        placed = true;
        break;
      }
      if (!placed) classes.push([inst]);
    }
    copies.classes.set(id, classes.map(c => c.map(i => i.id)));
    if (presentationOf(model.graph, id).teaching?.copies === false) continue;
    for (const inst of node.instances) {
      if (copies.instances.has(instanceKey(id, inst.id))) continue;
      const before = [...(sm.present.get(`${id}|${inst.id}`) ?? []), ...inst.baseParts, ...inst.startParts];
      const orders = [...new Set(inst.arrivals.map(a => a.order))].sort((a, b) => a - b);
      const windowOf = (order: number): string[] => inst.arrivals.filter(a => a.order === order).flatMap(a => a.occ);
      const inputOf = (order: number): number[] => [...new Set(inst.arrivals.filter(a => a.order === order).map(a => a.input))];
      const last = orders.length ? inputOf(at(orders, orders.length - 1)) : [];
      if (last.length !== 1 || inst.arrivals.some(a => a.kind === 'unit')) continue;
      const own = orders.filter(o => inputOf(o).length === 1 && inputOf(o)[0] === last[0]);
      const tail: number[] = [];
      for (let i = orders.length - 1; i >= 0 && own.includes(at(orders, i)); i--) tail.unshift(at(orders, i));
      const firstOrder = own[0];
      if (firstOrder === undefined) continue;
      const around = (order: number): string[] => [...before, ...inst.arrivals.filter(a => a.order < order).flatMap(a => a.occ)];
      for (const order of [...tail].reverse()) {
        if (order === firstOrder) break;
        const w = windowWitness(model, sm, id, windowOf(firstOrder), windowOf(order), around(firstOrder), around(order));
        if (w.differs.length) break;
        copies.windows.set(windowKey(id, inst.id, order), { of: windowKey(id, inst.id, firstOrder), mapping: w.mapping });
      }
    }
  }
  return copies;
}

export const isCopy = (copies: Copies | undefined, join: string, instance: string, order: number): boolean => !!copies && (copies.instances.has(instanceKey(join, instance)) || copies.windows.has(windowKey(join, instance, order)));
