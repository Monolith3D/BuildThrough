import { BUILDER_DOCS_STATE, setBuilderDocs } from './state-builder-docs.js';
import { beginAuthoredLoad, setAuthored, type AuthoredDocument } from './state-authored.js';
import { PROJECT_STATE, projectLease } from './state-project.js';
import { isRecord } from './doc-check.js';
import { fetchApiOrStaticDoc } from './doc-loader.js';
import type { PhaseDocument } from './phase-surfaces.js';

const PROJECT_FIELDS = ['geometryRoles', 'geometryMeta', 'geometryAppearances', 'phases'] as const;
const ALLOWED_FIELDS = new Set<string>(['version', 'dataset', 'sourceRevision', ...PROJECT_FIELDS]);

export interface BuilderProjectDocument {
  version: 1;
  dataset?: string;
  sourceRevision: number;
  geometryRoles: AuthoredDocument['geometryRoles'];
  geometryMeta: NonNullable<AuthoredDocument['geometryMeta']>;
  geometryAppearances: NonNullable<AuthoredDocument['geometryAppearances']>;
  phases: PhaseDocument;
}

export function builderProjectDocValid(document: unknown): document is BuilderProjectDocument {
  return isRecord(document) && document.version === 1 && Object.keys(document).every(field => ALLOWED_FIELDS.has(field))
    && typeof document.sourceRevision === 'number' && Number.isInteger(document.sourceRevision) && document.sourceRevision >= 0
    && PROJECT_FIELDS.every(field => isRecord(document[field]));
}

export async function fetchBuilderProject(dataset: string) {
  const { doc: document, failure, source } = await fetchApiOrStaticDoc({
    apiUrl: '/load-builder-project?dataset=' + encodeURIComponent(dataset),
    staticPath: 'variants/_builder_project/' + encodeURIComponent(dataset) + '.json',
    apiLabel: 'load-builder-project', apiFallbackError: 'Builder project metadata failed to load', errorFallback: '',
    acceptApi: builderProjectDocValid, acceptStatic: builderProjectDocValid, clearFailureOnStatic: true
  });
  if (!builderProjectDocValid(document)) throw new Error('Builder project metadata unavailable: ' + (failure || 'document is missing or invalid'));
  return { document, source };
}

export async function loadBuilderProject() {
  const dataset = PROJECT_STATE.DS?.seq || '';
  if (!dataset) throw new Error('Builder project dataset is missing');
  const project = projectLease(), load = beginAuthoredLoad(), { document, source } = await fetchBuilderProject(dataset);
  if (!project.current() || !load.current()) return document;
  if (source === 'static') setBuilderDocs('_builderProjectStaticFallback', true);
  setBuilderDocs('BUILDER_PROJECT', document);
  setAuthored('AUTHORED', {
    v: 1, _rev: 0, steps: {}, groups: {}, roleGroup: {}, deletedKeys: {}, inserts: [], _insSeq: 0,
    geometryRoles: { ...document.geometryRoles }, geometryMeta: { ...document.geometryMeta },
    geometryAppearances: { ...document.geometryAppearances }, phases: { ...document.phases }
  });
  if (typeof globalThis.document !== 'undefined') globalThis.document.documentElement.dataset.builderProject = BUILDER_DOCS_STATE._builderProjectStaticFallback ? 'static' : 'api';
  return document;
}
