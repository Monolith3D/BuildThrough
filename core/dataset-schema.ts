export const SCHEMA_VERSION = 3;
export const DESCRIPTION_MAX = 200;
export const PROJECTS_FOLDER = 'projects/';
export const DATASET_ID_RE = /^[a-z0-9][a-z0-9-]*$/, RECIPE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const REQUIRED_PATH_FIELDS = ['manifest', 'base', 'lib', 'appearances', 'derivedDir'] as const;
export const OPTIONAL_PATH_FIELDS = ['matrix', 'form'] as const;
export const LIBRARY_PART_NAMES = 'variants/_components/part_names.json';
export const PART_STEP_DIR = 'files/STEP-parts/';
export function projectStepDir(id: string): string {
  if (!DATASET_ID_RE.test(id)) throw new Error(`invalid dataset id: ${id}`);
  return PART_STEP_DIR + id + '/';
}
export const SITE_REGISTRY = 'variants/_registry/datasets.json';
export const DERIVED_FILES = { bom: 'bom.json', provenance: 'provenance.json' } as const;
export type DerivedKey = keyof typeof DERIVED_FILES;
export const PROJECT_BASE_FILES = { matrix: 'decision_matrix.json', materialBindings: 'material_bindings.json', faceGroups: 'face_groups.json', smartObjects: 'smart_objects.json', partDetails: 'part_details.json' } as const;
export const ROW_FIELDS: ReadonlySet<string> = new Set([
  'label', 'slug', 'previousSlugs', 'derived', ...REQUIRED_PATH_FIELDS, ...OPTIONAL_PATH_FIELDS,
  'repo', 'repoLicense', 'description', 'generated', 'libParts', 'modelChunks', 'sceneLibraries', 'partNames', 'stepAdapter', 'sizes', 'kitRepository', 'recipeVersion', 'geometry',
]);

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SCENE_LIBRARY_RE = /^variants\/library\/[a-z0-9-]+\/shared\.[a-f0-9]{64}\.glb$/;

type Row = Record<string, unknown>;
const record = (v: unknown): Row | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Row : null;
export const projectBase = (id: string): string => `variants/${PROJECTS_FOLDER}${id}/`;

