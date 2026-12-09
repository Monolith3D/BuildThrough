import type { Graph, Input, Problem } from './model.ts';
import { isVarRef } from './model.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import type { Operation } from './operations.ts';
import type { Project } from './project.ts';
import { hardwareOf } from './project.ts';
import { faceLibrary, libraryHoles } from './faces.ts';
import type { Vec3 } from './vec.ts';
import { add, cross, dot, extentAlong, invertRigid, len, scale, sub, transformDir, unit } from './vec.ts';
import { must } from '../checked.ts';

export interface LintFinding extends Problem {
  measured: string
  expected: string
  verify: string
  score: number
  detail?: Record<string, unknown>
}

export const TIGHTEN_MIN_SCREWS = 4;
export const SCREW_APPROACH_LENGTHS = 3;
export const SCREW_APPROACH_FLOOR_MM = 25;
export const FASTENER_APPROACH_SPREAD_MM = 2;
const SCREW_APPROACH_SUGGESTED_MIN_MM = 12;

const AXIS_PARALLEL = Math.cos(10 * Math.PI / 180);
const PLANE_TOL_MM = 6;

type Json = Record<string, unknown>;
const names = (project: Project, ids: readonly string[]): string => [...new Set(ids.map(id => project.occ.get(id)?.name ?? id))].join(', ');
const round = (v: number, d = 1): number => Math.round(v * 10 ** d) / 10 ** d;

function lintSamples(model: GraphModel): SampleModel[] {
  const checked = model.project.checkSamples ? new Set([...model.project.checkSamples.values()]) : new Set();
  const stored = model.samples.filter(sm => sm.sample.stored);
  const chosen = stored.filter(sm => checked.has(sm.sample));
  return chosen.length ? chosen : stored;
}

interface DrivenScrew { op: Operation; beat: number; slot: number; seq: number }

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
        const driven = op.screw && (op.kind === 'screw' || op.kind === 'retighten' || op.kind === 'push');
        const screw = op.movers[0];
        if (!driven || !screw || seen.has(screw)) continue;
        seen.add(screw);
        out.push({ op, beat: beatIndex, slot, seq: seq++ });
      }
    }
  });
  return out.sort((a, b) => a.beat - b.beat || a.slot - b.slot || a.seq - b.seq);
}

function placed(sm: SampleModel, op: Operation): { id: string; at: Vec3; axis: Vec3 } | null {
  const id = op.movers[0];
  const seat = id ? sm.sample.seat(id) : undefined;
  if (!id || !seat) return null;
  const travel = sub(op.start.offset, op.end.offset);
  const axis = seat.fastener?.head ?? (len(travel) > 1e-6 ? travel : seat.fastener?.axis ?? null);
  if (!axis || !(len(axis) > 1e-9)) return null;
  const n = len(axis);
  return { id, at: seat.center, axis: [axis[0] / n, axis[1] / n, axis[2] / n] };
}

function clampedBy(project: Project, screw: string, hardware: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const c of project.connectionsOf?.get(screw) ?? []) {
    if (!c.members.some(m => m.occId === screw && m.role === 'fastener')) continue;
    for (const m of c.members) if (m.role === 'clamped' && !hardware.has(m.occId) && !project.occ.get(m.occId)?.fastener) out.add(m.occId);
  }
  return [...out];
}

interface Pattern { part: string | null; axis: Vec3; screws: { id: string; at: Vec3; axis: Vec3; op: Operation; beat: number; slot: number; seq: number }[] }

