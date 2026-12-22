import type * as THREE from 'three';
import type { BuildSpec } from './build-resolve.js';
import type { MaterialBucket } from './materials.js';
import type { BuilderFaceGroupCatalog, BuilderManifest, BuilderRegistryEntry } from './state.js';
import { stateOwner } from './state.js';

export interface ModelFields {
  APPR: Record<string, string>;
  MATERIAL_BINDINGS: Record<string, string>;
  FACE_GROUPS: BuilderFaceGroupCatalog;
  MANIFEST: BuilderManifest | null;
  BUILD: BuildSpec | null;
  matBuckets: MaterialBucket[];
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
  registry: Map<string, BuilderRegistryEntry>;
  smartObjectErrors?: string[];
  smartObjectDescriptors?: unknown;
  cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }>;
}

const owner = stateOwner<ModelFields>();
export const MODEL_STATE: Readonly<ModelFields> = owner.state;
export const setModel = owner.set;

export function modelSlotTarget(): ModelFields {
  return owner.state;
}
