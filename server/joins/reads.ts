import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { sampleHasOccurrence,withNarrationParticipants } from './project.ts';
import type { Mat } from '../numeric.ts';
import type { Problem } from './model.ts';
import { REST_FACES, Refused, normalizeSelector } from './model.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { isPrintedPart, printPlateFaceOf, restOutward } from './ground.ts';
import type { Project, Sample, Seat } from './project.ts';
import { Unevaluated, familyLabel, modelsAt, pickSamples } from './project.ts';
import type { GraphModel } from './resolve.ts';
import { closeNames, dirText, resolveSelector, selectorText } from './resolve.ts';
import type { Operation } from './operations.ts';
import { GeometryUnavailable, geometryEngine, buildSources, knownCatalog, ReadsWorkerGone } from './engine.ts';
import type { GeometryReadQuery, GeometryReadRequest } from './engine.ts';
import { connectionRole, faceLibrary, holeFit, libraryHoles, libraryRevolved, screwInHole } from './faces.ts';
import type { Box, Vec3 } from './vec.ts';
import { add, boxDistance, boxOf, cross, dot, extentAlong, invertRigid, len, mul, parseDirection, projectionsOverlap, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, unit } from './vec.ts';
import type { FrameRotation } from './working.ts';
import { sameTransform, transformedBox } from './working.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export const READ_OPS = new Set(['distance', 'neighbours', 'obstruction', 'features', 'section', 'free-directions', 'brep', 'rest-faces', 'faces']);

const TOUCH_MM = 0.02;
const MAX_REACH_MM = 400;
const MAX_PAIRS = 24;
const MAX_SECTION_PARTS = 40;
const MAX_SECTION_POINTS = 6000;
const AXES: [string, Vec3][] = [['+x', [1, 0, 0]], ['-x', [-1, 0, 0]], ['+y', [0, 1, 0]], ['-y', [0, -1, 0]], ['+z', [0, 0, 1]], ['-z', [0, 0, -1]]];
const MESH_ENGINE = 'mesh (tessellations in the OCCT worker, each face within its deflection, 0.003 mm requested)';

const clock = (): number => performance.now();
const msSince = (t0: number): number => Math.round((clock() - t0) * 10) / 10;

export { ReadsWorker, ReadsWorkerGone } from './solidcraft.ts';
import { evaluationSlice, placementsFrame, seatOffset, sourcePartsRequest } from './solidcraft.ts';
export { placementsFrame, seatOffset } from './solidcraft.ts';
import type { RequestedPart } from './solidcraft.ts';
const worker = () => geometryEngine().reads;
export { closeReads, killReads } from './engine.ts';

interface Frame { rotation: number[][]; translation: Vec3; residualMm: number; from: string }
interface Design {
  key: string
  generation: number
  loaded: Set<string>
  missing: Map<string, string>
  placed: Map<string, number[]>
  boxes: Map<string, number[]>
  offSeat: Set<string>
  frame: Frame | null
}
const designs = new Map<string, Design>();

