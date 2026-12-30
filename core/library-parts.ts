export const libraryKey = (id: string): string => 'part:' + id
export const partNameKey = (comp: string): string => String(comp || '').replace(/:\d+$/, '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '').replace(/\s+\(\d+\)$/, '').trim()

export interface LibraryOccurrence {
  comp?: string
  libraryId?: string
  previousNames?: string[]
}

export type PartKeys = Map<string, string[]>

export function partKeys(parts: readonly LibraryOccurrence[]): PartKeys {
  const owners = new Map<string, string | null>()
  const keys: PartKeys = new Map()
  const previous = new Map<string, Set<string>>()
  for (const part of parts) {
    const id = part.libraryId || null
    const name = partNameKey(part.comp || '')
    if (!name) continue
    if (id && part.previousNames) {
      const earlier = previous.get(id) ?? new Set<string>()
      for (const old of part.previousNames) earlier.add(partNameKey(old))
      previous.set(id, earlier)
    }
    for (const key of [name, name.split('__')[0]?.trim()]) {
      if (!key) continue
      if (owners.has(key) && owners.get(key) !== id) {
        owners.set(key, null)
        keys.delete(key)
        continue
      }
      owners.set(key, id)
      if (id) keys.set(key, [libraryKey(id), key])
    }
  }
  for (const [name, values] of keys) {
    const id = owners.get(name)
    if (id) for (const old of previous.get(id) ?? []) if (!owners.has(old)) values.push(old)
  }
  return keys
}

export function partValue<T>(values: Record<string, T> | undefined, name: string, keys?: PartKeys): T | undefined {
  if (values) for (const key of keys?.get(name) ?? [name]) {
    if (Object.hasOwn(values, key)) return values[key]
  }
  return undefined
}

export function byCadName<T>(values: Record<string, T>, keys: PartKeys): Record<string, T> {
  const result = new Map(Object.entries(values))
  for (const name of keys.keys()) {
    const value = partValue(values, name, keys)
    if (value !== undefined) result.set(name, value)
  }
  return Object.fromEntries(result)
}
