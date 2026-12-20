import * as THREE from 'three';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { MODEL_STATE } from './state-model.js';
import { MATRIX_STATE } from './state-matrix.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { DATASETS, type DatasetRow } from './datasets.js';
import { PROJECTS } from './projects.js';
import { slots, setSlots, slotOf, type MemberSlot } from './member-slots.js';
import { pairs } from './project-selector.js';
import { readBuilderRoute, routeProjects } from './builder-route.js';
import { fetchData } from './data-transport.js';
import { validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { effectiveDimensionValues } from './dimensions.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import type { BuildConfig } from './build-lanes.js';
import { activePairs, combineMatrices, matches, memberConfig, pairEffects, qualifiedConfig, type Alignment, type Place } from './pairs.js';
import { readPartNames } from './part-names.js';
import { readSizeDocumentsFor } from './size-documents.js';
import { sizeMemberScene } from './parametric-scene.js';
import { fetchSequenceDoc } from './sequence-storage.js';
import { configureGroupHides, type ConfigureHideSequence } from './configure-hidden.js';
import { generatorReferenceBox, sceneGenerators } from './project-plugins.js';
import { sizedDatumBounds } from './configure-sizing.js';
import { occurrenceRegistryKey } from './util.js';
import type { BomSource } from './bom.js';

async function json<T>(path: string): Promise<T> {
  const response = await fetchData(path);
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response.json() as Promise<T>;
}

export async function prepareMembers(load: (id:string,ds:DatasetRow) => Promise<MemberSlot>, models: (ds:DatasetRow) => unknown) {
  const ids = routeProjects(readBuilderRoute());
  if (ids.length < 2) return;
  const lease = projectLease();
  const members = await Promise.all(ids.map(async id => {
    const ds = DATASETS[PROJECTS[id]?.sets[0] || ''];
    if (!ds?.matrix) throw new Error('Missing decision tree for ' + id);
    if (id === PROJECT_STATE.projKey) return slots()[0] as MemberSlot;
    const [slot, matrix, bom, names, {doc}] = await Promise.all([
      load(id,ds), json<MatrixDocument>(ds.matrix), ds.derivedPaths.bom ? json<BomSource>(ds.derivedPaths.bom) : null,
      readPartNames(ds.base,ds.partNames !== false), fetchSequenceDoc(ds.seq || id,{surface:'builder'})
    ]);
    const problems = validateMatrixDocument(matrix);
    if (problems.length) throw new Error(id + ': ' + problems.join(', '));
    slot.MAT = reconcileMatrixWithManifest(matrix,slot.MANIFEST).document;
    slot.bom = bom;
    slot.partNames = names;
    const seq = (doc as {seq?: ConfigureHideSequence & {steps?:unknown[]}} | null)?.seq;
    slot.hasGuide = !!seq?.steps?.length;
    slot.hides = configureGroupHides(seq);
    slot.sizes = await readSizeDocumentsFor(matrix,ds.base);
    return slot;
  }));
  if (!lease.current()) throw new Error('Project changed while loading.');
  setSlots(members);
  for (const slot of members) if (slot.ds !== PROJECT_STATE.DS)
    for (const g of sceneGenerators()) if (g.applies(slot.ds)) await g.load({ds:slot.ds,models:models(slot.ds)});
}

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

function alignDatum(slot: MemberSlot, partner: MemberSlot, datum: NonNullable<Alignment['datum']>) {
  const matrix = MATRIX_STATE.MAT?.combination?.members.find(m => m.id === partner.id)?.matrix;
  const selected = selectedOccurrenceIds(matrix ?? partner.MAT,partner.config ?? {});
  const id = datum.occurrences.find(occ => selected.has(occ));
  const part = id && partner.registry.get(occurrenceRegistryKey(id));
  if (!part || !id) throw new Error('The matching part is missing.');
  const live = () => {
    const box = bounds(part.meshes);
    return box.isEmpty() ? null : {min:box.min.toArray(),max:box.max.toArray()};
  };
  const b = partner.ds === PROJECT_STATE.DS ? sizedDatumBounds(id,part.path || '',live) : live();
  if (!b) throw new Error('The matching part has no geometry.');
  const from = new THREE.Box3(new THREE.Vector3().fromArray(datum.min),new THREE.Vector3().fromArray(datum.max));
  const to = new THREE.Box3(new THREE.Vector3().fromArray(b.min),new THREE.Vector3().fromArray(b.max));
  const mid = from.getCenter(new THREE.Vector3()), delta = to.getSize(new THREE.Vector3()).sub(from.getSize(new THREE.Vector3()));
  for (const axis of ['x','y','z'] as const) {
    if (Math.abs(delta[axis]) <= 0.05) continue;
    if (axis !== datum.span) throw new Error('The matching parts differ in size.');
    for (const key of slot.drawn ?? []) {
      const meshes = slot.registry.get(occurrenceRegistryKey(key))?.meshes ?? [];
      const box = bounds(meshes);
      if (box.isEmpty()) continue;
      if (box.min[axis] < mid[axis] - 0.05 && box.max[axis] > mid[axis] + 0.05) throw new Error('A part crosses both ends.');
      const direction = box.max[axis] <= mid[axis] + 0.05 ? -1 : 1;
      for (const mesh of meshes) mesh.position[axis] += direction * delta[axis]/2;
    }
  }
  return to.getCenter(new THREE.Vector3()).sub(mid);
}

const problems: string[] = [];
export const memberProblems = () => [...problems];
export function syncMembers() {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination, root = MODEL_STATE.cells?.[0]?.group;
  problems.length = 0;
  if (!c || !root) return;
  const cfg = CONFIGURATION_STATE.treeCfg, all = qualifiedConfig(c,cfg), hidden = hiddenParts(cfg);
  const size = effectiveDimensionValues(matrix,CONFIGURATION_STATE.cfgSize,cfg);
  for (const m of c.members) {
    const slot = slotOf(m.id);
    if (slot) slot.config = memberConfig(c,m,cfg);
  }
  for (const slot of slots()) {
    if (slot.ds === PROJECT_STATE.DS || !slot.MAT || !slot.config) continue;
    const cell = slot.cells[0]?.group;
    if (!cell) continue;
    cell.visible = false;
    cell.position.copy(root.position);
    cell.quaternion.copy(root.quaternion);
    cell.scale.copy(root.scale);
    slot.copies?.forEach(group => group.removeFromParent());
    delete slot.copies;
    const excluded = matrixExclusion(slot.MAT,slot.config).excludedOccurrenceIds;
    for (const id of hidden.get(slot.id) ?? []) excluded.add(id);
    const exclude = new Set([...excluded].map(occurrenceRegistryKey));
    slot.BUILD = {config:slot.config,variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],exclude};
    const selected = selectedOccurrenceIds(slot.MAT,slot.config);
    const pair = c.pairs.find(p => p.align?.some(a => a.project === slot.id && matches(a.when,all)));
    const align = pair?.align?.find(a => a.project === slot.id && matches(a.when,all));
    const partner = slotOf(pair?.projects.find(id => id !== slot.id) || '');
    try {
      const scene = slot.sizes && sizeMemberScene(slot.id,slot.registry,slot.sizes.recipe,slot.config,size);
      const drawn: string[] = [];
      slot.registry.forEach((entry,key) => {
        const path = String(entry.path || '').split('+');
        const wanted = !align?.paths || align.paths.some(s => path.includes(s));
        const visible = wanted && !entry.narrationOnly && !exclude.has(key) && !slot.hides?.(key);
        const id = entry.occId || key.replace(/^occ\|/,'');
        if (visible && selected.has(id)) drawn.push(id);
        for (const mesh of entry.meshes) {
          if (mesh.userData.seat) mesh.position.copy(mesh.userData.seat);
          mesh.visible = visible;
        }
      });
      slot.drawn = drawn;
      let shift = new THREE.Vector3();
      if (align?.datum && partner) shift = alignDatum(slot,partner,align.datum);
      if (align?.matchBounds && partner) {
        const box = generatorReferenceBox({dataset:partner.ds,matrix,config:cfg,cfgSize:size});
        if (!box || !scene) throw new Error('The matching outlines are unavailable.');
        shift = new THREE.Vector3(...box.min).sub(new THREE.Vector3(...scene.bounds.min));
        if (box.max.some((v,i) => Math.abs(v - shift.getComponent(i) - Number(scene.bounds.max[i])) > 0.05))
          throw new Error('The outlines do not match at this size.');
      }
      cell.position.add(shift.multiply(root.scale).applyQuaternion(root.quaternion));
      if (align?.points) {
        const poses = placements(align,all,size);
        if (!poses.length) throw new Error('No matching placement for this choice.');
        const meshes = [...slot.registry.values()].flatMap(r => r.meshes).filter(mesh => mesh.visible && mesh.userData.cellVi === 0);
        if (!meshes.length) throw new Error('No matching parts for this placement.');
        slot.copies = poses.map(pose => {
          const group = new THREE.Group();
          group.matrixAutoUpdate = false;
          group.matrix.copy(pose);
          for (const mesh of meshes) group.add(mesh.clone());
          cell.add(group);
          return group;
        });
        for (const mesh of meshes) mesh.visible = false;
      }
      cell.visible = true;
    } catch (error) {
      slot.drawn = [];
      problems.push((PROJECTS[slot.id]?.label || slot.id) + ': ' + (error as Error).message);
    }
  }
}
