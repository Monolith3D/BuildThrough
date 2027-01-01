import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { effectiveMatrixMm } from '../placement.ts';
import { numAt, present } from '../checked.ts';
import { projectFolder, requireDatasetRow } from '../dataset_documents.ts'
import { BomRules } from '../bom_rules.ts'
import type { Mat } from '../numeric.ts';
import { type DeflectionFact, deflectionFact, directionalFileOf, factsFileOf } from '../part_facts.ts';
import { folderName, projectFile, sourceFile } from '../project_files.ts';
import { type SceneAssetReference, projectSceneAssets } from '../scene_assets.ts';
import { sceneOccurrences } from '../../core/placement.js';
import type { Body } from '../../core/arrivals.ts';
import { outlineBy, type Outline } from '../../core/outlines.ts';
import { sceneTarget } from '../../core/scene-assets.ts';
import type { MatrixDimension } from '../../core/build-lanes.ts';
import { dimensionApplies, effectiveDimension } from '../../core/dimensions.js';
import { recipeFamily, SIZE_RECIPE_FORMAT } from '../../core/size-recipe.ts';
import { scenePlacementMatrix } from '../../core/project-plugins.js';
import { componentBaseName } from '../studio_geometry_meshes.ts';
import { componentNames, expandDeclarations, readDeclarations } from './declarations.ts';
import { storePaths } from './store.ts';
import { into, isRecord, memoWeak, pushTo, sha256 as sha } from './util.ts';
import { type Box, type Vec3, asVec3, boxCenter, boxCorners, boxVolume, dot, invertRigid, len, scale, sub, transformBox, transformDir, transformPoint, unit } from './vec.ts';

export const BUILDER_ROOT = path.resolve(import.meta.dirname, '..', '..');

type Json = Record<string, unknown>;
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const rec = (value: unknown, key?: string): Json => {
  const v = key === undefined ? value : isRecord(value) ? value[key] : undefined;
  return isRecord(v) ? v : {};
};
const arr = (value: unknown, key: string): unknown[] => isRecord(value) && Array.isArray(value[key]) ? value[key] as unknown[] : [];
const scopeOf = (segments: readonly string[]): string[] => segments.slice(0, -1).map(s => s.replace(/:\d+$/, '').toLowerCase());
const offAxis = (a: Vec3, b: Vec3, axis: Vec3): boolean => {
  const off = sub(a, b);
  return len(sub(off, scale(axis, dot(off, axis)))) > 0.5;
};
const alignedSide = (dir: Vec3, axis: Vec3, flip = false): Vec3 => (dot(dir, axis) >= 0) !== flip ? [...axis] as Vec3 : scale(axis, -1);
const isLooseMember = (connectionsOf: ReadonlyMap<string, readonly Connection[]>, occId: string): boolean =>
  (connectionsOf.get(occId) ?? []).every(c => c.members.every(x => x.occId !== occId || x.role === 'threaded-into' || x.role === 'clamped'));

