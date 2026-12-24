import type { MatrixRow } from './matrix-selection.js';
import type { ManifestDocument, ManifestPart } from './bom.js';
import type { MatrixDocument, MatrixSection } from './matrix-document.js';

const CAD_SECTION = 'cad-section', CAD_SUBASSEMBLY = 'cad-subassembly';
export const MATRIX_SOURCE_TYPES = { section: CAD_SECTION, subassembly: CAD_SUBASSEMBLY };
export type SeedMatrixDocument = MatrixDocument;
interface SeedMatrixRow extends MatrixRow {
  id: string;
  section?: string;
  sourceType?: string;
  supersededBySourcePath?: string;
  occurrences?: string[]
}
export interface MatrixSeedSemantics {
  entries(value: ManifestDocument): ReadonlyArray<readonly [string, ManifestDocument[string]]>;
  clone<T>(value: T): T;
  segment(value: unknown): string;
  label(value: unknown): string;
  text(value: unknown): string;
  sectionKey(value: string | MatrixSection | null | undefined): string;
  key(first: unknown, second?: unknown): string;
  hasId(value: unknown): boolean;
  version(value: number): number;
  cells(value: unknown): boolean;
  equal(a: unknown, b: unknown): boolean;
  compare(a: unknown, b: unknown): number;
  occurrences(value: string[]): string[];
  path(part: ManifestPart): string[];
  merge<T extends object, U extends object>(previous: T, imported: U): T & U;
}

