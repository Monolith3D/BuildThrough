import fs from 'node:fs';
import path from 'node:path';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { encodePng } from '../frames/raster_image.ts';
import type { Mat } from '../numeric.ts';
import { type GeometryReadQuery, GeometryUnavailable, ReadsWorkerGone, buildSources, geometryEngine, knownCatalog, remainingMs } from './engine.ts';
import { connectionRole, faceLibrary, holeFit, libraryHoles, libraryRevolved, screwInHole } from './faces.ts';
import { REST_CONTACT_MM, REST_TIP_DEG, isPrintedPart, printPlateFaceOf, restOutward } from './ground.ts';
import { type Problem, REST_FACES, Refused, normalizeSelector } from './model.ts';
import { displacedOf, presentOf, type Operation } from './operations.ts';
import { type Project, type Sample, type Seat, familyLabel, modelsAt, pickSamples, sampleHasOccurrence, withNarrationParticipants } from './project.ts';
import { type GraphModel, type SampleModel, closeNames, dirText, directionsWithHead, partsText, relativeDirection, resolveSelector, selectorText } from './resolve.ts';
import { type RequestedPart, placementsFrame, seatOffset, sourceOf, sourcePartsRequest, sourcePosesFor } from './solidcraft.ts';
import { errMsg, into, isRecord, occName as nameOf, pushTo, realOf, sha256 } from './util.ts';
import { type Box, type Vec3, add, asVec3, boxCorners, boxDistance, boxOf, boxesOverlap, cross, dot, extentAlong, growBoxBy, invertRigid, len, mul, parseDirection, projectionsOverlap, round, roundVec, scale, shiftBox, sub, transformDir, transformPoint, unit } from './vec.ts';
import { checkFromSeat, declaredFlex } from './geometry.ts';
import { type FrameRotation, sameTransform, standingBox } from './working.ts';
export { closeReads, killReads } from './engine.ts';
export { ReadsWorker, ReadsWorkerGone, placementsFrame, seatOffset } from './solidcraft.ts';

type Json = Record<string, unknown>;
export const READ_OPS = new Set(['distance', 'neighbours', 'obstruction', 'features', 'section', 'free-directions', 'brep', 'rest-faces', 'faces']);

const TOUCH_MM = 0.02;
const MAX_REACH_MM = 400;
const MAX_PAIRS = 24;
const MAX_SECTION_PARTS = 40;
const MAX_SECTION_POINTS = 6000;
const MESH_ENGINE = 'mesh';
const clock = (): number => performance.now();
const msSince = (t0: number): number => Math.round((clock() - t0) * 10) / 10;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const occName = (project: Project, id: string): string => nameOf(project, realOf(id));
const named = (project: Project, id: string): { part: string; occ: string } => ({ part: occName(project, id), occ: id });
const whoText = (project: Project, movers: readonly string[]): string => movers.length === 1 ? occName(project, movers[0] ?? '') : `${movers.length} parts`;
const limitOf = (req: Json): number => typeof req['limit'] === 'number' && req['limit'] > 0 ? Math.floor(req['limit']) : 60;
function refuse(code: string, message: string, alternatives?: string[]): never {
  throw new Refused([{ code, message, ...(alternatives ? { alternatives } : {}) }]);
}
const boundedNum = (raw: unknown, fallback: number, min: number, max: number, msg: string, exclMin = false, exclMax = false): number => {
  const n = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(n) || (exclMin ? n <= min : n < min) || (exclMax ? n >= max : n > max)) refuse('BAD_SHAPE', msg);
  return n;
};
const worker = () => geometryEngine().reads;

interface Frame {
  rotation: number[][];
  translation: Vec3;
  residualMm: number;
  from: string
}
interface Design {
  key: string;
  generation: number;
  loaded: Set<string>;
  missing: Map<string, string>;
  placed: Map<string, number[]>;
  boxes: Map<string, number[]>;
  offSeat: Set<string>;
  frame: Frame | null
}
const designs = new Map<string, Design>();

