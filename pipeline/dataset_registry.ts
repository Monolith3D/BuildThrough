import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { got } from '../server/checked.ts';
import { OperationError, errorText } from '../server/errors.ts';
import { isInside, readBytes, resolvePath, samePath, slashRelative } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject, jsonEquals } from '../server/json_value.ts';
import { copyObject, deepCopy, dumps, objectKeys, parseBytes, setKey, type JsonObject } from '../server/storage_json.ts';
import { DatasetPathError, LocalRegistryError, isSafeDatasetRel, localDatasetIdsOf, localRegistryFile, mergedRegistryDocument, resolveContainedDatasetPath } from '../server/dataset_documents.ts';
import { builderFile, documentsDir, newRowPaths, projectsRegistry, projectsRoots, spec, type ProjectFileKind } from '../server/project_files.ts';
import { DATASET_ID_RE, DERIVED_FILES as SHARED_DERIVED_FILES, OPTIONAL_PATH_FIELDS, PROJECT_BASE_FILES, REQUIRED_PATH_FIELDS, SCHEMA_VERSION, checkDatasetRow, checkProjectLabels, projectBase, unknownRowFields, validateRegistryPairs } from '../core/dataset-schema.ts';

const DEFAULT_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const registryConfig = { BUILDER_ROOT: DEFAULT_ROOT, REGISTRY_PATH: builderFile(DEFAULT_ROOT, 'registry'), REGISTRY_BACKUP_ROOT: null as string | null };
export const DERIVED_FILES: Readonly<Record<string, string>> = SHARED_DERIVED_FILES;
export { SCHEMA_VERSION };
export { LOCAL_REGISTRY_NAME, datasetDocument, projectFolder } from '../server/dataset_documents.ts';
export { builderRegistry, documentPath } from '../server/project_files.ts';

export class DatasetRegistryError extends OperationError {}
export interface Registry extends JsonObject { datasets: Record<string, JsonObject> }

export class DatasetPaths {
  readonly id: string; readonly row: JsonObject; readonly root: string; readonly manifest: string;
  readonly glb: string; readonly matrix: string | null; readonly form: string | null; readonly appearances: string; readonly derivedDir: string;
  constructor(f: { id: string; row: JsonObject; root: string; manifest: string; glb: string; matrix: string | null; form: string | null; appearances: string; derivedDir: string }) {
    this.id = f.id;
    this.row = f.row;
    this.root = f.root;
    this.manifest = f.manifest;
    this.glb = f.glb;
    this.matrix = f.matrix;
    this.form = f.form;
    this.appearances = f.appearances;
    this.derivedDir = f.derivedDir;
  }
  get derived(): Record<string, boolean> { return normalizeDerived(this.row.derived); }
  derivedFile(artifact: string): string {
    const name = DERIVED_FILES[artifact];
    if (name === undefined) throw new DatasetRegistryError(`${this.id}: unknown derived artifact ${artifact}`);
    return path.join(this.derivedDir, name);
  }
}

export function datasetFile(p: Pick<DatasetPaths, 'root' | 'manifest' | 'glb' | 'appearances' | 'matrix' | 'form' | 'derived' | 'derivedFile'>, kind: ProjectFileKind): string | null {
  const { field, place } = spec(kind);
  const byField: Record<string, string | null> = { manifest: p.manifest, lib: p.glb, appearances: p.appearances, matrix: p.matrix, form: p.form };
  if (field && Object.hasOwn(byField, field)) return byField[field] ?? null;
  if (place.in === 'derived') return place.key && p.derived[place.key] ? p.derivedFile(place.key) : null;
  return place.in === 'project' ? path.join(p.root, place.name) : null;
}

export const jsonBytes = (data: unknown): Buffer => Buffer.from(dumps(data, { indent: 2, ensureAscii: false }) + '\n', 'utf8');

export function safeDatasetId(value: unknown): string {
  const id = filledText(value).trim().toLowerCase();
  if (!DATASET_ID_RE.test(id)) throw new DatasetRegistryError('dataset id must match [a-z0-9][a-z0-9-]*');
  return id;
}

function resolveRel(value: unknown): string | null {
  if (!isFilled(value)) return null;
  try { return resolveContainedDatasetPath(resolvePath(registryConfig.BUILDER_ROOT), String(value)); }
  catch (e) {
    if (e instanceof DatasetPathError) throw new DatasetRegistryError(e.message);
    throw e;
  }
}