interface FastenerFact {
  axis: Vec3;
  head: Vec3 | null;
  inferredHead?: Vec3;
  headFrom?: string;
  threadedOnto?: string
}
interface DirectionalFact { axis: Vec3; trailing: Vec3; leadingRadius?: number }
export interface Occurrence {
  key: string;
  occId: string;
  geomId: string;
  name: string;
  path: string[];
  scope: string[];
  world: Mat;
  box: Box;
  local?: Box;
  center: Vec3
  fastener: FastenerFact | null;
  directional?: DirectionalFact | null;
  deflection: DeflectionFact | null
  narration?: { descriptor: string; source: { file: string; sha256: string } | { project: string; occId: string }; path: string; transform: number[] }
}
export interface Seat {
  world: Mat;
  box: Box;
  local?: Box;
  center: Vec3;
  fastener: FastenerFact | null;
  directional?: DirectionalFact | null
}
const outlines = new WeakMap<Seat, Outline>();
export const outlineOf = (seat: Seat): Outline => memoWeak(outlines, seat, () => { const { box: { min, max }, local, world } = seat; return local ? outlineBy(boxCorners(local).map(corner => transformPoint(world, corner))) : [min, max]; });
export function resizedSeat(base: Seat, box: Box, shift: Vec3): Seat {
  const world = base.world.map((row, i) => i < 3 ? [...row.slice(0, 3), numAt(row, 3) + numAt(shift, i)] : row);
  return { ...base, world, box, center: boxCenter(box), local: movedOnly(base.box, box, shift) ? localOf(base) : stretched(base, world, box) };
}
const localOf = ({ local, world, box }: Seat): Box => local ?? transformBox(invertRigid(world), box);
const movedOnly = (from: Box, to: Box, shift: Vec3): boolean => shift.every((v, i) => Math.abs(numAt(to.min, i) - numAt(from.min, i) - v) < 1e-9 && Math.abs(numAt(to.max, i) - numAt(from.max, i) - v) < 1e-9);
function stretched(base: Seat, world: Mat, box: Box): Box {
  const before = transformBox(invertRigid(base.world), base.box), after = transformBox(invertRigid(world), box), { min, max } = localOf(base);
  return { min: min.map((v, i) => v + numAt(after.min, i) - numAt(before.min, i)) as Vec3, max: max.map((v, i) => v + numAt(after.max, i) - numAt(before.max, i)) as Vec3 };
}
interface Dimension {
  id: string;
  label?: string;
  min: number;
  max: number;
  step: number;
  default: number
}
export interface ConfigSpace {
  axes: { id: string; values: string[] }[];
  dimensions: Dimension[]
}
export type Params = Record<string, string | number>;
export interface SizeRange { written: number; lowest: number; highest: number; first: number; last: number; step: number }
export interface Sample {
  key: string;
  params: Params;
  sizes?: Readonly<Record<string, SizeRange>>;
  family: string;
  label: string;
  code: string;
  evaluation: string;
  occIds: Set<string>;
  narration?: ReadonlyMap<string, Occurrence>
  without?: ReadonlySet<string> | undefined;
  seatsHash: string;
  seat(occId: string): Seat | undefined;
  reference?: Sample
}
type BuildPoint = { params: Params; config: Record<string, string>; sizes: Record<string, SizeRange> };
export const sameSample = (a: Sample, b: Sample): boolean => a === b || (a.key === b.key && (a.params === b.params
  || (Object.keys(a.params).length === Object.keys(b.params).length && Object.entries(a.params).every(([k, v]) => k in b.params && String(b.params[k]) === String(v)))));
export const modelsAt = <T extends { sample: Sample }>(models: readonly T[], samples: Iterable<Sample>): T[] => {
  const asked = new Set(samples), byKey = new Map<string, Sample[]>();
  for (const sample of asked) pushTo(byKey, sample.key, sample);
  return models.filter(({ sample }) => asked.has(sample) || byKey.get(sample.key)?.some(s => sameSample(s, sample)));
};

const bomRulesCache = new Map<string, { stamp: string, rules: BomRules }>()

export function rulesForProject(project: Pick<Project, 'dataset' | 'root'>): BomRules | null {
  try {
    const file = path.join(projectFolder(project.root, project.dataset), folderName('bomRules'))
    const stamp = fileStamp(file)
    if (stamp === 'missing') return null
    const cached = bomRulesCache.get(file)
    if (cached?.stamp === stamp) return cached.rules
    const rules = BomRules.fromDocument(JSON.parse(fs.readFileSync(file, 'utf8')))
    bomRulesCache.set(file, { stamp, rules })
    return rules
  } catch { return null }
}

