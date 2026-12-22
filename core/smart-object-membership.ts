import { descriptorFields } from './smart-descriptor.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { smartObjectTarget } from './stage-timeline.js';
import { assemblySmartObjects, currentAssemblySource, type AssemblySource } from './assembly-source.js';
import { matrixExclusion, type MatrixConfig } from './matrix-selection.js';

interface DescriptorRole { extends?: string; role?: 'build' | 'narration' }

export function smartObjectDescriptorFields(id: string): DescriptorRole | null {
  const descriptors = (MODEL_STATE.smartObjectDescriptors as { descriptors?: Record<string, DescriptorRole> } | null | undefined)?.descriptors;
  return descriptorFields(descriptors, id);
}

export function drawnTargets(descriptors: ReadonlySet<string>, seq: AssemblySource | null | undefined = currentAssemblySource()): string[] {
  if (!descriptors.size) return [];
  return [
    ...assemblySmartObjects(seq).filter(({ record }) => descriptors.has(record.descriptor)).map(({ record }) => smartObjectTarget(record)),
    ...[...MODEL_STATE.registry ?? []].filter(([, entry]) => entry.sceneAsset && descriptors.has(entry.sceneAsset.descriptor)).map(([key]) => key),
  ];
}

export function refreshSmartObjectExclusions(spec: { config?: MatrixConfig; exclude?: Set<string> } | null | undefined, seq: AssemblySource | null | undefined = currentAssemblySource()): void {
  if (!spec?.config || !MATRIX_STATE.MAT) return;
  const excluded = new Set(drawnTargets(matrixExclusion(spec.config).excludedSmartObjects, seq));
  if (!excluded.size && !spec.exclude) return;
  const exclude = spec.exclude || new Set<string>();
  for (const item of assemblySmartObjects(seq)) {
    const key = smartObjectTarget(item.record);
    if (excluded.has(key)) exclude.add(key); else exclude.delete(key);
  }
  if (exclude.size) spec.exclude = exclude; else delete spec.exclude;
}
