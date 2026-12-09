// Typed stand-ins for shared Builder state in tests. Nothing here is used at runtime.
//
// A test sets only the fields the code under test reads. `datasetRow` says so in
// one place instead of a cast at every assignment. `loadStatus` completes a load
// status with the empty values a fresh load reports.
import type { AuthoredLoadStatus } from './state-authored.js';
import type { BuildSpec } from './build-resolve.js';
import type { DatasetRow } from './datasets.js';
import type { BuilderRegistryEntry } from './state.js';

/** Every field optional, all the way down: the shape of a stand-in. */
export type DeepPartial<T> = T extends (...args: never[]) => unknown ? T : T extends object ? {[K in keyof T]?: DeepPartial<T[K]>} : T;

/**
 * A stand-in carrying only the fields a test names, typed as the whole document
 * the code under test receives: `partial<MatrixDocument>({axes})`. For shapes the
 * code reads defensively, where a completed fixture would take another branch.
 */
export function partial<T>(fields: DeepPartial<T>): T {
  return fields as T;
}

/** Registry entries carrying only the fields a test names, in Map-constructor form. */
export function registryEntries(entries: [string, DeepPartial<BuilderRegistryEntry>][]): [string, BuilderRegistryEntry][] {
  return entries as [string, BuilderRegistryEntry][];
}

/** A dataset registry row carrying only the fields a test names. */
export function datasetRow(fields: DeepPartial<DatasetRow>): DatasetRow {
  return fields as DatasetRow;
}

/**
 * A resolved build carrying only the fields a test names. The build readers check
 * for `vars`, `vkeys` and `rows` before they use them (core/sequence.ts,
 * core/config-resolve.ts), and a test of the other branch leaves them out, so the
 * stand-in is not completed with empty values.
 */
export function partialBuild(fields: Partial<BuildSpec>): BuildSpec {
  return fields as BuildSpec;
}

/** A sequence or authored load status. Both documents share this shape. */
export function loadStatus(fields: Partial<AuthoredLoadStatus> & {reason: string}): AuthoredLoadStatus {
  return {detail: '', recoveryAvailable: false, ...fields};
}