function designOf(project: Project, sample: Sample,sources:ReturnType<typeof buildSources>): Design {
  const { files, source, inputs = [] } = sources;
  const sourceKey = JSON.stringify([...source]) + [...files, ...inputs].map(f => { const st = fs.statSync(f, { throwIfNoEntry: false }); return st ? `${f}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : `${f}:missing`; }).join('|');
  const key = `${project.dataset}|${sample.key}|${crypto.createHash('sha256').update(sourceKey).digest('hex').slice(0, 16)}`;
  const generation = worker().generation;
  let design = designs.get(`${generation}|${key}`);
  if (!design) {
    design = { key, generation, loaded: new Set(), missing: new Map(), placed: new Map(), boxes: new Map(), offSeat: new Set(), frame: null };
    designs.set(`${generation}|${key}`, design);
  }
  return design;
}

function fitFrame(project: Project, sample: Sample, design: Design): Frame | null {
  if (sample.geometry) return { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [...sample.geometry.offset] as Vec3, residualMm: sample.geometry.residualMm, from: 'the evaluation offset' };
  const catalog = knownCatalog(project, sample);
  if (catalog?.frame) return { rotation: catalog.frame.rotation.map(r => [...r]), translation: [...catalog.frame.translation] as Vec3, residualMm: catalog.frame.residualMm, from: 'the solid catalog' };
  const fit = placementsFrame(design.placed, design.boxes, id => sample.seat(id));
  if (!fit) return null;
  const best = fit.frame, agree = fit.agree;
  return { rotation: [0, 1, 2].map(i => [0, 1, 2].map(j => best[i]?.[j] ?? 0)), translation: [best[0]?.[3] ?? 0, best[1]?.[3] ?? 0, best[2]?.[3] ?? 0], residualMm: 0, from: `the placements of ${agree} loaded part${agree === 1 ? '' : 's'}` };
}

async function ensureParts(project: Project, sample: Sample, ids: Iterable<string>, timings: Record<string, number>): Promise<Design> {
  const wanted=[...ids],sources=buildSources(project,sample,wanted);
  const design = designOf(project, sample,sources);
  const { source } = sources;
  const anchor = [...sample.occIds].sort().find(id => source.has(id));
  const need = [...new Set([...(anchor ? [anchor] : []), ...wanted])].filter(id => !design.loaded.has(id) && !design.missing.has(id));
  if (!need.length) return design;
  const t0 = clock();
  const byFile = new Map<string, RequestedPart[]>();
  for (const id of need) {
    const s = source.get(id);
    if (!s) { design.missing.set(id, 'no CAD source entry for it (cad_sources.json or fusion_identity.json)'); continue; }
    byFile.set(s.file, [...(byFile.get(s.file) ?? []), { id, ...s }]);
  }
  for (const [file, parts] of byFile) {
    const named = parts.some(p => p.names);
    const from = named ? await evaluationSlice(project, file, parts.flatMap(p => p.names ?? [])) : file;
    const body: GeometryReadRequest = { load: true, key: design.key, source: from, ...sourcePartsRequest(parts) };
    const answer = await worker().request(body, 600000);
    if (answer['ok'] !== true) throw new GeometryUnavailable(`reading ${path.basename(file)} failed: ${String(answer['error'] ?? 'no answer')}`);
    if (design.generation !== worker().generation) { design.generation = worker().generation; design.loaded.clear(); designs.set(`${design.generation}|${design.key}`, design); }
    for (const id of (answer['loaded'] as string[] | undefined) ?? []) design.loaded.add(id);
    for (const [id, flat] of Object.entries((answer['placed'] ?? {}) as Record<string, number[]>)) design.placed.set(id, flat);
    for (const [id, box] of Object.entries((answer['boxes'] ?? {}) as Record<string, number[]>)) design.boxes.set(id, box);
    for (const [id, why] of Object.entries((answer['why'] ?? {}) as Record<string, string>)) design.missing.set(id, why);
    for (const id of (answer['missing'] as string[] | undefined) ?? []) if (!design.missing.has(id)) design.missing.set(id, 'not in its CAD source');
  }
  design.frame = fitFrame(project, sample, design);
  if (design.frame && !sample.geometry) {
    const F: Mat = [[...(design.frame.rotation[0] ?? []), design.frame.translation[0]], [...(design.frame.rotation[1] ?? []), design.frame.translation[1]], [...(design.frame.rotation[2] ?? []), design.frame.translation[2]], [0, 0, 0, 1]];
    for (const [id, flat] of design.placed) {
      const seat = sample.seat(id);
      if (!seat || (!design.loaded.has(id) && !design.offSeat.has(id))) continue;
      const off = seatOffset(F, flat, design.boxes.get(id), seat);
      if (off === null) {
        if (design.offSeat.delete(id)) { design.missing.delete(id); design.loaded.add(id); }
      } else {
        design.loaded.delete(id); design.offSeat.add(id);
        design.missing.set(id, `its CAD source places it ${off.toFixed(2)} off its Builder seat`);
      }
    }
  }
  timings['load'] = (timings['load'] ?? 0) + msSince(t0);
  return design;
}

async function ask(project: Project, sample: Sample, ids: string[], body: GeometryReadQuery, timings: Record<string, number>, timeoutMs = 120000): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    const design = await ensureParts(project, sample, ids, timings);
    const t0 = clock();
    const answer = await worker().request({ ...body, key: design.key }, timeoutMs);
    timings['worker'] = (timings['worker'] ?? 0) + msSince(t0);
    if (answer['ok'] === true) return answer;
    if (answer['reload'] === true && attempt === 0) { design.loaded.clear(); continue; }
    throw new GeometryUnavailable(`a geometry read failed: ${String(answer['error'] ?? 'no answer')}`);
  }
}

interface Frames { toSrcPoint(p: Vec3): Vec3; toSrcDir(d: Vec3): Vec3; point(q: unknown): Vec3; dir(q: unknown): Vec3 }
function framesOf(design: Design): Frames {
  const f = design.frame;
  if (!f) throw new GeometryUnavailable('the frame between the CAD source and the Builder world could not be fitted for this configuration');
  const R = f.rotation, t = f.translation;
  const rt = (v: Vec3): Vec3 => [0, 1, 2].map(j => (R[0]?.[j] ?? 0) * v[0] + (R[1]?.[j] ?? 0) * v[1] + (R[2]?.[j] ?? 0) * v[2]) as Vec3;
  const r = (v: Vec3): Vec3 => [0, 1, 2].map(i => (R[i]?.[0] ?? 0) * v[0] + (R[i]?.[1] ?? 0) * v[1] + (R[i]?.[2] ?? 0) * v[2]) as Vec3;
  const vec = (q: unknown): Vec3 => (Array.isArray(q) ? [Number(q[0] ?? 0), Number(q[1] ?? 0), Number(q[2] ?? 0)] : [0, 0, 0]);
  return {
    toSrcPoint: p => rt(sub(p, t)),
    toSrcDir: rt,
    point: q => add(r(vec(q)), t),
    dir: q => r(vec(q)),
  };
}

function sampleOf(project: Project, wanted: unknown): { sample: Sample; note?: string } {
  let list: Sample[];
  try {
    list = pickSamples(project, wanted ?? project.samples[0]?.key);
  } catch (error) {
    if (error instanceof Unevaluated) throw new Refused([{ code: 'UNEVALUATED', message: error.message, alternatives: [...(project.evaluator ? [`evaluate it first: {"op": "evaluate", "config": ${JSON.stringify(error.params)}}`] : []), ...error.nearest.map(l => `config: "${l}"`)] }]);
    throw new Refused([{ code: 'UNKNOWN_CONFIG', message: error instanceof Error ? error.message : String(error), alternatives: project.samples.slice(0, 8).map(s => `config: "${s.label}"`) }]);
  }
  const first = list[0];
  if (!first) throw new Refused([{ code: 'UNKNOWN_CONFIG', message: 'a read needs one configuration', alternatives: project.samples.slice(0, 8).map(s => `config: "${s.label}"`) }]);
  if (list.length === 1) return { sample: first };
  const ref = project.references.get(first.family)?.sample;
  const sample = ref && list.includes(ref) ? ref : first;
  return { sample, note: `${list.length} configurations match, read at ${sample.label}` };
}

interface Scene {
  sample: Sample
  parts: Set<string>
  offsets: Map<string, Vec3>
  rotations: Map<string, FrameRotation>
  op: Operation | null
  base: string | null
  json: Json
}

function atOf(req: Json): { join: string; instance?: string; moment?: string } | null {
  const at = req['at'];
  if (at === undefined || at === null) return null;
  if (typeof at === 'string') return { join: at };
  if (isRecord(at) && typeof at['join'] === 'string') return { join: at['join'], ...(at['instance'] !== undefined ? { instance: String(at['instance']) } : {}), ...(typeof at['moment'] === 'string' ? { moment: at['moment'] } : {}) };
  throw new Refused([{ code: 'BAD_SHAPE', message: 'at is a join id, or {join, instance?, moment?: "arrival" | "before" | "after"}' }]);
}

function sceneOf(project: Project, model: () => GraphModel, sample: Sample, req: Json, subject: string[]): Scene {
  const at = atOf(req);
  if (!at) return { sample, parts: new Set(withNarrationParticipants(sample,subject).occIds), offsets: new Map(), rotations: new Map(), op: null, base: null, json: { at: 'the whole configuration, every part at its seat', parts: sample.occIds.size } };
  const gm = model();
  const [sm] = modelsAt(gm.samples, [sample]);
  const node = sm?.nodes.get(at.join);
  if (!sm || !node) throw new Refused([{ code: 'UNKNOWN_JOIN', message: `no join ${at.join}`, alternatives: gm.walk.slice(-8) }]);
  if (!node.exists) throw new Refused([{ code: 'UNKNOWN_JOIN', message: `${at.join} has no parts at ${sample.label}`, alternatives: ['another configuration', 'omit at for the whole configuration'] }]);
  const ops = sm.operations.get(at.join) ?? [];
  const holds = (instId: string, id: string): boolean => (sm.present.get(`${at.join}|${instId}`)?.has(id) ?? false) || ops.some(o => o.instance === instId && o.movers.includes(id));
  const inst = at.instance !== undefined
    ? node.instances.find(i => i.id === at.instance || String(i.index) === at.instance)
    : node.instances.find(i => subject.length > 0 && subject.every(id => holds(i.id, id)))
      ?? node.instances.find(i => subject.length > 0 && holds(i.id, subject[0] ?? '')) ?? node.instances[0];
  if (!inst) throw new Refused([{ code: 'UNKNOWN_JOIN', message: `${at.join} has no instance ${at.instance ?? ''}`, alternatives: node.instances.map(i => `instance: "${i.id}"`) }]);
  const mine = ops.filter(o => o.instance === inst.id);
  const moving = subject.length ? mine.find(o => subject.every(id => o.movers.includes(id))) ?? null : null;
  const moment = at.moment ?? (moving ? 'arrival' : 'after');
  const parts = new Set<string>();
  const offsets = new Map<string, Vec3>();
  const rotations = new Map<string, FrameRotation>();
  let op: Operation | null = null;
  if (moment === 'arrival') {
    if (!moving) throw new Refused([{ code: 'NOT_MOVED_HERE', message: `${subject.map(id => project.occ.get(id)?.name ?? id).join(', ')} does not arrive in ${at.join}${node.instances.length > 1 ? ` (${inst.id})` : ''}`, alternatives: ['moment: "after" or "before"', ...mine.slice(0, 4).map(o => `a part it moves: ${o.movers.slice(0, 2).map(id => project.occ.get(id)?.name ?? id).join(', ')}`)] }]);
    op = moving;
    for (const id of moving.present) parts.add(id);
    for (const id of moving.movers) parts.add(id);
    for (const [id, off] of moving.displaced) offsets.set(id, off);
    for (const [id, rot] of moving.rotations ?? []) if (parts.has(id)) rotations.set(id, rot);
  } else if (moment === 'before' || moment === 'after') {
    for (const id of sm.present.get(`${at.join}|${inst.id}`) ?? []) parts.add(id);
    if (moment === 'after') for (const a of inst.arrivals) for (const id of a.occ) parts.add(id);
    for (const [id, off] of mine[0]?.displaced ?? []) if (parts.has(id)) offsets.set(id, off);
    const turned = moment === 'before' ? sm.rotationsBefore?.get(at.join) : sm.rotationsAfter?.get(at.join);
    for (const [id, rot] of turned ?? []) if (parts.has(id)) rotations.set(id, rot);
  } else throw new Refused([{ code: 'BAD_SHAPE', message: `moment is "arrival", "before" or "after", not ${moment}` }]);
  const frame = sm.frames.get(inst.id);
  return {
    sample, parts, offsets, rotations, op, base: inst.origin[0] ?? null,
    json: {
      at: at.join, instance: inst.id, moment, parts: parts.size,
      ...(frame?.kind === 'bench' ? { builtOnBench: roundVec(frame.offset, 1), note: 'built on the bench: positions are given where the parts sit in the CAD, the bench spot moves all of them alike' } : {}),
      ...(offsets.size ? { displaced: [...offsets].slice(0, 12).map(([id, off]) => ({ part: project.occ.get(id)?.name ?? id, occ: id, offset: roundVec(off, 2) })) } : {}),
    },
  };
}

function namesScene(model: () => GraphModel, sample: Sample, req: Json): Set<string>|null {
  const at = atOf(req);
  if (!at) return null;
  const [sm] = modelsAt(model().samples, [sample]);
  const node = sm?.nodes.get(at.join);
  if (!sm || !node) throw new Refused([{ code: 'UNKNOWN_JOIN', message: `no join ${at.join}`, alternatives: model().walk.slice(-8) }]);
  const out = new Set<string>();
  for (const inst of node.instances) {
    for (const id of sm.present.get(`${at.join}|${inst.id}`) ?? []) out.add(id);
    for (const a of inst.arrivals) for (const id of a.occ) out.add(id);
  }
  return out;
}

function partsNamed(project: Project, model: () => GraphModel, sample: Sample, value: unknown, where: string, scene: Set<string> | null): string[] {
  if (value === undefined || value === null) throw new Refused([{ code: 'BAD_SHAPE', message: `${where} names a part: a CAD name (glob), an occurrence id, or a selector {name, in?, parent?, occ?}` }]);
  const items = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of items) {
    let ids: string[];
    if (typeof item === 'string' && project.occ.has(item)) ids = sampleHasOccurrence(sample,item) ? [item] : [];
    else {
      const problems: Problem[] = [];
      const sel = normalizeSelector(item, where, problems);
      if (!sel || problems.length) throw new Refused(problems.length ? problems : [{ code: 'BAD_SHAPE', message: `${where} is not a part selector` }]);
      ids = resolveSelector(project, model().graph, sample, sel);
      if (!ids.length) throw new Refused([{ code: 'UNKNOWN_PART', message: `${where}: ${selectorText(sel)} names no part at ${sample.label}`, alternatives: closeNames(project, sel) }]);
    }
    if (!ids.length) throw new Refused([{ code: 'UNKNOWN_PART', message: `${where}: ${String(item)} is not a part of ${sample.label}` }]);
    const here = scene ? ids.filter(id => scene.has(id)) : ids;
    if (!here.length) {
      const names = [...new Set(ids.map(id => project.occ.get(id)?.name ?? id))].join(', ');
      throw new Refused([{ code: 'NOT_PRESENT', message: `${where}: ${names} is not present in the scene of this read`, alternatives: ['omit at to read the whole configuration', 'at the join that installs it, or a later one', 'moment: "after" to include what the join itself brings'] }]);
    }
    for (const id of here) if (!out.includes(id)) out.push(id);
  }
  return out;
}

function onePart(project: Project, ids: string[], where: string, sample: Sample): string {
  if (ids.length === 1) return ids[0] as string;
  throw new Refused([{
    code: 'AMBIGUOUS_PART', message: `${where} names ${ids.length} parts here: name one (its occurrence id), or use parts: [...] to move them as one`,
    alternatives: ids.slice(0, 8).map(id => `"${id}" (${project.occ.get(id)?.name ?? id} at ${JSON.stringify(roundVec(sample.seat(id)?.center ?? [0, 0, 0], 1))})`),
  }]);
}

const named = (project: Project, id: string): { part: string; occ: string } => ({ part: project.occ.get(id)?.name ?? id, occ: id });

function declaredPair(project: Project, a: string, b: string): string | null {
  const one = (x: string, y: string): string | null => {
    const fact = project.occ.get(x)?.deflection, other = project.occ.get(y)?.name ?? '';
    if (!fact || fact.kind === 'spring-named' || fact.into === null || !fact.into.includes(other)) return null;
    return `${project.occ.get(x)?.name ?? x} is declared a ${fact.kind} into ${other}`;
  };
  return one(a, b) ?? one(b, a);
}

function directionOf(value: unknown, seat: Seat | undefined, where: string, base?: Seat, rot?: FrameRotation, baseRot?: FrameRotation): Vec3 {
  if (typeof value === 'string' && value.trim().startsWith('base:')) {
    const local = parseDirection(value.trim().slice(5));
    if (!local || !base) throw new Refused([{ code: 'BAD_DIRECTION', message: `${where}: ${value} needs a join (at) whose base part it is read in, and an axis after base:`, alternatives: ['at: "<join id>"', '"+x".."-z" or [x, y, z] in the CAD frame'] }]);
    const w = base.world;
    const world = unit([0, 1, 2].map(i => (w[i]?.[0] ?? 0) * local[0] + (w[i]?.[1] ?? 0) * local[1] + (w[i]?.[2] ?? 0) * local[2]) as Vec3);
    return baseRot ? unit(transformDir(baseRot.matrix, world)) : world;
  }
  if (typeof value === 'string') {
    const m = /^(-?)(head|axis)$/.exec(value.trim());
    if (m) {
      const fact = seat?.fastener;
      const v = m[2] === 'head' ? (fact?.head ?? fact?.inferredHead ?? null) : (fact?.axis ?? null);
      if (!v) throw new Refused([{ code: 'BAD_DIRECTION', message: `${where}: ${value} needs a fastener with ${m[2] === 'head' ? 'a head side' : 'an axis'} in its facts`, alternatives: ['"+x".."-z" or [x, y, z]'] }]);
      const dir = m[1] === '-' ? scale(v, -1) : v;
      return rot ? unit(transformDir(rot.matrix, dir)) : dir;
    }
  }
  const d = parseDirection(value);
  if (!d) throw new Refused([{ code: 'BAD_DIRECTION', message: `${where}: ${JSON.stringify(value)} is not a direction`, alternatives: ['"+x".."-z"', '[x, y, z]', '"head", "-head", "axis", "-axis" for a fastener', '"base:+z" at a join'] }]);
  return d;
}

const boxOfSeat = (scene: Scene, id: string): Box | null => {
  const seat = scene.sample.seat(id);
  if (!seat) return null;
  const rot = scene.rotations.get(id);
  return shiftBox(rot ? transformedBox(seat.box, rot.matrix) : seat.box, scene.offsets.get(id) ?? [0, 0, 0]);
};
const unionOf = (boxes: (Box | null)[]): Box | null => { const list = boxes.filter((b): b is Box => !!b); return list.length ? boxOf(list) : null; };
const grow = (b: Box, m: number): Box => ({ min: [b.min[0] - m, b.min[1] - m, b.min[2] - m], max: [b.max[0] + m, b.max[1] + m, b.max[2] + m] });
const meets = (a: Box, b: Box): boolean => [0, 1, 2].every(i => (a.min[i] ?? 0) <= (b.max[i] ?? 0) && (b.min[i] ?? 0) <= (a.max[i] ?? 0));

function faceOf(fr: Frames, raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const kind = String(raw['kind'] ?? 'other');
  const out: Json = { kind };
  if (kind === 'plane') {
    const n = unit(fr.dir(raw['normal']));
    out['normal'] = dirText(roundVec(n, 4));
    out['text'] = `plane facing ${dirText(roundVec(n, 3))}`;
  } else if (kind === 'cylinder' || kind === 'cone') {
    const axis = unit(fr.dir(raw['axis']));
    out['axis'] = dirText(roundVec(axis, 4));
    out['through'] = roundVec(fr.point(raw['origin']), 2);
    out['bore'] = raw['bore'] === true;
    if (kind === 'cylinder') {
      out['diameter'] = round(2 * Number(raw['radius'] ?? 0), 3);
      out['text'] = `${raw['bore'] === true ? 'bore' : 'shaft'} of ${round(2 * Number(raw['radius'] ?? 0), 3)} mm about ${dirText(roundVec(axis, 3))}`;
    } else {
      out['semiAngleDeg'] = raw['semiAngleDeg'];
      out['text'] = `${raw['bore'] === true ? 'conical bore (countersink or chamfer)' : 'cone'} about ${dirText(roundVec(axis, 3))}, ${String(raw['semiAngleDeg'])} degrees`;
    }
  } else if (kind === 'sphere' || kind === 'torus') {
    out['center'] = roundVec(fr.point(raw['center']), 2);
    out['radius'] = raw['radius'];
    out['text'] = kind === 'torus' ? `round (torus) of ${String(raw['radius'])} mm` : `sphere of ${String(raw['radius'])} mm`;
  } else out['text'] = kind === 'freeform' ? 'freeform surface' : `${kind} surface`;
  return out;
}

function sweptBox(start: Box, legs: Vec3[]): Box {
  let cur = start, out = start;
  for (const w of legs) {
    const next = shiftBox(cur, w);
    out = unionOf([out, next]) as Box;
    cur = next;
  }
  return out;
}

function reachAlong(scene: Scene, movers: string[], d: Vec3): { reach: number; clearByBoxes: boolean } {
  const mbox = unionOf(movers.map(id => boxOfSeat(scene, id)));
  if (!mbox) return { reach: 0, clearByBoxes: true };
  const [moverLo] = extentAlong(mbox, d);
  let travel = 0, any = false;
  for (const id of scene.parts) {
    if (movers.includes(id)) continue;
    const b = boxOfSeat(scene, id);
    if (!b || !projectionsOverlap(mbox, b, d, 0.05)) continue;
    const [, hi] = extentAlong(b, d);
    if (hi <= moverLo + 1e-6) continue;
    any = true;
    travel = Math.max(travel, hi - moverLo);
  }
  return { reach: Math.min(MAX_REACH_MM, travel + 1), clearByBoxes: !any };
}

function legsOf(req: Json, seat: Seat | undefined, scene: Scene, movers: string[]): { legs: Vec3[]; text: string; defaulted: boolean } {
  const base = scene.base ? scene.sample.seat(scene.base) : undefined;
  const moverRot = scene.rotations.get(movers[0] ?? ''), baseRot = scene.base ? scene.rotations.get(scene.base) : undefined;
  const pointOf = (raw: unknown, prev: Vec3, where: string): Vec3 => {
    if (Array.isArray(raw) && raw.length === 3 && raw.every(x => typeof x === 'number')) return raw as Vec3;
    if (Array.isArray(raw)) {
      let p = prev;
      raw.forEach((m, k) => {
        if (!isRecord(m)) throw new Refused([{ code: 'BAD_SHAPE', message: `${where}[${k}] is {dir, distance}` }]);
        const dist = Number(m['distance']);
        if (!Number.isFinite(dist)) throw new Refused([{ code: 'BAD_SHAPE', message: `${where}[${k}].distance is mm` }]);
        p = add(p, scale(directionOf(m['dir'], seat, `${where}[${k}].dir`, base, moverRot, baseRot), dist));
      });
      return p;
    }
    throw new Refused([{ code: 'BAD_SHAPE', message: `${where} is [x, y, z] (an offset from the seat) or moves [{dir, distance}] from the seat` }]);
  };
  const toLegs = (points: Vec3[]): Vec3[] => points.map((p, k) => sub(p, k ? points[k - 1] as Vec3 : [0, 0, 0])).filter(w => len(w) > 1e-9);
  if (Array.isArray(req['path'])) {
    const points: Vec3[] = [];
    (req['path'] as unknown[]).forEach((raw, k) => points.push(pointOf(raw, [0, 0, 0], `path[${k}]`)));
    return { legs: toLegs(points), text: `the path out through ${points.length} waypoint${points.length === 1 ? '' : 's'}`, defaulted: false };
  }
  if (Array.isArray(req['via'])) {
    const raw = req['via'] as unknown[];
    const points: Vec3[] = [];
    raw.forEach((r, k) => points.push(pointOf(r, [0, 0, 0], `via[${k}]`)));
    return { legs: toLegs(points.reverse()), text: `the via path read from the seat outward (${raw.length} waypoints)`, defaulted: false };
  }
  const d = directionOf(req['dir'], seat, 'dir', base, moverRot, baseRot);
  let distance = req['distance'] === undefined ? NaN : Number(req['distance']);
  let defaulted = false;
  if (!Number.isFinite(distance)) { distance = reachAlong(scene, movers, d).reach || 1; defaulted = true; }
  if (distance <= 0 || distance > 2000) throw new Refused([{ code: 'BAD_SHAPE', message: 'distance is mm, more than 0 and at most 2000' }]);
  return { legs: [scale(d, distance)], text: `${dirText(roundVec(d, 4))} for ${round(distance, 2)} mm${defaulted ? ' (until clear of every present part by their boxes)' : ''}`, defaulted };
}

function sideOf(v: Vec3): string {
  const n = len(v);
  if (n < 1e-9) return 'touching';
  const u = scale(v, 1 / n);
  const k = [0, 1, 2].reduce((a, b) => Math.abs(u[b] ?? 0) > Math.abs(u[a] ?? 0) ? b : a, 0);
  const tok = `${(u[k] ?? 0) > 0 ? '+' : '-'}${'xyz'[k]}`;
  return Math.abs(u[k] ?? 0) > Math.cos(Math.PI / 6) ? tok : `${tok} (${dirText(roundVec(u, 3))})`;
}

interface Ctx { project: Project; model: () => GraphModel; req: Json; timings: Record<string, number>; sample: Sample; sampleNote?: string }

const head = (ctx: Ctx, scene: Scene): Json => ({
  sample: ctx.sample.label, family: familyLabel(ctx.sample.family), ...(ctx.sampleNote ? { configNote: ctx.sampleNote } : {}), scene: scene.json,
});
const posesOf = (scene: Scene, design: Design, fr: Frames, ids: Iterable<string>): Record<string, number[]> => {
  const out: Record<string, number[]> = {}, f = design.frame;
  if (!f) return out;
  const R = f.rotation, t = f.translation;
  for (const id of ids) {
    const off = scene.offsets.get(id), rot = scene.rotations.get(id);
    const turned = !!rot && !sameTransform(rot, undefined), shifted = !!off && len(off) > 1e-9;
    if (!turned && !shifted) continue;
    if (!turned) { out[id] = fr.toSrcDir(off as Vec3); continue; }
    const Q = rot.matrix;
    const RtQR = [0, 1, 2].map(i => [0, 1, 2].map(j => [0, 1, 2].reduce((acc, k) => acc + (R[k]?.[i] ?? 0) * [0, 1, 2].reduce((a2, l) => a2 + (Q[k]?.[l] ?? 0) * (R[l]?.[j] ?? 0), 0), 0)));
    const q = [0, 1, 2].map(i => [0, 1, 2].reduce((acc, k) => acc + (Q[i]?.[k] ?? 0) * (t[k] ?? 0), 0));
    const v = [0, 1, 2].map(i => (q[i] ?? 0) + (Q[i]?.[3] ?? 0) + (off?.[i] ?? 0) - (t[i] ?? 0));
    const w = [0, 1, 2].map(i => [0, 1, 2].reduce((acc, k) => acc + (R[k]?.[i] ?? 0) * (v[k] ?? 0), 0));
    out[id] = [0, 1, 2].flatMap(i => [RtQR[i]?.[0] ?? 0, RtQR[i]?.[1] ?? 0, RtQR[i]?.[2] ?? 0, w[i] ?? 0]);
  }
  return out;
};
function notRead(project: Project, design: Design, ids: Iterable<string>): Json[] {
  const out: Json[] = [];
  for (const id of ids) if (design.missing.has(id)) out.push({ ...named(project, id), why: design.missing.get(id) });
  return out;
}
function needLoaded(project: Project, design: Design, ids: string[]): void {
  const lost = ids.filter(id => !design.loaded.has(id));
  if (lost.length) throw new GeometryUnavailable(`no geometry for ${lost.slice(0, 3).map(id => `${project.occ.get(id)?.name ?? id} (${design.missing.get(id) ?? 'not loaded'})`).join(', ')}`);
}

async function distanceRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const namedA = partsNamed(project, model, sample, req['a'], 'a', names);
  const namedB = partsNamed(project, model, sample, req['b'], 'b', names);
  const scene = sceneOf(project, model, sample, req, [...namedA, ...namedB]);
  const a = namedA.filter(id => scene.parts.has(id)), b = namedB.filter(id => scene.parts.has(id));
  if (!a.length || !b.length) throw new Refused([{ code: 'NOT_PRESENT', message: `${!a.length ? 'a' : 'b'} is not present in ${String(scene.json['instance'] ?? 'the scene')} with the other part`, alternatives: ['name parts of one instance (their occurrence ids)', 'omit at to read the whole configuration'] }]);
  ctx.timings['scene'] = msSince(t0);
  const pairs: [string, string][] = [];
  for (const x of a) for (const y of b) if (x !== y) pairs.push([x, y]);
  if (!pairs.length) throw new Refused([{ code: 'BAD_SHAPE', message: 'a and b name the same part' }]);
  pairs.sort((p, q) => boxDistance(boxOfSeat(scene, p[0]) as Box, boxOfSeat(scene, p[1]) as Box) - boxDistance(boxOfSeat(scene, q[0]) as Box, boxOfSeat(scene, q[1]) as Box));
  const asked = pairs.slice(0, MAX_PAIRS);
  const ids = [...new Set(asked.flat())];
  const design = await ensureParts(project, sample, ids, ctx.timings);
  const fr = framesOf(design);
  const ok = asked.filter(([x, y]) => design.loaded.has(x) && design.loaded.has(y));
  if (!ok.length) needLoaded(project, design, ids);
  const answer = await ask(project, sample, ids, { distance: true, pairs: ok, poses: posesOf(scene, design, fr, ids), exact: req['exact'] === true }, ctx.timings, 300000);
  const rows = (answer['pairs'] as Json[]).map((r, k) => {
    const [x, y] = ok[k] as [string, string];
    const d = Number(r['d'] ?? NaN), lb = Number(r['lb'] ?? 0), ub = Number(r['ub'] ?? NaN);
    const exact = isRecord(r['exact']) ? r['exact'] : null;
    return {
      a: named(project, x), b: named(project, y),
      distanceMm: round(d, 4), boundsMm: [round(lb, 4), round(ub, 4)],
      touching: ub <= TOUCH_MM || r['overlap'] === true, overlap: r['overlap'] === true,
      closest: { a: roundVec(fr.point(r['a']), 3), b: roundVec(fr.point(r['b']), 3) },
      faces: { a: faceOf(fr, r['faceA']), b: faceOf(fr, r['faceB']) },
      ...(exact ? { exact: { engine: 'OCCT (BRepExtrema on the B-rep faces the tessellations put within reach)', distanceMm: round(Number(exact['d']), 6), closest: { a: roundVec(fr.point(exact['a']), 4), b: roundVec(fr.point(exact['b']), 4) }, faces: { a: faceOf(fr, exact['faceA']), b: faceOf(fr, exact['faceB']) } } } : {}),
    };
  }).sort((p, q) => p.distanceMm - q.distanceMm);
  const first = rows[0] as Json;
  return {
    ...head(ctx, scene), engine: req['exact'] === true ? `${MESH_ENGINE}, and OCCT for the exact distance` : MESH_ENGINE,
    reading: `${String((first['a'] as Json)['part'])} and ${String((first['b'] as Json)['part'])} are ${String(first['distanceMm'])} mm apart${first['touching'] ? ' (in contact)' : ''}${first['overlap'] ? ', overlapping' : ''}`,
    ...first, ...(rows.length > 1 ? { pairs: rows, pairsMeasured: rows.length, pairsNamed: pairs.length } : {}),
    ...(notRead(project, design, ids).length ? { notRead: notRead(project, design, ids) } : {}),
  };
}

async function neighboursRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const part = onePart(project, partsNamed(project, model, sample, req['part'], 'part', namesScene(model, sample, req)), 'part', sample);
  const scene = sceneOf(project, model, sample, req, [part]);
  const within = req['within'] === undefined ? 5 : Number(req['within']);
  if (!Number.isFinite(within) || within < 0 || within > 200) throw new Refused([{ code: 'BAD_SHAPE', message: 'within is mm, 0 to 200' }]);
  const pbox = boxOfSeat(scene, part) as Box;
  const seat = sample.seat(part);
  ctx.timings['scene'] = msSince(t0);
  if (req['dir'] !== undefined) {
    const d = directionOf(req['dir'], seat, 'dir', scene.base ? sample.seat(scene.base) : undefined, scene.rotations.get(part), scene.base ? scene.rotations.get(scene.base) : undefined);
    const legs = [scale(d, within)];
    const swept = grow(sweptBox(pbox, legs), 0.05);
    const others = [...scene.parts].filter(id => id !== part && meets(swept, boxOfSeat(scene, id) as Box));
    const design = await ensureParts(project, sample, [part, ...others], ctx.timings);
    needLoaded(project, design, [part]);
    const fr = framesOf(design);
    const loaded = others.filter(id => design.loaded.has(id));
    const answer = loaded.length ? await ask(project, sample, [part, ...loaded], { cast: true, movers: [part], others: loaded, legs: legs.map(v => fr.toSrcDir(v)), poses: posesOf(scene, design, fr, [part, ...loaded]), touch: TOUCH_MM, all: true, seatedFit: req['seatedFit'] !== false }, ctx.timings) : { hits: {}, seat: {} };
    const hits = Object.entries((answer['hits'] ?? {}) as Record<string, Json>).map(([id, h]) => ({ ...named(project, id), atMm: round(Number(h['travel']), 3), face: faceOf(fr, h['face']), point: h['point'] ? roundVec(fr.point(h['point']), 3) : null })).sort((x, y) => x.atMm - y.atMm);
    const touching = Object.entries((answer['seat'] ?? {}) as Record<string, Json>).map(([id, s]) => ({ ...named(project, id), overlap: s['overlap'] === true }));
    return {
      ...head(ctx, scene), engine: MESH_ENGINE, part: named(project, part), along: dirText(roundVec(d, 4)), withinMm: within,
      reading: hits.length ? `moving ${dirText(roundVec(d, 3))}, ${project.occ.get(part)?.name} meets ${hits.map(h => `${h.part} at ${h.atMm} mm`).slice(0, 6).join(', ')}` : `moving ${dirText(roundVec(d, 3))}, ${project.occ.get(part)?.name} meets nothing within ${within} mm`,
      neighbours: hits, touchingAtStart: touching, ...(notRead(project, design, others).length ? { notRead: notRead(project, design, others) } : {}),
    };
  }
  const others = [...scene.parts].filter(id => id !== part && boxDistance(pbox, boxOfSeat(scene, id) as Box) <= within + 1);
  const design = await ensureParts(project, sample, [part, ...others], ctx.timings);
  needLoaded(project, design, [part]);
  const fr = framesOf(design);
  const loaded = others.filter(id => design.loaded.has(id));
  const answer = loaded.length ? await ask(project, sample, [part, ...loaded], { nearby: true, part, others: loaded, within, poses: posesOf(scene, design, fr, [part, ...loaded]) }, ctx.timings) : { near: {} };
  const rows = Object.entries((answer['near'] ?? {}) as Record<string, Json>).map(([id, r]) => {
    const pa = fr.point(r['a']), pb = fr.point(r['b']);
    const d = Number(r['d']);
    let v = sub(pb, pa);
    if (len(v) < 1e-3) {
      const face = faceOf(fr, r['faceB']);
      const n = face && face['kind'] === 'plane' ? parseDirection(face['normal']) : null;
      v = n ? scale(n, -1) : sub(add((boxOfSeat(scene, id) as Box).min, (boxOfSeat(scene, id) as Box).max), add(pbox.min, pbox.max));
    }
    const declared = declaredPair(project, part, id);
    const seatW = sample.seat(id)?.world, rot = scene.rotations.get(id), w = seatW && rot ? mul(rot.matrix, seatW) : seatW, out = scale(v, -1);
    const local = w && len(out) > 1e-9 ? unit([0, 1, 2].map(j => [0, 1, 2].reduce((sum, i) => sum + (w[i]?.[j] ?? 0) * (out[i] ?? 0), 0)) as Vec3) : null;
    const awayInFrame = local ? `base:${roundVec(local, 3).join(',')}` : undefined;
    return { ...named(project, id), distanceMm: round(d, 4), boundsMm: [round(Number(r['lb'] ?? 0), 4), round(Number(r['ub'] ?? NaN), 4)], touching: Number(r['ub']) <= TOUCH_MM || r['overlap'] === true, side: sideOf(v), ...(awayInFrame ? { awayInFrame } : {}), closest: { part: roundVec(pa, 3), neighbour: roundVec(pb, 3) }, face: faceOf(fr, r['faceB']), ...(declared ? { declared } : {}) };
  }).sort((x, y) => x.distanceMm - y.distanceMm);
  return {
    ...head(ctx, scene), engine: MESH_ENGINE, part: named(project, part), withinMm: within,
    reading: rows.length ? `within ${within} mm of ${project.occ.get(part)?.name}: ${rows.slice(0, 8).map(r => `${r.part} ${r.distanceMm} mm ${r.side}`).join(', ')}` : `nothing within ${within} mm of ${project.occ.get(part)?.name}`,
    neighbours: rows, ...(notRead(project, design, others).length ? { notRead: notRead(project, design, others) } : {}),
  };
}

function truncateLegs(legs: Vec3[], travelMm: number): Vec3[] {
  let rem = Math.max(0, travelMm);
  const out: Vec3[] = [];
  for (const w of legs) {
    const l = len(w);
    if (l <= 1e-9 || rem <= 1e-9) break;
    if (l <= rem) { out.push(w); rem -= l; }
    else { out.push(scale(w, rem / l)); break; }
  }
  return out;
}

interface PathOut { hit: Json | null; all?: Json[]; length: number; clearByBoxes: boolean; unproven: boolean; unreadCount: number }
interface CastOut { paths: PathOut[]; seat: Json[]; candidates: number; notRead: Json[] }
async function castOut(ctx: Ctx, scene: Scene, movers: string[], paths: Vec3[][], all = false, seatedFit = true): Promise<CastOut> {
  const { project, sample } = ctx;
  const mbox = unionOf(movers.map(id => boxOfSeat(scene, id))) as Box;
  const sweeps = paths.map(legs => grow(sweptBox(mbox, legs), 0.05));
  const others = [...scene.parts].filter(id => !movers.includes(id) && sweeps.some(sw => meets(sw, boxOfSeat(scene, id) as Box)));
  const lengths = paths.map(legs => legs.reduce((sum, w) => sum + len(w), 0));
  if (!others.length) return { paths: lengths.map(length => ({ hit: null, length, clearByBoxes: true, unproven: false, unreadCount: 0 })), seat: [], candidates: 0, notRead: [] };
  const design = await ensureParts(project, sample, [...movers, ...others], ctx.timings);
  needLoaded(project, design, movers);
  const fr = framesOf(design);
  const loaded = others.filter(id => design.loaded.has(id));
  const answer = loaded.length
    ? await ask(project, sample, [...movers, ...loaded], { cast: true, movers, others: loaded, paths: paths.map(legs => legs.map(v => fr.toSrcDir(v))), poses: posesOf(scene, design, fr, [...movers, ...loaded]), touch: TOUCH_MM, all, seatedFit }, ctx.timings)
    : { paths: paths.map(() => ({ hits: {} })), seat: {} };
  const describe = ([id, h]: [string, Json]): Json => {
    const slope = Math.max(Number(h['slope'] ?? 1), 1e-3), at = Number(h['travel']), band = Number(h['band'] ?? 0);
    return {
      ...named(project, id), atMm: round(at, 3), bandMm: round(band / slope, 4),
      contactFromMm: h['kind'] === 'deeper-than-seated-fit' || h['kind'] === 'unresolved-seated-contact' ? round(at, 3) : round(Math.max(0, at - TOUCH_MM / slope), 3),
      leg: h['leg'], point: h['point'] ? roundVec(fr.point(h['point']), 3) : null, face: faceOf(fr, h['face']),
      approachDeg: round(Math.acos(Math.min(1, slope)) * 180 / Math.PI, 1), how: h['kind'], by: named(project, String(h['mover'])),
      ...(declaredPair(project, String(h['mover']), id) ? { declared: declaredPair(project, String(h['mover']), id) } : {}),
    };
  };
  const results = (answer['paths'] as Json[]).map((r, k) => {
    const hits = Object.entries((r['hits'] ?? {}) as Record<string, Json>).sort((x, y) => Number(x[1]['travel']) - Number(y[1]['travel']));
    const first = hits[0];
    const inWay = others.filter(id => meets(sweeps[k] as Box, boxOfSeat(scene, id) as Box));
    const clearByBoxes = inWay.length === 0;
    const unreadInWay = inWay.filter(id => !design.loaded.has(id));
    let unreadBlocking = unreadInWay;
    if (first && unreadInWay.length > 0) {
      const untilHit = grow(sweptBox(mbox, truncateLegs(paths[k] ?? [], Number(first[1]['travel']))), 0.05);
      unreadBlocking = unreadInWay.filter(id => meets(untilHit, boxOfSeat(scene, id) as Box));
    }
    const unproven = unreadBlocking.length > 0;
    return { hit: first ? describe(first) : null, ...(all ? { all: hits.map(describe) } : {}), length: lengths[k] ?? 0, clearByBoxes, unproven, unreadCount: unreadBlocking.length };
  });
  return {
    paths: results,
    seat: Object.entries((answer['seat'] ?? {}) as Record<string, Json>).map(([id, st]) => {
      const declared = movers.map(m => declaredPair(project, m, id)).find(x => !!x);
      return { ...named(project, id), kind: 'seated contact', atMm: 0, overlap: st['overlap'] === true, ...(declared ? { declared } : {}) };
    }),
    candidates: loaded.length, notRead: notRead(project, design, others),
  };
}

async function obstructionRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const movers = req['parts'] !== undefined ? partsNamed(project, model, sample, req['parts'], 'parts', names) : [onePart(project, partsNamed(project, model, sample, req['part'], 'part', names), 'part', sample)];
  const scene = sceneOf(project, model, sample, req, movers);
  const seat = sample.seat(movers[0] ?? '');
  const path = legsOf(req, seat, scene, movers);
  ctx.timings['scene'] = msSince(t0);
  const cast = await castOut(ctx, scene, movers, [path.legs], req['all'] === true, req['seatedFit'] !== false);
  const out = cast.paths[0] as PathOut;
  const who = movers.length === 1 ? String(project.occ.get(movers[0] ?? '')?.name) : `${movers.length} parts`;
  const reading = out.hit?.['how'] === 'deeper-than-seated-fit'
    ? `${who} stays in seated contact along ${path.text} until it exceeds the seated fit at ${String(out.hit['atMm'])} mm against ${String(out.hit['part'])}${out.unproven ? ` (free travel before that hit is unproven: ${out.unreadCount} unread present part${out.unreadCount === 1 ? '' : 's'} lie in the way)` : ''}`
    : out.hit?.['how'] === 'unresolved-seated-contact'
    ? `${who} stays in seated contact along ${path.text}, and at ${String(out.hit['atMm'])} mm against ${String(out.hit['part'])} the contact deepens at one sample but not its neighbours: not resolved, so not cleared from there${out.unproven ? ` (${out.unreadCount} unread present part${out.unreadCount === 1 ? '' : 's'} also lie in the way)` : ''}`
    : out.hit && out.unproven
    ? `${who} first meets loaded part ${String(out.hit['part'])} at ${round(Number(out.hit['atMm']), 2)} mm along ${path.text}${out.hit['face'] ? ` (${String((out.hit['face'] as Json)['text'])})` : ''}, but ${out.unreadCount} unread present part${out.unreadCount === 1 ? '' : 's'} lie in the way before that hit: free travel is unproven`
    : out.hit
    ? `${who} moves ${round(Number(out.hit['atMm']), 2)} mm free along ${path.text}, then meets ${String(out.hit['part'])}${out.hit['face'] ? ` (${String((out.hit['face'] as Json)['text'])})` : ''}`
    : out.unproven
    ? `${who} meets no loaded part along ${path.text}, but ${out.unreadCount} present part${out.unreadCount === 1 ? '' : 's'} in the way could not be read: not proven clear`
    : `${who} is clear along ${path.text}${out.clearByBoxes ? ': no present part is in the way, by their boxes' : ''}`;
  const declared = out.hit?.['declared'] ? ` (${String(out.hit['declared'])})` : '';
  return {
    ...head(ctx, scene), engine: out.clearByBoxes ? 'boxes (no present part in the way)' : MESH_ENGINE,
    moving: movers.map(id => named(project, id)), path: { legs: path.legs.map(w => roundVec(w, 3)), lengthMm: round(out.length, 3), text: path.text },
    reading: reading + declared + (cast.seat.length ? `. Seated contact at travel 0 with ${cast.seat.map(s => s['part']).join(', ')}. This is separate from an obstruction met after leaving the seat.` : ''),
    ...(out.hit && out.unproven
      ? { first: out.hit, unproven: true, attemptedMm: round(out.length, 3) }
      : out.hit
      ? { first: out.hit, freeMm: out.hit['atMm'] }
      : out.unproven
      ? { unproven: true, attemptedMm: round(out.length, 3) }
      : { clear: true, freeMm: round(out.length, 3) }),
    ...(out.all ? { all: out.all } : {}),
    seatedContact: cast.seat, touchingAtSeat: cast.seat, measured: cast.candidates,
    ...(cast.notRead.length ? { notRead: cast.notRead, warning: 'some parts in the way have no geometry: the path is not proven clear of them' } : {}),
  };
}

async function freeDirectionsRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const movers = req['parts'] !== undefined ? partsNamed(project, model, sample, req['parts'], 'parts', names) : [onePart(project, partsNamed(project, model, sample, req['part'], 'part', names), 'part', sample)];
  const scene = sceneOf(project, model, sample, req, movers);
  const seat = movers.length === 1 ? sample.seat(movers[0] ?? '') : undefined;
  ctx.timings['scene'] = msSince(t0);
  const dirs: [string, Vec3][] = [...AXES];
  const rawHead = seat?.fastener?.head ?? seat?.fastener?.inferredHead ?? null;
  const moverRot = movers.length === 1 ? scene.rotations.get(movers[0] ?? '') : undefined;
  const headSide = rawHead ? (moverRot ? unit(transformDir(moverRot.matrix, rawHead)) : rawHead) : null;
  if (headSide && !dirs.some(([, v]) => len(sub(v, headSide)) < 1e-6)) dirs.push([`head ${dirText(roundVec(headSide, 4))}`, headSide]);
  const reaches = dirs.map(([, d]) => reachAlong(scene, movers, d));
  const cast = await castOut(ctx, scene, movers, dirs.map(([, d], k) => [scale(d, Math.max(reaches[k]?.reach ?? 1, 1))]), false, req['seatedFit'] !== false);
  const rows: Json[] = dirs.map(([label, d], k) => {
    const out = cast.paths[k] as PathOut;
    const isHead = !!headSide && len(sub(d, headSide)) < 1e-6;
    if (reaches[k]?.clearByBoxes || out.clearByBoxes) return { dir: label, ...(isHead ? { headSide: true } : {}), clear: true, clearAfterMm: 0, by: 'boxes: nothing present along it' };
    return out.hit && out.unproven
      ? { dir: label, ...(isHead ? { headSide: true } : {}), clear: false, unproven: true, attemptedMm: round(out.length, 2), blockedBy: out.hit['part'], occ: out.hit['occ'], loadedAtMm: out.hit['atMm'], face: out.hit['face'], point: out.hit['point'] }
      : out.hit
      ? { dir: label, ...(isHead ? { headSide: true } : {}), clear: false, freeMm: out.hit['atMm'], blockedBy: out.hit['part'], occ: out.hit['occ'], face: out.hit['face'], point: out.hit['point'] }
      : out.unproven
      ? { dir: label, ...(isHead ? { headSide: true } : {}), clear: false, unproven: true, attemptedMm: round(out.length, 2) }
      : { dir: label, ...(isHead ? { headSide: true } : {}), clear: true, clearAfterMm: round(out.length, 2) };
  });
  const touching = cast.seat, notReadAll = cast.notRead;
  const who = movers.length === 1 ? String(project.occ.get(movers[0] ?? '')?.name) : `${movers.length} parts`;
  const free = rows.filter(r => r['clear'] === true).map(r => String(r['dir']));
  const overlapping = touching.filter(t => t['overlap'] === true).map(t => String(t['part']));
  const blockedText = (r: Json): string => r['unproven']
    ? `${String(r['dir'])} is unproven (unread parts in the way${r['blockedBy'] ? `, loaded hit ${String(r['blockedBy'])} at ${String(r['loadedAtMm'])} mm` : ''})`
    : `${String(r['dir'])} meets ${String(r['blockedBy'])} after ${String(r['freeMm'])} mm`;
  return {
    ...head(ctx, scene), engine: MESH_ENGINE, moving: movers.map(id => named(project, id)),
    ...(seat?.fastener ? { fastener: { axis: dirText(roundVec(seat.fastener.axis, 4)), head: seat.fastener.head ? dirText(roundVec(seat.fastener.head, 4)) : null, ...(seat.fastener.inferredHead ? { inferredHead: dirText(roundVec(seat.fastener.inferredHead, 4)), headFrom: seat.fastener.headFrom } : {}) } } : {}),
    reading: (free.length ? `${who} is free along ${free.join(', ')}. ${rows.filter(r => r['clear'] !== true).map(blockedText).join(', ') || 'nothing else'}` : `${who} is held on every axis: ${rows.map(r => r['unproven'] ? `${String(r['dir'])} unproven` : `${String(r['dir'])} ${String(r['freeMm'])} mm to ${String(r['blockedBy'])}`).join(', ')}`)
      + (overlapping.length ? `. At its seat it overlaps ${overlapping.join(', ')} (an interference the CAD models, a thread or a fit)` : ''),
    directions: rows, touchingAtSeat: touching,
    ...(notReadAll.length ? { notRead: [...new Map(notReadAll.map(r => [String(r['occ']), r])).values()], warning: 'some parts in the way have no geometry: a clear direction is not proven clear of them' } : {}),
  };
}

async function featuresRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const scene = sceneOf(project, model, sample, { ...req, at: undefined }, []);
  const part = onePart(project, partsNamed(project, model, sample, req['part'], 'part', null), 'part', sample);
  const near = req['near'] !== undefined ? partsNamed(project, model, sample, req['near'], 'near', null) : [];
  ctx.timings['scene'] = msSince(t0);
  const design = await ensureParts(project, sample, [part], ctx.timings);
  needLoaded(project, design, [part]);
  const fr = framesOf(design);
  let region: number[] | undefined;
  const nearBox = unionOf(near.map(id => sample.seat(id)?.box ?? null));
  if (nearBox) {
    const corners: Vec3[] = [];
    for (let k = 0; k < 8; k++) corners.push(fr.toSrcPoint([k & 1 ? nearBox.max[0] : nearBox.min[0], k & 2 ? nearBox.max[1] : nearBox.min[1], k & 4 ? nearBox.max[2] : nearBox.min[2]]));
    region = [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0))).concat([0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0))));
  }
  const answer = await ask(project, sample, [part], { features: true, part, ...(region ? { region } : {}) }, ctx.timings);
  const seat = sample.seat(part);
  const own = (answer['ownBox'] as number[] | undefined) ?? [];
  const toFeature = (f: Json): Json => {
    const axis = unit(fr.dir(f['axis']));
    const row: Json = {
      kind: f['kind'], diameter: f['diameter'], axis: dirText(roundVec(axis, 4)),
      from: roundVec(fr.point(f['from']), 3), to: roundVec(fr.point(f['to']), 3), lengthMm: f['length'],
      coverageDeg: f['coverageDeg'], shape: f['kind'] === 'bore' ? (Number(f['coverageDeg']) >= 300 ? 'round hole' : 'partial bore: the rounded end or side of a slot or pocket') : (Number(f['coverageDeg']) >= 300 ? 'round shaft' : 'partial shaft (a fillet or a rounded edge)'),
    };
    if (Array.isArray(f['ends'])) row['ends'] = (f['ends'] as Json[]).map(e => ({ at: roundVec(fr.point(e['at']), 3), outward: dirText(roundVec(unit(fr.dir(e['outward'])), 4)), state: e['state'] }));
    if (Array.isArray(f['around'])) {
      const around = (f['around'] as Json[]).map(a => ({ dir: dirText(roundVec(unit(fr.dir(a['dir'])), 3)), toMaterialMm: a['mm'] === null ? null : round(Number(a['mm']), 3) }));
      row['around'] = around;
      const open = around.filter(a => a.toMaterialMm === null).map(a => a.dir);
      row['openToward'] = open;
      row['reading'] = `${String(f['kind'])} of ${String(f['diameter'])} mm about ${dirText(roundVec(axis, 3))}, ${String(f['length'])} mm along it${open.length ? `, open toward ${open.join(', ')} at its middle` : ', closed all round at its middle'}`;
    }
    if (nearBox) row['distanceFromNearMm'] = round(Math.max(0, boxDistance({ min: (row['from'] as Vec3).map((x, i) => Math.min(x, (row['to'] as Vec3)[i] ?? 0)) as Vec3, max: (row['from'] as Vec3).map((x, i) => Math.max(x, (row['to'] as Vec3)[i] ?? 0)) as Vec3 }, nearBox)), 3);
    return row;
  };
  const features = ((answer['features'] as Json[] | undefined) ?? []).map(toFeature);
  const bores = features.filter(f => f['kind'] === 'bore');
  return {
    ...head(ctx, scene), engine: 'OCCT (the B-rep faces, their surfaces and the solid classifier) and mesh (rays across the bores)',
    part: named(project, part),
    ownBox: own.length === 6 ? { size: [0, 1, 2].map(i => round((own[i + 3] ?? 0) - (own[i] ?? 0), 3)), min: own.slice(0, 3).map(x => round(x, 3)), max: own.slice(3).map(x => round(x, 3)) } : null,
    seatBox: seat ? { min: roundVec(seat.box.min, 3), max: roundVec(seat.box.max, 3) } : null,
    ...(seat?.fastener ? { fastener: { axis: dirText(roundVec(seat.fastener.axis, 4)), head: seat.fastener.head ? dirText(roundVec(seat.fastener.head, 4)) : null, ...(seat.fastener.inferredHead ? { inferredHead: dirText(roundVec(seat.fastener.inferredHead, 4)), headFrom: seat.fastener.headFrom } : {}) } } : {}),
    ...(near.length ? { near: near.map(id => named(project, id)) } : {}),
    faceKinds: answer['faceKinds'], triangles: answer['triangles'],
    reading: `${String(project.occ.get(part)?.name)}: ${own.length === 6 ? `${[0, 1, 2].map(i => round((own[i + 3] ?? 0) - (own[i] ?? 0), 2)).join(' x ')} mm in its own frame, ` : ''}${bores.length} bore${bores.length === 1 ? '' : 's'}${near.length ? ` near ${near.map(id => project.occ.get(id)?.name ?? id).join(', ')}` : ''}${bores.slice(0, 3).map(b => `. ${String(b['reading'] ?? '')}`).join('')}`,
    features,
  };
}

async function brepRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const part = onePart(project, partsNamed(project, model, sample, req['part'], 'part', names), 'part', sample);
  const other = req['other'] !== undefined ? onePart(project, partsNamed(project, model, sample, req['other'], 'other', names), 'other', sample) : null;
  if (other === part) throw new Refused([{ code: 'BAD_SHAPE', message: 'part and other name the same part' }]);
  const near = req['near'] !== undefined ? partsNamed(project, model, sample, req['near'], 'near', null) : [];
  const scene = sceneOf(project, model, sample, req, atOf(req) ? [part] : [part, ...(other ? [other] : [])]);
  const absent = [part, ...(other ? [other] : [])].filter(id => !scene.parts.has(id));
  if (absent.length) throw new Refused([{ code: 'NOT_PRESENT', message: `${absent.map(id => project.occ.get(id)?.name ?? id).join(', ')} is not present in ${String(scene.json['instance'] ?? 'the scene')}${absent.length < 2 && other ? ' with the other part' : ''}`, alternatives: ['name parts of one instance (their occurrence ids)', 'moment: "after" to include what the join itself brings', 'omit at to read the whole configuration'] }]);
  ctx.timings['scene'] = msSince(t0);
  const ids = other ? [part, other] : [part];
  const design = await ensureParts(project, sample, ids, ctx.timings);
  needLoaded(project, design, ids);
  const fr = framesOf(design);
  const touch = typeof req['touch'] === 'number' && req['touch'] >= 0 ? Math.min(req['touch'], 5) : TOUCH_MM;
  let region: number[] | undefined;
  const nearBox = unionOf(near.map(id => boxOfSeat(scene, id)));
  if (nearBox) {
    const corners: Vec3[] = [];
    for (let k = 0; k < 8; k++) corners.push(fr.toSrcPoint([k & 1 ? nearBox.max[0] : nearBox.min[0], k & 2 ? nearBox.max[1] : nearBox.min[1], k & 4 ? nearBox.max[2] : nearBox.min[2]]));
    region = [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0)) - 2).concat([0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0)) + 2));
  }
  const answer = await ask(project, sample, ids, { brep: true, part, ...(other ? { other } : {}), poses: posesOf(scene, design, fr, ids), touch, ...(region ? { region } : {}) }, ctx.timings, 300000);
  const box = (b: unknown): Json => {
    const v = Array.isArray(b) ? b.map(Number) : [];
    const corners: Vec3[] = [];
    for (let k = 0; k < 8; k++) corners.push(fr.point([v[k & 1 ? 3 : 0], v[k & 2 ? 4 : 1], v[k & 4 ? 5 : 2]]));
    return { min: [0, 1, 2].map(i => round(Math.min(...corners.map(c => c[i] ?? 0)), 3)), max: [0, 1, 2].map(i => round(Math.max(...corners.map(c => c[i] ?? 0)), 3)) };
  };
  const surface = (f: Json): Json => {
    const out: Json = { ...f };
    for (const k of ['normal', 'axis']) if (Array.isArray(f[k])) out[k] = roundVec(unit(fr.dir(f[k])), 6);
    for (const k of ['point', 'origin', 'center']) if (Array.isArray(f[k])) out[k] = roundVec(fr.point(f[k]), 3);
    if (Array.isArray(f['box'])) out['box'] = box(f['box']);
    const spline = f['bspline'] as Json | undefined;
    if (spline && Array.isArray(spline['poles'])) out['bspline'] = { ...spline, poles: (spline['poles'] as unknown[][]).map(row => row.map(p => roundVec(fr.point(p), 4))) };
    return out;
  };
  const limit = typeof req['limit'] === 'number' && req['limit'] > 0 ? Math.floor(req['limit']) : 60;
  const faces = ((answer['faces'] as Json[] | undefined) ?? []).map(surface).sort((a, b) => Number(b['area']) - Number(a['area']));
  const raw = (answer['solids'] as Json[] | undefined) ?? [];
  const solids: Json[] = raw.map(s => ({ ...s, centre: roundVec(fr.point(s['centre']), 3) }));
  const kinds: Record<string, number> = {};
  for (const s of raw) for (const [k, n] of Object.entries((s['faceKinds'] ?? {}) as Record<string, number>)) kinds[k] = (kinds[k] ?? 0) + n;
  const contact = other ? ((answer['contact'] as Json[] | undefined) ?? []).map(c => ({
    face: c['face'], solid: c['solid'], otherFace: c['otherFace'], otherSolid: c['otherSolid'], distanceMm: c['distance'],
    point: roundVec(fr.point(c['point']), 3), otherPoint: roundVec(fr.point(c['otherPoint']), 3),
  })).sort((a, b) => Number(a.distanceMm) - Number(b.distanceMm)) : null;
  const byId = new Map(faces.map(f => [`${String(f['solid'])}:${String(f['face'])}`, f]));
  const otherFaces = (answer['otherFaces'] ?? {}) as Record<string, Json>;
  const describe = (f: Json | undefined): string => !f ? 'a face' : `${String(f['kind'])}${f['radius'] !== undefined ? ` r${String(f['radius'])}` : ''}${f['bore'] === true ? ' bore' : f['bore'] === false ? ' shaft' : ''}`;
  const name = (id: string): string => project.occ.get(id)?.name ?? id;
  return {
    ...head(ctx, scene), engine: 'OCCT (the B-rep: surfaces, topology and exact distances)',
    part: named(project, part), ...(other ? { other: named(project, other) } : {}),
    solids,
    faceKinds: kinds,
    faces: { count: faces.length, items: faces.slice(0, limit), ...(faces.length > limit ? { truncated: true, note: 'largest faces first: near names a part to list only the faces around it, limit raises the count' } : {}) },
    ...(contact ? { contact: { touchMm: touch, count: contact.length, items: contact.slice(0, limit), otherFaces: Object.fromEntries(Object.entries(otherFaces).map(([k, f]) => [k, surface(f)])) } } : {}),
    reading: `${name(part)}: ${solids.length} solid${solids.length === 1 ? '' : 's'}, ${faces.length} face${faces.length === 1 ? '' : 's'} (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')})${contact ? `. ${contact.length ? `${contact.length} face pair${contact.length === 1 ? '' : 's'} within ${touch} mm of ${name(other ?? '')}, nearest ${describe(byId.get(`${String(contact[0]?.solid)}:${String(contact[0]?.face)}`))} against ${describe(otherFaces[`${String(contact[0]?.otherSolid)}:${String(contact[0]?.otherFace)}`])} at ${String(contact[0]?.distanceMm)} mm` : `no face within ${touch} mm of ${name(other ?? '')}`}` : ''}`,
    ...(notRead(project, design, ids).length ? { notRead: notRead(project, design, ids) } : {}),
  };
}

interface RestMeasure { face: GizmoFace; contact: 'area' | 'line' | 'point'; area: number; margin: number; height: number; lengthMm: number; nearArea: number; settled: number; contacts: number; points?: number }
export interface RestFace { face: GizmoFace; stable: boolean; contact: 'area' | 'line' | 'point'; footprintMm2: number; settledFootprintMm2: number; centreHeightMm: number; marginMm: number; tipDeg: number; contactLengthMm: number; nearFootprintMm2: number; contactPoints: number; reading: string }

const REST_CONTACT_MM = 0.02;
const REST_BAND_MM = 0.2;
const REST_TIP_DEG = 10;
const FLAT_TIP_DEG = 30;
const SETTLED_ALIKE = 0.9;

const mm = (v: number): string => String(round(v, v >= 10 ? 0 : 1));

function rankRestFaces(rows: readonly RestMeasure[], minTipDeg = REST_TIP_DEG): RestFace[] {
  return rows.map(r => {
    const tipDeg = r.contact === 'area' ? round(Math.atan2(r.margin, Math.max(r.height, 1e-9)) * 180 / Math.PI, 1) : 0;
    const stable = r.contact === 'area' && r.margin > 0 && tipDeg >= minTipDeg;
    const where = `settled footprint ${mm(r.settled)} mm² (contact ${mm(r.area)} mm²), centre ${mm(r.height)} mm up`;
    const beside = Math.abs(r.margin) >= 0.05 ? `, centre ${mm(Math.abs(r.margin))} mm beside it` : ', centre over it';
    const settles = stable ? '' : `, settles on ${mm(r.settled)} mm²`;
    const reading = (stable ? (tipDeg >= FLAT_TIP_DEG ? `lies flat on ${r.face}: ${where}` : `rests on ${r.face} but tips at ${tipDeg}°: ${where}`)
      : r.contact === 'line' ? `rocks on ${r.face}: it touches along a ${mm(r.lengthMm)} mm line and rolls${beside}, ${mm(r.height)} mm up`
        : r.contact === 'point' ? `rocks on ${r.face}: it touches at ${(r.points ?? 1) > 1 ? `${r.points} points ${mm(r.lengthMm)} mm apart` : 'a point'}${beside}, ${mm(r.height)} mm up`
          : r.margin <= 0 ? `falls off ${r.face}: centre ${mm(-r.margin)} mm outside its ${mm(r.area)} mm² footprint, ${mm(r.height)} mm up`
            : `stands on ${r.face} but tips at ${tipDeg}° (centre ${mm(r.margin)} mm inside the nearest footprint edge): ${where}`) + settles;
    return {
      face: r.face, stable, contact: r.contact, footprintMm2: round(r.area, 1), settledFootprintMm2: round(r.settled, 1), centreHeightMm: round(r.height, 2), marginMm: round(r.margin, 2), tipDeg,
      contactLengthMm: round(r.lengthMm, 1), nearFootprintMm2: round(r.nearArea, 1), contactPoints: r.contacts, reading,
    };
  }).sort((a, b) => {
    const alike = Math.min(a.settledFootprintMm2, b.settledFootprintMm2) >= SETTLED_ALIKE * Math.max(a.settledFootprintMm2, b.settledFootprintMm2);
    return (alike ? 0 : b.settledFootprintMm2 - a.settledFootprintMm2) || Number(b.stable) - Number(a.stable) || a.centreHeightMm - b.centreHeightMm || b.settledFootprintMm2 - a.settledFootprintMm2;
  });
}

function suggestRest(faces: readonly Pick<RestFace, 'face' | 'stable'>[], printBuildPlate?: { face: GizmoFace; stable: boolean; printed: boolean }): { face: GizmoFace; source: 'largest-footprint' | 'print-build-plate' | 'largest-stable-footprint' } | { hand: true; source: 'no-stable-face' } {
  const best = faces[0];
  if (best?.stable) return { face: best.face, source: 'largest-footprint' };
  if (printBuildPlate?.printed && printBuildPlate.stable) return { face: printBuildPlate.face, source: 'print-build-plate' };
  const bestStable = faces.find(f => f.stable);
  if (bestStable) return { face: bestStable.face, source: 'largest-stable-footprint' };
  return { hand: true, source: 'no-stable-face' };
}

async function restFacesRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const scene = sceneOf(project, model, sample, { ...req, at: undefined }, []);
  const part = onePart(project, partsNamed(project, model, sample, req['part'], 'part', null), 'part', sample);
  const withIds = req['with'] !== undefined ? partsNamed(project, model, sample, req['with'], 'with', null).filter(id => id !== part) : [];
  const tolerance = req['tolerance'] === undefined ? REST_CONTACT_MM : Number(req['tolerance']);
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 0.5) throw new Refused([{ code: 'BAD_SHAPE', message: 'tolerance is the contact distance in mm, more than 0 and at most 0.5' }]);
  const band = req['band'] === undefined ? Math.max(REST_BAND_MM, tolerance) : Number(req['band']);
  if (!Number.isFinite(band) || band < tolerance || band > 5) throw new Refused([{ code: 'BAD_SHAPE', message: 'band is mm, at least the tolerance and at most 5' }]);
  const minTipDeg = req['minTipDeg'] === undefined ? REST_TIP_DEG : Number(req['minTipDeg']);
  if (!Number.isFinite(minTipDeg) || minTipDeg < 0 || minTipDeg >= 90) throw new Refused([{ code: 'BAD_SHAPE', message: 'minTipDeg is degrees, 0 to less than 90' }]);
  ctx.timings['scene'] = msSince(t0);
  const ids = [part, ...withIds];
  const design = await ensureParts(project, sample, ids, ctx.timings);
  needLoaded(project, design, [part]);
  const fr = framesOf(design);
  const loaded = ids.filter(id => design.loaded.has(id));
  const answer = await ask(project, sample, loaded, { rest: true, parts: loaded, poses: {}, dirs: REST_FACES.map(face => fr.toSrcDir(restOutward(face))), tol: tolerance, band }, ctx.timings, 300000);
  const raw = (answer['faces'] as Json[] | undefined) ?? [];
  const measures: RestMeasure[] = REST_FACES.map((face, k) => {
    const r = raw[k] ?? {};
    const contact = r['contact'] === 'area' || r['contact'] === 'line' ? r['contact'] : 'point';
    return { face, contact, area: Number(r['area'] ?? 0), margin: Number(r['margin'] ?? -Infinity), height: Number(r['height'] ?? 0), lengthMm: Number(r['lengthMm'] ?? 0), nearArea: Number(r['nearArea'] ?? 0), settled: Number(r['settledArea'] ?? r['area'] ?? 0), contacts: Number(r['contacts'] ?? 0), points: Number(r['points'] ?? 0) };
  });
  const seat = sample.seat(part);
  const toOwn = seat ? invertRigid(seat.world) : null;
  const ownDown = (face: GizmoFace): string => toOwn ? dirText(roundVec(unit(transformDir(toOwn, restOutward(face))), 3)) : 'unknown';
  const printFace = !withIds.length && seat ? printPlateFaceOf(seat.world) : null;
  const faces = rankRestFaces(measures, minTipDeg).map(f => ({
    ...f,
    down: dirText(roundVec(restOutward(f.face), 3)),
    ownDown: ownDown(f.face),
    ...(printFace === f.face ? { printBuildPlate: true } : {}),
  }));
  const method = String(answer['method'] ?? '');
  const centre = Array.isArray(answer['centre']) ? roundVec(fr.point(answer['centre']), 2) : null;
  const name = (id: string): string => project.occ.get(id)?.name ?? id;
  const best = faces[0];
  const printed = !withIds.length && isPrintedPart(project, name(part));
  const printRow = printFace ? faces.find(f => f.face === printFace) : undefined;
  const printBuildPlate = printFace ? { face: printFace, ownDown: '-z', stable: Boolean(printRow?.stable), printed } : undefined;
  const suggestedRest = suggestRest(faces, printBuildPlate);
  const missed = notRead(project, design, withIds);
  const stableCount = faces.filter(f => f.stable).length;
  return {
    ...head(ctx, scene), engine: MESH_ENGINE,
    part: named(project, part), ...(withIds.length ? { with: loaded.filter(id => id !== part).map(id => named(project, id)) } : {}),
    centreOfMass: {
      at: centre, volumeMm3: answer['volume'],
      from: method === 'volume' ? 'the volume centroid of the tessellations, every part at one uniform density' : 'the area centroid of the tessellated surfaces, every part at one uniform density (a solid\'s tessellated volume was not positive or disagreed with its B-rep volume)',
    },
    toleranceMm: tolerance, bandMm: band, settleMm: answer['settleMm'], minTipDeg,
    frame: 'face is the gizmo face rests.face takes (display Y-up), down its CAD direction toward the bench (Z up), ownDown the part\'s own axis that faces the bench',
    reading: `${name(part)}${loaded.length > 1 ? ` with ${loaded.length - 1} part${loaded.length === 2 ? '' : 's'}` : ''}: ${stableCount} of 6 faces stable${best ? `, best ${best.reading}` : ''}${printed && printBuildPlate?.stable ? `, print build-plate face ${printBuildPlate.face} is stable (own -z)` : ''}`,
    suggestedRest,
    ...(printBuildPlate ? { printBuildPlate } : {}),
    faces,
    ...(missed.length ? { notRead: missed, warning: 'some with parts have no geometry: the footprint and the centre of mass leave them out' } : {}),
  };
}