const hardwareByProject = new WeakMap<Project, ReadonlySet<string>>();
export const hardwareOf = (project: Project): ReadonlySet<string> => memoWeak(hardwareByProject, project, () => {
  const volume = (occId: string): number => {
    const box = project.occ.get(occId)?.box;
    return box ? boxVolume(box) : Infinity;
  };
  const out = new Set<string>([...project.occ.values()].filter(o => o.fastener).map(o => o.occId));
  for (const connection of project.connections) {
    const fasteners = connection.members.filter(m => m.role === 'fastener').map(m => m.occId);
    if (!fasteners.length) continue;
    for (const f of fasteners) out.add(f);
    const largest = Math.max(...fasteners.map(volume));
    for (const m of connection.members) if ((m.role === 'threaded-into' || m.role === 'clamped') && volume(m.occId) <= largest && isLooseMember(project.connectionsOf, m.occId)) out.add(m.occId);
  }
  return out;
});
const heldBy = new WeakMap<Project, Map<string, string[]>>();
const partsAt = (project: Project, screw: string, ...roles: string[]): string[] => into(memoWeak(heldBy, project, () => new Map<string, string[]>()), `${screw} ${roles.join()}`, () => {
  const held = (project.connectionsOf?.get(screw) ?? []).filter(({ members }) => members.some(m => m.occId === screw && m.role === 'fastener')).flatMap(({ members }) => members.filter(m => roles.includes(m.role)));
  return [...new Set(held.flatMap(({ occId }) => hardwareOf(project).has(occId) || project.occ.get(occId)?.fastener ? [] : [occId]))];
});
export const clampedBy = (project: Project, screw: string): string[] => partsAt(project, screw, 'clamped');
const named = new WeakMap<Project, boolean>();
const namesScrews = (project: Project): boolean => memoWeak(named, project, () => [...project.occ.values()].some(({ fastener }) => fastener?.head));
export function cadOf(project: Project, parts: readonly string[], screw: boolean): Pick<Body, 'holds' | 'needs' | 'stud'> {
  const own = parts.flatMap(part => part.startsWith('occ|') ? part.slice(4) : []), stud = own.length > 0 && own.every(id => { const { fastener } = project.occ.get(id) ?? {}; return fastener ? !fastener.head : !screw && namesScrews(project); });
  const held = (from: readonly string[], ...roles: string[]): string[] => from.flatMap(id => partsAt(project, id, ...roles).map(part => `occ|${part}`));
  return { stud, holds: held(screw ? own : [], 'clamped'), needs: held(screw || own.length === 1 ? own : [], 'threaded-into', ...stud ? [] : ['clamped']) };
}
export interface ConnectionMember { occId: string; role: string }
export interface Connection {
  id: string;
  kind: string;
  status: string;
  members: ConnectionMember[];
  axis: Vec3 | null;
  pattern: string
}
export interface Project {
  dataset: string;
  root: string;
  occ: Map<string, Occurrence>;
  space: ConfigSpace;
  samples: Sample[];
  sceneAssets?: SceneAssetReference[];
  partners?: ReadonlyMap<string, Project>
  checkSamples: Map<string, Sample>;
  factsHash: string;
  connections: Connection[];
  connectionsOf: Map<string, Connection[]>
  contentHash: string;
  inputs: readonly string[];
  directionalHash?: string;
  background: Set<string>
}

interface RegistryRow {
  manifest?: string;
  base?: string;
  matrix?: string;
  lib?: string;
  sizes?: string
}
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const readOptionalJson = (file: string): unknown => fs.existsSync(file) ? readJson(file) : null;
export const sizeRecipeFile = (row: RegistryRow, root: string): string | null => {
  if (!row.sizes) return null;
  const file = path.join(rowFolder(row, root), row.sizes);
  if (row.sizes === folderName('sizeRecipe')) return file;
  return fs.existsSync(file) && rec(readJson(file))['format'] === SIZE_RECIPE_FORMAT ? file : null;
};
export function readSizes(recipeFile: string): unknown {
  if (!fs.existsSync(recipeFile)) throw new Error(`${recipeFile} is missing, and the project names it for its sizes`);
  return readJson(recipeFile);
}
const hashFiles = (files: readonly string[]): string => {
  const h = crypto.createHash('sha256');
  for (const file of files) h.update(file + '\0' + (fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'missing') + '\0');
  return h.digest('hex');
};
export const registryRow = (dataset: string): RegistryRow => requireDatasetRow(dataset);
export const rowFolder = (row: RegistryRow, root = BUILDER_ROOT): string => sourceFile(root, row.base || path.dirname(row.manifest ?? '') + '/');
export const matrixFileOf = (row: RegistryRow, root = BUILDER_ROOT): string => row.matrix ? sourceFile(root, row.matrix) : path.join(rowFolder(row, root), folderName('decisionTree'));

