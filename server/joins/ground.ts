import fs from 'node:fs';
import path from 'node:path';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { GIZMO_FACES, groundUp } from '../../core/gizmo-views.ts';
import { BomRules } from '../../pipeline/bom_items.ts';
import type { Mat } from '../numeric.ts';
import { projectFolder } from '../dataset_documents.ts';
import { folderName } from '../project_files.ts';
import type { GraphModel, Instance, SampleModel } from './resolve.ts';
import type { Box, Vec3 } from './vec.ts';
import { dot, extentAlong, invertRigid, len, transformDir, unit } from './vec.ts';
import type { Graph, Join } from './model.ts';
import { continues, heldInHand, literalOf } from './model.ts';
import type { Project } from './project.ts';

export interface BenchPlane { face: GizmoFace; outward: Vec3; extent: number }

export function restFaces(graph: Pick<Graph, 'joins'>, chapterOf: ReadonlyMap<string, string | null>): Map<string, GizmoFace> {
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const out = new Map<string, GizmoFace>(), done = new Set<string>();
  const faceOf = (id: string, trail = new Set<string>()): GizmoFace | undefined => {
    if (done.has(id)) return out.get(id);
    const join = byId.get(id);
    if (!join || trail.has(id)) return undefined;
    const cont = continues(join);
    const face = join.rests === null || heldInHand(join.rests) ? undefined : literalOf(join.rests?.face) ?? (cont && byId.has(cont) && (chapterOf.get(cont) ?? null) === (chapterOf.get(id) ?? null) ? faceOf(cont, new Set([...trail, id])) : undefined);
    done.add(id);
    if (face) out.set(id, face);
    return face;
  };
  for (const j of graph.joins) if (j.verb !== 'given' && j.verb !== 'reference') faceOf(j.id);
  return out;
}

export function handJoins(graph: Pick<Graph, 'joins'>): Set<string> {
  return new Set(graph.joins.filter((j: Join) => j.verb !== 'given' && j.verb !== 'reference' && heldInHand(j.rests)).map(j => j.id));
}

const HAND_FACES: readonly GizmoFace[] = ['BOTTOM', 'FRONT', 'RIGHT', 'BACK', 'LEFT', 'TOP'];
export function handFace(axis: Vec3 | null): GizmoFace {
  if (!axis || len(axis) < 1e-9) return 'BOTTOM';
  const a = unit(axis);
  let best: GizmoFace = 'BOTTOM', least = Infinity;
  for (const face of HAND_FACES) {
    const along = Math.abs(dot(restOutward(face), a));
    if (along < least - 1e-6) { least = along; best = face; }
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

function hasArrival(model: GraphModel, id: string): boolean {
  return model.samples.some(sm => (sm.nodes.get(id)?.instances ?? []).some(inst => inst.arrivals.length > 0));
}

function handAxis(model: GraphModel, id: string): Vec3 | null {
  const byId = new Map(model.graph.joins.map(j => [j.id, j]));
  for (let at: string | null = id, seen = new Set<string>(); at && !seen.has(at); ) {
    seen.add(at);
    if (hasArrival(model, at)) return ownAxis(model, at);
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

export function restOutward(face: GizmoFace): Vec3 {
  const up = groundUp(face);
  return [-up[0], up[2], -up[1]];
}

export function planeAt(face: GizmoFace, box: Box): BenchPlane {
  const outward = restOutward(face);
  return { face, outward, extent: extentAlong(box, outward)[1] };
}

export function benchPlane(sm: SampleModel, instance: Instance, face: GizmoFace, seatedBox: Box | undefined): BenchPlane | undefined {
  const frame = sm.frames.get(instance.id);
  return frame?.kind === 'bench' && seatedBox ? planeAt(face, seatedBox) : undefined;
}

export function planeGap(plane: BenchPlane, box: Box, offset: Vec3): number {
  return extentAlong(box, plane.outward)[1] + dot(offset, plane.outward) - plane.extent;
}

const PRINT_ALIGN_MIN = 0.99;
const PRINT_NAME_RE = /(?:^|[\s_-])(?:printed|fdm)(?:$|[\s_-])/i;
const bomRulesCache = new Map<string, { mtimeMs: number; rules: BomRules }>();

function rulesForProject(project: Pick<Project, 'dataset' | 'root'>): BomRules | null {
  try {
    const file = path.join(projectFolder(project.root, project.dataset), folderName('bomRules'));
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    const cached = bomRulesCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.rules;
    const rules = BomRules.fromDocument(JSON.parse(fs.readFileSync(file, 'utf8')));
    bomRulesCache.set(file, { mtimeMs: stat.mtimeMs, rules });
    return rules;
  } catch {
    return null;
  }
}

export function isPrintedPart(project: Pick<Project, 'dataset' | 'root'>, name: string): boolean {
  const rules = rulesForProject(project);
  if (rules && !rules.categories.isEmpty()) return /\bprinted\b/i.test(rules.categories.categoryFor(name));
  return PRINT_NAME_RE.test(name);
}

export function printPlateFaceOf(world: Mat): GizmoFace | null {
  const toOwn = invertRigid(world);
  for (const { label } of GIZMO_FACES) {
    const ownDown = unit(transformDir(toOwn, restOutward(label)));
    if (dot(ownDown, [0, 0, -1]) >= PRINT_ALIGN_MIN) return label;
  }
  return null;
}
