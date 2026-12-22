import * as THREE from 'three';
import { PROJECT_STATE, projectLease, setProject } from './state-project.js';
import { MODEL_STATE } from './state-model.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { DATASETS, type DatasetRow } from './datasets.js';
import { PROJECTS } from './projects.js';
import { playbackSlot, setScenery, slots, setSlots, slotOf, type MemberSlot } from './member-slots.js';
import { pairs } from './project-selector.js';
import { readBuilderRoute, routeProjects } from './builder-route.js';
import { fetchData } from './data-transport.js';
import { validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { applySizeKeys, effectiveDimensionValues } from './dimensions.js';
import { narrationDuplicateRegistryRevision } from './narration-duplicates.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { configCode, type BuildConfig } from './build-lanes.js';
import { activePairs, combineMatrices, matches, memberConfig, pairEffects, qualifiedConfig, readCombinedCode, type Alignment, type Combination, type PairMatrix, type Place } from './pairs.js';
import { readPartNames } from './part-names.js';
import { readSizeDocumentsFor, sizeDocuments } from './size-documents.js';
import { sizedScene } from './size-recipe.js';
import { sizeMemberScene } from './parametric-scene.js';
import { fetchSequenceDoc } from './sequence-storage.js';
import { fetchBuilderProject } from './builder-project.js';
import { configureGroupHides, type ConfigureHideSequence } from './configure-hidden.js';
import { ensureBrowserPlugins, generatorReferenceBox, sceneGenerators } from './project-plugins.js';
import { drawnAtChosenSize, ensureSizingDocument, registerSizingReady, restoreConfigureBaseline, sizedDatumBounds, sizesMember, sizingDocument, syncMemberSizing } from './configure-sizing.js';
import { occurrenceRegistryKey } from './util.js';
import { bomExcludedMembers, type BomSource } from './bom.js';
import { borrowedParts } from './scene-asset-runtime.js';

async function json<T>(path: string): Promise<T> {
  const response = await fetchData(path);
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response.json() as Promise<T>;
}

type LoadMember = (id:string,ds:DatasetRow) => Promise<MemberSlot>;
async function loadMember(id: string, ds: DatasetRow, load: LoadMember): Promise<MemberSlot> {
  if (!ds.matrix) throw new Error('Missing decision tree for ' + id);
  const [slot, matrix, bom, names, {doc}, metadata] = await Promise.all([
    load(id,ds), json<MatrixDocument>(ds.matrix), ds.derivedPaths.bom ? json<BomSource>(ds.derivedPaths.bom) : null,
    readPartNames(ds.base,ds.partNames !== false), fetchSequenceDoc(ds.seq || id,{surface:'builder'}), fetchBuilderProject(ds.seq || id)
  ]);
  const problems = validateMatrixDocument(matrix);
  if (problems.length) throw new Error(id + ': ' + problems.join(', '));
  slot.MAT = reconcileMatrixWithManifest(matrix,slot.MANIFEST).document;
  slot.bom = bom;
  slot.partNames = names;
  slot.geometryMeta = metadata.document.geometryMeta;
  slot.geometryAppearances = metadata.document.geometryAppearances;
  const seq = (doc as {seq?: ConfigureHideSequence & {steps?:unknown[]}} | null)?.seq;
  slot.hasGuide = !!seq?.steps?.length;
  slot.sequence = seq ?? null;
  slot.hides = configureGroupHides(seq);
  slot.sizes = await readSizeDocumentsFor(matrix,ds.base);
  return slot;
}

export async function prepareMembers(load: LoadMember, models: (ds:DatasetRow) => unknown) {
  const ids = routeProjects(readBuilderRoute()), guide = String(PROJECT_STATE.projKey || '');
  setBeside(null);
  const rowOf = (id: string) => DATASETS[PROJECTS[id]?.sets[0] || ''];
  const carried = ids.length < 2 ? pairs.flatMap(pair => (pair.assemble ?? []).flatMap(({project,partner,alone}) => project === guide && alone && !rowOf(partner)?.generated ? [{pair,partner,code:alone}] : []))[0] : undefined;
  if (ids.length < 2 && !(carried && rowOf(carried.partner))) return;
  const lease = projectLease();
  const bring = async (list: string[], keep: (members: MemberSlot[]) => void) => {
    const members = await Promise.all(list.map(async id => {
      if (id === guide) return slots()[0] as MemberSlot;
      const ds = rowOf(id);
      if (!ds) throw new Error('Missing decision tree for ' + id);
      return loadMember(id,ds,load);
    }));
    if (!lease.current()) throw new Error('Project changed while loading.');
    keep(members);
    await loadMemberPlugins(members,models,lease);
  };
  if (!carried) return bring(ids,setSlots);
  try { await bring([carried.partner],members => { setBeside({ ...carried, slots: [playbackSlot(),...members] }); }); }
  catch (error) {
    if (!lease.current()) throw error;
    withoutBeside(carried.partner,error);
  }
}
async function loadMemberPlugins(members: MemberSlot[], models: (ds:DatasetRow) => unknown, lease: ReturnType<typeof projectLease>) {
  const needs = [...new Set(members.filter(s => s.ds !== PROJECT_STATE.DS).flatMap(s => [
    ...(s.ds.generated ? ['generator:' + String(s.ds.generated)] : []),
    ...(s.ds.stepAdapter ? ['step:' + String(s.ds.stepAdapter)] : []),
  ]))];
  if (needs.length) { await Promise.all(needs.map(ensureBrowserPlugins)); if (!lease.current()) throw new Error('Project changed while loading.'); }
  for (const slot of members) if (slot.ds !== PROJECT_STATE.DS)
    for (const g of sceneGenerators()) if (g.applies(slot.ds)) await g.load({ds:slot.ds,models:models(slot.ds)});
}

interface Beside { pair: PairMatrix; partner: string; code: string; slots: MemberSlot[]; of?: MatrixDocument; matrix?: MatrixDocument }
let beside: Beside | null = null;
export const setBeside = (next: Beside | null) => { beside = next; setScenery(next?.slots ?? []); };
const withoutBeside = (partner: string, error: unknown) => { console.error('The guide plays without ' + partner,error); setBeside(null); };
function onStage<T>(run: () => T, ownCfg?: BuildConfig): T {
  const own = MATRIX_STATE.MAT, held = beside, { treeCfg, cfgSize } = CONFIGURATION_STATE, { SLOTS } = PROJECT_STATE, guide = String(PROJECT_STATE.projKey || '');
  if (!held || !own || own.combination) return run();
  if (held.of !== own || !held.matrix) {
    held.of = own;
    try { held.matrix = combineMatrices(held.slots.map(slot => slot.ds === PROJECT_STATE.DS ? { id: guide, label: guide, matrix: own } : { id: slot.id, label: slot.id, matrix: slot.MAT as MatrixDocument }),[held.pair],guide); }
    catch (error) { withoutBeside(held.partner,error); return run(); }
  }
  const c = held.matrix.combination as Combination, codes: Record<string, string> = { [held.partner]: held.code, [guide]: configCode(own,ownCfg ?? treeCfg) };
  const build = readCombinedCode(c,c.members.map(m => codes[m.id]).join('+'));
  if (!build) return run();
  build.size = { ...cfgSize, ...build.size };
  applySizeKeys(held.matrix,build.config,build.size);
  setMatrix('MAT',held.matrix); setConfiguration('treeCfg',build.config); setConfiguration('cfgSize',build.size); setProject('SLOTS',held.slots);
  try { return run(); }
  finally { setMatrix('MAT',own); setConfiguration('treeCfg',treeCfg); setConfiguration('cfgSize',cfgSize); setProject('SLOTS',SLOTS ?? []); }
}

export const absentParts = (project: string, config: BuildConfig): ReadonlySet<string> => onStage(() => {
  const c = MATRIX_STATE.MAT?.combination, m = c?.members.find(m => m.id === project);
  return c && m ? matrixExclusion(m.matrix,memberConfig(c,m,{ ...CONFIGURATION_STATE.treeCfg, ...config })).excludedOccurrenceIds : new Set();
},config);
export const ensureStageSizing = (...load: Parameters<typeof ensureSizingDocument>) => onStage(() => ensureSizingDocument(...load));

export function combinedMatrix(matrix: MatrixDocument): MatrixDocument {
  const list = slots();
  if (list.length < 2) return matrix;
  const members = list.map(slot => ({
    id:slot.id, label:PROJECTS[slot.id]?.label || slot.id, matrix:slot.ds === PROJECT_STATE.DS ? matrix : slot.MAT as MatrixDocument
  }));
  return combineMatrices(members,activePairs(members.map(m => m.id),pairs),PROJECT_STATE.projKey);
}

export function hiddenParts(config: BuildConfig) {
  const c = MATRIX_STATE.MAT?.combination;
  return c ? pairEffects(c.pairs,qualifiedConfig(c,config)) : new Map<string,Set<string>>();
}

function transform(place: Place, size: Record<string,number>) {
  const xyz = place.at.map(v => typeof v === 'number' ? v : (v.plus ?? 0) + (v.times ?? 1)*(size[v.size] ?? 0));
  const angles = (place.rotate ?? [0,0,0]).map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...angles)).setPosition(new THREE.Vector3(...xyz));
}

