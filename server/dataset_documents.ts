import fs from 'node:fs';
import path from 'node:path';
import {
  BUILDER_FILES, PRIVATE_DIR, builderFile, declares, projectAddress, projectFileRel, projectFolderRel, projectSource, projectsRegistry, projectsRoots, sourceFile,
} from './project_files.ts';
import type { ProjectFileKind } from './project_files.ts';

export const LOCAL_REGISTRY_NAME = path.posix.basename(BUILDER_FILES.localRegistry);
export const LOCAL_REGISTRY_ENV = 'MONOLITH_STUDIO_LOCAL_REGISTRY';

export class LocalRegistryError extends Error {}
export class DatasetPathError extends Error {}

const WINDOWS = process.platform === 'win32';

type Row = Record<string, unknown>;
const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

const OWN_REGISTRY = builderFile(path.resolve(import.meta.dirname, '..'), 'registry');

export function localRegistryFile(registryPath: string): string {
  const named = process.env[LOCAL_REGISTRY_ENV];
  return named && path.resolve(registryPath) === OWN_REGISTRY ? named : path.join(path.dirname(registryPath), LOCAL_REGISTRY_NAME);
}

function readDatasets(file: string): { document: unknown; datasets: unknown } {
  const document: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { document, datasets: isRecord(document) ? document['datasets'] : undefined };
}

export function localDatasetIdsOf(registryPath: string): string[] {
  const local = localRegistryFile(registryPath);
  if (projectsRoots().length || !fs.existsSync(local)) return [];
  const { datasets } = readDatasets(local), tracked = readDatasets(registryPath).datasets;
  return isRecord(datasets) ? Object.keys(datasets).filter(id => !(isRecord(tracked) && Object.prototype.hasOwnProperty.call(tracked, id))) : [];
}

const toldSkipped = new Set<string>();

export const localShare: { datasets: ReadonlySet<string> | null } = { datasets: null };

export function mergedRegistryDocument(registryPath: string): Row {
  if (projectsRoots().length) return projectsRegistry();
  const { document, datasets } = readDatasets(registryPath);
  const local = localRegistryFile(registryPath);
  if (!isRecord(document) || !fs.existsSync(local)) return document as Row;
  const added = readDatasets(local);
  if (!isRecord(added.document) || added.document['schemaVersion'] !== document['schemaVersion'] || !isRecord(added.datasets)) {
    throw new LocalRegistryError(`${LOCAL_REGISTRY_NAME}: must be a schemaVersion ${String(document['schemaVersion'])} registry`);
  }
  if (!isRecord(datasets)) return document;
  const merged: Row = { ...datasets };
  for (const [datasetId, row] of Object.entries(added.datasets)) {
    if (localShare.datasets !== null && !localShare.datasets.has(datasetId)) continue;
    if (Object.prototype.hasOwnProperty.call(datasets, datasetId)) {
      const told = `${local}|${datasetId}`;
      if (!toldSkipped.has(told)) { toldSkipped.add(told); process.stderr.write(`${LOCAL_REGISTRY_NAME}: skipped ${datasetId}, which the tracked registry already lists (its tracked row is used: remove it from ${local})\n`); }
      continue;
    }
    merged[datasetId] = row;
  }
  return { ...document, datasets: merged };
}

export function registryDocument(root: string, options: { includeLocal?: boolean } = {}): Row {
  if (projectsRoots().length) return projectsRegistry();
  const file = builderFile(root, 'registry');
  const document = options.includeLocal === false ? readDatasets(file).document : mergedRegistryDocument(file);
  return isRecord(document) ? document : {};
}

export function datasetRows(root: string, options: { includeLocal?: boolean } = {}): Record<string, Row> {
  if (!projectsRoots().length && !fs.existsSync(builderFile(root, 'registry'))) return {};
  const datasets = registryDocument(root, options)['datasets'];
  if (!isRecord(datasets)) return {};
  return Object.fromEntries(Object.entries(datasets).filter((entry): entry is [string, Row] => isRecord(entry[1])));
}

export function datasetRow(root: string, dataset: string, options: { includeLocal?: boolean } = {}): Row | null {
  const rows = datasetRows(root, options);
  return Object.prototype.hasOwnProperty.call(rows, dataset) ? rows[dataset] ?? null : null;
}

