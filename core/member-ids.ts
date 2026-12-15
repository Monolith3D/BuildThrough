export const MEMBER_JOIN = '+';
export const MEMBER_LIMIT = 4;
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function parseMemberIds(segment: string): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw) return null;
  const ids = raw.split(MEMBER_JOIN);
  if (!ids.length || ids.length > MEMBER_LIMIT || new Set(ids).size !== ids.length || ids.some(id => !PROJECT_RE.test(id))) return null;
  return ids;
}
