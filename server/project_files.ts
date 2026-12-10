import fs from 'node:fs';
import path from 'node:path';
import {
  DATASET_ID_RE, DERIVED_FILES, OPTIONAL_PATH_FIELDS, PROJECTS_FOLDER, PROJECT_BASE_FILES, REQUIRED_PATH_FIELDS, SCHEMA_VERSION, projectBase,
} from '../core/dataset-schema.ts';
import type { DerivedKey } from '../core/dataset-schema.ts';

export const DATA_DIR = 'variants/';
export const PRIVATE_DIR = `${DATA_DIR}private`;
export const PROJECTS_DIR = `${DATA_DIR}${PROJECTS_FOLDER}`;
export const DERIVED_DIR = 'derived/';

export const BUILDER_FILES = {
  registry: 'core/datasets.registry.json',
  localRegistry: 'core/datasets.local.json',
  settings: `${DATA_DIR}_settings/builder.json`,
  localSettings: `${DATA_DIR}_settings/builder.local.json`,
  globalLook: `${DATA_DIR}_look/_global.json`,
  rules: `${DATA_DIR}_rules/`,
  profiles: `${DATA_DIR}_rules/profiles/`,
  printerData: `${DATA_DIR}_printers/`,
  printers: `${DATA_DIR}_printers/printers.json`,
  selectorIndex: `${DATA_DIR}_printers/bases.local.json`,
  selectorCovers: `${DATA_DIR}_printers/parts/`,
  library: `${DATA_DIR}library/`,
  transactions: `${DATA_DIR}.transactions/`,
  history: `${DATA_DIR}_history/`,
} as const;
export type BuilderFileKind = keyof typeof BUILDER_FILES;

export const PROJECT_CHECK_FILES = {
  playedCameras: 'checks/played-cameras.json',
  pinnedGuides: 'checks/pinned-guides.json',
  meshQuality: 'checks/mesh-quality.json',
} as const;
export type ProjectCheckFileKind = keyof typeof PROJECT_CHECK_FILES;

export function projectCheckFile(folder: string, kind: ProjectCheckFileKind): string {
  return path.join(folder, ...PROJECT_CHECK_FILES[kind].split('/'));
}

export function dataArea(relative: string): string {
  if (!relative.startsWith(DATA_DIR)) throw new Error(`${relative} is not in ${DATA_DIR}`);
  return relative.slice(DATA_DIR.length).split('/')[0] ?? '';
}

export function dataFolder(root: string): string {
  return path.join(root, ...DATA_DIR.split('/').filter(Boolean));
}

export function builderFile(root: string, kind: BuilderFileKind): string {
  return path.join(root, ...BUILDER_FILES[kind].split('/').filter(Boolean));
}

export type DocumentKey = 'seq' | 'dataset';
type Place = { in: 'project'; name: string } | { in: 'derived'; name: string; key: DerivedKey | null } | { in: 'area'; area: string; key: DocumentKey; suffix: string; guide: string | null };
export type Ships = 'always' | 'present' | 'declared' | 'generated' | 'built' | 'never' | readonly string[];
export interface ProjectFile {
  place: Place;
  field?: 'manifest' | 'lib' | 'appearances' | 'matrix' | 'form';
  ships: Ships;
  declared?: boolean;
  publish: boolean;
  payload?: boolean;
  authoringFields?: readonly (readonly string[])[];
}

const project = (name: string): Place => ({ in: 'project', name });
const derived = (name: string, key: DerivedKey | null = null): Place => ({ in: 'derived', name, key });
const area = (folder: string, key: DocumentKey, guide: string | null, suffix = '.json'): Place => ({ in: 'area', area: folder, key, suffix, guide });

