import fs from 'node:fs';
import path from 'node:path';
import { DATASET_ID_RE, LIBRARY_PART_NAMES, SITE_REGISTRY, DERIVED_FILES, OPTIONAL_PATH_FIELDS, PROJECTS_FOLDER, PROJECT_BASE_FILES, REQUIRED_PATH_FIELDS, SCHEMA_VERSION, projectBase, validateDatasetRegistry, type DerivedKey } from '../core/dataset-schema.ts';
import { SIZE_SHAPES_FILE } from '../core/size-recipe.ts';

export const DATA_DIR = 'variants/';
export const PROJECTS_DIR = `${DATA_DIR}${PROJECTS_FOLDER}`;
export const DERIVED_DIR = 'derived/';

export const BUILDER_FILES = {
  siteRegistry: SITE_REGISTRY, settings: `${DATA_DIR}_settings/builder.json`,
  globalLook: `${DATA_DIR}_look/_global.json`, rules: `${DATA_DIR}_rules/`, profiles: `${DATA_DIR}_rules/profiles/`,
  pairData: `${DATA_DIR}_pairs/`, pairIndex: `${DATA_DIR}_pairs/index.json`,
  library: `${DATA_DIR}library/`, libraryNames: LIBRARY_PART_NAMES, transactions: `${DATA_DIR}.transactions/`, history: `${DATA_DIR}_history/`,
} as const;
export type BuilderFileKind = keyof typeof BUILDER_FILES;

export const PROJECT_CHECK_FILES = { playedCameras: 'checks/played-cameras.json', pinnedGuides: 'checks/pinned-guides.json', meshQuality: 'checks/mesh-quality.json' } as const;
export type ProjectCheckFileKind = keyof typeof PROJECT_CHECK_FILES;

const joinRel = (root: string, rel: string): string => path.join(root, ...rel.split('/').filter(Boolean));
export const projectCheckFile = (folder: string, kind: ProjectCheckFileKind): string => joinRel(folder, PROJECT_CHECK_FILES[kind]);
export function dataArea(relative: string): string {
  if (!relative.startsWith(DATA_DIR)) throw new Error(`${relative} is not in ${DATA_DIR}`);
  return relative.slice(DATA_DIR.length).split('/')[0] ?? '';
}
export const dataFolder = (root: string): string => joinRel(root, DATA_DIR);
export const builderFile = (root: string, kind: BuilderFileKind): string => joinRel(root, BUILDER_FILES[kind]);

type Place = { in: 'project'; name: string } | { in: 'derived'; name: string; key: DerivedKey | null } | { in: 'area'; area: string; suffix: string; guide: string | null };
export type Ships = 'always' | 'present' | 'declared' | 'generated' | 'built' | 'never' | readonly string[];
export interface ProjectFile {
  place: Place;
  field?: 'manifest' | 'lib' | 'appearances' | 'matrix' | 'form';
  ships: Ships;
  declared?: boolean;
  publish: boolean;
  payload?: boolean
  authoringFields?: readonly (readonly string[])[]
}

const project = (name: string): Place => ({ in: 'project', name });
const derived = (name: string, key: DerivedKey | null = null): Place => ({ in: 'derived', name, key });
const area = (folder: string, guide: string | null, suffix = '.json'): Place => ({ in: 'area', area: folder, suffix, guide });

