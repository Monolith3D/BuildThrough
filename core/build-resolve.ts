import { showErrorBanner } from './status-chrome.js';
import { setConfiguration } from './state-configuration.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { combinedMatrix, currentBuild, pairKeeps } from './build-projects.js';
import { ensureSizingDocument } from './configure-sizing.js';
import { currentProjectKey, PROJECT_STATE, projectLease } from './state-project.js';
import { fetchData } from './data-transport.js';
import { routeConfigCode } from './builder-route.js';
import { resolveBuildConfig, unstoredSizeKey, type BuildConfig } from './build-lanes.js';
import { applyCfgCode, cfgCodeHonoured, defCfg, normalizeCfg } from './config-resolve.js';
import { BUILDER_DEPLOY } from './constants.js';
import { loadForm } from './form.js';
import { isPhaseSurfaceEnabled } from './phase-surfaces.js';
import { loadSizeDocuments } from './size-documents.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { matrixExclusion, selectedMatrixRows, selectedOccurrenceIds, type MatrixConfig, type MatrixRow } from './matrix-selection.js';
import { occurrenceRegistryKey } from './util.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { documentRefusal } from './doc-check.js';

export type { MatrixDocument } from './matrix-document.js';
export { rowSelected, selectedMatrixRows, selectedOccurrenceIds } from './matrix-selection.js';
export interface BuildSpec {
  config: BuildConfig;
  rows: string[];
  keep?: Set<string>;
  exclude?: Set<string>;
}

async function matrixManifest() {
  if (MODEL_STATE.MANIFEST && typeof MODEL_STATE.MANIFEST === 'object') return MODEL_STATE.MANIFEST;
  const path = PROJECT_STATE.DS?.manifest || PROJECT_STATE._manPath;
  if (!path) throw new Error('The imported assembly structure is unavailable.');
  const project = projectLease(), response = await fetchData(path);
  if (!response.ok) throw new Error('Manifest HTTP ' + response.status);
  const manifest = await response.json() as typeof MODEL_STATE.MANIFEST;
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
  const fetched: unknown = await response.json();
  const problems = validateMatrixDocument(fetched);
  if (problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL, path, problems);
  if (!project.current()) throw new Error('Decision tree load superseded: the project changed');
  const reconciliation = reconcileMatrixWithManifest(fetched as MatrixDocument, await matrixManifest());
  if (reconciliation.changed) throw new Error("Decision tree is out of date with the imported assembly. Ask the guide's author to reconcile it.");
  const document = combinedMatrix(reconciliation.document);
  setMatrix('MAT', document);
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();
  const proj = PROJECT_STATE.projKey || '';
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

const drawsModel = (row: MatrixRow) => !row.occurrences?.length && Object.keys(MODEL_STATE.MANIFEST ?? {}).some(model => model.replace(/:\d+$/, '') === row.vkey);

function keepKeysFor(resolved: BuildConfig, rows: MatrixRow[]) {
  const keep = new Set<string>([...selectedOccurrenceIds(resolved)].map(occurrenceRegistryKey));
  if (rows.some(drawsModel)) MODEL_STATE.registry.forEach((entry, key) => { if (!entry.narrationOnly) keep.add(key); });
  return keep;
}

export function refreshedBuild(spec: BuildSpec): BuildSpec {
  if (!MATRIX_STATE.MAT) return spec;
  const keep = keepKeysFor(spec.config, selectedMatrixRows(spec.config)), was = spec.keep;
  spec.exclude?.forEach(key => keep.delete(key));
  return !keep.size || (was?.size === keep.size && [...keep].every(key => was.has(key))) ? spec : { ...spec, keep };
}

export function buildSpecFromMatrix(config: MatrixConfig): BuildSpec | null {
  if (!MATRIX_STATE.MAT) return null;
  const resolved = resolveBuildConfig(MATRIX_STATE.MAT, config), rows = selectedMatrixRows(resolved), keep = keepKeysFor(resolved, rows);
  if (!MATRIX_STATE.MAT.combination && !keep.size && !rows.some(drawsModel) && !unstoredSizeKey(MATRIX_STATE.MAT, resolved)) return null;
  const exclude = new Set([...matrixExclusion(resolved).excludedOccurrenceIds].map(occurrenceRegistryKey).filter(key => !keep.has(key)));
  const build = currentBuild(resolved), own = currentProjectKey(), keeps = pairKeeps(build, own), out = [...build.hidden.get(own) ?? []].map(occurrenceRegistryKey);
  MODEL_STATE.registry.forEach((entry, key) => { if (!entry.smartObject && !entry.narrationOnly && !keeps(entry.occId || key, entry)) out.push(key); });
  for (const key of out) {
    keep.delete(key);
    exclude.add(key);
  }
  return {
    config: resolved, rows: rows.map(row => row.id || row.name).filter((v): v is string => typeof v === 'string' && !!v),
    ...(keep.size ? { keep } : {}), ...(exclude.size ? { exclude } : {}),
  };
}