async function sectionRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const plane = isRecord(req['plane']) ? req['plane'] : req;
  if (plane['normal'] === undefined) throw new Refused([{ code: 'BAD_SHAPE', message: 'section needs plane.normal, also with around (around sets only where the plane cuts and the window)', alternatives: ['{"op":"section","dataset":"<dataset>","around":"<part>","plane":{"normal":"+x"},"radius":40}', '{"op":"section","dataset":"<dataset>","plane":{"normal":"+z","offset":12}}'] }]);
  const normal = directionOf(plane['normal'], undefined, 'plane.normal');
  const names = namesScene(model, sample, req);
  const around = req['around'] !== undefined ? partsNamed(project, model, sample, req['around'], 'around', names) : [];
  const scene = sceneOf(project, model, sample, req, around);
  const aroundBox = unionOf(around.map(id => boxOfSeat(scene, id)));
  let offset: number;
  if (plane['offset'] !== undefined) offset = Number(plane['offset']);
  else if (Array.isArray(plane['point'])) offset = dot(normal, plane['point'] as Vec3);
  else if (aroundBox) offset = dot(normal, scale(add(aroundBox.min, aroundBox.max), 0.5));
  else throw new Refused([{ code: 'BAD_SHAPE', message: 'section needs plane {normal, offset} or {normal, point}, or around: a part to cut through its middle' }]);
  if (!Number.isFinite(offset)) throw new Refused([{ code: 'BAD_SHAPE', message: 'plane.offset is mm along the normal' }]);
  const radius = req['radius'] === undefined ? 15 : Number(req['radius']);
  let u: Vec3, v: Vec3;
  if (Math.abs(normal[2]) < 0.9) {
    v = unit(sub([0, 0, 1], scale(normal, normal[2])));
    u = cross(v, normal);
  } else {
    u = unit(sub([1, 0, 0], scale(normal, normal[0])));
    v = cross(normal, u);
  }
  const centre = aroundBox ? scale(add(aroundBox.min, aroundBox.max), 0.5) : (Array.isArray(plane['point']) ? plane['point'] as Vec3 : scale(normal, offset));
  const origin = add(centre, scale(normal, offset - dot(normal, centre)));
  const window = aroundBox ? grow(aroundBox, radius) : null;
  let wanted = req['parts'] !== undefined ? partsNamed(project, model, sample, req['parts'], 'parts', namesScene(model,sample,req)) : [...scene.parts];
  wanted = wanted.filter(id => {
    const b = boxOfSeat(scene, id);
    if (!b) return false;
    const [lo, hi] = extentAlong(b, normal);
    return lo <= offset && offset <= hi && (!window || meets(window, b));
  });
  if (aroundBox) wanted.sort((x, y) => boxDistance(boxOfSeat(scene, x) as Box, aroundBox) - boxDistance(boxOfSeat(scene, y) as Box, aroundBox));
  const cut = wanted.slice(0, MAX_SECTION_PARTS);
  ctx.timings['scene'] = msSince(t0);
  const json: Json = { ...head(ctx, scene), engine: MESH_ENGINE, plane: { normal: dirText(roundVec(normal, 4)), offset: round(offset, 3) }, origin: roundVec(origin, 3), u: dirText(roundVec(u, 4)), v: dirText(roundVec(v, 4)) };
  if (!cut.length) return { ...json, reading: 'the plane cuts no part of the scene here', parts: [] };
  const design = await ensureParts(project, sample, cut, ctx.timings);
  const fr = framesOf(design);
  const loaded = cut.filter(id => design.loaded.has(id));
  const clip = window ? [dot(sub(window.min, origin), u), dot(sub(window.min, origin), v), dot(sub(window.max, origin), u), dot(sub(window.max, origin), v)] : null;
  const clipBox = clip ? [Math.min(clip[0] as number, clip[2] as number), Math.min(clip[1] as number, clip[3] as number), Math.max(clip[0] as number, clip[2] as number), Math.max(clip[1] as number, clip[3] as number)] : undefined;
  let answer: Json = {};
  for (const tol of [0.01, 0.05, 0.2]) {
    answer = await ask(project, sample, loaded, { section: true, parts: loaded, poses: posesOf(scene, design, fr, loaded), origin: fr.toSrcPoint(origin), normal: fr.toSrcDir(normal), u: fr.toSrcDir(u), simplify: tol, ...(clipBox ? { clip: clipBox } : {}) }, ctx.timings);
    const points = Object.values((answer['loops'] ?? {}) as Record<string, Json[]>).flat().reduce((n, l) => n + ((l['points'] as unknown[]).length), 0);
    if (points <= MAX_SECTION_POINTS) { json['simplifiedMm'] = tol; break; }
  }
  const parts = Object.entries((answer['loops'] ?? {}) as Record<string, Json[]>).map(([id, loops]) => ({ ...named(project, id), loops }));
  json['parts'] = parts;
  json['reading'] = `the plane ${dirText(roundVec(normal, 3))} at ${round(offset, 2)} mm cuts ${parts.map(p => `${p.part} (${p.loops.length} outline${p.loops.length === 1 ? '' : 's'})`).slice(0, 10).join(', ')}. Points are (u, v) mm from the origin`;
  if (wanted.length > cut.length) json['truncated'] = `${wanted.length - cut.length} more parts cross the plane: name around or parts to narrow it`;
  if (notRead(project, design, cut).length) json['notRead'] = notRead(project, design, cut);
  if (req['image'] === true || req['svg'] === true) {
    const drawn = drawSection(parts, clipBox ?? null);
    if (req['svg'] === true) json['svg'] = drawn.svg;
    if (req['image'] === true) json['image'] = { mimeType: 'image/png', data: drawn.png, legend: drawn.legend, scaleMmPerPixel: drawn.scale };
  }
  return json;
}

