import { present } from '../checked.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Mat } from '../numeric.ts';
import { effectiveMatrixMm } from '../../pipeline/placement.ts';
import { deflectionFact, deflectionPathFor, directionalFileOf, factsFileOf, partFactsDir } from '../part_facts.ts';
import { requireDatasetRow } from '../dataset_documents.ts';
import { folderName, sourceFile } from '../project_files.ts';
import { componentNames, expandDeclarations, readDeclarations } from './declarations.ts';
import { storePaths } from './store.ts';
import { omissionsFile, omittedOccurrences, readOmissions } from './omissions.ts';
import type { SceneAssetReference } from '../scene_assets.ts';
import { projectSceneAssets, placedSceneAssets } from '../scene_assets.ts';
import type { DeflectionFact } from '../part_facts.ts';
import { componentBaseName } from '../studio_geometry_meshes.ts';
import type { Box, Vec3 } from './vec.ts';
import { add, asVec3, boxCenter, dot, invertRigid, len, sub, transformBox, transformDir, unit } from './vec.ts';
import type { Evaluation, EvaluatorSpec } from './evaluate.ts';
import { evaluatorSpec, listEvaluations, readEvaluation } from './evaluate.ts';

export const BUILDER_ROOT = path.resolve(import.meta.dirname, '..', '..');

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const sha = (data: string | Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');

interface FastenerFact {
  axis: Vec3
  head: Vec3 | null
  inferredHead?: Vec3
  headFrom?: string
  threadedOnto?: string
}
interface DirectionalFact { axis: Vec3; trailing: Vec3; leadingRadius?: number }
export interface Occurrence {
  key: string
  occId: string
  geomId: string
  name: string
  path: string[]
  scope: string[]
  world: Mat
  box: Box
  local?: Box
  center: Vec3
  fastener: FastenerFact | null
  directional?: DirectionalFact | null
  deflection: DeflectionFact | null
  narration?: {descriptor:string; source:{file:string;sha256:string}; path:string;transform:number[]}
}
export interface Seat { world: Mat; box: Box; local?: Box; center: Vec3; fastener: FastenerFact | null; directional?: DirectionalFact | null }
export function resizedSeat(base: Seat, box: Box, shift: Vec3): Seat {
  const world = base.world.map((row, i) => i < 3 ? row.map((v, j) => j === 3 ? v + (shift[i] ?? 0) : v) : [...row]);
  const before = transformBox(invertRigid(base.world), base.box), after = transformBox(invertRigid(world), box);
  const bounds = base.local ?? before;
  const local: Box = {
    min: bounds.min.map((v, i) => v + present(after.min[i],'required scene asset value') - present(before.min[i],'required scene asset value')) as Vec3,
    max: bounds.max.map((v, i) => v + present(after.max[i],'required scene asset value') - present(before.max[i],'required scene asset value')) as Vec3,
  };
  return { world, box, local, center: boxCenter(box), fastener: base.fastener, ...(base.directional ? { directional: base.directional } : {}) };
}
interface Dimension { id: string; label?: string; min: number; max: number; step: number; default: number }
export interface ConfigSpace { axes: { id: string; values: string[] }[]; dimensions: Dimension[]; source: 'declared' | 'matrix' }
export type Params = Record<string, string | number>;
export interface Sample {
  key: string
  params: Params
  family: string
  label: string
  code: string
  evaluation: string
  occIds: Set<string>
  narration?: ReadonlyMap<string,Occurrence>
  seatsHash: string
  seat(occId: string): Seat | undefined
  stored: boolean
  reference?: Sample
  geometry?: { step: string; solids: Map<string, string[]>; boxes: Map<string, Box[]>; offset: Vec3; residualMm: number; reference: string; unmapped: string[]; deviations: { part: string; gapMm: number }[] }
}
export const sameSample = (a: Sample, b: Sample): boolean => a === b || (a.key === b.key && (a.params === b.params
  || (Object.keys(a.params).length === Object.keys(b.params).length && Object.entries(a.params).every(([k, v]) => k in b.params && String(b.params[k]) === String(v)))));
export const modelsAt = <T extends { sample: Sample }>(models: readonly T[], samples: Iterable<Sample>): T[] => { const asked = [...samples]; return models.filter(m => asked.some(s => sameSample(s, m.sample))); };
export function isCheckedSample(project: Pick<Project, 'checkSamples'>, sample: Sample): boolean {
  const checked = project.checkSamples.get(sample.family);
  if (checked && sample.key) return checked.key === sample.key;
  return [...project.checkSamples.values()].some(candidate => sameSample(candidate, sample) || (!!sample.key && candidate.key === sample.key));
}

interface FamilyReference { family: string; sample: Sample; evaluation: Evaluation; byNumber: Map<string, string>; offset: Vec3; residualMm: number; deviations: { part: string; gapMm: number }[] }
const hardwareByProject = new WeakMap<Project, ReadonlySet<string>>();
export function hardwareOf(project: Project): ReadonlySet<string> {
  const known = hardwareByProject.get(project);
  if (known) return known;
  const volume = (occId: string): number => {
    const box = project.occ.get(occId)?.box;
    return box ? (box.max[0] - box.min[0]) * (box.max[1] - box.min[1]) * (box.max[2] - box.min[2]) : Infinity;
  };
  const out = new Set<string>([...project.occ.values()].filter(o => o.fastener).map(o => o.occId));
  for (const connection of project.connections) {
    const fasteners = connection.members.filter(m => m.role === 'fastener').map(m => m.occId);
    if (!fasteners.length) continue;
    for (const f of fasteners) out.add(f);
    const largest = Math.max(...fasteners.map(volume));
    const loose = (occId: string): boolean => (project.connectionsOf.get(occId) ?? []).every(c => c.members.every(x => x.occId !== occId || x.role === 'threaded-into' || x.role === 'clamped'));
    for (const m of connection.members) if ((m.role === 'threaded-into' || m.role === 'clamped') && volume(m.occId) <= largest && loose(m.occId)) out.add(m.occId);
  }
  hardwareByProject.set(project, out);
  return out;
}
export interface ConnectionMember { occId: string; role: string }
export interface Connection { id: string; kind: string; status: string; members: ConnectionMember[]; axis: Vec3 | null; pattern: string }
export interface Project {
  dataset: string
  projectId: string
  root: string
  occ: Map<string, Occurrence>
  space: ConfigSpace
  samples: Sample[]
  sceneAssets?: SceneAssetReference[]
  checkSamples: Map<string, Sample>
  evaluator: EvaluatorSpec | null
  deflectionFile: string
  factsHash: string
  connections: Connection[]
  connectionsOf: Map<string, Connection[]>
  contentHash: string
  directionalHash?: string
  references: Map<string, FamilyReference>
  omitted: Set<string>
}

interface RegistryRow { project?: string; manifest?: string; base?: string; matrix?: string; seq?: string; lib?: string }

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function registryRow(dataset: string, root = BUILDER_ROOT): RegistryRow {
  return requireDatasetRow(root, dataset);
}

export function rowFolder(row: RegistryRow, root = BUILDER_ROOT): string { return sourceFile(root, row.base || path.dirname(row.manifest ?? '') + '/'); }
export function matrixFileOf(row: RegistryRow, root = BUILDER_ROOT): string { return row.matrix ? sourceFile(root, row.matrix) : path.join(rowFolder(row, root), folderName('decisionTree')); }

let coreModules: Promise<{ matrixBuildConfigs: (m: unknown) => Record<string, string>[]; configCode: (m: unknown, c: unknown) => string; buildConfigLabel: (m: unknown, c: unknown) => string; matrixExclusion: (m: unknown, c: unknown) => { excludedOccurrenceIds: Set<string> }; cellsSelected:(cells:unknown,config:unknown)=>boolean }> | null = null;
function core(root: string) {
  coreModules ??= (async () => {
    const lanes = await import(pathToFileURL(path.join(root, 'core', 'build-lanes.js')).href) as Json;
    const selection = await import(pathToFileURL(path.join(root, 'core', 'matrix-selection-domain.js')).href) as Json;
    return {
      matrixBuildConfigs: lanes['matrixBuildConfigs'] as (m: unknown) => Record<string, string>[],
      configCode: lanes['configCode'] as (m: unknown, c: unknown) => string,
      buildConfigLabel: lanes['buildConfigLabel'] as (m: unknown, c: unknown) => string,
      matrixExclusion: selection['matrixExclusion'] as (m: unknown, c: unknown) => { excludedOccurrenceIds: Set<string> },
      cellsSelected: selection['cellsSelected'] as (cells:unknown, config:unknown)=>boolean,
    };
  })();
  return coreModules;
}

export const paramsKey = (params: Params): string => Object.keys(params).sort().map(id => `${id}=${params[id]}`).join(',');

const projects = new Map<string, { stamp: string; project: Project }>();

export const fileStamp = (file: string): string => { try { const s = fs.statSync(file); return `${s.size}|${s.mtimeMs}|${s.ctimeMs}|${s.ino}`; } catch { return 'missing'; } };
const stampOf = (files: string[]): string => files.map(file => `${file}:${fileStamp(file)}`).join('|');

const worldTexts = new WeakMap<Mat, string>();
function worldText(world: Mat | undefined): string {
  if (!world) return JSON.stringify(world);
  let text = worldTexts.get(world);
  if (text === undefined) { text = JSON.stringify(world); worldTexts.set(world, text); }
  return text;
}

export function* admittedOccurrences(sample:Sample):Iterable<string>{
  yield* sample.occIds;yield* sample.narration?.keys()??[];
}
export const sampleHasOccurrence=(sample:Sample,id:string):boolean=>sample.occIds.has(id)||!!sample.narration?.has(id);
export const registrationOf=(sample:Sample,id:string):string=>sample.narration?.get(id)?.narration?.descriptor??'';
export function bodiesOf(sample:Sample,ids:readonly string[]):string[][]{
  const out=new Map<string,string[]>();
  for(const id of ids){const key=registrationOf(sample,id);out.set(key,[...(out.get(key)??[]),id]);}
  return [...out.values()];
}
export function withNarrationParticipants(sample:Sample,ids:Iterable<string>):Sample{
  const added=[...ids].filter(id=>sample.narration?.has(id));
  return added.length?{...sample,occIds:new Set([...sample.occIds,...added])}:sample;
}
function narrationSample(sample:Sample,references:SceneAssetReference[],occ:Map<string,Occurrence>,selected:(cells:unknown,config:unknown)=>boolean):Sample{
  if(!references.length) return sample;
  const seats=new Map<string,Occurrence>();
  const cells=new Map(references.map(ref=>[ref.id,ref.descriptor.buildCells]));
  for(const part of placedSceneAssets(references,sample.params)){
    const admission=cells.get(part.descriptor);if(admission&&!selected(admission,sample.params))continue;
    const base=present(occ.get(part.occId),'source occurrence'),world=effectiveMatrixMm({...part}),box=transformBox(world,present(base.local,'source bounds'));
    seats.set(part.occId,{...base,world,box,center:boxCenter(box),fastener:fastenerAt(part.fastener,world),narration:{...present(base.narration,'source reference'),transform:part.sourceTransform}});
  }
  const out=Object.defineProperties({},Object.getOwnPropertyDescriptors(sample)) as Sample;
  out.narration=seats;out.seat=id=>seats.get(id)??sample.seat(id);
  return lazySeatsHash(out,()=>{
    const hash=crypto.createHash('sha256');
    hash.update([...sample.occIds,...seats.keys()].sort().map(id=>id+':'+worldText((seats.get(id)??sample.seat(id))?.world)+';').join(''));
    return hash.digest('hex');
  });
}
function lazySeatsHash(sample:Sample,compute:()=>string):Sample{
  Object.defineProperty(sample,'seatsHash',{enumerable:true,configurable:true,get(this:Sample){const value=compute();Object.defineProperty(this,'seatsHash',{value,enumerable:true,configurable:true,writable:true});return value;}});
  return sample;
}
export async function withSceneAssetSeats(project:Project,sample:Sample):Promise<Sample>{
  if(!project.sceneAssets?.length)return sample;
  return narrationSample(sample,project.sceneAssets??[],project.occ,(await core(project.root)).cellsSelected);
}

export function threadedNutFacts(occ: Map<string, Occurrence>, connections: readonly Connection[], connectionsOf: ReadonlyMap<string, readonly Connection[]>): void {
  const volume = (o: Occurrence): number => (o.box.max[0] - o.box.min[0]) * (o.box.max[1] - o.box.min[1]) * (o.box.max[2] - o.box.min[2]);
  const onto = new Map<string, { side: Vec3; from: string }[]>();
  for (const connection of connections) {
    const member = connection.members.find(m => m.role === 'fastener');
    const screw = member ? occ.get(member.occId) : undefined, head = screw?.fastener?.head;
    if (!screw?.fastener || !head) continue;
    const axis = screw.fastener.axis;
    for (const m of connection.members) {
      const nut = m.role === 'threaded-into' ? occ.get(m.occId) : undefined;
      if (!nut || nut.fastener || volume(nut) > volume(screw)) continue;
      if (!(connectionsOf.get(m.occId) ?? []).every(c => c.members.every(x => x.occId !== m.occId || x.role === 'threaded-into' || x.role === 'clamped'))) continue;
      const off = sub(nut.center, screw.center), along = dot(off, axis);
      if (len(sub(off, [axis[0] * along, axis[1] * along, axis[2] * along])) > 0.5) continue;
      onto.set(m.occId, [...(onto.get(m.occId) ?? []), { side: dot(head, axis) >= 0 ? [-axis[0], -axis[1], -axis[2]] : [...axis] as Vec3, from: screw.name }]);
    }
  }
  for (const [id, sides] of onto) {
    const nut = occ.get(id), first = sides[0];
    if (!nut || !first || !sides.every(x => dot(x.side, first.side) > 1 - 1e-3)) continue;
    nut.fastener = { axis: first.side, head: null, threadedOnto: first.from };
  }
}

function fastenerAt(fact:unknown,world:Mat):FastenerFact|null{
  if(!isRecord(fact)) return null;
  const axis=asVec3(fact['axis']),head=asVec3(fact['head']);
  return axis?{axis:unit(transformDir(world,axis)),head:head?unit(transformDir(world,head)):null}:null;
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
  const row = registryRow(dataset, root);
  const manifestFile = sourceFile(root, str(row.manifest));
  const base = rowFolder(row, root);
  const matrixFile = matrixFileOf(row, root);
  const factsFile = factsFileOf(root, dataset);
  const directionalFile = directionalFileOf(root, dataset);
  const deflectionFile = process.env['JOINS_DEFLECTION_FILE'] || deflectionPathFor(manifestFile);
  const bboxFile = path.join(base, 'derived', 'bbox_index.json');
  const configurationFile = path.join(partFactsDir(root, dataset), 'configuration.json');
  const evaluations = listEvaluations(root, dataset);
  const declarationsFile = path.join(storePaths(dataset, root).dir, 'deflections.json');
  const omissionFile = omissionsFile(dataset, root);
  const sceneAssets = projectSceneAssets(root,base);
  const files = [manifestFile, matrixFile, factsFile, declarationsFile, deflectionFile, bboxFile, configurationFile, omissionFile, ...evaluations.map(e => e.measure), ...sceneAssets.files];
  const stamp = stampOf([...files, directionalFile]);
  const known = projects.get(dataset + '@' + root);
  if (known && known.stamp === stamp) return known.project;

  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(file + '\0' + (fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'missing') + '\0');
  const contentHash = hash.digest('hex');

  const manifest = readJson(manifestFile);
  const parts: Json[] = [];
  if (isRecord(manifest)) for (const variant of Object.values(manifest)) if (isRecord(variant) && Array.isArray(variant['parts'])) parts.push(...(variant['parts'] as Json[]));
  const bbox = fs.existsSync(bboxFile) ? readJson(bboxFile) : null;
  const geometries = isRecord(bbox) && isRecord(bbox['geometries']) ? bbox['geometries'] : {};
  const facts = fs.existsSync(factsFile) ? readJson(factsFile) : null;
  const factParts = isRecord(facts) && isRecord(facts['parts']) ? facts['parts'] : {};
  const fastenerDoc = isRecord(factParts['fasteners']) ? factParts['fasteners'] : {};
  const fastenerGeoms = isRecord(fastenerDoc['geometries']) ? fastenerDoc['geometries'] : {};
  const directionalDoc = fs.existsSync(directionalFile) ? readJson(directionalFile) : null;
  const directionalGeoms = isRecord(directionalDoc) && isRecord(directionalDoc['geometries']) ? directionalDoc['geometries'] : {};
  const names = componentNames(parts.map(part => componentBaseName(str(part['comp']) || str(part['name'])) || str(part['name'])));
  const declared = expandDeclarations(readDeclarations(declarationsFile, deflectionFile).declarations, names).facts;

  const occ = new Map<string, Occurrence>();
  for (const part of parts) {
    const occId = str(part['occId']);
    if (!occId) continue;
    const geomId = str(part['geomId']);
    const world = effectiveMatrixMm(part);
    const geometry = geometries[geomId];
    const bounds = isRecord(geometry) && Array.isArray(geometry['bounds']) ? geometry['bounds'] as unknown[] : null;
    const lo = bounds ? asVec3(bounds[0]) : null, hi = bounds ? asVec3(bounds[1]) : null;
    const box = lo && hi ? transformBox(world, { min: lo, max: hi }) : transformBox(world, { min: [0, 0, 0], max: [0, 0, 0] });
    const segments = str(part['path']).split('+').filter(Boolean);
    const name = componentBaseName(str(part['comp']) || str(part['name'])) || str(part['name']);
    const fact = fastenerGeoms[geomId];
    const fastener=fastenerAt(fact,world);
    const turned = directionalGeoms[geomId];
    const localAxis = isRecord(turned) ? asVec3(turned['axis']) : null, localTrailing = isRecord(turned) ? asVec3(turned['trailing']) : null;
    const leading = isRecord(turned) && typeof turned['leadingRadius'] === 'number' ? { leadingRadius: turned['leadingRadius'] } : {};
    const directional = localAxis && localTrailing ? { axis: unit(transformDir(world, localAxis)), trailing: unit(transformDir(world, localTrailing)), ...leading } : null;
    occ.set(occId, {
      key: 'occ|' + occId, occId, geomId, name, path: segments, ...(directional ? { directional } : {}),
      scope: segments.slice(0, -1).map(segment => segment.replace(/:\d+$/, '').toLowerCase()),
      world, box, ...(lo && hi ? { local: { min: lo, max: hi } } : {}), center: boxCenter(box), fastener,
      deflection: deflectionFact([str(part['comp']), str(part['name'])].filter(Boolean), declared),
    });
  }

  const connections: Connection[] = [];
  const connectionDoc = isRecord(facts) && isRecord(facts['connections']) ? facts['connections'] : {};
  for (const raw of Array.isArray(connectionDoc['connections']) ? connectionDoc['connections'] as unknown[] : []) {
    if (!isRecord(raw)) continue;
    const members = (Array.isArray(raw['members']) ? raw['members'] as unknown[] : []).filter(isRecord)
      .map(member => ({ occId: str(member['occ']).replace(/^occ\|/, ''), role: str(member['role']) }))
      .filter(member => occ.has(member.occId));
    if (members.length < 2) continue;
    const measured = isRecord(raw['measured']) ? raw['measured'] : {};
    connections.push({ id: str(raw['id']), kind: str(raw['kind']), status: str(raw['status']), members, axis: asVec3(measured['axis']), pattern: str(raw['pattern']) });
  }
  const connectionsOf = new Map<string, Connection[]>();
  for (const connection of connections) for (const member of connection.members) {
    const list = connectionsOf.get(member.occId) ?? [];
    list.push(connection);
    connectionsOf.set(member.occId, list);
  }

  const implied = new Map<string, { side: Vec3; from: string }[]>();
  for (const connection of connections) {
    const fastener = connection.members.find(m => m.role === 'fastener');
    const head = fastener ? occ.get(fastener.occId)?.fastener?.head : null;
    if (!fastener || !head) continue;
    for (const m of connection.members) {
      const fact = m.role === 'threaded-into' ? occ.get(m.occId)?.fastener : null;
      if (!fact || fact.head || fact.inferredHead) continue;
      const side: Vec3 = dot(head, fact.axis) >= 0 ? [...fact.axis] as Vec3 : [-fact.axis[0], -fact.axis[1], -fact.axis[2]];
      implied.set(m.occId, [...(implied.get(m.occId) ?? []), { side, from: occ.get(fastener.occId)?.name ?? fastener.occId }]);
    }
  }
  for (const [id, sides] of implied) {
    const fact = occ.get(id)?.fastener;
    const first = sides[0];
    if (!fact || !first || !sides.every(x => dot(x.side, first.side) > 0)) continue;
    fact.inferredHead = first.side;
    fact.headFrom = `the head side of ${first.from}, which threads into it`;
  }
  const byHost = new Map<string, string[]>();
  for (const connection of connections) {
    const fastener = connection.members.find(m => m.role === 'fastener');
    if (!fastener || !occ.get(fastener.occId)?.fastener?.head) continue;
    for (const m of connection.members) if (m.role === 'threaded-into') byHost.set(m.occId, [...(byHost.get(m.occId) ?? []), fastener.occId]);
  }
  for (const connection of connections) {
    const fastener = connection.members.find(m => m.role === 'fastener');
    const part = fastener ? occ.get(fastener.occId) : undefined;
    const fact = part?.fastener;
    if (!part || !fact || fact.head || fact.inferredHead) continue;
    const sides: { side: Vec3; from: string }[] = [];
    for (const host of connection.members.filter(m => m.role === 'threaded-into')) {
      for (const screwId of byHost.get(host.occId) ?? []) {
        const screw = occ.get(screwId), head = screw?.fastener?.head;
        if (!screw || !head || Math.abs(Math.abs(dot(screw.fastener?.axis ?? [0, 0, 0], fact.axis)) - 1) > 1e-3) continue;
        const off = sub(screw.center, part.center);
        const along = dot(off, fact.axis);
        if (len(sub(off, [fact.axis[0] * along, fact.axis[1] * along, fact.axis[2] * along])) > 0.5) continue;
        sides.push({ side: dot(head, fact.axis) >= 0 ? [...fact.axis] as Vec3 : [-fact.axis[0], -fact.axis[1], -fact.axis[2]], from: screw.name });
      }
    }
    const first = sides[0];
    if (!first || !sides.every(x => dot(x.side, first.side) > 0)) continue;
    fact.inferredHead = first.side;
    fact.headFrom = `the head side of ${first.from}, on its axis`;
  }
  threadedNutFacts(occ, connections, connectionsOf);

  const matrix = readJson(matrixFile);
  const lib = await core(root);
  const stored = lib.matrixBuildConfigs(matrix);
  const { space, samples: points } = configurationOf(matrix, configurationFile, stored);
  const staticSeat = (id: string): Seat | undefined => occ.get(id);
  const allIds = [...occ.keys()], sortedIds = [...allIds].sort();
  const seatText = new Map(sortedIds.map(id => [id, id + ':' + worldText(occ.get(id)?.world) + ';']));
  const samples: Sample[] = points.map(({ params, evaluation, tree }) => sampleAt(params, evaluation, tree));
  function sampleAt(params: Params, evaluation: Record<string, string>, tree: string | undefined): Sample {
    const inTree = (o: Occurrence): boolean => o.path.some(segment => segment.replace(/:\d+$/, '') === tree);
    const excluded = tree || !Object.keys(evaluation).length ? new Set<string>() : lib.matrixExclusion(matrix, evaluation).excludedOccurrenceIds;
    const occIds = new Set(tree ? allIds.filter(id => !excluded.has(id) && inTree(occ.get(id) as Occurrence)) : excluded.size ? allIds.filter(id => !excluded.has(id)) : allIds);
    const seatsHash = (): string => crypto.createHash('sha256').update(sortedIds.filter(id => occIds.has(id)).map(id => seatText.get(id)).join('')).digest('hex');
    const axisValues = space.axes.map(axis => String(params[axis.id] ?? ''));
    const dims = space.dimensions.map(d => String(params[d.id] ?? d.default));
    return lazySeatsHash({
      key: paramsKey(params), params,
      family: space.axes.map(axis => `${axis.id}=${params[axis.id] ?? ''}`).join(',') || 'all',
      label: [axisValues.join(' '), dims.join('x')].filter(Boolean).join(' ') || 'All',
      code: tree ? builderCode(matrix, lib.configCode(matrix, Object.fromEntries(space.axes.map(a => [a.id, String(params[a.id] ?? '')]))), params) : Object.keys(evaluation).length || !space.axes.length ? lib.configCode(matrix, evaluation) : '',
      evaluation: tree ? `tree=${tree}` : Object.keys(evaluation).length ? Object.entries(evaluation).map(([k, v]) => `${k}=${v}`).join(',') : 'manifest',
      occIds, seatsHash: '',
      seat: staticSeat, stored: true,
    }, seatsHash);
  }
  const declaredDoc = fs.existsSync(configurationFile) ? readJson(configurationFile) : null;
  const evaluator = isRecord(declaredDoc) ? evaluatorSpec(declaredDoc['evaluator']) : null;
  const references = new Map<string, FamilyReference>();
  if (evaluator) samples.push(...evaluatedSamples(space, samples, occ, evaluations.map(e => readEvaluation(e, paramsKey(e.params as Params))), references));
  for (const part of placedSceneAssets(sceneAssets.references)) {
    if (occ.has(part.occId)) throw new Error(`scene occurrence ${part.occId} collides with the physical inventory`);
    const world=effectiveMatrixMm({...part}), [lo,hi]=part.bounds, box=transformBox(world,{min:lo,max:hi});
    const segments=[part.descriptor,...part.path.split('+')];
    occ.set(part.occId,{key:'occ|'+part.occId,occId:part.occId,geomId:part.geomId,name:part.name,path:segments,scope:segments.slice(0,-1).map(x=>x.replace(/:\d+$/,'').toLowerCase()),world,box,local:{min:lo,max:hi},center:boxCenter(box),fastener:fastenerAt(part.fastener,world),deflection:null,narration:{descriptor:part.descriptor,source:part.assetSource,path:part.path,transform:part.sourceTransform}});
  }
  for (let i=0;i<samples.length;i++) samples[i]=narrationSample(present(samples[i],'sample'),sceneAssets.references,occ,lib.cellsSelected);
  const checkSamples = checkSamplesOf(space, samples, references);

  const factsHash = crypto.createHash('sha256');
  for (const file of [factsFile, declarationsFile, deflectionFile]) factsHash.update(file + '\0' + (fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'missing') + '\0');
  const omitted = omittedOccurrences(readOmissions(omissionFile).omissions, occ.values());
  const project: Project = { dataset, projectId: str(row.project) || dataset, root, occ, space, samples, checkSamples, evaluator, deflectionFile, factsHash: factsHash.digest('hex'), connections, connectionsOf, contentHash, references, omitted, sceneAssets:sceneAssets.references, directionalHash: fs.existsSync(directionalFile) ? sha(fs.readFileSync(directionalFile)) : 'missing' };
  projects.set(dataset + '@' + root, { stamp, project });
  return project;
}

interface DeclaredSample { params: Params; evaluation: Record<string, string>; tree?: string }

function builderCode(matrix: unknown, letters: string, params: Params): string {
  const declared = isRecord(matrix) && Array.isArray(matrix['dimensions']) ? (matrix['dimensions'] as unknown[]).filter(isRecord) : [];
  const tail = declared.map(d => String(params[str(d['id'])] ?? d['default'] ?? ''));
  return letters && tail.length ? `${letters}-${tail.join('-')}` : letters;
}

function configurationOf(matrix: unknown, file: string, stored: Record<string, string>[]): { space: ConfigSpace; samples: DeclaredSample[] } {
  const declared = fs.existsSync(file) ? readJson(file) : null;
  const dimOf = (raw: unknown): Dimension | null => {
    if (!isRecord(raw) || typeof raw['id'] !== 'string') return null;
    const n = (k: string): number => Number(raw[k]);
    if (![n('min'), n('max'), n('step'), n('default')].every(Number.isFinite)) return null;
    return { id: raw['id'], ...(typeof raw['label'] === 'string' ? { label: raw['label'] } : {}), min: n('min'), max: n('max'), step: n('step'), default: n('default') };
  };
  const value = (v: unknown): string | number => typeof v === 'number' ? v : String(v);
  if (isRecord(declared) && isRecord(declared['space'])) {
    const raw = declared['space'];
    const axes = (Array.isArray(raw['axes']) ? raw['axes'] as unknown[] : []).filter(isRecord)
      .map(a => ({ id: str(a['id']), values: (Array.isArray(a['values']) ? a['values'] as unknown[] : []).map(String) })).filter(a => a.id);
    const dimensions = (Array.isArray(raw['dimensions']) ? raw['dimensions'] as unknown[] : []).map(dimOf).filter((d): d is Dimension => !!d);
    const samples = (Array.isArray(declared['samples']) ? declared['samples'] as unknown[] : []).filter(isRecord).map(entry => ({
      params: Object.fromEntries(Object.entries(isRecord(entry['params']) ? entry['params'] : {}).map(([k, v]) => [k, value(v)])),
      evaluation: Object.fromEntries(Object.entries(isRecord(entry['evaluation']) ? entry['evaluation'] : {}).map(([k, v]) => [k, String(v)])),
      ...(typeof entry['tree'] === 'string' && entry['tree'] ? { tree: entry['tree'] } : {}),
    }));
    return { space: { axes, dimensions, source: 'declared' }, samples };
  }
  const m = isRecord(matrix) ? matrix : {};
  const axes = (Array.isArray(m['axes']) ? m['axes'] as unknown[] : []).filter(isRecord)
    .map(a => ({ id: str(a['id']), values: (Array.isArray(a['values']) ? a['values'] as unknown[] : []).filter(isRecord).map(v => str(v['code'])) })).filter(a => a.id);
  const dimensions = (Array.isArray(m['dimensions']) ? m['dimensions'] as unknown[] : []).map(dimOf).filter((d): d is Dimension => !!d);
  const configs = stored.length ? stored : [{}];
  return {
    space: { axes, dimensions, source: 'matrix' },
    samples: configs.map(config => ({ params: { ...config, ...Object.fromEntries(dimensions.map(d => [d.id, d.default])) }, evaluation: config })),
  };
}

const pointLabel = (space: ConfigSpace, params: Params): string =>
  [space.axes.map(a => String(params[a.id] ?? '')).join(' '), space.dimensions.map(d => String(params[d.id] ?? d.default)).join('x')].filter(Boolean).join(' ') || 'All';

function checkSamplesOf(space: ConfigSpace, samples: readonly Sample[], references: Map<string, FamilyReference>): Map<string, Sample> {
  const out = new Map<string, Sample>();
  for (const sample of samples) {
    if (!sample.stored || out.has(sample.family)) continue;
    const family = samples.filter(s => s.stored && s.family === sample.family);
    const atDefaults = family.find(s => space.dimensions.every(d => Number(s.params[d.id] ?? d.default) === d.default));
    out.set(sample.family, references.get(sample.family)?.sample ?? atDefaults ?? sample);
  }
  return out;
}

const modelSamples = (project: Project): Sample[] => project.samples.filter(s => s.stored);
export const covered = (covers: readonly Readonly<Record<string, string>>[] | undefined, sample: Pick<Sample, 'params'>): boolean =>
  !covers || covers.some(entry => Object.entries(entry).every(([axis, value]) => String(sample.params[axis] ?? '') === value));
export const guideSamples = (project: Project, covers: readonly Readonly<Record<string, string>>[] | undefined): Sample[] => modelSamples(project).filter(s => covered(covers, s));

const MATCH_MM = 1.0;

function evaluatedSamples(space: ConfigSpace, stored: Sample[], occ: Map<string, Occurrence>, evaluations: Evaluation[], references: Map<string, FamilyReference>): Sample[] {
  const out: Sample[] = [];
  const familyOf = (params: Params): string => space.axes.map(axis => `${axis.id}=${params[axis.id] ?? ''}`).join(',') || 'all';
  for (const evaluation of evaluations) {
    const sample = stored.find(s => s.key === evaluation.key);
    if (!sample || references.has(sample.family)) continue;
    references.set(sample.family, { family: sample.family, sample, evaluation, ...matchParts(sample, occ, evaluation) });
  }
  const inside = (params: Params): boolean => space.dimensions.every(d => { const v = Number(params[d.id]); return Number.isFinite(v) && v >= d.min && v <= d.max; });
  for (const evaluation of evaluations) {
    if (stored.some(s => s.key === evaluation.key) || !inside(evaluation.params)) continue;
    const family = familyOf(evaluation.params);
    const ref = references.get(family);
    if (!ref) continue;
    const seats = new Map<string, Seat>();
    const solids = new Map<string, string[]>();
    const boxes = new Map<string, Box[]>();
    const unmapped: string[] = [];
    for (const [number, part] of evaluation.parts) {
      const id = ref.byNumber.get(number);
      const was = ref.evaluation.parts.get(number);
      const base = id ? occ.get(id) : undefined;
      if (!id || !was || !base) { unmapped.push(`${number} ${part.name}`); continue; }
      const shift = sub(part.center, was.center);
      const box: Box = { min: add(part.box.min, ref.offset), max: add(part.box.max, ref.offset) };
      seats.set(id, resizedSeat(base, box, shift));
      solids.set(id, part.solids);
      boxes.set(id, part.boxes);
    }
    const params = evaluation.params as Params;
    const seatsHash = crypto.createHash('sha256');
    for (const id of [...seats.keys()].sort()) seatsHash.update(id + ':' + JSON.stringify(seats.get(id)?.box) + ';');
    out.push({
      key: evaluation.key, params, family,
      label: [space.axes.map(a => String(params[a.id] ?? '')).join(' '), space.dimensions.map(d => String(params[d.id] ?? d.default)).join('x')].filter(Boolean).join(' '),
      code: ref.sample.code, evaluation: `the parametric model at ${evaluation.key}, parts named as at ${ref.sample.label}`,
      occIds: new Set(seats.keys()), seatsHash: seatsHash.digest('hex'), seat: id => seats.get(id), stored: false, reference: ref.sample,
      geometry: { step: evaluation.step, solids, boxes, offset: ref.offset, residualMm: ref.residualMm, reference: ref.sample.label, unmapped, deviations: ref.deviations },
    });
  }
  return out;
}

function matchParts(sample: Sample, occ: Map<string, Occurrence>, evaluation: Evaluation): { byNumber: Map<string, string>; offset: Vec3; residualMm: number; deviations: { part: string; gapMm: number }[] } {
  const byName = new Map<string, string[]>();
  for (const id of sample.occIds) {
    const name = occ.get(id)?.name ?? '';
    byName.set(name, [...(byName.get(name) ?? []), id]);
  }
  const parts = [...evaluation.parts.values()];
  const partsByName = new Map<string, number>();
  for (const part of parts) partsByName.set(part.name, (partsByName.get(part.name) ?? 0) + 1);
  const shifts: Vec3[] = [];
  for (const part of parts) {
    const ids = byName.get(part.name) ?? [];
    const seat = ids.length === 1 && partsByName.get(part.name) === 1 ? sample.seat(ids[0] as string) : undefined;
    if (seat) shifts.push(sub(seat.center, part.center));
  }
  const median = (k: number): number => { const v = shifts.map(s => s[k] ?? 0).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] as number : 0; };
  const offset: Vec3 = [median(0), median(1), median(2)];
  const byNumber = new Map<string, string>();
  const taken = new Set<string>();
  let residualMm = 0;
  for (const part of parts) {
    const at = add(part.center, offset);
    let best: string | null = null, gap = MATCH_MM;
    for (const id of byName.get(part.name) ?? []) {
      if (taken.has(id)) continue;
      const seat = sample.seat(id);
      const d = seat ? len(sub(seat.center, at)) : Infinity;
      if (d <= gap) { best = id; gap = d; }
    }
    if (!best) continue;
    taken.add(best);
    byNumber.set(part.number, best);
    residualMm = Math.max(residualMm, gap);
  }
  const deviations: { part: string; gapMm: number }[] = [];
  for (const part of parts) {
    if (byNumber.has(part.number)) continue;
    const free = (byName.get(part.name) ?? []).filter(id => !taken.has(id));
    const unmatched = parts.filter(q => q.name === part.name && !byNumber.has(q.number));
    if (free.length !== 1 || unmatched.length !== 1) continue;
    const id = free[0] as string, seat = sample.seat(id);
    taken.add(id);
    byNumber.set(part.number, id);
    deviations.push({ part: part.name, gapMm: seat ? Math.round(len(sub(seat.center, add(part.center, offset))) * 100) / 100 : -1 });
  }
  return { byNumber, offset, residualMm, deviations };
}