export const PROJECT_FILES = {
  manifest: { place: project('manifest.json'), field: 'manifest', ships: 'always', publish: true, payload: true },
  meshLibrary: { place: project('shared.glb'), field: 'lib', ships: 'always', publish: true, payload: true },
  appearances: { place: project('appearances.json'), field: 'appearances', ships: 'always', publish: true, payload: true, authoringFields: [['source']] },
  materialBindings: { place: project(PROJECT_BASE_FILES.materialBindings), ships: 'present', publish: true, payload: true },
  faceGroups: { place: project(PROJECT_BASE_FILES.faceGroups), ships: 'present', publish: true, payload: true },
  smartObjects: { place: project(PROJECT_BASE_FILES.smartObjects), ships: 'present', publish: true, payload: true, authoringFields: [['descriptors', '*', 'placement', 'note'], ['descriptors', '*', 'provenance'], ['descriptors', '*', 'stateNotes']] },
  partDetails: { place: project(PROJECT_BASE_FILES.partDetails), ships: 'present', publish: true, payload: true },
  partNames: { place: project('part_names.json'), ships: 'present', publish: true },
  members: { place: project('members.json'), ships: 'present', publish: true },
  xyBeltPaths: { place: project('xy_belt_paths.json'), ships: 'present', publish: true },
  decisionTree: { place: project(PROJECT_BASE_FILES.matrix), field: 'matrix', ships: 'declared', publish: true, payload: true, authoringFields: [['source'], ['note'], ['rows', '*', 'note']] },
  form: { place: area('_forms', 'form.json'), field: 'form', ships: ['builder.guide'], declared: true, publish: true, payload: true, authoringFields: [['questionProtocol']] },
  bom: { place: derived(DERIVED_FILES.bom, 'bom'), ships: 'declared', publish: true, payload: true },
  provenance: { place: derived(DERIVED_FILES.provenance, 'provenance'), ships: ['builder.download'], declared: true, publish: true, payload: true },
  payload: { place: project('payload.json'), ships: 'built', publish: false },
  introduction: { place: project('introduction.json'), ships: ['builder.introduction'], publish: true },
  primer: { place: project('primer.json'), ships: ['builder.primer'], publish: true },
  sizing: { place: project('sizing.json'), ships: 'never', publish: true, authoringFields: [['note']] },
  stepSeats: { place: project('step_seats.json'), ships: ['builder.step-download'], publish: true },
  cadSources: { place: project('cad_sources.json'), ships: ['builder.step-download'], publish: true },
  sizeRecipe: { place: project('size_recipe.json'), ships: 'never', publish: true },
  sizeShapes: { place: project(SIZE_SHAPES_FILE), ships: 'present', publish: true },
  frameHardware: { place: project('hardware.glb'), ships: 'generated', publish: true },
  frameCatalog: { place: project('frame_catalog.json'), ships: 'generated', publish: true },
  thumbnail: { place: project('thumbnail.jpg'), ships: 'built', publish: true, payload: true },
  thumbnailRecord: { place: project('thumbnail.json'), ships: 'never', publish: true },
  bomRules: { place: project('bom_rules.json'), ships: 'never', publish: true },
  boundingBoxes: { place: derived('bbox_index.json'), ships: 'never', publish: true },
  generatedMembers: { place: derived('generated_members.glb'), ships: 'never', publish: true },
  importMeta: { place: project('import_meta.json'), ships: 'never', publish: false },
  identities: { place: project('identities.json'), ships: 'never', publish: false },
  identityReport: { place: project('identity_report.json'), ships: 'never', publish: false },
  sourceContract: { place: project('source_contract.json'), ships: 'never', publish: false },
  sourceFidelity: { place: project('source_fidelity.json'), ships: 'never', publish: false },
  objAssignment: { place: project('obj_assignment.json'), ships: 'never', publish: false },
  fusionIdentity: { place: project('fusion_identity.json'), ships: 'never', publish: false },
  sequence: { place: area('_sequence', 'sequence.json'), ships: 'built', publish: true, payload: true },
  look: { place: area('_look', 'look.json'), ships: 'always', publish: true, payload: true },
  builderCopy: { place: area('_builder_copy', 'copy.json'), ships: 'always', publish: true, payload: true },
  joins: { place: area('_joins', 'joins', ''), ships: 'never', publish: true },
  history: { place: area('_history', null, '.jsonl'), ships: 'never', publish: false },
} as const satisfies Record<string, ProjectFile>;
export type ProjectFileKind = keyof typeof PROJECT_FILES;
export const PROJECT_FILE_KINDS = Object.keys(PROJECT_FILES) as ProjectFileKind[];

type Row = Record<string, unknown>;
const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const realPath = (file: string): string => fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
const relSlash = (from: string, to: string): string => path.relative(from, to).split(path.sep).join('/');
const isInsideRel = (rel: string): boolean => rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);

export const spec = (kind: ProjectFileKind): ProjectFile => PROJECT_FILES[kind];

export function folderName(kind: ProjectFileKind): string {
  const place = spec(kind).place;
  if (place.in === 'area') throw new Error(`${kind} is an area document`);
  return place.name;
}