export function placements(align: Alignment, cfg: BuildConfig, size: Record<string,number>) {
  const origin = align.origins?.find(p => matches(p.when,cfg));
  if (align.origins && !origin) throw new Error('No matching origin for this choice.');
  const inverse = origin ? transform(origin,size).invert() : new THREE.Matrix4();
  return (align.points ?? []).filter(p => matches(p.when,cfg)).map(p => transform(p,size).multiply(inverse));
}

function bounds(meshes: THREE.Mesh[]) {
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    mesh.updateMatrix();
    if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix));
  }
  return box;
}

const slotIdOf = (c: Combination, slot: MemberSlot) => slot.ds === PROJECT_STATE.DS ? (c.members.find(m => m.id === slot.id || m.id === PROJECT_STATE.projKey)?.id ?? slot.id) : slot.id;
const memberMatOf = (c: Combination, id: string, slot: MemberSlot) => c.members.find(m => m.id === id)?.matrix ?? slot.MAT;
const activeAlignOf = (c: Combination, id: string, all: BuildConfig) => {
  const pair = c.pairs.find(p => p.align?.some(a => a.project === id && matches(a.when,all))), align = pair?.align?.find(a => a.project === id && matches(a.when,all));
  const partnerId = pair?.projects.find(other => other !== id) || '', partner = slots().find(s => slotIdOf(c,s) === partnerId) ?? slotOf(partnerId);
  return align && partner ? { align, partner, partnerId } : null;
};
const atSeat = <T>(meshes: THREE.Mesh[], run: () => T): T => {
  const held = meshes.map(mesh => ({ mesh, position: mesh.position.clone(), quaternion: mesh.quaternion.clone() }));
  for (const { mesh } of held) {
    if (mesh.userData.seat) mesh.position.copy(mesh.userData.seat);
    if (mesh.userData.baseQuat) mesh.quaternion.copy(mesh.userData.baseQuat);
  }
  try { return run(); }
  finally { for (const { mesh, position, quaternion } of held) { mesh.position.copy(position); mesh.quaternion.copy(quaternion); mesh.updateMatrix(); } }
};
const meshesOf = (slot: MemberSlot, ids: Iterable<string>) => [...ids].map(id => slot.registry.get(occurrenceRegistryKey(id))?.meshes ?? []);
function applyDatumSpan(parts: THREE.Mesh[][], span: 'x' | 'y' | 'z' | undefined, mid: THREE.Vector3, delta: THREE.Vector3, played = false) {
  if (!span || Math.abs(delta[span]) <= 0.05) return;
  for (const meshes of parts) {
    const box = played ? atSeat(meshes,() => bounds(meshes)) : bounds(meshes);
    if (box.isEmpty()) continue;
    if (box.min[span] < mid[span] - 0.05 && box.max[span] > mid[span] + 0.05) throw new Error('A part crosses both ends.');
    const move = (box.max[span] <= mid[span] + 0.05 ? -1 : 1) * delta[span] / 2;
    if (played) for (const mesh of meshes) mesh.userData.placedSeat = (mesh.userData.seat as THREE.Vector3).clone().setComponent('xyz'.indexOf(span),(mesh.userData.seat as THREE.Vector3)[span] + move);
    else for (const mesh of meshes) { mesh.position[span] += move; mesh.userData.compositionDelta = { delta: [span === 'x' ? move : 0, span === 'y' ? move : 0, span === 'z' ? move : 0], pos: mesh.position.toArray() }; }
  }
}
function resolveAlignments(matrix: MatrixDocument, c: Combination, cfg: BuildConfig, cfgSize: Record<string, number> | null | undefined, asDrawn = false, sceneBounds: ReadonlyMap<string, { min: number[]; max: number[] } | null> = new Map(), played = !asDrawn) {
  const all = qualifiedConfig(c,cfg), size = effectiveDimensionValues(matrix,cfgSize,cfg), byId = new Map(slots().map(s => [slotIdOf(c,s), s])), cfgOf = new Map(c.members.map(m => [m.id, memberConfig(c,m,cfg)]));
  const box3 = (min: number[], max: number[]) => new THREE.Box3(new THREE.Vector3().fromArray(min),new THREE.Vector3().fromArray(max));
  type LocalAlign = { align: Alignment; partnerId: string; shiftMatrix: THREE.Matrix4; poses: THREE.Matrix4[] | null; primary: THREE.Matrix4; datum?: { mid: THREE.Vector3; delta: THREE.Vector3 } };
  const localCache = new Map<string, LocalAlign | null>(), worldCache = new Map<string, THREE.Matrix4>();
  const localOf = (id: string): LocalAlign | null => {
    if (localCache.has(id)) return localCache.get(id) ?? null;
    const slot = byId.get(id), found = slot ? activeAlignOf(c,id,all) : null;
    if (!slot || !found) return localCache.set(id, null), null;
    const { align, partner, partnerId } = found, partnerMat = memberMatOf(c,partnerId,partner), slotCfg = cfgOf.get(id) ?? slot.config ?? {}, partnerCfg = cfgOf.get(partnerId) ?? partner.config ?? {};
    let shift = new THREE.Vector3(), datum: { mid: THREE.Vector3; delta: THREE.Vector3 } | undefined;
    if (align.datum) {
      const occ = align.datum.occurrences.find(o => selectedOccurrenceIds(partnerMat ?? partner.MAT,partnerCfg).has(o)), part = occ && partner.registry.get(occurrenceRegistryKey(occ));
      if (!part || !occ) throw new Error('The matching part is missing.');
      const live = () => { const box = played && partner.ds === PROJECT_STATE.DS ? atSeat(part.meshes,() => bounds(part.meshes)) : bounds(part.meshes); return box.isEmpty() ? null : {min:box.min.toArray(),max:box.max.toArray()}; };
      const b = sizesMember(partner) && !asDrawn ? sizedDatumBounds(occ,part.path || '',live) : live();
      if (!b) throw new Error('The matching part has no geometry.');
      const from = box3(align.datum.min,align.datum.max), to = box3(b.min,b.max), mid = from.getCenter(new THREE.Vector3()), delta = to.getSize(new THREE.Vector3()).sub(from.getSize(new THREE.Vector3()));
      for (const axis of ['x','y','z'] as const) if (Math.abs(delta[axis]) > 0.05 && axis !== align.datum.span) throw new Error('The matching parts differ in size.');
      shift = to.getCenter(new THREE.Vector3()).sub(mid); datum = { mid, delta };
    }
    if (align.matchBounds) {
      const box = generatorReferenceBox({dataset:partner.ds,matrix:partnerMat ?? matrix,config:partnerCfg,cfgSize:size});
      const docs = slot.sizes ?? (slot.ds === PROJECT_STATE.DS ? sizeDocuments() : null), b = sceneBounds.get(id) ?? (docs ? sizedScene(docs.recipe,slotCfg,size,() => null)?.bounds : null);
      if (!box || !b) throw new Error('The matching outlines are unavailable.');
      shift = new THREE.Vector3(...box.min).sub(new THREE.Vector3(...b.min));
      if (box.max.some((v,i) => Math.abs(v - shift.getComponent(i) - Number(b.max[i])) > 0.05)) throw new Error('The outlines do not match at this size.');
    }
    const shiftMatrix = new THREE.Matrix4().makeTranslation(shift.x,shift.y,shift.z), poses = align.points ? placements(align,all,size) : null;
    if (align.points && !poses?.length) throw new Error('No matching placement for this choice.');
    const res: LocalAlign = { align, partnerId, shiftMatrix, poses, primary: poses?.[0] ? shiftMatrix.clone().multiply(poses[0]) : shiftMatrix, ...(datum ? { datum } : {}) };
    return localCache.set(id, res), res;
  };
  const worldOf = (id: string, trail = new Set<string>()): THREE.Matrix4 => {
    const hit = worldCache.get(id); if (hit) return hit;
    if (trail.has(id)) throw new Error('Circular alignment between projects.');
    trail.add(id);
    const local = localOf(id), world = local ? worldOf(local.partnerId,trail).clone().multiply(local.primary) : new THREE.Matrix4();
    return worldCache.set(id, world), world;
  };
  return { localOf, worldOf };
}
export interface DatumSpanShift {
  readonly axis: 'x' | 'y' | 'z';
  readonly mid: number;
  readonly delta: number;
  readonly offsets: ReadonlyMap<string, number>;
}
const inGroup = (obj: THREE.Object3D | null, ancestor: THREE.Object3D): boolean => {
  for (let p = obj; p; p = p.parent) if (p === ancestor) return true;
  return false;
};
function unshiftedBounds(meshes: THREE.Mesh[]) {
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const d = mesh.userData?.compositionDelta as { delta?: number[]; pos?: number[] } | undefined;
    const shifted = d?.delta && d.pos && d.pos.every((v, i) => Math.abs(v - mesh.position.getComponent(i)) <= 1e-4);
    const saved = shifted ? mesh.position.clone() : null;
    if (saved && d?.delta) mesh.position.set(saved.x - (d.delta[0] ?? 0), saved.y - (d.delta[1] ?? 0), saved.z - (d.delta[2] ?? 0));
    mesh.updateMatrix();
    if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix));
    if (saved) { mesh.position.copy(saved); mesh.updateMatrix(); }
  }
  return box;
}
export function memberStepAlignments(matrix: MatrixDocument, cfg: BuildConfig, cfgSize: Record<string, number> | null | undefined) {
  const c = matrix.combination, out = new Map<string, { poses: THREE.Matrix4[]; paths?: string[]; datumSpan?: DatumSpanShift }>();
  if (!c) return out;
  const hidden = hiddenParts(cfg);
  const { localOf, worldOf } = resolveAlignments(matrix,c,cfg,cfgSize), primary = slots().find(s => s.ds === PROJECT_STATE.DS), frameShift = primary ? worldOf(slotIdOf(c,primary)).clone().invert() : new THREE.Matrix4();
  for (const slot of slots()) {
    const id = slotIdOf(c,slot), local = localOf(id), span = local?.align.datum?.span;
    let datumSpan: DatumSpanShift | undefined;
    if (span && local?.datum && Math.abs(local.datum.delta[span]) > 0.05) {
      const mid = local.datum.mid[span], delta = local.datum.delta[span], offsets = new Map<string, number>();
      const cell = slot.cells[0]?.group, mEntry = c.members.find(m => m.id === id), mMat = mEntry?.matrix ?? slot.MAT, mCfg = mEntry ? memberConfig(c,mEntry,cfg) : (slot.config ?? {});
      const selected = mMat ? selectedOccurrenceIds(mMat,mCfg) : null, excluded = mMat ? matrixExclusion(mMat,mCfg).excludedOccurrenceIds : new Set<string>();
      const pairHid = hidden.get(id), paths = local.align.paths;
      slot.registry.forEach((entry, key) => {
        if (entry.narrationOnly) return;
        const occ = entry.occId || key.replace(/^occ\|/, '');
        if (pairHid?.has(occ) || (excluded.has(occ) && !selected?.has(occ)) || (selected && selected.size > 0 && !selected.has(occ))) return;
        if (paths && !String(entry.path || '').split('+').some(s => paths.includes(s))) return;
        const meshes = cell ? entry.meshes.filter(m => inGroup(m, cell)) : entry.meshes;
        const box = slot.ds === PROJECT_STATE.DS && !sizesMember(slot) ? atSeat(meshes,() => bounds(meshes)) : unshiftedBounds(meshes);
        if (box.isEmpty()) return;
        if (box.min[span] < mid - 0.05 && box.max[span] > mid + 0.05) throw new Error('A part crosses both ends.');
        offsets.set(occ, (box.max[span] <= mid + 0.05 ? -1 : 1) * delta / 2);
      });
      datumSpan = { axis: span, mid, delta, offsets };
    }
    out.set(id, { poses: local?.poses ? local.poses.map(pose => frameShift.clone().multiply(worldOf(local.partnerId)).multiply(local.shiftMatrix).multiply(pose)) : [frameShift.clone().multiply(worldOf(id))], ...(local?.align.paths ? { paths: local.align.paths } : {}), ...(datumSpan ? { datumSpan } : {}) });
  }
  return out;
}
registerSizingReady(() => { syncMembers(); });
const problems: string[] = [];
export const memberProblems = () => [...problems];
function refuse(id: string, error: unknown, dropped: MemberSlot[], played: boolean) {
  if (played || !drawnAtChosenSize()) return;
  for (const slot of dropped) slot.inBuild = [];
  problems.push((PROJECTS[id]?.label || id) + ': ' + (error as Error).message);
}
const freeStanding = (slot: MemberSlot, span: 'x' | 'y' | 'z' | undefined, mid: THREE.Vector3) => [...slot.registry].flatMap(([key,entry]) => {
  if (!span || (!entry.sceneAsset && !entry.narrationOnly) || MODEL_STATE.BUILD?.exclude?.has(key)) return [];
  return (entry.sceneAsset ? [entry.meshes] : entry.meshes.map(mesh => [mesh])).filter(meshes => {
    const box = atSeat(meshes,() => bounds(meshes));
    return box.min[span] >= mid[span] - 0.05 || box.max[span] <= mid[span] + 0.05;
  });
});
type StageRole = 'scene' | 'context' | 'later';
let revision = 0, combined = false, stagePlaced: unknown[] | null = null;
export const memberRevision = () => revision;
function stageRole(c: Combination, id: string): StageRole {
  const guide = PROJECT_STATE.projKey, rows = c.pairs.flatMap(p => p.assemble ?? []);
  if (rows.some(r => r.partner === guide && r.project === id)) return 'later';
  return rows.some(r => r.project === guide && r.partner === id) ? 'context' : 'scene';
}
export const framesStage = (slot: MemberSlot) => { const c = MATRIX_STATE.MAT?.combination; return !c || stageRole(c,slot.id) === 'scene'; };
const guidesPartner = () => !!MATRIX_STATE.MAT?.combination?.pairs.some(p => p.assemble?.length);
export const partnerMesh = (mesh: THREE.Object3D) => guidesPartner() && slots().some(slot => slot.ds !== PROJECT_STATE.DS && !!slot.cells[0] && inGroup(mesh,slot.cells[0].group));
export const framesMesh = (mesh: THREE.Object3D) => !guidesPartner() || !slots().some(slot => slot.ds !== PROJECT_STATE.DS && !framesStage(slot) && !!slot.cells[0] && inGroup(mesh,slot.cells[0].group));
export interface StageContext { readonly partners: ReadonlySet<string>; readonly replaced: ReadonlySet<string>; readonly seated: boolean }
export const stageContext = (shows: (key: string) => boolean): StageContext => onStage(() => {
  const c = MATRIX_STATE.MAT?.combination, guide = String(PROJECT_STATE.projKey || ''), partners = new Set<string>(), replaced = new Set<string>();
  if (!c) return { partners, replaced, seated: false };
  const all = qualifiedConfig(c,CONFIGURATION_STATE.treeCfg);
  for (const slot of slots()) if (slot.ds !== PROJECT_STATE.DS && stageRole(c,slot.id) === 'context') {
    const standIns = [...pairEffects(c.pairs.filter(p => p.projects.includes(slot.id)),all).get(guide) ?? []];
    if (standIns.length && !standIns.some(id => shows(occurrenceRegistryKey(id)))) continue;
    if (!slot.placed) continue;
    partners.add(slot.id);
    for (const id of standIns) replaced.add(occurrenceRegistryKey(id));
  }
  return { partners, replaced, seated: partners.size > 0 && partners.has(activeAlignOf(c,guide,all)?.partnerId ?? '') };
});
export const showStageMembers = ({ partners }: StageContext) => { onStage(() => {
  const c = MATRIX_STATE.MAT?.combination;
  if (c && guidesPartner()) for (const slot of slots()) if (slot.ds !== PROJECT_STATE.DS && slot.placed && slot.cells[0]) {
    const role = stageRole(c,slot.id);
    slot.cells[0].group.visible = role === 'scene' || (role === 'context' && partners.has(slot.id));
  }
}); };
const stageInputs = () => [MATRIX_STATE.MAT, MODEL_STATE.cells?.[0]?.group, sizingDocument(), narrationDuplicateRegistryRevision()];
export const syncStageMembers = () => { onStage(() => {
  if (!guidesPartner()) restoreConfigureBaseline();
  else if (!stageInputs().every((input,i) => stagePlaced && input === stagePlaced[i])) syncMembers(true);
}); };
export function syncMembers(played = false) {
  const now = !!MATRIX_STATE.MAT?.combination;
  if (now || combined) revision++;
  combined = now;
  stagePlaced = null;
  if (!played) problems.length = 0;
  if (!played && beside) for (const slot of beside.slots) if (slot.ds !== PROJECT_STATE.DS) slot.cells.forEach(cell => cell.group.removeFromParent());
  if (!played) { placeMembers(false); return; }
  const listed = slots().map(slot => ({ slot, sets: slot.sets, paths: slot.paths, inBuild: slot.inBuild }));
  try { placeMembers(true); }
  finally {
    for (const { slot, sets, paths, inBuild } of listed) {
      if (inBuild && !beside) slot.inBuild = inBuild;
      if (sets === undefined) delete slot.sets; else slot.sets = sets;
      if (paths === undefined) delete slot.paths; else slot.paths = paths;
    }
  }
  stagePlaced = stageInputs();
}
function placeMembers(played: boolean) {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination, root = MODEL_STATE.cells?.[0]?.group;
  if (!c || !root) return;
  const cfg = CONFIGURATION_STATE.treeCfg, all = qualifiedConfig(c,cfg), hidden = hiddenParts(cfg), size = effectiveDimensionValues(matrix,CONFIGURATION_STATE.cfgSize,cfg);
  for (const m of c.members) { const slot = slots().find(s => slotIdOf(c,s) === m.id) ?? slotOf(m.id); if (slot) slot.config = memberConfig(c,m,cfg); }
  const primary = slots().find(s => s.ds === PROJECT_STATE.DS) ?? null;
  primary?.copies?.forEach(group => group.removeFromParent());
  if (primary) { delete primary.copies; delete primary.sets; delete primary.paths; }
  primary?.registry.forEach(entry => entry.meshes.forEach(mesh => {
    const d = mesh.userData.compositionDelta;
    if (d && d.pos.every((v,i) => Math.abs(v - mesh.position.getComponent(i)) <= 1e-4)) mesh.position.set(mesh.position.x - d.delta[0], mesh.position.y - d.delta[1], mesh.position.z - d.delta[2]);
    delete mesh.userData.compositionDelta;
    delete mesh.userData.placedSeat;
  }));
  const secondary = slots().flatMap(slot => slot.ds !== PROJECT_STATE.DS && slot.MAT && slot.config && slot.cells[0]?.group ? [{ slot, mat: slot.MAT, config: slot.config, cell: slot.cells[0].group }] : []);
  const drawn = new Set(secondary.filter(({ cell }) => cell.visible).map(({ slot }) => slot));
  const stands = new Map<string, string[]>(), sceneBounds = new Map<string, { min: number[]; max: number[] } | null>();
  for (const { slot, mat, config, cell } of secondary) {
    root.parent?.add(cell); cell.visible = false; slot.placed = false; slot.copies?.forEach(group => group.removeFromParent()); delete slot.copies; delete slot.sets;
    const excluded = matrixExclusion(mat,config).excludedOccurrenceIds;
    for (const id of hidden.get(slot.id) ?? []) excluded.add(id);
    const exclude = new Set([...excluded].map(occurrenceRegistryKey)), selected = selectedOccurrenceIds(mat,config);
    slot.BUILD = {config,variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],exclude};
    const paths = activeAlignOf(c,slot.id,all)?.align.paths, scene = slot.sizes && sizeMemberScene(slot.id,slot.registry,slot.sizes.recipe,config,size);
    sceneBounds.set(slot.id, scene?.bounds ?? null);
    const own = borrowedParts(played ? slot.id : '');
    const inBuild: string[] = [], standing: string[] = [], unlisted = bomExcludedMembers(slot.sequence);
    slot.registry.forEach((entry,key) => {
      const kept = (!paths || String(entry.path || '').split('+').some(s => paths.includes(s))) && !entry.narrationOnly && !exclude.has(key), visible = kept && !slot.hides?.(key);
      const occ = entry.occId || key.replace(/^occ\|/,'');
      if (kept && selected.has(occ)) { standing.push(occ); if (!unlisted.has(occ)) inBuild.push(occ); }
      for (const mesh of entry.meshes) { if (mesh.userData.seat) mesh.position.copy(mesh.userData.seat); delete mesh.userData.compositionDelta; mesh.visible = visible && !own.has(occ); }
    });
    slot.inBuild = inBuild; stands.set(slot.id, standing);
    if (slot.ds.generated) MODEL_STATE.registry?.forEach(entry => {
      for (const mesh of entry.meshes) if (inGroup(mesh, cell)) mesh.visible = true;
    });
  }
  for (const { slot } of secondary) syncMemberSizing(slot, played ? stageRole(c,slot.id) === 'context' : undefined);
  const { localOf, worldOf } = resolveAlignments(matrix,c,cfg,CONFIGURATION_STATE.cfgSize,true,sceneBounds,played);
  let frameShift = new THREE.Matrix4();
  if (primary) {
    const pid = slotIdOf(c,primary);
    try {
      const local = localOf(pid);
      if (local) {
        frameShift = worldOf(pid).clone().invert();
        const pMat = memberMatOf(c,pid,primary), pCfg = primary.config ?? {};
        const pExclude = new Set([...(pMat ? matrixExclusion(pMat,pCfg).excludedOccurrenceIds : []), ...(hidden.get(pid) ?? [])].map(occurrenceRegistryKey));
        if (local.align.paths) {
          const paths = primary.paths = local.align.paths;
          primary.registry.forEach(entry => {
            if (!String(entry.path || '').split('+').some(s => paths.includes(s)))
              for (const mesh of entry.meshes) if (inGroup(mesh, root)) mesh.visible = false;
          });
        }
        if (local.align.datum && local.datum) applyDatumSpan([...meshesOf(primary,[...selectedOccurrenceIds(pMat,pCfg)].filter(id => !hidden.get(pid)?.has(id))), ...(played ? freeStanding(primary,local.align.datum.span,local.datum.mid) : [])],local.align.datum.span,local.datum.mid,local.datum.delta,played);
        if (local.poses && local.poses.length > 1) primary.sets = local.poses.length;
        if (local.poses && local.poses.length > 1 && !played) {
          const [firstPose, ...extraPoses] = local.poses, baseInv = firstPose ? firstPose.clone().invert() : new THREE.Matrix4();
          const meshes = [...primary.registry.entries()].flatMap(([k, r]) => pExclude.has(k) || r.narrationOnly ? [] : r.meshes).filter(mesh => mesh.visible && mesh.userData.cellVi === 0 && inGroup(mesh, root));
          if (!meshes.length) throw new Error('No matching parts for this placement.');
          primary.copies = extraPoses.map(pose => {
            const group = Object.assign(new THREE.Group(), { matrixAutoUpdate: false });
            group.matrix.copy(baseInv.clone().multiply(pose)); meshes.forEach(mesh => group.add(mesh.clone())); root.add(group);
            return group;
          });
        }
      }
    } catch (error) {
      primary.registry.forEach(entry => entry.meshes.forEach(mesh => { delete mesh.userData.placedSeat; }));
      refuse(pid, error, secondary.map(s => s.slot), played);
      return;
    }
  }
  const rootMatrix = played ? new THREE.Matrix4() : new THREE.Matrix4().compose(root.position,root.quaternion,root.scale);
  for (const { slot, cell } of secondary) {
    if (played && stageRole(c,slot.id) === 'later') continue;
    if (played) root.add(cell);
    try {
      const local = localOf(slot.id);
      if (local?.align.datum && local.datum) applyDatumSpan(meshesOf(slot,stands.get(slot.id) ?? []),local.align.datum.span,local.datum.mid,local.datum.delta);
      rootMatrix.clone().multiply(local ? frameShift.clone().multiply(worldOf(local.partnerId)).multiply(local.shiftMatrix) : frameShift).decompose(cell.position,cell.quaternion,cell.scale);
      if (local?.poses) {
        const meshes = [...slot.registry.values()].flatMap(r => r.meshes).filter(mesh => mesh.visible && mesh.userData.cellVi === 0);
        if (!meshes.length) throw new Error('No matching parts for this placement.');
        slot.sets = local.poses.length;
        slot.copies = local.poses.map(pose => {
          const group = Object.assign(new THREE.Group(), { matrixAutoUpdate: false });
          group.matrix.copy(pose); meshes.forEach(mesh => group.add(mesh.clone())); cell.add(group);
          return group;
        });
        for (const mesh of meshes) mesh.visible = false;
      }
      slot.placed = true;
      cell.visible = !played || stageRole(c,slot.id) !== 'context' || drawn.has(slot);
    } catch (error) { refuse(slot.id, error, [slot], played); }
  }
}
