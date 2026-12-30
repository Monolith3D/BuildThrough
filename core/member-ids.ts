import type { PairMatrix } from './pairs.js';
export const MEMBER_JOIN = '+';
export const MEMBER_LIMIT = 16;
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function parseMemberIds(segment: string): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw) return null;
  const ids = raw.split(MEMBER_JOIN);
  if (!ids.length || ids.length > MEMBER_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !PROJECT_RE.test(id))) return null;
  return ids;
}

export function checkPair(pair: PairMatrix, name: string) {
  const ids = parseMemberIds(name);
  if (ids?.length !== 2 || ids[0] !== pair.projects?.[0] || ids[1] !== pair.projects?.[1] || name !== ids.sort().join('+') || !Array.isArray(pair.rows))
    throw new Error('Invalid project pair ' + name);
  const field = (axis: string, third?: string) => {
    if (![...ids, ...third ? [third] : []].some(id => axis.startsWith(id + '.') && axis.length > id.length + 1)) throw new Error(name + ': unknown field ' + axis);
  };
  for (const row of pair.rows) {
    if (row.with !== undefined && (typeof row.with !== 'string' || !PROJECT_RE.test(row.with) || ids.includes(row.with))) throw new Error(name + ': invalid third project ' + String(row.with));
    if (row.target && (!ids.includes(row.target.project) || !Array.isArray(row.target.occurrences) || !row.target.occurrences.length)) throw new Error(name + ': unknown part target');
    for (const [axis, marks] of Object.entries(row.cells)) {
      if (axis !== 'pair') field(axis, row.with);
      for (const [code, mark] of Object.entries(marks)) {
        if ((axis === 'pair' && code !== 'both') || (mark !== 'out' && mark !== 'need')) throw new Error(name + ': invalid cell ' + axis + '.' + code);
      }
    }
  }
  for (const row of pair.rows) for (const axis of Object.keys(row.when ?? {})) field(axis, row.with);
  for (const size of pair.sizes ?? []) for (const axis of Object.keys(size.when ?? {})) field(axis);
  for (const a of pair.align ?? []) if (!ids.includes(a.project)) throw new Error(name + ': unknown alignment project');
  for (const a of pair.assemble ?? []) if (!ids.includes(a.project) || !ids.includes(a.partner) || a.project === a.partner || (a.alone !== undefined && (typeof a.alone !== 'string' || !a.alone || a.alone.includes('+'))) || (a.assembly !== undefined && (typeof a.assembly !== 'string' || !a.assembly))) throw new Error(name + ': invalid guide context');
  return pair;
}
