export function descriptorFields<T extends { extends?: string }>(table: Record<string, T> | undefined, id: string): T | null {
  const own = table?.[id];
  if (!own) return null;
  const base = own.extends && table?.[own.extends];
  return base ? { ...base, ...own } : own;
}

export const narrates = ({ role, descriptor }: { role?: string; descriptor: string }, table: Record<string, { extends?: string; role?: string }> | undefined): boolean =>
  (role ?? descriptorFields(table, descriptor)?.role) === 'narration';
