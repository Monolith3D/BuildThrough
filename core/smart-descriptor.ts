export function descriptorFields<T extends { extends?: string }>(table: Record<string, T> | undefined, id: string): T | null {
  const own = table?.[id];
  if (!own) return null;
  const base = own.extends && table?.[own.extends];
  return base ? { ...base, ...own } : own;
}