interface CoreModules {
  matrixBuildConfigs: (m: unknown) => Record<string, string>[];
  configCode: (m: unknown, c: unknown) => string;
  sizeKeyed: (axis: unknown) => boolean;
  hasGuide: (m: unknown, c: unknown) => boolean;
  partsLeftOut: (m: unknown, c: unknown) => Set<string>;
  duplicateParts: (m: unknown) => Set<string>;
  backgroundParts: (m: unknown) => Set<string>;
  applySizeKeys: (m: unknown, c: Record<string, string>, size: Record<string, number>) => boolean
}
let coreModules: Promise<CoreModules> | null = null;
const core = (root: string) => coreModules ??= (async () => {
  const [lanes, selection, dimensions] = await Promise.all(['build-lanes', 'matrix-selection-domain', 'dimensions'].map(name => import(pathToFileURL(path.join(root, 'core', name + '.js')).href))) as [Json, Json, Json];
  return { matrixBuildConfigs: lanes['matrixBuildConfigs'], configCode: lanes['configCode'], sizeKeyed: lanes['sizeKeyed'], hasGuide: lanes['hasGuide'], partsLeftOut: selection['partsLeftOut'], duplicateParts: selection['duplicateParts'], backgroundParts: selection['backgroundParts'], applySizeKeys: dimensions['applySizeKeys'] } as unknown as CoreModules;
})();

export const paramsKey = (params: Params): string => Object.keys(params).sort().map(id => `${id}=${params[id]}`).join(',');
const projects = new Map<string, { stamp: string; project: Project }>();
export const fileStamp = (file: string): string => {
  try {
    const s = fs.statSync(file);
    return `${s.size}|${s.mtimeMs}|${s.ctimeMs}|${s.ino}`;
  } catch {
    return 'missing';
  }
};
const stampOf = (files: string[]): string => files.map(file => `${file}:${fileStamp(file)}`).join('|');
const worldTexts = new WeakMap<Mat, string>();
const worldText = (world: Mat | undefined): string => world ? memoWeak(worldTexts, world, () => JSON.stringify(world)) : JSON.stringify(world);

export function* admittedOccurrences(sample: Sample): Iterable<string> {
  yield* sample.occIds;
  yield* sample.narration?.keys() ?? [];
}
export const sampleHasOccurrence = (sample: Sample, id: string): boolean => sample.occIds.has(id) || !!sample.narration?.has(id);
interface Lent { readonly narration?: Pick<ReadonlyMap<string, Occurrence>, 'get'> | undefined }
export const registrationOf = (sample: Lent, id: string): string => sample.narration?.get(id)?.narration?.descriptor ?? '';
export function bodiesOf(sample: Lent, ids: readonly string[]): string[][] {
  const out = new Map<string, string[]>();
  for (const id of ids) pushTo(out, registrationOf(sample, id), id);
  return [...out.values()];
}
export function withNarrationParticipants(sample: Sample, ids: Iterable<string>): Sample {
  const added = [...ids].filter(id => sample.narration?.has(id));
  return added.length ? { ...sample, occIds: new Set([...sample.occIds, ...added]) } : sample;
}
const placedSceneAssets = (references: SceneAssetReference[], params: Record<string, unknown> = {}) =>
  references.flatMap(({ id, descriptor, asset }) => sceneOccurrences(id, descriptor, asset, scenePlacementMatrix(descriptor.placement, params)));
const placedSeats = new WeakMap<Occurrence, Map<string, Occurrence>>();
function narrationSample(sample: Sample, references: SceneAssetReference[], occ: Map<string, Occurrence>): Sample {
  if (!references.length) return sample;
  const seats = new Map<string, Occurrence>();
  for (const part of placedSceneAssets(references, sample.params)) {
    if (sample.without?.has(sceneTarget(part.descriptor))) continue;
    const base = present(occ.get(part.occId), 'source occurrence');
    const world = effectiveMatrixMm({ ...part });
    const box = transformBox(world, present(base.local, 'source bounds'));
    seats.set(part.occId, into(memoWeak(placedSeats, base, () => new Map()), worldText(world), () => ({ ...base, world, box, center: boxCenter(box), fastener: fastenerAt(part.fastener, world), narration: { ...present(base.narration, 'source reference'), transform: part.sourceTransform } })));
  }
  const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(sample)) as Sample;
  out.narration = seats;
  out.seat = id => seats.get(id) ?? sample.seat(id);
  return lazySeatsHash(out, () => sha([...sample.occIds, ...seats.keys()].sort().map(id => id + ':' + worldText((seats.get(id) ?? sample.seat(id))?.world) + ';').join('')));
}
function lazySeatsHash(sample: Sample, compute: () => string): Sample {
  Object.defineProperty(sample, 'seatsHash', {
    enumerable: true, configurable: true, get(this: Sample) {
      const value = compute();
      Object.defineProperty(this, 'seatsHash', { value, enumerable: true, configurable: true, writable: true });
      return value;
    }
  });
  return sample;
}
export function withSceneAssetSeats(project: Project, sample: Sample): Sample {
  return project.sceneAssets?.length ? narrationSample(sample, project.sceneAssets, project.occ) : sample;
}