export function requireDatasetRow(root: string, dataset: string, options: { includeLocal?: boolean } = {}): Row {
  const rows = datasetRows(root, options);
  const row = Object.prototype.hasOwnProperty.call(rows, dataset) ? rows[dataset] : undefined;
  if (!row) throw new Error(`dataset ${dataset} is not in ${BUILDER_FILES.registry} (known: ${Object.keys(rows).join(', ')})`);
  return row;
}

function isAbsolutePath(value: string): boolean {
  return WINDOWS ? /^[A-Za-z]:[\\/]/.test(value) || /^[\\/]{2}[^\\/]/.test(value) : value.startsWith('/');
}

export function isSafeDatasetRel(value: string): boolean {
  if (!value) return false;
  const parts = value.split(WINDOWS ? /[\\/]/ : /\//);
  return !isAbsolutePath(value) && !parts.includes('..');
}

function realPathOrNearest(value: string): string {
  const absolute = path.resolve(value);
  const tail: string[] = [];
  let head = absolute;
  for (;;) {
    try {
      const real = fs.realpathSync.native(head);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return absolute;
      tail.push(path.basename(head));
      head = parent;
    }
  }
}

function insideRoot(child: string, parent: string, strict = false): boolean {
  const c = WINDOWS ? path.resolve(child).toLowerCase() : path.resolve(child);
  const p = WINDOWS ? path.resolve(parent).toLowerCase() : path.resolve(parent);
  if (c === p) return !strict;
  const withSep = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(withSep);
}

export function resolveContainedDatasetPath(root: string, rel: string, options: { strict?: boolean } = {}): string {
  if (!isSafeDatasetRel(rel)) throw new DatasetPathError(`unsafe registry path: ${rel}`);
  const own = projectSource(rel.replace(/\\/g, '/'));
  if (own !== null) {
    if (projectAddress(realPathOrNearest(own)) === null) throw new DatasetPathError(`registry path leaves its project folder: ${rel}`);
    return own;
  }
  const resolvedRoot = path.resolve(root);
  const realRoot = realPathOrNearest(resolvedRoot);
  const named = path.resolve(resolvedRoot, rel);
  const realNamed = realPathOrNearest(named);
  const privateRoot = path.join(resolvedRoot, PRIVATE_DIR);
  const inRoot = insideRoot(named, resolvedRoot, options.strict);
  const inPrivate = insideRoot(named, privateRoot, options.strict) && insideRoot(realNamed, realPathOrNearest(privateRoot), options.strict);
  if (!inRoot || (!insideRoot(realNamed, realRoot, options.strict) && !inPrivate)) {
    throw new DatasetPathError(`registry path escapes Builder root: ${rel}`);
  }
  return named;
}

export function safeDatasetFile(root: string, dataset: string, kind: ProjectFileKind, options: { declaredOnly?: boolean } = {}): string | null {
  if (!dataset) return null;
  try {
    const row = datasetRow(root, dataset);
    if (!row || (options.declaredOnly && !declares(row, kind))) return null;
    const rel = projectFileRel(dataset, row, kind);
    if (rel.includes('\\') && rel.split(/[\\/]/).includes('..')) return null;
    const target = resolveContainedDatasetPath(root, rel, { strict: true });
    return fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

export function projectFolder(root: string, project: string): string {
  const rows = Object.entries(datasetRows(root));
  const found = rows.find(([, row]) => row['project'] === project) ?? rows.find(([datasetId]) => datasetId === project);
  const base = text(found?.[1]['base']);
  return sourceFile(root, base || projectFolderRel(project));
}

export function datasetDocument(root: string, dataset: string, kind: ProjectFileKind): string {
  const row = datasetRow(root, dataset);
  return sourceFile(root, projectFileRel(dataset, row ?? {}, kind));
}

export const LOCAL_SETTINGS_NAME = path.posix.basename(BUILDER_FILES.localSettings);

export function mergeLocalBuilderSettings(tracked: Row, local: Row, only: ReadonlySet<string> | null = null): Row {
  const out: Row = { ...tracked };
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'withheldSurfacePaths', 'projectPresentation']) {
    const add = local[key];
    if (!isRecord(add)) continue;
    const have = isRecord(tracked[key]) ? tracked[key] : {};
    const merged: Row = { ...have };
    for (const [project, entry] of Object.entries(add)) if (!Object.prototype.hasOwnProperty.call(have, project) && (only === null || only.has(project))) merged[project] = entry;
    out[key] = merged;
  }
  return out;
}
