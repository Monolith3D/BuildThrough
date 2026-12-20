export const SCHEMA_VERSION = 3;
export const DESCRIPTION_MAX = 200;
export const PROJECTS_FOLDER = 'projects/';
export const DATASET_ID_RE = /^[a-z0-9][a-z0-9-]*$/, RECIPE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const REQUIRED_PATH_FIELDS = ['manifest', 'base', 'lib', 'appearances', 'derivedDir'] as const;
export const OPTIONAL_PATH_FIELDS = ['matrix', 'form'] as const;
export const LIBRARY_PART_NAMES = 'variants/_components/part_names.json';
export const SITE_REGISTRY = 'variants/_registry/datasets.json';
export const PAIRS_DIR = 'variants/_pairs/';
export const DERIVED_FILES = { bom: 'bom.json', provenance: 'provenance.json' } as const;
export type DerivedKey = keyof typeof DERIVED_FILES;
export const PROJECT_BASE_FILES = { matrix: 'decision_matrix.json', materialBindings: 'material_bindings.json', faceGroups: 'face_groups.json', smartObjects: 'smart_objects.json' } as const;
export const GENERATORS = ['frame'] as const;
export const PRINTER_ROLES = ['frame', 'gantry', 'mod'] as const;
export const ROW_FIELDS: ReadonlySet<string> = new Set([
  'project', 'slug', 'previousSlugs', 'projectLabel', 'label', 'seq', 'instanced', 'derived', ...REQUIRED_PATH_FIELDS, ...OPTIONAL_PATH_FIELDS,
  'repo', 'repoLicense', 'description', 'generated', 'libParts', 'modelChunks', 'sceneLibraries', 'partNames', 'standalone', 'compose', 'printer', 'stepAdapter', 'kitRepository', 'recipeVersion', 'geometry',
]);

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SCENE_LIBRARY_RE = /^variants\/library\/[a-z0-9-]+\/shared\.[a-f0-9]{64}\.glb$/;
const CAPABILITY_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+@[1-9][0-9]*$/;
const COMPOSE_FIELDS = new Set(['provides', 'mounts']);
const PRINTER_FIELDS = new Set(['id', 'label', 'role', 'source']);

type Row = Record<string, unknown>;
const record = (v: unknown): Row | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Row : null;
export const projectBase = (documentsDir: string, project: string): string => `${documentsDir}${PROJECTS_FOLDER}${project}/`;
export const unknownRowFields = (row: Row): string[] => Object.keys(row).filter(k => !ROW_FIELDS.has(k));

