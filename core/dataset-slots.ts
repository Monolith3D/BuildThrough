import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { PROJECT_STATE, setProject } from './state-project.js';
import { at } from './checked.js';
import { NAMESPACE_JOIN } from './composition.js';
import type { DatasetRow } from './datasets.js';
import type { BuildSpec, MatrixDocument, VariantIndexRow } from './build-resolve.js';
import type { BuilderManifest, BuilderRegistryEntry, BuilderVariant } from './state.js';

export interface DatasetSlot {
  id: string;
  ds: DatasetRow;
  role: 'owner' | 'contributor';
  registry: Map<string, BuilderRegistryEntry>;
  variants: Array<BuilderVariant | null>;
  cells: Array<{ group: import('three').Object3D; root: import('three').Object3D }>;
  MANIFEST: BuilderManifest | null;
  MAT: MatrixDocument | null;
  BUILD: BuildSpec | null;
  VARIANT_INDEX: VariantIndexRow[] | null;
  nVar: number;
  APPR: Record<string, string>;
  MATERIAL_BINDINGS: Record<string, string>;
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
}

export const anchorSlot = (): DatasetSlot => ({
  get id() { return PROJECT_STATE.dsKey || PROJECT_STATE.DS?.id || ''; },
  get ds() { return PROJECT_STATE.DS; }, role: 'owner',
  get registry() {
    return MODEL_STATE.registry;
  }, get variants() {
    return MODEL_STATE.variants;
  }, get cells() {
    return MODEL_STATE.cells;
  },
  get MANIFEST() { return MODEL_STATE.MANIFEST; }, set MANIFEST(v) { setModel('MANIFEST', v); },
  get MAT() { return MATRIX_STATE.MAT; }, set MAT(v) { setMatrix('MAT', v); },
  get BUILD() { return MODEL_STATE.BUILD; }, set BUILD(v) { setModel('BUILD', v); },
  get VARIANT_INDEX() { return MODEL_STATE.VARIANT_INDEX; }, set VARIANT_INDEX(v) { setModel('VARIANT_INDEX', v); },
  get nVar() { return MODEL_STATE.nVar; }, set nVar(v) { setModel('nVar', v); },
  get APPR() { return MODEL_STATE.APPR; }, set APPR(v) { setModel('APPR', v); },
  get MATERIAL_BINDINGS() {
    return MODEL_STATE.MATERIAL_BINDINGS;
  }, set MATERIAL_BINDINGS(v) {
    setModel('MATERIAL_BINDINGS', v);
  },
  get OCCURRENCE_SLOTS() {
    return MODEL_STATE.OCCURRENCE_SLOTS;
  }, set OCCURRENCE_SLOTS(v) {
    setModel('OCCURRENCE_SLOTS', v);
  },
  get OCCURRENCE_SLOT_REP() {
    return MODEL_STATE.OCCURRENCE_SLOT_REP;
  }, set OCCURRENCE_SLOT_REP(v) {
    setModel('OCCURRENCE_SLOT_REP', v);
  },
});

export const contributorSlot = (id: string, ds: DatasetRow): DatasetSlot => ({
  id, ds, role: 'contributor', registry: new Map(), variants: [], cells: [], MANIFEST: null, MAT: null, BUILD: null, VARIANT_INDEX: null, nVar: 0,
  APPR: {}, MATERIAL_BINDINGS: {}, OCCURRENCE_SLOTS: new Map(), OCCURRENCE_SLOT_REP: new Map(),
});

export const setSlots = (list: DatasetSlot[]) => {
  setProject('SLOTS', list);
  return PROJECT_STATE.SLOTS;
};
export const slots = (): DatasetSlot[] => Array.isArray(PROJECT_STATE.SLOTS) && PROJECT_STATE.SLOTS.length ? PROJECT_STATE.SLOTS : [anchorSlot()];
export const slotOf = (id: string): DatasetSlot | null => slots().find(s => s.id === id) || null;
export const single = (): boolean => !Array.isArray(PROJECT_STATE.SLOTS) || PROJECT_STATE.SLOTS.length < 2;
export const slotRegistries = (): Array<Map<string, BuilderRegistryEntry>> => slots().map(s => s.registry);
export function resolveSlotKey(key: string): { slot: DatasetSlot; key: string } | null {
  const raw = String(key || ''), i = raw.indexOf(NAMESPACE_JOIN);
  if (i <= 0) return { slot: at(slots(), 0), key: raw };
  const slot = slotOf(raw.slice(0, i));
  return slot ? { slot, key: raw.slice(i + NAMESPACE_JOIN.length) } : null;
}
export const slotEntry = (key: string): BuilderRegistryEntry | undefined => {
  const f = resolveSlotKey(key);
  return f?.slot.registry.get(f.key);
};