export function threadedNutFacts(occ: Map<string, Occurrence>, connections: readonly Connection[], connectionsOf: ReadonlyMap<string, readonly Connection[]>): void {
  const onto = new Map<string, { side: Vec3; from: string }[]>();
  for (const connection of connections) {
    const member = connection.members.find(m => m.role === 'fastener');
    const screw = member ? occ.get(member.occId) : undefined, head = screw?.fastener?.head;
    if (!screw?.fastener || !head) continue;
    const axis = screw.fastener.axis;
    for (const m of connection.members) {
      const nut = m.role === 'threaded-into' ? occ.get(m.occId) : undefined;
      if (!nut || nut.fastener || boxVolume(nut.box) > boxVolume(screw.box) || !isLooseMember(connectionsOf, m.occId) || offAxis(nut.center, screw.center, axis)) continue;
      pushTo(onto, m.occId, { side: alignedSide(head, axis, true), from: screw.name });
    }
  }
  for (const [id, sides] of onto) {
    const nut = occ.get(id), first = sides[0];
    if (nut && first && sides.every(x => dot(x.side, first.side) > 1 - 1e-3)) nut.fastener = { axis: first.side, head: null, threadedOnto: first.from };
  }
}

function inferHeadFacts(occ: Map<string, Occurrence>, connections: readonly Connection[], connectionsOf: ReadonlyMap<string, readonly Connection[]>): void {
  const implied = new Map<string, { side: Vec3; from: string }[]>();
  const byHost = new Map<string, string[]>();
  for (const connection of connections) {
    const fastener = connection.members.find(m => m.role === 'fastener');
    const head = fastener ? occ.get(fastener.occId)?.fastener?.head : null;
    if (!fastener || !head) continue;
    for (const m of connection.members) {
      if (m.role !== 'threaded-into') continue;
      pushTo(byHost, m.occId, fastener.occId);
      const fact = occ.get(m.occId)?.fastener;
      if (fact && !fact.head && !fact.inferredHead) pushTo(implied, m.occId, { side: alignedSide(head, fact.axis), from: occ.get(fastener.occId)?.name ?? fastener.occId });
    }
  }
  const apply = (fact: FastenerFact | undefined | null, sides: readonly { side: Vec3; from: string }[], suffix: string): void => {
    const first = sides[0];
    if (!fact || !first || !sides.every(x => dot(x.side, first.side) > 0)) return;
    fact.inferredHead = first.side;
    fact.headFrom = `the head side of ${first.from}, ${suffix}`;
  };
  for (const [id, sides] of implied) apply(occ.get(id)?.fastener, sides, 'which threads into it');
  for (const connection of connections) {
    const fastener = connection.members.find(m => m.role === 'fastener');
    const part = fastener ? occ.get(fastener.occId) : undefined;
    const fact = part?.fastener;
    if (!part || !fact || fact.head || fact.inferredHead) continue;
    const sides: { side: Vec3; from: string }[] = [];
    for (const host of connection.members.filter(m => m.role === 'threaded-into')) {
      for (const screwId of byHost.get(host.occId) ?? []) {
        const screw = occ.get(screwId), head = screw?.fastener?.head;
        if (!screw || !head || Math.abs(Math.abs(dot(screw.fastener?.axis ?? [0, 0, 0], fact.axis)) - 1) > 1e-3 || offAxis(screw.center, part.center, fact.axis)) continue;
        sides.push({ side: alignedSide(head, fact.axis), from: screw.name });
      }
    }
    apply(fact, sides, 'on its axis');
  }
  threadedNutFacts(occ, connections, connectionsOf);
}

function fastenerAt(fact: unknown, world: Mat): FastenerFact | null {
  if (!isRecord(fact)) return null;
  const axis = asVec3(fact['axis']), head = asVec3(fact['head']);
  return axis ? { axis: unit(transformDir(world, axis)), head: head ? unit(transformDir(world, head)) : null } : null;
}

const loading = new Map<string, Promise<Project>>();
export function loadProject(dataset: string, root = BUILDER_ROOT): Promise<Project> {
  const key = dataset + '@' + root, pending = loading.get(key);
  if (pending) return pending;
  const load = loadProjectNow(dataset, root).finally(() => loading.delete(key));
  loading.set(key, load);
  return load;
}

