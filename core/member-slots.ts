import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { PROJECT_STATE, setProject } from './state-project.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import type { DatasetRow } from './datasets.js';
import type { BuildSpec, MatrixDocument, VariantIndexRow } from './build-resolve.js';
import type { BuilderManifest, BuilderRegistryEntry, BuilderVariant } from './state.js';

export interface MemberSlot {
  id: string;
  ds: DatasetRow;
  bom?: import('./bom.js').BomSource | null;
  partNames?: import('./part-names.js').PartNamesDocument | null;
  sizes?: import('./size-documents.js').SizeDocuments | null;
  sequence?: import('./configure-hidden.js').ConfigureHideSequence | null;
  smartObjects?: unknown;
  hides?: (key: string) => boolean;
  hasGuide?: boolean;
  copies?: import('three').Group[];
  sets?: number;
  paths?: string[];
  inBuild?: string[];
  placed?: boolean;
  geometryMeta?: NonNullable<import('./state-authored.js').AuthoredDocument['geometryMeta']>;
  geometryAppearances?: NonNullable<import('./state-authored.js').AuthoredDocument['geometryAppearances']>;
  config?: Record<string,string>;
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

export const playbackSlot = (): MemberSlot => ({
  get id() { return PROJECT_STATE.dsKey || PROJECT_STATE.DS?.id || ''; },
  get ds() { return PROJECT_STATE.DS; },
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

export const memberSlot = (id: string, ds: DatasetRow): MemberSlot => ({
  id, ds, registry: new Map(), variants: [], cells: [], MANIFEST: null, MAT: null, BUILD: null, VARIANT_INDEX: null, nVar: 0,
  APPR: {}, MATERIAL_BINDINGS: {}, OCCURRENCE_SLOTS: new Map(), OCCURRENCE_SLOT_REP: new Map(),
});

export const setSlots = (list: MemberSlot[]) => {
  setProject('SLOTS', list);
  return PROJECT_STATE.SLOTS;
};
export const slots = (): MemberSlot[] => Array.isArray(PROJECT_STATE.SLOTS) && PROJECT_STATE.SLOTS.length ? PROJECT_STATE.SLOTS : [playbackSlot()];
export const isGuideSlot = (slot: MemberSlot): boolean => slot.ds === PROJECT_STATE.DS;
function play({ registry, cells, MANIFEST, BUILD, smartObjects, ds }: Pick<MemberSlot, 'registry' | 'cells' | 'MANIFEST' | 'BUILD' | 'smartObjects' | 'ds'>, config: import('./build-lanes.js').BuildConfig) {
  setModel('registry', registry);
  setModel('cells', cells);
  setModel('MANIFEST', MANIFEST);
  setModel('BUILD', BUILD);
  setModel('smartObjectDescriptors', smartObjects);
  setProject('DS', ds);
  setConfiguration('treeCfg', config);
}
export function asPlaybackMember<T>(slot: MemberSlot, config: Record<string, string>, run: () => T): T {
  if (isGuideSlot(slot)) return run();
  const { registry, cells, MANIFEST, BUILD, smartObjectDescriptors: smartObjects } = MODEL_STATE, ds = PROJECT_STATE.DS, { treeCfg } = CONFIGURATION_STATE;
  play(slot, config);
  try { return run(); } finally { play({ registry, cells, MANIFEST, BUILD, smartObjects, ds }, treeCfg); }
}
let scenery: readonly MemberSlot[] = [];
export const setScenery = (list: readonly MemberSlot[]) => { scenery = list; };
export const slotOf = (id: string): MemberSlot | null => [...slots(),...scenery].find(s => s.id === id) || null;
