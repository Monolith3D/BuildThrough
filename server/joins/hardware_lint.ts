import { must } from '../checked.ts';
import { faceLibrary, libraryHoles } from './faces.ts';
import { type Graph, type Input, type Problem, isVarRef } from './model.ts';
import { displacedOf, presentOf, type Operation } from './operations.ts';
import { type Project, hardwareOf } from './project.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { into, memoWeak, occName, pushTo as pushMap } from './util.ts';
import { type Box, type Vec3, add, boxVolume, dot, extentAlong, invertRigid, len, orthoBasis, round, scale, sub, transformDir, unit } from './vec.ts';

export interface LintFinding extends Problem {
  measured: string;
  expected: string;
  verify?: string;
  score: number;
  detail?: Record<string, unknown>
}
export const TIGHTEN_MIN_SCREWS = 4;
export const SCREW_APPROACH_LENGTHS = 3;
export const SCREW_APPROACH_FLOOR_MM = 25;
export const FASTENER_APPROACH_SPREAD_MM = 2;
const SCREW_APPROACH_SUGGESTED_MIN_MM = 12;
const AXIS_PARALLEL = Math.cos(10 * Math.PI / 180);
const PLANE_TOL_MM = 6;
const STACK_COAXIAL_MM = 1;
const LOOSE_PIECE_MAX_MM = 30;
const SHAFT_ASPECT = 2.5;
const SAME_MOTION_MM = 0.1;

type Json = Record<string, unknown>;
type DrivenScrew = { op: Operation; beat: number; slot: number; seq: number };
type Pattern = { part: string | null; axis: Vec3; screws: (DrivenScrew & { id: string; at: Vec3; axis: Vec3 })[] };
type PlacedBox = { centre: Vec3; along: [number, number]; across: number };

const names = (project: Project, ids: readonly string[]): string => [...new Set(ids.map(id => occName(project, id)))].join(', ');
const boxDims = (b: Box): number[] => [0, 1, 2].map(i => (b.max[i] ?? 0) - (b.min[i] ?? 0));
const dist2 = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const radialGap = (a: Vec3, b: Vec3, axis: Vec3): number => {
  const off = sub(b, a);
  return len(sub(off, scale(axis, dot(off, axis))));
};
const lintSamples = (model: GraphModel): SampleModel[] => {
  const checked = model.project.checkSamples ? new Set(model.project.checkSamples.values()) : new Set();
  const stored = model.samples.filter(sm => sm.sample.stored);
  const chosen = stored.filter(sm => checked.has(sm.sample));
  return chosen.length ? chosen : stored;
};
const clampedCache = new WeakMap<Project, Map<string, string[]>>();
const throughBores = new WeakMap<object, Map<string, boolean | null>>();
let activePatterns: WeakMap<SampleModel, Map<string, Pattern[]>> | null = null;
let libraryRun: { project: Project; library: ReturnType<typeof faceLibrary> } | null = null;

function drivenScrews(sm: SampleModel, stepKey: string): DrivenScrew[] {
  const state = sm.states.get(stepKey);
  if (!state?.active) return [];
  const out: DrivenScrew[] = [], seen = new Set<string>();
  let seq = 0;
  state.plan.forEach((beat, beatIndex) => {
    const trainPos = new Map<number, number>();
    for (const move of beat.moves) {
      const train = move.train ?? 0;
      const pos = trainPos.get(train) ?? 0;
      const slot = move.at ?? pos;
      trainPos.set(train, pos + 1);
      for (const op of move.ops) {
        const screw = op.movers[0];
        if (op.screw && (op.kind === 'screw' || op.kind === 'retighten' || op.kind === 'push') && screw && !seen.has(screw)) {
          seen.add(screw);
          out.push({ op, beat: beatIndex, slot, seq: seq++ });
        }
      }
    }
  });
  return out.sort((a, b) => a.beat - b.beat || a.slot - b.slot || a.seq - b.seq);
}
const clampedBy = (project: Project, screw: string, hardware: ReadonlySet<string>): string[] =>
  into(memoWeak(clampedCache, project, () => new Map<string, string[]>()), screw, () => {
    const out = new Set<string>();
    for (const c of project.connectionsOf?.get(screw) ?? []) if (c.members.some(m => m.occId === screw && m.role === 'fastener')) {
      for (const m of c.members) if (m.role === 'clamped' && !hardware.has(m.occId) && !project.occ.get(m.occId)?.fastener) out.add(m.occId);
    }
    return [...out];
  });