export function relToBuilder(target: string): string {
  const root = resolvePath(registryConfig.BUILDER_ROOT);
  const named = path.resolve(target);
  return slashRelative(isInside(named, root) ? named : resolvePath(target), root);
}
export const pathForReport = (target: string): string => {
  try {
    return relToBuilder(target);
  } catch {
    return resolvePath(target).split(path.sep).join('/');
  }
};

export function defaultDatasetRow(datasetId: string, label: string | null = null): JsonObject {
  const id = safeDatasetId(datasetId), rowPaths = newRowPaths(id);
  const display = String(label ?? '').trim() || id.replace(/-/g, ' ').toLowerCase().replace(/(^|[^A-Za-z])([a-z])/g, (_a, b: string, c: string) => b + c.toUpperCase());
  return {
    project: id, projectLabel: display, label: display, manifest: rowPaths.manifest, base: rowPaths.base, seq: id,
    instanced: true, lib: rowPaths.lib, matrix: rowPaths.matrix, appearances: rowPaths.appearances, derivedDir: rowPaths.derivedDir, derived: { bom: true, provenance: true },
  };
}

export function normalizeDerived(raw: unknown): Record<string, boolean> {
  if (!isObject(raw)) throw new DatasetRegistryError('derived must be an object');
  const unknown = objectKeys(raw).filter(k => !(k in DERIVED_FILES)).sort(compareCodePoints);
  if (unknown.length) throw new DatasetRegistryError('unknown derived keys: ' + unknown.join(', '));
  const result: Record<string, boolean> = Object.fromEntries(Object.keys(DERIVED_FILES).map(k => [k, false]));
  for (const k of objectKeys(raw)) {
    const v = raw[k];
    if (typeof v !== 'boolean') throw new DatasetRegistryError(`derived.${k} must be boolean`);
    result[k] = v;
  }
  return result;
}

const schemaRule = (rule: () => void): void => {
  try {
    rule();
  } catch (e) {
    throw new DatasetRegistryError(errorText(e));
  }
};

export function normalizeDatasetRow(datasetId: string, raw: unknown): JsonObject {
  const id = safeDatasetId(datasetId);
  if (!isObject(raw)) throw new DatasetRegistryError(`${id}: dataset row must be an object`);
  const unknown = unknownRowFields(raw).sort(compareCodePoints);
  if (unknown.length) throw new DatasetRegistryError(`${id}: unknown fields: ${unknown.join(', ')}`);
  const result = copyObject(raw as JsonObject);
  const defaults = defaultDatasetRow(id, filledText(result.label) || null);
  for (const key of objectKeys(defaults)) if (!Object.hasOwn(result, key)) setKey(result, key, defaults[key]);
  result.project = safeDatasetId(filledText(result.project) || id);
  for (const field of ['projectLabel', 'label', 'seq']) {
    const v = result[field];
    if (typeof v !== 'string' || !v.trim()) throw new DatasetRegistryError(`${id}: missing ${field}`);
    result[field] = v.trim();
  }
  const resolvedPaths = new Map<string, string>();
  for (const field of REQUIRED_PATH_FIELDS) {
    const v = result[field];
    const resolved = typeof v === 'string' && isSafeDatasetRel(filledText(v)) ? resolveRel(v) : null;
    if (resolved === null) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    resolvedPaths.set(field, resolved);
  }
  let matrix: string | null = null;
  for (const field of OPTIONAL_PATH_FIELDS) {
    const v = Object.hasOwn(result, field) ? result[field] : null;
    if (v !== null && (typeof v !== 'string' || !isSafeDatasetRel(filledText(v)))) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    if (v !== null) {
      const r = resolveRel(v);
      if (field === 'matrix') matrix = r;
    }
  }
  const folder = documentsDir(result);
  const base = projectBase(folder, String(result.project));
  if (filledText(result.base).replace(/\/?$/, '/') !== base) throw new DatasetRegistryError(`${id}: base must be ${base}`);
  const projectRoot = got(resolvedPaths, 'base');
  const meshLibrary = got(resolvedPaths, 'lib');
  if (!isInside(meshLibrary, projectRoot)) throw new DatasetRegistryError(`${id}: mesh library must be project-local under ${base}`);
  if (matrix !== null && !samePath(matrix, path.join(projectRoot, PROJECT_BASE_FILES.matrix))) throw new DatasetRegistryError(`${id}: decision tree must be project-local at ${base}${PROJECT_BASE_FILES.matrix}`);
  result.derived = normalizeDerived(result.derived);
  schemaRule(() => checkDatasetRow(id, result, folder));
  return result;
}