function patternsOf(project: Project, sm: SampleModel, items: readonly DrivenScrew[], hardware: ReadonlySet<string>, minScrews = TIGHTEN_MIN_SCREWS): Pattern[] {
  const screws = items.flatMap(item => { const p = placed(sm, item.op); return p ? [{ ...p, ...item }] : []; });
  const byPart = new Map<string, typeof screws>();
  for (const s of screws) {
    const parts = clampedBy(project, s.id, hardware);
    for (const part of parts.length ? parts : ['']) byPart.set(part, [...(byPart.get(part) ?? []), s]);
  }
  const out: Pattern[] = [];
  for (const [part, members] of byPart) {
    const sides: { first: typeof screws[number]; members: typeof screws }[] = [];
    for (const s of members) {
      const side = sides.find(({ first }) => dot(first.axis, s.axis) > AXIS_PARALLEL && Math.abs(dot(sub(s.at, first.at), first.axis)) <= PLANE_TOL_MM);
      if (side) side.members.push(s); else sides.push({ first: s, members: [s] });
    }
    for (const side of sides) if (side.members.length >= minScrews) out.push({ part: part || null, axis: side.first.axis, screws: side.members });
  }
  const key = (p: Pattern): string => p.screws.map(s => s.id).sort().join(',');
  const size = (part: string | null): number => { const b = part ? sm.sample.seat(part)?.box : undefined; return b ? [0, 1, 2].reduce((v, i) => v * Math.max(1e-3, (b.max[i] ?? 0) - (b.min[i] ?? 0)), 1) : 0; };
  const byKey = new Map<string, Pattern>();
  for (const p of out) { const known = byKey.get(key(p)); if (!known || size(p.part) > size(known.part)) byKey.set(key(p), p); }
  const unique = [...byKey.values()];
  return unique.filter(p => !unique.some(q => q !== p && q.screws.length > p.screws.length && p.screws.every(s => q.screws.some(t => t.id === s.id))));
}

function planar(axis: Vec3, points: readonly Vec3[]): [number, number][] {
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u0: Vec3 = [helper[1] * axis[2] - helper[2] * axis[1], helper[2] * axis[0] - helper[0] * axis[2], helper[0] * axis[1] - helper[1] * axis[0]];
  const nu = len(u0), u: Vec3 = [u0[0] / nu, u0[1] / nu, u0[2] / nu];
  const v: Vec3 = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2], axis[0] * u[1] - axis[1] * u[0]];
  return points.map(p => [dot(p, u), dot(p, v)]);
}

const dist2 = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function crissCross(points: readonly [number, number][]): { row: boolean; violations: number; checks: number; suggested: number[]; central: number[] } {
  const n = points.length;
  const c: [number, number] = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of points) { const x = p[0] - c[0], y = p[1] - c[1]; sxx += x * x; syy += y * y; sxy += x * y; }
  const mean = (sxx + syy) / 2 / n, diff = Math.sqrt(((sxx - syy) / 2 / n) ** 2 + (sxy / n) ** 2);
  const major = Math.sqrt(Math.max(0, mean + diff)), minor = Math.sqrt(Math.max(0, mean - diff));
  const radius = Math.max(...points.map(p => dist2(p, c)));
  const order = points.map((_, i) => i);
  if (minor < Math.max(2, 0.12 * major)) return { row: true, violations: 0, checks: 0, suggested: order, central: [] };
  const tol = Math.max(1, 0.1 * radius);
  const at = (i: number): readonly [number, number] => must(points[i], 'a pattern point');
  const central = order.filter(i => dist2(at(i), c) < 0.15 * radius);
  const ring = order.filter(i => !central.includes(i));
  const mirror = (i: number): [number, number] => [2 * c[0] - at(i)[0], 2 * c[1] - at(i)[1]];
  const nearestTo = (target: [number, number], among: readonly number[]): number => Math.min(...among.map(j => dist2(at(j), target)));
  const spread = (j: number, done: readonly number[]): number => Math.min(...done.map(k => dist2(at(j), at(k))));
  let violations = 0, checks = 0;
  for (let k = 0; k + 1 < ring.length; k += 2) {
    const a = must(ring[k], 'a ring screw'), b = must(ring[k + 1], 'a ring screw'), left = ring.slice(k + 1);
    checks++;
    if (dist2(at(b), mirror(a)) > nearestTo(mirror(a), left) + tol) violations++;
    if (ring.length >= 6 && k >= 2) {
      const done = ring.slice(0, k), open = ring.slice(k);
      checks++;
      if (spread(a, done) < Math.max(...open.map(j => spread(j, done))) - tol) violations++;
    }
  }
  const suggested = [...central];
  const left = [...ring], done: number[] = [];
  for (let first = left[0]; first !== undefined; first = left[0]) {
    let pick = first;
    const last = done.at(-1);
    if (last !== undefined && done.length % 2 === 1) {
      const best = nearestTo(mirror(last), left);
      pick = left.find(j => dist2(at(j), mirror(last)) <= best + tol) ?? first;
    } else if (last !== undefined && ring.length >= 6) {
      const most = Math.max(...left.map(j => spread(j, done)));
      pick = left.find(j => spread(j, done) >= most - tol) ?? first;
    }
    done.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  suggested.push(...done);
  return { row: false, violations, checks, suggested, central };
}

