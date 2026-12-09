import type * as THREE from 'three';
import type { BuildSpec, VariantIndexRow } from './build-resolve.js';
import type { MaterialBucket } from './materials.js';
import type { BuilderFaceGroupCatalog, BuilderManifest, BuilderRegistryEntry, BuilderVariant } from './state.js';
import { stateOwner } from './state-owner.js';

export interface ModelFields {
  APPR: Record<string, string>;
  MATERIAL_BINDINGS: Record<string, string>;
  FACE_GROUPS: BuilderFaceGroupCatalog;
  MANIFEST: BuilderManifest | null;
  BUILD: BuildSpec | null;
  VIEW_BUILD: BuildSpec | null;
  BUILD_VARIANT_MAP: Record<string, string[]> | null;
  VARIANT_INDEX: VariantIndexRow[] | null;
  matBuckets: MaterialBucket[];
  variants: Array<BuilderVariant | null>;
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
  registry: Map<string, BuilderRegistryEntry>;
  narrationDuplicateErrors?: string[];
  smartObjectErrors?: string[];
  smartObjectDescriptors?: unknown;
  cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }>;
  nVar: number;
}

const owner = stateOwner<ModelFields>();
export const MODEL_STATE: Readonly<ModelFields> = owner.state;
export const setModel = owner.set;

export function modelSlotTarget(): ModelFields {
  return owner.state;
}