const isCadSection = (s: unknown): boolean => !!s && typeof s === 'object' && (s as MatrixSection).sourceType === CAD_SECTION;
export const matrixSourceSegment = (v: unknown) => String(v || '').trim().replace(/(?::\d+|#\d+)$/, '').trim();
export const matrixSourceLabel = (v: unknown) => matrixSourceSegment(v).replace(/^_?(?:[ivxlcdm]+|\d+)_+/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

export function stableMatrixId(prefix: string, value: unknown) {
  let hash = 0x811c9dc5;
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${prefix}_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function sourceCompare(a: unknown, b: unknown) {
  const l = matrixSourceLabel(a).toLowerCase(), r = matrixSourceLabel(b).toLowerCase();
  return l < r ? -1 : l > r ? 1 : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function partPath(part: ManifestPart) {
  const rel = Array.isArray(part.rel) ? part.rel.map(matrixSourceSegment).filter(Boolean) : [];
  if (rel.length) return rel;
  const segs = String(part.path || '').split('+').map(matrixSourceSegment).filter(Boolean);
  return segs.length > 1 ? segs.slice(1) : segs;
}

const NATIVE: MatrixSeedSemantics = {
  entries: Object.entries, clone: v => structuredClone(v), segment: matrixSourceSegment, label: matrixSourceLabel, text: v => String(v || ''),
  sectionKey: s => typeof s === 'string' ? s : String(s?.id || ''), key: (a, b) => String(a || b || ''), hasId: Boolean,
  version: v => typeof v === 'number' && Number.isFinite(v) ? v : 1, cells: v => !!v && typeof v === 'object' && !Array.isArray(v),
  equal: (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b)), compare: sourceCompare, occurrences: v => v.slice().sort(), path: partPath,
  merge: (previous, imported) => ({ ...previous, ...imported }),
};

export function importedMatrixStructure(manifest: ManifestDocument | null | undefined, { sectionSources = null, semantics = NATIVE }: { sectionSources?: Set<string> | null; semantics?: MatrixSeedSemantics } = {}) {
  const sections = new Map<string, MatrixSection>();
  const rows = new Map<string, SeedMatrixRow>();
  const known = sectionSources instanceof Set ? sectionSources : null;
  for (const [entryKey, entry] of semantics.entries(manifest && typeof manifest === 'object' ? manifest : {})) {
    for (const part of Array.isArray(entry?.parts) ? entry.parts : []) {
      let path = semantics.path(part);
      if (known) {
        const idx = path.findIndex(s => known.has(s));
        if (idx < 0) continue;
        path = path.slice(idx);
      }
      const sectionSource = path[0] || semantics.segment(entry && (entry.variant || entry.doc) || entryKey);
      if (!sectionSource) continue;
      const subSource = path[1] || sectionSource, sourcePath = sectionSource + '+' + subSource;
      const sid = stableMatrixId('sec', sectionSource);
      const rid = stableMatrixId('sub', sourcePath);
      if (!sections.has(sid)) sections.set(sid, { id: sid, label: semantics.label(sectionSource) || sectionSource, sourceType: CAD_SECTION, sourcePath: sectionSource });
      let row = rows.get(rid);
      if (!row) {
        row = { id: rid, name: semantics.label(subSource) || subSource, section: sid, kind: 'subassembly', sourceType: CAD_SUBASSEMBLY, sourcePath, occurrences: [], cells: {} };
        rows.set(rid, row);
      }
      const occ = semantics.text(part?.occId).trim();
      if (occ && !(row.occurrences as string[]).includes(occ)) (row.occurrences as string[]).push(occ);
    }
  }
  const sectionList = [...sections.values()].sort((a, b) => semantics.compare(a.sourcePath, b.sourcePath));
  const sectionOrder = new Map(sectionList.map((s, i) => [s.id, i]));
  const rowList = [...rows.values()].map(r => ({ ...r, occurrences: semantics.occurrences(r.occurrences || []) }))
    .sort((a, b) => ((sectionOrder.get(a.section || '') || 0) - (sectionOrder.get(b.section || '') || 0)) || semantics.compare(a.sourcePath, b.sourcePath));
  return { sections: sectionList, rows: rowList };
}

export function seedMatrixFromManifest(manifest: ManifestDocument | null | undefined, semantics: MatrixSeedSemantics = NATIVE): SeedMatrixDocument {
  return { version: 1, axes: [], ...importedMatrixStructure(manifest, { semantics }) };
}

export function reconcileMatrixWithManifest(document: SeedMatrixDocument | null | undefined, manifest: ManifestDocument | null | undefined, semantics: MatrixSeedSemantics = NATIVE) {
  const original = document && typeof document === 'object' && !Array.isArray(document) ? document : { version: 1, axes: [], sections: [], rows: [] };
  const next = semantics.clone(original);
  next.version = semantics.version(next.version);
  next.axes = Array.isArray(next.axes) ? next.axes : [];
  next.sections = Array.isArray(next.sections) ? next.sections : [];
  next.rows = Array.isArray(next.rows) ? next.rows : [];
  const knownSections = new Set(next.sections.filter(isCadSection).map(s => semantics.segment(s.sourcePath)).filter(Boolean));
  for (const row of next.rows) {
    const s = semantics.segment(semantics.text(row?.supersededBySourcePath).split('+', 1)[0]);
    if (s) knownSections.add(s);
  }
  const imported = importedMatrixStructure(manifest, { sectionSources: knownSections.size ? knownSections : null, semantics });
  const existingSections = new Map<string | undefined, MatrixSection>();
  const existingRows = new Map<string | undefined, MatrixRow>();
  for (const s of next.sections) if (isCadSection(s)) {
    existingSections.set(semantics.key(s.sourcePath, s.id), s);
    existingSections.set(semantics.text(s.id), s);
  }
  for (const r of next.rows) if (r?.sourceType === CAD_SUBASSEMBLY) {
    existingRows.set(semantics.key(r.sourcePath, r.id), r);
    existingRows.set(semantics.text(r.id), r);
  }
  let createdSections = 0, createdRows = 0;
  const sectionIdMap = new Map<string | undefined, string>();
  const mergedSections = imported.sections.map(s => {
    const old = existingSections.get(s.sourcePath) || existingSections.get(s.id);
    if (!old) createdSections++;
    const merged = semantics.merge(old || {}, s);
    if (old && semantics.hasId(old.id)) merged.id = old.id;
    sectionIdMap.set(s.id, merged.id);
    return merged;
  });
  const claimed = new Set<MatrixRow>();
  const take = (p: MatrixRow | undefined) => p && !claimed.has(p) ? (claimed.add(p), p) : undefined;
  const olds = imported.rows.map(r => take(existingRows.get(r.sourcePath)));
  imported.rows.forEach((r, i) => {
    const key = r.occurrences?.length ? JSON.stringify(r.occurrences) : '';
    if (key) olds[i] ??= take(next.rows.find(p => p?.sourceType === CAD_SUBASSEMBLY && !claimed.has(p) && JSON.stringify(semantics.occurrences(p.occurrences || [])) === key));
  });
  imported.rows.forEach((r, i) => {
    const p = existingRows.get(r.id);
    if (p && (!p.occurrences?.length || semantics.equal(p.id, stableMatrixId('sub', p.sourcePath)))) olds[i] ??= take(p);
  });
  const used = new Set(olds.map(p => p && semantics.text(p.id)).filter(Boolean));
  const freeId = (r: MatrixRow) => {
    let id = semantics.text(r.id);
    let n = 1;
    while (used.has(id)) id = stableMatrixId('sub', r.sourcePath + '#' + (++n));
    used.add(id);
    return id;
  };
  const mergedRows = imported.rows.map((r, i) => {
    const old = olds[i];
    if (!old) createdRows++;
    const merged = semantics.merge(old || {}, r);
    merged.section = (sectionIdMap.get(r.section) || r.section) as string;
    merged.cells = semantics.clone(old?.cells && semantics.cells(old.cells) ? old.cells : {});
    merged.id = old && old.id !== undefined && semantics.hasId(old.id) ? old.id : freeId(r);
    if (merged.background) merged.background = merged.background.filter(id => merged.occurrences?.includes(id) || merged.smartObjects?.includes(id));
    if (merged.duplicates) merged.duplicates = merged.duplicates.filter(id => merged.occurrences?.includes(id));
    return merged;
  });
  const importedSectionIds = new Set(mergedSections.map(s => s.id));
  const importedRowIds = mergedRows.map(r => r.id);
  const importedSourcePaths = mergedRows.map(r => r.sourcePath);
  next.sections = next.sections.filter(s => !isCadSection(s) && !importedSectionIds.has(semantics.sectionKey(s))).concat(mergedSections);
  next.rows = next.rows.filter(r => !!r && r.sourceType !== CAD_SUBASSEMBLY && !importedRowIds.some(id => semantics.equal(id, r.id)) && !importedSourcePaths.some(s => semantics.equal(s, r.supersededBySourcePath))).concat(mergedRows);
  return { document: next, changed: JSON.stringify(next) !== JSON.stringify(original), createdSections, createdRows, importedSections: mergedSections.length, importedRows: mergedRows.length };
}
