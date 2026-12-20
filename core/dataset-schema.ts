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
  aligns?: { when?: Record<string, string[]>; places?: { project: string; id: string }[]; repeat?: string }[];
  incompatible?: string;
  rules?: { when?: Record<string, string[]>; cells: Record<string, Record<string, 'need' | 'out'>>; reason?: string }[];
  replaces?: { target: string; when?: Record<string, string[]>; cells?: Record<string, Record<string, 'need' | 'out'>>; reason?: string }[];
  sizes?: { dim?: string; equal?: [string, string]; when?: Record<string, string[]>; min?: number; max?: number; step?: number; snap?: boolean; reason?: string }[];
  assembleContext?: { viewer: string; partner: string; defaultWhenAlone?: boolean }[];
}

const SUMMARY_FIELDS = new Set(['file', 'projects', 'connects', 'aligns', 'incompatible', 'rules', 'replaces', 'sizes', 'assembleContext']);
const SUMMARY_ALIGN_FIELDS = new Set(['when', 'places', 'repeat']);
const SUMMARY_ALIGN_PLACE_FIELDS = new Set(['project', 'id']);
const SUMMARY_RULE_FIELDS = new Set(['when', 'cells', 'reason']);
const SUMMARY_REPLACE_FIELDS = new Set(['target', 'when', 'cells', 'reason']);
const SUMMARY_SIZE_FIELDS = new Set(['dim', 'equal', 'when', 'min', 'max', 'step', 'snap', 'reason']);
const SUMMARY_CONTEXT_FIELDS = new Set(['viewer', 'partner', 'defaultWhenAlone']);

const nonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

function splitSummaryRef(ref: string): [string, string] | null {
  const i = ref.indexOf('.');
  if (i <= 0 || i === ref.length - 1) return null;
  const project = ref.slice(0, i);
  const field = ref.slice(i + 1);
  if (!DATASET_ID_RE.test(project) || !field.trim()) return null;
  return [project, field];
}

function checkAllowedFields(obj: Row, allowed: ReadonlySet<string>, at: string): void {
  const bad = Object.keys(obj).filter(k => !allowed.has(k));
  if (bad.length) throw new Error(`${at}: unknown fields: ${bad.join(', ')}`);
}

function checkSummaryWhen(value: unknown, at: string, pairMembers: ReadonlySet<string>): void {
  const rec = record(value);
  if (!rec || !Object.keys(rec).length) throw new Error(`${at}: must be a non-empty object`);
  for (const [col, codes] of Object.entries(rec)) {
    const ref = splitSummaryRef(col);
    if (!ref || !pairMembers.has(ref[0])) throw new Error(`${at}.${col}: column must be <project>.<axis> for one of the pair projects`);
    if (!Array.isArray(codes) || !codes.length || !codes.every(nonEmptyStr)) {
      throw new Error(`${at}.${col}: must list at least one value code`);
    }
  }
}

