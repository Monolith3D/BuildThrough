import { at, numAt } from '../checked.ts';
import type { Mat } from '../numeric.ts';
import { add, invertRigid, len, mul, sub, transformBox, transformDir, transformPoint, type Box, type Vec3 } from './vec.ts';
import type { SampleModel } from './resolve.ts';
import type { Beat, Operation, Pose } from './operations.ts';
import { PartSet } from './part_set.ts';
import { into } from './util.ts';

export const HALF_TURN_RAD = Math.PI - 1e-2;
export interface FrameRotation {
  matrix: Mat;
  pivot: Vec3;
  part: string;
  local: Vec3;
  axis?: Vec3
}
export const IDENTITY: Mat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

export function turnMatrix(axis: Vec3, origin: Vec3, angle: number): Mat {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const r = [[t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0], [t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0], [t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0], [0, 0, 0, 1]];
  const v = sub(origin, transformDir(r, origin));
  for (let i = 0; i < 3; i++) at(r, i)[3] = numAt(v, i);
  return r;
}

export const transformedBox = (box: Box, matrix: Mat): Box => transformBox(matrix, box);
const sameMat = (a: FrameRotation | undefined, b: FrameRotation | undefined, n: number): boolean => {
  const x = a?.matrix ?? IDENTITY, y = b?.matrix ?? IDENTITY;
  if (x === y) return true;
  for (let i = 0; i < n; i++) {
    const rx = at(x, i), ry = at(y, i);
    for (let j = 0; j < n; j++) if (!(Math.abs(numAt(rx, j) - numAt(ry, j)) < 1e-6)) return false;
  }
  return true;
};
export const sameRotation = (a?: FrameRotation, b?: FrameRotation): boolean => sameMat(a, b, 3);
export const sameTransform = (a?: FrameRotation, b?: FrameRotation): boolean => sameMat(a, b, 4);

export function rotationAt(op: Operation, p: string, pose: Pose): FrameRotation | undefined {
  const base = op.rotations?.get(p);
  if (!op.hinge || Math.abs(pose.angle) < 1e-12) return base;
  const h = op.hinge;
  return { matrix: mul(turnMatrix(h.axis, h.origin, pose.angle), base?.matrix ?? IDENTITY), pivot: base ? transformPoint(invertRigid(base.matrix), h.origin) : h.origin, part: h.part, local: h.local, axis: h.axis };
}

export function matrixQuaternion(m: Mat): number[] {
  const a = at(m, 0);
  const b = at(m, 1);
  const c = at(m, 2);
  const a0 = numAt(a, 0);
  const a1 = numAt(a, 1);
  const a2 = numAt(a, 2);
  const b0 = numAt(b, 0);
  const b1 = numAt(b, 1);
  const b2 = numAt(b, 2);
  const c0 = numAt(c, 0);
  const c1 = numAt(c, 1);
  const c2 = numAt(c, 2);
  const trace = a0 + b1 + c2;
  let q: number[];
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    q = [(c1 - b2) / s, (a2 - c0) / s, (b0 - a1) / s, s / 4];
  }
  else if (a0 > b1 && a0 > c2) {
    const s = 2 * Math.sqrt(1 + a0 - b1 - c2);
    q = [s / 4, (a1 + b0) / s, (a2 + c0) / s, (c1 - b2) / s];
  }
  else if (b1 > c2) {
    const s = 2 * Math.sqrt(1 + b1 - a0 - c2);
    q = [(a1 + b0) / s, s / 4, (b2 + c1) / s, (a2 - c0) / s];
  }
  else {
    const s = 2 * Math.sqrt(1 + c2 - a0 - b1);
    q = [(a2 + c0) / s, (b2 + c1) / s, s / 4, (b0 - a1) / s];
  }
  const n = Math.hypot(...q);
  return q.map(v => v / n);
}

