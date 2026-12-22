import { showErrorBanner } from './status-chrome.js';
import { setConfiguration } from './state-configuration.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { combinedMatrix, currentBuild, guideOf, leftOut } from './build-projects.js';
import { currentProjectKey, PROJECT_STATE, projectLease } from './state-project.js';
import { fetchData } from './data-transport.js';
import { routeConfigCode } from './builder-route.js';
import { resolveBuildConfig, type BuildConfig } from './build-lanes.js';
import { applyCfgCode, cfgCodeHonoured, defCfg, normalizeCfg } from './config-resolve.js';
import { BUILDER_DEPLOY } from './constants.js';
import { loadForm } from './form.js';
import { isPhaseSurfaceEnabled } from './phase-surfaces.js';
import { readSizes } from './sizing.js';
import { reconcileMatrixWithManifest } from './matrix-seed.js';
import { selectedMatrixRows, type MatrixConfig } from './matrix-selection.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';
import { documentRefusal } from './doc-check.js';

export type { MatrixDocument } from './matrix-document.js';
export { rowSelected, selectedMatrixRows, selectedOccurrenceIds } from './matrix-selection.js';
export interface BuildSpec {
  config: BuildConfig;
  rows: string[];
  out: ReadonlySet<string>;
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
  const sizes = await readSizes(currentProjectKey(), reconciliation.document, PROJECT_STATE.DS?.base || '');
  if (!project.current()) throw new Error('Decision tree load superseded: the project changed');
  const document = combinedMatrix(reconciliation.document);
  setMatrix('SIZES', sizes);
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
  return document;
}

export function buildSpecFromMatrix(config: MatrixConfig): BuildSpec | null {
  if (!MATRIX_STATE.MAT) return null;
  const resolved = resolveBuildConfig(MATRIX_STATE.MAT, config), build = currentBuild(resolved);
  return { config: resolved, rows: selectedMatrixRows(resolved).map(row => row.id || row.name).filter((v): v is string => typeof v === 'string' && !!v), out: leftOut(build, guideOf(build)) };
}
