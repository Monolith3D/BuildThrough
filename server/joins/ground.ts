import fs from 'node:fs';
import path from 'node:path';
import { GIZMO_FACES, groundUp, type GizmoFace } from '../../core/gizmo-views.ts';
import { BomRules } from '../../pipeline/bom_items.ts';
import type { Mat } from '../numeric.ts';
import { projectFolder } from '../dataset_documents.ts';
import { folderName } from '../project_files.ts';
import type { GraphModel, Instance, SampleModel } from './resolve.ts';
import { dot, extentAlong, invertRigid, len, transformDir, unit, type Box, type Vec3, boxCorners, cross, round, shiftBox, sub, boxOf } from './vec.ts';
import { continues, heldInHand, literalOf, type Graph, type Join } from './model.ts';
import type { Project } from './project.ts';
import { type FrameRotation } from './working.ts';
import { type HingeFrame, SUPPORT_MM } from './sweep.ts';
import { type Operation, type Phase, type Pose, checkPhases } from './operations.ts';
import { into, occName } from './util.ts';
import { partsText } from './resolve.ts';
import { playedOperations } from './guide.ts';

export const REST_CONTACT_MM = 0.02, REST_TIP_DEG = 10;
export interface BenchPlane { face: GizmoFace; outward: Vec3; extent: number }

export function restEntryOf(byId: ReadonlyMap<string, Join>, chapterOf: ReadonlyMap<string, string | null>, id: string): Join | null {
  for (let join = byId.get(id), seen = new Set<string>(); join && !seen.has(join.id);) {
    seen.add(join.id);
    if (join.rests === null || heldInHand(join.rests) || (join.rests && literalOf(join.rests.face) !== undefined)) return join;
    const cont = continues(join), next = cont ? byId.get(cont) : undefined;
    join = next && (chapterOf.get(next.id) ?? null) === (chapterOf.get(join.id) ?? null) ? next : undefined;
  }
  return null;
}

export function restFaceOf(byId: ReadonlyMap<string, Join>, chapterOf: ReadonlyMap<string, string | null>, id: string): GizmoFace | undefined {
  const entry = restEntryOf(byId, chapterOf, id);
  return entry?.rests && !heldInHand(entry.rests) ? literalOf(entry.rests.face) : undefined;
}

export function restFaces(graph: Pick<Graph, 'joins'>, chapterOf: ReadonlyMap<string, string | null>): Map<string, GizmoFace> {
  const byId = new Map(graph.joins.map(j => [j.id, j])), out = new Map<string, GizmoFace>();
  for (const j of graph.joins) if (j.verb !== 'given' && j.verb !== 'reference') {
    const face = restFaceOf(byId, chapterOf, j.id);
    if (face) out.set(j.id, face);
  }
  return out;
}

export const handJoins = (graph: Pick<Graph, 'joins'>): Set<string> => new Set(graph.joins.filter((j: Join) => j.verb !== 'given' && j.verb !== 'reference' && heldInHand(j.rests)).map(j => j.id));

const HAND_FACES: readonly GizmoFace[] = ['BOTTOM', 'FRONT', 'RIGHT', 'BACK', 'LEFT', 'TOP'];
export function handFace(axis: Vec3 | null): GizmoFace {
  if (!axis || len(axis) < 1e-9) return 'BOTTOM';
  const a = unit(axis);
  let best: GizmoFace = 'BOTTOM', least = Infinity;
  for (const face of HAND_FACES) {
    const along = Math.abs(dot(restOutward(face), a));
    if (along < least - 1e-6) {
      least = along;
      best = face;
    }
  }
  return best;
}