const EMPTY_ROTS: ReadonlyMap<string, FrameRotation> = new Map();
const nonIdentityMemo = new WeakMap<ReadonlyMap<string, FrameRotation>, Map<string, FrameRotation>>();
const isIdentityMatrix = (m: Mat): boolean => {
  const a = m[0];
  const b = m[1];
  const c = m[2];
  return !!a && !!b && !!c
    && Math.abs((a[0] ?? 0) - 1) < 1e-6 && Math.abs(a[1] ?? 0) < 1e-6 && Math.abs(a[2] ?? 0) < 1e-6
    && Math.abs(b[0] ?? 0) < 1e-6 && Math.abs((b[1] ?? 0) - 1) < 1e-6 && Math.abs(b[2] ?? 0) < 1e-6
    && Math.abs(c[0] ?? 0) < 1e-6 && Math.abs(c[1] ?? 0) < 1e-6 && Math.abs((c[2] ?? 0) - 1) < 1e-6;
};
export function nonIdentityRotations(map: ReadonlyMap<string, FrameRotation> | undefined): ReadonlyMap<string, FrameRotation> {
  if (!map?.size) return EMPTY_ROTS;
  let out = nonIdentityMemo.get(map);
  if (!out) {
    out = new Map<string, FrameRotation>();
    const found = out;
    map.forEach((r, p) => { if (r.matrix !== IDENTITY && !isIdentityMatrix(r.matrix)) found.set(p, r); });
    nonIdentityMemo.set(map, out);
  }
  return out;
}