function checkDatasetRow(id: string, row: Row): void {
  function fail(msg: string): never { throw new Error(`${id}: ${msg}`); }
  const unknown = Object.keys(row).filter(k => !ROW_FIELDS.has(k));
  if (unknown.length) fail(`unknown fields: ${unknown.join(', ')}`);
  for (const field of [...REQUIRED_PATH_FIELDS, ...OPTIONAL_PATH_FIELDS.filter(f => row[f] !== undefined)]) {
    const file = row[field];
    if (typeof file !== 'string' || !file || file.startsWith('/') || file.split('/').includes('..')) fail(`invalid path field ${field}`);
  }
  if (row.partNames !== undefined && typeof row.partNames !== 'boolean') fail('partNames must be boolean');
  const base = projectBase(id);
  const local = (v: unknown) => typeof v === 'string' && v.startsWith(base);
  if (row.base !== base) fail(`base must be ${base}`);
  if (!local(row.lib)) fail(`mesh library must be project-local under ${base}`);
  if (row.libParts !== undefined && (!Array.isArray(row.libParts) || !row.libParts.length || !row.libParts.every(local))) fail(`mesh library parts must be project-local under ${base}`);
  if (row.modelChunks !== undefined) {
    const models = record(row.modelChunks);
    const glb = (v: unknown) => local(v) && String(v).endsWith('.glb');
    if (!models || !Object.keys(models).length) fail('modelChunks must map each model to its files');
    for (const [model, chunks] of Object.entries(models)) if (!(glb(model) || SCENE_LIBRARY_RE.test(model)) || !Array.isArray(chunks) || !chunks.length || !chunks.every(SCENE_LIBRARY_RE.test(model) ? file => SCENE_LIBRARY_RE.test(String(file)) && String(file).startsWith(model.slice(0, model.lastIndexOf('/') + 1)) : glb)) fail(`a model and its addressed files must be project-local GLB files under ${base}`);
  }
  if (row.sceneLibraries !== undefined && (!Array.isArray(row.sceneLibraries) || !row.sceneLibraries.length || row.sceneLibraries.some(v => typeof v !== 'string' || !SCENE_LIBRARY_RE.test(v)))) fail('sceneLibraries must name content-addressed library models');
  if (row.matrix !== undefined && row.matrix !== base + PROJECT_BASE_FILES.matrix) fail(`decision tree must be project-local at ${base}${PROJECT_BASE_FILES.matrix}`);
  if (typeof row.label !== 'string' || !row.label.trim()) fail('missing label');
  for (const [f, re, msg] of [['repo', REPO_RE, 'repo must be owner/name'], ['kitRepository', REPO_RE, 'kitRepository must be owner/name'], ['stepAdapter', DATASET_ID_RE, 'stepAdapter must be an adapter id'], ['sizes', /^[a-z0-9_-]+\.json$/, 'sizes must be a JSON file of the project'], ['generated', DATASET_ID_RE, 'generated must be a generator id'], ['recipeVersion', RECIPE_VERSION_RE, 'recipeVersion must be a version slug']] as const)
    if (row[f] !== undefined && (typeof row[f] !== 'string' || !re.test(row[f]))) fail(msg);
  if (row.repoLicense !== undefined && (typeof row.repoLicense !== 'string' || !row.repoLicense.trim() || row.repoLicense.length > 60 || /[\r\n]/.test(row.repoLicense))) fail('repoLicense must be one short line');
  if (row.description !== undefined) {
    if (typeof row.description !== 'string') fail('description must be a string');
    if (row.description.length > DESCRIPTION_MAX) fail(`description longer than ${DESCRIPTION_MAX} characters`);
    if (/[\r\n]/.test(row.description)) fail('description must be one line');
  }
  const derived = record(row.derived);
  if (!derived) fail('derived must be an object');
  for (const [k, v] of Object.entries(derived)) {
    if (!Object.prototype.hasOwnProperty.call(DERIVED_FILES, k)) fail(`unknown derived key ${k}`);
    if (typeof v !== 'boolean') fail(`derived.${k} must be boolean`);
  }
}

export interface ProjectLink { project: string; slug?: string; previousSlugs?: string[] }

export function projectLinkIndex(rows: Iterable<{ project?: unknown; slug?: unknown; previousSlugs?: unknown }>) {
  const ids = new Map<string, string>(), names = new Map<string, string[]>();
  const valid = (value: unknown): value is string => typeof value === 'string' && DATASET_ID_RE.test(value);
  for (const { project, slug = project, previousSlugs = [] } of rows) {
    const id = String(project);
    if (slug !== project && !valid(slug)) throw new Error(id + ': invalid slug');
    if (!Array.isArray(previousSlugs) || !previousSlugs.every(valid)) throw new Error(id + ': invalid previousSlugs');
    const links = [String(slug), ...previousSlugs];
    if (names.has(id) && JSON.stringify(names.get(id)) !== JSON.stringify(links)) throw new Error('slug history disagrees within project ' + id);
    names.set(id, links);
    for (const key of [id, ...links]) {
      const owner = ids.get(key);
      if (owner && owner !== id) throw new Error('project link "' + key + '" claimed by ' + owner + ' and ' + id);
      ids.set(key, id);
    }
  }
  return { ids, names };
}

export function validateDatasetRegistry(registry: unknown): true {
  const root = record(registry), datasets = record(root?.datasets);
  if (!root) throw new Error('dataset registry root must be an object');
  if (root.schemaVersion !== SCHEMA_VERSION) throw new Error(`dataset registry schemaVersion must be ${SCHEMA_VERSION}`);
  if (!datasets) throw new Error('dataset registry datasets must be an object');
  projectLinkIndex(Object.entries(datasets).map(([project, value]) => {
    const row = record(value);
    if (!DATASET_ID_RE.test(project)) throw new Error(`invalid dataset id: ${project}`);
    if (!row) throw new Error(`${project}: dataset row must be an object`);
    checkDatasetRow(project, row);
    return { ...row, project };
  }));
  return true;
}
