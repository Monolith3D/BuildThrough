import { DERIVED_FILES, GENERATORS, OPTIONAL_PATH_FIELDS, PRINTER_ROLES, PROJECT_BASE_FILES, REQUIRED_PATH_FIELDS, SCHEMA_VERSION, SITE_REGISTRY, DATASET_ID_RE, checkDatasetRow, checkProjectLabels, unknownRowFields, validateRegistryPairs } from './dataset-schema.js';
import { fetchData } from './data-transport.js';
import type { DerivedKey, ProjectLink, RegistryPairSummary } from './dataset-schema.js';
import { asRecord } from './doc-check.js';

const DOCUMENTS_DIR = 'variants/';
type DatasetGenerator = typeof GENERATORS[number];
interface DatasetCompose { provides?: string[]; mounts?: string[] }

interface DatasetRegistryRow extends ProjectLink {
  projectLabel: string;
  label: string;
  manifest: string;
  base: string;
  seq: string;
  lib: string;
  appearances: string;
  derivedDir: string;
  matrix?: string;
  form?: string;
  instanced: true;
  derived: Record<DerivedKey, boolean>;
  repo?: string;
  kitRepository?: string;
  stepAdapter?: string;
  recipeVersion?: string;
  description?: string;
  repoLicense?: string;
  generated?: DatasetGenerator;
  libParts?: string[];
  modelChunks?: Record<string, string[]>;
  sceneLibraries?: string[];
  partNames?: boolean;
  standalone?: boolean;
  compose?: DatasetCompose;
  printer?: DatasetPrinter;
}
interface DatasetPrinter {
  id: string;
  label: string;
  role: typeof PRINTER_ROLES[number];
  source?: string
}
export function sourceProjectOf(row: Pick<DatasetRegistryRow, 'project' | 'printer'> | null | undefined): string {
  return String(row?.printer?.source || row?.project || '');
}
interface DatasetRegistryDocument { schemaVersion: 3; datasets: Record<string, DatasetRegistryRow>; pairs?: Record<string, RegistryPairSummary> }
export type DatasetRow = DatasetRegistryRow & {
  id: string; materialBindings: string; faceGroups: string; smartObjects: string; empty?: boolean;
  derivedPaths: Partial<Record<DerivedKey, string>> & { preflight?: string; buildPaths?: string; configsFull?: string };
};

function safeRelativePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.split('/').includes('..');
}

function joinPath(base: unknown, name: unknown) {
  return String(base || '').replace(/\/?$/, '/') + String(name || '').replace(/^\/+/, '');
}

export function validateDatasetRegistry(registry: unknown): registry is DatasetRegistryDocument {
  const root = asRecord(registry);
  if (!root) throw new Error('dataset registry root must be an object');
  if (root.schemaVersion !== SCHEMA_VERSION) throw new Error(`dataset registry schemaVersion must be ${SCHEMA_VERSION}`);
  const datasets = asRecord(root.datasets);
  if (!datasets) throw new Error('dataset registry datasets must be an object');
  const rows: [string, Record<string, unknown>][] = [];
  for (const [id, row] of Object.entries(datasets)) {
    if (!DATASET_ID_RE.test(id)) throw new Error(`invalid dataset id: ${id}`);
    const record = asRecord(row);
    if (!record) throw new Error(`${id}: dataset row must be an object`);
    const unknown = unknownRowFields(record);
    if (unknown.length) throw new Error(`${id}: unknown fields: ${unknown.join(', ')}`);
    [...REQUIRED_PATH_FIELDS, 'seq'].forEach(field => {
      if (!safeRelativePath(record[field])) throw new Error(`${id}: invalid path field ${field}`);
    });
    OPTIONAL_PATH_FIELDS.forEach(field => {
      if (record[field] !== undefined && !safeRelativePath(record[field])) throw new Error(`${id}: invalid path field ${field}`);
    });
    checkDatasetRow(id, record, DOCUMENTS_DIR);
    rows.push([id, record]);
  }
  checkProjectLabels(rows);
  if (root.pairs !== undefined) {
    const projects = new Set(rows.map(([id, r]) => String(r.project || id)));
    validateRegistryPairs(root.pairs, projects);
  }
  return true;
}

export function buildDatasets(registry: unknown): Record<string, DatasetRow> {
  if (!validateDatasetRegistry(registry)) throw new Error('dataset registry is invalid');
  const datasets: Record<string, DatasetRow> = {};
  for (const [id, row] of Object.entries(registry.datasets)) {
    const copy: DatasetRow = { ...row, id, derived: { ...row.derived }, derivedPaths: {}, materialBindings: '', faceGroups: '', smartObjects: '' };
    if (row.compose) copy.compose = {
      ...(row.compose.provides ? { provides: [...row.compose.provides] } : {}),
      ...(row.compose.mounts ? { mounts: [...row.compose.mounts] } : {})
    };
    copy.matrix = copy.matrix || joinPath(copy.base, PROJECT_BASE_FILES.matrix);
    copy.materialBindings = joinPath(copy.base, PROJECT_BASE_FILES.materialBindings);
    copy.faceGroups = joinPath(copy.base, PROJECT_BASE_FILES.faceGroups);
    copy.smartObjects = joinPath(copy.base, PROJECT_BASE_FILES.smartObjects);
    (Object.entries(DERIVED_FILES) as [DerivedKey, string][]).forEach(([key, file]) => {
      if (copy.derived[key]) copy.derivedPaths[key] = joinPath(copy.derivedDir, file);
    });
    datasets[id] = copy;
  }
  return datasets;
}

export function buildDatasetPairs(registry: unknown): Record<string, RegistryPairSummary> {
  if (!validateDatasetRegistry(registry)) throw new Error('dataset registry is invalid');
  return registry.pairs ? { ...registry.pairs } : {};
}

const inNode = (): boolean => !!(globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;

const NODE_REGISTRY = './datasets.registry.json';

async function readRegistry(): Promise<unknown> {
  if (inNode()) return (await import(NODE_REGISTRY, { with: { type: 'json' } }) as { default: unknown }).default;
  const response = await fetchData(SITE_REGISTRY);
  if (!response.ok) throw new Error(`The project list could not be loaded (HTTP ${response.status}). Reload the page.`);
  return response.json();
}

const REGISTRY_SNAPSHOT = await readRegistry();
export const DATASETS = buildDatasets(REGISTRY_SNAPSHOT);
export const DATASET_PAIRS = buildDatasetPairs(REGISTRY_SNAPSHOT);