function pasteOf(graph: Pick<Graph, 'joins'>, join: string, ordered: readonly string[]): Json | null {
  const written = graph.joins.find(x => x.id === join)?.inputs ?? [];
  const at = ordered.map(id => written.findIndex(i => !!i.part?.occ?.includes(id)));
  if (!at.length || at.some(k => k < 0)) return null;
  const inputs: Input[] = written.map(i => structuredClone(i));
  const occOf = (k: number): string[] => [...(inputs[k]?.part?.occ ?? [])];
  const k = must(at[0], 'an input');
  if (new Set(at).size === 1) {
    const input = must(inputs[k], 'an input'), list = occOf(k);
    const slots = list.map((id, n) => ordered.includes(id) ? n : -1).filter(n => n >= 0);
    slots.forEach((slot, n) => { list[slot] = must(ordered[n], 'a screw'); });
    inputs[k] = { ...input, part: { ...input.part, occ: list } };
  } else if (new Set(at).size === ordered.length && at.every(i => occOf(i).length === 1)) {
    const slots = [...at].sort((a, b) => a - b);
    slots.forEach((slot, n) => { inputs[slot] = structuredClone(must(written[must(at[n], 'an input')], 'an input')); });
  } else return null;
  return { op: 'edit', id: join, set: { inputs }, reason: 'Drive the bolt pattern criss-cross: opposite screws in pairs.' };
}

export function tightenOrder(model: GraphModel, joins?: ReadonlySet<string>, authored: Pick<Graph, 'joins'> = model.graph): LintFinding[] {
  const project = model.project, hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  for (const sm of lintSamples(model)) for (const step of model.steps) {
    if (step.kind !== 'taught' || (joins && !joins.has(step.join))) continue;
    for (const pattern of patternsOf(project, sm, drivenScrews(sm, step.key), hardware)) {
      const ids = pattern.screws.map(s => s.id);
      const key = `${step.join}|${[...ids].sort().join(',')}`;
      if (found.has(key)) continue;
      const flat = planar(pattern.axis, pattern.screws.map(s => s.at));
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
      const cx = flat.reduce((s, p) => s + p[0], 0) / flat.length, cy = flat.reduce((s, p) => s + p[1], 0) / flat.length;
      const paste = simultaneous ? null : pasteOf(authored, step.join, ordered);
      const part = pattern.part ? ` of ${names(project, [pattern.part])}` : '';
      found.set(key, {
        code: 'TIGHTEN_ORDER', join: step.join, sample: sm.sample.label, subject: [...ids].sort().join(','), warning: true,
        message: simultaneous
          ? `${step.join} drives ${maxInSlot} of ${ids.length} screws${part} (${names(project, ids)}) simultaneously in one slot: stagger a bolt pattern in criss-cross pairs${ids.length >= 6 ? ' (star order)' : ''}`
          : `${step.join} drives the ${ids.length} screws${part} (${names(project, ids)}) in a plain sequence: a bolt pattern is tightened criss-cross, opposite screws in pairs${ids.length >= 6 ? ', in star order' : ''}`,
        measured: simultaneous ? `${maxInSlot} screws driven in the same slot` : `driven ${ids.join(' ')}`,
        expected: `criss-cross ${ordered.join(' ')}`,
        verify: `compile: lint no longer lists TIGHTEN_ORDER on ${step.join}`,
        score: (simultaneous ? 1 : verdict.violations / Math.max(1, verdict.checks)) + ids.length / 100,
        alternatives: [simultaneous ? 'remove concurrent pairing for this bolt pattern in set-teaching so at most one opposite pair drives per slot' : paste ? 'apply detail.paste (the join\'s inputs with the screws in criss-cross order), then compile' : 'order the bolt pattern in criss-cross pairs using size-independent selectors (side:"base:..." or @position batches)'],
        detail: {
          step: step.key, part: pattern.part, driven: ids, suggested: ordered, centralFirst: verdict.central.map(idOf), ...(simultaneous ? { simultaneous: true, maxInSlot } : {}),
          positions: Object.fromEntries(ids.map((id, i) => { const p = must(flat[i], 'a pattern point'); return [id, [round(p[0] - cx), round(p[1] - cy)]]; })),
          ...(paste ? { paste } : {}),
        },
      });
    }
  }
  return [...found.values()];
}