function checkSummaryCells(value: unknown, at: string, pairMembers: ReadonlySet<string>): void {
  const rec = record(value);
  if (!rec || !Object.keys(rec).length) throw new Error(`${at}: must be a non-empty object`);
  for (const [col, marks] of Object.entries(rec)) {
    const markRec = record(marks);
    if (!markRec || !Object.keys(markRec).length) throw new Error(`${at}.${col}: must mark at least one value code`);
    if (col === 'pair') {
      for (const [code, mark] of Object.entries(markRec)) {
        if (code !== 'both') throw new Error(`${at}.pair.${code}: only "both" is valid on the pair column`);
        if (mark !== 'need' && mark !== 'out') throw new Error(`${at}.pair.${code}: mark must be "need" or "out"`);
      }
      continue;
    }
    const ref = splitSummaryRef(col);
    if (!ref || !pairMembers.has(ref[0])) throw new Error(`${at}.${col}: column must be "pair" or <project>.<axis> for one of the pair projects`);
    for (const [code, mark] of Object.entries(markRec)) {
      if (!code.trim()) throw new Error(`${at}.${col}: value code must be non-empty`);
      if (mark !== 'need' && mark !== 'out') throw new Error(`${at}.${col}.${code}: mark must be "need" or "out"`);
    }
  }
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
    checkAllowedFields(row, SUMMARY_FIELDS, `pairs.${key}`);
    if (!Array.isArray(row.projects) || row.projects.length !== 2 || row.projects[0] !== a || row.projects[1] !== b) {
      throw new Error(`pairs.${key}: projects must match [${a}, ${b}]`);
    }
    if (!projectIds.has(a) || !projectIds.has(b)) {
      throw new Error(`pairs.${key}: references unshipped project (${!projectIds.has(a) ? a : b})`);
    }
    const pairMembers = new Set<string>([a, b]);
    if (row.file !== `${PAIRS_DIR}${key}.json`) throw new Error(`pairs.${key}: file must be ${PAIRS_DIR}${key}.json`);
    if (typeof row.connects !== 'boolean') throw new Error(`pairs.${key}: connects must be boolean`);
    if (row.incompatible !== undefined && !nonEmptyStr(row.incompatible)) {
      throw new Error(`pairs.${key}: incompatible must be a non-empty string`);
    }
    if (row.aligns !== undefined) {
      if (!Array.isArray(row.aligns)) throw new Error(`pairs.${key}: aligns must be an array`);
      row.aligns.forEach((item, index) => {
        const at = `pairs.${key}.aligns[${index}]`;
        const rec = record(item);
        if (!rec) throw new Error(`${at}: must be an object`);
        checkAllowedFields(rec, SUMMARY_ALIGN_FIELDS, at);
        if (rec.when !== undefined) checkSummaryWhen(rec.when, `${at}.when`, pairMembers);
        if (rec.places !== undefined) {
          if (!Array.isArray(rec.places)) throw new Error(`${at}.places: must be an array`);
          rec.places.forEach((place, pIdx) => {
            const pAt = `${at}.places[${pIdx}]`;
            const pRec = record(place);
            if (!pRec) throw new Error(`${pAt}: must be an object`);
            checkAllowedFields(pRec, SUMMARY_ALIGN_PLACE_FIELDS, pAt);
            if (typeof pRec.project !== 'string' || !pairMembers.has(pRec.project)) {
              throw new Error(`${pAt}.project: must name one of the pair projects`);
            }
            if (!nonEmptyStr(pRec.id)) throw new Error(`${pAt}.id: must be a non-empty string`);
          });
        }
        if (rec.repeat !== undefined && (typeof rec.repeat !== 'string' || !pairMembers.has(rec.repeat))) {
          throw new Error(`${at}.repeat: must name one of the pair projects`);
        }
      });
    }
    if (row.rules !== undefined) {
      if (!Array.isArray(row.rules)) throw new Error(`pairs.${key}: rules must be an array`);
      row.rules.forEach((item, index) => {
        const at = `pairs.${key}.rules[${index}]`;
        const rec = record(item);
        if (!rec) throw new Error(`${at}: must be an object`);
        checkAllowedFields(rec, SUMMARY_RULE_FIELDS, at);
        if (rec.when !== undefined) checkSummaryWhen(rec.when, `${at}.when`, pairMembers);
        checkSummaryCells(rec.cells, `${at}.cells`, pairMembers);
        if (rec.reason !== undefined && !nonEmptyStr(rec.reason)) throw new Error(`${at}.reason: must be a non-empty string`);
      });
    }
    if (row.replaces !== undefined) {
      if (!Array.isArray(row.replaces)) throw new Error(`pairs.${key}: replaces must be an array`);
      row.replaces.forEach((item, index) => {
        const at = `pairs.${key}.replaces[${index}]`;
        const rec = record(item);
        if (!rec) throw new Error(`${at}: must be an object`);
        checkAllowedFields(rec, SUMMARY_REPLACE_FIELDS, at);
        if (!nonEmptyStr(rec.target)) throw new Error(`${at}.target: must be a non-empty string`);
        const firstColon = rec.target.indexOf(':');
        const secondColon = firstColon > 0 ? rec.target.indexOf(':', firstColon + 1) : -1;
        const tProj = firstColon > 0 ? rec.target.slice(0, firstColon) : '';
        const tKind = secondColon > firstColon ? rec.target.slice(firstColon + 1, secondColon) : '';
        const tId = secondColon > firstColon ? rec.target.slice(secondColon + 1) : '';
        if (!pairMembers.has(tProj) || (tKind !== 'row' && tKind !== 'group' && tKind !== 'occ') || !tId.trim()) {
          throw new Error(`${at}.target: must be <project>:(row|group|occ):<id> for one of the pair projects`);
        }
        if (rec.when !== undefined) checkSummaryWhen(rec.when, `${at}.when`, pairMembers);
        if (rec.cells !== undefined) checkSummaryCells(rec.cells, `${at}.cells`, pairMembers);
        if (rec.reason !== undefined && !nonEmptyStr(rec.reason)) throw new Error(`${at}.reason: must be a non-empty string`);
      });
    }
    if (row.sizes !== undefined) {
      if (!Array.isArray(row.sizes)) throw new Error(`pairs.${key}: sizes must be an array`);
      row.sizes.forEach((item, index) => {
        const at = `pairs.${key}.sizes[${index}]`;
        const rec = record(item);
        if (!rec) throw new Error(`${at}: must be an object`);
        checkAllowedFields(rec, SUMMARY_SIZE_FIELDS, at);
        const hasDim = rec.dim !== undefined;
        const hasEqual = rec.equal !== undefined;
        if (hasDim === hasEqual) throw new Error(`${at}: must set exactly one of dim or equal`);
        if (hasDim) {
          if (!nonEmptyStr(rec.dim)) throw new Error(`${at}.dim: must be a non-empty string`);
          if (rec.dim.includes('.')) {
            const ref = splitSummaryRef(rec.dim);
            if (!ref || !pairMembers.has(ref[0])) throw new Error(`${at}.dim: must reference one of the pair projects`);
          }
        }
        if (hasEqual) {
          if (!Array.isArray(rec.equal) || rec.equal.length !== 2 || !rec.equal.every(nonEmptyStr)) {
            throw new Error(`${at}.equal: must be a pair of <project>.<dim> references`);
          }
          const r0 = splitSummaryRef(rec.equal[0] ?? '');
          const r1 = splitSummaryRef(rec.equal[1] ?? '');
          if (!r0 || !r1 || !pairMembers.has(r0[0]) || !pairMembers.has(r1[0]) || r0[0] === r1[0]) {
            throw new Error(`${at}.equal: must reference one dimension from each project in the pair`);
          }
        }
        if (rec.when !== undefined) checkSummaryWhen(rec.when, `${at}.when`, pairMembers);
        if (rec.min !== undefined && (typeof rec.min !== 'number' || !Number.isFinite(rec.min))) throw new Error(`${at}.min: must be a finite number`);
        if (rec.max !== undefined && (typeof rec.max !== 'number' || !Number.isFinite(rec.max))) throw new Error(`${at}.max: must be a finite number`);
        if (typeof rec.min === 'number' && typeof rec.max === 'number' && rec.min > rec.max) throw new Error(`${at}: min must not exceed max`);
        if (rec.step !== undefined && (typeof rec.step !== 'number' || !Number.isFinite(rec.step) || rec.step <= 0)) throw new Error(`${at}.step: must be a positive number`);
        if (rec.snap !== undefined && typeof rec.snap !== 'boolean') throw new Error(`${at}.snap: must be boolean`);
        if (rec.reason !== undefined && !nonEmptyStr(rec.reason)) throw new Error(`${at}.reason: must be a non-empty string`);
      });
    }
    if (row.assembleContext !== undefined) {
      if (!Array.isArray(row.assembleContext)) throw new Error(`pairs.${key}: assembleContext must be an array`);
      row.assembleContext.forEach((item, index) => {
        const at = `pairs.${key}.assembleContext[${index}]`;
        const rec = record(item);
        if (!rec) throw new Error(`${at}: must be an object`);
        checkAllowedFields(rec, SUMMARY_CONTEXT_FIELDS, at);
        if (typeof rec.viewer !== 'string' || !pairMembers.has(rec.viewer)) throw new Error(`${at}.viewer: must name one of the pair projects`);
        if (typeof rec.partner !== 'string' || !pairMembers.has(rec.partner) || rec.partner === rec.viewer) {
          throw new Error(`${at}.partner: must name the other project in the pair`);
        }
        if (rec.defaultWhenAlone !== undefined && typeof rec.defaultWhenAlone !== 'boolean') {
          throw new Error(`${at}.defaultWhenAlone: must be boolean`);
        }
      });
    }
    out[key] = row as unknown as RegistryPairSummary;
  }
  return out;
}