export const PROJECT_FILES = {
  manifest: { place: project('manifest.json'), field: 'manifest', ships: 'always', publish: true, payload: true },
  meshLibrary: { place: project('shared.glb'), field: 'lib', ships: 'always', publish: true, payload: true },
  appearances: { place: project('appearances.json'), field: 'appearances', ships: 'always', publish: true, payload: true, authoringFields: [['source']] },
  materialBindings: { place: project(PROJECT_BASE_FILES.materialBindings), ships: 'present', publish: true, payload: true },
  faceGroups: { place: project(PROJECT_BASE_FILES.faceGroups), ships: 'present', publish: true, payload: true },
  smartObjects: {
    place: project(PROJECT_BASE_FILES.smartObjects), ships: 'present', publish: true, payload: true,
    authoringFields: [['descriptors', '*', 'placement', 'note'], ['descriptors', '*', 'provenance'], ['descriptors', '*', 'stateNotes']],
  },
  partNames: { place: project('part_names.json'), ships: 'present', publish: true },
  members: { place: project('members.json'), ships: 'present', publish: true },
  xyBeltPaths: { place: project('xy_belt_paths.json'), ships: 'present', publish: true },
  decisionTree: { place: project(PROJECT_BASE_FILES.matrix), field: 'matrix', ships: 'declared', publish: true, payload: true, authoringFields: [['source'], ['note']] },
  form: { place: area('_forms', 'seq', 'form.json'), field: 'form', ships: ['builder.guide'], declared: true, publish: true, payload: true, authoringFields: [['questionProtocol']] },
  bom: { place: derived(DERIVED_FILES.bom, 'bom'), ships: 'declared', publish: true, payload: true },
  provenance: { place: derived(DERIVED_FILES.provenance, 'provenance'), ships: ['builder.download'], declared: true, publish: true, payload: true },
  payload: { place: project('payload.json'), ships: 'present', publish: true },
  introduction: { place: project('introduction.json'), ships: ['builder.introduction'], publish: true },
  primer: { place: project('primer.json'), ships: 'present', publish: true },
  sizing: { place: project('sizing.json'), ships: ['builder.configure-sizing', 'builder.step-download'], publish: true, authoringFields: [['note']] },
  stepSeats: { place: project('step_seats.json'), ships: ['builder.step-download'], publish: true },
  cadSources: { place: project('cad_sources.json'), ships: ['builder.step-download'], publish: true },
  sizeRecipe: { place: project('size_recipe.json'), ships: ['builder.parametric-scene'], publish: true },
  sizePlayback: { place: project('size_playback.json'), ships: ['builder.parametric-scene'], publish: true },
  frameHardware: { place: project('hardware.glb'), ships: 'generated', publish: true },
  frameCatalog: { place: project('frame_catalog.json'), ships: 'generated', publish: true },
  printerPreview: { place: project('gantry-preview.glb'), ships: 'generated', publish: true },
  printerPreviewRecord: { place: project('gantry-preview.json'), ships: 'generated', publish: true },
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
  sequence: { place: area('_sequence', 'seq', 'sequence.json'), ships: 'built', publish: true, payload: true },
  authored: { place: area('_authored', 'seq', 'authored.json'), ships: 'never', publish: true },
  builderProject: { place: area('_builder_project', 'seq', null), ships: 'built', publish: false, payload: true },
  look: { place: area('_look', 'seq', 'look.json'), ships: 'always', publish: true, payload: true },
  builderCopy: { place: area('_builder_copy', 'seq', 'copy.json'), ships: 'always', publish: true, payload: true },
  configureScene: { place: area('_configure', 'dataset', null), ships: 'built', publish: false, payload: true },
  joins: { place: area('_joins', 'dataset', 'joins', ''), ships: 'never', publish: true },
  history: { place: area('_history', 'dataset', null, '.jsonl'), ships: 'never', publish: false },
} as const satisfies Record<string, ProjectFile>;
export type ProjectFileKind = keyof typeof PROJECT_FILES;
export const PROJECT_FILE_KINDS = Object.keys(PROJECT_FILES) as ProjectFileKind[];

type Row = Record<string, unknown>;
const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const folder = (value: unknown): string => text(value).replace(/\\/g, '/').replace(/\/?$/, '/');

export function spec(kind: ProjectFileKind): ProjectFile {
  return PROJECT_FILES[kind];
}

export function folderName(kind: ProjectFileKind): string {
  const place = spec(kind).place;
  if (place.in === 'area') throw new Error(`${kind} is an area document`);
  return place.name;
}

export function fileName(kind: ProjectFileKind, datasetId: string, row: Row): string {
  const place = spec(kind).place;
  if (place.in !== 'area') return place.name;
  return (place.key === 'seq' ? text(row['seq']) || datasetId : datasetId) + place.suffix;
}

