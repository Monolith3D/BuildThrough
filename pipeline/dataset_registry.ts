import path from 'node:path';
import { OperationError, errorText } from '../server/errors.ts';
import { isInside, resolvePath, slashRelative } from '../server/files.ts';
import { compareCodePoints, filledText, isFilled, isObject } from '../server/json_value.ts';
import { objectKeys, type JsonObject } from '../server/storage_json.ts';
import { DatasetPathError, resolveContainedDatasetPath } from '../server/dataset_documents.ts';
import { projectsRegistry, spec, type ProjectFileKind } from '../server/project_files.ts';
import { DATASET_ID_RE, DERIVED_FILES as SHARED_DERIVED_FILES, validateDatasetRegistry } from '../core/dataset-schema.ts';

const DEFAULT_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const registryConfig = { BUILDER_ROOT: DEFAULT_ROOT };
export const DERIVED_FILES: Readonly<Record<string, string>> = SHARED_DERIVED_FILES;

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

export const defaultRegistry = (id: string, label: string | null = null): JsonObject => ({
  label: label?.trim() || id.replace(/-/g, ' ').replace(/(^|[^A-Za-z])([a-z])/g, (_a, b: string, c: string) => b + c.toUpperCase()), derived: { bom: true, provenance: true },
});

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

export function validateRegistry(registry: unknown): true {
  try { return validateDatasetRegistry(registry); }
  catch (e) { throw new DatasetRegistryError(errorText(e)); }
}
export const loadRegistry = (): Registry => projectsRegistry() as unknown as Registry;

export const datasetIds = (registry: Registry | null = null): string[] => objectKeys((registry ?? loadRegistry()).datasets);

export function resolveDatasetId(value: string, registry: Registry | null = null): string {
  const current = registry ?? loadRegistry(), id = safeDatasetId(value);
  if (!Object.hasOwn(current.datasets, id)) throw new DatasetRegistryError(`unknown dataset: ${id}`);
  return id;
}

export function paths(dataset: string, registry: Registry | null = null): DatasetPaths {
  const current = registry ?? loadRegistry();
  const id = resolveDatasetId(dataset, current);
  const row = current.datasets[id] as JsonObject;
  const req = (field: string): string => {
    const v = resolveRel(row[field]);
    if (v === null) throw new DatasetRegistryError(`${id}: invalid path field ${field}`);
    return v;
  };
  return new DatasetPaths({ id, row, root: req('base'), manifest: req('manifest'), glb: req('lib'), matrix: resolveRel(row.matrix), form: resolveRel(row.form), appearances: req('appearances'), derivedDir: req('derivedDir') });
}
