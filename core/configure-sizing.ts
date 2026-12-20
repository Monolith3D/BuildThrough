import { fetchData } from './data-transport.js';
import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { effectiveDimensionValues, matrixDimensions } from './dimensions.js';
import { ensureBrowserPlugins } from './project-plugins.js';
import { isRecord } from './doc-check.js';
import type { PathNode, Topology } from './belt-driver/path_solver.js';

export const SIZING_SURFACE = 'builder.configure-sizing';
export const SIZING_FILE = 'sizing.json';

type SizingBeltNode = PathNode;
interface SizingBeltReference { nodes: SizingBeltNode[]; topology: Topology }
export interface SizingMember {
  family: 'FI' | 'FL' | '*';
  role: string;
  pos?: string;
  variant?: string;
  lengthMm: number
}
export interface SizingRule {
  station?: string;
  corner?: string;
  hole?: number;
  member?: SizingMember
}
export interface SizingDocument {
  schema: 1;
  baselineMm: number;
  containers: Record<string, SizingRule>;
  parts: Record<string, SizingRule>;
  belts: Record<'awd' | '2wd', SizingBeltReference>;
}
export interface GantrySize { x: number; y: number }
export interface GantryBeltLengths {
  drive: 'awd' | '2wd';
  widthMm: number;
  perBeltMm: number;
  belts: number;
  totalMm: number;
  purchaseM: number
}

export interface SizedScene { write(): string; undo(): void; errors: string[] }
export interface DatumBounds { min: [number, number, number]; max: [number, number, number] }
interface SizingEngine {
  plan(doc: SizingDocument, size: GantrySize): SizedScene;
  beltLengths(doc: SizingDocument, config: Record<string, unknown> | null | undefined, x: number, y: number): GantryBeltLengths;
  datumBounds?(doc: SizingDocument, occId: string, path: string, size: GantrySize, config: Record<string, unknown>, baseBox: () => DatumBounds | null): DatumBounds | null;
  needsSizingAtBaseline?(matrix: unknown, config: Record<string, unknown> | null | undefined): boolean;
}
let engine: SizingEngine | null = null;
export function registerSizingEngine(value: SizingEngine | null) { engine = value; }
export function sizingEngine(): SizingEngine | null { return engine; }

let sizingDoc: SizingDocument | null = null;
let sizingBase = '';
let sizingLoad: Promise<SizingDocument | null> | null = null;
let sizingFailed = false;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function validBeltReference(value: unknown): value is SizingBeltReference {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !isRecord(value.topology)) return false;
  const nodesOk = value.nodes.every(node => isRecord(node) && typeof node.id === 'string' && Array.isArray(node.center_mm)
    && node.center_mm.length === 2 && node.center_mm.every(finite) && finite(node.radius_mm));
  const { tangents, arcsByNode } = value.topology;
  const tangentsOk = Array.isArray(tangents) && tangents.every(entry => isRecord(entry) && finite(entry.signA) && finite(entry.signB) && finite(entry.branch) && finite(entry.fitErrorMm));
  const arcsOk = isRecord(arcsByNode) && Object.values(arcsByNode).every(entry => isRecord(entry) && (entry.direction === 'cw' || entry.direction === 'ccw') && finite(entry.fitErrorMm));
  return nodesOk && tangentsOk && arcsOk;
}

export function validSizingDocument(value: unknown): value is SizingDocument {
  if (!isRecord(value)) return false;
  const belts = value.belts;
  return value.schema === 1 && Number.isFinite(value.baselineMm) && isRecord(value.containers)
    && isRecord(value.parts) && isRecord(belts) && validBeltReference(belts.awd) && validBeltReference(belts['2wd']);
}

export function setSizingDocument(doc: SizingDocument | null, base = '') {
  sizingDoc = doc;
  sizingBase = base;
  sizingLoad = null;
  sizingFailed = false;
}
export function sizingDocument() { return sizingDoc; }

function declaresSizing() {
  const matrix = MATRIX_STATE.MAT;
  const local = matrix?.combination?.members.find(m => m.id === PROJECT_STATE.projKey)?.matrix;
  const ids = matrixDimensions(local ?? matrix).filter(dimension => dimension.surface === SIZING_SURFACE).map(dimension => dimension.id);
  return ids.includes('build_x') && ids.includes('build_y');
}

