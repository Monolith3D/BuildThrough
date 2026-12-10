import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OperationError } from '../server/errors.ts';
import { isInside, readBytes, resolvePath, samePath, slashRelative } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject, jsonEquals } from '../server/json_value.ts';
import { copyObject, deepCopy, dumps, objectKeys, parseBytes, setKey } from '../server/storage_json.ts';
import type { JsonObject } from '../server/storage_json.ts';
import { DatasetPathError, LocalRegistryError, isSafeDatasetRel, localDatasetIdsOf, localRegistryFile, mergedRegistryDocument, resolveContainedDatasetPath } from '../server/dataset_documents.ts';
import { builderFile, documentsDir, newRowPaths, projectsRegistry, projectsRoots, spec } from '../server/project_files.ts';
import type { ProjectFileKind } from '../server/project_files.ts';
import {
  DATASET_ID_RE, DERIVED_FILES as SHARED_DERIVED_FILES, OPTIONAL_PATH_FIELDS, PROJECT_BASE_FILES, REQUIRED_PATH_FIELDS, SCHEMA_VERSION, checkDatasetRow, checkProjectLabels,
  projectBase, unknownRowFields,
} from '../core/dataset-schema.ts';

export const registryConfig = {
  BUILDER_ROOT: resolvePath(path.join(import.meta.dirname, '..')),
  REGISTRY_PATH: builderFile(resolvePath(path.join(import.meta.dirname, '..')), 'registry'),
  REGISTRY_BACKUP_ROOT: null as string | null,
};

export const DERIVED_FILES: Readonly<Record<string, string>> = SHARED_DERIVED_FILES;
export { SCHEMA_VERSION };

export class DatasetRegistryError extends OperationError {}

export class DatasetPaths {
  readonly id: string;
  readonly row: JsonObject;
  readonly root: string;
  readonly manifest: string;
  readonly glb: string;
  readonly matrix: string | null;
  readonly form: string | null;
  readonly appearances: string;
  readonly derivedDir: string;

  constructor(fields: { id: string; row: JsonObject; root: string; manifest: string; glb: string; matrix: string | null; form: string | null; appearances: string; derivedDir: string }) {
    this.id = fields.id;
    this.row = fields.row;
    this.root = fields.root;
    this.manifest = fields.manifest;
    this.glb = fields.glb;
    this.matrix = fields.matrix;
    this.form = fields.form;
    this.appearances = fields.appearances;
    this.derivedDir = fields.derivedDir;
  }

  get derived(): Record<string, boolean> {
    return normalizeDerived(this.row.derived);
  }

  derivedFile(artifact: string): string {
    const name = DERIVED_FILES[artifact];
    if (name === undefined) throw new DatasetRegistryError(`${this.id}: unknown derived artifact ${artifact}`);
    return path.join(this.derivedDir, name);
  }
}

export function datasetFile(paths: Pick<DatasetPaths, 'root' | 'manifest' | 'glb' | 'appearances' | 'matrix' | 'form' | 'derived' | 'derivedFile'>, kind: ProjectFileKind): string | null {
  const entry = spec(kind), place = entry.place;
  switch (entry.field) {
    case 'manifest': return paths.manifest;
    case 'lib': return paths.glb;
    case 'appearances': return paths.appearances;
    case 'matrix': return paths.matrix;
    case 'form': return paths.form;
    default: break;
  }
  if (place.in === 'derived') return place.key && paths.derived[place.key] ? paths.derivedFile(place.key) : null;
  return place.in === 'project' ? path.join(paths.root, place.name) : null;
}

