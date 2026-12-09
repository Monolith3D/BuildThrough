import type { GizmoFace } from '../../core/gizmo-views.ts';
import { GIZMO_FACES } from '../../core/gizmo-views.ts';
import type { CameraRig, MeshPlacements, Vec3 } from '../frames/camera_path.ts';
import type { GeometryMeshes } from './mesh_library.ts';
import type { LintFinding } from './hardware_lint.ts';
import type { Graph, Join } from './model.ts';
import { continues, heldInHand, literalOf } from './model.ts';
import type { GraphModel } from './resolve.ts';
import type { Project } from './project.ts';
import { hardwareOf } from './project.ts';
import { groundFacesOf, isPrintedPart, printPlateFaceOf, restOutward } from './ground.ts';

type Json = Record<string, unknown>;

export const REST_FOOTPRINT_SHARE = 0.75;
export const REST_SETTLE_SHARE = 0.03;
export const REST_SETTLE_MIN_MM = 0.2;

export interface ViewJoinFacts {
  face?: GizmoFace | undefined
  hand: boolean
  bench: boolean
  grounds: boolean
  restReason: string
  printFace?: GizmoFace | undefined
}

function lonePrintedFace(model: GraphModel, joinId: string, hardware: ReadonlySet<string>): GizmoFace | undefined {
  let agreed: GizmoFace | null = null;
  for (const sm of model.samples) {
    if (!sm.sample.stored) continue;
    const node = sm.nodes.get(joinId);
    if (!node?.instances.length) continue;
    for (const inst of node.instances) {
      const unitParts = (inst.startParts.length ? inst.startParts : inst.baseParts).filter(id => !hardware.has(id));
      if (unitParts.length !== 1) return undefined;
      const id = unitParts[0];
      const occ = id ? model.project.occ.get(id) : undefined;
      const seat = id ? sm.sample.seat(id) : undefined;
      if (!occ || !seat || !isPrintedPart(model.project, occ.name)) return undefined;
      const face = printPlateFaceOf(seat.world);
      if (!face || (agreed && agreed !== face)) return undefined;
      agreed = face;
    }
  }
  return agreed ?? undefined;
}

export function viewJoinFacts(model: GraphModel): Map<string, ViewJoinFacts> {
  const faces = groundFacesOf(model), graph = model.graph, hardware = hardwareOf(model.project);
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const bench = benchJoins(graph);
  const out = new Map<string, ViewJoinFacts>();
  for (const j of graph.joins) {
    if (j.verb === 'given' || j.verb === 'reference') continue;
    const own = j.rests && !heldInHand(j.rests) ? literalOf(j.rests.face) : undefined;
    const before = continues(j), prior = before ? byId.get(before) : undefined;
    const sameChain = !!prior && prior.chapter === j.chapter;
    const grounds = !heldInHand(j.rests) && (own !== undefined ? !sameChain || faces.get(prior.id) !== own : bench.has(j.id) && !sameChain && j.rests !== null);
    const printFace = grounds && bench.has(j.id) ? lonePrintedFace(model, j.id, hardware) : undefined;
    out.set(j.id, { face: faces.get(j.id), hand: heldInHand(j.rests), bench: bench.has(j.id), grounds, restReason: restReasonOf(j), ...(printFace ? { printFace } : {}) });
  }
  return out;
}