export function areaFolderRel(kind: ProjectFileKind): string {
  const place = spec(kind).place;
  if (place.in !== 'area') throw new Error(`${kind} is not an area document`);
  return `${DATA_DIR}${place.area}/`;
}

export const areaFolder = (root: string, kind: ProjectFileKind): string => joinRel(root, areaFolderRel(kind));

export function projectFileRel(id: string, kind: ProjectFileKind): string {
  const place = spec(kind).place;
  return place.in === 'project' ? projectBase(id) + place.name : place.in === 'derived' ? projectBase(id) + DERIVED_DIR + place.name : areaFolderRel(kind) + id + place.suffix;
}

export const projectFile = (root: string, id: string, kind: ProjectFileKind): string => sourceFile(root, projectFileRel(id, kind));

export const newRowPaths = (id: string): Record<'manifest' | 'base' | 'lib' | 'matrix' | 'appearances' | 'derivedDir', string> => ({
  manifest: projectFileRel(id, 'manifest'), base: projectBase(id), lib: projectFileRel(id, 'meshLibrary'),
  matrix: projectFileRel(id, 'decisionTree'), appearances: projectFileRel(id, 'appearances'), derivedDir: projectBase(id) + DERIVED_DIR,
});

export function declares(row: Row, kind: ProjectFileKind): boolean {
  const entry = spec(kind), place = entry.place;
  return entry.field ? text(row[entry.field]) !== '' : place.in === 'derived' && !!place.key && isRecord(row['derived']) && row['derived'][place.key] === true;
}

function bySurface(pick: (entry: ProjectFile) => string | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const entry = spec(kind);
    const value = typeof entry.ships === 'string' ? null : pick(entry);
    if (value && typeof entry.ships !== 'string') for (const surface of entry.ships) (out[surface] ??= []).push(value);
  }
  return out;
}

export const surfaceRegistryFields = (): Record<string, string[]> => bySurface(e => e.field ?? null);
export const surfaceDerivedKeys = (): Record<string, string[]> => bySurface(e => e.place.in === 'derived' ? e.place.key : null);
export const surfaceProjectNames = (): Record<string, string[]> => bySurface(e => e.place.in === 'project' && !e.field ? e.place.name : null);

export const bundleGlob = (kind: ProjectFileKind): string => projectFileRel('*', kind);

export function authoringFieldGlobs(): Record<string, readonly (readonly string[])[]> {
  const out: Record<string, readonly (readonly string[])[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const fields = spec(kind).authoringFields;
    if (fields) out[bundleGlob(kind)] = fields;
  }
  return out;
}

export const shippedAreas = (): string[] => PROJECT_FILE_KINDS.flatMap(kind => {
  const { ships, place } = spec(kind);
  return place.in === 'area' && (ships === 'always' || ships === 'built') ? [place.area] : [];
});

export const PROJECTS_ENV = 'BUILDER_PROJECTS';
export const STANDARD_COMPONENTS_ENV = 'BUILDER_STANDARD_COMPONENTS';
export const MATERIALS_ENV = 'BUILDER_MATERIALS';
export const LIBRARY_PART_NAMES_ENV = 'BUILDER_LIBRARY_PART_NAMES';
export const PROJECT_DOCUMENT = 'project.json';
export const PROJECT_FORMAT = 'builder-project-v1';
export const PROJECT_SETTINGS = ['projectAvailability', 'phaseSurfaces', 'projectPresentation', 'stageReleases'] as const;
const MODEL = 'model/';
const GUIDE = 'guide/';
const ASSETS = 'assets/';
const PROFILES = 'profiles/';
const DOCUMENT_FIELDS: ReadonlySet<string> = new Set(['format', 'id', 'registry', 'settings']);
const PATH_FIELDS: ReadonlySet<string> = new Set([...REQUIRED_PATH_FIELDS, ...OPTIONAL_PATH_FIELDS]);
const REPEATED_FIELDS: ReadonlySet<string> = new Set(['project', 'projectLabel', 'seq', 'instanced']);
const ROW_ORDER = ['label', 'repo', 'repoLicense', 'manifest', 'base', 'lib', 'matrix', 'form', 'appearances', 'derivedDir', 'derived', 'description'];

