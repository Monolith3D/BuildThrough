import * as shared from '../core/matrix-seed.ts';
import { compareCodePoints, compareJson, filledText, isObject, jsonEquals, storedText } from './json_value.ts';
import { WHITESPACE, foldCase } from './text.ts';
import { copyObject, deepCopy, isNumber, objectKeys, recordKeyOrder, setKey } from './storage_json.ts';

type Dict = Record<string, unknown>;

const own = (value: unknown, key: string): unknown => isObject(value) && Object.hasOwn(value, key) ? value[key] : null;

export const CAD_SECTION = shared.MATRIX_SOURCE_TYPES.section;
export const CAD_SUBASSEMBLY = shared.MATRIX_SOURCE_TYPES.subassembly;

export function matrixSourceSegment(value: unknown): string {
  return filledText(value).trim().replace(/(?::\p{Nd}+|#\p{Nd}+)$/u, '').trim();
}

export function matrixSourceLabel(value: unknown): string {
  let text = matrixSourceSegment(value);
  text = text.replace(/^_?(?:[ivxlcdm]+|\p{Nd}+)_+/iu, '');
  text = text.replace(/[_-]+/g, ' ');
  return text.replace(new RegExp(`${WHITESPACE}+`, 'g'), ' ').trim();
}

export function partPath(part: Dict): string[] {
  const rel = part.rel;
  if (Array.isArray(rel)) {
    const segments = rel.map(matrixSourceSegment).filter(Boolean);
    if (segments.length) return segments;
  }
  const source = filledText(part.sourcePath) || filledText(part.path);
  const segments = source.split('+').map(matrixSourceSegment).filter(Boolean);
  return segments.length > 1 ? segments.slice(1) : segments;
}

type Manifest = import('../core/bom.js').ManifestDocument;
type Matrix = import('../core/matrix-seed.ts').SeedMatrixDocument;
const semantics: import('../core/matrix-seed.ts').MatrixSeedSemantics = {
  entries: value => objectKeys(value).flatMap(key => { const entry = value[key]; return entry ? [[key, entry] as const] : []; }),
  clone: deepCopy, segment: matrixSourceSegment, label: matrixSourceLabel, text: value => filledText(value),
  sectionKey: value => typeof value === 'string' ? value : filledText(isObject(value) ? own(value, 'id') : null),
  key: (first, second) => filledText(first) || filledText(second), hasId: value => !!filledText(value),
  version: value => isNumber(value) || typeof value === 'boolean' ? value : 1,
  cells: isObject, equal: jsonEquals,
  compare: (a, b) => compareJson([foldCase(matrixSourceLabel(a)), storedText(a)], [foldCase(matrixSourceLabel(b)), storedText(b)]),
  occurrences: values => [...values].sort(compareCodePoints), path: part => part.rel || [],
  merge(previous, imported) {
    const merged = copyObject(deepCopy(previous));
    for (const key of objectKeys(imported)) setKey(merged as Dict, key, (imported as Dict)[key]);
    return merged as typeof previous & typeof imported;
  },
};

function manifestDocument(manifest: unknown): Manifest {
  if (!isObject(manifest)) return {};
  const entries = objectKeys(manifest).flatMap(key => {
    const entry = manifest[key];
    if (!isObject(entry) || !Array.isArray(entry.parts)) return [];
    return [[key, {
      variant: filledText(own(entry, 'variant')), doc: filledText(own(entry, 'doc')),
      parts: entry.parts.filter(isObject).map(part => ({ rel: partPath(part), occId: filledText(own(part, 'occId')).trim() })),
    }] as const];
  });
  const adapted = Object.fromEntries(entries);
  recordKeyOrder(adapted, entries.map(([key]) => key));
  return adapted;
}

export function importedMatrixStructure(manifest: unknown, sectionSources: Set<string> | null = null): { sections: Dict[]; rows: Dict[] } {
  return shared.importedMatrixStructure(manifestDocument(manifest), { sectionSources, semantics }) as unknown as { sections: Dict[]; rows: Dict[] };
}

export function seedMatrixFromManifest(manifest: unknown): Dict {
  return shared.seedMatrixFromManifest(manifestDocument(manifest), semantics) as unknown as Dict;
}

export function reconcileMatrixWithManifest(document: unknown, manifest: unknown): Dict {
  const prepared = isObject(document) ? deepCopy(document) : { version: 1, axes: [], sections: [], rows: [] };
  const rows = own(prepared, 'rows');
  if (Array.isArray(rows)) prepared.rows = rows.filter(isObject);
  return shared.reconcileMatrixWithManifest(prepared as unknown as Matrix, manifestDocument(manifest), semantics).document as unknown as Dict;
}