function patternsOf(project: Project, sm: SampleModel, items: readonly DrivenScrew[], hardware: ReadonlySet<string>, minScrews = TIGHTEN_MIN_SCREWS): Pattern[] {
  const screws = items.flatMap(item => {
    const id = item.op.movers[0], seat = id ? sm.sample.seat(id) : undefined;
    if (!id || !seat) return [];
    const travel = sub(item.op.start.offset, item.op.end.offset);
    const axis = seat.fastener?.head ?? (len(travel) > 1e-6 ? travel : seat.fastener?.axis ?? null);
    return axis && len(axis) > 1e-9 ? [{ id, at: seat.center, axis: unit(axis), ...item }] : [];
  });
  const byPart = new Map<string, typeof screws>();
  const out: Pattern[] = [];
  const byKey = new Map<string, Pattern>();
  for (const s of screws) {
    const parts = clampedBy(project, s.id, hardware);
    for (const part of parts.length ? parts : ['']) pushMap(byPart, part, s);
  }
  for (const [part, members] of byPart) {
    const sides: { first: typeof screws[number]; members: typeof screws }[] = [];
    for (const s of members) {
      const side = sides.find(({ first }) => dot(first.axis, s.axis) > AXIS_PARALLEL && Math.abs(dot(sub(s.at, first.at), first.axis)) <= PLANE_TOL_MM);
      if (side) side.members.push(s); else sides.push({ first: s, members: [s] });
    }
    for (const side of sides) if (side.members.length >= minScrews) out.push({ part: part || null, axis: side.first.axis, screws: side.members });
  }
  const size = (part: string | null): number => {
    const b = part ? sm.sample.seat(part)?.box : undefined;
    return b ? boxVolume(b, 1e-3) : 0;
  };
  for (const p of out) {
    const k = p.screws.map(s => s.id).sort().join(',');
    const known = byKey.get(k);
    if (!known || size(p.part) > size(known.part)) byKey.set(k, p);
  }
  const unique = [...byKey.values()];
  const sets = unique.map(p => new Set(p.screws.map(s => s.id)));
  return unique.filter((p, i) => !unique.some((q, j) => j !== i && q.screws.length > p.screws.length && p.screws.every(s => sets[j]?.has(s.id))));
}
const stepPatterns = (project: Project, sm: SampleModel, key: string, hardware: ReadonlySet<string>, min: number): Pattern[] => {
  if (!activePatterns) return patternsOf(project, sm, drivenScrews(sm, key), hardware, min);
  const all = into(memoWeak(activePatterns, sm, () => new Map<string, Pattern[]>()), key, () => patternsOf(project, sm, drivenScrews(sm, key), hardware, 2));
  return min <= 2 ? all : all.filter(p => p.screws.length >= min);
};

