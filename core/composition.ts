import { DATASETS, type DatasetRow } from './datasets.js';
import { at, must } from './checked.js';

export const MEMBER_JOIN = '+';
export const NAMESPACE_JOIN = '::';
export const MEMBER_LIMIT = 4;
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function parseMemberIds(segment: string): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw) return null;
  const ids = raw.split(MEMBER_JOIN);
  if (!ids.length || ids.length > MEMBER_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !PROJECT_RE.test(id))) return null;
  return ids;
}
export const formatMemberIds = (ids: readonly string[]): string => ids.join(MEMBER_JOIN);
export function parseMemberCodes(segment: string, expected: number): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw || !Number.isInteger(expected) || expected < 1) return null;
  const codes = raw.split(MEMBER_JOIN);
  return codes.length === expected && codes.every(Boolean) ? codes : null;
}
export const formatMemberCodes = (codes: readonly string[]): string => codes.join(MEMBER_JOIN);
export const isComposedSegment = (segment: string): boolean => String(segment || '').includes(MEMBER_JOIN);
export const qualifyId = (project: string, id: string, owner: string): string => !project || project === owner ? id : project + NAMESPACE_JOIN + id;
export function splitQualifiedId(id: string, owner = ''): { project: string; id: string } {
  const raw = String(id || ''), i = raw.indexOf(NAMESPACE_JOIN);
  return i <= 0 ? { project: owner, id: raw } : { project: raw.slice(0, i), id: raw.slice(i + NAMESPACE_JOIN.length) };
}

interface CompositionMember {
  id: string;
  ds: DatasetRow;
  role: 'owner' | 'contributor';
  provides: string[];
  mounts: string[]
}
export type CompositionResult = { composition: { id: string; owner: string; members: CompositionMember[] }; refusal?: undefined } | { refusal: string; member: string; composition?: undefined };
interface CompositionAvailability { available?: (id: string) => boolean; reason?: (id: string) => string }

const caps = (row: DatasetRow | undefined, field: 'provides' | 'mounts'): string[] => Array.isArray(row?.compose?.[field]) ? row.compose[field] : [];

export function resolveComposition(ids: readonly string[], datasets: Record<string, DatasetRow> = DATASETS, availability: CompositionAvailability = {}): CompositionResult {
  if (!ids.length) return { refusal: 'names no project', member: '' };
  if (ids.length > MEMBER_LIMIT) return { refusal: `names more than ${MEMBER_LIMIT} projects`, member: '' };
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return { refusal: 'is named twice', member: id };
    seen.add(id);
    if (!datasets[id]) return { refusal: 'is not a project in this build', member: id };
    if (availability.available && !availability.available(id)) return { refusal: availability.reason ? availability.reason(id) : 'is not available', member: id };
  }
  const row = (id: string) => must(datasets[id], 'dataset ' + id);
  if (ids.length === 1) {
    const only = at(ids, 0);
    return { composition: { id: only, owner: only, members: [{ id: only, ds: row(only), role: 'owner', provides: [], mounts: [] }] } };
  }
  for (const id of ids) if (!row(id).compose) return { refusal: 'cannot be composed with other projects', member: id };
  const providers = new Map<string, string[]>();
  ids.forEach(id => caps(row(id), 'provides').forEach(name => providers.set(name, [...(providers.get(name) || []), id])));
  for (const id of ids) for (const name of caps(row(id), 'mounts')) {
    const offering = (providers.get(name) || []).filter(o => o !== id);
    if (!offering.length) return { refusal: `needs ${name}, which nothing in this selection provides`, member: id };
    if (offering.length > 1) return { refusal: `needs ${name}, which both ${offering.join(' and ')} provide`, member: id };
  }
  return { composition: { id: formatMemberIds(ids), owner: at(ids, 0), members: ids.map((id, i) => ({ id, ds: row(id), role: i === 0 ? 'owner' : 'contributor', provides: caps(row(id), 'provides'), mounts: caps(row(id), 'mounts') })) } };
}

export const compositionFallback = (ids: readonly string[], availability: CompositionAvailability = {}): string => {
  const owner = ids[0] || '';
  return !owner || (availability.available && !availability.available(owner)) ? '' : owner;
};
