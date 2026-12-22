import type { Guide } from '../../core/guide.ts';
import { GIZMO_FACES, type GizmoFace } from '../../core/gizmo-views.ts';
import type { CameraRig, MeshPlacements, Vec3 } from '../frames/camera_path.ts';
import { hullArea as meshHullArea } from '../studio_geometry_meshes.ts';
import { openPlaybackRig, type GeometryMeshes, type PlaybackRig } from './mesh_library.ts';
import type { LintFinding } from './hardware_lint.ts';
import { continues, heldInHand, literalOf, type Graph } from './model.ts';
import type { GraphModel } from './resolve.ts';
import { hardwareOf, type Project, type Seat } from './project.ts';
import { groundFacesOf, isPrintedPart, printPlateFaceOf, restOutward } from './ground.ts';
import { into, pushTo } from './util.ts';
import { hull2, orthoBasis, round, unit } from './vec.ts';

export const REST_FOOTPRINT_SHARE = 0.75;
export const REST_SETTLE_SHARE = 0.03;
export const REST_SETTLE_MIN_MM = 0.2;
export const FOOTPRINT_POINTS = 200_000;
const REST_CONTACT_MM = 0.02, REST_TIP_DEG = 10;
export interface ViewJoinFacts {
  face?: GizmoFace | undefined;
  hand: boolean;
  bench: boolean;
  grounds: boolean;
  restReason: string;
  printFace?: GizmoFace | undefined
}
export interface RestLintRun { findings: LintFinding[]; steps: number; ms: number }
export type RestRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'measurable' | 'placements'>;

function lonePrintedFace(model: GraphModel, joinId: string, hardware: ReadonlySet<string>): GizmoFace | undefined {
  let agreed: GizmoFace | null = null;
  const read = new Set<Seat>();
  for (const sm of model.samples) {
    if (!sm.sample.stored) continue;
    for (const inst of sm.nodes.get(joinId)?.instances ?? []) {
      const unitParts = (inst.startParts.length ? inst.startParts : inst.baseParts).filter(id => !hardware.has(id));
      const id = unitParts.length === 1 ? unitParts[0] : undefined;
      const occ = id ? model.project.occ.get(id) : undefined, seat = id ? sm.sample.seat(id) : undefined;
      if (seat && read.has(seat)) continue;
      if (!occ || !seat || !isPrintedPart(model.project, occ.name)) return undefined;
      read.add(seat);
      const face = printPlateFaceOf(seat.world);
      if (!face || (agreed && agreed !== face)) return undefined;
      agreed = face;
    }
  }
  return agreed ?? undefined;
}

export function viewJoinFacts(model: GraphModel): Map<string, ViewJoinFacts> {
  const faces = groundFacesOf(model);
  const graph = model.graph;
  const hardware = hardwareOf(model.project);
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const bench = benchJoins(graph);
  const out = new Map<string, ViewJoinFacts>();
  for (const j of graph.joins) {
    if (j.verb === 'given' || j.verb === 'reference') continue;
    const hand = heldInHand(j.rests);
    const own = j.rests && !hand ? literalOf(j.rests.face) : undefined;
    const before = continues(j);
    const prior = before ? byId.get(before) : undefined;
    const sameChain = !!prior && prior.chapter === j.chapter;
    const grounds = !hand && (own !== undefined ? !sameChain || faces.get(prior.id) !== own : bench.has(j.id) && !sameChain && j.rests !== null);
    const printFace = grounds && bench.has(j.id) ? lonePrintedFace(model, j.id, hardware) : undefined;
    const restReason = j.rests && 'reason' in j.rests && typeof j.rests.reason === 'string' ? j.rests.reason.trim() : '';
    out.set(j.id, { face: faces.get(j.id), hand, bench: bench.has(j.id), grounds, restReason, ...(printFace ? { printFace } : {}) });
  }
  return out;
}

function benchJoins(graph: Pick<Graph, 'joins'>): Set<string> {
  const installed = new Set(graph.joins.flatMap(j => (j.inputs ?? []).flatMap(i => typeof i.result === 'string' ? [i.result] : [])));
  const next = new Map<string, string[]>(), memo = new Map<string, boolean>();
  for (const j of graph.joins) {
    const from = continues(j);
    if (from) pushTo(next, from, j.id);
  }
  const reaches = (id: string, trail = new Set<string>()): boolean => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return false;
    trail.add(id);
    const out = installed.has(id) || (next.get(id) ?? []).some(k => reaches(k, trail));
    memo.set(id, out);
    return out;
  };
  return new Set(graph.joins.filter(j => reaches(j.id)).map(j => j.id));
}

export const hullArea = (points: readonly (readonly [number, number])[]): number => meshHullArea(points as unknown as number[][]);