export function documentsDir(row: unknown): string {
  const base = text(isRecord(row) ? row['base'] : undefined).replace(/\\/g, '/');
  const found = /^((?:variants|tests\/fixtures)\/(?:[a-z0-9_-]+\/)*)projects\/[a-z0-9][a-z0-9-]*\/?$/.exec(base);
  return found?.[1] ?? DATA_DIR;
}

export function projectFolderRel(project: string, documents: string = DATA_DIR): string {
  return projectBase(documents, project);
}

export function newRowPaths(project: string, documents: string = DATA_DIR): Record<'manifest' | 'base' | 'lib' | 'matrix' | 'appearances' | 'derivedDir', string> {
  const base = projectFolderRel(project, documents), folders = { base, derivedDir: base + DERIVED_DIR };
  return {
    manifest: projectFileRel(project, folders, 'manifest'), base, lib: projectFileRel(project, folders, 'meshLibrary'),
    matrix: projectFileRel(project, folders, 'decisionTree'), appearances: projectFileRel(project, folders, 'appearances'), derivedDir: folders.derivedDir,
  };
}

export function areaFolderRel(kind: ProjectFileKind, documents: string = DATA_DIR): string {
  const place = spec(kind).place;
  if (place.in !== 'area') throw new Error(`${kind} is not an area document`);
  return `${documents}${place.area}/`;
}

export function areaFolder(root: string, kind: ProjectFileKind): string {
  return path.join(root, ...areaFolderRel(kind).split('/').filter(Boolean));
}

export function projectFileRel(datasetId: string, row: Row, kind: ProjectFileKind): string {
  const entry = spec(kind);
  const named = entry.field ? text(row[entry.field]) : '';
  if (named) return named.replace(/\\/g, '/');
  const place = entry.place;
  if (place.in === 'project') return folder(row['base']) + place.name;
  if (place.in === 'derived') return folder(row['derivedDir']) + place.name;
  return areaFolderRel(kind, documentsDir(row)) + fileName(kind, datasetId, row);
}

export function projectFile(root: string, datasetId: string, row: Row, kind: ProjectFileKind): string {
  return sourceFile(root, projectFileRel(datasetId, row, kind));
}

export function bundlePath(datasetId: string, row: Row, kind: ProjectFileKind): string {
  const relative = projectFileRel(datasetId, row, kind), documents = documentsDir(row);
  return relative.startsWith(documents) ? DATA_DIR + relative.slice(documents.length) : relative;
}

export function declares(row: Row, kind: ProjectFileKind): boolean {
  const entry = spec(kind), place = entry.place;
  if (entry.field) return text(row[entry.field]) !== '';
  if (place.in === 'derived' && place.key) return isRecord(row['derived']) && row['derived'][place.key] === true;
  return false;
}

export function surfaceRegistryFields(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const entry = spec(kind);
    if (entry.field && typeof entry.ships !== 'string') for (const surface of entry.ships) (out[surface] ??= []).push(entry.field);
  }
  return out;
}

export function surfaceDerivedKeys(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const entry = spec(kind), place = entry.place;
    if (place.in === 'derived' && place.key && typeof entry.ships !== 'string') for (const surface of entry.ships) (out[surface] ??= []).push(place.key);
  }
  return out;
}

export function surfaceProjectNames(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const entry = spec(kind), place = entry.place;
    if (place.in === 'project' && !entry.field && typeof entry.ships !== 'string') for (const surface of entry.ships) (out[surface] ??= []).push(place.name);
  }
  return out;
}

export function bundleGlob(kind: ProjectFileKind): string {
  const place = spec(kind).place;
  if (place.in === 'project') return `${projectFolderRel('*')}${place.name}`;
  if (place.in === 'derived') return `${projectFolderRel('*')}${DERIVED_DIR}${place.name}`;
  return `${areaFolderRel(kind)}*${place.suffix}`;
}

export function authoringFieldGlobs(): Record<string, readonly (readonly string[])[]> {
  const out: Record<string, readonly (readonly string[])[]> = {};
  for (const kind of PROJECT_FILE_KINDS) {
    const fields = (spec(kind) as { authoringFields?: readonly (readonly string[])[] }).authoringFields;
    if (fields) out[bundleGlob(kind)] = fields;
  }
  return out;
}