export function crissCross(points: readonly [number, number][]): { row: boolean; violations: number; checks: number; suggested: number[]; central: number[] } {
  const n = points.length;
  const order = points.map((_, i) => i);
  const c: [number, number] = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let radius = 0;
  for (const p of points) {
    const x = p[0] - c[0];
    const y = p[1] - c[1];
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    radius = Math.max(radius, Math.hypot(x, y));
  }
  const mean = (sxx + syy) / 2 / n;
  const diff = Math.sqrt(((sxx - syy) / 2 / n) ** 2 + (sxy / n) ** 2);
  if (Math.sqrt(Math.max(0, mean - diff)) < Math.max(2, 0.12 * Math.sqrt(Math.max(0, mean + diff)))) return { row: true, violations: 0, checks: 0, suggested: order, central: [] };
  const tol = Math.max(1, 0.1 * radius);
  const at = (i: number): readonly [number, number] => must(points[i], 'a pattern point');
  const central = order.filter(i => dist2(at(i), c) < 0.15 * radius);
  const ring = order.filter(i => !central.includes(i));
  const mirror = (i: number): [number, number] => [2 * c[0] - at(i)[0], 2 * c[1] - at(i)[1]];
  const nearestTo = (target: [number, number], among: readonly number[]): number => Math.min(...among.map(j => dist2(at(j), target)));
  const spread = (j: number, done: readonly number[]): number => Math.min(...done.map(k => dist2(at(j), at(k))));
  let violations = 0, checks = 0;
  for (let k = 0; k + 1 < ring.length; k += 2) {
    const a = must(ring[k], 'a ring screw'), b = must(ring[k + 1], 'a ring screw');
    checks++;
    if (dist2(at(b), mirror(a)) > nearestTo(mirror(a), ring.slice(k + 1)) + tol) violations++;
    if (ring.length >= 6 && k >= 2) {
      const done = ring.slice(0, k);
      checks++;
      if (spread(a, done) < Math.max(...ring.slice(k).map(j => spread(j, done))) - tol) violations++;
    }
  }
  const left = [...ring], done: number[] = [];
  for (let first = left[0]; first !== undefined; first = left[0]) {
    let pick = first;
    const last = done.at(-1);
    if (last !== undefined && done.length % 2 === 1) {
      const m = mirror(last);
      const best = nearestTo(m, left);
      pick = left.find(j => dist2(at(j), m) <= best + tol) ?? first;
    }
    else if (last !== undefined && ring.length >= 6) {
      const most = Math.max(...left.map(j => spread(j, done)));
      pick = left.find(j => spread(j, done) >= most - tol) ?? first;
    }
    done.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return { row: false, violations, checks, suggested: [...central, ...done], central };
}

function pasteOf(graph: Pick<Graph, 'joins'>, join: string, ordered: readonly string[]): Json | null {
  const written = graph.joins.find(x => x.id === join)?.inputs ?? [];
  const at = ordered.map(id => written.findIndex(i => !!i.part?.occ?.includes(id)));
  if (!at.length || at.some(k => k < 0)) return null;
  const inputs: Input[] = written.map(i => structuredClone(i));
  const occOf = (k: number): string[] => [...(inputs[k]?.part?.occ ?? [])];
  const unique = new Set(at).size;
  const k = must(at[0], 'an input');
  if (unique === 1) {
    const input = must(inputs[k], 'an input'), list = occOf(k);
    list.map((id, n) => ordered.includes(id) ? n : -1).filter(n => n >= 0).forEach((slot, n) => {
      list[slot] = must(ordered[n], 'a screw');
    });
    inputs[k] = { ...input, part: { ...input.part, occ: list } };
  } else if (unique === ordered.length && at.every(i => occOf(i).length === 1)) {
    [...at].sort((a, b) => a - b).forEach((slot, n) => {
      inputs[slot] = structuredClone(must(written[must(at[n], 'an input')], 'an input'));
    });
  } else return null;
  return { op: 'edit', id: join, set: { inputs }, reason: 'Drive the bolt pattern criss-cross: opposite screws in pairs.' };
}

export function tightenOrder(model: GraphModel, joins?: ReadonlySet<string>, authored: Pick<Graph, 'joins'> = model.graph): LintFinding[] {
  const project = model.project;
  const hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  for (const sm of lintSamples(model)) for (const step of model.steps) if (step.kind === 'taught' && (!joins || joins.has(step.join))) {
    for (const pattern of stepPatterns(project, sm, step.key, hardware, TIGHTEN_MIN_SCREWS)) {
      const ids = pattern.screws.map(s => s.id);
      const sorted = [...ids].sort().join(',');
      const key = `${step.join}|${sorted}`;
      if (found.has(key)) continue;
      const [u, v] = orthoBasis(pattern.axis);
      const flat: [number, number][] = pattern.screws.map(s => [-dot(s.at, u), -dot(s.at, v)]);
      const verdict = crissCross(flat);
      if (verdict.row) continue;
      const slotCounts = new Map<string, number>();
      for (const s of pattern.screws) {
        const k = `${s.beat}|${s.slot}`;
        slotCounts.set(k, (slotCounts.get(k) ?? 0) + 1);
      }
      const maxInSlot = Math.max(0, ...slotCounts.values());
      const simultaneous = maxInSlot > 2;
      if (!verdict.violations && !simultaneous) continue;
      const idOf = (i: number): string => must(ids[i], 'a pattern screw');
      const ordered = verdict.suggested.map(idOf);
      const cx = flat.reduce((s, p) => s + p[0], 0) / flat.length;
      const cy = flat.reduce((s, p) => s + p[1], 0) / flat.length;
      const paste = simultaneous ? null : pasteOf(authored, step.join, ordered);
      const part = pattern.part ? ` of ${names(project, [pattern.part])}` : '';
      found.set(key, {
        code: 'TIGHTEN_ORDER', join: step.join, sample: sm.sample.label, subject: sorted, warning: true,
        message: simultaneous
          ? `${step.join} drives ${maxInSlot} of ${ids.length} screws${part} (${names(project, ids)}) simultaneously in one slot: stagger a bolt pattern in criss-cross pairs${ids.length >= 6 ? ' (star order)' : ''}`
          : `${step.join} drives the ${ids.length} screws${part} (${names(project, ids)}) in a plain sequence: a bolt pattern is tightened criss-cross, opposite screws in pairs${ids.length >= 6 ? ', in star order' : ''}`,
        measured: simultaneous ? `${maxInSlot} screws driven in the same slot` : `driven ${ids.join(' ')}`, expected: `criss-cross ${ordered.join(' ')}`,
        score: (simultaneous ? 1 : verdict.violations / Math.max(1, verdict.checks)) + ids.length / 100,
        alternatives: [simultaneous ? 'remove concurrent pairing for this bolt pattern in set-teaching so at most one opposite pair drives per slot' : paste ? "apply detail.paste (the join's inputs with the screws in criss-cross order), then compile" : 'order the bolt pattern in criss-cross pairs using size-independent selectors (side:"base:..." or @position batches)'],
        detail: {
          step: step.key, part: pattern.part, driven: ids, suggested: ordered, centralFirst: verdict.central.map(idOf), ...(simultaneous ? { simultaneous: true, maxInSlot } : {}), positions: Object.fromEntries(ids.map((id, i) => {
            const p = must(flat[i], 'a pattern point');
            return [id, [round(p[0] - cx), round(p[1] - cy)]];
          })), ...(paste ? { paste } : {})
        },
      });
    }
  }
  return [...found.values()];
}

export function screwLength(project: Project, sm: SampleModel, id: string): number | null {
  const m = /\bM\d+(?:[.,]\d+)?\s*[x×]\s*(\d+(?:[.,]\d+)?)/i.exec(project.occ.get(id)?.name ?? '');
  if (m?.[1]) return Number(m[1].replace(',', '.'));
  const seat = sm.sample.seat(id), axis = seat?.fastener?.axis;
  return !seat || !axis ? null : boxDims(seat.box).reduce((s, d, i) => s + Math.abs((axis[i] ?? 0) / (len(axis) || 1)) * d, 0);
}

export function screwApproachLong(model: GraphModel, joins?: ReadonlySet<string>, authored: Pick<Graph, 'joins'> = model.graph): LintFinding[] {
  const project = model.project;
  const found = new Map<string, LintFinding & { screws: Set<string> }>();
  const graphJoins = new Map(model.graph.joins.map(j => [j.id, j]));
  const authoredJoins = new Map(authored.joins.map(j => [j.id, j]));
  for (const sm of lintSamples(model)) for (const [join, ops] of sm.operations) {
    if (joins && !joins.has(join)) continue;
    const j = graphJoins.get(join), writtenJoin = authoredJoins.get(join);
    for (const op of ops) {
      const screw = op.movers[0];
      if (op.kind !== 'screw' || op.stack || !screw || j?.inputs?.[op.input]?.how.kind !== 'screw') continue;
      const length = screwLength(project, sm, screw);
      const distance = len(sub(op.start.offset, op.end.offset));
      if (!length || !(length > 0)) continue;
      const limit = Math.max(SCREW_APPROACH_LENGTHS * length, SCREW_APPROACH_FLOOR_MM);
      if (distance <= limit + 1e-6) continue;
      const key = `${join}|${op.input}`, known = found.get(key);
      if (known) {
        known.screws.add(screw);
        known.score = Math.max(known.score, distance / limit);
        continue;
      }
      const suggested = Math.min(Math.ceil(limit), Math.max(SCREW_APPROACH_SUGGESTED_MIN_MM, Math.ceil(2 * length)));
      const writtenDist = writtenJoin?.inputs?.[op.input]?.how.distance;
      const shared = isVarRef(writtenDist) ? writtenDist.var : null;
      found.set(key, {
        code: 'SCREW_APPROACH_LONG', join, sample: sm.sample.label, subject: `inputs[${op.input}]`, warning: true, screws: new Set([screw]),
        message: `${join} inputs[${op.input}] starts its ${names(project, [screw])} ${round(distance)} mm from the hole, ${round(distance / length)} times its ${round(length)} mm length: a screw arrives from a short distance scaled to its length`,
        measured: `${round(distance)} mm start for a ${round(length)} mm screw`, expected: `at most ${round(limit)} mm (${SCREW_APPROACH_LENGTHS} lengths, never under ${SCREW_APPROACH_FLOOR_MM} mm)`, score: distance / limit,
        alternatives: [shared ? `the distance is the shared value ${shared}: give this input its own how.distance of about ${suggested} mm, or set-var ${shared} if every screw using it is this short` : `set inputs[${op.input}].how.distance to about ${suggested} mm`],
        detail: { input: op.input, screw, length: round(length), distance: round(distance), limit: round(limit), suggestedDistance: suggested, ...(shared ? { sharedValue: shared } : {}) },
      });
    }
  }
  return [...found.values()].map(({ screws, ...f }) => ({ ...f, detail: { ...f.detail, screws: [...screws] } }));
}

function pieceAxis(project: Project, sm: SampleModel, id: string): Vec3 | null {
  const own = sm.sample.seat(id)?.fastener?.axis;
  if (own && len(own) > 1e-9) return unit(own);
  for (const c of project.connectionsOf?.get(id) ?? []) if (c.members.some(m => m.occId === id && (m.role === 'clamped' || m.role === 'threaded-into'))) {
    const screw = c.members.find(m => m.role === 'fastener')?.occId;
    const axis = (screw ? sm.sample.seat(screw)?.fastener?.axis : null) ?? c.axis;
    if (axis && len(axis) > 1e-9) return unit(axis);
  }
  return null;
}
function hasThroughBore(project: Project, id: string, axisWorld: Vec3, sm: SampleModel): boolean | null {
  const geomId = project.occ.get(id)?.geomId, seat = sm.sample.seat(id);
  if (!geomId || !seat) return null;
  if (libraryRun?.project !== project) {
    let library: ReturnType<typeof faceLibrary> = null;
    try {
      library = faceLibrary(project);
    } catch {}
    libraryRun = { project, library };
  }
  const library = libraryRun.library;
  if (!library) return null;
  const local = unit(transformDir(invertRigid(seat.world), axisWorld));
  const key = `${geomId}|${local.map(v => Math.abs(v).toFixed(2)).join(',')}`;
  return into(memoWeak(throughBores, library, () => new Map<string, boolean | null>()), key, () => {
    try {
      return library.meshes(geomId).length ? libraryHoles(library, geomId).some(h => Math.abs(dot(unit(h.axis), local)) >= AXIS_PARALLEL && h.ends.every(e => e.state === 'open')) : null;
    } catch {
      return null;
    }
  });
}
function loosePiece(project: Project, sm: SampleModel, id: string, hardware: ReadonlySet<string>): Vec3 | null {
  const seat = project.occ.get(id) ? sm.sample.seat(id) : undefined;
  if (!seat || seat.fastener?.head) return null;
  const roles = (project.connectionsOf?.get(id) ?? []).flatMap(c => c.members.filter(m => m.occId === id).map(m => m.role));
  if (!hardware.has(id) && !(roles.length > 0 && roles.every(r => r === 'clamped') && Math.max(...boxDims(seat.box)) <= LOOSE_PIECE_MAX_MM)) return null;
  const axis = pieceAxis(project, sm, id);
  return !axis || (hardware.has(id) && seat.fastener && hasThroughBore(project, id, axis, sm) === false) ? null : axis;
}
function carrierAxis(sm: SampleModel, id: string, looseOf: (id: string) => Vec3 | null): { axis: Vec3; headed: boolean } | null {
  const seat = sm.sample.seat(id);
  if (!seat) return null;
  if (seat.fastener && len(seat.fastener.axis) > 1e-9) return seat.fastener.head ? { axis: unit(seat.fastener.axis), headed: true } : looseOf(id) ? null : { axis: unit(seat.fastener.axis), headed: false };
  const size = boxDims(seat.box), k = size.indexOf(Math.max(...size));
  return size.every((v, i) => i === k || (size[k] ?? 0) >= SHAFT_ASPECT * v) ? { axis: [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0], headed: false } : null;
}
function placedBox(sm: SampleModel, id: string, axis: Vec3, u: Vec3, v: Vec3, offset?: Vec3): PlacedBox | null {
  const seat = sm.sample.seat(id);
  if (!seat) return null;
  const box = offset ? { min: add(seat.box.min, offset), max: add(seat.box.max, offset) } : seat.box;
  const [u0, u1] = extentAlong(box, u);
  const [v0, v1] = extentAlong(box, v);
  return { centre: offset ? add(seat.center, offset) : seat.center, along: extentAlong(box, axis), across: Math.max(u1 - u0, v1 - v0) };
}
function runsThrough(carrier: PlacedBox | null, headed: boolean, axis: Vec3, piece: PlacedBox | null): boolean {
  if (!carrier || !piece || radialGap(carrier.centre, piece.centre, axis) > STACK_COAXIAL_MM || (!headed && carrier.across > piece.across + 0.5)) return false;
  const at = dot(piece.centre, axis);
  return at >= carrier.along[0] - 1e-6 && at <= carrier.along[1] + 1e-6;
}
function stacksOf(sm: SampleModel, ids: readonly string[], looseOf: (id: string) => Vec3 | null): { parts: string[]; axis: Vec3 }[] {
  const pieces = ids.flatMap(id => {
    const axis = looseOf(id);
    const seat = sm.sample.seat(id);
    return axis && seat ? [{ id, axis, centre: seat.center }] : [];
  });
  if (pieces.length < 2) return [];
  const root = pieces.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (root[r] !== r) r = root[r] ?? r;
    return r;
  };
  const groups = new Map<number, typeof pieces>();
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    const a = must(pieces[i], 'a piece'), b = must(pieces[j], 'a piece');
    if (Math.abs(dot(a.axis, b.axis)) >= AXIS_PARALLEL && radialGap(a.centre, b.centre, a.axis) <= STACK_COAXIAL_MM) root[find(j)] = find(i);
  }
  pieces.forEach((p, i) => pushMap(groups, find(i), p));
  return [...groups.values()].filter(g => g.length >= 2).map(g => ({ parts: g.map(p => p.id), axis: must(g[0], 'a piece').axis }));
}
function rigidGroups(ops: readonly Operation[]): Operation[][] {
  if (ops.length <= 1) return ops.length ? [[...ops]] : [];
  const same = (a: Operation, b: Operation): boolean =>
    a.phases.length === b.phases.length && (a.hinge === null) === (b.hinge === null)
    && (!a.hinge || !b.hinge || (len(sub(a.hinge.axis, b.hinge.axis)) <= 1e-3 && len(sub(a.hinge.origin, b.hinge.origin)) <= SAME_MOTION_MM))
    && a.phases.every((p, i) => {
      const q = must(b.phases[i], 'a phase');
      return p.kind === q.kind && len(sub(p.from.offset, q.from.offset)) <= SAME_MOTION_MM && len(sub(p.to.offset, q.to.offset)) <= SAME_MOTION_MM && Math.abs(p.from.angle - q.from.angle) <= 1e-3 && Math.abs(p.to.angle - q.to.angle) <= 1e-3;
    });
  const groups: Operation[][] = [];
  for (const op of ops) {
    const g = groups.find(x => same(must(x[0], 'an operation'), op));
    if (g) g.push(op);
    else groups.push([op]);
  }
  return groups;
}
function counted(project: Project, ids: readonly string[]): string {
  const n = new Map<string, number>();
  for (const id of ids) {
    const name = occName(project, id);
    n.set(name, (n.get(name) ?? 0) + 1);
  }
  return [...n].map(([name, k]) => k > 1 ? `${name} x${k}` : name).join(', ');
}