function outermost(points: [number, number][]): [number, number][] {
  if (points.length < 64) return points;
  const far = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([x = 0, y = 0]) => {
    let best = points[0] as [number, number], reach = -Infinity;
    for (const p of points) if (p[0] * x + p[1] * y > reach) { best = p; reach = p[0] * x + p[1] * y; }
    return best;
  });
  const edges = far.flatMap((a, i) => {
    const b = far[(i + 1) % far.length] as [number, number], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return length > 1e-6 ? [{ a, x: (b[0] - a[0]) / length, y: (b[1] - a[1]) / length }] : [];
  });
  return edges.length < 3 ? points : points.filter(p => edges.some(({ a, x, y }) => x * (p[1] - a[1]) - y * (p[0] - a[0]) < 1e-3));
}

function contactBand(points: Float64Array, down: Vec3, band: number): { d: Vec3; u: Vec3; w: Vec3; top: number; near: [number, number][] } {
  const d = unit(down);
  const [u, w] = orthoBasis(d);
  const near: [number, number][] = [];
  let top = -Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) top = Math.max(top, (points[i] ?? 0) * d[0] + (points[i + 1] ?? 0) * d[1] + (points[i + 2] ?? 0) * d[2]);
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i] ?? 0;
    const y = points[i + 1] ?? 0;
    const z = points[i + 2] ?? 0;
    if (x * d[0] + y * d[1] + z * d[2] >= top - band) near.push([x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2]]);
  }
  return { d, u, w, top, near: outermost(near) };
}

export const footprint = (points: Float64Array, down: Vec3, band: number): number => hullArea(contactBand(points, down, band).near);

function stableContact(points: Float64Array, center: Vec3, down: Vec3): { area: number; tipDeg: number } | null {
  const { d, u, w, top, near } = contactBand(points, down, REST_CONTACT_MM);
  const hull = hull2(near);
  if (hull.length < 3) return null;
  const area = hullArea(hull);
  if (!(area > 0)) return null;
  const qx = center[0] * u[0] + center[1] * u[1] + center[2] * u[2];
  const qy = center[0] * w[0] + center[1] * w[1] + center[2] * w[2];
  let margin = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i] as [number, number], b = hull[(i + 1) % hull.length] as [number, number];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const edge = Math.hypot(dx, dy);
    if (edge > 1e-12) margin = Math.min(margin, (dx * (qy - a[1]) - dy * (qx - a[0])) / edge);
  }
  const height = top - (center[0] * d[0] + center[1] * d[1] + center[2] * d[2]);
  const tipDeg = margin > 0 ? Math.atan2(margin, Math.max(height, 1e-9)) * 180 / Math.PI : 0;
  return tipDeg >= REST_TIP_DEG ? { area, tipDeg } : null;
}

function placedPoints(library: GeometryMeshes, placements: ReadonlyMap<string, MeshPlacements>, keys: readonly string[]): Float64Array | null {
  const meshes = keys.flatMap(key => (placements.get(key)?.meshes ?? []).flatMap(({ geomId, matrix }) => {
    const tris = library(geomId)?.tris;
    return tris && matrix.length >= 16 ? [{ tris, m: matrix }] : [];
  }));
  const stride = Math.max(1, Math.ceil(meshes.reduce((n, { tris }) => n + tris.length / 3, 0) / FOOTPRINT_POINTS));
  const total = meshes.reduce((n, { tris }) => n + 3 * Math.ceil(tris.length / 3 / stride), 0);
  if (!total) return null;
  const all = new Float64Array(total);
  let o = 0;
  for (const { tris, m } of meshes) for (let i = 0; i + 2 < tris.length; i += 3 * stride) {
    const x = tris[i] ?? 0;
    const y = tris[i + 1] ?? 0;
    const z = tris[i + 2] ?? 0;
    all[o++] = (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0);
    all[o++] = (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0);
    all[o++] = (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0);
  }
  return all;
}

function pointBounds(points: Float64Array): { lo: Vec3; hi: Vec3 } {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < points.length; i += 3) for (let a = 0; a < 3; a++) {
    const v = points[i + a] ?? 0;
    if (v < lo[a as 0]) lo[a as 0] = v;
    if (v > hi[a as 0]) hi[a as 0] = v;
  }
  return { lo, hi };
}