export function shippedAreas(key: DocumentKey): string[] {
  return PROJECT_FILE_KINDS.flatMap(kind => {
    const entry = spec(kind), place = entry.place;
    return place.in === 'area' && place.key === key && (entry.ships === 'always' || entry.ships === 'built') ? [place.area] : [];
  });
}

export function documentPath(rel: string, registry: Row): string {
  const found = /^variants\/([^/]+)\/([^/]+)(\/.*)?$/.exec(rel);
  const datasets = registry['datasets'];
  if (!found || !isRecord(datasets)) return rel;
  const [, areaName = '', name = '', rest = ''] = found;
  const key = name.replace(/\.[^.]*$/, '');
  const own = Object.entries(datasets).map(([datasetId, row]) => ({ datasetId, row, dir: documentsDir(row) })).filter(entry => entry.dir !== DATA_DIR);
  if (own.some(entry => rel.startsWith(entry.dir))) return rel;
  for (const { datasetId, row, dir } of own) {
    const owner = areaName === 'projects' ? isRecord(row) && row['project'] === name : key === datasetId || (isRecord(row) && row['seq'] === key);
    if (owner) return `${dir}${areaName}/${name}${rest}`;
  }
  return rel;
}

export function builderRegistry(registry: Row): Row {
  const datasets = registry['datasets'];
  if (!isRecord(datasets)) return registry;
  const rows: Row = {};
  for (const [datasetId, row] of Object.entries(datasets)) {
    const dir = documentsDir(row);
    rows[datasetId] = dir === DATA_DIR || !isRecord(row) ? row
      : Object.fromEntries(Object.entries(row).map(([field, value]) => [field, typeof value === 'string' && value.startsWith(dir) ? DATA_DIR + value.slice(dir.length) : value]));
  }
  return { ...registry, datasets: rows };
}

export const PROJECTS_ENV = 'BUILDER_PROJECTS';
export const STANDARD_COMPONENTS_ENV = 'BUILDER_STANDARD_COMPONENTS';
export const PROJECT_DOCUMENT = 'project.json';
export const PROJECT_FORMAT = 'builder-project-v1';
export const PROJECT_SETTINGS = ['projectAvailability', 'unlistedSurfaces', 'withheldSurfacePaths', 'phaseSurfaces', 'projectPresentation', 'stageReleases'] as const;
const MODEL = 'model/', GUIDE = 'guide/', ASSETS = 'assets/', PROFILES = 'profiles/';
const DOCUMENT_FIELDS: ReadonlySet<string> = new Set(['format', 'id', 'registry', 'settings']);
const PATH_FIELDS: ReadonlySet<string> = new Set([...REQUIRED_PATH_FIELDS, ...OPTIONAL_PATH_FIELDS]);
const ROW_ORDER = ['project', 'projectLabel', 'label', 'repo', 'repoLicense', 'manifest', 'base', 'seq', 'instanced', 'lib', 'matrix', 'form', 'appearances', 'derivedDir', 'derived', 'description'];

export interface ProjectFolder { folder: string; id: string; row: Row; settings: Row }

export function folderFile(kind: ProjectFileKind): string | null {
  const place = spec(kind).place;
  if (place.in === 'project') return MODEL + place.name;
  if (place.in === 'derived') return MODEL + DERIVED_DIR + place.name;
  return place.guide === null ? null : GUIDE + place.guide;
}

export function projectsRoots(): string[] {
  return (process.env[PROJECTS_ENV] ?? '').split(path.delimiter).filter(Boolean).map(root => path.resolve(root));
}

export function configureProjects(roots: readonly string[]): void {
  process.env[PROJECTS_ENV] = roots.map(root => path.resolve(root)).join(path.delimiter);
}

export function takeProjectsOption(argv: readonly string[]): string[] {
  const roots: string[] = [], rest: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg === '--projects' && at + 1 < argv.length) roots.push(argv[++at] as string);
    else rest.push(arg);
  }
  if (roots.length) configureProjects(roots);
  return rest;
}

