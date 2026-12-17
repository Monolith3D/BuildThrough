import { showErrorBanner } from './status-chrome.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { selectorBuildParts, takeSelectorIncludes, takeSelectorSize } from './project-selector.js';
import { dimensionValues, effectiveDimensionValues, matrixDimensions } from './dimensions.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { sourceProjectOf, type DatasetRow } from './datasets.js';
import { bundleLacksData, fetchData, readJsonSnapshot, copyJsonSourceHash } from './data-transport.js';
import { routeConfigCode } from './builder-route.js';
import { resolveBuildConfig, unstoredSizeKey, type BuildConfig } from './build-lanes.js';
import { applyCfgCode, cfgCodeHonoured, defCfg, normalizeCfg } from './config-resolve.js';
import { BUILDER_DEPLOY } from './constants.js';
import { loadForm } from './form.js';
import { isPhaseSurfaceEnabled } from './phase-surfaces.js';
import { ensureSizingDocument } from './configure-sizing.js';
import { loadSizeDocuments } from './size-documents.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { matrixExclusion, selectedMatrixRows, selectedOccurrenceIds, type MatrixConfig, type MatrixRow } from './matrix-selection.js';
import {
  COMPOSITION_RULES_FILE,
  COMPOSITION_RULES_LABEL,
  extractMatrixCompositionRules,
  projectCompositionRules,
  resolvePhysicalBuild,
  validateCompositionRulesDocument,
  type CompositionMemberInput,
  type CompositionRulesDocument,
  type ResolvedPhysicalBuild
} from './composition.js';
import { smartObjectBuildExclusions } from './smart-object-membership.js';
import { sceneAssetExclusions } from './scene-asset-runtime.js';
import { occurrenceRegistryKey } from './util.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { documentRefusal } from './doc-check.js';
import { sequenceCarries, setCartMatrixSource } from './carts.js';
import { hydrateTimelineRuntime } from './stage-timeline.js';

export type { MatrixDocument } from './matrix-document.js';
export { rowSelected, selectedMatrixRows, selectedOccurrenceIds } from './matrix-selection.js';
export interface VariantIndexRow { vi: number; vkey: string; cfg?: Record<string, string> }
export interface BuildSpec {
  config: BuildConfig;
  variants: Set<number>;
  vars: Set<number>;
  vkeys: string[];
  rows: string[];
  keep?: Set<string>;
  exclude?: Set<string>;
  census?: { selected: number; excluded: number; decidedSections: number; losingBoundRows: number };
  test?: (key: string) => boolean;
  drop?: RegExp[];
  resolvedBuild?: ResolvedPhysicalBuild;
}

type CompositionMemberProvider = (config: BuildConfig) => readonly CompositionMemberInput[];
let compositionMemberProvider: CompositionMemberProvider | null = null;
const ownerDatasetRules = new WeakMap<DatasetRow, CompositionRulesDocument | null>();
const compositionExclusions = new WeakMap<BuildSpec, { excluded: Set<string>; removedFromKeep: Set<string> }>();
export function setCompositionMemberProvider(provider: CompositionMemberProvider | null): void {
  compositionMemberProvider = provider;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error || '');
export async function loadOptionalCompositionRules(base: string | undefined, projectId: string, sourceProject?: string): Promise<CompositionRulesDocument | null> {
  const root = String(base || '').trim();
  if (!root) return null;
  const path = root.replace(/\/?$/, '/') + COMPOSITION_RULES_FILE;
  if (bundleLacksData(path)) return null;
  let response: Response;
  try { response = await fetchData(path); }
  catch (error) { throw new Error(COMPOSITION_RULES_LABEL + ' could not be fetched: ' + errorText(error)); }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(COMPOSITION_RULES_LABEL + ' HTTP ' + response.status);
  let parsed: unknown;
  try { parsed = await response.json(); }
  catch (error) { throw new Error(COMPOSITION_RULES_LABEL + ' is not valid JSON: ' + errorText(error)); }
  const problems = validateCompositionRulesDocument(parsed);
  if (problems.length) throw documentRefusal(COMPOSITION_RULES_LABEL, path, problems);
  const doc = parsed as CompositionRulesDocument;
  const expected = String(projectId || '').trim(), alias = String(sourceProject || '').trim();
  if (expected && doc.project !== expected && (!alias || doc.project !== alias))
    throw documentRefusal(COMPOSITION_RULES_LABEL, path, [`project: composition rules project ${JSON.stringify(doc.project)} does not match ${JSON.stringify(expected)}`]);
  return doc;
}