export function faceFootprints(points: Float64Array): { band: number; faces: Map<GizmoFace, number> } {
  const { lo, hi } = pointBounds(points);
  const band = Math.max(REST_SETTLE_MIN_MM, REST_SETTLE_SHARE * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  return { band, faces: new Map(GIZMO_FACES.map(f => [f.label, footprint(points, restOutward(f.label), band)])) };
}

function stableFacesOf(points: Float64Array): { face: GizmoFace; area: number; tipDeg: number }[] {
  const { lo, hi } = pointBounds(points);
  const center: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  return GIZMO_FACES.flatMap(f => {
    const s = stableContact(points, center, restOutward(f.label));
    return s ? [{ face: f.label, ...s }] : [];
  })
    .sort((a, b) => b.area - a.area || b.tipDeg - a.tipDeg);
}

export function readRests(rig: RestRig, library: GeometryMeshes | null, codes: readonly string[], joinOf: ReadonlyMap<string, string>, facts: ReadonlyMap<string, ViewJoinFacts>, keys?: ReadonlySet<string>): { findings: LintFinding[]; steps: number } {
  const found: LintFinding[] = [];
  const steps = rig.steps();
  const read = new Set<string>();
  const grounded = new Set<string>();
  const cache = new Map<string, { band: number; faces: Map<GizmoFace, number>; stable: { face: GizmoFace; area: number; tipDeg: number }[] } | null>();
  for (const code of codes) for (let index = 0; index < steps.length; index++) {
    const key = String(steps[index]?.['key'] ?? '');
    if (read.has(key) || !rig.admits(code, index)) continue;
    read.add(key);
    const join = joinOf.get(key), f = join ? facts.get(join) : undefined;
    if (!library || !join || !f || (keys && !keys.has(key)) || (!f.grounds && !f.hand) || grounded.has(join)) continue;
    grounded.add(join);
    const moving = new Set(rig.scene(code, index).moving);
    const unit = [...rig.placements(code, index, 1).keys()].filter(k => !moving.has(k) && rig.measurable(k)).sort();
    const measured = into(cache, unit.join('|'), () => {
      const pts = unit.length ? placedPoints(library, rig.placements(code, index, 0, unit), unit) : null;
      return pts ? { ...faceFootprints(pts), stable: stableFacesOf(pts) } : null;
    });
    if (!measured) continue;
    if (f.hand) {
      const bestStable = measured.stable[0];
      if (bestStable) found.push({
        code: 'HAND_REST_HAS_STABLE_FACE', join, sample: code, subject: key, warning: true,
        message: `${join}: rests.hand is set, but its unit rests stably on ${bestStable.face} (${Math.round(bestStable.area)} mm², tips at ${round(bestStable.tipDeg, 1)}°): use hand: true only when no face is stable`,
        measured: `hand: true on a unit with ${measured.stable.length} stable face${measured.stable.length === 1 ? '' : 's'} (best ${bestStable.face}, ${Math.round(bestStable.area)} mm²)`,
        expected: `rests: {face: "${bestStable.face}", reason} or hand: true only when no face is stable`,
        score: 1,
        alternatives: [`rests: {face: "${bestStable.face}", reason}`],
        detail: { step: key, largest: bestStable.face, footprintMm2: Math.round(bestStable.area), tipDeg: round(bestStable.tipDeg, 1), stableFaces: measured.stable.map(s => s.face), parts: unit.length },
      });
      continue;
    }
    const face = f.face ?? 'BOTTOM', chosen = measured.faces.get(face) ?? 0;
    const [bestFace, best] = [...measured.faces].sort((a, b) => b[1] - a[1])[0] ?? ['BOTTOM', 0];
    if (best > 0 && chosen < REST_FOOTPRINT_SHARE * best && !f.restReason && !(f.printFace && face === f.printFace && chosen > 0)) found.push({
      code: 'REST_NOT_LARGEST', join, sample: code, subject: key, warning: true,
      message: `${join}: its unit rests on ${face}, a footprint of ${Math.round(chosen)} mm², and ${bestFace} gives ${Math.round(best)} mm²: a unit lies on its largest footprint, as a phone with a camera bump lies on its back, unless its rests.reason says why not`,
      measured: `${face} footprint ${Math.round(chosen)} mm², ${Math.round(100 * chosen / best)} percent of the largest`,
      expected: `${bestFace} (${Math.round(best)} mm²)${f.printFace && f.printFace !== bestFace ? `, print build-plate ${f.printFace},` : ''} or a rests.reason that says why ${face}`,
      score: 1 - chosen / best,
      alternatives: [`rests: {face: "${bestFace}", reason}`, ...(f.printFace && f.printFace !== bestFace ? [`rests: {face: "${f.printFace}", reason} (print build-plate orientation)`] : []), 'write in rests.reason why the work needs this face (hardware entering from the large face)'],
      detail: { step: key, face, largest: bestFace, ...(f.printFace ? { printFace: f.printFace } : {}), footprintsMm2: Object.fromEntries([...measured.faces].map(([k, v]) => [k, Math.round(v)])), settleBandMm: round(measured.band, 1), parts: unit.length },
    });
  }
  return { findings: found.sort((x, y) => y.score - x.score), steps: read.size };
}

export async function restLint(project: Pick<Project, 'dataset' | 'root' | 'occ'>, guide: Guide, codes: readonly string[], joinOf: ReadonlyMap<string, string>, facts: ReadonlyMap<string, ViewJoinFacts>, keys?: ReadonlySet<string>, shared?: PlaybackRig): Promise<RestLintRun> {
  const t0 = performance.now();
  const playback = shared ?? await openPlaybackRig(project, guide, { requireLib: true });
  if (!playback) return { findings: [], steps: 0, ms: 0 };
  try {
    return { ...readRests(playback.rig, playback.library, playback.rigCodes(codes), joinOf, facts, keys), ms: Math.round(performance.now() - t0) };
  }
  finally { if (!shared) playback.close(); }
}
