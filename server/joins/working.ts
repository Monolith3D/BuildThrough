import { at, numAt } from '../checked.ts';
import type { Mat } from '../numeric.ts';
import { add, invertRigid, len, mul, sub, transformBox, transformDir, transformPoint, type Box, type Vec3 } from './vec.ts';
import type { SampleModel } from './resolve.ts';
import type { Beat, Operation, Pose } from './operations.ts';
import { memoWeak } from './util.ts';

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

const displacedMemo = new WeakMap<ReadonlyMap<string, FrameRotation | undefined>, string[]>();
export const displaced = (map: ReadonlyMap<string, FrameRotation | undefined>): string[] => [...map].flatMap(([p, r]) => sameTransform(r) ? [] : [p]);
export const displacedBefore = (sm: SampleModel, join: string): readonly string[] => {
  const map = sm.rotationsBefore?.get(join);
  return map?.size ? memoWeak(displacedMemo, map, () => displaced(map)) : [];
};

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
export interface BeatTurn { start?: { turn: FrameRotation; shift: Vec3 }; turn?: FrameRotation }
export interface Standing {
  shown: (part: string) => boolean;
  at: (part: string) => Vec3;
  turned: ReadonlyMap<string, FrameRotation>;
  done: Map<string, FrameRotation | undefined>
}
const shiftOf = (r: FrameRotation | undefined, pivot: Vec3): Vec3 => sub(transformPoint(r?.matrix ?? IDENTITY, pivot), pivot);
export function applyWorkingFrameTracks(tracks: FrameTrack[], sm: SampleModel, join: string, beats: Beat[], index: number, visible: ReadonlySet<string>, beatKey: string, ms: number, { shown, at, turned, done }: Standing): Map<string, BeatTurn> {
  const out = new Map<string, BeatTurn>();
  const before = sm.rotationsBefore?.get(join);
  const placed = displacedBefore(sm, join);
  if (!beats.length && !placed.length && !turned.size) return out;
  const firstOwn = new Map<string, FrameTrack>();
  for (const t of tracks) {
    const k = t.target + '\u0000' + t.channel;
    if (!firstOwn.has(k)) firstOwn.set(k, t);
  }
  const active = new Map<string, { op: Operation; from: Pose; to: Pose }>(), waiting = new Map<string, FrameRotation>();
  const eachMove = (beat: Beat | undefined, use: (op: Operation, phase: Operation['phases'][number], part: string) => void): void => {
    for (const move of beat?.moves ?? []) for (const op of move.ops) {
      const phase = op.phases[move.phase];
      if (phase) for (const p of op.movers) use(op, phase, p);
    }
  };
  eachMove(beats[index], (op, { from, to }, p) => { active.set(p, { op, from, to }); });
  for (let b = index + 1; beats[b]?.continues; b++) eachMove(beats[b], (op, { from }, p) => {
    const r = done.has(p) || waiting.has(p) ? undefined : rotationAt(op, p, from);
    if (r) waiting.set(p, r);
  });
  for (const p of new Set([...active.keys(), ...waiting.keys(), ...displaced(done), ...placed, ...turned.keys()])) if (visible.has(p)) {
    const a = active.get(p), hinge = a?.op.hinge;
    const base = a?.op.rotations?.get(p);
    const still = waiting.get(p) ?? (done.has(p) ? done.get(p) : before?.get(p));
    const r0 = a ? rotationAt(a.op, p, a.from) : still;
    const r1 = a ? rotationAt(a.op, p, a.to) : still;
    const first = !shown(p), was = first ? r0 : turned.get(p);
    const known = base ?? r0 ?? r1 ?? was;
    if (!known) continue;
    const mid = hinge && Math.abs(a.to.angle - a.from.angle) >= HALF_TURN_RAD ? matrixQuaternion(rotationAt(a.op, p, { offset: a.from.offset, angle: (a.from.angle + a.to.angle) / 2 })?.matrix ?? IDENTITY) : undefined;
    const turns = !!mid || !sameRotation(r0, r1) || !sameRotation(was, r0);
    const pivot = !turns && !first && was ? was.pivot : hinge && base ? transformPoint(invertRigid(base.matrix), hinge.origin) : known.pivot;
    const target = 'occ|' + p, shift = shiftOf(r0, pivot);
    const moved = firstOwn.get(target + '\u0000translation') as (FrameTrack & { xf?: string; set?: string; slot?: number }) | undefined;
    if (moved) for (const end of ['from', 'to'] as const) moved[end] = add(moved[end] as Vec3, shift);
    else if (!first && len(sub(shift, shiftOf(was, was?.pivot ?? pivot))) > 1e-9) {
      const stand = add(a?.from.offset ?? at(p), shift);
      tracks.push({ id: 't_frame_' + beatKey + '_' + p, target, channel: 'translation', startMs: 0, durationMs: ms, from: stand, to: stand });
    }
    if (turns) {
      const part = hinge?.part ?? known.part, seat = sm.sample.seat(part);
      const values = { from: matrixQuaternion(r0?.matrix ?? IDENTITY), to: matrixQuaternion(r1?.matrix ?? IDENTITY), ...(mid ? { mid } : {}), pivot: [...pivot], pivotFrame: { target: 'occ|' + part, point: [...(seat ? transformPoint(invertRigid(seat.world), pivot) : pivot)] } };
      const bundle = moved ? { ...(moved.xf ? { xf: moved.xf } : {}), ...(moved.set ? { set: moved.set } : {}), ...(moved.slot !== undefined ? { slot: moved.slot } : {}) } : {};
      const old = firstOwn.get(target + '\u0000rotation');
      if (old) {
        if (base || r1) Object.assign(old, values, bundle);
        if (!mid) delete old.mid;
      }
      else tracks.push({ id: 'r_' + beatKey + '_' + p, target, channel: 'rotation', startMs: 0, durationMs: ms, ...values, ...bundle });
    }
    const stands = (r: FrameRotation | undefined): FrameRotation | undefined => !r || sameTransform(r) ? undefined : !turns && sameTransform(r, was) && was?.pivot === pivot ? was : { ...known, matrix: r.matrix, pivot };
    const start = first ? stands(r0) : undefined, turn = stands(r1);
    if (start || turn !== was) out.set(p, { ...(start ? { start: { turn: start, shift } } : {}), ...(turn ? { turn } : {}) });
  }
  return out;
}