export function floatingStack(model: GraphModel, joins?: ReadonlySet<string>): LintFinding[] {
  const project = model.project;
  const hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  libraryRun = null;
  const baseCarriers = new Map<string, ReturnType<typeof carrierAxis>>();
  const baseLoose = new Map<string, Vec3 | null>();
  for (const sm of lintSamples(model)) {
    const smCarriers = new Map<string, ReturnType<typeof carrierAxis>>();
    const smLoose = new Map<string, Vec3 | null>();
    const looseOf = (id: string): Vec3 | null => {
      const seat = sm.sample.seat(id);
      const shared = !!seat && seat === project.occ.get(id) && ((!!seat.fastener?.axis && len(seat.fastener.axis) > 1e-9) || (project.connectionsOf?.get(id) ?? []).every(c => c.members.every(m => m.role !== 'fastener' || sm.sample.seat(m.occId)?.fastener === project.occ.get(m.occId)?.fastener)));
      return into(shared ? baseLoose : smLoose, id, () => loosePiece(project, sm, id, hardware));
    };
    const carrierOf = (id: string): ReturnType<typeof carrierAxis> => into(sm.sample.seat(id) === project.occ.get(id) ? baseCarriers : smCarriers, id, () => carrierAxis(sm, id, looseOf));
    for (const step of model.steps) {
      const state = step.kind === 'taught' && (!joins || joins.has(step.join)) ? sm.states.get(step.key) : undefined;
      if (!state?.active) continue;
      for (const beat of state.plan) if (beat.kind !== 'magazine') {
        const ops = [...new Set(beat.moves.flatMap(m => m.ops))].filter(op => !op.copy && !op.stack && !op.unit && (op.kind === 'place' || op.kind === 'slide' || op.kind === 'path'));
        for (const group of rigidGroups(ops)) {
          const first = must(group[0], 'an operation');
          const travel = len(sub(first.start.offset, first.end.offset));
          const movers = group.length === 1 ? [...new Set(first.movers)] : [...new Set(group.flatMap(op => op.movers))];
          if (travel < 1 || movers.length < 2) continue;
          const stacks = stacksOf(sm, movers, looseOf);
          if (!stacks.length) continue;
          const moverSet = new Set(movers), displaced = new Map(displacedOf(first));
          for (const { parts, axis } of stacks) {
            const sorted = [...parts].sort().join(',');
            const key = `${step.key}|${sorted}`;
            if (found.has(key)) continue;
            const partSet = new Set(parts);
            const [u, v] = orthoBasis(axis);
            const boxAt = (id: string, off?: Vec3) => placedBox(sm, id, axis, u, v, off);
            const partBoxes = parts.map(p => boxAt(p));
            const carries = (id: string, targets: readonly (PlacedBox | null)[], idOff?: () => Vec3): boolean => {
              const c = carrierOf(id);
              if (!c || Math.abs(dot(c.axis, axis)) < AXIS_PARALLEL) return false;
              const cb = boxAt(id, idOff?.());
              return targets.every(pb => runsThrough(cb, c.headed, axis, pb));
            };
            const holder = movers.some(id => !partSet.has(id) && (carries(id, partBoxes) || (!looseOf(id) && !carrierOf(id) && parts.some(p => {
              const a = sm.sample.seat(id)?.box, b = sm.sample.seat(p)?.box;
              return !!a && !!b && [0, 1, 2].every(i => (a.min[i] ?? 0) <= (b.max[i] ?? 0) + 0.2 && (b.min[i] ?? 0) <= (a.max[i] ?? 0) + 0.2);
            }))));
            if (holder) continue;
            const startBoxes = parts.map(p => boxAt(p, first.start.offset));
            if (presentOf(first).some(id => !moverSet.has(id) && carries(id, startBoxes, () => add(first.frame, displaced.get(id) ?? [0, 0, 0])))) continue;
            const fromFacts = new Set<string>();
            for (const id of parts) for (const c of project.connectionsOf?.get(id) ?? []) for (const m of c.members) if (m.role === 'fastener') fromFacts.add(m.occId);
            let carrier: string | null = null;
            for (const id of fromFacts) if (!partSet.has(id) && carries(id, partBoxes)) {
              carrier = id;
              break;
            }
            if (!carrier) for (const id of sm.sample.occIds ?? []) if (!fromFacts.has(id) && !partSet.has(id) && carries(id, partBoxes)) {
              carrier = id;
              break;
            }
            const carrierName = carrier ? occName(project, carrier) : null;
            const onto = carrierName ? `the ${carrierName}` : 'a screw, pin or shaft';
            found.set(key, {
              code: 'FLOATING_STACK', join: step.join, sample: sm.sample.label, subject: sorted, warning: true,
              message: `${step.join} moves ${parts.length} loose pieces on one axis (${counted(project, parts)}) together through the air with nothing through them: a hand cannot carry a stack of loose rings, it builds them onto ${onto}`,
              measured: `${parts.length} loose pieces in one rigid group, no screw, pin or shaft through them while they move`,
              expected: `each piece onto ${onto} one at a time, or the stack carried on its screw (a magazine)`, score: parts.length + travel / 1000,
              alternatives: [
                `build it onto ${onto} part by part: ${carrierName ? `put the ${carrierName} in first` : 'put the carrier in first'} and bring each piece onto it in a batch or step of its own`,
                `carry it as a magazine on ${onto}: load the pieces as a stack (how.kind "stack", the pieces in order${carrierName ? ` and the ${carrierName} last` : ''})`,
              ],
              detail: { step: step.key, parts, names: parts.map(id => occName(project, id)), inputs: [...new Set(group.filter(op => op.movers.some(m => partSet.has(m))).map(op => op.input))].sort((a, b) => a - b), ...(carrier ? { carrier } : {}) },
            });
          }
        }
      }
    }
  }
  return [...found.values()];
}

