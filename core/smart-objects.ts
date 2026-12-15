import * as THREE from 'three';
import { ST } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { at, must } from './checked.js';
import { smartObjectTarget, smartStepStateId, type SmartObjectRecord, type TimelineSequence } from './stage-timeline.js';
import { playbackEntranceOffset } from './playback-runtime.js';
import { activeBuild, stepAdmissionAffectsVariant, stepAffectsVariant, variantInBuild } from './sequence.js';
import type { BuilderRegistryEntry } from './state.js';
import { clamp, ease, inCell, inVar, meshOpacity, occurrenceRegistryKey } from './util.js';
import { refreshSmartObjectExclusions, smartObjectDescriptorFields } from './smart-object-membership.js';
import { assemblySmartObjects, currentAssemblySource, type AssemblySource } from './assembly-source.js';
import { isConfigureScene } from './configure-document.js';

export interface SmartObjectInstance {
  meshes: THREE.Mesh[];
  label?: string;
  replacesOccurrenceIds?: string[];
  apply(startState: string, endState: string, progress: number): void;
  stateOrder?(): readonly string[];
  drivenRotations?(): readonly SmartObjectDrivenRotation[];
  followsCarriers?(): boolean;
  hasFailed?(): boolean;
  dispose?(): void;
  placementAnchor?: string | null;
  previewObject?(): SmartObjectPreview | null;
}
export interface SmartObjectPreview {
  object: THREE.Object3D;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[]
}
export interface SmartObjectInstanceContext {
  record: SmartObjectRecord;
  stageId: string;
  vi: number;
  parent: THREE.Object3D
}
export interface SmartObjectDriver { create(context: SmartObjectInstanceContext): SmartObjectInstance | null }
export interface SmartObjectDrivenRotation {
  key: string;
  vi: number;
  axis: THREE.Vector3;
  angle: number
}
export interface SmartObjectRuntimeRow {
  instance: SmartObjectInstance;
  startState: string;
  endState: string;
  start: number;
  duration: number
}
interface SmartObjectMaterialHooks { join(roots: THREE.Object3D[]): void; leave(root: THREE.Object3D): void }
interface DrivenRotationMemo { base: THREE.Quaternion; written: THREE.Quaternion; live: boolean }
interface ConfigureStateCache {
  seq: AssemblySource;
  build: unknown;
  registry: unknown;
  seqRev: number;
  byVi: Map<number, string>
}

const drivenQuat = new THREE.Quaternion(), smartEntranceOffset = new THREE.Vector3();
const drivers = new Map<string, SmartObjectDriver>();
const configureStateCache = new WeakMap<SmartObjectRecord, ConfigureStateCache>();
const detachedStatics: { mesh: THREE.Mesh; parent: THREE.Object3D }[] = [];
const replacedStaticEntries: BuilderRegistryEntry[] = [];
let materialHooks: SmartObjectMaterialHooks | null = null;

export const registerSmartObjectDriver = (kind: string, driver: SmartObjectDriver) => {
  drivers.set(String(kind), driver);
};
export const smartObjectDriver = (kind: string) => drivers.get(String(kind)) || null;
export const setSmartObjectMaterialHooks = (hooks: SmartObjectMaterialHooks | null) => { materialHooks = hooks; };

export function applySmartObjectDrivenRotations(instance: SmartObjectInstance) {
  const rows = instance.drivenRotations?.();
  if (!rows?.length || instance.meshes.some(m => MODEL_STATE.registry?.get(String(m.userData.partKey ?? ''))?.narrationOnly)) return;
  for (const row of rows) {
    const entry = MODEL_STATE.registry.get(row.key);
    if (!entry) continue;
    for (const mesh of entry.meshes) {
      if (mesh.userData.cellVi != null && Number(mesh.userData.cellVi) !== row.vi) continue;
      let memo = mesh.userData.drivenRotation as DrivenRotationMemo | undefined;
      if (!memo) {
        memo = { base: new THREE.Quaternion(), written: new THREE.Quaternion(), live: false };
        mesh.userData.drivenRotation = memo;
      }
      if (!memo.live || !memo.written.equals(mesh.quaternion)) memo.base.copy(mesh.quaternion);
      if (!row.angle) {
        if (memo.live) {
          mesh.quaternion.copy(memo.base);
          memo.live = false;
        }
        continue;
      }
      mesh.quaternion.copy(drivenQuat.setFromAxisAngle(row.axis, row.angle)).multiply(memo.base);
      memo.written.copy(mesh.quaternion);
      memo.live = true;
    }
  }
}