async function loadProjectNow(dataset: string, root: string): Promise<Project> {
  const row = registryRow(dataset);
  const manifestFile = sourceFile(root, str(row.manifest));
  const base = rowFolder(row, root);
  const matrixFile = matrixFileOf(row, root);
  const factsFile = factsFileOf(root, dataset);
  const directionalFile = directionalFileOf(root, dataset);
  const bboxFile = path.join(base, 'derived', 'bbox_index.json');
  const recipeFile = sizeRecipeFile(row, root);
  const declarationsFile = path.join(storePaths(dataset, root).dir, 'deflections.json');
  const sceneAssets = projectSceneAssets(root, base);
  if (sceneAssets.references.some(reference => reference.descriptor.placement)) await (await import('../plugin_runtime.ts')).ensureNodePluginsLoaded();
  const files = [...new Set([manifestFile, matrixFile, factsFile, declarationsFile, bboxFile, ...(recipeFile ? [recipeFile] : []), projectFile(root, dataset, 'smartObjects'), ...sceneAssets.files, ...sceneAssets.partnerFiles])], inputs = [...files, directionalFile];
  const stamp = stampOf(inputs);
  const cacheKey = dataset + '@' + root;
  const known = projects.get(cacheKey);
  if (known && known.stamp === stamp) return known.project;

  const contentHash = hashFiles(files);
  const manifest = readJson(manifestFile);
  const parts: Json[] = Object.values(rec(manifest)).flatMap(v => arr(v, 'parts') as Json[]);
  const geometries = rec(readOptionalJson(bboxFile), 'geometries');
  const facts = readOptionalJson(factsFile);
  const fastenerGeoms = rec(rec(rec(facts, 'parts'), 'fasteners'), 'geometries');
  const directionalGeoms = rec(readOptionalJson(directionalFile), 'geometries');
  const names = componentNames(parts.map(part => componentBaseName(str(part['comp']) || str(part['name'])) || str(part['name'])));
  const declared = expandDeclarations(readDeclarations(declarationsFile).declarations, names).facts;

  const occ = new Map<string, Occurrence>();
  for (const part of parts) {
    const occId = str(part['occId']);
    if (!occId) continue;
    const geomId = str(part['geomId']), world = effectiveMatrixMm(part);
    const bounds = arr(geometries[geomId], 'bounds');
    const lo = asVec3(bounds[0]);
    const hi = asVec3(bounds[1]);
    const box = transformBox(world, lo && hi ? { min: lo, max: hi } : { min: [0, 0, 0], max: [0, 0, 0] });
    const segments = str(part['path']).split('+').filter(Boolean);
    const name = componentBaseName(str(part['comp']) || str(part['name'])) || str(part['name']);
    const turned = rec(directionalGeoms[geomId]);
    const localAxis = asVec3(turned['axis']);
    const localTrailing = asVec3(turned['trailing']);
    const directional = localAxis && localTrailing ? { axis: unit(transformDir(world, localAxis)), trailing: unit(transformDir(world, localTrailing)), ...(typeof turned['leadingRadius'] === 'number' ? { leadingRadius: turned['leadingRadius'] } : {}) } : null;
    occ.set(occId, {
      key: 'occ|' + occId, occId, geomId, name, path: segments, ...(directional ? { directional } : {}), scope: scopeOf(segments),
      world, box, ...(lo && hi ? { local: { min: lo, max: hi } } : {}), center: boxCenter(box), fastener: fastenerAt(fastenerGeoms[geomId], world),
      deflection: deflectionFact([str(part['comp']), str(part['name'])].filter(Boolean), declared),
    });
  }

  const connections: Connection[] = [], connectionsOf = new Map<string, Connection[]>();
  for (const raw of arr(rec(facts, 'connections'), 'connections').filter(isRecord)) {
    const members = arr(raw, 'members').filter(isRecord).map(m => ({ occId: str(m['occ']).replace(/^occ\|/, ''), role: str(m['role']) })).filter(m => occ.has(m.occId));
    if (members.length < 2) continue;
    const connection: Connection = { id: str(raw['id']), kind: str(raw['kind']), status: str(raw['status']), members, axis: asVec3(rec(raw, 'measured')['axis']), pattern: str(raw['pattern']) };
    connections.push(connection);
    for (const m of members) pushTo(connectionsOf, m.occId, connection);
  }
  inferHeadFacts(occ, connections, connectionsOf);

  const matrix = readJson(matrixFile);
  const lib = await core(root);
  const { space, samples: points } = configurationOf(matrix, recipeFile && readSizes(recipeFile), lib);
  const staticSeat = (id: string): Seat | undefined => occ.get(id);
  const allIds = [...occ.keys()], sortedIds = [...allIds].sort();
  const seatText = new Map(sortedIds.map(id => [id, id + ':' + worldText(occ.get(id)?.world) + ';']));
  const samples: Sample[] = points.flatMap(({ params, config, sizes }) => {
    if (!lib.hasGuide(matrix, config)) return [];
    const excluded = Object.keys(config).length ? lib.partsLeftOut(matrix, config) : lib.duplicateParts(matrix), occIds = new Set(excluded.size ? allIds.filter(id => !excluded.has(id)) : allIds);
    return lazySeatsHash({
      key: paramsKey(params), params, sizes, family: familyOf(space, params), label: pointLabel(space, params), code: [lib.configCode(matrix, config), ...space.dimensions.map(d => params[d.id])].filter(part => part !== '').join('-'),
      evaluation: Object.keys(config).length ? Object.entries(config).map(([k, v]) => `${k}=${v}`).join(',') : 'manifest',
      occIds, without: new Set([...excluded].filter(name => name.includes('|'))), seatsHash: '', seat: staticSeat,
    }, () => sha(sortedIds.filter(id => occIds.has(id)).map(id => seatText.get(id)).join('')));
  });
  for (const part of placedSceneAssets(sceneAssets.references)) {
    if (occ.has(part.occId)) throw new Error(`scene occurrence ${part.occId} collides with the physical inventory`);
    const world = effectiveMatrixMm({ ...part });
    const [lo, hi] = part.bounds;
    const box = transformBox(world, { min: lo, max: hi });
    const segments = [part.descriptor, ...part.path.split('+')];
    occ.set(part.occId, { key: 'occ|' + part.occId, occId: part.occId, geomId: part.geomId, name: part.name, path: segments, scope: scopeOf(segments), world, box, local: { min: lo, max: hi }, center: boxCenter(box), fastener: fastenerAt(part.fastener, world), deflection: null, narration: { descriptor: part.descriptor, source: part.assetSource ?? { project: str(part.project), occId: part.id }, path: part.path, transform: part.sourceTransform } });
  }
  for (let i = 0; i < samples.length; i++) samples[i] = narrationSample(present(samples[i], 'sample'), sceneAssets.references, occ);
  const partners = new Map<string, Project>();
  for (const id of new Set(sceneAssets.references.flatMap(ref => ref.asset.project ?? []))) partners.set(id, await loadProject(id, root));
  const project: Project = { dataset, root, occ, space, samples, checkSamples: new Map(samples.map(sample => [sample.family, sample])), factsHash: hashFiles([factsFile, declarationsFile]), connections, connectionsOf, contentHash, inputs, background: lib.backgroundParts(matrix), sceneAssets: sceneAssets.references, partners, directionalHash: fs.existsSync(directionalFile) ? sha(fs.readFileSync(directionalFile)) : 'missing' };
  projects.set(cacheKey, { stamp, project });
  return project;
}