async function matrixManifest() {
  if (MODEL_STATE.MANIFEST && typeof MODEL_STATE.MANIFEST === 'object') return MODEL_STATE.MANIFEST;
  const path = PROJECT_STATE.DS?.manifest || PROJECT_STATE._manPath;
  if (!path) throw new Error('The imported assembly structure is unavailable.');
  const project = projectLease(), response = await fetchData(path);
  if (!response.ok) throw new Error('Manifest HTTP ' + response.status);
  const manifest = await readJsonSnapshot(response) as typeof MODEL_STATE.MANIFEST;
  if (!project.current()) throw new Error('Manifest load superseded: the project changed');
  setModel('MANIFEST', manifest);
  return MODEL_STATE.MANIFEST;
}

let matrixInFlight: Promise<MatrixDocument> | null = null;
export function loadMatrix(): Promise<MatrixDocument> {
  if (matrixInFlight) return matrixInFlight;
  const request = loadMatrixDocument();
  const release = () => { if (matrixInFlight === request) matrixInFlight = null; };
  matrixInFlight = request;
  request.then(release, release);
  return request;
}

async function loadMatrixDocument(): Promise<MatrixDocument> {
  const path = PROJECT_STATE.DS?.matrix;
  if (!path) throw new Error('This project has no local decision-tree path.');
  const project = projectLease(), response = await fetchData(path);
  if (!response.ok) throw new Error(response.status === 404 ? "Decision tree is missing. Ask the guide's author to restore its imported structure." : 'Decision tree HTTP ' + response.status);
  const fetched: unknown = await readJsonSnapshot(response);
  const problems = validateMatrixDocument(fetched);
  if (problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL, path, problems);
  const ownerId = String(PROJECT_STATE.projKey || PROJECT_STATE.dsKey || PROJECT_STATE.DS?.project || ''), ownerSource = sourceProjectOf(PROJECT_STATE.DS);
  const extracted = extractMatrixCompositionRules(fetched, ownerId, ownerSource);
  if (extracted.problems.length) throw documentRefusal(COMPOSITION_RULES_LABEL, path, extracted.problems);
  if (!project.current()) throw new Error('Decision tree load superseded: the project changed');
  let document = fetched as MatrixDocument;
  const reconciliation = reconcileMatrixWithManifest(document, await matrixManifest());
  if (reconciliation.changed) throw new Error("Decision tree is out of date with the imported assembly. Ask the guide's author to reconcile it.");
  copyJsonSourceHash(document, reconciliation.document);
  document = reconciliation.document;
  const ds = PROJECT_STATE.DS;
  if (ds) {
    const sidecar = extracted.rules ? null : await loadOptionalCompositionRules(ds.base, ownerId, ownerSource);
    if (!project.current()) throw new Error('Decision tree load superseded: the project changed');
    ownerDatasetRules.set(ds, sidecar);
  }
  setMatrix('MAT', document);
  refreshCarriedSequence();
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();
  const proj = PROJECT_STATE.projKey || '';
  const picked = takeSelectorIncludes(proj);
  const carried = takeSelectorSize(proj);
  if (picked) {
    setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, ...picked });
    normalizeCfg();
  }
  if (carried && matrixDimensions(MATRIX_STATE.MAT).length) {
    setConfiguration('cfgSize', dimensionValues(MATRIX_STATE.MAT, carried));
    normalizeCfg();
  }
  try {
    const code = routeConfigCode();
    if (code && !applyCfgCode(code) && BUILDER_DEPLOY) showErrorBanner("This link's build code is not one this Builder knows, so the default build is shown.", { prefix: '', dismiss: 'OK', tone: 'info' });
    else if (code && BUILDER_DEPLOY && !cfgCodeHonoured(code)) showErrorBanner('This link names a combination this project does not offer, so the nearest build is shown.', { prefix: '', dismiss: 'OK', tone: 'info' });
  } catch (_) {}
  if (!BUILDER_DEPLOY || isPhaseSurfaceEnabled('builder.guide', proj)) await loadForm().catch(() => null);
  await ensureSizingDocument();
  await loadSizeDocuments();
  return document;
}