export function ensureSizingDocument(fetchJson: (path: string) => Promise<unknown> = defaultFetch): Promise<SizingDocument | null> {
  const base = String(PROJECT_STATE.DS && PROJECT_STATE.DS.base || '');
  if (!base || !declaresSizing()) return Promise.resolve(null);
  if (sizingDoc && sizingBase === base) return Promise.resolve(sizingDoc);
  if (sizingLoad && sizingBase === base) return sizingLoad;
  sizingBase = base;
  sizingFailed = false;
  sizingLoad = Promise.all([fetchJson(base + SIZING_FILE), engine ? null : ensureBrowserPlugins('sizing')]).then(([doc]) => {
    if (!validSizingDocument(doc)) throw new Error(SIZING_FILE + ' has an invalid shape');
    if (sizingBase === base) sizingDoc = doc;
    return doc;
  }).catch((error: unknown) => {
    if (sizingBase === base) sizingFailed = true;
    console.warn('[sizing] the Configure sizing could not load; Configure stays at the baseline', error);
    return null;
  });
  return sizingLoad;
}

async function defaultFetch(path: string): Promise<unknown> {
  const response = await fetchData(path);
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response.json();
}

export function chosenGantrySize(): GantrySize | null {
  if (!declaresSizing()) return null;
  const values = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg);
  const x = Number(values.build_x), y = Number(values.build_y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function sizingBaselineMm() { return sizingDoc?.baselineMm || 250; }
function isBaselineSize(size: GantrySize | null) {
  return !size || size.x === sizingBaselineMm() && size.y === sizingBaselineMm();
}

export const BELT_LENGTH_UNAVAILABLE = {
  loading: 'Belt length unavailable until the sizing data for this build loads.',
  failed: 'Belt length unavailable: the sizing data for this build did not load.',
  noEngine: 'Belt length unavailable: this Builder cannot size the belt.',
  unsolved: 'Belt length unavailable: the belt path could not be solved at this size.'
} as const;

export function gantryBeltAnswer(): GantryBeltLengths | { unavailable: string } | null {
  const size = chosenGantrySize();
  if (!size) return null;
  if (!engine) return { unavailable: BELT_LENGTH_UNAVAILABLE.noEngine };
  if (!sizingDoc) return { unavailable: sizingFailed ? BELT_LENGTH_UNAVAILABLE.failed : BELT_LENGTH_UNAVAILABLE.loading };
  try { return engine.beltLengths(sizingDoc, CONFIGURATION_STATE.treeCfg, size.x, size.y); }
  catch (error) {
    console.warn('[sizing] the belt length could not be solved', error);
    return { unavailable: BELT_LENGTH_UNAVAILABLE.unsolved };
  }
}

let sized: { key: string; scene: SizedScene; boxKey: string } | null = null;
let pending = false;

export function configureSizingActive() { return !!sized; }

export function sizedDatumBounds(occId: string, path: string, baseBox: () => DatumBounds | null): DatumBounds | null {
  const size = chosenGantrySize();
  if (!engine?.datumBounds || !sizingDoc || !size) return baseBox();
  const live = configureSizingActive();
  return engine.datumBounds(sizingDoc, occId, path, size, CONFIGURATION_STATE.treeCfg || {}, live ? () => null : baseBox) ?? baseBox();
}
export function configureSizingBoxKey() { return sized ? sized.boxKey : ''; }

export function restoreConfigureBaseline() {
  const state = sized;
  if (!state) return;
  sized = null;
  state.scene.undo();
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}

function sessionKey(size: GantrySize) {
  return JSON.stringify([size.x, size.y, CONFIGURATION_STATE.treeCfg || {}, SEQUENCE_STATE.seqRev || 0, MODEL_STATE.cells?.map(cell => cell?.group?.uuid) || [], MODEL_STATE.registry?.size || 0]);
}

export function syncConfigureSizing(sizedView: boolean): boolean {
  const size = sizedView ? chosenGantrySize() : null;
  const needsAtBaseline = Boolean(engine?.needsSizingAtBaseline?.(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg));
  if (!size || (isBaselineSize(size) && !needsAtBaseline) || !MODEL_STATE.registry || !engine) {
    const had = !!sized;
    restoreConfigureBaseline();
    return had;
  }
  if (!sizingDoc) {
    if (!pending) {
      pending = true;
      void ensureSizingDocument().then(doc => {
        pending = false;
        if (doc && SURFACES_STATE.configOn && !SURFACES_STATE.introScene) syncConfigureSizing(true);
      });
    }
    return false;
  }
  const key = sessionKey(size);
  let changed = false;
  if (!sized || sized.key !== key) {
    restoreConfigureBaseline();
    const scene = engine.plan(sizingDoc, size);
    if (scene.errors.length) console.warn('[sizing] parts left at the baseline:', scene.errors);
    sized = { key, scene, boxKey: '' };
    changed = true;
  }
  const before = sized.boxKey;
  sized.boxKey = sized.scene.write();
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  return changed || before !== sized.boxKey;
}