export function sizeRanges(dimensions: readonly MatrixDimension[], drawn: Json, config: Readonly<Record<string, string>>): Record<string, SizeRange> {
  return Object.fromEntries(dimensions.flatMap((dimension): [string, SizeRange][] => {
    const { id, min: first, max: last, step } = dimension, { min: lowest, max: highest } = effectiveDimension(dimension, config), written = Object.hasOwn(drawn, id) ? drawn[id] : undefined;
    return typeof written === 'number' && highest > lowest && step > 0 && dimensionApplies(dimension, config) ? [[id, { written, lowest, highest, first, last, step }]] : [];
  }));
}
function configurationOf(matrix: unknown, recipe: unknown, lib: CoreModules): { space: ConfigSpace; samples: BuildPoint[] } {
  const numbers = (raw: Json): Record<'min' | 'max' | 'step' | 'default', number> => ({ min: Number(raw['min']), max: Number(raw['max']), step: Number(raw['step']), default: Number(raw['default']) });
  const dimensions = arr(matrix, 'dimensions').filter(isRecord).flatMap((raw): Dimension[] => typeof raw['id'] === 'string' && Object.values(numbers(raw)).every(Number.isFinite) ? [{ id: raw['id'], ...(typeof raw['label'] === 'string' ? { label: raw['label'] } : {}), ...numbers(raw) }] : []);
  const axes = arr(matrix, 'axes').filter(isRecord).filter(axis => !lib.sizeKeyed(axis)).map(a => ({ id: str(a['id']), values: arr(a, 'values').filter(isRecord).map(v => str(v['code'])) })).filter(a => a.id);
  const ranged = arr(matrix, 'dimensions').filter(isRecord).flatMap((raw): MatrixDimension[] => dimensions.some(({ id }) => id === raw['id']) ? [{ ...raw, ...numbers(raw), id: str(raw['id']) }] : []);
  const sizes = { axis: str(rec(recipe)['axis']), families: rec(recipe, 'families') };
  const samples = new Map<string, BuildPoint>();
  const builds = lib.matrixBuildConfigs(matrix);
  for (const build of builds.length ? builds : [{}]) {
    const config: Record<string, string> = { ...build }, family = recipeFamily(sizes, config);
    const drawn = family ? rec(sizes.families[family], 'size') : {}, size = Object.fromEntries(dimensions.map(d => [d.id, Number(drawn[d.id] ?? d.default)]));
    lib.applySizeKeys(matrix, config, size);
    const params = { ...Object.fromEntries(axes.map(({ id }) => [id, config[id] ?? ''])), ...size };
    into(samples, paramsKey(params), () => ({ params, config, sizes: sizeRanges(ranged, drawn, config) }));
  }
  return { space: { axes, dimensions }, samples: [...samples.values()] };
}