export function screwLength(project: Project, sm: SampleModel, id: string): number | null {
  const name = project.occ.get(id)?.name ?? '';
  const m = /\bM\d+(?:[.,]\d+)?\s*[x×]\s*(\d+(?:[.,]\d+)?)/i.exec(name);
  if (m?.[1]) return Number(m[1].replace(',', '.'));
  const seat = sm.sample.seat(id), axis = seat?.fastener?.axis;
  if (!seat || !axis) return null;
  const n = len(axis) || 1;
  return [0, 1, 2].reduce((s, i) => s + Math.abs((axis[i] ?? 0) / n) * ((seat.box.max[i] ?? 0) - (seat.box.min[i] ?? 0)), 0);
}

export function screwApproachLong(model: GraphModel, joins?: ReadonlySet<string>, authored: Pick<Graph, 'joins'> = model.graph): LintFinding[] {
  const project = model.project;
  const found = new Map<string, LintFinding & { screws: Set<string> }>();
  for (const sm of lintSamples(model)) for (const [join, ops] of sm.operations) {
    if (joins && !joins.has(join)) continue;
    const j = model.graph.joins.find(x => x.id === join);
    for (const op of ops) {
      if (op.kind !== 'screw' || op.stack || !op.movers[0]) continue;
      const input = j?.inputs?.[op.input], written = authored.joins.find(x => x.id === join)?.inputs?.[op.input];
      if (!input || input.how.kind !== 'screw') continue;
      const screw = op.movers[0], length = screwLength(project, sm, screw);
      const distance = len(sub(op.start.offset, op.end.offset));
      if (!length || !(length > 0)) continue;
      const limit = Math.max(SCREW_APPROACH_LENGTHS * length, SCREW_APPROACH_FLOOR_MM);
      if (distance <= limit + 1e-6) continue;
      const key = `${join}|${op.input}`, known = found.get(key);
      if (known) { known.screws.add(screw); known.score = Math.max(known.score, distance / limit); continue; }
      const suggested = Math.min(Math.ceil(limit), Math.max(SCREW_APPROACH_SUGGESTED_MIN_MM, Math.ceil(2 * length)));
      const shared = isVarRef(written?.how.distance) ? written.how.distance.var : null;
      found.set(key, {
        code: 'SCREW_APPROACH_LONG', join, sample: sm.sample.label, subject: `inputs[${op.input}]`, warning: true, screws: new Set([screw]),
        message: `${join} inputs[${op.input}] starts its ${names(project, [screw])} ${round(distance)} mm from the hole, ${round(distance / length)} times its ${round(length)} mm length: a screw arrives from a short distance scaled to its length`,
        measured: `${round(distance)} mm start for a ${round(length)} mm screw`,
        expected: `at most ${round(limit)} mm (${SCREW_APPROACH_LENGTHS} lengths, never under ${SCREW_APPROACH_FLOOR_MM} mm)`,
        verify: `compile: lint no longer lists SCREW_APPROACH_LONG on ${join} inputs[${op.input}]`,
        score: distance / limit,
        alternatives: [shared ? `the distance is the shared value ${shared}: give this input its own how.distance of about ${suggested} mm, or set-var ${shared} if every screw using it is this short` : `set inputs[${op.input}].how.distance to about ${suggested} mm`],
        detail: { input: op.input, screw, length: round(length), distance: round(distance), limit: round(limit), suggestedDistance: suggested, ...(shared ? { sharedValue: shared } : {}) },
      });
    }
  }
  return [...found.values()].map(({ screws, ...f }) => ({ ...f, detail: { ...f.detail, screws: [...screws] } }));
}

