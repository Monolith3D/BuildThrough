import * as THREE from 'three';
import { ST } from './state.js';
import { allPartners, openProject, ownerOf, type LoadedProject, type Owner } from './build-projects.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import type { BuildGuide, DrawnThing } from './guide.js';
import { narrates } from './smart-descriptor.js';
import type { BuilderRegistryEntry } from './state.js';
import { clamp, ease, meshOpacity, occurrenceRegistryKey } from './util.js';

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
export interface SmartObjectInstanceContext { record: DrawnThing; parent: THREE.Object3D; owner: () => Owner }
export interface SmartObjectDriver { create(context: SmartObjectInstanceContext): SmartObjectInstance | null }
export interface SmartObjectDrivenRotation { key: string; axis: THREE.Vector3; angle: number }
export interface SmartObjectRuntimeRow {
  instance: SmartObjectInstance;
  startState: string;
  endState: string;
  start: number;
  duration: number
}
interface SmartObjectMaterialHooks { join(roots: THREE.Object3D[]): void; leave(roots: readonly THREE.Object3D[]): void }
const drivenQuat = new THREE.Quaternion(), smartEntranceOffset = new THREE.Vector3(), parentTurn = new THREE.Quaternion();
const drivers = new Map<string, SmartObjectDriver>();
const detachedStatics: { mesh: THREE.Mesh; parent: THREE.Object3D }[] = [];
const replacedStaticEntries: BuilderRegistryEntry[] = [];
const drawnThings: { registry: LoadedProject['registry']; key: string; entry: BuilderRegistryEntry }[] = [];
let materialHooks: SmartObjectMaterialHooks | null = null;

export const registerSmartObjectDriver = (kind: string, driver: SmartObjectDriver) => {
  drivers.set(String(kind), driver);
};
export const smartObjectDriver = (kind: string) => drivers.get(String(kind)) || null;
export const setSmartObjectMaterialHooks = (hooks: SmartObjectMaterialHooks | null) => { materialHooks = hooks; };