function finalStateOf(seq: AssemblySource, stageId: string, record: SmartObjectRecord) {
  if (isConfigureScene(seq)) {
    const key = seq.objects.find(item => item.stageId === stageId && item.record.id === record.id && item.record.kind === record.kind)?.stepOrder.at(-1);
    return (key && smartStepStateId(record.stepStates[key])) || record.initialState;
  }
  const segments = seq.stageTimelines?.[stageId]?.segments || [];
  for (let i = segments.length - 1; i >= 0; i--) {
    const state = smartStepStateId(record.stepStates?.[at(segments, i).stepKey]);
    if (state) return state;
  }
  return record.initialState;
}

function reachedStates(seq: AssemblySource, stageId: string, record: SmartObjectRecord, vi: number | null | undefined): string[] {
  if (isConfigureScene(seq)) {
    const row = seq.objects.find(item => item.stageId === stageId && item.record.id === record.id && item.record.kind === record.kind);
    return (row?.stepOrder || []).filter(key => vi == null || stepAdmissionAffectsVariant(must(seq.admission[key], 'admission of ' + key), vi))
      .map(key => smartStepStateId(record.stepStates[key])).filter(Boolean);
  }
  const stepByKey = new Map((seq.steps || []).map(step => [step.key, step])), out: string[] = [];
  for (const segment of seq.stageTimelines?.[stageId]?.segments || []) {
    const state = smartStepStateId(record.stepStates?.[segment.stepKey]);
    if (!state) continue;
    const step = stepByKey.get(segment.stepKey);
    if (vi != null && step && !stepAffectsVariant(step, vi)) continue;
    out.push(state);
  }
  return out;
}

export function smartObjectConfigureState(seq: AssemblySource | null | undefined, stageId: string, record: SmartObjectRecord, instance?: SmartObjectInstance | null, vi?: number | null) {
  if (!seq) return record.initialState;
  const cacheVi = vi == null ? -1 : vi, rawCached = configureStateCache.get(record);
  const cached = rawCached && rawCached.seq === seq && rawCached.build === activeBuild() && rawCached.registry === MODEL_STATE.registry && rawCached.seqRev === (SEQUENCE_STATE.seqRev || 0) ? rawCached : null;
  const hit = cached?.byVi.get(cacheVi);
  if (hit != null) return hit;
  const reached = reachedStates(seq, stageId, record, vi);
  const candidates = reached.length ? reached : [finalStateOf(seq, stageId, record)];
  let resolved = candidates[candidates.length - 1] || record.initialState;
  const order = instance?.stateOrder?.();
  if (order?.length) {
    const rank = new Map(order.map((state, index) => [state, index]));
    let best = -1;
    for (const state of candidates) {
      const value = rank.get(state);
      if (value != null && value >= best) {
        best = value;
        resolved = state;
      }
    }
  }
  const bucket = cached || { seq, build: activeBuild(), registry: MODEL_STATE.registry, seqRev: SEQUENCE_STATE.seqRev || 0, byVi: new Map<number, string>() };
  bucket.byVi.set(cacheVi, resolved);
  configureStateCache.set(record, bucket);
  return resolved;
}

