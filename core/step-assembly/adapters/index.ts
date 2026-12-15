import { stationFilesAdapter } from './station-files.js';
import { partLibraryAdapter } from './part-library.js';
import { DATASETS } from '../../datasets.js';
import type { StepAdapter } from '../adapter.js';

const namedAdapters = new Map<string, StepAdapter>([
  ['station-files', stationFilesAdapter],
  ['part-library', partLibraryAdapter],
]);
const generatedAdapters = new Map<string, StepAdapter>();

const lookupProjectAdapter = (project: string): StepAdapter | null =>
  stepAdapterFor(project, DATASETS[project] || Object.values(DATASETS).find(e => e.project === project));

export function registerStepAdapter(id: string, adapter: StepAdapter): void {
  namedAdapters.set(id, adapter);
}

export function registerGeneratedStepAdapter(
  generatorId: string,
  factory: (lookup: (project: string) => StepAdapter | null) => StepAdapter,
): void {
  generatedAdapters.set(generatorId, factory(lookupProjectAdapter));
}

export function stepAdapterFor(project: string, dataset: { generated?: unknown; stepAdapter?: unknown } | null | undefined): StepAdapter | null {
  if (!project) return null;
  if (dataset?.generated) return typeof dataset.generated === 'string' ? generatedAdapters.get(dataset.generated) ?? null : null;
  return typeof dataset?.stepAdapter === 'string' ? namedAdapters.get(dataset.stepAdapter) ?? null : null;
}