interface FrameTrack {
  id: string;
  target: string;
  channel: string;
  from: number[];
  to: number[];
  mid?: number[];
  pivot?: number[];
  pivotFrame?: { target: string; point: number[] };
  startMs: number;
  durationMs: number;
  behaviors?: Record<string, unknown>
}
const rotatingTargets = new WeakMap<FrameTrack[], { seen: number; targets: Set<string> }>();
function rotating(tracks: FrameTrack[]): Set<string> {
  const known = rotatingTargets.get(tracks) ?? { seen: 0, targets: new Set<string>() };
  for (rotatingTargets.set(tracks, known); known.seen < tracks.length; known.seen++) {
    const t = tracks[known.seen];
    if (t?.channel === 'rotation') known.targets.add(t.target);
  }
  return known.targets;
}
export function applyWorkingFrameTracks(tracks: FrameTrack[], sm: SampleModel, join: string, beats: Beat[], index: number, visible: Iterable<string>, beatKey: string, ms: number, from = 0, rotatedTargets?: ReadonlySet<string>): void {
  const before = sm.rotationsBefore?.get(join);
  if (!before?.size && !beats.length) return;
  const nonIdBefore = nonIdentityRotations(before);
  if (!beats.length && !nonIdBefore.size && !rotatedTargets?.size && !tracks.length) return;
  const firstOwn = new Map<string, FrameTrack>();
  let indexed = Math.min(from, tracks.length);
  const own = (target: string, channel: 'translation' | 'rotation'): FrameTrack | undefined => {
    for (; indexed < tracks.length; indexed++) {
      const t = tracks[indexed] as FrameTrack, k = t.target + '\u0000' + t.channel;
      if (!firstOwn.has(k)) firstOwn.set(k, t);
    }
    return firstOwn.get(target + '\u0000' + channel);
  };
  const turned = new Map<string, FrameRotation | undefined>();
  const rotations = {
    get: (p: string): FrameRotation | undefined => turned.has(p) ? turned.get(p) : before?.get(p),
    set: (p: string, r: FrameRotation): void => { turned.set(p, r); },
    delete: (p: string): void => { turned.set(p, undefined); },
  };
  type Active = { op: Operation; from: Pose; to: Pose };
  const active = new Map<string, Active>(), seen = new Set<string>(), still = {}, poses = new Map<Pose, Map<FrameRotation | undefined, FrameRotation | undefined>>();
  const at = (op: Operation, p: string, to: Pose): FrameRotation | undefined => {
    const base = op.rotations?.get(p), known = into(poses, to, () => new Map());
    if (!known.has(base)) known.set(base, rotationAt(op, p, to));
    return known.get(base);
  };
  for (let b = 0; b <= index; b++) for (const move of beats[b]?.moves ?? []) for (const op of move.ops) {
    const ph = op.phases[move.phase], act = ph && { op, from: ph.from, to: ph.to };
    for (const p of op.movers) {
      seen.add(p);
      if (!act) continue;
      const r = at(op, p, act.to);
      if (r) rotations.set(p, r); else rotations.delete(p);
      if (b === index) active.set(p, act);
    }
  }
  const waiting = new Map<string, { r: FrameRotation; at: Vec3 }>();
  for (let b = index + 1; beats[b]?.continues; b++) for (const move of beats[b]?.moves ?? []) for (const op of move.ops) {
    const ph = op.phases[move.phase];
    if (!ph) continue;
    for (const p of op.movers) {
      if (seen.has(p)) continue;
      seen.add(p);
      const r = at(op, p, ph.from);
      if (r) waiting.set(p, { r, at: ph.from.offset });
    }
  }
  const visibleSet: ReadonlySet<string> = visible instanceof Set || visible instanceof PartSet ? visible : new Set(visible);
  const matched = new Set<string>();
  for (const p of active.keys()) if (visibleSet.has(p)) matched.add(p);
  for (const p of nonIdBefore.keys()) if (visibleSet.has(p)) matched.add(p);
  for (const [p, r] of turned) if (r && !sameRotation(r, undefined) && visibleSet.has(p)) matched.add(p);
  for (const [p, w] of waiting) if (!sameRotation(w.r, undefined) && visibleSet.has(p)) matched.add(p);
  const addRotated = (targets: ReadonlySet<string> | undefined): void => {
    if (!targets?.size) return;
    for (const target of targets) if (target.startsWith('occ|')) {
      const p = target.slice(4);
      if (visibleSet.has(p)) matched.add(p);
    }
  };
  addRotated(rotatedTargets);
  if (tracks.length) addRotated(rotating(tracks));
  if (!matched.size) return;
  const shapeOf = (p: string, a: Active | undefined, base: FrameRotation | undefined, held: FrameRotation | undefined, known: FrameRotation) => {
    const r0 = a ? at(a.op, p, a.from) : held, r1 = a ? at(a.op, p, a.to) : held;
    const pivot = a?.op.hinge && base ? transformPoint(invertRigid(base.matrix), a.op.hinge.origin) : known.pivot;
    const part = a?.op.hinge?.part ?? known.part, seat = sm.sample.seat(part);
    const mid = a?.op.hinge && Math.abs(a.to.angle - a.from.angle) >= HALF_TURN_RAD ? matrixQuaternion(rotationAt(a.op, p, { offset: a.from.offset, angle: (a.from.angle + a.to.angle) / 2 })?.matrix ?? IDENTITY) : undefined;
    return {
      correction: sub(transformPoint(r0?.matrix ?? IDENTITY, pivot), pivot),
      turn: { from: matrixQuaternion(r0?.matrix ?? IDENTITY), to: matrixQuaternion(r1?.matrix ?? IDENTITY), mid, pivot, pivotFrame: { target: 'occ|' + part, point: seat ? transformPoint(invertRigid(seat.world), pivot) : pivot } },
    };
  };
  const shapes = new Map<object, Map<FrameRotation, Map<FrameRotation | undefined, ReturnType<typeof shapeOf>>>>();
  for (const p of matched) {
    const a = active.get(p);
    const base = a?.op.rotations?.get(p);
    const held = waiting.get(p)?.r ?? rotations.get(p);
    const known = base ?? held ?? before?.get(p);
    if (!known) continue;
    const target = 'occ|' + p;
    if (!a && sameRotation(held, undefined) && !rotatedTargets?.has(target) && !rotating(tracks).has(target)) continue;
    const { correction, turn } = into(into(into(shapes, a ?? still, () => new Map()), known, () => new Map()), a ? base : held, () => shapeOf(p, a, base, held, known));
    const old = own(target, 'rotation');
    const values = { from: [...turn.from], to: [...turn.to], ...(turn.mid ? { mid: [...turn.mid] } : {}), pivot: [...turn.pivot], pivotFrame: { target: turn.pivotFrame.target, point: [...turn.pivotFrame.point] } };
    const moved = own(target, 'translation') as (FrameTrack & { xf?: string; set?: string; slot?: number }) | undefined;
    const bundle = moved ? { ...(moved.xf ? { xf: moved.xf } : {}), ...(moved.set ? { set: moved.set } : {}), ...(moved.slot !== undefined ? { slot: moved.slot } : {}) } : {};
    if (old) {
      Object.assign(old, values, bundle);
      if (!turn.mid) delete old.mid;
    }
    else tracks.push({ id: 'r_' + beatKey + '_' + p, target, channel: 'rotation', startMs: 0, durationMs: ms, ...values, ...bundle });
    if (len(correction) > 1e-9) {
      const translation = own(target, 'translation');
      if (translation) {
        translation.from = add(translation.from as Vec3, correction);
        translation.to = add(translation.to as Vec3, correction);
      }
      else {
        const atPos = add(a?.from.offset ?? waiting.get(p)?.at ?? sm.posesBefore.get(join)?.get(p) ?? sm.initialPose(p), correction);
        tracks.push({ id: 't_frame_' + beatKey + '_' + p, target, channel: 'translation', startMs: 0, durationMs: ms, from: atPos, to: atPos });
      }
    }
  }
}