export function resolveSmartObjectWindow(seq: TimelineSequence | null | undefined, stageId: string | null | undefined, stepKey: string | null | undefined, owner: { stageId: string; record: SmartObjectRecord }) {
  const record = owner.record;
  if (!seq || !stageId) return { start: record.initialState, end: record.initialState };
  if (stageId !== owner.stageId) {
    const order = seq.stageOrder || Object.keys(seq.stageTimelines || {});
    const held = order.indexOf(stageId) < order.indexOf(owner.stageId) ? record.initialState : finalStateOf(seq, owner.stageId, record);
    return { start: held, end: held };
  }
  const segments = seq.stageTimelines?.[owner.stageId]?.segments || [];
  const stepIndex = segments.findIndex(segment => segment.stepKey === stepKey);
  let start = record.initialState, end = record.initialState;
  segments.forEach((segment, index) => {
    const state = smartStepStateId(record.stepStates?.[segment.stepKey]);
    if (!state || stepIndex < 0 || index > stepIndex) return;
    end = state;
    if (index < stepIndex) start = state;
  });
  return { start, end };
}

function seatSmartObjectMeshes(instance: SmartObjectInstance, entranceDistance = 0, entranceRight?: THREE.Vector3, progress = 1) {
  for (const mesh of instance.meshes) {
    const seat = mesh.userData.seat as { x: number; y: number; z: number } | undefined;
    if (!seat) continue;
    if (entranceDistance && entranceRight && mesh.parent) {
      playbackEntranceOffset(smartEntranceOffset, mesh.parent, entranceDistance, entranceRight, progress);
      mesh.position.set(seat.x + smartEntranceOffset.x, seat.y + smartEntranceOffset.y, seat.z + smartEntranceOffset.z);
    } else if (mesh.position.x !== seat.x || mesh.position.y !== seat.y || mesh.position.z !== seat.z) mesh.position.set(seat.x, seat.y, seat.z);
  }
}

export function applySmartObjectRuntimeRow(row: SmartObjectRuntimeRow, tt: number, frame?: { entranceDistance?: number; entranceRight?: THREE.Vector3 }) {
  const progress = ease(clamp((tt - row.start) / Math.max(1, row.duration), 0, 1));
  seatSmartObjectMeshes(row.instance, frame?.entranceDistance || 0, frame?.entranceRight, progress);
  row.instance.apply(row.startState, row.endState, progress);
  applySmartObjectDrivenRotations(row.instance);
}

export const replacedStaticKeys = (instances: Map<number, SmartObjectInstance>): string[] =>
  [...new Set([...instances.values()].flatMap(instance => (instance.replacesOccurrenceIds || []).map(occurrenceRegistryKey)))];

export function applySmartObjectsConfigureState(seq: AssemblySource | null | undefined = currentAssemblySource(), excluded?: (key: string) => boolean) {
  if (!seq) return;
  MODEL_STATE.registry.forEach(entry => {
    const smart = entry.smartObject;
    if (!smart) return;
    smart.instances.forEach((instance, vi) => {
      const state = smartObjectConfigureState(seq, smart.stageId, smart.record, instance, vi);
      seatSmartObjectMeshes(instance);
      instance.apply(state, state, 1);
      applySmartObjectDrivenRotations(instance);
    });
    const replaced = replacedStaticKeys(smart.instances).filter(key => MODEL_STATE.registry.has(key));
    const target = smartObjectTarget(smart.record);
    const hidden = !!entry.narrationOnly || (!!excluded && (excluded(target) || (replaced.length > 0 && replaced.every(excluded))));
    for (const mesh of entry.meshes) {
      const cellVi = mesh.userData.cellVi != null ? Number(mesh.userData.cellVi) : (CURSOR_STATE.previewVariant ?? 0);
      mesh.visible = !hidden && inCell(mesh) && (CURSOR_STATE.previewVariant == null || inVar(entry, CURSOR_STATE.previewVariant)) && variantInBuild(target, cellVi) && !smart.instances.get(cellVi)?.hasFailed?.();
      if (mesh.visible) meshOpacity(mesh, 1);
    }
  });
}