function designOf(project: Project, sample: Sample, sources: ReturnType<typeof buildSources>): Design {
  const { files, source, inputs = [] } = sources;
  const sourceKey = JSON.stringify([...source]) + [...files, ...inputs].map(f => {
    const st = fs.statSync(f, { throwIfNoEntry: false });
    return st ? `${f}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : `${f}:missing`;
  }).join('|');
  const key = `${project.dataset}|${sample.key}|${sha256(sourceKey).slice(0, 16)}`;
  const generation = worker().generation;
  return into(designs, `${generation}|${key}`, () => ({ key, generation, loaded: new Set(), missing: new Map(), placed: new Map(), boxes: new Map(), offSeat: new Set(), frame: null }));
}

function fitFrame(project: Project, sample: Sample, design: Design): Frame | null {
  const catalog = knownCatalog(project, sample);
  if (catalog?.frame) return { rotation: catalog.frame.rotation.map(r => [...r]), translation: [...catalog.frame.translation] as Vec3, residualMm: catalog.frame.residualMm, from: 'the solid catalog' };
  const fit = placementsFrame(design.placed, design.boxes, id => sample.seat(id));
  if (!fit) return null;
  return { rotation: [0, 1, 2].map(i => [0, 1, 2].map(j => fit.frame[i]?.[j] ?? 0)), translation: [fit.frame[0]?.[3] ?? 0, fit.frame[1]?.[3] ?? 0, fit.frame[2]?.[3] ?? 0], residualMm: 0, from: `the placements of ${plural(fit.agree, 'loaded part')}` };
}

type Reading = Pick<Ctx, 'project' | 'sample' | 'timings' | 'until'>;
async function ensureParts({ project, sample, timings, until }: Reading, ids: Iterable<string>): Promise<Design> {
  remainingMs(until);
  const wanted = [...ids];
  const sources = buildSources(project, sample, wanted);
  const design = designOf(project, sample, sources);
  const { source } = sources;
  const anchor = [...sample.occIds].sort().find(id => source.has(id));
  const need = [...new Set([...(anchor ? [anchor] : []), ...wanted])].filter(id => !design.loaded.has(id) && !design.missing.has(id));
  if (!need.length) return design;
  const t0 = clock(), byFile = new Map<string, RequestedPart[]>();
  for (const id of need) {
    const s = sourceOf(source, id);
    if (!s) design.missing.set(id, 'no CAD source entry for it (cad_sources.json or fusion_identity.json)');
    else pushTo(byFile, s.file, { id, ...s });
  }
  for (const [file, parts] of byFile) {
    const answer = await worker().request({ load: true, key: design.key, source: file, ...sourcePartsRequest(parts) }, remainingMs(until, 600000));
    if (answer['ok'] !== true) throw new GeometryUnavailable(`reading ${path.basename(file)} failed: ${String(answer['error'] ?? 'no answer')}`);
    if (design.generation !== worker().generation) {
      design.generation = worker().generation;
      design.loaded.clear();
      designs.set(`${design.generation}|${design.key}`, design);
    }
    for (const id of (answer['loaded'] as string[] | undefined) ?? []) design.loaded.add(id);
    for (const [id, flat] of Object.entries((answer['placed'] ?? {}) as Record<string, number[]>)) design.placed.set(id, flat);
    for (const [id, box] of Object.entries((answer['boxes'] ?? {}) as Record<string, number[]>)) design.boxes.set(id, box);
    for (const [id, why] of Object.entries((answer['why'] ?? {}) as Record<string, string>)) design.missing.set(id, why);
    for (const id of (answer['missing'] as string[] | undefined) ?? []) if (!design.missing.has(id)) design.missing.set(id, 'not in its CAD source');
  }
  design.frame = fitFrame(project, sample, design);
  if (design.frame) {
    const F: Mat = [[...(design.frame.rotation[0] ?? []), design.frame.translation[0]], [...(design.frame.rotation[1] ?? []), design.frame.translation[1]], [...(design.frame.rotation[2] ?? []), design.frame.translation[2]], [0, 0, 0, 1]];
    for (const [id, flat] of design.placed) {
      const seat = sample.seat(id);
      if (!seat || (!design.loaded.has(id) && !design.offSeat.has(id))) continue;
      const off = seatOffset(F, flat, design.boxes.get(id), seat);
      if (off === null) {
        if (design.offSeat.delete(id)) {
          design.missing.delete(id);
          design.loaded.add(id);
        }
      }
      else {
        design.loaded.delete(id);
        design.offSeat.add(id);
        design.missing.set(id, `its CAD source places it ${off.toFixed(2)} off its Builder seat`);
      }
    }
  }
  timings['load'] = (timings['load'] ?? 0) + msSince(t0);
  return design;
}

async function ask(reading: Reading, ids: string[], body: GeometryReadQuery, timeoutMs = 120000): Promise<Json> {
  const { timings, until } = reading;
  for (let attempt = 0; ; attempt++) {
    const design = await ensureParts(reading, ids), t0 = clock();
    const answer = await worker().request({ ...body, key: design.key }, remainingMs(until, timeoutMs));
    timings['worker'] = (timings['worker'] ?? 0) + msSince(t0);
    if (answer['ok'] === true) return answer;
    if (answer['reload'] === true && attempt === 0) {
      design.loaded.clear();
      continue;
    }
    throw new GeometryUnavailable(`a geometry read failed: ${String(answer['error'] ?? 'no answer')}`);
  }
}

interface Frames {
  toSrcPoint(p: Vec3): Vec3;
  toSrcDir(d: Vec3): Vec3;
  point(q: unknown): Vec3;
  dir(q: unknown): Vec3
}
function framesOf(design: Design): Frames {
  const f = design.frame;
  if (!f) throw new GeometryUnavailable('the frame between the CAD source and the Builder world could not be fitted for this configuration');
  const R = f.rotation, t = f.translation;
  const rt = (v: Vec3): Vec3 => [0, 1, 2].map(j => (R[0]?.[j] ?? 0) * v[0] + (R[1]?.[j] ?? 0) * v[1] + (R[2]?.[j] ?? 0) * v[2]) as Vec3;
  const r = (v: Vec3): Vec3 => [0, 1, 2].map(i => (R[i]?.[0] ?? 0) * v[0] + (R[i]?.[1] ?? 0) * v[1] + (R[i]?.[2] ?? 0) * v[2]) as Vec3;
  const vec = (q: unknown): Vec3 => (Array.isArray(q) ? [Number(q[0] ?? 0), Number(q[1] ?? 0), Number(q[2] ?? 0)] : [0, 0, 0]);
  return { toSrcPoint: p => rt(sub(p, t)), toSrcDir: rt, point: q => add(r(vec(q)), t), dir: q => r(vec(q)) };
}

function sampleOf(project: Project, wanted: unknown): { sample: Sample; note?: string } {
  let list: Sample[];
  try { list = pickSamples(project, wanted ?? project.samples[0]?.key); } catch (error) {
    refuse('UNKNOWN_CONFIG', errMsg(error), project.samples.slice(0, 8).map(s => `config: "${s.label}"`));
  }
  const first = list[0];
  if (!first) refuse('UNKNOWN_CONFIG', 'a read needs one configuration', project.samples.slice(0, 8).map(s => `config: "${s.label}"`));
  if (list.length === 1) return { sample: first };
  return { sample: first, note: `${list.length} configurations match, read at ${first.label}` };
}

interface Scene {
  sample: Sample;
  parts: Set<string>;
  offsets: Map<string, Vec3>;
  rotations: Map<string, FrameRotation>;
  op: Operation | null;
  base: string | null;
  json: Json
}

function atOf(req: Json): { join: string; instance?: string; moment?: string } | null {
  const at = req['at'];
  if (at === undefined || at === null) return null;
  if (typeof at === 'string') return { join: at };
  if (isRecord(at) && typeof at['join'] === 'string') return { join: at['join'], ...(at['instance'] !== undefined ? { instance: String(at['instance']) } : {}), ...(typeof at['moment'] === 'string' ? { moment: at['moment'] } : {}) };
  refuse('BAD_SHAPE', 'at is a join id, or {join, instance?, moment?: "arrival" | "before" | "after"}');
}

function sceneOf(project: Project, model: () => GraphModel, sample: Sample, req: Json, subject: string[]): Scene {
  const at = atOf(req);
  if (!at) return { sample, parts: new Set(withNarrationParticipants(sample, subject).occIds), offsets: new Map(), rotations: new Map(), op: null, base: null, json: { at: 'the whole configuration, every part at its seat', parts: sample.occIds.size } };
  const gm = model();
  const [sm] = modelsAt(gm.samples, [sample]);
  const node = sm?.nodes.get(at.join);
  if (!sm || !node) refuse('UNKNOWN_JOIN', `no join ${at.join}`, gm.walk.slice(-8));
  if (!node.exists) refuse('UNKNOWN_JOIN', `${at.join} has no parts at ${sample.label}`, ['another configuration', 'omit at for the whole configuration']);
  const ops = sm.operations.get(at.join) ?? [];
  const holds = (instId: string, id: string): boolean => (sm.present.get(`${at.join}|${instId}`)?.has(id) ?? false) || ops.some(o => o.instance === instId && o.movers.includes(id));
  const inst = at.instance !== undefined ? node.instances.find(i => i.id === at.instance || String(i.index) === at.instance)
    : node.instances.find(i => subject.length > 0 && subject.every(id => holds(i.id, id))) ?? node.instances.find(i => subject.length > 0 && holds(i.id, subject[0] ?? '')) ?? node.instances[0];
  if (!inst) refuse('UNKNOWN_JOIN', `${at.join} has no instance ${at.instance ?? ''}`, node.instances.map(i => `instance: "${i.id}"`));
  const mine = ops.filter(o => o.instance === inst.id);
  const moving = subject.length ? mine.find(o => subject.every(id => o.movers.includes(id))) ?? null : null;
  const moment = at.moment ?? (moving ? 'arrival' : 'after');
  const parts = new Set<string>();
  const offsets = new Map<string, Vec3>();
  const rotations = new Map<string, FrameRotation>();
  let op: Operation | null = null;
  if (moment === 'arrival') {
    if (!moving) refuse('NOT_MOVED_HERE', `${subject.map(id => occName(project, id)).join(', ')} does not arrive in ${at.join}${node.instances.length > 1 ? ` (${inst.id})` : ''}`, ['moment: "after" or "before"', ...mine.slice(0, 4).map(o => `a part it moves: ${o.movers.slice(0, 2).map(id => occName(project, id)).join(', ')}`)]);
    op = moving;
    for (const id of [...moving.present, ...moving.movers]) parts.add(id);
    for (const [id, off] of displacedOf(moving)) offsets.set(id, off);
    for (const [id, rot] of moving.rotations ?? []) rotations.set(id, rot);
  } else if (moment === 'before' || moment === 'after') {
    for (const id of sm.present.get(`${at.join}|${inst.id}`) ?? []) parts.add(id);
    if (moment === 'after') for (const a of inst.arrivals) for (const id of a.occ) parts.add(id);
    for (const [id, off] of mine[0] ? displacedOf(mine[0]) : []) if (parts.has(id)) offsets.set(id, off);
    for (const [id, rot] of (moment === 'before' ? sm.rotationsBefore?.get(at.join) : sm.rotationsAfter?.get(at.join)) ?? []) if (parts.has(id)) rotations.set(id, rot);
  } else refuse('BAD_SHAPE', `moment is "arrival", "before" or "after", not ${moment}`);
  const frame = sm.frames.get(inst.id);
  return {
    sample, parts, offsets, rotations, op, base: inst.origin[0] ?? null,
    json: {
      at: at.join, instance: inst.id, moment, parts: parts.size,
      ...(frame?.kind === 'bench' ? { builtOnBench: roundVec(frame.offset, 1), note: 'built on the bench: positions are given where the parts sit in the CAD, the bench spot moves all of them alike' } : {}),
      ...(offsets.size ? { displaced: [...offsets].slice(0, 12).map(([id, off]) => ({ ...named(project, id), offset: roundVec(off, 2) })) } : {}),
    },
  };
}

function namesScene(model: () => GraphModel, sample: Sample, req: Json): Set<string> | null {
  const at = atOf(req);
  if (!at) return null;
  const gm = model();
  const [sm] = modelsAt(gm.samples, [sample]);
  const node = sm?.nodes.get(at.join);
  if (!sm || !node) refuse('UNKNOWN_JOIN', `no join ${at.join}`, gm.walk.slice(-8));
  return new Set(node.instances.flatMap(inst => [...(sm.present.get(`${at.join}|${inst.id}`) ?? []), ...inst.arrivals.flatMap(a => a.occ)]));
}

function partsNamed(project: Project, model: () => GraphModel, sample: Sample, value: unknown, where: string, scene: Set<string> | null): string[] {
  if (value === undefined || value === null) refuse('BAD_SHAPE', `${where} names a part: a CAD name (glob), an occurrence id, or a selector {name, in?, parent?, occ?}`);
  const out: string[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    let ids: string[];
    if (typeof item === 'string' && project.occ.has(scene ? realOf(item) : item)) ids = sampleHasOccurrence(sample, realOf(item)) ? [item] : [];
    else {
      const problems: Problem[] = [], sel = normalizeSelector(item, where, problems);
      if (!sel || problems.length) throw new Refused(problems.length ? problems : [{ code: 'BAD_SHAPE', message: `${where} is not a part selector` }]);
      ids = resolveSelector(project, model().graph, sample, sel);
      if (!ids.length) refuse('UNKNOWN_PART', `${where}: ${selectorText(sel)} names no part at ${sample.label}`, closeNames(project, sel));
    }
    if (!ids.length) refuse('UNKNOWN_PART', `${where}: ${String(item)} is not a part of ${sample.label}`);
    const here = scene ? ids.flatMap(id => scene.has(id) ? [id] : [...scene].filter(own => own !== id && realOf(own) === id)) : ids;
    if (!here.length) refuse('NOT_PRESENT', `${where}: ${[...new Set(ids.map(id => occName(project, id)))].join(', ')} is not present in the scene of this read`, ['omit at to read the whole configuration', 'at the join that installs it, or a later one', 'moment: "after" to include what the join itself brings']);
    for (const id of here) if (!out.includes(id)) out.push(id);
  }
  return out;
}

const onePart = (project: Project, ids: string[], where: string, sample: Sample): string => ids.length === 1 ? ids[0] as string
  : refuse('AMBIGUOUS_PART', `${where} names ${ids.length} parts here: name one (its occurrence id), or use parts: [...] to move them as one`, ids.slice(0, 8).map(id => `"${id}" (${occName(project, id)} at ${JSON.stringify(roundVec(sample.seat(id)?.center ?? [0, 0, 0], 1))})`));

const declaredPair = (project: Project, a: string, b: string): string | null => {
  const flex = declaredFlex(project, realOf(a), realOf(b));
  return flex && `${occName(project, flex.part)} is declared a ${flex.fact.kind} into ${flex.into}`;
};

function directionOf(value: unknown, seat: Seat | undefined, where: string, base?: Seat, rot?: FrameRotation, baseRot?: FrameRotation): Vec3 {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('base:')) return relativeDirection(trimmed, { base, baseRot }) ?? refuse('BAD_DIRECTION', `${where}: ${value} needs a join (at) whose base part it is read in, and an axis after base:`, ['at: "<join id>"', '"+x".."-z" or [x, y, z] in the CAD frame']);
    const m = /^(-?)(head|axis)$/.exec(trimmed);
    if (m) return relativeDirection(trimmed, { seat, rot, inferredHead: true }) ?? refuse('BAD_DIRECTION', `${where}: ${value} needs a fastener with ${m[2] === 'head' ? 'a head side' : 'an axis'} in its facts`, ['"+x".."-z" or [x, y, z]']);
  }
  return parseDirection(value) ?? refuse('BAD_DIRECTION', `${where}: ${JSON.stringify(value)} is not a direction`, ['"+x".."-z"', '[x, y, z]', '"head", "-head", "axis", "-axis" for a fastener', '"base:+z" at a join']);
}

const boxOfSeat = (scene: Scene, id: string): Box | null => {
  const seat = scene.sample.seat(id);
  return seat ? standingBox(seat.box, scene.rotations.get(id), scene.offsets.get(id)) : null;
};
const unionOf = (boxes: (Box | null)[]): Box | null => {
  const list = boxes.filter((b): b is Box => !!b);
  return list.length ? boxOf(list) : null;
};

function faceOf(fr: Frames, raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const kind = String(raw['kind'] ?? 'other'), out: Json = { kind };
  if (kind === 'plane') {
    const n = unit(fr.dir(raw['normal']));
    Object.assign(out, { normal: dirText(roundVec(n, 4)), text: `plane facing ${dirText(roundVec(n, 3))}` });
  }
  else if (kind === 'cylinder' || kind === 'cone') {
    const axis = unit(fr.dir(raw['axis']));
    const bore = raw['bore'] === true;
    const d = round(2 * Number(raw['radius'] ?? 0), 3);
    Object.assign(out, { axis: dirText(roundVec(axis, 4)), through: roundVec(fr.point(raw['origin']), 2), bore },
      kind === 'cylinder' ? { diameter: d, text: `${bore ? 'bore' : 'shaft'} of ${d} mm about ${dirText(roundVec(axis, 3))}` }
        : { semiAngleDeg: raw['semiAngleDeg'], text: `${bore ? 'conical bore (countersink or chamfer)' : 'cone'} about ${dirText(roundVec(axis, 3))}, ${String(raw['semiAngleDeg'])} degrees` });
  } else if (kind === 'sphere' || kind === 'torus') Object.assign(out, { center: roundVec(fr.point(raw['center']), 2), radius: raw['radius'], text: `${kind === 'torus' ? 'round (torus)' : 'sphere'} of ${String(raw['radius'])} mm` });
  else out['text'] = kind === 'freeform' ? 'freeform surface' : `${kind} surface`;
  return out;
}

function sweptBox(start: Box, legs: Vec3[]): Box {
  let cur = start;
  let out = start;
  for (const w of legs) {
    cur = shiftBox(cur, w);
    out = unionOf([out, cur]) as Box;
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
    if (hi > moverLo + 1e-6) {
      any = true;
      travel = Math.max(travel, hi - moverLo);
    }
  }
  return { reach: Math.min(MAX_REACH_MM, travel + 1), clearByBoxes: !any };
}

function legsOf(req: Json, seat: Seat | undefined, scene: Scene, movers: string[]): { legs: Vec3[]; text: string; defaulted: boolean } {
  const base = scene.base ? scene.sample.seat(scene.base) : undefined;
  const moverRot = scene.rotations.get(movers[0] ?? '');
  const baseRot = scene.base ? scene.rotations.get(scene.base) : undefined;
  const pointOf = (raw: unknown, prev: Vec3, where: string): Vec3 => {
    const vec = asVec3(raw);
    if (vec) return vec;
    if (!Array.isArray(raw)) refuse('BAD_SHAPE', `${where} is [x, y, z] (an offset from the seat) or moves [{dir, distance}] from the seat`);
    return raw.reduce<Vec3>((p, m, k) => {
      if (!isRecord(m)) refuse('BAD_SHAPE', `${where}[${k}] is {dir, distance}`);
      const dist = Number(m['distance']);
      if (!Number.isFinite(dist)) refuse('BAD_SHAPE', `${where}[${k}].distance is mm`);
      return add(p, scale(directionOf(m['dir'], seat, `${where}[${k}].dir`, base, moverRot, baseRot), dist));
    }, prev);
  };
  for (const field of ['path', 'via'] as const) if (Array.isArray(req[field])) {
    const raw = req[field] as unknown[];
    const points = raw.map((r, k) => pointOf(r, [0, 0, 0], `${field}[${k}]`));
    const ordered = field === 'via' ? points.reverse() : points;
    return { legs: ordered.map((p, k) => sub(p, k ? ordered[k - 1] as Vec3 : [0, 0, 0])).filter(w => len(w) > 1e-9), text: field === 'via' ? `the via path read from the seat outward (${raw.length} waypoints)` : `the path out through ${plural(points.length, 'waypoint')}`, defaulted: false };
  }
  const d = directionOf(req['dir'], seat, 'dir', base, moverRot, baseRot);
  const rawDist = req['distance'] === undefined ? NaN : Number(req['distance']);
  const defaulted = !Number.isFinite(rawDist);
  const distance = boundedNum(defaulted ? (reachAlong(scene, movers, d).reach || 1) : rawDist, 1, 0, 2000, 'distance is mm, more than 0 and at most 2000', true);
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

interface Ctx {
  project: Project;
  model: () => GraphModel;
  req: Json;
  timings: Record<string, number>;
  sample: Sample;
  sampleNote?: string;
  until?: number
}
const head = (ctx: Ctx, scene: Scene): Json => ({ sample: ctx.sample.label, family: familyLabel(ctx.sample.family), ...(ctx.sampleNote ? { configNote: ctx.sampleNote } : {}), scene: scene.json });
const namedMany = (ctx: Ctx, field: string, scene: Set<string> | null): string[] => partsNamed(ctx.project, ctx.model, ctx.sample, ctx.req[field], field, scene);
const namedOne = (ctx: Ctx, field: string, scene: Set<string> | null): string => onePart(ctx.project, namedMany(ctx, field, scene), field, ctx.sample);
const moversOf = (ctx: Ctx, names: Set<string> | null): string[] => ctx.req['parts'] !== undefined ? namedMany(ctx, 'parts', names) : [namedOne(ctx, 'part', names)];
const sceneNoAt = (ctx: Ctx): Scene => sceneOf(ctx.project, ctx.model, ctx.sample, { ...ctx.req, at: undefined }, []);
const fastenerInfo = (seat: Seat | undefined): Json => seat?.fastener ? { fastener: { axis: dirText(roundVec(seat.fastener.axis, 4)), head: seat.fastener.head ? dirText(roundVec(seat.fastener.head, 4)) : null, ...(seat.fastener.inferredHead ? { inferredHead: dirText(roundVec(seat.fastener.inferredHead, 4)), headFrom: seat.fastener.headFrom } : {}) } } : {};
function srcRegion(fr: Frames, box: Box | null, pad = 0): number[] | undefined {
  if (!box) return undefined;
  const corners = boxCorners(box).map(c => fr.toSrcPoint(c));
  return [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0)) - pad).concat([0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0)) + pad));
}
const posesOf = (scene: Scene, design: Design, _fr: Frames, ids: Iterable<string>): Record<string, number[]> => {
  if (!design.frame) return {};
  const entries: [string, { world?: Mat; offset?: Vec3 }][] = [];
  for (const id of ids) {
    const off = scene.offsets.get(id);
    const rot = scene.rotations.get(id);
    const turned = !!rot && !sameTransform(rot, undefined);
    if (turned || (!!off && len(off) > 1e-9)) entries.push([id, { ...(turned ? { world: rot.matrix } : {}), ...(off ? { offset: off } : {}) }]);
  }
  return sourcePosesFor(design.frame.rotation, design.frame.translation, entries);
};
const notRead = (project: Project, design: Design, ids: Iterable<string>): Json[] => [...ids].flatMap(id => design.missing.has(id) ? [{ ...named(project, id), why: design.missing.get(id) }] : []);
const unreadField = (project: Project, design: Design, ids: Iterable<string>, warning?: string): Json => {
  const list = notRead(project, design, ids);
  return list.length ? { notRead: list, ...(warning ? { warning } : {}) } : {};
};
const needLoaded = (project: Project, design: Design, ids: string[]): void => {
  const lost = ids.filter(id => !design.loaded.has(id));
  if (lost.length) throw new GeometryUnavailable(`no geometry for ${lost.slice(0, 3).map(id => `${occName(project, id)} (${design.missing.get(id) ?? 'not loaded'})`).join(', ')}`);
};
async function loadFor(ctx: Ctx, required: string[], optional: string[] = []): Promise<{ design: Design; fr: Frames; loaded: string[] }> {
  const design = await ensureParts(ctx, [...required, ...optional]);
  if (required.length) needLoaded(ctx.project, design, required);
  return { design, fr: framesOf(design), loaded: optional.filter(id => design.loaded.has(id)) };
}

async function distanceRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const namedA = namedMany(ctx, 'a', names);
  const namedB = namedMany(ctx, 'b', names);
  const scene = sceneOf(project, model, sample, req, [...namedA, ...namedB]);
  const a = namedA.filter(id => scene.parts.has(id));
  const b = namedB.filter(id => scene.parts.has(id));
  if (!a.length || !b.length) refuse('NOT_PRESENT', `${!a.length ? 'a' : 'b'} is not present in ${String(scene.json['instance'] ?? 'the scene')} with the other part`, ['name parts of one instance (their occurrence ids)', 'omit at to read the whole configuration']);
  ctx.timings['scene'] = msSince(t0);
  const pairs: [string, string][] = a.flatMap(x => b.filter(y => x !== y).map(y => [x, y] as [string, string]));
  if (!pairs.length) refuse('BAD_SHAPE', 'a and b name the same part');
  pairs.sort((p, q) => boxDistance(boxOfSeat(scene, p[0]) as Box, boxOfSeat(scene, p[1]) as Box) - boxDistance(boxOfSeat(scene, q[0]) as Box, boxOfSeat(scene, q[1]) as Box));
  const asked = pairs.slice(0, MAX_PAIRS);
  const ids = [...new Set(asked.flat())];
  const design = await ensureParts(ctx, ids);
  const fr = framesOf(design);
  const ok = asked.filter(([x, y]) => design.loaded.has(x) && design.loaded.has(y));
  if (!ok.length) needLoaded(project, design, ids);
  const answer = await ask(ctx, ids, { distance: true, pairs: ok, poses: posesOf(scene, design, fr, ids), exact: req['exact'] === true }, 300000);
  const rows = (answer['pairs'] as Json[]).map((r, k) => {
    const [x, y] = ok[k] as [string, string];
    const d = Number(r['d'] ?? NaN);
    const lb = Number(r['lb'] ?? 0);
    const ub = Number(r['ub'] ?? NaN);
    const exact = isRecord(r['exact']) ? r['exact'] : null;
    return {
      a: named(project, x), b: named(project, y), distanceMm: round(d, 4), boundsMm: [round(lb, 4), round(ub, 4)],
      touching: ub <= TOUCH_MM || r['overlap'] === true, overlap: r['overlap'] === true,
      closest: { a: roundVec(fr.point(r['a']), 3), b: roundVec(fr.point(r['b']), 3) }, faces: { a: faceOf(fr, r['faceA']), b: faceOf(fr, r['faceB']) },
      ...(exact ? { exact: { engine: 'occt', distanceMm: round(Number(exact['d']), 6), closest: { a: roundVec(fr.point(exact['a']), 4), b: roundVec(fr.point(exact['b']), 4) }, faces: { a: faceOf(fr, exact['faceA']), b: faceOf(fr, exact['faceB']) } } } : {}),
    };
  }).sort((p, q) => p.distanceMm - q.distanceMm), first = rows[0] as Json;
  return {
    ...head(ctx, scene), engine: req['exact'] === true ? 'mesh+occt' : MESH_ENGINE,
    reading: `${String((first['a'] as Json)['part'])} and ${String((first['b'] as Json)['part'])} ${String(first['distanceMm'])} mm${first['touching'] ? ' touching' : ''}${first['overlap'] ? ' overlapping' : ''}`,
    ...first, ...(rows.length > 1 ? { pairs: rows, pairsMeasured: rows.length, pairsNamed: pairs.length } : {}), ...unreadField(project, design, ids),
  };
}

async function neighboursRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx, t0 = clock();
  const part = namedOne(ctx, 'part', namesScene(model, sample, req));
  const scene = sceneOf(project, model, sample, req, [part]);
  const within = boundedNum(req['within'], 5, 0, 200, 'within is mm, 0 to 200');
  const pbox = boxOfSeat(scene, part) as Box, seat = sample.seat(part);
  ctx.timings['scene'] = msSince(t0);
  if (req['dir'] !== undefined) {
    const d = directionOf(req['dir'], seat, 'dir', scene.base ? sample.seat(scene.base) : undefined, scene.rotations.get(part), scene.base ? scene.rotations.get(scene.base) : undefined);
    const legs = [scale(d, within)], swept = growBoxBy(sweptBox(pbox, legs), 0.05);
    const others = [...scene.parts].filter(id => id !== part && boxesOverlap(swept, boxOfSeat(scene, id) as Box));
    const { design, fr, loaded } = await loadFor(ctx, [part], others);
    const answer = loaded.length ? await ask(ctx, [part, ...loaded], { cast: true, movers: [part], others: loaded, legs: legs.map(v => fr.toSrcDir(v)), poses: posesOf(scene, design, fr, [part, ...loaded]), touch: TOUCH_MM, all: true, seatedFit: req['seatedFit'] !== false }) : { hits: {}, seat: {} };
    const hits = Object.entries((answer['hits'] ?? {}) as Record<string, Json>).map(([id, h]) => ({ ...named(project, id), atMm: round(Number(h['travel']), 3), face: faceOf(fr, h['face']), point: h['point'] ? roundVec(fr.point(h['point']), 3) : null })).sort((x, y) => x.atMm - y.atMm);
    const touching = Object.entries((answer['seat'] ?? {}) as Record<string, Json>).map(([id, s]) => ({ ...named(project, id), overlap: s['overlap'] === true }));
    return {
      ...head(ctx, scene), engine: MESH_ENGINE, part: named(project, part), along: dirText(roundVec(d, 4)), withinMm: within,
      reading: hits.length ? `moving ${dirText(roundVec(d, 3))}, ${occName(project, part)} meets ${hits.map(h => `${h.part} at ${h.atMm} mm`).slice(0, 6).join(', ')}` : `moving ${dirText(roundVec(d, 3))}, ${occName(project, part)} meets nothing within ${within} mm`,
      neighbours: hits, touchingAtStart: touching, ...unreadField(project, design, others),
    };
  }
  const others = [...scene.parts].filter(id => id !== part && boxDistance(pbox, boxOfSeat(scene, id) as Box) <= within + 1);
  const { design, fr, loaded } = await loadFor(ctx, [part], others);
  const answer = loaded.length ? await ask(ctx, [part, ...loaded], { nearby: true, part, others: loaded, within, poses: posesOf(scene, design, fr, [part, ...loaded]) }) : { near: {} };
  const rows = Object.entries((answer['near'] ?? {}) as Record<string, Json>).map(([id, r]) => {
    const pa = fr.point(r['a']), pb = fr.point(r['b']);
    let v = sub(pb, pa);
    if (len(v) < 1e-3) {
      const face = faceOf(fr, r['faceB']);
      const n = face?.['kind'] === 'plane' ? parseDirection(face['normal']) : null;
      const otherBox = boxOfSeat(scene, id) as Box;
      v = n ? scale(n, -1) : sub(add(otherBox.min, otherBox.max), add(pbox.min, pbox.max));
    }
    const declared = declaredPair(project, part, id);
    const seatW = sample.seat(id)?.world;
    const rot = scene.rotations.get(id);
    const w = seatW && rot ? mul(rot.matrix, seatW) : seatW;
    const out = scale(v, -1);
    const local = w && len(out) > 1e-9 ? unit([0, 1, 2].map(j => [0, 1, 2].reduce((sum, i) => sum + (w[i]?.[j] ?? 0) * (out[i] ?? 0), 0)) as Vec3) : null;
    return { ...named(project, id), distanceMm: round(Number(r['d']), 4), boundsMm: [round(Number(r['lb'] ?? 0), 4), round(Number(r['ub'] ?? NaN), 4)], touching: Number(r['ub']) <= TOUCH_MM || r['overlap'] === true, side: sideOf(v), ...(local ? { awayInFrame: `base:${roundVec(local, 3).join(',')}` } : {}), closest: { part: roundVec(pa, 3), neighbour: roundVec(pb, 3) }, face: faceOf(fr, r['faceB']), ...(declared ? { declared } : {}) };
  }).sort((x, y) => x.distanceMm - y.distanceMm);
  return {
    ...head(ctx, scene), engine: MESH_ENGINE, part: named(project, part), withinMm: within,
    reading: rows.length ? `within ${within} mm of ${occName(project, part)}: ${rows.slice(0, 8).map(r => `${r.part} ${r.distanceMm} mm ${r.side}`).join(', ')}` : `nothing within ${within} mm of ${occName(project, part)}`,
    neighbours: rows, ...unreadField(project, design, others),
  };
}

function truncateLegs(legs: Vec3[], travelMm: number): Vec3[] {
  let rem = Math.max(0, travelMm);
  const out: Vec3[] = [];
  for (const w of legs) {
    const l = len(w);
    if (l <= 1e-9 || rem <= 1e-9) break;
    if (l <= rem) {
      out.push(w);
      rem -= l;
    }
    else {
      out.push(scale(w, rem / l));
      break;
    }
  }
  return out;
}

interface PathOut {
  hit: Json | null;
  all?: Json[];
  length: number;
  clearByBoxes: boolean;
  unproven: boolean;
  unreadCount: number
}
interface CastOut {
  paths: PathOut[];
  seat: Json[];
  candidates: number;
  notRead: Json[]
}
async function castOut(ctx: Ctx, scene: Scene, movers: string[], paths: Vec3[][], all = false, seatedFit = true): Promise<CastOut> {
  const { project } = ctx;
  const mbox = unionOf(movers.map(id => boxOfSeat(scene, id))) as Box;
  const sweeps = paths.map(legs => growBoxBy(sweptBox(mbox, legs), 0.05));
  const others = [...scene.parts].filter(id => !movers.includes(id) && sweeps.some(sw => boxesOverlap(sw, boxOfSeat(scene, id) as Box)));
  const lengths = paths.map(legs => legs.reduce((sum, w) => sum + len(w), 0));
  if (!others.length) return { paths: lengths.map(length => ({ hit: null, length, clearByBoxes: true, unproven: false, unreadCount: 0 })), seat: [], candidates: 0, notRead: [] };
  const { design, fr, loaded } = await loadFor(ctx, movers, others);
  const answer = loaded.length
    ? await ask(ctx, [...movers, ...loaded], { cast: true, movers, others: loaded, paths: paths.map(legs => legs.map(v => fr.toSrcDir(v))), poses: posesOf(scene, design, fr, [...movers, ...loaded]), touch: TOUCH_MM, all, seatedFit })
    : { paths: paths.map(() => ({ hits: {} })), seat: {} };
  const describe = ([id, h]: [string, Json]): Json => {
    const slope = Math.max(Number(h['slope'] ?? 1), 1e-3);
    const at = Number(h['travel']);
    const band = Number(h['band'] ?? 0);
    const decl = declaredPair(project, String(h['mover']), id);
    return {
      ...named(project, id), atMm: round(at, 3), bandMm: round(band / slope, 4),
      contactFromMm: h['kind'] === 'deeper-than-seated-fit' || h['kind'] === 'unresolved-seated-contact' ? round(at, 3) : round(Math.max(0, at - TOUCH_MM / slope), 3),
      leg: h['leg'], point: h['point'] ? roundVec(fr.point(h['point']), 3) : null, face: faceOf(fr, h['face']),
      approachDeg: round(Math.acos(Math.min(1, slope)) * 180 / Math.PI, 1), how: h['kind'], by: named(project, String(h['mover'])),
      ...(decl ? { declared: decl } : {}),
    };
  };
  const results = (answer['paths'] as Json[]).map((r, k) => {
    const hits = Object.entries((r['hits'] ?? {}) as Record<string, Json>).sort((x, y) => Number(x[1]['travel']) - Number(y[1]['travel']));
    const first = hits[0];
    const inWay = others.filter(id => boxesOverlap(sweeps[k] as Box, boxOfSeat(scene, id) as Box));
    const unreadInWay = inWay.filter(id => !design.loaded.has(id));
    const unreadBlocking = first && unreadInWay.length > 0
      ? unreadInWay.filter(id => boxesOverlap(growBoxBy(sweptBox(mbox, truncateLegs(paths[k] ?? [], Number(first[1]['travel']))), 0.05), boxOfSeat(scene, id) as Box))
      : unreadInWay;
    return { hit: first ? describe(first) : null, ...(all ? { all: hits.map(describe) } : {}), length: lengths[k] ?? 0, clearByBoxes: inWay.length === 0, unproven: unreadBlocking.length > 0, unreadCount: unreadBlocking.length };
  });
  return {
    paths: results,
    seat: Object.entries((answer['seat'] ?? {}) as Record<string, Json>).map(([id, st]) => {
      const declared = movers.map(m => declaredPair(project, m, id)).find(Boolean);
      return { ...named(project, id), kind: 'seated contact', atMm: 0, overlap: st['overlap'] === true, ...(declared ? { declared } : {}) };
    }),
    candidates: loaded.length, notRead: notRead(project, design, others),
  };
}

async function obstructionRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx, t0 = clock();
  const movers = moversOf(ctx, namesScene(model, sample, req));
  const scene = sceneOf(project, model, sample, req, movers);
  const path = legsOf(req, sample.seat(movers[0] ?? ''), scene, movers);
  ctx.timings['scene'] = msSince(t0);
  const cast = await castOut(ctx, scene, movers, [path.legs], req['all'] === true, req['seatedFit'] !== false);
  const out = cast.paths[0] as PathOut;
  const who = whoText(project, movers);
  const unread = plural(out.unreadCount, 'unread present part');
  const faceNote = out.hit?.['face'] ? ` (${String((out.hit['face'] as Json)['text'])})` : '';
  const reading = out.hit?.['how'] === 'deeper-than-seated-fit'
    ? `${who} exceeds seated fit at ${String(out.hit['atMm'])} mm against ${String(out.hit['part'])}${out.unproven ? ` (unproven: ${unread})` : ''}`
    : out.hit?.['how'] === 'unresolved-seated-contact'
      ? `${who} unresolved seated contact at ${String(out.hit['atMm'])} mm against ${String(out.hit['part'])}${out.unproven ? ` (${unread})` : ''}`
      : out.hit && out.unproven
        ? `${who} meets ${String(out.hit['part'])} at ${round(Number(out.hit['atMm']), 2)} mm${faceNote}, unproven (${unread})`
        : out.hit ? `${who} free ${round(Number(out.hit['atMm']), 2)} mm, hits ${String(out.hit['part'])}${faceNote}`
          : out.unproven ? `${who} unproven (${unread} in the way)`
            : `${who} clear along ${path.text}`;
  const declared = out.hit?.['declared'] ? ` (${String(out.hit['declared'])})` : '';
  return {
    ...head(ctx, scene), engine: out.clearByBoxes ? 'boxes' : MESH_ENGINE,
    moving: movers.map(id => named(project, id)), path: { legs: path.legs.map(w => roundVec(w, 3)), lengthMm: round(out.length, 3), text: path.text },
    reading: reading + declared + (cast.seat.length ? `; seated with ${cast.seat.map(s => s['part']).join(', ')}` : ''),
    ...(out.hit ? { first: out.hit } : {}),
    ...(out.unproven ? { unproven: true, attemptedMm: round(out.length, 3) } : out.hit ? { freeMm: out.hit['atMm'] } : { clear: true, freeMm: round(out.length, 3) }),
    ...(out.all ? { all: out.all } : {}),
    seatedContact: cast.seat, touchingAtSeat: cast.seat, measured: cast.candidates,
    ...(cast.notRead.length ? { notRead: cast.notRead, warning: 'some parts in the way have no geometry: the path is not proven clear of them' } : {}),
  };
}

interface Ways { rows: Json[]; cast: CastOut; along: Vec3[] }
async function directionsOut(ctx: Ctx, scene: Scene, movers: string[]): Promise<Ways> {
  const only = movers.length === 1 ? movers[0] : undefined, fastener = only === undefined ? undefined : ctx.sample.seat(only)?.fastener, turn = only === undefined ? undefined : scene.rotations.get(only);
  const side = fastener?.head ?? fastener?.inferredHead ?? null, headSide = side && turn ? unit(transformDir(turn.matrix, side)) : side;
  const ways = directionsWithHead(headSide, 4).map(([label, d]) => ({ label, d, ...reachAlong(scene, movers, d) }));
  const cast = await castOut(ctx, scene, movers, ways.map(({ d, reach }) => [scale(d, Math.max(reach, 1))]), false, ctx.req['seatedFit'] !== false);
  const rows = ways.map(({ label, d, clearByBoxes }, k): Json => {
    const out = cast.paths[k] as PathOut, hit = out.hit, base: Json = { dir: label, ...(headSide && len(sub(d, headSide)) < 1e-6 ? { headSide: true } : {}) };
    if (clearByBoxes || out.clearByBoxes) return { ...base, clear: true, clearAfterMm: 0, by: 'boxes: nothing present along it' };
    const blocked = hit ? { blockedBy: hit['part'], occ: hit['occ'], face: hit['face'], point: hit['point'] } : {};
    if (out.unproven) return { ...base, clear: false, unproven: true, attemptedMm: round(out.length, 2), ...(hit ? { ...blocked, loadedAtMm: hit['atMm'] } : {}) };
    return hit ? { ...base, clear: false, freeMm: hit['atMm'], ...blocked } : { ...base, clear: true, clearAfterMm: round(out.length, 2) };
  });
  return { rows, cast, along: ways.map(({ d }) => d) };
}

async function confirmFromSeat({ project, model, sample, until = 0 }: Ctx, scene: Scene, movers: string[], { rows, cast, along }: Ways): Promise<void> {
  const touched = cast.seat.map(t => String(t['occ'])), beside: Scene = { ...scene, parts: new Set([...touched, ...movers]) }, sm = scene.op && touched.length ? modelsAt(model().samples, [sample])[0] : undefined;
  for (const [k, row] of rows.entries()) {
    const d = along[k] as Vec3, { reach, clearByBoxes } = reachAlong(beside, movers, d);
    if (row['clear'] !== true || clearByBoxes) continue;
    let checked: Awaited<ReturnType<typeof checkFromSeat>> | null = null;
    try { if (sm && scene.op) checked = await checkFromSeat(project, sm, scene.op, movers, touched, scene.offsets, scale(d, reach), until); } catch (error) { if (!(error instanceof GeometryUnavailable)) throw error; }
    const hit = checked?.status === 'collision' ? checked.findings[0] : undefined;
    if (hit) rows[k] = { dir: row['dir'], ...(row['headSide'] ? { headSide: true } : {}), clear: false, freeMm: hit.atMm, blockedBy: occName(project, hit.blocker), occ: hit.blocker, by: 'the movement check, from the seat' };
    else if (checked?.status !== 'clear') row['seatConfirmed'] = false;
  }
}

export async function freeDirections(project: Project, model: GraphModel, sm: SampleModel, join: string, { bench = false, timeoutMs = 300000 }: { bench?: boolean; timeoutMs?: number } = {}): Promise<Json[]> {
  const inst = sm.nodes.get(join)?.instances[0], out: Json[] = [], until = clock() + timeoutMs, ctx: Ctx = { project, model: () => model, req: {}, timings: {}, sample: sm.sample, until }, confirms: (() => Promise<void>)[] = [];
  if (!inst) return out;
  for (const op of (sm.operations.get(join) ?? []).filter(o => o.instance === inst.id && o.kind !== 'unit' && o.kind !== 'actuate').sort((a, b) => a.order - b.order)) {
    const own = [...inst.baseParts, ...inst.startParts, ...inst.arrivals.filter(o => o.order < op.order).flatMap(o => o.occ)];
    const scene: Scene = { sample: sm.sample, parts: new Set([...(bench ? own : presentOf(op)), ...op.movers]), offsets: new Map(bench ? [] : displacedOf(op)), rotations: new Map(op.rotations), op, base: null, json: {} };
    const about = { input: op.input, order: op.order, parts: partsText(project, op.movers), current: op.phases.map(ph => ph.label).join(', ') };
    try {
      remainingMs(until);
      const ways = await directionsOut(ctx, scene, op.movers), at = out.push(about) - 1;
      confirms.push(async () => {
        try { await confirmFromSeat(ctx, scene, op.movers, ways); } catch (error) { out[at] = { ...about, directions: [], status: 'unchecked', reason: errMsg(error) }; return; }
        const { rows, cast } = ways, driver = rows.find(row => row['headSide']);
        out[at] = { ...about, directions: rows, ...(driver ? { driverAccess: driver } : {}), ...(cast.notRead.length ? { notRead: cast.notRead } : {}) };
      });
    } catch (error) { out.push({ ...about, directions: [], status: 'unchecked', reason: errMsg(error) }); }
  }
  for (const confirm of confirms) await confirm();
  return out;
}

async function freeDirectionsRead(asked: Ctx): Promise<Json> {
  const { project, model, req, sample } = asked, t0 = clock(), ctx: Ctx = { ...asked, until: t0 + Number(req['timeoutMs'] ?? 600000) };
  const movers = moversOf(ctx, namesScene(model, sample, req));
  const scene = sceneOf(project, model, sample, req, movers);
  const seat = movers.length === 1 ? sample.seat(movers[0] ?? '') : undefined;
  ctx.timings['scene'] = msSince(t0);
  const ways = await directionsOut(ctx, scene, movers), { rows, cast } = ways;
  await confirmFromSeat(ctx, scene, movers, ways);
  const who = whoText(project, movers);
  const free = rows.filter(r => r['clear'] === true).map(r => String(r['dir']));
  const overlapping = cast.seat.filter(t => t['overlap'] === true).map(t => String(t['part']));
  const blockedText = (r: Json): string => r['unproven']
    ? `${String(r['dir'])} is unproven (unread parts in the way${r['blockedBy'] ? `, loaded hit ${String(r['blockedBy'])} at ${String(r['loadedAtMm'])} mm` : ''})`
    : `${String(r['dir'])} meets ${String(r['blockedBy'])} after ${String(r['freeMm'])} mm`;
  return {
    ...head(ctx, scene), engine: MESH_ENGINE, moving: movers.map(id => named(project, id)), ...fastenerInfo(seat),
    reading: (free.length ? `${who} is free along ${free.join(', ')}. ${rows.filter(r => r['clear'] !== true).map(blockedText).join(', ') || 'nothing else'}` : `${who} is held on every axis: ${rows.map(r => r['unproven'] ? `${String(r['dir'])} unproven` : `${String(r['dir'])} ${String(r['freeMm'])} mm to ${String(r['blockedBy'])}`).join(', ')}`)
      + (overlapping.length ? `. At its seat it overlaps ${overlapping.join(', ')} (an interference the CAD models, a thread or a fit)` : ''),
    directions: rows, touchingAtSeat: cast.seat,
    ...(cast.notRead.length ? { notRead: [...new Map(cast.notRead.map(r => [String(r['occ']), r])).values()], warning: 'some parts in the way have no geometry: a clear direction is not proven clear of them' } : {}),
  };
}

async function featuresRead(ctx: Ctx): Promise<Json> {
  const { project, req, sample } = ctx, t0 = clock();
  const scene = sceneNoAt(ctx);
  const part = namedOne(ctx, 'part', null);
  const near = req['near'] !== undefined ? namedMany(ctx, 'near', null) : [];
  ctx.timings['scene'] = msSince(t0);
  const { fr } = await loadFor(ctx, [part]);
  const nearBox = unionOf(near.map(id => sample.seat(id)?.box ?? null));
  const region = srcRegion(fr, nearBox);
  const answer = await ask(ctx, [part], { features: true, part, ...(region ? { region } : {}) });
  const seat = sample.seat(part);
  const own = (answer['ownBox'] as number[] | undefined) ?? [];
  const toFeature = (f: Json): Json => {
    const axis = unit(fr.dir(f['axis']));
    const from = roundVec(fr.point(f['from']), 3);
    const to = roundVec(fr.point(f['to']), 3);
    const row: Json = {
      kind: f['kind'], diameter: f['diameter'], axis: dirText(roundVec(axis, 4)), from, to, lengthMm: f['length'],
      coverageDeg: f['coverageDeg'], shape: f['kind'] === 'bore' ? (Number(f['coverageDeg']) >= 300 ? 'round hole' : 'partial bore: the rounded end or side of a slot or pocket') : (Number(f['coverageDeg']) >= 300 ? 'round shaft' : 'partial shaft (a fillet or a rounded edge)'),
    };
    if (Array.isArray(f['ends'])) row['ends'] = (f['ends'] as Json[]).map(e => ({ at: roundVec(fr.point(e['at']), 3), outward: dirText(roundVec(unit(fr.dir(e['outward'])), 4)), state: e['state'] }));
    if (Array.isArray(f['around'])) {
      const around = (f['around'] as Json[]).map(a => ({ dir: dirText(roundVec(unit(fr.dir(a['dir'])), 3)), toMaterialMm: a['mm'] === null ? null : round(Number(a['mm']), 3) }));
      const open = around.filter(a => a.toMaterialMm === null).map(a => a.dir);
      row['around'] = around;
      row['openToward'] = open;
      row['reading'] = `${String(f['kind'])} of ${String(f['diameter'])} mm about ${dirText(roundVec(axis, 3))}, ${String(f['length'])} mm along it${open.length ? `, open toward ${open.join(', ')} at its middle` : ', closed all round at its middle'}`;
    }
    if (nearBox) row['distanceFromNearMm'] = round(Math.max(0, boxDistance({ min: from.map((x, i) => Math.min(x, to[i] ?? 0)) as Vec3, max: from.map((x, i) => Math.max(x, to[i] ?? 0)) as Vec3 }, nearBox)), 3);
    return row;
  };
  const features = ((answer['features'] as Json[] | undefined) ?? []).map(toFeature);
  const bores = features.filter(f => f['kind'] === 'bore');
  return {
    ...head(ctx, scene), engine: 'occt+mesh',
    part: named(project, part),
    ownBox: own.length === 6 ? { size: [0, 1, 2].map(i => round((own[i + 3] ?? 0) - (own[i] ?? 0), 3)), min: own.slice(0, 3).map(x => round(x, 3)), max: own.slice(3).map(x => round(x, 3)) } : null,
    seatBox: seat ? { min: roundVec(seat.box.min, 3), max: roundVec(seat.box.max, 3) } : null, ...fastenerInfo(seat),
    ...(near.length ? { near: near.map(id => named(project, id)) } : {}),
    faceKinds: answer['faceKinds'], triangles: answer['triangles'],
    reading: `${occName(project, part)}: ${plural(bores.length, 'bore')}${near.length ? ` near ${near.map(id => occName(project, id)).join(', ')}` : ''}`,
    features,
  };
}

async function brepRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const names = namesScene(model, sample, req);
  const part = namedOne(ctx, 'part', names);
  const other = req['other'] !== undefined ? namedOne(ctx, 'other', names) : null;
  if (other === part) refuse('BAD_SHAPE', 'part and other name the same part');
  const near = req['near'] !== undefined ? namedMany(ctx, 'near', null) : [];
  const ids = other ? [part, other] : [part];
  const scene = sceneOf(project, model, sample, req, atOf(req) ? [part] : ids);
  const absent = ids.filter(id => !scene.parts.has(id));
  if (absent.length) refuse('NOT_PRESENT', `${absent.map(id => occName(project, id)).join(', ')} is not present in ${String(scene.json['instance'] ?? 'the scene')}${absent.length < 2 && other ? ' with the other part' : ''}`, ['name parts of one instance (their occurrence ids)', 'moment: "after" to include what the join itself brings', 'omit at to read the whole configuration']);
  ctx.timings['scene'] = msSince(t0);
  const { design, fr } = await loadFor(ctx, ids);
  const touch = typeof req['touch'] === 'number' && req['touch'] >= 0 ? Math.min(req['touch'], 5) : TOUCH_MM;
  const region = srcRegion(fr, unionOf(near.map(id => boxOfSeat(scene, id))), 2);
  const answer = await ask(ctx, ids, { brep: true, part, ...(other ? { other } : {}), poses: posesOf(scene, design, fr, ids), touch, ...(region ? { region } : {}) }, 300000);
  const box = (b: unknown): Json => {
    const v = Array.isArray(b) ? b.map(Number) : [];
    const corners = boxCorners({ min: [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0], max: [v[3] ?? 0, v[4] ?? 0, v[5] ?? 0] }).map(c => fr.point(c));
    return { min: [0, 1, 2].map(i => round(Math.min(...corners.map(c => c[i] ?? 0)), 3)), max: [0, 1, 2].map(i => round(Math.max(...corners.map(c => c[i] ?? 0)), 3)) };
  };
  const surface = (f: Json): Json => {
    const out: Json = { ...f }, spline = f['bspline'] as Json | undefined;
    for (const k of ['normal', 'axis']) if (Array.isArray(f[k])) out[k] = roundVec(unit(fr.dir(f[k])), 6);
    for (const k of ['point', 'origin', 'center']) if (Array.isArray(f[k])) out[k] = roundVec(fr.point(f[k]), 3);
    if (Array.isArray(f['box'])) out['box'] = box(f['box']);
    if (spline && Array.isArray(spline['poles'])) out['bspline'] = { ...spline, poles: (spline['poles'] as unknown[][]).map(row => row.map(p => roundVec(fr.point(p), 4))) };
    return out;
  };
  const limit = limitOf(req);
  const faces = ((answer['faces'] as Json[] | undefined) ?? []).map(surface).sort((a, b) => Number(b['area']) - Number(a['area']));
  const raw = (answer['solids'] as Json[] | undefined) ?? [];
  const solids: Json[] = raw.map(s => ({ ...s, centre: roundVec(fr.point(s['centre']), 3) }));
  const kinds: Record<string, number> = {};
  for (const s of raw) for (const [k, n] of Object.entries((s['faceKinds'] ?? {}) as Record<string, number>)) kinds[k] = (kinds[k] ?? 0) + n;
  const contact = other ? ((answer['contact'] as Json[] | undefined) ?? []).map(c => ({ face: c['face'], solid: c['solid'], otherFace: c['otherFace'], otherSolid: c['otherSolid'], distanceMm: c['distance'], point: roundVec(fr.point(c['point']), 3), otherPoint: roundVec(fr.point(c['otherPoint']), 3) })).sort((a, b) => Number(a.distanceMm) - Number(b.distanceMm)) : null;
  const otherFaces = (answer['otherFaces'] ?? {}) as Record<string, Json>;
  return {
    ...head(ctx, scene), engine: 'occt', part: named(project, part), ...(other ? { other: named(project, other) } : {}), solids, faceKinds: kinds,
    faces: { count: faces.length, items: faces.slice(0, limit), ...(faces.length > limit ? { truncated: true } : {}) },
    ...(contact ? { contact: { touchMm: touch, count: contact.length, items: contact.slice(0, limit), otherFaces: Object.fromEntries(Object.entries(otherFaces).map(([k, f]) => [k, surface(f)])) } } : {}),
    reading: `${occName(project, part)}: ${plural(solids.length, 'solid')}, ${plural(faces.length, 'face')}${contact ? `, ${plural(contact.length, 'contact')}` : ''}`, ...unreadField(project, design, ids),
  };
}

interface RestMeasure {
  face: GizmoFace;
  contact: 'area' | 'line' | 'point';
  area: number;
  margin: number;
  height: number;
  lengthMm: number;
  nearArea: number;
  settled: number;
  contacts: number;
  points?: number
}
export interface RestFace {
  face: GizmoFace;
  stable: boolean;
  contact: 'area' | 'line' | 'point';
  footprintMm2: number;
  settledFootprintMm2: number;
  centreHeightMm: number;
  marginMm: number;
  tipDeg: number;
  contactLengthMm: number;
  nearFootprintMm2: number;
  contactPoints: number;
  reading: string
}

const REST_BAND_MM = 0.2;
const FLAT_TIP_DEG = 30;
const SETTLED_ALIKE = 0.9;
const mm = (v: number): string => String(round(v, v >= 10 ? 0 : 1));

function rankRestFaces(rows: readonly RestMeasure[], minTipDeg = REST_TIP_DEG): RestFace[] {
  return rows.map(r => {
    const tipDeg = r.contact === 'area' ? round(Math.atan2(r.margin, Math.max(r.height, 1e-9)) * 180 / Math.PI, 1) : 0;
    const stable = r.contact === 'area' && r.margin > 0 && tipDeg >= minTipDeg;
    const where = `settled footprint ${mm(r.settled)} mm² (contact ${mm(r.area)} mm²), centre ${mm(r.height)} mm up`;
    const beside = Math.abs(r.margin) >= 0.05 ? `, centre ${mm(Math.abs(r.margin))} mm beside it` : ', centre over it';
    const reading = (stable ? (tipDeg >= FLAT_TIP_DEG ? `lies flat on ${r.face}: ${where}` : `rests on ${r.face} but tips at ${tipDeg}°: ${where}`)
      : r.contact === 'line' ? `rocks on ${r.face}: it touches along a ${mm(r.lengthMm)} mm line and rolls${beside}, ${mm(r.height)} mm up`
        : r.contact === 'point' ? `rocks on ${r.face}: it touches at ${(r.points ?? 1) > 1 ? `${r.points} points ${mm(r.lengthMm)} mm apart` : 'a point'}${beside}, ${mm(r.height)} mm up`
          : r.margin <= 0 ? `falls off ${r.face}: centre ${mm(-r.margin)} mm outside its ${mm(r.area)} mm² footprint, ${mm(r.height)} mm up`
            : `stands on ${r.face} but tips at ${tipDeg}° (centre ${mm(r.margin)} mm inside the nearest footprint edge): ${where}`) + (stable ? '' : `, settles on ${mm(r.settled)} mm²`);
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
  if (faces[0]?.stable) return { face: faces[0].face, source: 'largest-footprint' };
  if (printBuildPlate?.printed && printBuildPlate.stable) return { face: printBuildPlate.face, source: 'print-build-plate' };
  const bestStable = faces.find(f => f.stable);
  return bestStable ? { face: bestStable.face, source: 'largest-stable-footprint' } : { hand: true, source: 'no-stable-face' };
}

async function restFacesRead(ctx: Ctx): Promise<Json> {
  const { project, req, sample } = ctx, t0 = clock();
  const scene = sceneNoAt(ctx);
  const part = namedOne(ctx, 'part', null);
  const withIds = req['with'] !== undefined ? namedMany(ctx, 'with', null).filter(id => id !== part) : [];
  const tolerance = boundedNum(req['tolerance'], REST_CONTACT_MM, 0, 0.5, 'tolerance is the contact distance in mm, more than 0 and at most 0.5', true);
  const band = boundedNum(req['band'], Math.max(REST_BAND_MM, tolerance), tolerance, 5, 'band is mm, at least the tolerance and at most 5');
  const minTipDeg = boundedNum(req['minTipDeg'], REST_TIP_DEG, 0, 90, 'minTipDeg is degrees, 0 to less than 90', false, true);
  ctx.timings['scene'] = msSince(t0);
  const { design, fr, loaded: loadedWith } = await loadFor(ctx, [part], withIds);
  const loaded = [part, ...loadedWith];
  const answer = await ask(ctx, loaded, { rest: true, parts: loaded, poses: {}, dirs: REST_FACES.map(face => fr.toSrcDir(restOutward(face))), tol: tolerance, band }, 300000);
  const raw = (answer['faces'] as Json[] | undefined) ?? [];
  const measures: RestMeasure[] = REST_FACES.map((face, k) => {
    const r = raw[k] ?? {};
    return { face, contact: r['contact'] === 'area' || r['contact'] === 'line' ? r['contact'] : 'point', area: Number(r['area'] ?? 0), margin: Number(r['margin'] ?? -Infinity), height: Number(r['height'] ?? 0), lengthMm: Number(r['lengthMm'] ?? 0), nearArea: Number(r['nearArea'] ?? 0), settled: Number(r['settledArea'] ?? r['area'] ?? 0), contacts: Number(r['contacts'] ?? 0), points: Number(r['points'] ?? 0) };
  });
  const seat = sample.seat(part);
  const toOwn = seat ? invertRigid(seat.world) : null;
  const printFace = !withIds.length && seat ? printPlateFaceOf(seat.world) : null;
  const faces = rankRestFaces(measures, minTipDeg).map(f => ({
    ...f, down: dirText(roundVec(restOutward(f.face), 3)), ownDown: toOwn ? dirText(roundVec(unit(transformDir(toOwn, restOutward(f.face))), 3)) : 'unknown',
    ...(printFace === f.face ? { printBuildPlate: true } : {}),
  }));
  const printed = !withIds.length && isPrintedPart(project, occName(project, part));
  const printBuildPlate = printFace ? { face: printFace, ownDown: '-z', stable: Boolean(faces.find(f => f.face === printFace)?.stable), printed } : undefined;
  return {
    ...head(ctx, scene), engine: MESH_ENGINE,
    part: named(project, part), ...(withIds.length ? { with: loadedWith.map(id => named(project, id)) } : {}),
    centreOfMass: { at: Array.isArray(answer['centre']) ? roundVec(fr.point(answer['centre']), 2) : null, volumeMm3: answer['volume'], from: String(answer['method'] ?? '') === 'volume' ? 'volume' : 'area' },
    toleranceMm: tolerance, bandMm: band, settleMm: answer['settleMm'], minTipDeg,
    reading: `${occName(project, part)}: ${faces.filter(f => f.stable).length}/6 stable${faces[0] ? `, best ${faces[0].face}` : ''}${printed && printBuildPlate?.stable ? `, print ${printBuildPlate.face}` : ''}`,
    suggestedRest: suggestRest(faces, printBuildPlate), ...(printBuildPlate ? { printBuildPlate } : {}), faces,
    ...unreadField(project, design, withIds, 'some with parts have no geometry: the footprint and the centre of mass leave them out'),
  };
}

async function sectionRead(ctx: Ctx): Promise<Json> {
  const { project, model, req, sample } = ctx;
  const t0 = clock();
  const plane = isRecord(req['plane']) ? req['plane'] : req;
  if (plane['normal'] === undefined) refuse('BAD_SHAPE', 'section needs plane.normal, also with around (around sets only where the plane cuts and the window)', ['{"op":"section","dataset":"<dataset>","around":"<part>","plane":{"normal":"+x"},"radius":40}', '{"op":"section","dataset":"<dataset>","plane":{"normal":"+z","offset":12}}']);
  const normal = directionOf(plane['normal'], undefined, 'plane.normal');
  const names = namesScene(model, sample, req);
  const around = req['around'] !== undefined ? namedMany(ctx, 'around', names) : [];
  const scene = sceneOf(project, model, sample, req, around);
  const aroundBox = unionOf(around.map(id => boxOfSeat(scene, id)));
  const offset = plane['offset'] !== undefined ? Number(plane['offset']) : Array.isArray(plane['point']) ? dot(normal, plane['point'] as Vec3) : aroundBox ? dot(normal, scale(add(aroundBox.min, aroundBox.max), 0.5)) : NaN;
  if (plane['offset'] === undefined && !Array.isArray(plane['point']) && !aroundBox) refuse('BAD_SHAPE', 'section needs plane {normal, offset} or {normal, point}, or around: a part to cut through its middle');
  if (!Number.isFinite(offset)) refuse('BAD_SHAPE', 'plane.offset is mm along the normal');
  const radius = req['radius'] === undefined ? 15 : Number(req['radius']);
  const [u, v] = Math.abs(normal[2]) < 0.9 ? (() => {
    const v0 = unit(sub([0, 0, 1], scale(normal, normal[2])));
    return [cross(v0, normal), v0] as const;
  })() : (() => {
    const u0 = unit(sub([1, 0, 0], scale(normal, normal[0])));
    return [u0, cross(normal, u0)] as const;
  })();
  const centre = aroundBox ? scale(add(aroundBox.min, aroundBox.max), 0.5) : (Array.isArray(plane['point']) ? plane['point'] as Vec3 : scale(normal, offset));
  const origin = add(centre, scale(normal, offset - dot(normal, centre)));
  const window = aroundBox ? growBoxBy(aroundBox, radius) : null;
  const wanted = (req['parts'] !== undefined ? namedMany(ctx, 'parts', names) : [...scene.parts]).filter(id => {
    const b = boxOfSeat(scene, id);
    if (!b) return false;
    const [lo, hi] = extentAlong(b, normal);
    return lo <= offset && offset <= hi && (!window || boxesOverlap(window, b));
  });
  if (aroundBox) wanted.sort((x, y) => boxDistance(boxOfSeat(scene, x) as Box, aroundBox) - boxDistance(boxOfSeat(scene, y) as Box, aroundBox));
  const cut = wanted.slice(0, MAX_SECTION_PARTS);
  ctx.timings['scene'] = msSince(t0);
  const json: Json = { ...head(ctx, scene), engine: MESH_ENGINE, plane: { normal: dirText(roundVec(normal, 4)), offset: round(offset, 3) }, origin: roundVec(origin, 3), u: dirText(roundVec(u, 4)), v: dirText(roundVec(v, 4)) };
  if (!cut.length) return { ...json, reading: 'the plane cuts no part of the scene here', parts: [] };
  const { design, fr, loaded } = await loadFor(ctx, [], cut);
  const clip = window ? [dot(sub(window.min, origin), u), dot(sub(window.min, origin), v), dot(sub(window.max, origin), u), dot(sub(window.max, origin), v)] : null;
  const clipBox = clip ? [Math.min(clip[0] as number, clip[2] as number), Math.min(clip[1] as number, clip[3] as number), Math.max(clip[0] as number, clip[2] as number), Math.max(clip[1] as number, clip[3] as number)] : undefined;
  let answer: Json = {};
  for (const tol of [0.01, 0.05, 0.2]) {
    answer = await ask(ctx, loaded, { section: true, parts: loaded, poses: posesOf(scene, design, fr, loaded), origin: fr.toSrcPoint(origin), normal: fr.toSrcDir(normal), u: fr.toSrcDir(u), simplify: tol, ...(clipBox ? { clip: clipBox } : {}) });
    if (Object.values((answer['loops'] ?? {}) as Record<string, Json[]>).flat().reduce((n, l) => n + ((l['points'] as unknown[]).length), 0) <= MAX_SECTION_POINTS) {
      json['simplifiedMm'] = tol;
      break;
    }
  }
  const parts = Object.entries((answer['loops'] ?? {}) as Record<string, Json[]>).map(([id, loops]) => ({ ...named(project, id), loops }));
  Object.assign(json, { parts, reading: `the plane ${dirText(roundVec(normal, 3))} at ${round(offset, 2)} mm cuts ${parts.map(p => `${p.part} (${plural(p.loops.length, 'outline')})`).slice(0, 10).join(', ')}. Points are (u, v) mm from the origin` }, unreadField(project, design, cut));
  if (wanted.length > cut.length) json['truncated'] = `${wanted.length - cut.length} more parts cross the plane: name around or parts to narrow it`;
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
  const W = 640;
  const H = 640;
  const pad = 16;
  const lo = clip ? [clip[0] ?? 0, clip[1] ?? 0] : [Math.min(...pts.map(p => p[0] ?? 0)), Math.min(...pts.map(p => p[1] ?? 0))];
  const hi = clip ? [clip[2] ?? 1, clip[3] ?? 1] : [Math.max(...pts.map(p => p[0] ?? 0)), Math.max(...pts.map(p => p[1] ?? 0))];
  const s = Math.min((W - 2 * pad) / Math.max((hi[0] ?? 1) - (lo[0] ?? 0), 1e-6), (H - 2 * pad) / Math.max((hi[1] ?? 1) - (lo[1] ?? 0), 1e-6));
  const px = (p: number[]): [number, number] => [pad + ((p[0] ?? 0) - (lo[0] ?? 0)) * s, H - pad - ((p[1] ?? 0) - (lo[1] ?? 0)) * s];
  const img = new Uint8Array(W * H * 3).fill(255), legend: Json[] = [];
  const line = (a: [number, number], b: [number, number], c: [number, number, number]): void => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const xi = Math.round(a[0] + (b[0] - a[0]) * t);
      const yi = Math.round(a[1] + (b[1] - a[1]) * t);
      if (xi >= 0 && yi >= 0 && xi < W && yi < H) {
        const idx = (yi * W + xi) * 3;
        img[idx] = c[0];
        img[idx + 1] = c[1];
        img[idx + 2] = c[2];
      }
    }
  };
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
  return { svg: svg + '</svg>', png: encodePng({ width: W, height: H, channels: 3, data: img }).toString('base64'), legend, scale: round(1 / s, 4) };
}

function facesRead(ctx: Ctx): Json {
  const { project, req, sample } = ctx, kind = req['kind'] ?? 'hole';
  if (kind !== 'hole') refuse('BAD_SHAPE', `kind ${JSON.stringify(kind)} is not a kind of face this read lists`, ['kind: "hole" (round holes and the face groups of their walls)']);
  const t0 = clock();
  const scene = sceneNoAt(ctx);
  const part = namedOne(ctx, 'part', null);
  const occ = project.occ.get(part);
  const seat = sample.seat(part);
  if (!occ || !seat) refuse('UNKNOWN_PART', `${part} has no seat at ${sample.label}`);
  const library = faceLibrary(project);
  if (!library?.meshes(occ.geomId).length) refuse('GEOMETRY_UNAVAILABLE', `no Builder mesh for ${occ.name} in ${project.dataset}'s library, so no face groups of it to read`);
  const holes = libraryHoles(library, occ.geomId);
  ctx.timings['holes'] = msSince(t0);
  const screws = [...sample.occIds].flatMap(id => {
    const o = project.occ.get(id), s = sample.seat(id);
    if (id === part || !o || !s?.fastener || s.fastener.threadedOnto || !boxesOverlap(s.box, seat.box, 1)) return [];
    const back = invertRigid(s.world);
    const body = libraryRevolved(library, o.geomId, unit(transformDir(back, s.fastener.axis)), s.fastener.head ? unit(transformDir(back, s.fastener.head)) : null);
    return body ? [{ id, name: o.name, body, world: s.world }] : [];
  });
  const limit = limitOf(req), fits: Record<string, number> = {};
  const fitNotes: Record<string, string> = { tap: 'Smaller than the screw that threads into it: a hole to tap', 'drill to clearance': 'Smaller than the screw that passes through it: a hole to drill to clearance', clearance: 'At least as large as its screw: a clearance hole as modelled' };
  const items = holes.map(h => {
    const world = { from: transformPoint(seat.world, h.from), to: transformPoint(seat.world, h.to), axis: unit(transformDir(seat.world, h.axis)), diameter: h.diameter };
    const met = screws.flatMap(s => {
      const inHole = screwInHole(world, s.body, s.world);
      if (!inHole) return [];
      const connection = connectionRole(project.connectionsOf.get(s.id) ?? [], s.id, part);
      const threads = connection ? connection.role === 'threaded-into' : inHole.tipBeyondMm !== null && inHole.tipBeyondMm <= 0 ? true : null;
      return [{ part: s.name, occ: s.id, shaftDiameterMm: round(inHole.shaftDiameter, 2), offAxisMm: round(inHole.offAxisMm, 3), ...(inHole.tipBeyondMm !== null ? { tipBeyondMm: round(inHole.tipBeyondMm, 2) } : {}), ...(connection ? { connection: { role: connection.role, status: connection.status, threadsInto: connection.threadsInto.map(id => named(project, id)), clamps: connection.clamps.map(id => named(project, id)) } } : {}), threadsIntoPart: threads, fit: holeFit(h.diameter, inHole.shaftDiameter, threads) }];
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
      ends: h.ends.map(e => ({ at: roundVec(e.at, 3), outward: dirText(roundVec(e.outward, 4)), state: e.state })), coverageDeg: round(h.coverageDeg, 1), residualMm: round(h.residualMm, 4), screws: met, fit,
      reading: `${round(h.diameter, 2)} mm ${shape} hole, ${round(h.length, 2)} mm deep along ${dirText(roundVec(h.axis, 3))} at ${JSON.stringify(roundVec(centre, 2))} in the part (groups ${h.groups.join(', ')})` + (met.length ? `: ${screwText}${fit ? `. ${fitNotes[fit] ?? 'Its screws differ'}` : ''}` : ': no screw on its axis here'),
    };
  });
  const groupCount = (library.groups.get(occ.geomId) ?? []).length;
  return { ...head(ctx, scene), engine: MESH_ENGINE, part: named(project, part), geometry: occ.geomId, groups: groupCount, holes: { count: items.length, items: items.slice(0, limit), ...(items.length > limit ? { truncated: true } : {}) }, reading: `${occ.name}: ${plural(items.length, 'hole')} in ${groupCount} groups${Object.keys(fits).length ? ` (${Object.entries(fits).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}` };
}

const READ_HANDLERS: Record<string, (ctx: Ctx) => Json | Promise<Json>> = {
  distance: distanceRead, neighbours: neighboursRead, obstruction: obstructionRead, features: featuresRead,
  section: sectionRead, 'free-directions': freeDirectionsRead, brep: brepRead, 'rest-faces': restFacesRead, faces: facesRead,
};

export async function geometryRead(project: Project, model: () => GraphModel, req: Json, timings: Record<string, number>): Promise<Json> {
  const op = String(req['op'] ?? '');
  const { sample, note } = sampleOf(project, req['config']);
  const handler = READ_HANDLERS[op];
  if (!handler) refuse('UNKNOWN_OP', `unknown read ${op}`, [...READ_OPS]);
  try {
    const known = atOf(req) ? modelsAt(model().samples, [sample])[0]?.sample : undefined;
    return await handler({ project, model, req, timings, sample: known ?? sample, ...(note ? { sampleNote: note } : {}) });
  } catch (error) {
    if (error instanceof ReadsWorkerGone) refuse('READS_WORKER_GONE', error.message, ['ask the read again: a new worker is started above the memory the reads need', 'free memory first if the machine is under pressure']);
    if (error instanceof GeometryUnavailable) refuse('GEOMETRY_UNAVAILABLE', error.message);
    throw error;
  }
}

export const testingReads = { worker, designs, sampleOf, sceneOf, legsOf, drawSection, rankRestFaces, suggestRest, posesOf };