setCartMatrixSource(() => MATRIX_STATE.MAT);

export function refreshCarriedSequence() {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence || !sequenceCarries(sequence)) return false;
  hydrateTimelineRuntime(sequence);
  setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
  return true;
}

const keyVariants = (value: string) => {
  const s = value.replace(/:\d+$/, '');
  return [value, s, value.toLowerCase(), s.toLowerCase()];
};

function variantsForRows(rows: MatrixRow[]) {
  const wanted = new Set<string>();
  for (const row of rows) for (const v of [row?.source, row?.vkey, row?.name, row?.id]) if (v != null) keyVariants(String(v)).forEach(k => wanted.add(k));
  const variants = new Set<number>();
  for (const v of MODEL_STATE.variants || []) if (v && keyVariants(String(v.vkey || '')).some(k => wanted.has(k))) variants.add(v.vi);
  return variants;
}

function keepKeysFor(resolved: BuildConfig, rows: MatrixRow[]) {
  const keep = new Set<string>([...selectedOccurrenceIds(resolved)].map(occurrenceRegistryKey));
  const legacy = variantsForRows(rows.filter(r => !Array.isArray(r.occurrences) || !r.occurrences.length));
  if (legacy.size && MODEL_STATE.registry)
    MODEL_STATE.registry.forEach((e, k) => {
      if (!e.narrationOnly && e?.members && [...e.members].some(v => legacy.has(v))) keep.add(k);
    });
  return keep;
}

const ownerProjectId = () => String(PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'owner');

function ownerSourceIncluded(resolved: BuildConfig): boolean {
  const parts = selectorBuildParts(ownerProjectId(), resolved);
  return !parts || parts.some(part => part.guide && part.fields.every(field => resolved[field] !== 'N'));
}

function ownerCompositionMember(resolved: BuildConfig): CompositionMemberInput {
  const ownerId = ownerProjectId();
  const guideIncluded = ownerSourceIncluded(resolved);
  const rawSource = sourceProjectOf(PROJECT_STATE.DS);
  const sourceProject = guideIncluded && rawSource && rawSource !== ownerId ? rawSource : undefined;
  const size = MATRIX_STATE.MAT && matrixDimensions(MATRIX_STATE.MAT).length
    ? effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, resolved)
    : (CONFIGURATION_STATE.cfgSize || null);
  const inlineRules = extractMatrixCompositionRules(MATRIX_STATE.MAT, ownerId, sourceProject).rules;
  const datasetRules = PROJECT_STATE.DS ? ownerDatasetRules.get(PROJECT_STATE.DS) ?? null : null;
  return {
    project: ownerId,
    ...(sourceProject ? { sourceProject } : {}),
    role: 'owner',
    config: resolved,
    size,
    matrix: MATRIX_STATE.MAT,
    manifest: MODEL_STATE.MANIFEST,
    sequence: SEQUENCE_STATE.SEQ,
    occurrences: guideIncluded ? selectedOccurrenceIds(resolved) : new Set<string>(),
    rules: inlineRules ?? datasetRules ?? projectCompositionRules(ownerId)
  };
}

export function resolveOwnerComposition(config: BuildConfig): ResolvedPhysicalBuild | null {
  if (!MATRIX_STATE.MAT) return null;
  const resolved = resolveBuildConfig(MATRIX_STATE.MAT, config);
  const owner = ownerCompositionMember(resolved);
  return resolvePhysicalBuild({ owner: owner.project, members: [owner, ...(compositionMemberProvider ? compositionMemberProvider(resolved) : [])] });
}