const PALETTE: [number, number, number][] = [[31, 119, 180], [214, 39, 40], [44, 160, 44], [255, 127, 14], [148, 103, 189], [140, 86, 75], [227, 119, 194], [23, 190, 207], [188, 189, 34], [127, 127, 127]];
function drawSection(parts: { part: unknown; occ: unknown; loops: Json[] }[], clip: number[] | null): { svg: string; png: string; legend: Json[]; scale: number } {
  const pts = parts.flatMap(p => p.loops.flatMap(l => l['points'] as number[][]));
  const lo = clip ? [clip[0] ?? 0, clip[1] ?? 0] : [Math.min(...pts.map(p => p[0] ?? 0)), Math.min(...pts.map(p => p[1] ?? 0))];
  const hi = clip ? [clip[2] ?? 1, clip[3] ?? 1] : [Math.max(...pts.map(p => p[0] ?? 0)), Math.max(...pts.map(p => p[1] ?? 0))];
  const W = 640, H = 640, pad = 16;
  const s = Math.min((W - 2 * pad) / Math.max((hi[0] ?? 1) - (lo[0] ?? 0), 1e-6), (H - 2 * pad) / Math.max((hi[1] ?? 1) - (lo[1] ?? 0), 1e-6));
  const px = (p: number[]): [number, number] => [pad + ((p[0] ?? 0) - (lo[0] ?? 0)) * s, H - pad - ((p[1] ?? 0) - (lo[1] ?? 0)) * s];
  const img = new Uint8Array(W * H * 3).fill(255);
  const plot = (x: number, y: number, c: [number, number, number]): void => {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return;
    const k = (yi * W + xi) * 3;
    img[k] = c[0]; img[k + 1] = c[1]; img[k + 2] = c[2];
  };
  const line = (a: [number, number], b: [number, number], c: [number, number, number]): void => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = 0; k <= n; k++) { const t = k / n; plot(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, c); }
  };
  const legend: Json[] = [];
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="white"/>`;
  parts.forEach((p, i) => {
    const c = PALETTE[i % PALETTE.length] as [number, number, number];
    legend.push({ part: p.part, occ: p.occ, color: `rgb(${c.join(',')})` });
    for (const l of p.loops) {
      const q = (l['points'] as number[][]).map(px);
      for (let k = 1; k < q.length; k++) line(q[k - 1] as [number, number], q[k] as [number, number], c);
      svg += `<polyline fill="none" stroke="rgb(${c.join(',')})" stroke-width="1.5" points="${q.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}"/>`;
    }
  });
  svg += '</svg>';
  return { svg, png: encodePng(img, W, H), legend, scale: round(1 / s, 4) };
}

function encodePng(rgb: Uint8Array, w: number, h: number): string {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1); }
  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

function facesRead(ctx: Ctx): Json {
  const { project, model, req, sample } = ctx;
  const kind = req['kind'] ?? 'hole';
  if (kind !== 'hole') throw new Refused([{ code: 'BAD_SHAPE', message: `kind ${JSON.stringify(kind)} is not a kind of face this read lists`, alternatives: ['kind: "hole" (round holes and the face groups of their walls)'] }]);
  const t0 = clock();
  const scene = sceneOf(project, model, sample, { ...req, at: undefined }, []);
  const part = onePart(project, partsNamed(project, model, sample, req['part'], 'part', null), 'part', sample);
  const occ = project.occ.get(part), seat = sample.seat(part);
  if (!occ || !seat) throw new Refused([{ code: 'UNKNOWN_PART', message: `${part} has no seat at ${sample.label}` }]);
  const library = faceLibrary(project);
  if (!library || !library.meshes(occ.geomId).length) throw new Refused([{ code: 'GEOMETRY_UNAVAILABLE', message: `no Builder mesh for ${occ.name} in ${project.dataset}'s library, so no face groups of it to read` }]);
  const holes = libraryHoles(library, occ.geomId);
  ctx.timings['holes'] = msSince(t0);
  const box = seat.box, near = (b: Box): boolean => [0, 1, 2].every(i => (b.min[i as 0] ?? 0) <= (box.max[i as 0] ?? 0) + 1 && (b.max[i as 0] ?? 0) >= (box.min[i as 0] ?? 0) - 1);
  const screws = [...sample.occIds].flatMap(id => {
    const o = project.occ.get(id), s = sample.seat(id);
    if (id === part || !o || !s?.fastener || s.fastener.threadedOnto || !near(s.box)) return [];
    const back = invertRigid(s.world);
    const body = libraryRevolved(library, o.geomId, unit(transformDir(back, s.fastener.axis)), s.fastener.head ? unit(transformDir(back, s.fastener.head)) : null);
    return body ? [{ id, name: o.name, body, world: s.world }] : [];
  });
  const limit = typeof req['limit'] === 'number' && req['limit'] > 0 ? Math.floor(req['limit']) : 60;
  const fits: Record<string, number> = {};
  const items = holes.map(h => {
    const world = { from: transformPoint(seat.world, h.from), to: transformPoint(seat.world, h.to), axis: unit(transformDir(seat.world, h.axis)), diameter: h.diameter };
    const met = screws.flatMap(s => {
      const inHole = screwInHole(world, s.body, s.world);
      if (!inHole) return [];
      const connection = connectionRole(project.connectionsOf.get(s.id) ?? [], s.id, part);
      const threads = connection ? connection.role === 'threaded-into' : inHole.tipBeyondMm !== null && inHole.tipBeyondMm <= 0 ? true : null;
      return [{
        part: s.name, occ: s.id, shaftDiameterMm: round(inHole.shaftDiameter, 2), offAxisMm: round(inHole.offAxisMm, 3),
        ...(inHole.tipBeyondMm !== null ? { tipBeyondMm: round(inHole.tipBeyondMm, 2) } : {}),
        ...(connection ? { connection: { role: connection.role, status: connection.status, threadsInto: connection.threadsInto.map(id => named(project, id)), clamps: connection.clamps.map(id => named(project, id)) } } : {}),
        threadsIntoPart: threads, fit: holeFit(h.diameter, inHole.shaftDiameter, threads),
      }];
    });
    const fit = met.length && met.every(m => m.fit === met[0]?.fit) ? met[0]?.fit ?? null : met.length ? 'mixed' : null;
    if (fit) fits[fit] = (fits[fit] ?? 0) + 1;
    const ends = h.ends.map(e => e.state);
    const shape = ends.every(e => e === 'open') ? 'through' : ends.every(e => e === 'closed') ? 'closed both ends' : 'blind';
    const centre = scale(add(h.from, h.to), 0.5);
    const screwText = met.map(m => `${m.part} (${m.shaftDiameterMm} mm shaft)${m.tipBeyondMm === undefined ? '' : m.tipBeyondMm <= 0 ? ` ends ${round(-m.tipBeyondMm, 2)} mm inside it` : ` comes out ${m.tipBeyondMm} mm past it`}${m.connection ? `, this part ${m.connection.role} in its screw stack${m.connection.threadsInto.length && m.connection.role !== 'threaded-into' ? ` (it threads into ${m.connection.threadsInto.map(t => t.part).join(', ')})` : ''}` : ''}`).join(', and ');
    return {
      groups: h.groups, mesh: h.mesh, diameter: round(h.diameter, 3), depthMm: round(h.length, 3), shape,
      inPart: { centre: roundVec(centre, 3), from: roundVec(h.from, 3), to: roundVec(h.to, 3), axis: dirText(roundVec(h.axis, 4)) },
      atSeat: { centre: roundVec(transformPoint(seat.world, centre), 3), axis: dirText(roundVec(world.axis, 4)) },
      ends: h.ends.map(e => ({ at: roundVec(e.at, 3), outward: dirText(roundVec(e.outward, 4)), state: e.state })),
      coverageDeg: round(h.coverageDeg, 1), residualMm: round(h.residualMm, 4),
      screws: met, fit,
      reading: `${round(h.diameter, 2)} mm ${shape} hole, ${round(h.length, 2)} mm deep along ${dirText(roundVec(h.axis, 3))} at ${JSON.stringify(roundVec(centre, 2))} in the part (groups ${h.groups.join(', ')})`
        + (met.length ? `: ${screwText}${fit ? `. ${fit === 'tap' ? 'Smaller than the screw that threads into it: a hole to tap' : fit === 'drill to clearance' ? 'Smaller than the screw that passes through it: a hole to drill to clearance' : fit === 'clearance' ? 'At least as large as its screw: a clearance hole as modelled' : 'Its screws differ'}` : ''}` : ': no screw on its axis here'),
    };
  });
  const shown = items.slice(0, limit);
  return {
    ...head(ctx, scene), engine: 'mesh (the Builder library meshes the face groups index, and the part facts)',
    part: named(project, part), geometry: occ.geomId,
    frame: 'inPart is the part\'s own frame, the frame of its mesh and face groups: a group names the same faces on every occurrence of this geometry. atSeat is the CAD root frame at this configuration\'s seat.',
    groups: (library.groups.get(occ.geomId) ?? []).length,
    holes: { count: items.length, items: shown, ...(items.length > limit ? { truncated: true } : {}) },
    reading: `${occ.name}: ${items.length} round hole${items.length === 1 ? '' : 's'} among its ${(library.groups.get(occ.geomId) ?? []).length} face groups${Object.keys(fits).length ? `, by their screws here ${Object.entries(fits).map(([k, n]) => `${n} ${k}`).join(', ')}` : ''}, ${items.filter(i => !i.screws.length).length} with no screw on its axis at ${sample.label}.`,
  };
}

