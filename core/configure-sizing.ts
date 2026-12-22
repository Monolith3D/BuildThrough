import { fetchData } from './data-transport.js';
import { ST } from './state.js';
import { currentBuild, stageBuild, type Build, type BuildProject } from './build-projects.js';
import type { DatasetRow } from './datasets.js';
import { matrixDimensions } from './dimensions.js';
import { ensureBrowserPlugins } from './project-plugins.js';
import { isRecord } from './doc-check.js';
import type { BuildConfig, BuildMatrix } from './build-lanes.js';
import type { PathNode, Topology } from './belt-driver/path_solver.js';
import type { BuilderRegistryEntry } from './state.js';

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
export interface SizedProject { dataset: DatasetRow; matrix: BuildMatrix | null; config: BuildConfig; registry: ReadonlyMap<string, BuilderRegistryEntry> }
interface SizingEngine {
  plan(doc: SizingDocument, size: GantrySize, project: SizedProject): SizedScene;
  beltLengths(doc: SizingDocument, size: GantrySize, project: SizedProject): GantryBeltLengths;
  datumBounds?(doc: SizingDocument, size: GantrySize, project: SizedProject, occId: string, path: string, baseBox: () => DatumBounds | null): DatumBounds | null;
  needsSizingAtBaseline?(project: SizedProject): boolean;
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

function declaresSizing({ id, matrix }: BuildProject) {
  const ids = matrixDimensions(matrix, id).filter(dimension => dimension.surface === SIZING_SURFACE).map(dimension => dimension.id);
  return ids.includes('build_x') && ids.includes('build_y');
}
export const sizedProject = ({ projects }: Build): BuildProject | null => projects.find(declaresSizing) ?? null;
const engineProject = ({ ds, matrix, view, registry }: BuildProject): SizedProject => ({ dataset: ds, matrix, config: view, registry });

export function ensureSizingDocument(fetchJson: (path: string) => Promise<unknown> = defaultFetch): Promise<SizingDocument | null> {
  const base = String(sizedProject(stageBuild())?.ds?.base || '');
  if (!base) return Promise.resolve(null);
  if (sizingDoc && sizingBase === base) return Promise.resolve(sizingDoc);
  if (sizingLoad && sizingBase === base) return sizingLoad;
  sizingBase = base;
  sizingDoc = null;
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

export function chosenGantrySize(build: Build = currentBuild()): GantrySize | null {
  const { build_x: x, build_y: y } = build.size;
  return sizedProject(build) && x !== undefined && y !== undefined ? { x, y } : null;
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
  const build = currentBuild(), size = chosenGantrySize(build), project = sizedProject(build);
  if (!size || !project) return null;
  if (!engine) return { unavailable: BELT_LENGTH_UNAVAILABLE.noEngine };
  if (!sizingDoc) return { unavailable: sizingFailed ? BELT_LENGTH_UNAVAILABLE.failed : BELT_LENGTH_UNAVAILABLE.loading };
  try { return engine.beltLengths(sizingDoc, size, engineProject(project)); }
  catch (error) {
    console.warn('[sizing] the belt length could not be solved', error);
    return { unavailable: BELT_LENGTH_UNAVAILABLE.unsolved };
  }
}

let sized: { key: string; scene: SizedScene; boxKey: string; guide: boolean } | null = null;
export const drawnAtChosenSize = (build: Build) => !!sized || !engine || isBaselineSize(chosenGantrySize(build));

export function sizedDatumBounds(build: Build, occId: string, path: string, baseBox: () => DatumBounds | null): DatumBounds | null {
  const size = chosenGantrySize(build), project = sizedProject(build);
  if (!engine?.datumBounds || !sizingDoc || !size || !project) return baseBox();
  return engine.datumBounds(sizingDoc, size, engineProject(project), occId, path, sized ? () => null : baseBox) ?? baseBox();
}
export function configureSizingBoxKey() { return sized ? sized.boxKey : ''; }

let baseline = 0;
export const baselineRevision = (): number => baseline;
export function restoreGuideBaseline() { if (sized?.guide) restoreBaseline(); }
function restoreBaseline() {
  const state = sized;
  if (!state) return;
  sized = null;
  baseline++;
  state.scene.undo();
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}

export function syncSizing(build: Build, shown: boolean): void {
  const project = sizedProject(build), size = shown && engine && sizingDoc ? chosenGantrySize(build) : null;
  if (!project || !size || !engine || !sizingDoc || (isBaselineSize(size) && !engine.needsSizingAtBaseline?.(engineProject(project)))) { restoreBaseline(); return; }
  const key = JSON.stringify([size.x, size.y, project.view, project.cell?.uuid, project.registry.size]);
  if (sized?.key !== key) {
    restoreBaseline();
    const scene = engine.plan(sizingDoc, size, engineProject(project));
    if (scene.errors.length) console.warn('[sizing] parts left at the baseline:', scene.errors);
    sized = { key, scene, boxKey: '', guide: project.role === 'guide' };
    baseline++;
  }
  sized.boxKey = sized.scene.write();
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