const STACK_AXIS_PARALLEL = Math.cos(10 * Math.PI / 180);
const STACK_COAXIAL_MM = 1;
const LOOSE_PIECE_MAX_MM = 30;
const SHAFT_ASPECT = 2.5;
const SAME_MOTION_MM = 0.1;

function pieceAxis(project: Project, sm: SampleModel, id: string): Vec3 | null {
  const own = sm.sample.seat(id)?.fastener?.axis;
  if (own && len(own) > 1e-9) return unit(own);
  for (const c of project.connectionsOf?.get(id) ?? []) {
    if (!c.members.some(m => m.occId === id && (m.role === 'clamped' || m.role === 'threaded-into'))) continue;
    const screw = c.members.find(m => m.role === 'fastener')?.occId;
    const axis = (screw ? sm.sample.seat(screw)?.fastener?.axis : null) ?? c.axis;
    if (axis && len(axis) > 1e-9) return unit(axis);
  }
  return null;
}

let libraryRun: { project: Project; library: ReturnType<typeof faceLibrary> } | null = null;
function libraryOf(project: Project): ReturnType<typeof faceLibrary> {
  if (libraryRun?.project !== project) {
    let library: ReturnType<typeof faceLibrary> = null;
    try { library = faceLibrary(project); } catch { library = null; }
    libraryRun = { project, library };
  }
  return libraryRun.library;
}

const throughBores = new WeakMap<object, Map<string, boolean | null>>();
function hasThroughBore(project: Project, id: string, axisWorld: Vec3, sm: SampleModel): boolean | null {
  const geomId = project.occ.get(id)?.geomId, seat = sm.sample.seat(id);
  if (!geomId || !seat) return null;
  const library = libraryOf(project);
  if (!library) return null;
  const local = unit(transformDir(invertRigid(seat.world), axisWorld));
  const key = `${geomId}|${local.map(v => Math.abs(v).toFixed(2)).join(',')}`;
  let known = throughBores.get(library);
  if (!known) throughBores.set(library, known = new Map<string, boolean | null>());
  if (!known.has(key)) {
    let answer: boolean | null = null;
    try {
      if (library.meshes(geomId).length) answer = libraryHoles(library, geomId).some(h => Math.abs(dot(unit(h.axis), local)) >= STACK_AXIS_PARALLEL && h.ends.every(e => e.state === 'open'));
    } catch { answer = null; }
    known.set(key, answer);
  }
  return known.get(key) ?? null;
}

function loosePiece(project: Project, sm: SampleModel, id: string, hardware: ReadonlySet<string>): Vec3 | null {
  const occ = project.occ.get(id), seat = sm.sample.seat(id);
  if (!occ || !seat || seat.fastener?.head) return null;
  const roles = (project.connectionsOf?.get(id) ?? []).flatMap(c => c.members.filter(m => m.occId === id).map(m => m.role));
  const size = Math.max(...[0, 1, 2].map(i => (seat.box.max[i] ?? 0) - (seat.box.min[i] ?? 0)));
  const clampedOnly = roles.length > 0 && roles.every(r => r === 'clamped') && size <= LOOSE_PIECE_MAX_MM;
  if (!hardware.has(id) && !clampedOnly) return null;
  const axis = pieceAxis(project, sm, id);
  if (!axis) return null;
  if (hardware.has(id) && seat.fastener && hasThroughBore(project, id, axis, sm) === false) return null;
  return axis;
}

