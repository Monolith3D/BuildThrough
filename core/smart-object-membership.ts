import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { smartObjectTarget } from './stage-timeline.js';
import { assemblySmartObjects, currentAssemblySource, type AssemblySource } from './assembly-source.js';
import { rowSelected, type MatrixConfig } from './matrix-selection.js';

type BuildCells = Record<string, Record<string, 'need' | 'out'>>;
interface DescriptorWithCells { extends?: string; buildCells?: BuildCells; role?: 'build' | 'narration' }

export function smartObjectDescriptorFields(id: string): DescriptorWithCells | null {
  const descriptors = (MODEL_STATE.smartObjectDescriptors as { descriptors?: Record<string, DescriptorWithCells> } | null | undefined)?.descriptors;
  const own = descriptors?.[id];
  if (!own) return null;
  const base = typeof own.extends === 'string' && own.extends ? descriptors?.[own.extends] : undefined;
  return base ? { ...base, ...own } : own;
}

export function smartObjectBuildExclusions(config: MatrixConfig, seq: AssemblySource | null | undefined = currentAssemblySource()): string[] {
  if (!MATRIX_STATE.MAT) return [];
  const out: string[] = [];
  for (const { record } of assemblySmartObjects(seq)) {
    const cells = smartObjectDescriptorFields(record.descriptor)?.buildCells;
    if (cells && typeof cells === 'object' && !rowSelected({ cells }, config)) out.push(smartObjectTarget(record));
  }
  return out;
}

export function refreshSmartObjectExclusions(spec: { config?: MatrixConfig; exclude?: Set<string> } | null | undefined, seq: AssemblySource | null | undefined = currentAssemblySource()): void {
  if (!spec?.config || !MATRIX_STATE.MAT) return;
  const excluded = new Set(smartObjectBuildExclusions(spec.config, seq));
  if (!excluded.size && !spec.exclude) return;
  const exclude = spec.exclude || new Set<string>();
  for (const item of assemblySmartObjects(seq)) {
    const key = smartObjectTarget(item.record);
    if (excluded.has(key)) exclude.add(key); else exclude.delete(key);
  }
  if (exclude.size) spec.exclude = exclude; else delete spec.exclude;
}