function projectDocument(folder: string): ProjectFolder {
  const file = path.join(folder, PROJECT_DOCUMENT);
  const refuse = (why: string): never => { throw new Error(`${file}: ${why}`); };
  const document: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(document) || document['format'] !== PROJECT_FORMAT) return refuse(`format must be ${PROJECT_FORMAT}`);
  const unknown = Object.keys(document).filter(key => !DOCUMENT_FIELDS.has(key));
  if (unknown.length) refuse(`unknown fields: ${unknown.join(', ')}`);
  const { id, registry, settings } = document;
  if (typeof id !== 'string' || !DATASET_ID_RE.test(id)) return refuse('id must be a dataset id');
  if (!isRecord(registry)) return refuse('registry must be an object');
  const named = Object.keys(registry).filter(field => PATH_FIELDS.has(field));
  if (named.length) refuse(`registry names files, which the folder holds: ${named.join(', ')}`);
  if (!isRecord(settings) || Object.keys(settings).some(key => !(PROJECT_SETTINGS as readonly string[]).includes(key))) return refuse(`settings may hold only ${PROJECT_SETTINGS.join(', ')}`);
  return { folder, id, row: registry, settings };
}

export function projectFolders(roots: readonly string[] = projectsRoots()): ProjectFolder[] {
  const found: ProjectFolder[] = [];
  const has = (folder: string): boolean => fs.existsSync(path.join(folder, PROJECT_DOCUMENT));
  for (const root of roots) {
    const folders = has(root) ? [root] : fs.readdirSync(root).sort().map(name => path.join(root, name)).filter(has);
    if (!folders.length) throw new Error(`projects root ${root} holds no ${PROJECT_DOCUMENT}`);
    for (const folder of folders) {
      const project = projectDocument(fs.realpathSync(folder));
      const twin = found.find(other => other.id === project.id);
      if (twin) throw new Error(`two project folders are dataset ${project.id}: ${twin.folder} and ${project.folder}`);
      found.push(project);
    }
  }
  return found;
}

export function readerRow(project: ProjectFolder): Row {
  const paths: Row = newRowPaths(text(project.row['project']) || project.id);
  if (!fs.existsSync(path.join(project.folder, MODEL + PROJECT_BASE_FILES.matrix))) delete paths['matrix'];
  const row: Row = { ...project.row, ...paths };
  if (fs.existsSync(path.join(project.folder, folderFile('form') as string))) row['form'] = projectFileRel(project.id, { seq: project.row['seq'] }, 'form');
  const fields = [...ROW_ORDER.filter(field => Object.hasOwn(row, field)), ...Object.keys(row).filter(field => !ROW_ORDER.includes(field))];
  return Object.fromEntries(fields.map(field => [field, row[field]]));
}

export function projectsRegistry(): Row {
  return { schemaVersion: SCHEMA_VERSION, datasets: Object.fromEntries(projectFolders().map(project => [project.id, readerRow(project)])) };
}

export function settingsWithProjects(base: Row): Row {
  if (!projectsRoots().length) return base;
  const named = projectFolders().map(project => [text(project.row['project']) || project.id, project] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const out: Row = { ...base };
  for (const key of PROJECT_SETTINGS) {
    const entries = named.filter(([, project]) => Object.hasOwn(project.settings, key)).map(([name, project]) => [name, project.settings[key]] as const);
    if (entries.length || Object.hasOwn(base, key)) out[key] = Object.fromEntries(entries);
  }
  return out;
}

export function foldProject(datasetId: string, row: Row, settings: Row): Row {
  const name = text(row['project']) || datasetId;
  const own = PROJECT_SETTINGS.flatMap(key => {
    const map = settings[key];
    return isRecord(map) && Object.hasOwn(map, name) ? [[key, map[name]] as const] : [];
  });
  return { format: PROJECT_FORMAT, id: datasetId, registry: Object.fromEntries(Object.entries(row).filter(([field]) => !PATH_FIELDS.has(field))), settings: Object.fromEntries(own) };
}

function inFolder(project: ProjectFolder, rel: string): string | null {
  const row = readerRow(project), base = text(row['base']);
  if (rel === base.slice(0, -1) || rel.startsWith(base)) return MODEL + rel.slice(base.length);
  for (const kind of PROJECT_FILE_KINDS) {
    const own = folderFile(kind), address = bundlePath(project.id, row, kind);
    if (own?.startsWith(GUIDE) && (rel === address || rel.startsWith(address + '/'))) return own + rel.slice(address.length);
  }
  const library = BUILDER_FILES.library;
  if (rel.startsWith(library)) {
    const rest = rel.slice(library.length), parts = rest.split('/'), asset = parts[0] ?? '';
    return asset && asset !== '.' && asset !== '..' && !parts.includes('..') && fs.existsSync(path.join(project.folder, ASSETS, asset)) ? ASSETS + rest : null;
  }
  return null;
}

export function standardComponentsRoot(): string | null {
  const named = process.env[STANDARD_COMPONENTS_ENV];
  return named ? path.resolve(named) : null;
}

export function profileFiles(root: string): string[] {
  const dirs = [
    ...projectFolders().map(project => path.join(project.folder, PROFILES)),
    ...(standardComponentsRoot() ? [path.join(standardComponentsRoot() as string, PROFILES)] : []),
    builderFile(root, 'profiles'),
  ];
  const byName = new Map<string, string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.endsWith('.profile.json') && !byName.has(name)) byName.set(name, path.join(dir, name));
    }
  }
  return [...byName.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, file]) => file);
}