function carrierAxis(project: Project, sm: SampleModel, id: string, hardware: ReadonlySet<string>): { axis: Vec3; headed: boolean } | null {
  const seat = sm.sample.seat(id);
  if (!seat) return null;
  if (seat.fastener?.head && len(seat.fastener.axis) > 1e-9) return { axis: unit(seat.fastener.axis), headed: true };
  if (seat.fastener && len(seat.fastener.axis) > 1e-9) return loosePiece(project, sm, id, hardware) ? null : { axis: unit(seat.fastener.axis), headed: false };
  const size = [0, 1, 2].map(i => (seat.box.max[i] ?? 0) - (seat.box.min[i] ?? 0));
  const k = size.indexOf(Math.max(...size));
  if (!size.every((v, i) => i === k || (size[k] ?? 0) >= SHAFT_ASPECT * v)) return null;
  return { axis: [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0], headed: false };
}

function placedBox(sm: SampleModel, id: string, axis: Vec3, offset: Vec3 = [0, 0, 0]): { centre: Vec3; along: [number, number]; across: number } | null {
  const seat = sm.sample.seat(id);
  if (!seat) return null;
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(axis, helper)), v = cross(axis, u);
  const at = (p: Vec3): Vec3 => add(p, offset);
  const box = { min: at(seat.box.min), max: at(seat.box.max) };
  const along = extentAlong(box, axis);
  const across = Math.max(...[u, v].map(d => { const [a, b] = extentAlong(box, d); return b - a; }));
  return { centre: at(seat.center), along, across };
}

function runsThrough(carrier: ReturnType<typeof placedBox>, headed: boolean, axis: Vec3, piece: ReturnType<typeof placedBox>): boolean {
  if (!carrier || !piece) return false;
  const off = sub(piece.centre, carrier.centre), along = dot(off, axis);
  if (len(sub(off, scale(axis, along))) > STACK_COAXIAL_MM) return false;
  if (!headed && carrier.across > piece.across + 0.5) return false;
  const at = dot(piece.centre, axis);
  return at >= carrier.along[0] - 1e-6 && at <= carrier.along[1] + 1e-6;
}

function stacksOf(project: Project, sm: SampleModel, ids: readonly string[], hardware: ReadonlySet<string>): { parts: string[]; axis: Vec3 }[] {
  const pieces = ids.flatMap(id => { const axis = loosePiece(project, sm, id, hardware), seat = sm.sample.seat(id); return axis && seat ? [{ id, axis, centre: seat.center }] : []; });
  const root = pieces.map((_, i) => i);
  const find = (i: number): number => { let r = i; while (root[r] !== r) r = root[r] ?? r; return r; };
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    const a = must(pieces[i], 'a piece'), b = must(pieces[j], 'a piece');
    if (Math.abs(dot(a.axis, b.axis)) < STACK_AXIS_PARALLEL) continue;
    const off = sub(b.centre, a.centre);
    if (len(sub(off, scale(a.axis, dot(off, a.axis)))) <= STACK_COAXIAL_MM) root[find(j)] = find(i);
  }
  const groups = new Map<number, typeof pieces>();
  pieces.forEach((p, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), p]));
  return [...groups.values()].filter(g => g.length >= 2).map(g => ({ parts: g.map(p => p.id), axis: must(g[0], 'a piece').axis }));
}

function rigidGroups(ops: readonly Operation[]): Operation[][] {
  const same = (a: Operation, b: Operation): boolean => {
    if (a.phases.length !== b.phases.length || (a.hinge === null) !== (b.hinge === null)) return false;
    if (a.hinge && b.hinge && (len(sub(a.hinge.axis, b.hinge.axis)) > 1e-3 || len(sub(a.hinge.origin, b.hinge.origin)) > SAME_MOTION_MM)) return false;
    return a.phases.every((p, i) => { const q = must(b.phases[i], 'a phase'); return p.kind === q.kind && len(sub(p.from.offset, q.from.offset)) <= SAME_MOTION_MM && len(sub(p.to.offset, q.to.offset)) <= SAME_MOTION_MM && Math.abs(p.from.angle - q.from.angle) <= 1e-3 && Math.abs(p.to.angle - q.to.angle) <= 1e-3; });
  };
  const groups: Operation[][] = [];
  for (const op of ops) { const g = groups.find(x => same(must(x[0], 'an operation'), op)); if (g) g.push(op); else groups.push([op]); }
  return groups;
}