const familyOf = (space: ConfigSpace, params: Params): string => space.axes.map(axis => `${axis.id}=${params[axis.id] ?? ''}`).join(',') || 'all';
const pointLabel = (space: ConfigSpace, params: Params, fallback = 'All'): string =>
  [space.axes.map(a => String(params[a.id] ?? '')).join(' '), space.dimensions.map(d => String(params[d.id] ?? d.default)).join('x')].filter(Boolean).join(' ') || fallback;


export const familyLabel = (family: string): string => family === 'all' ? 'all' : family.split(',').map(kv => kv.split('=')[1] ?? kv).join(' ');

export function pickSamples(project: Project, wanted: unknown): Sample[] {
  if (wanted === undefined || wanted === null || wanted === 'all') return project.samples;
  const out: Sample[] = [], known = project.samples.map(s => s.label).join(', ');
  const ids = [...project.space.axes.map(a => a.id), ...project.space.dimensions.map(d => d.id)];
  for (const item of Array.isArray(wanted) ? wanted : [wanted]) {
    let params: Params | null = null;
    if (isRecord(item)) params = Object.fromEntries(Object.entries(item).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)]));
    else if (typeof item === 'string' && /^[\w-]+=[^,=]+(,[\w-]+=[^,=]+)*$/.test(item)) {
      params = Object.fromEntries(item.split(',').map(kv => {
        const [k = '', v = ''] = kv.split('=');
        return [k, v !== '' && Number.isFinite(Number(v)) ? Number(v) : v];
      }));
    }
    let matches: Sample[];
    if (params) {
      const p = params, unknownIds = Object.keys(p).filter(k => !ids.includes(k));
      if (unknownIds.length) throw new Error(`${unknownIds.join(', ')} ${unknownIds.length > 1 ? 'are not parameters' : 'is not a parameter'} of ${project.dataset} (parameters: ${ids.join(', ')})`);
      matches = project.samples.filter(s => Object.entries(p).every(([k, v]) => String(s.params[k]) === String(v)));
    } else {
      const text = String(item).toLowerCase(), sizes = project.space.dimensions.length, choices = (code: string): string => sizes ? code.split('-').slice(0, -sizes).join('-') : code;
      matches = project.samples.filter(s => [s.key, s.label, s.code, choices(s.code)].some(name => name.toLowerCase() === text)
        || project.space.axes.some(a => String(s.params[a.id]).toLowerCase() === text));
    }
    if (!matches.length) throw new Error(`no configuration of ${project.dataset} is ${typeof item === 'string' ? item : JSON.stringify(item)} (samples: ${known})`);
    for (const s of matches) if (!out.includes(s)) out.push(s);
  }
  return out;
}