export function syncSmartObjectRegistry(seq: AssemblySource | null | undefined = currentAssemblySource()): { objects: number; instances: number; errors: string[] } {
  const stale: string[] = [];
  MODEL_STATE.registry.forEach((entry, key) => { if (entry.smartObject) stale.push(key); });
  for (const key of stale) {
    const entry = MODEL_STATE.registry.get(key);
    entry?.meshes.forEach(mesh => {
      materialHooks?.leave(mesh);
      mesh.removeFromParent();
    });
    entry?.smartObject?.instances.forEach(instance => instance.dispose?.());
    MODEL_STATE.registry.delete(key);
  }
  detachedStatics.forEach(({ mesh, parent }) => { if (!mesh.parent) parent.add(mesh); });
  detachedStatics.length = 0;
  replacedStaticEntries.forEach(entry => { delete entry.replacedBySmartObject; });
  replacedStaticEntries.length = 0;

  const result = { objects: 0, instances: 0, errors: [] as string[] };
  if (!seq) {
    setModel('smartObjectErrors', []);
    return result;
  }
  for (const { stageId, record } of assemblySmartObjects(seq)) {
    const target = smartObjectTarget(record), driver = smartObjectDriver(record.kind);
    if (!driver) {
      result.errors.push('Smart object ' + target + ' has no registered ' + record.kind + ' driver');
      continue;
    }
    if (MODEL_STATE.registry.has(target)) {
      result.errors.push('Smart object ' + target + ' collides with an existing registry key');
      continue;
    }
    const instances = new Map<number, SmartObjectInstance>();
    const meshes: THREE.Mesh[] = [];
    const members = new Set<number>();
    (MODEL_STATE.cells || []).forEach((cell, vi) => {
      if (!cell?.group) return;
      let instance: SmartObjectInstance | null = null;
      try { instance = driver.create({ record, stageId, vi, parent: cell.group }); }
      catch (error) {
        result.errors.push('Smart object ' + target + ' driver failed for cell ' + vi + ': ' + (error instanceof Error ? error.message : String(error)));
        return;
      }
      if (!instance) return;
      instances.set(vi, instance);
      members.add(vi);
      for (const mesh of instance.meshes) {
        mesh.visible = false;
        mesh.userData = { ...mesh.userData, partKey: target, cellVi: vi, seat: mesh.userData.seat || mesh.position.clone() };
        if (!mesh.parent) cell.group.add(mesh);
        meshes.push(mesh);
      }
    });
    if (!instances.size) {
      result.errors.push('Smart object ' + target + ' produced no renderable instance');
      continue;
    }
    const entry: BuilderRegistryEntry = {
      meshes, members,
      name: [...instances.values()].find(instance => instance.label)?.label || ('Smart ' + record.kind + ' · ' + record.id),
      smartObject: { stageId, record, instances },
      ...(record.buildCells ? { buildCells: record.buildCells } : {}),
      ...((record.role ?? smartObjectDescriptorFields(record.descriptor)?.role) === 'narration' ? { narrationOnly: true, narrationStageId: stageId } : {})
    };
    MODEL_STATE.registry.set(target, entry);
    if (!entry.narrationOnly) for (const key of replacedStaticKeys(instances)) {
      const staticEntry = MODEL_STATE.registry.get(key);
      if (!staticEntry) continue;
      staticEntry.replacedBySmartObject = true;
      replacedStaticEntries.push(staticEntry);
      for (const mesh of staticEntry.meshes) if (mesh.parent) {
        detachedStatics.push({ mesh, parent: mesh.parent });
        mesh.parent.remove(mesh);
      }
    }
    result.objects++;
    result.instances += instances.size;
  }
  setModel('smartObjectErrors', result.errors.slice());
  if (result.errors.length) console.warn('[builder] smart object runtime skipped invalid records', result.errors);
  refreshSmartObjectExclusions(MODEL_STATE.BUILD, seq);
  if (MODEL_STATE.VIEW_BUILD !== MODEL_STATE.BUILD) refreshSmartObjectExclusions(MODEL_STATE.VIEW_BUILD, seq);
  ST._logicalBuildPaths = null;
  if (materialHooks && ST.pivot && Array.isArray(MODEL_STATE.matBuckets) && MODEL_STATE.matBuckets.length) {
    const allMeshes: THREE.Object3D[] = [];
    MODEL_STATE.registry.forEach(entry => { if (entry.smartObject) allMeshes.push(...entry.meshes); });
    if (allMeshes.length) materialHooks.join(allMeshes);
  }
  return result;
}
