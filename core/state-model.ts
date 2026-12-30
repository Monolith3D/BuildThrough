import type * as THREE from 'three';
import type { BuildSpec } from './build-resolve.ts';
import type { PartDetails } from './part-details.ts';
import type { BuilderFaceGroupCatalog, BuilderManifest, BuilderRegistryEntry } from './state.ts';
import { stateOwner } from './state.ts';

export interface ModelFields {
  MATERIAL_BINDINGS: Record<string, string>;
  PART_DETAILS?: PartDetails;
  FACE_GROUPS: BuilderFaceGroupCatalog;
  MANIFEST: BuilderManifest | null;
  BUILD: BuildSpec | null;
  arrivals?: number;
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
  registry: Map<string, BuilderRegistryEntry>;
  smartObjectDescriptors?: unknown;
  cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }>;
}

const owner = stateOwner<ModelFields>();
export const MODEL_STATE: Readonly<ModelFields> = owner.state;
export const setModel = owner.set;