function benchJoins(graph: Pick<Graph, 'joins'>): Set<string> {
  const installed = new Set(graph.joins.flatMap(j => (j.inputs ?? []).flatMap(i => typeof i.result === 'string' ? [i.result] : [])));
  const next = new Map<string, string[]>();
  for (const j of graph.joins) { const from = continues(j); if (from) next.set(from, [...(next.get(from) ?? []), j.id]); }
  const memo = new Map<string, boolean>();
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

const restReasonOf = (j: Join): string => (j.rests && 'reason' in j.rests && typeof j.rests.reason === 'string' ? j.rests.reason.trim() : '');

const dot = (a: readonly number[], b: readonly number[]): number => (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
const norm = (a: readonly number[]): number => Math.sqrt(dot(a, a));
const unitOf = (a: readonly number[]): Vec3 => { const n = norm(a) || 1; return [(a[0] ?? 0) / n, (a[1] ?? 0) / n, (a[2] ?? 0) / n]; };
const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;

export function hullArea(points: readonly (readonly [number, number])[]): number {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return 0;
  const cross = (o: readonly number[], a: readonly number[], b: readonly number[]): number => ((a[0] ?? 0) - (o[0] ?? 0)) * ((b[1] ?? 0) - (o[1] ?? 0)) - ((a[1] ?? 0) - (o[1] ?? 0)) * ((b[0] ?? 0) - (o[0] ?? 0));
  const half = (list: typeof p): (readonly [number, number])[] => {
    const out: (readonly [number, number])[] = [];
    for (const q of list) { while (out.length >= 2 && cross(out[out.length - 2] ?? q, out[out.length - 1] ?? q, q) <= 0) out.pop(); out.push(q); }
    return out;
  };
  const lower = half(p), upper = half([...p].reverse());
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let area = 0;
  for (let i = 0; i < hull.length; i++) { const a = hull[i], b = hull[(i + 1) % hull.length]; if (a && b) area += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(area) / 2;
}

export function footprint(points: Float64Array, down: Vec3, band: number): number {
  const d = unitOf(down);
  const u = unitOf(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [1, 0, 0]);
  const w: Vec3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  let top = -Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) top = Math.max(top, (points[i] ?? 0) * d[0] + (points[i + 1] ?? 0) * d[1] + (points[i + 2] ?? 0) * d[2]);
  const near: [number, number][] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = (points[i] ?? 0), y = (points[i + 1] ?? 0), z = (points[i + 2] ?? 0);
    if (x * d[0] + y * d[1] + z * d[2] >= top - band) near.push([x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2]]);
  }
  return hullArea(near);
}

export const FOOTPRINT_POINTS = 200_000;
function placedPoints(library: GeometryMeshes, placements: ReadonlyMap<string, MeshPlacements>, keys: readonly string[]): Float64Array | null {
  const meshes = keys.flatMap(key => (placements.get(key)?.meshes ?? []).flatMap(({ geomId, matrix }) => { const tris = library(geomId)?.tris; return tris && matrix.length >= 16 ? [{ tris, m: matrix }] : []; }));
  const vertices = meshes.reduce((n, { tris }) => n + tris.length / 3, 0);
  const stride = Math.max(1, Math.ceil(vertices / FOOTPRINT_POINTS));
  const chunks: Float64Array[] = [];
  let total = 0;
  for (const { tris, m } of meshes) {
    const out = new Float64Array(3 * Math.ceil(tris.length / 3 / stride));
    let o = 0;
    for (let i = 0; i + 2 < tris.length; i += 3 * stride) {
      const x = (tris[i] ?? 0), y = (tris[i + 1] ?? 0), z = (tris[i + 2] ?? 0);
      out[o++] = (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0);
      out[o++] = (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0);
      out[o++] = (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0);
    }
    chunks.push(out);
    total += out.length;
  }
  if (!total) return null;
  const all = new Float64Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return all;
}

export function faceFootprints(points: Float64Array): { band: number; faces: Map<GizmoFace, number> } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < points.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min((lo[a] ?? 0), (points[i + a] ?? 0)); hi[a] = Math.max((hi[a] ?? 0), (points[i + a] ?? 0)); }
  const band = Math.max(REST_SETTLE_MIN_MM, REST_SETTLE_SHARE * Math.max(...[0, 1, 2].map(a => (hi[a] ?? 0) - (lo[a] ?? 0))));
  return { band, faces: new Map(GIZMO_FACES.map(f => [f.label, footprint(points, restOutward(f.label), band)])) };
}

export interface RestLintRun { findings: LintFinding[]; steps: number; ms: number }
export type RestRig = Pick<CameraRig, 'steps' | 'admits' | 'scene' | 'measurable' | 'placements'>;