export function jsonBytes(data: unknown): Buffer {
  return Buffer.from(dumps(data, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
}

export function safeDatasetId(value: unknown): string {
  const datasetId = filledText(value).trim().toLowerCase();
  if (!DATASET_ID_RE.test(datasetId)) throw new DatasetRegistryError('dataset id must match [a-z0-9][a-z0-9-]*');
  return datasetId;
}

function isSafeRel(value: unknown): boolean {
  return isSafeDatasetRel(filledText(value));
}

function resolveRel(value: unknown): string | null {
  if (!isFilled(value)) return null;
  try {
    return resolveContainedDatasetPath(resolvePath(registryConfig.BUILDER_ROOT), String(value));
  } catch (error) {
    if (error instanceof DatasetPathError) throw new DatasetRegistryError(error.message);
    throw error;
  }
}

export function relToBuilder(target: string): string {
  const root = resolvePath(registryConfig.BUILDER_ROOT), named = path.resolve(target);
  return slashRelative(isInside(named, root) ? named : resolvePath(target), root);
}

export function pathForReport(target: string): string {
  try {
    return relToBuilder(target);
  } catch {
    return resolvePath(target).split(path.sep).join('/');
  }
}

function title(text: string): string {
  return text.toLowerCase().replace(/(^|[^A-Za-z])([a-z])/g, (_all, before: string, letter: string) => before + letter.toUpperCase());
}

export function defaultDatasetRow(datasetId: string, label: string | null = null): JsonObject {
  const id = safeDatasetId(datasetId);
  const paths = newRowPaths(id);
  const display = String(label ?? '').trim() || title(id.replace(/-/g, ' '));
  return {
    project: id,
    projectLabel: display,
    label: display,
    manifest: paths.manifest,
    base: paths.base,
    seq: id,
    instanced: true,
    lib: paths.lib,
    matrix: paths.matrix,
    appearances: paths.appearances,
    derivedDir: paths.derivedDir,
    derived: { bom: true, provenance: true },
  };
}

export function normalizeDerived(raw: unknown): Record<string, boolean> {
  if (!isObject(raw)) throw new DatasetRegistryError('derived must be an object');
  const unknown = objectKeys(raw).filter(key => !(key in DERIVED_FILES)).sort(compareCodePoints);
  if (unknown.length) throw new DatasetRegistryError('unknown derived keys: ' + unknown.join(', '));
  const result: Record<string, boolean> = {};
  for (const key of Object.keys(DERIVED_FILES)) result[key] = false;
  for (const key of objectKeys(raw)) {
    const value = raw[key];
    if (typeof value !== 'boolean') throw new DatasetRegistryError(`derived.${key} must be boolean`);
    result[key] = value;
  }
  return result;
}

function schemaRule(rule: () => void): void {
  try {
    rule();
  } catch (error) {
    throw new DatasetRegistryError(error instanceof Error ? error.message : String(error));
  }
}

export function normalizeDatasetRow(datasetId: string, raw: unknown): JsonObject {
  const id = safeDatasetId(datasetId);
  if (!isObject(raw)) throw new DatasetRegistryError(`${id}: dataset row must be an object`);
  const unknown = unknownRowFields(raw).sort(compareCodePoints);
  if (unknown.length) throw new DatasetRegistryError(`${id}: unknown fields: ${unknown.join(', ')}`);
  const result = copyObject(raw as JsonObject);
  const label = filledText(result.label);
  const defaults = defaultDatasetRow(id, label || null);
  for (const key of objectKeys(defaults)) if (!Object.prototype.hasOwnProperty.call(result, key)) setKey(result, key, defaults[key]);
  result.project = safeDatasetId(filledText(result.project) || id);
  for (const field of ['projectLabel', 'label', 'seq']) {
    const value = result[field];
    if (typeof value !== 'string' || !value.trim()) throw new DatasetRegistryError(`${id}: missing ${field}`);
    result[field] = value.trim();
  }
  const resolvedPaths = new Map<string, string>();
  for (const field of REQUIRED_PATH_FIELDS) {
    const value = result[field];
    if (typeof value !== 'string' || !isSafeRel(value)) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    const resolved = resolveRel(value);
    if (resolved === null) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    resolvedPaths.set(field, resolved);
  }
  let matrix: string | null = null;
  for (const field of OPTIONAL_PATH_FIELDS) {
    const value = Object.hasOwn(result, field) ? result[field] : null;
    if (value !== null && (typeof value !== 'string' || !isSafeRel(value))) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    if (value !== null) {
      const resolved = resolveRel(value);
      if (field === 'matrix') matrix = resolved;
    }
  }
  const folder = documentsDir(result);
  const base = projectBase(folder, String(result.project));
  if (filledText(result.base).replace(/\/?$/, '/') !== base) throw new DatasetRegistryError(`${id}: base must be ${base}`);
  const projectRoot = resolvedPaths.get('base') as string;
  const meshLibrary = resolvedPaths.get('lib') as string;
  if (!isInside(meshLibrary, projectRoot)) {
    throw new DatasetRegistryError(`${id}: mesh library must be project-local under ${base}`);
  }
  const expectedMatrix = path.join(projectRoot, PROJECT_BASE_FILES.matrix);
  if (matrix !== null && !samePath(matrix, expectedMatrix)) {
    throw new DatasetRegistryError(`${id}: decision tree must be project-local at ${base}${PROJECT_BASE_FILES.matrix}`);
  }
  result.derived = normalizeDerived(result.derived);
  schemaRule(() => { checkDatasetRow(id, result, folder); });
  return result;
}

export function validateRegistry(registry: unknown): true {
  if (!isObject(registry)) throw new DatasetRegistryError('registry root must be an object');
  if (!jsonEquals(registry.schemaVersion, SCHEMA_VERSION)) throw new DatasetRegistryError(`dataset registry schemaVersion must be ${SCHEMA_VERSION}`);
  const datasets = registry.datasets;
  if (!isObject(datasets)) throw new DatasetRegistryError('registry.datasets must be an object');
  const rows: [string, JsonObject][] = [];
  for (const datasetId of objectKeys(datasets)) {
    const normalizedId = safeDatasetId(datasetId);
    if (normalizedId !== datasetId) throw new DatasetRegistryError(`dataset key is not normalized: ${datasetId}`);
    rows.push([datasetId, normalizeDatasetRow(datasetId, datasets[datasetId])]);
  }
  schemaRule(() => { checkProjectLabels(rows); });
  return true;
}

export interface Registry extends JsonObject {
  datasets: Record<string, JsonObject>;
}

export { LOCAL_REGISTRY_NAME, datasetDocument, projectFolder } from '../server/dataset_documents.ts';
export { builderRegistry, documentPath } from '../server/project_files.ts';

export function localRegistryPath(registryPath: string | null = null): string {
  return localRegistryFile(registryPath ?? registryConfig.REGISTRY_PATH);
}

export function localDatasetIds(registryPath: string | null = null): string[] {
  return localDatasetIdsOf(registryPath ?? registryConfig.REGISTRY_PATH);
}

export function readRegistryDocument(registryPath: string | null = null): JsonObject {
  try {
    return mergedRegistryDocument(registryPath ?? registryConfig.REGISTRY_PATH) as JsonObject;
  } catch (error) {
    if (error instanceof LocalRegistryError) throw new DatasetRegistryError(error.message);
    throw error;
  }
}

export function loadTrackedRegistry(registryPath: string | null = null): Registry {
  return loadRegistrySnapshot(registryPath)[0];
}

export function loadRegistry(registryPath: string | null = null): Registry {
  const registry = readRegistryDocument(registryPath);
  validateRegistry(registry);
  return registry as Registry;
}

export function loadRegistrySnapshot(registryPath: string | null = null): [Registry, Buffer] {
  const raw = projectsRoots().length ? jsonBytes(projectsRegistry()) : readBytes(registryPath ?? registryConfig.REGISTRY_PATH);
  const registry = parseBytes(raw);
  validateRegistry(registry);
  return [registry as Registry, raw];
}

export function registryRev(registryPath: string | null = null): string {
  const target = registryPath ?? registryConfig.REGISTRY_PATH;
  return fs.existsSync(target) ? crypto.createHash('sha256').update(readBytes(target)).digest('hex') : '';
}

export function registryWithDataset(registry: Registry, datasetId: string, row: unknown, update = false): Registry {
  validateRegistry(registry);
  const id = safeDatasetId(datasetId);
  if (Object.prototype.hasOwnProperty.call(registry.datasets, id) && !update) throw new DatasetRegistryError(`dataset already exists: ${id}`);
  const candidate = deepCopy(registry);
  setKey(candidate.datasets, id, normalizeDatasetRow(id, row));
  validateRegistry(candidate);
  return candidate;
}

export function datasetIds(registry: Registry | null = null): string[] {
  return objectKeys((registry ?? loadRegistry()).datasets);
}

export function resolveDatasetId(value: string, registry: Registry | null = null): string {
  const current = registry ?? loadRegistry();
  const id = safeDatasetId(value);
  if (!Object.prototype.hasOwnProperty.call(current.datasets, id)) throw new DatasetRegistryError(`unknown dataset: ${id}`);
  return id;
}

export function paths(dataset: string, registry: Registry | null = null): DatasetPaths {
  const current = registry ?? loadRegistry();
  const id = resolveDatasetId(dataset, current);
  const row = normalizeDatasetRow(id, current.datasets[id]);
  const req = (field: string): string => {
    const value = resolveRel(row[field]);
    if (value === null) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    return value;
  };
  return new DatasetPaths({
    id, row, root: req('base'), manifest: req('manifest'), glb: req('lib'),
    matrix: resolveRel(row.matrix), form: resolveRel(row.form),
    appearances: req('appearances'), derivedDir: req('derivedDir'),
  });
}