export function applySmartObjectDrivenRotations(instance: SmartObjectInstance, registry = MODEL_STATE.registry) {
  const rows = instance.drivenRotations?.();
  if (!rows?.length || instance.meshes.some(m => registry.get(String(m.userData.partKey ?? ''))?.narrationOnly)) return;
  for (const row of rows) {
    const entry = registry.get(row.key);
    if (!entry) continue;
    for (const mesh of entry.meshes) {
      const memo = mesh.userData.drivenRotation ??= { made: (mesh.userData.baseQuat ?? mesh.quaternion).clone(), base: new THREE.Quaternion(), written: new THREE.Quaternion(), live: false };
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

export function smartObjectConfigureState(object: DrawnThing, instance?: SmartObjectInstance, guide = GUIDE_STATE.OPEN): string {
  const states = (guide?.pages ?? []).flatMap(page => page.drawn.filter(({ key }) => key === object.key).map(({ to }) => to)), order = instance?.stateOrder?.() ?? [];
  let best = states.at(-1) ?? object.initialState, rank = -1;
  for (const state of states) if (order.indexOf(state) >= Math.max(0, rank)) { rank = order.indexOf(state); best = state; }
  return best;
}

export const entranceOffset = (target: THREE.Vector3, parent: THREE.Object3D, distance: number, right: THREE.Vector3, progress: number): THREE.Vector3 =>
  target.copy(right).applyQuaternion(parent.getWorldQuaternion(parentTurn).invert()).multiplyScalar(distance * (1 - progress));

function seatSmartObjectMeshes(instance: SmartObjectInstance, entranceDistance = 0, entranceRight?: THREE.Vector3, progress = 1) {
  for (const mesh of instance.meshes) {
    const seat = mesh.userData.seat as { x: number; y: number; z: number } | undefined;
    if (!seat) continue;
    if (entranceDistance && entranceRight && mesh.parent) {
      entranceOffset(smartEntranceOffset, mesh.parent, entranceDistance, entranceRight, progress);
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

export function applySmartObjectsConfigureState(excluded?: (key: string) => boolean, registry = MODEL_STATE.registry, guide: BuildGuide | null = GUIDE_STATE.OPEN): void {
  registry.forEach((entry, key) => {
    const smart = entry.smartObject;
    if (!smart) return;
    const { instance, record } = smart, replaced = (instance.replacesOccurrenceIds ?? []).map(occurrenceRegistryKey).filter(part => registry.has(part));
    const drawn = !entry.narrationOnly && !(excluded && (excluded(key) || (replaced.length > 0 && replaced.every(excluded)))) && guide?.holds(key) === true;
    if (drawn) {
      const state = smartObjectConfigureState(record, instance, guide);
      seatSmartObjectMeshes(instance);
      instance.apply(state, state, 1);
      applySmartObjectDrivenRotations(instance, registry);
    }
    for (const mesh of entry.meshes) {
      mesh.visible = drawn && !instance.hasFailed?.();
      if (mesh.visible) meshOpacity(mesh, 1);
    }
  });
}

export function syncSmartObjectRegistry(): { objects: number; errors: string[] } {
  materialHooks?.leave(drawnThings.flatMap(({ entry }) => entry.meshes));
  for (const { registry, key, entry } of drawnThings) {
    for (const mesh of entry.meshes) mesh.removeFromParent();
    entry.smartObject?.instance.dispose?.();
    registry.delete(key);
  }
  drawnThings.length = 0;
  detachedStatics.forEach(({ mesh, parent }) => { if (!mesh.parent) parent.add(mesh); });
  detachedStatics.length = 0;
  replacedStaticEntries.forEach(entry => { delete entry.replacedBySmartObject; });
  replacedStaticEntries.length = 0;
  const result = { objects: 0, errors: [] as string[] }, drawn = [openProject(), ...allPartners()].flatMap(project => drawThings(project, result));
  if (result.errors.length) console.warn('[builder] drawn objects left out', result.errors);
  if (materialHooks && ST.pivot && MODEL_STATE.matBuckets?.length && drawn.length) materialHooks.join(drawn);
  return result;
}

function drawThings({ id, role, guide, cell, registry, smartObjects }: LoadedProject, result: { objects: number; errors: string[] }): THREE.Object3D[] {
  const table = (smartObjects as { descriptors?: Record<string, { extends?: string; role?: string }> } | null | undefined)?.descriptors, drawn: THREE.Object3D[] = [];
  for (const record of cell ? guide?.drawn ?? [] : []) {
    const { key } = record, driver = smartObjectDriver(record.kind), narration = narrates(record, table);
    if (narration && role !== 'guide') continue;
    let instance: SmartObjectInstance | null = null;
    try { instance = driver && !registry.has(key) ? driver.create({ record, parent: cell as THREE.Object3D, owner: () => ownerOf(id) }) : null; }
    catch (error) { result.errors.push(key + ': ' + (error instanceof Error ? error.message : String(error))); continue; }
    if (!instance) { result.errors.push(key + (driver ? ' drew nothing' : ' has no registered ' + record.kind + ' driver')); continue; }
    for (const mesh of instance.meshes) {
      mesh.visible = false;
      mesh.userData = { ...mesh.userData, partKey: key, cellVi: 0, seat: mesh.userData.seat || mesh.position.clone() };
      if (!mesh.parent) cell?.add(mesh);
      drawn.push(mesh);
    }
    const entry: BuilderRegistryEntry = { meshes: instance.meshes, name: instance.label || 'Smart ' + record.kind + ' · ' + record.id, smartObject: { record, instance }, ...(narration ? { narrationOnly: true } : {}) };
    registry.set(key, entry);
    drawnThings.push({ registry, key, entry });
    if (!narration) for (const part of new Set((instance.replacesOccurrenceIds ?? []).map(occurrenceRegistryKey))) {
      const entry = registry.get(part);
      if (!entry) continue;
      entry.replacedBySmartObject = true;
      replacedStaticEntries.push(entry);
      for (const mesh of entry.meshes) if (mesh.parent) {
        detachedStatics.push({ mesh, parent: mesh.parent });
        mesh.parent.remove(mesh);
      }
    }
    result.objects++;
  }
  return drawn;
}