export function readRests(rig: RestRig, library: GeometryMeshes | null, codes: readonly string[], joinOf: ReadonlyMap<string, string>, facts: ReadonlyMap<string, ViewJoinFacts>, keys?: ReadonlySet<string>): { findings: LintFinding[]; steps: number } {
  const found: LintFinding[] = [];
  const steps = rig.steps();
  const footprints = new Map<string, { band: number; faces: Map<GizmoFace, number> } | null>();
  const read = new Set<string>(), grounded = new Set<string>();
  for (const code of codes) for (let index = 0; index < steps.length; index++) {
    const key = String(steps[index]?.['key'] ?? '');
    if (read.has(key) || !rig.admits(code, index)) continue;
    read.add(key);
    const join = joinOf.get(key), f = join ? facts.get(join) : undefined;
    if (!library || !join || !f || (keys && !keys.has(key)) || !f.grounds || f.hand || grounded.has(join)) continue;
    grounded.add(join);
    const moving = new Set(rig.scene(code, index).moving);
    const unit = [...rig.placements(code, index, 1).keys()].filter(k => !moving.has(k) && rig.measurable(k)).sort();
    const face = f.face ?? 'BOTTOM';
    const memo = unit.join('|');
    if (!footprints.has(memo)) { const pts = unit.length ? placedPoints(library, rig.placements(code, index, 0, unit), unit) : null; footprints.set(memo, pts ? faceFootprints(pts) : null); }
    const measured = footprints.get(memo);
    const chosen = measured?.faces.get(face) ?? 0;
    const [bestFace, best] = [...(measured?.faces ?? [])].sort((a, b) => b[1] - a[1])[0] ?? ['BOTTOM', 0];
    const onPrintPlate = !!f.printFace && face === f.printFace && chosen > 0;
    if (measured && best > 0 && chosen < REST_FOOTPRINT_SHARE * best && !f.restReason && !onPrintPlate) found.push({
      code: 'REST_NOT_LARGEST', join, sample: code, subject: key, warning: true,
      message: `${join}: its unit rests on ${face}, a footprint of ${Math.round(chosen)} mm², and ${bestFace} gives ${Math.round(best)} mm²: a unit lies on its largest footprint, as a phone with a camera bump lies on its back, unless its rests.reason says why not`,
      measured: `${face} footprint ${Math.round(chosen)} mm², ${Math.round(100 * chosen / best)} percent of the largest`, expected: `${bestFace} (${Math.round(best)} mm²)${f.printFace && f.printFace !== bestFace ? `, print build-plate ${f.printFace},` : ''} or a rests.reason that says why ${face}`,
      verify: `compile: lint no longer lists REST_NOT_LARGEST on ${join}`, score: 1 - chosen / best,
      alternatives: [
        `rests: {face: "${bestFace}", reason}`,
        ...(f.printFace && f.printFace !== bestFace ? [`rests: {face: "${f.printFace}", reason} (print build-plate orientation)`] : []),
        'write in rests.reason why the work needs this face (hardware entering from the large face)',
      ],
      detail: { step: key, face, largest: bestFace, ...(f.printFace ? { printFace: f.printFace } : {}), footprintsMm2: Object.fromEntries([...measured.faces].map(([k, v]) => [k, Math.round(v)])), settleBandMm: round(measured.band, 1), parts: unit.length },
    });
  }
  return { findings: found.sort((x, y) => y.score - x.score), steps: read.size };
}

export async function restLint(project: Pick<Project, 'dataset' | 'root' | 'occ'>, doc: Json, codes: readonly string[], joinOf: ReadonlyMap<string, string>, facts: ReadonlyMap<string, ViewJoinFacts>, keys?: ReadonlySet<string>): Promise<RestLintRun> {
  const t0 = performance.now();
  const { matrixFileOf, registryRow, BUILDER_ROOT } = await import('./project.ts');
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest || !row.lib) return { findings: [], steps: 0, ms: 0 };
  const pathTool = await import('../frames/camera_path.ts');
  const { geometryMeshes } = await import('./mesh_library.ts');
  const { configCode, parseConfigCode } = await import('../../core/build-lanes.js');
  const fs = await import('node:fs');
  const matrixFile = matrixFileOf(row, project.root);
  const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8')) as Parameters<typeof configCode>[0];
  const builds = [...new Set(codes.map(code => { const parsed = parseConfigCode(matrix, code); return parsed ? configCode(matrix, parsed) : null; }).filter((c): c is string => !!c))];
  const library = geometryMeshes(project, row.manifest, row.lib);
  const rig = await pathTool.cameraRig(BUILDER_ROOT, project.root, project.dataset, doc);
  try {
    return { ...readRests(rig, library, builds, joinOf, facts, keys), ms: Math.round(performance.now() - t0) };
  } finally {
    rig.close();
  }
}