export function checkDatasetRow(id: string, row: Row, documentsDir: string): void {
  function fail(msg: string): never { throw new Error(`${id}: ${msg}`); }
  const unknown = unknownRowFields(row);
  if (unknown.length) fail(`unknown fields: ${unknown.join(', ')}`);
  if (row.partNames !== undefined && typeof row.partNames !== 'boolean') fail('partNames must be boolean');
  if (row.standalone !== undefined && typeof row.standalone !== 'boolean') fail('standalone must be boolean');
  if (row.instanced !== true) fail('instanced must be true');
  if (typeof row.project !== 'string' || !DATASET_ID_RE.test(row.project)) fail('invalid project');
  const base = projectBase(documentsDir, row.project);
  const local = (v: unknown) => typeof v === 'string' && v.startsWith(base);
  if (!local(row.lib)) fail(`mesh library must be project-local under ${base}`);
  if (row.libParts !== undefined && (!Array.isArray(row.libParts) || !row.libParts.length || !row.libParts.every(local))) fail(`mesh library parts must be project-local under ${base}`);
  if (row.modelChunks !== undefined) {
    const models = record(row.modelChunks);
    const glb = (v: unknown) => local(v) && String(v).endsWith('.glb');
    if (!models || !Object.keys(models).length) fail('modelChunks must map each split model to its chunks');
    for (const [model, chunks] of Object.entries(models)) if (!glb(model) || !Array.isArray(chunks) || !chunks.length || !chunks.every(glb)) fail(`a model and its addressed files must be project-local GLB files under ${base}`);
  }
  if (row.sceneLibraries !== undefined && (!Array.isArray(row.sceneLibraries) || !row.sceneLibraries.length || row.sceneLibraries.some(v => typeof v !== 'string' || !SCENE_LIBRARY_RE.test(v)))) fail('sceneLibraries must name content-addressed library models');
  if (row.matrix !== undefined && row.matrix !== null && row.matrix !== base + PROJECT_BASE_FILES.matrix) fail(`decision tree must be project-local at ${base}${PROJECT_BASE_FILES.matrix}`);
  for (const f of ['projectLabel', 'label']) {
    const v = row[f];
    if (typeof v !== 'string' || !v.trim()) fail(`missing ${f}`);
  }
  for (const [f, re, msg] of [['repo', REPO_RE, 'repo must be owner/name'], ['kitRepository', REPO_RE, 'kitRepository must be owner/name'], ['stepAdapter', DATASET_ID_RE, 'stepAdapter must be an adapter id'], ['recipeVersion', RECIPE_VERSION_RE, 'recipeVersion must be a version slug']] as const)
    if (row[f] !== undefined && (typeof row[f] !== 'string' || !re.test(row[f]))) fail(msg);
  if (row.repoLicense !== undefined && (typeof row.repoLicense !== 'string' || !row.repoLicense.trim() || row.repoLicense.length > 60 || /[\r\n]/.test(row.repoLicense))) fail('repoLicense must be one short line');
  if (row.description !== undefined) {
    if (typeof row.description !== 'string') fail('description must be a string');
    if (row.description.length > DESCRIPTION_MAX) fail(`description longer than ${DESCRIPTION_MAX} characters`);
    if (/[\r\n]/.test(row.description)) fail('description must be one line');
  }
  if (row.generated !== undefined && !(GENERATORS as readonly unknown[]).includes(row.generated)) fail(`generated must be one of: ${GENERATORS.join(', ')}`);
  if (row.compose !== undefined) {
    const compose = record(row.compose);
    if (!compose) fail('compose must be an object');
    const bad = Object.keys(compose).filter(k => !COMPOSE_FIELDS.has(k));
    if (bad.length) fail(`compose has unknown fields: ${bad.join(', ')}`);
    for (const f of ['provides', 'mounts'] as const) {
      const val = compose[f];
      if (val === undefined) continue;
      if (!Array.isArray(val)) fail(`compose.${f} must be an array of capability names`);
      const seen = new Set<string>();
      for (const n of val) {
        if (typeof n !== 'string' || !CAPABILITY_RE.test(n)) fail(`compose.${f} capability must be <namespace>.<name>@<major>: ${JSON.stringify(n)}`);
        if (seen.has(n)) fail(`compose.${f} repeats ${n}`);
        seen.add(n);
      }
    }
    if ((compose.provides as string[] | undefined)?.length && row.generated === undefined) fail('compose.provides needs a generator');
  }
  if (row.printer !== undefined) {
    const p = record(row.printer);
    if (!p || typeof p.id !== 'string' || !DATASET_ID_RE.test(p.id)) fail('printer.id must be a printer id');
    if (typeof p.label !== 'string' || !p.label.trim()) fail('printer.label must name the printer');
    if (!(PRINTER_ROLES as readonly unknown[]).includes(p.role)) fail(`printer.role must be one of: ${PRINTER_ROLES.join(', ')}`);
    if (p.source !== undefined && (typeof p.source !== 'string' || !DATASET_ID_RE.test(p.source))) fail('printer.source must be a project id');
    const bad = Object.keys(p).filter(k => !PRINTER_FIELDS.has(k));
    if (bad.length) fail(`printer has unknown fields: ${bad.join(', ')}`);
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

export function checkProjectLabels(rows: readonly (readonly [string, Row])[]): void {
  projectLinkIndex(rows.map(([, row]) => row));
  const labels = new Map<string, unknown>();
  for (const [id, row] of rows) {
    const project = String(row.project);
    if (!labels.has(project)) labels.set(project, row.projectLabel);
    else if (labels.get(project) !== row.projectLabel) throw new Error(`${id}: projectLabel disagrees within project ${project}`);
  }
}

export interface RegistryPairSummary {
  file: string;
  projects: [string, string];
  connects: boolean;
  aligns?: { when?: Record<string, string[]> }[];
  incompatible?: string;
  rules?: { when?: Record<string, string[]>; cells: Record<string, Record<string, 'need' | 'out'>>; reason?: string }[];
  replaces?: { target: string; when?: Record<string, string[]>; cells?: Record<string, Record<string, 'need' | 'out'>>; reason?: string }[];
  sizes?: { dim?: string; equal?: [string, string]; when?: Record<string, string[]>; min?: number; max?: number; step?: number; snap?: boolean; reason?: string }[];
  assembleContext?: { viewer: string; partner: string; defaultWhenAlone?: boolean }[];
}

export function validateRegistryPairs(pairs: unknown, projectIds: ReadonlySet<string>): Record<string, RegistryPairSummary> {
  const root = record(pairs);
  if (!root) throw new Error('dataset registry pairs must be an object');
  const out: Record<string, RegistryPairSummary> = {};
  for (const [key, entry] of Object.entries(root)) {
    const row = record(entry);
    if (!row) throw new Error(`pairs.${key}: must be an object`);
    const parts = key.split('+');
    const [a, b] = parts;
    if (parts.length !== 2 || !a || !b || !DATASET_ID_RE.test(a) || !DATASET_ID_RE.test(b) || !(a < b)) {
      throw new Error(`pairs.${key}: key must be sorted <id-a>+<id-b>`);
    }
    if (!Array.isArray(row.projects) || row.projects.length !== 2 || row.projects[0] !== a || row.projects[1] !== b) {
      throw new Error(`pairs.${key}: projects must match [${a}, ${b}]`);
    }
    if (!projectIds.has(a) || !projectIds.has(b)) {
      throw new Error(`pairs.${key}: references unshipped project (${!projectIds.has(a) ? a : b})`);
    }
    if (row.file !== `${PAIRS_DIR}${key}.json`) throw new Error(`pairs.${key}: file must be ${PAIRS_DIR}${key}.json`);
    if (typeof row.connects !== 'boolean') throw new Error(`pairs.${key}: connects must be boolean`);
    if (row.incompatible !== undefined && (typeof row.incompatible !== 'string' || !row.incompatible.trim())) {
      throw new Error(`pairs.${key}: incompatible must be a non-empty string`);
    }
    if (row.aligns !== undefined && !Array.isArray(row.aligns)) throw new Error(`pairs.${key}: aligns must be an array`);
    if (row.rules !== undefined && !Array.isArray(row.rules)) throw new Error(`pairs.${key}: rules must be an array`);
    if (row.replaces !== undefined && !Array.isArray(row.replaces)) throw new Error(`pairs.${key}: replaces must be an array`);
    if (row.sizes !== undefined && !Array.isArray(row.sizes)) throw new Error(`pairs.${key}: sizes must be an array`);
    if (row.assembleContext !== undefined && !Array.isArray(row.assembleContext)) throw new Error(`pairs.${key}: assembleContext must be an array`);
    out[key] = row as unknown as RegistryPairSummary;
  }
  return out;
}
