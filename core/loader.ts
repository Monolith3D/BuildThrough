import * as THREE from 'three';
import { ST, type BuilderRegistryEntry } from './state.js';
import { modelSlotTarget } from './state-model.js';
import { indexOccurrenceSlots, occPosKey } from './instance.js';
import { sani, occurrenceRegistryKey } from './util.js';
import type { MeshLibrary } from './meshlib.js';
import { effectiveMatrixMm, type MeshFrame } from './placement.js';

interface LoaderPart {
  narrationOnly?: boolean;
  sceneAsset?: BuilderRegistryEntry['sceneAsset'];
  occId?: string;
  comp?: string;
  componentId?: string;
  geomId?: string;
  name?: string;
  rel?: string[];
  path?: string;
  sourcePath?: string;
  c?: number[];
  m?: number[];
  meshFrame?: MeshFrame;
}
interface ShareTarget {
  registry: Map<string, BuilderRegistryEntry>;
  cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }>;
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
  id?: string;
}

class ModelGroup extends THREE.Group {
  override updateMatrixWorld(force?: boolean): void {
    const { children } = this;
    this.children = children.filter(child => child.visible);
    try { super.updateMatrixWorld(force); } finally { this.children = children; }
  }
}

export function buildShared(parts: readonly LoaderPart[], library: MeshLibrary, target: ShareTarget = modelSlotTarget()) {
  const pool = new Map<string, LoaderPart>(), cell = new ModelGroup(), missing = new Set<string>();
  for (const part of parts) {
    const id = String(part.occId || occPosKey(part));
    if (!pool.has(id)) pool.set(id, part);
  }
  pool.forEach((part, id) => {
    const key = occurrenceRegistryKey(id), name = part.name || part.rel?.at(-1) || part.comp || part.componentId || part.geomId || key;
    target.registry.set(key, {
      meshes: [], name, comp: part.comp || part.componentId || part.geomId || name, occId: part.occId || '', geomId: part.geomId || '', componentId: part.componentId || '',
      c: part.c, m: part.m, path: part.path || '', sourcePath: part.sourcePath || part.path || '',
      ...(part.meshFrame ? { meshFrame: part.meshFrame } : {}), ...(part.narrationOnly ? { narrationOnly: true } : {}), ...(part.sceneAsset ? { sceneAsset: part.sceneAsset } : {}),
    });
  });
  indexOccurrenceSlots(target.registry, target);
  ST.spreadRoot.add(cell);
  target.cells[0] = { group: cell, root: cell };
  pool.forEach((part, id) => {
    if (!Array.isArray(part.m) || part.m.length !== 16) {
      if (Object.hasOwn(part, 'meshFrame')) throw new Error('mesh frame requires a source occurrence matrix');
      return;
    }
    const partKey = occurrenceRegistryKey(id), component = sani(part.comp || part.componentId || part.geomId || ''), sources = library.get(component);
    if (!sources) { missing.add(component); return; }
    ST._m4.fromArray(effectiveMatrixMm(part)).transpose();
    for (const source of sources) {
      const mesh = new THREE.Mesh(source.geom, source.mat.clone());
      if (part.narrationOnly) mesh.visible = false;
      ST._m4.decompose(mesh.position, mesh.quaternion, mesh.scale);
      Object.assign(mesh.userData, { partKey, cellVi: 0, geometryMeshIndex: source.meshIndex ?? 0, seat: mesh.position.clone() }, target.id ? { slotId: target.id } : {});
      cell.add(mesh);
      target.registry.get(partKey)?.meshes.push(mesh);
    }
  });
  if (missing.size) console.warn('no library mesh for', [...missing]);
}