export function fastenerApproachUneven(model: GraphModel, joins?: ReadonlySet<string>): LintFinding[] {
  const project = model.project;
  const hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  for (const sm of lintSamples(model)) for (const step of model.steps) if (step.kind === 'taught' && (!joins || joins.has(step.join))) {
    for (const pattern of stepPatterns(project, sm, step.key, hardware, 2)) if (pattern.part) {
      const byLength = new Map<number, { id: string; input: number; distance: number }[]>();
      for (const s of pattern.screws) if (s.op.kind === 'screw' && !s.op.stack) {
        const length = screwLength(project, sm, s.id);
        if (length && length > 0) pushMap(byLength, Math.round(length * 2) / 2, { id: s.id, input: s.op.input, distance: len(sub(s.op.start.offset, s.op.end.offset)) });
      }
      for (const [lengthMm, group] of byLength) if (group.length >= 2) {
        const distances = group.map(g => g.distance);
        const min = Math.min(...distances);
        const max = Math.max(...distances);
        if (max - min <= FASTENER_APPROACH_SPREAD_MM + 1e-6) continue;
        const ids = group.map(g => g.id).sort();
        const key = `${step.join}|${ids.join(',')}`;
        if (found.has(key)) continue;
        found.set(key, {
          code: 'FASTENER_APPROACH_UNEVEN', join: step.join, sample: sm.sample.label, subject: ids.join(','), warning: true,
          message: `${step.join} approaches identical ${round(lengthMm)} mm screws of ${names(project, [pattern.part])} (${names(project, ids)}) from uneven distances (${round(min)} to ${round(max)} mm): use one consistent shared approach distance across a clamping pattern`,
          measured: `${round(min)}..${round(max)} mm across ${group.length} screws`, expected: `consistent approach within ${FASTENER_APPROACH_SPREAD_MM} mm (use a shared set-var distance)`, score: (max - min) / Math.max(1, min),
          alternatives: [`use one shared set-var distance (about ${round(min)} mm) across the inputs driving this bolt pattern`],
          detail: { step: step.key, part: pattern.part, lengthMm: round(lengthMm), minDistanceMm: round(min), maxDistanceMm: round(max), inputs: [...new Set(group.map(g => g.input))].sort((a, b) => a - b), screws: ids },
        });
      }
    }
  }
  return [...found.values()];
}

export function hardwareLint(model: GraphModel, joins?: readonly string[], authored: Pick<Graph, 'joins'> = model.graph): LintFinding[] {
  const only = joins ? new Set(joins) : undefined;
  activePatterns = new WeakMap();
  try {
    return [...tightenOrder(model, only, authored), ...fastenerApproachUneven(model, only), ...screwApproachLong(model, only, authored), ...floatingStack(model, only)].sort((a, b) => a.code.localeCompare(b.code) || b.score - a.score);
  }
  finally { activePatterns = null; }
}
