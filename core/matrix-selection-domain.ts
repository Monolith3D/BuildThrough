import { must } from './checked.js';
export type MatrixConfig = Record<string, string>;
export interface MatrixRow {
  id?: string;
  name?: string;
  kind?: string;
  source?: string;
  vkey?: string;
  sourcePath?: string;
  section?: string;
  optAxis?: string;
  optCode?: string;
  sourceType?: string;
  supersededBySourcePath?: string;
  when?: Record<string, string[]>;
  cells?: Record<string, Record<string, string>>;
  occurrences?: string[];
  smartObjects?: string[];
  sourceOccurrences?: string[];
  files?: { label?: string; url: string }[];
}
export interface MatrixExclusion {
  excludedOccurrenceIds: Set<string>;
  decidedSections: Set<string>;
  winnerRows: number;
  losingBoundRows: number
}
interface MatrixSelectionSource { axes: readonly { id: string }[]; rows?: readonly MatrixRow[] }

export function cellSelected(marks: Readonly<Record<string, string>> | null | undefined, selected: string | undefined): boolean {
  const cells = marks || {};
  const req = Object.keys(cells).filter(c => cells[c] === 'need');
  const exc = Object.keys(cells).filter(c => cells[c] === 'out');
  return !(selected !== undefined && exc.includes(selected)) && (!req.length || (selected !== undefined && req.includes(selected)));
}
export const rowSelected = (axes: readonly { id: string }[], row: MatrixRow, config: MatrixConfig): boolean => axes.every(a => cellSelected(row.cells?.[a.id], config[a.id]));
export const cellsSelected = (cells: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined, config: Readonly<Record<string, unknown>>): boolean =>
  Object.entries(cells || {}).every(([axis, marks]) => {
    const s = String(config[axis] ?? '');
    return marks[s] !== 'out' && cellSelected(marks, s);
  });
export const rowRuledOut = (axes: readonly { id: string }[], row: MatrixRow, config: MatrixConfig): boolean =>
  axes.some(a => {
    const s = config[a.id];
    return s != null && row.cells?.[a.id]?.[s] === 'out';
  });
export const selectedMatrixRows = (matrix: MatrixSelectionSource | null | undefined, config: MatrixConfig): MatrixRow[] => {
  const rows: readonly MatrixRow[] = matrix && Array.isArray(matrix.rows) ? matrix.rows : [];
  return matrix ? rows.filter(r => r.kind !== 'option' && rowSelected(matrix.axes, r, config)) : [];
};

const addOccurrences = (rows: readonly MatrixRow[], into: Set<string>, skip?: Set<string>) => {
  for (const r of rows) for (const o of Array.isArray(r.occurrences) ? r.occurrences : []) {
    const id = String(o || '').trim();
    if (id && !skip?.has(id)) into.add(id);
  }
};

export function selectedOccurrenceIds(matrix: MatrixSelectionSource | null | undefined, config: MatrixConfig): Set<string> {
  const out = new Set<string>();
  addOccurrences(selectedMatrixRows(matrix, config), out);
  return out;
}

export function matrixExclusion(matrix: MatrixSelectionSource | null | undefined, config: MatrixConfig): MatrixExclusion {
  const winners: MatrixRow[] = [], losers: MatrixRow[] = [];
  const rows: readonly MatrixRow[] = matrix && Array.isArray(matrix.rows) ? matrix.rows : [];
  for (const row of rows)
    if (row.kind !== 'option') (rowSelected(must(matrix, 'matrix').axes, row, config) ? winners : losers).push(row);
  const winnerIds = new Set<string>(), excludedOccurrenceIds = new Set<string>();
  addOccurrences(winners, winnerIds);
  const boundLosers = losers.filter(r => Array.isArray(r.occurrences) && r.occurrences.length > 0);
  addOccurrences(boundLosers, excludedOccurrenceIds, winnerIds);
  return { excludedOccurrenceIds, decidedSections: new Set(winners.map(r => String(r.section || ''))), winnerRows: winners.length, losingBoundRows: boundLosers.length };
}

export function partsInEveryVariant(ids: readonly string[], { axes, rows }: { axes: readonly { id: string; values: readonly { code: string }[] }[]; rows: readonly MatrixRow[] }, partOf: (id: string) => { geomId?: string; m?: number[] | undefined } | undefined): Set<string> {
  const found = new Set(ids), partsIn = (row: MatrixRow) => (row.occurrences ?? []).flatMap(id => { const { geomId, m } = partOf(id) ?? {}; return m ? [{ id, geomId, m }] : []; });
  const together = (a: MatrixRow, b: MatrixRow) => axes.every(({ id, values }) => values.some(({ code }) => cellSelected(a.cells?.[id], code) && cellSelected(b.cells?.[id], code)));
  for (const row of rows) {
    const mine = partsIn(row).filter(({ id }) => ids.includes(id)), [first] = mine;
    if (first) for (const other of rows) if (other.section === row.section && !together(row, other)) {
      const theirs = partsIn(other), arranged = (by: readonly number[]) => mine.map(({ geomId, m }) => theirs.find(part => part.geomId === geomId && part.m.every((v, i) => Math.abs(v - (m[i] as number) - (by[i] as number)) < 1e-3)));
      const shifts = theirs.filter(({ geomId }) => geomId === first.geomId).map(({ m }) => m.map((v, i) => i % 4 === 3 ? v - (first.m[i] as number) : 0)).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
      const twins = shifts.map(arranged).find(parts => parts.every(Boolean));
      for (const twin of twins ?? []) if (twin) found.add(twin.id);
    }
  }
  return found;
}