export function recomputeBuildComposition(spec: BuildSpec | null | undefined): ResolvedPhysicalBuild | null {
  if (!spec || !MATRIX_STATE.MAT) return null;
  const previous = compositionExclusions.get(spec);
  if (previous) {
    previous.excluded.forEach(key => spec.exclude?.delete(key));
    if (previous.removedFromKeep.size) {
      const keep = spec.keep || new Set<string>();
      previous.removedFromKeep.forEach(key => keep.add(key));
      spec.keep = keep;
    }
    compositionExclusions.delete(spec);
  }
  const resolvedBuild = resolveOwnerComposition(spec.config);
  if (!resolvedBuild) return null;
  spec.resolvedBuild = resolvedBuild;
  const ownerProjection = resolvedBuild.byProject.get(resolvedBuild.owner);
  if (ownerProjection?.excluded.size) {
    const exclude = spec.exclude || new Set<string>(), excluded = new Set<string>(), removedFromKeep = new Set<string>();
    ownerProjection.excluded.forEach(id => {
      const key = occurrenceRegistryKey(id);
      if (!exclude.has(key)) { exclude.add(key); excluded.add(key); }
      if (spec.keep?.delete(key)) removedFromKeep.add(key);
    });
    spec.exclude = exclude;
    if (spec.keep && !spec.keep.size) delete spec.keep;
    if (excluded.size || removedFromKeep.size) compositionExclusions.set(spec, { excluded, removedFromKeep });
  } else if (spec.exclude && !spec.exclude.size) delete spec.exclude;
  if (spec.census) {
    spec.census.selected = spec.keep?.size || 0;
    spec.census.excluded = spec.exclude?.size || 0;
  }
  return resolvedBuild;
}

export function refreshBuildKeep(spec: BuildSpec | null | undefined): boolean {
  if (!spec || !MATRIX_STATE.MAT) return false;
  const keep = keepKeysFor(spec.config, selectedMatrixRows(spec.config));
  const removedFromKeep = new Set<string>();
  spec.resolvedBuild?.byProject.get(spec.resolvedBuild.owner)?.excluded.forEach(id => {
    const key = occurrenceRegistryKey(id);
    if (keep.delete(key)) removedFromKeep.add(key);
  });
  const tracked = compositionExclusions.get(spec);
  if (tracked) tracked.removedFromKeep = removedFromKeep;
  const prev = spec.keep;
  if (!keep.size || (prev && prev.size === keep.size && [...keep].every(k => prev.has(k)))) return false;
  spec.keep = keep;
  if (spec.census) spec.census.selected = keep.size;
  return true;
}

export function buildSpecFromMatrix(config: MatrixConfig): BuildSpec | null {
  if (!MATRIX_STATE.MAT) return null;
  const resolved = resolveBuildConfig(MATRIX_STATE.MAT, config);
  const rows = selectedMatrixRows(resolved);
  const variants = variantsForRows(rows);
  const keep = keepKeysFor(resolved, rows);
  if (!variants.size && !keep.size && !unstoredSizeKey(MATRIX_STATE.MAT, resolved)) return null;
  const exclusion = matrixExclusion(resolved), exclude = new Set<string>();
  exclusion.excludedOccurrenceIds.forEach(id => {
    const k = occurrenceRegistryKey(id);
    if (!keep.has(k)) exclude.add(k);
  });
  smartObjectBuildExclusions(resolved).forEach(k => exclude.add(k));
  if (!ownerSourceIncluded(resolved)) MODEL_STATE.registry?.forEach((entry, k) => { if (!entry.generatedGroup) exclude.add(k); });
  sceneAssetExclusions(resolved).forEach(k => exclude.add(k));
  const spec: BuildSpec = {
    config: resolved, variants, vars: new Set(variants),
    vkeys: rows.map(r => r.source || r.vkey || r.sourcePath || r.name || r.id).filter((v): v is string => typeof v === 'string' && !!v),
    rows: rows.map(r => r.id || r.name).filter((v): v is string => typeof v === 'string' && !!v),
    ...(keep.size ? { keep } : {}), ...(exclude.size ? { exclude } : {}),
    census: { selected: keep.size, excluded: exclude.size, decidedSections: exclusion.decidedSections.size, losingBoundRows: exclusion.losingBoundRows },
  };
  recomputeBuildComposition(spec);
  return spec;
}
