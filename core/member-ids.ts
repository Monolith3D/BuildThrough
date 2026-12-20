export const MEMBER_JOIN = '+';
export const MEMBER_LIMIT = 16;
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*$/;

export const isValidMemberId = (id: string): boolean => PROJECT_RE.test(id);

export function parseMemberIds(segment: string): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw) return null;
  const ids = raw.split(MEMBER_JOIN);
  if (!ids.length || ids.length > MEMBER_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !PROJECT_RE.test(id))) return null;
  return ids;
}

export function canonicalMemberIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (id && PROJECT_RE.test(id)) seen.add(id);
  }
  return [...seen].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