export function familyLabel(family: string): string {
  return family === 'all' ? 'all' : family.split(',').map(kv => kv.split('=')[1] ?? kv).join(' ');
}

export class Unevaluated extends Error {
  readonly params: Params
  readonly nearest: string[]
  constructor(message: string, params: Params, nearest: string[]) { super(message); this.params = params; this.nearest = nearest; }
}

const dimGap = (project: Project, a: Params, b: Params): number => project.space.dimensions.reduce((sum, d) => sum + Math.abs(Number(a[d.id] ?? d.default) - Number(b[d.id] ?? d.default)), 0);

export function pickSamples(project: Project, wanted: unknown): Sample[] {
  if (wanted === undefined || wanted === null || wanted === 'all') return project.samples;
  const list = Array.isArray(wanted) ? wanted : [wanted];
  const out: Sample[] = [];
  const known = project.samples.map(s => s.label).join(', ');
  const ids = [...project.space.axes.map(a => a.id), ...project.space.dimensions.map(d => d.id)];
  for (const item of list) {
    let params: Params | null = null;
    if (isRecord(item)) params = Object.fromEntries(Object.entries(item).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)]));
    else if (typeof item === 'string' && /^[\w-]+=[^,=]+(,[\w-]+=[^,=]+)*$/.test(item)) {
      params = Object.fromEntries(item.split(',').map(kv => { const [k = '', v = ''] = kv.split('='); return [k, v !== '' && Number.isFinite(Number(v)) ? Number(v) : v]; }));
    }
    let matches: Sample[];
    if (params) {
      const p = params;
      const unknownIds = Object.keys(p).filter(k => !ids.includes(k));
      if (unknownIds.length) throw new Error(`${unknownIds.join(', ')} ${unknownIds.length > 1 ? 'are not parameters' : 'is not a parameter'} of ${project.dataset} (parameters: ${ids.join(', ')})`);
      matches = project.samples.filter(s => Object.entries(p).every(([k, v]) => String(s.params[k]) === String(v)));
      if (!matches.length && ids.every(k => p[k] !== undefined)) {
        const nearest = project.samples.filter(s => project.space.axes.every(a => String(s.params[a.id]) === String(p[a.id])))
          .sort((a, b) => dimGap(project, a.params, p) - dimGap(project, b.params, p)).slice(0, 3).map(s => s.label);
        throw new Unevaluated(`${pointLabel(project.space, p)} (${paramsKey(p)}) is a configuration of ${project.dataset} that nothing has evaluated yet. The samples are ${known}${project.evaluator ? ', and the parametric model evaluates any other configuration' : ''}`, p, nearest);
      }
    } else {
      const text = String(item).toLowerCase();
      matches = project.samples.filter(s => s.key.toLowerCase() === text || s.label.toLowerCase() === text || s.code.toLowerCase() === text
        || project.space.axes.some(a => String(s.params[a.id]).toLowerCase() === text));
    }
    if (!matches.length) throw new Error(`no configuration of ${project.dataset} is ${typeof item === 'string' ? item : JSON.stringify(item)} (samples: ${known})`);
    for (const s of matches) if (!out.includes(s)) out.push(s);
  }
  return out;
}
