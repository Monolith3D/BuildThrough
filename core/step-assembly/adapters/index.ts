import { stationFilesAdapter } from './station-files.ts';
import { partLibraryAdapter } from './part-library.ts';
import type { StepAdapter } from '../adapter.ts';

const namedAdapters = new Map<string, StepAdapter>([
  ['station-files', stationFilesAdapter],
  ['part-library', partLibraryAdapter],
]);
const generatedAdapters = new Map<string, StepAdapter>();

export function registerStepAdapter(id: string, adapter: StepAdapter): void {
  namedAdapters.set(id, adapter);
}

export function registerGeneratedStepAdapter(generatorId: string, adapter: StepAdapter): void {
  generatedAdapters.set(generatorId, adapter);
}

export function stepAdapterFor(project: string, dataset: { generated?: unknown; stepAdapter?: unknown } | null | undefined): StepAdapter | null {
  if (!project) return null;
  if (dataset?.generated) return typeof dataset.generated === 'string' ? generatedAdapters.get(dataset.generated) ?? null : null;
  return typeof dataset?.stepAdapter === 'string' ? namedAdapters.get(dataset.stepAdapter) ?? null : null;
}