export async function geometryRead(project: Project, model: () => GraphModel, req: Json, timings: Record<string, number>): Promise<Json> {
  const op = String(req['op'] ?? '');
  const { sample, note } = sampleOf(project, req['config']);
  const ctx: Ctx = { project, model, req, timings, sample, ...(note ? { sampleNote: note } : {}) };
  try {
    switch (op) {
      case 'distance': return await distanceRead(ctx);
      case 'neighbours': return await neighboursRead(ctx);
      case 'obstruction': return await obstructionRead(ctx);
      case 'features': return await featuresRead(ctx);
      case 'section': return await sectionRead(ctx);
      case 'free-directions': return await freeDirectionsRead(ctx);
      case 'brep': return await brepRead(ctx);
      case 'rest-faces': return await restFacesRead(ctx);
      case 'faces': return facesRead(ctx);
      default: throw new Refused([{ code: 'UNKNOWN_OP', message: `unknown read ${op}`, alternatives: [...READ_OPS] }]);
    }
  } catch (error) {
    if (error instanceof ReadsWorkerGone) throw new Refused([{ code: 'READS_WORKER_GONE', message: error.message, alternatives: ['ask the read again: a new worker is started above the memory the reads need', 'free memory first if the machine is under pressure'] }]);
    if (error instanceof GeometryUnavailable) throw new Refused([{ code: 'GEOMETRY_UNAVAILABLE', message: error.message }]);
    throw error;
  }
}

export const testingReads = { worker, designs, sampleOf, sceneOf, legsOf, drawSection, rankRestFaces, suggestRest, posesOf };