export interface ProjectFolder {
  folder: string;
  id: string;
  row: Row;
  settings: Row
}

export function folderFile(kind: ProjectFileKind): string | null {
  const place = spec(kind).place;
  return place.in === 'project' ? MODEL + place.name : place.in === 'derived' ? MODEL + DERIVED_DIR + place.name : place.guide === null ? null : GUIDE + place.guide;
}

export const projectsRoots = (): string[] => (process.env[PROJECTS_ENV] ?? '').split(path.delimiter).filter(Boolean).map(r => path.resolve(r));
export const configureProjects = (roots: readonly string[]): void => {
  process.env[PROJECTS_ENV] = roots.map(r => path.resolve(r)).join(path.delimiter);
};

export function takeProjectsOption(argv: readonly string[]): string[] {
  const roots: string[] = [], rest: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg === '--projects' && at + 1 < argv.length) roots.push(argv[++at] as string); else rest.push(arg);
  }
  if (roots.length) configureProjects(roots);
  return rest;
}

function projectDocument(dir: string): ProjectFolder {
  const file = path.join(dir, PROJECT_DOCUMENT);
  const refuse = (why: string): never => {
    throw new Error(`${file}: ${why}`);
  };
  const doc: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(doc) || doc['format'] !== PROJECT_FORMAT) return refuse(`format must be ${PROJECT_FORMAT}`);
  const unknown = Object.keys(doc).filter(k => !DOCUMENT_FIELDS.has(k));
  if (unknown.length) refuse(`unknown fields: ${unknown.join(', ')}`);
  const { id, registry, settings } = doc;
  if (typeof id !== 'string' || !DATASET_ID_RE.test(id)) return refuse('id must be a dataset id');
  if (!isRecord(registry)) return refuse('registry must be an object');
  const row = Object.fromEntries(Object.entries(registry).filter(([field]) => !REPEATED_FIELDS.has(field)));
  const named = Object.keys(row).filter(f => PATH_FIELDS.has(f));
  if (named.length) refuse(`registry names files, which the folder holds: ${named.join(', ')}`);
  if (!isRecord(settings) || Object.keys(settings).some(k => !(PROJECT_SETTINGS as readonly string[]).includes(k))) return refuse(`settings may hold only ${PROJECT_SETTINGS.join(', ')}`);
  return { folder: dir, id, row, settings };
}

export function projectFolders(roots: readonly string[] = projectsRoots()): ProjectFolder[] {
  const found: ProjectFolder[] = [];
  const has = (dir: string): boolean => fs.existsSync(path.join(dir, PROJECT_DOCUMENT));
  for (const root of roots) {
    const folders = has(root) ? [root] : fs.readdirSync(root).sort().map(name => path.join(root, name)).filter(has);
    if (!folders.length) throw new Error(`projects root ${root} holds no ${PROJECT_DOCUMENT}`);
    for (const dir of folders) {
      const proj = projectDocument(fs.realpathSync(dir));
      const twin = found.find(o => o.id === proj.id);
      if (twin) throw new Error(`two project folders are dataset ${proj.id}: ${twin.folder} and ${proj.folder}`);
      found.push(proj);
    }
  }
  return found;
}

export function readerRow(proj: ProjectFolder): Row {
  const paths: Row = newRowPaths(proj.id);
  if (!fs.existsSync(path.join(proj.folder, MODEL + PROJECT_BASE_FILES.matrix))) delete paths['matrix'];
  const row: Row = { ...proj.row, ...paths };
  if (fs.existsSync(path.join(proj.folder, folderFile('form') as string))) row['form'] = projectFileRel(proj.id, 'form');
  return Object.fromEntries([...ROW_ORDER.filter(f => Object.hasOwn(row, f)), ...Object.keys(row).filter(f => !ROW_ORDER.includes(f))].map(f => [f, row[f]]));
}

export function projectsRegistry(projects: readonly ProjectFolder[] = projectFolders()): { schemaVersion: number; datasets: Record<string, Row> } {
  const registry = { schemaVersion: SCHEMA_VERSION, datasets: Object.fromEntries(projects.map(p => [p.id, readerRow(p)])) };
  validateDatasetRegistry(registry);
  return registry;
}