export function validateRegistry(registry: unknown): true {
  if (!isObject(registry)) throw new DatasetRegistryError('registry root must be an object');
  if (!jsonEquals(registry.schemaVersion, SCHEMA_VERSION)) throw new DatasetRegistryError(`dataset registry schemaVersion must be ${SCHEMA_VERSION}`);
  if (!isObject(registry.datasets)) throw new DatasetRegistryError('registry.datasets must be an object');
  const rows: [string, JsonObject][] = [];
  for (const id of objectKeys(registry.datasets)) {
    if (safeDatasetId(id) !== id) throw new DatasetRegistryError(`dataset key is not normalized: ${id}`);
    rows.push([id, normalizeDatasetRow(id, registry.datasets[id])]);
  }
  schemaRule(() => checkProjectLabels(rows));
  if (registry.pairs !== undefined) {
    const projectIds = new Set(rows.map(([id, row]) => filledText(row.project) || id));
    schemaRule(() => { validateRegistryPairs(registry.pairs, projectIds); });
  }
  return true;
}

export const localRegistryPath = (registryPath: string | null = null): string => localRegistryFile(registryPath ?? registryConfig.REGISTRY_PATH);
export const localDatasetIds = (registryPath: string | null = null): string[] => localDatasetIdsOf(registryPath ?? registryConfig.REGISTRY_PATH);
export const readRegistryDocument = (registryPath: string | null = null): JsonObject => {
  try { return mergedRegistryDocument(registryPath ?? registryConfig.REGISTRY_PATH) as JsonObject; }
  catch (e) {
    if (e instanceof LocalRegistryError) throw new DatasetRegistryError(e.message);
    throw e;
  }
};
export const loadTrackedRegistry = (registryPath: string | null = null): Registry => loadRegistrySnapshot(registryPath)[0];
export const loadRegistry = (registryPath: string | null = null): Registry => {
  const r = readRegistryDocument(registryPath);
  validateRegistry(r);
  return r as Registry;
};

export function loadRegistrySnapshot(registryPath: string | null = null): [Registry, Buffer] {
  const raw = projectsRoots().length ? jsonBytes(projectsRegistry()) : readBytes(registryPath ?? registryConfig.REGISTRY_PATH);
  const registry = parseBytes(raw);
  validateRegistry(registry);
  return [registry as Registry, raw];
}

export const registryRev = (registryPath: string | null = null): string => {
  const target = registryPath ?? registryConfig.REGISTRY_PATH;
  return fs.existsSync(target) ? crypto.createHash('sha256').update(readBytes(target)).digest('hex') : '';
};

export function registryWithDataset(registry: Registry, datasetId: string, row: unknown, update = false): Registry {
  validateRegistry(registry);
  const id = safeDatasetId(datasetId);
  if (Object.hasOwn(registry.datasets, id) && !update) throw new DatasetRegistryError(`dataset already exists: ${id}`);
  const candidate = deepCopy(registry);
  setKey(candidate.datasets, id, normalizeDatasetRow(id, row));
  validateRegistry(candidate);
  return candidate;
}

export const datasetIds = (registry: Registry | null = null): string[] => objectKeys((registry ?? loadRegistry()).datasets);

export function resolveDatasetId(value: string, registry: Registry | null = null): string {
  const current = registry ?? loadRegistry(), id = safeDatasetId(value);
  if (!Object.hasOwn(current.datasets, id)) throw new DatasetRegistryError(`unknown dataset: ${id}`);
  return id;
}

export function paths(dataset: string, registry: Registry | null = null): DatasetPaths {
  const current = registry ?? loadRegistry();
  const id = resolveDatasetId(dataset, current);
  const row = normalizeDatasetRow(id, current.datasets[id]);
  const req = (field: string): string => {
    const v = resolveRel(row[field]);
    if (v === null) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    return v;
  };
  return new DatasetPaths({ id, row, root: req('base'), manifest: req('manifest'), glb: req('lib'), matrix: resolveRel(row.matrix), form: resolveRel(row.form), appearances: req('appearances'), derivedDir: req('derivedDir') });
}
