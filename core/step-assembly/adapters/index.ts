import { sizedSubassembliesAdapter } from './sized-subassemblies.js';
import { stationFilesAdapter } from './station-files.js';
import { partLibraryAdapter } from './part-library.js';
import { frameStepAdapter } from './frame.js';
import { FRAME_GENERATOR } from '../../frame-build.js';
import { DATASETS } from '../../datasets.js';
import type { StepAdapter } from '../adapter.js';

const NAMED_ADAPTERS: Readonly<Record<string, StepAdapter>> = Object.freeze({ 'sized-subassemblies': sizedSubassembliesAdapter, 'station-files': stationFilesAdapter, 'part-library': partLibraryAdapter });
const frameAdapter = frameStepAdapter(project => stepAdapterFor(project, DATASETS[project] || Object.values(DATASETS).find(e => e.project === project)));

export function stepAdapterFor(project: string, dataset: { generated?: unknown; stepAdapter?: unknown } | null | undefined): StepAdapter | null {
  if (!project) return null;
  if (dataset?.generated) return dataset.generated === FRAME_GENERATOR ? frameAdapter : null;
  return typeof dataset?.stepAdapter === 'string' ? NAMED_ADAPTERS[dataset.stepAdapter] || null : null;
}