function counted(project: Project, ids: readonly string[]): string {
  const n = new Map<string, number>();
  for (const id of ids) { const name = project.occ.get(id)?.name ?? id; n.set(name, (n.get(name) ?? 0) + 1); }
  return [...n].map(([name, k]) => k > 1 ? `${name} x${k}` : name).join(', ');
}

function finalCarrier(project: Project, sm: SampleModel, parts: readonly string[], axis: Vec3, carrierOf: (id: string) => ReturnType<typeof carrierAxis>): string | null {
  const fromFacts = new Set(parts.flatMap(id => (project.connectionsOf?.get(id) ?? []).flatMap(c => c.members.filter(m => m.role === 'fastener').map(m => m.occId))));
  const all = [...fromFacts, ...(sm.sample.occIds ?? [])];
  for (const id of all) {
    if (parts.includes(id)) continue;
    const c = carrierOf(id);
    if (!c || Math.abs(dot(c.axis, axis)) < STACK_AXIS_PARALLEL) continue;
    const box = placedBox(sm, id, axis);
    if (parts.every(p => runsThrough(box, c.headed, axis, placedBox(sm, p, axis)))) return id;
  }
  return null;
}

export function floatingStack(model: GraphModel, joins?: ReadonlySet<string>): LintFinding[] {
  const project = model.project, hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  libraryRun = null;
  for (const sm of lintSamples(model)) {
    const carriers = new Map<string, ReturnType<typeof carrierAxis>>();
    const carrierOf = (id: string): ReturnType<typeof carrierAxis> => { if (!carriers.has(id)) carriers.set(id, carrierAxis(project, sm, id, hardware)); return carriers.get(id) ?? null; };
    for (const step of model.steps) {
      if (step.kind !== 'taught' || (joins && !joins.has(step.join))) continue;
      const state = sm.states.get(step.key);
      if (!state?.active) continue;
      for (const beat of state.plan) {
        if (beat.kind === 'magazine') continue;
        const ops = beat.moves.flatMap(m => m.ops).filter((op, i, all) => all.indexOf(op) === i && !op.copy && !op.stack && !op.unit && (op.kind === 'place' || op.kind === 'slide' || op.kind === 'path'));
        for (const group of rigidGroups(ops)) {
          const first = must(group[0], 'an operation');
          if (len(sub(first.start.offset, first.end.offset)) < 1) continue;
          const movers = [...new Set(group.flatMap(op => op.movers))];
          if (movers.length < 2) continue;
          for (const stack of stacksOf(project, sm, movers, hardware)) {
            const { axis } = stack;
            const pieceAt = (id: string, offset?: Vec3) => placedBox(sm, id, axis, offset);
            const others = movers.filter(id => !stack.parts.includes(id));
            const holder = others.find(id => {
              const c = carrierOf(id);
              if (c && Math.abs(dot(c.axis, axis)) >= STACK_AXIS_PARALLEL && stack.parts.every(p => runsThrough(pieceAt(id), c.headed, axis, pieceAt(p)))) return true;
              return !loosePiece(project, sm, id, hardware) && !c && stack.parts.some(p => { const a = sm.sample.seat(id)?.box, b = sm.sample.seat(p)?.box; return !!a && !!b && [0, 1, 2].every(i => (a.min[i] ?? 0) <= (b.max[i] ?? 0) + 0.2 && (b.min[i] ?? 0) <= (a.max[i] ?? 0) + 0.2); });
            });
            if (holder) continue;
            const start = first.start.offset, displaced = new Map(first.displaced);
            const standing = first.present.filter(id => !movers.includes(id)).find(id => {
              const c = carrierOf(id);
              return !!c && Math.abs(dot(c.axis, axis)) >= STACK_AXIS_PARALLEL && stack.parts.every(p => runsThrough(pieceAt(id, add(first.frame, displaced.get(id) ?? [0, 0, 0])), c.headed, axis, pieceAt(p, start)));
            });
            if (standing) continue;
            const parts = stack.parts, key = `${step.key}|${[...parts].sort().join(',')}`;
            if (found.has(key)) continue;
            const carrier = finalCarrier(project, sm, parts, axis, carrierOf);
            const carrierName = carrier ? project.occ.get(carrier)?.name ?? carrier : null;
            const onto = carrierName ? `the ${carrierName}` : 'a screw, pin or shaft';
            found.set(key, {
              code: 'FLOATING_STACK', join: step.join, sample: sm.sample.label, subject: [...parts].sort().join(','), warning: true,
              message: `${step.join} moves ${parts.length} loose pieces on one axis (${counted(project, parts)}) together through the air with nothing through them: a hand cannot carry a stack of loose rings, it builds them onto ${onto}`,
              measured: `${parts.length} loose pieces in one rigid group, no screw, pin or shaft through them while they move`,
              expected: `each piece onto ${onto} one at a time, or the stack carried on its screw (a magazine)`,
              verify: `compile: lint no longer lists FLOATING_STACK on ${step.key}`,
              score: parts.length + len(sub(first.start.offset, first.end.offset)) / 1000,
              alternatives: [
                `build it onto ${onto} part by part: ${carrierName ? `put the ${carrierName} in first` : 'put the carrier in first'} and bring each piece onto it in a batch or step of its own`,
                `carry it as a magazine on ${onto}: load the pieces as a stack (how.kind "stack", the pieces in order${carrierName ? ` and the ${carrierName} last` : ''})`,
              ],
              detail: { step: step.key, parts, names: parts.map(id => project.occ.get(id)?.name ?? id), inputs: [...new Set(group.filter(op => op.movers.some(m => parts.includes(m))).map(op => op.input))].sort((a, b) => a - b), ...(carrier ? { carrier } : {}) },
            });
          }
        }
      }
    }
  }
  return [...found.values()];
}