export function projectSource(rel: string): string | null {
  for (const project of projectFolders()) {
    const own = inFolder(project, rel);
    if (own !== null) return path.join(project.folder, ...own.split('/').filter(Boolean));
  }
  if (rel.startsWith(BUILDER_FILES.profiles)) {
    const name = rel.slice(BUILDER_FILES.profiles.length);
    if (name && !name.includes('/') && !name.includes('\\') && name !== '.' && name !== '..') {
      for (const project of projectFolders()) {
        const own = path.join(project.folder, PROFILES, name);
        if (fs.existsSync(own)) return own;
      }
      const standard = standardComponentsRoot();
      if (standard) {
        const shared = path.join(standard, PROFILES, name);
        if (fs.existsSync(shared)) return shared;
      }
    }
  }
  return null;
}

export function sourceFile(root: string, rel: string): string {
  return path.isAbsolute(rel) ? rel : projectSource(rel) ?? path.join(root, ...rel.split('/').filter(Boolean));
}

export function projectAddress(file: string): string | null {
  for (const project of projectFolders()) {
    const inside = path.relative(project.folder, file).split(path.sep).join('/');
    if (inside === '..' || inside.startsWith('../') || path.isAbsolute(inside)) continue;
    const row = readerRow(project);
    if (`${inside}/` === MODEL || inside.startsWith(MODEL)) return text(row['base']) + inside.slice(MODEL.length);
    if (inside.startsWith(ASSETS)) return BUILDER_FILES.library + inside.slice(ASSETS.length);
    if (inside.startsWith(PROFILES)) return BUILDER_FILES.profiles + inside.slice(PROFILES.length);
    for (const kind of PROJECT_FILE_KINDS) {
      const own = folderFile(kind);
      if (own?.startsWith(GUIDE) && (inside === own || inside.startsWith(own + '/'))) return bundlePath(project.id, row, kind) + inside.slice(own.length);
    }
    throw new Error(`${file} is in project folder ${project.folder}, but no bundle address names it`);
  }
  const standard = standardComponentsRoot();
  if (standard) {
    const base = fs.existsSync(standard) ? fs.realpathSync(standard) : standard;
    const resolved = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
    const inside = path.relative(base, resolved).split(path.sep).join('/');
    if (inside.startsWith(PROFILES) && !inside.includes('..')) return BUILDER_FILES.profiles + inside.slice(PROFILES.length);
  }
  return null;
}

export function projectModelBase(root: string, file: string, project?: string | null): string {
  const resolved = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
  const address = projectAddress(resolved);
  if (address !== null) return address.slice(0, address.lastIndexOf('/') + 1);
  if (project) {
    const own = projectFolderRel(project);
    if (projectSource(own) !== null) return own;
  }
  const dir = path.dirname(resolved), rel = path.relative(path.resolve(root), dir).split(path.sep).join('/');
  if (rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)) return `${rel}/`;
  return dir.split(path.sep).join('/').replace(/\/?$/, '/');
}