export function settingsWithProjects(base: Row): Row {
  const projects = projectFolders().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const out: Row = { ...base };
  for (const key of PROJECT_SETTINGS) {
    const entries = projects.filter(p => Object.hasOwn(p.settings, key)).map(p => [p.id, p.settings[key]] as const);
    if (entries.length || Object.hasOwn(base, key)) out[key] = Object.fromEntries(entries);
  }
  return out;
}

function inFolder(proj: ProjectFolder, rel: string): string | null {
  const base = projectBase(proj.id);
  if (rel === base.slice(0, -1) || rel.startsWith(base)) return MODEL + rel.slice(base.length);
  for (const kind of PROJECT_FILE_KINDS) {
    const own = folderFile(kind), address = projectFileRel(proj.id, kind);
    if (own?.startsWith(GUIDE) && (rel === address || rel.startsWith(address + '/'))) return own + rel.slice(address.length);
  }
  if (rel.startsWith(BUILDER_FILES.library)) {
    const rest = rel.slice(BUILDER_FILES.library.length);
    const parts = rest.split('/');
    const asset = parts[0] ?? '';
    return asset && asset !== '.' && asset !== '..' && !parts.includes('..') && fs.existsSync(path.join(proj.folder, ASSETS, asset)) ? ASSETS + rest : null;
  }
  return null;
}

export const materialListFile = (): string | null => {
  const named = process.env[MATERIALS_ENV];
  return named ? path.resolve(named) : null;
};

export const standardComponentsRoot = (): string | null => {
  const named = process.env[STANDARD_COMPONENTS_ENV];
  return named ? path.resolve(named) : null;
};

export function profileFiles(root: string): string[] {
  const standard = standardComponentsRoot();
  const dirs = [...projectFolders().map(p => path.join(p.folder, PROFILES)), ...(standard ? [path.join(standard, PROFILES)] : []), builderFile(root, 'profiles')];
  const byName = new Map<string, string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const name of fs.readdirSync(dir).sort()) if (name.endsWith('.profile.json') && !byName.has(name)) byName.set(name, path.join(dir, name));
  }
  return [...byName.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, file]) => file);
}

export function projectSource(rel: string): string | null {
  const folders = projectFolders();
  for (const proj of folders) {
    const own = inFolder(proj, rel);
    if (own !== null) return joinRel(proj.folder, own);
  }
  if (rel.startsWith(BUILDER_FILES.profiles)) {
    const name = rel.slice(BUILDER_FILES.profiles.length);
    if (name && !name.includes('/') && !name.includes('\\') && name !== '.' && name !== '..') {
      const standard = standardComponentsRoot();
      for (const dir of [...folders.map(p => p.folder), ...(standard ? [standard] : [])]) {
        const own = path.join(dir, PROFILES, name);
        if (fs.existsSync(own)) return own;
      }
    }
  }
  return null;
}

export const sourceFile = (root: string, rel: string): string => path.isAbsolute(rel) ? rel : projectSource(rel) ?? joinRel(root, rel);

export function projectAddress(file: string): string | null {
  for (const proj of projectFolders()) {
    const inside = relSlash(proj.folder, file);
    if (!isInsideRel(inside)) continue;
    if (`${inside}/` === MODEL || inside.startsWith(MODEL)) return projectBase(proj.id) + inside.slice(MODEL.length);
    if (inside.startsWith(ASSETS)) return BUILDER_FILES.library + inside.slice(ASSETS.length);
    if (inside.startsWith(PROFILES)) return BUILDER_FILES.profiles + inside.slice(PROFILES.length);
    for (const kind of PROJECT_FILE_KINDS) {
      const own = folderFile(kind);
      if (own?.startsWith(GUIDE) && (inside === own || inside.startsWith(own + '/'))) return projectFileRel(proj.id, kind) + inside.slice(own.length);
    }
    throw new Error(`${file} is in project folder ${proj.folder}, but no bundle address names it`);
  }
  const standard = standardComponentsRoot();
  if (standard) {
    const inside = relSlash(realPath(standard), realPath(file));
    if (inside.startsWith(PROFILES) && !inside.includes('..')) return BUILDER_FILES.profiles + inside.slice(PROFILES.length);
  }
  return null;
}