export function fastenerApproachUneven(model: GraphModel, joins?: ReadonlySet<string>): LintFinding[] {
  const project = model.project, hardware = hardwareOf(project);
  const found = new Map<string, LintFinding>();
  for (const sm of lintSamples(model)) for (const step of model.steps) {
    if (step.kind !== 'taught' || (joins && !joins.has(step.join))) continue;
    for (const pattern of patternsOf(project, sm, drivenScrews(sm, step.key), hardware, 2)) {
      if (!pattern.part) continue;
      const byLength = new Map<number, { id: string; input: number; distance: number }[]>();
      for (const s of pattern.screws) {
        if (s.op.kind !== 'screw' || s.op.stack) continue;
        const length = screwLength(project, sm, s.id);
        if (!length || !(length > 0)) continue;
        const bucket = Math.round(length * 2) / 2;
        const distance = len(sub(s.op.start.offset, s.op.end.offset));
        byLength.set(bucket, [...(byLength.get(bucket) ?? []), { id: s.id, input: s.op.input, distance }]);
      }
      for (const [lengthMm, group] of byLength) {
        if (group.length < 2) continue;
        const distances = group.map(g => g.distance);
        const min = Math.min(...distances), max = Math.max(...distances);
        if (max - min <= FASTENER_APPROACH_SPREAD_MM + 1e-6) continue;
        const ids = group.map(g => g.id).sort();
        const key = `${step.join}|${ids.join(',')}`;
        if (found.has(key)) continue;
        const part = ` of ${names(project, [pattern.part])}`;
        found.set(key, {
          code: 'FASTENER_APPROACH_UNEVEN', join: step.join, sample: sm.sample.label, subject: ids.join(','), warning: true,
          message: `${step.join} approaches identical ${round(lengthMm)} mm screws${part} (${names(project, ids)}) from uneven distances (${round(min)} to ${round(max)} mm): use one consistent shared approach distance across a clamping pattern`,
          measured: `${round(min)}..${round(max)} mm across ${group.length} screws`,
          expected: `consistent approach within ${FASTENER_APPROACH_SPREAD_MM} mm (use a shared set-var distance)`,
          verify: `compile: lint no longer lists FASTENER_APPROACH_UNEVEN on ${step.join}`,
          score: (max - min) / Math.max(1, min),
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
  return [...tightenOrder(model, only, authored), ...fastenerApproachUneven(model, only), ...screwApproachLong(model, only, authored), ...floatingStack(model, only)].sort((a, b) => a.code.localeCompare(b.code) || b.score - a.score);
}
