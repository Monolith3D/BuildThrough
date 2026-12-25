import { DERIVED_FILES, PROJECT_BASE_FILES, SCHEMA_VERSION, SITE_REGISTRY, validateDatasetRegistry } from './dataset-schema.js';
import { fetchData } from './data-transport.js';
import type { DerivedKey } from './dataset-schema.js';

interface DatasetRegistryRow {
  label: string;
  slug?: string;
  previousSlugs?: string[];
  manifest: string;
  base: string;
  lib: string;
  appearances: string;
  derivedDir: string;
  matrix?: string;
  form?: string;
  derived: Record<DerivedKey, boolean>;
  repo?: string;
  kitRepository?: string;
  stepAdapter?: string;
  sizes?: string;
  recipeVersion?: string;
  description?: string;
  repoLicense?: string;
  generated?: string;
  libParts?: string[];
  modelChunks?: Record<string, string[]>;
  sceneLibraries?: string[];
  partNames?: boolean;
}
export type DatasetRow = DatasetRegistryRow & {
  id: string; materialBindings: string; faceGroups: string; smartObjects: string; partDetails: string; empty?: boolean;
  derivedPaths: Partial<Record<DerivedKey, string>>;
};

function joinPath(base: unknown, name: unknown) {
  return String(base || '').replace(/\/?$/, '/') + String(name || '').replace(/^\/+/, '');
}

export function buildDatasets(registry: unknown): Record<string, DatasetRow> {
  validateDatasetRegistry(registry);
  const datasets: Record<string, DatasetRow> = {};
  for (const [id, row] of Object.entries((registry as { datasets: Record<string, DatasetRegistryRow> }).datasets)) {
    const copy: DatasetRow = { ...row, id, derived: { ...row.derived }, derivedPaths: {}, materialBindings: '', faceGroups: '', smartObjects: '', partDetails: '' };
    copy.matrix = copy.matrix || joinPath(copy.base, PROJECT_BASE_FILES.matrix);
    copy.materialBindings = joinPath(copy.base, PROJECT_BASE_FILES.materialBindings);
    copy.faceGroups = joinPath(copy.base, PROJECT_BASE_FILES.faceGroups);
    copy.smartObjects = joinPath(copy.base, PROJECT_BASE_FILES.smartObjects);
    copy.partDetails = joinPath(copy.base, PROJECT_BASE_FILES.partDetails);
    (Object.entries(DERIVED_FILES) as [DerivedKey, string][]).forEach(([key, file]) => {
      if (copy.derived[key]) copy.derivedPaths[key] = joinPath(copy.derivedDir, file);
    });
    datasets[id] = copy;
  }
  return datasets;
}

const inNode = (): boolean => !!(globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;

async function readRegistry(): Promise<unknown> {
  if (inNode()) return { schemaVersion: SCHEMA_VERSION, datasets: {} };
  const response = await fetchData(SITE_REGISTRY);
  if (!response.ok) throw new Error(`The project list could not be loaded (HTTP ${response.status}). Reload the page.`);
  return response.json();
}

export const DATASETS = buildDatasets(await readRegistry());

export const projectLabels = (): Record<string, string> => Object.fromEntries(Object.entries(DATASETS).map(([id, { label }]) => [id, label]));
export const labelOf = (project: string): string => DATASETS[project]?.label ?? '';
export const emptyDataset = (): DatasetRow => ({
  id: '', label: 'No projects', manifest: '', base: '', lib: '', appearances: '',
  materialBindings: '', faceGroups: '', smartObjects: '', partDetails: '', derivedDir: '', empty: true, derived: { bom: false, provenance: false }, derivedPaths: {}
});