function ownAxis(model: GraphModel, id: string): Vec3 | null {
  for (const sm of model.samples) for (const inst of sm.nodes.get(id)?.instances ?? []) for (const a of inst.arrivals) {
    if (a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten' || a.kind === 'push') continue;
    const last = a.legs[a.legs.length - 1], dir = last && len(last) > 1e-9 ? last : a.dir;
    if (dir && len(dir) > 1e-9) return dir;
  }
  return null;
}

function handAxis(model: GraphModel, id: string): Vec3 | null {
  const byId = new Map(model.graph.joins.map(j => [j.id, j]));
  for (let at: string | null = id, seen = new Set<string>(); at && !seen.has(at);) {
    seen.add(at);
    if (model.samples.some(sm => (sm.nodes.get(at as string)?.instances ?? []).some(inst => inst.arrivals.length > 0))) return ownAxis(model, at);
    const join = byId.get(at);
    at = join ? continues(join) : null;
  }
  return null;
}

export function groundFacesOf(model: GraphModel): Map<string, GizmoFace> {
  const out = restFaces(model.graph, model.chapterOf);
  for (const join of model.graph.joins) if (heldInHand(join.rests)) out.set(join.id, join.rests.viewFace ?? handFace(handAxis(model, join.id)));
  return out;
}

export const restOutward = (face: GizmoFace): Vec3 => {
  const up = groundUp(face);
  return [-up[0], up[2], -up[1]];
};
export const planeAt = (face: GizmoFace, box: Box): BenchPlane => {
  const outward = restOutward(face);
  return { face, outward, extent: extentAlong(box, outward)[1] };
};
export const planeGap = (plane: BenchPlane, box: Box, offset: Vec3): number => extentAlong(box, plane.outward)[1] + dot(offset, plane.outward) - plane.extent;

export type Standing = (part: string, turn: FrameRotation | undefined) => Box | null;
function seatedPlane(sm: SampleModel, standing: Standing, inst: Instance, rotations: ReadonlyMap<string, FrameRotation> | undefined, face: GizmoFace): { plane?: BenchPlane; unread: string[] } {
  const frame = sm.frames.get(inst.id);
  if (frame?.kind !== 'bench') return { unread: [] };
  const stands = inst.partsAfter.map(part => ({ part, box: standing(part, rotations?.get(part)) }));
  const unread = stands.flatMap(({ part, box }) => box ? [] : [part]), boxes = stands.flatMap(({ box }) => box ?? []);
  return unread.length || !boxes.length ? { unread } : { plane: planeAt(face, shiftBox(boxOf(boxes), frame.offset)), unread };
}

interface BenchCrossing {
  op: Operation;
  mover: string;
  face: GizmoFace;
  phase: number;
  at: number;
  depth: number;
  startDepth?: number
}

export function turnReach(base: Box, hinge: HingeFrame, d: Vec3, from: number, to: number): number {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const dk = dot(d, hinge.axis);
  let reach = -Infinity;
  for (const corner of boxCorners(base)) {
    const v = sub(corner, hinge.origin);
    const kv = dot(hinge.axis, v);
    const c = dot(d, hinge.origin) + dk * kv;
    const a = dot(d, v) - dk * kv;
    const b = dot(d, cross(hinge.axis, v));
    reach = Math.max(reach, c + a * Math.cos(lo) + b * Math.sin(lo), c + a * Math.cos(hi) + b * Math.sin(hi));
    const peak = Math.atan2(b, a);
    const at = peak + 2 * Math.PI * Math.ceil((lo - peak) / (2 * Math.PI));
    if (at <= hi) reach = Math.max(reach, c + Math.hypot(a, b));
  }
  return reach;
}

function benchOpCrossings(standing: Standing, op: Operation, phases: readonly Phase[], seated: ReturnType<typeof seatedPlane>, onCrossing: (c: Omit<BenchCrossing, 'op'>) => void, onOpen: () => { unread: string[]; turning: string[] }): void {
  if (!seated.plane) {
    if (seated.unread.length) onOpen().unread.push(...seated.unread);
    return;
  }
  const plane = seated.plane;
  const hinge = op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null;
  const turned = (angle: number): boolean => !!hinge && Math.abs(angle) > 1e-9;
  const startPose: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
  for (const mover of op.movers) {
    const box = standing(mover, op.rotations?.get(mover));
    if (!box) {
      onOpen().unread.push(mover);
      continue;
    }
    const gap = (pose: Pose): number => planeGap(plane, shiftBox(box, pose.offset), op.frame);
    const bound = (a: Pose, b: Pose): number => turnReach(box, hinge as HingeFrame, plane.outward, a.angle, b.angle) + Math.max(dot(a.offset, plane.outward), dot(b.offset, plane.outward)) + dot(op.frame, plane.outward) - plane.extent;
    let turning = false, startGap = -Infinity;
    if (!turned(startPose.angle)) startGap = gap(startPose);
    else if (bound(startPose, startPose) > SUPPORT_MM) turning = true;
    let deepest = startGap, first: { phase: number; at: number } | undefined;
    phases.forEach((ph, k) => {
      if (turned(ph.from.angle) || turned(ph.to.angle)) {
        if (bound(ph.from, ph.to) > SUPPORT_MM) turning = true;
        return;
      }
      const a = gap(ph.from), b = gap(ph.to);
      deepest = Math.max(deepest, a, b);
      if (!first && Math.max(a, b) > SUPPORT_MM) first = { phase: k, at: (a > SUPPORT_MM ? 0 : (SUPPORT_MM - a) / (b - a)) * len(sub(ph.to.offset, ph.from.offset)) };
    });
    if (turning) onOpen().turning.push(mover);
    if (!first && startGap > SUPPORT_MM) {
      const k = Math.max(0, phases.length - 1);
      const ph = phases[k];
      first = { phase: k, at: ph ? len(sub(ph.to.offset, ph.from.offset)) : 0 };
    }
    if (first) onCrossing({ mover, face: plane.face, phase: first.phase, at: round(first.at, 2), depth: round(deepest, 2), ...(startGap > SUPPORT_MM ? { startDepth: round(startGap, 2) } : {}) });
  }
}

export function benchCrossings(sm: SampleModel, standing: Standing, id: string, face: GizmoFace | undefined): { crossings: BenchCrossing[]; undecided: Map<Operation, { unread: string[]; turning: string[] }> } {
  const crossings: BenchCrossing[] = [];
  const undecided = new Map<Operation, { unread: string[]; turning: string[] }>();
  const node = sm.nodes.get(id);
  if (!node?.exists || !node.instances.some(i => sm.frames?.get(i.id)?.kind === 'bench')) return { crossings, undecided };
  const planes = new Map<Instance, ReturnType<typeof seatedPlane>>();
  for (const op of playedOperations(sm, id)) {
    const inst = node.instances.find(i => i.id === op.instance);
    if (!inst || sm.frames?.get(inst.id)?.kind !== 'bench') continue;
    const seated = into(planes, inst, () => seatedPlane(sm, standing, inst, sm.rotationsAfter?.get(id), face ?? 'BOTTOM'));
    benchOpCrossings(standing, op, checkPhases(op), seated, c => crossings.push({ op, ...c }), () => into(undecided, op, () => ({ unread: [], turning: [] })));
  }
  return { crossings, undecided };
}

const benchName = (face: GizmoFace): string => `the ${face} bench plane`;
export const benchFinding = (project: Project, c: BenchCrossing, phases: readonly Phase[]) => ({
  mover: c.mover, moverPart: occName(project, c.mover), blocker: `bench:${c.face}`, blockerPart: benchName(c.face), phase: phases[c.phase]?.label ?? String(c.phase), atMm: c.at,
  reason: `${c.depth} mm through ${benchName(c.face)}${c.startDepth !== undefined ? ' from where the step starts' : ''}`,
});
export const benchUndecided = (project: Project, open: { unread: string[]; turning: string[] }[]): string => {
  const unread = [...new Set(open.flatMap(o => o.unread))];
  const turning = [...new Set(open.flatMap(o => o.turning))];
  return [...(unread.length ? [`The bench plane check needs the read turned bounds of ${partsText(project, unread).slice(0, 200)}`] : []),
  ...(turning.length ? [`The bench plane check cannot prove ${partsText(project, turning).slice(0, 200)} clear of the bench plane while turned`] : [])].join('; ');
};

const PRINT_ALIGN_MIN = 0.99, PRINT_NAME_RE = /(?:^|[\s_-])(?:printed|fdm)(?:$|[\s_-])/i;
const bomRulesCache = new Map<string, { mtimeMs: number; rules: BomRules }>();

function rulesForProject(project: Pick<Project, 'dataset' | 'root'>): BomRules | null {
  try {
    const file = path.join(projectFolder(project.root, project.dataset), folderName('bomRules'));
    const stat = fs.existsSync(file) ? fs.statSync(file) : null;
    if (!stat?.isFile()) return null;
    const cached = bomRulesCache.get(file);
    if (cached?.mtimeMs === stat.mtimeMs) return cached.rules;
    const rules = BomRules.fromDocument(JSON.parse(fs.readFileSync(file, 'utf8')));
    bomRulesCache.set(file, { mtimeMs: stat.mtimeMs, rules });
    return rules;
  } catch { return null; }
}

export function isPrintedPart(project: Pick<Project, 'dataset' | 'root'>, name: string): boolean {
  const rules = rulesForProject(project);
  return rules && !rules.categories.isEmpty() ? /\bprinted\b/i.test(rules.categories.categoryFor(name)) : PRINT_NAME_RE.test(name);
}

export function printPlateFaceOf(world: Mat): GizmoFace | null {
  const toOwn = invertRigid(world);
  return GIZMO_FACES.find(({ label }) => dot(unit(transformDir(toOwn, restOutward(label))), [0, 0, -1]) >= PRINT_ALIGN_MIN)?.label ?? null;
}
