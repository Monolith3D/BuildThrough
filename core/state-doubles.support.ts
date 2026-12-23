// Typed stand-ins for shared Builder state in tests. Nothing here is used at runtime.
//
// A test sets only the fields the code under test reads. `datasetRow` says so in
// one place instead of a cast at every assignment. `loadStatus` completes a load
// status with the empty values a fresh load reports.
import type { AuthoredLoadStatus } from './state-authored.js';
import type { LoadedProject } from './build-projects.js';
import type { BuildSpec } from './build-resolve.js';
import type { DatasetRow } from './datasets.js';
import { GUIDE_FORMAT, type Guide } from './guide.js';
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

export function loadedProject(id: string, fields: Partial<LoadedProject> = {}): Omit<LoadedProject, 'role'> {
  return {
    id, ds: datasetRow({ id, project: id }), registry: new Map(), cell: undefined, manifest: null, materialBindings: {}, smartObjects: null,
    matrix: null, guide: null, bom: null, partNames: null, sizes: null, geometryMeta: {}, geometryAppearances: {}, ...fields,
  };
}

/**
 * A resolved build carrying only the fields a test names.
 */
export function partialBuild(fields: Partial<BuildSpec>): BuildSpec {
  return fields as BuildSpec;
}

/** A sequence or authored load status. Both documents share this shape. */
export function loadStatus(fields: Partial<AuthoredLoadStatus> & {reason: string}): AuthoredLoadStatus {
  return {detail: '', recoveryAvailable: false, ...fields};
}

/** A published guide without pages: the parts Configure hides and the ones no parts list names. */
export function listGuide({hidden = [], unlisted = []}: {hidden?: {group?: string; parts?: string[]; tabs?: string[]}[]; unlisted?: string[]}): Guide {
  const parts: string[] = [], lists: number[][] = [];
  const list = (keys: string[]) => lists.push(keys.map(key => parts.push(key) - 1)) - 1;
  return {
    format: GUIDE_FORMAT, rev: 1, parts, lists, atoms: [], carts: [], copies: [], drawn: [], stages: [], pages: [],
    hidden: hidden.map(({group = 'kept out of view', parts: keys = [], tabs}) => ({group, of: list(keys), ...(tabs ? {tabs} : {})})), unlisted: list(unlisted),
  };
}
