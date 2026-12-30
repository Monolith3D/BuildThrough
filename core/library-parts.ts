export const libraryKey = (id: string): string => 'part:' + id
export const partNameKey = (comp: string): string => String(comp || '').replace(/:\d+$/, '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '').replace(/\s+\(\d+\)$/, '').trim()

export interface LibraryOccurrence {
  comp?: string
  libraryId?: string
  previousNames?: string[]
}

export interface PartKeys {
  byName: Map<string, string[]>
  previous: Map<string, string[]>
}

function cadNames(comp: string): string[] {
  const name = partNameKey(comp), base = name.split('__')[0]?.trim()
  return base && base !== name ? [name, base] : name ? [name] : []
}

export function partKeys(parts: readonly LibraryOccurrence[]): PartKeys {
  const current = new Map<string, string | null>(), past = new Map<string, string | null>()
  function claim(owners: Map<string, string | null>, name: string, key: string | null) {
    owners.set(name, owners.has(name) && owners.get(name) !== key ? null : key)
  }
  for (const part of parts) {
    const id = part.libraryId?.trim(), key = id ? libraryKey(id) : null
    for (const name of cadNames(part.comp || '')) claim(current, name, key)
    if (key) for (const old of part.previousNames ?? []) {
      for (const name of cadNames(old)) claim(past, name, key)
    }
  }
  const byName = new Map<string, string[]>(), previous = new Map<string, string[]>()
  for (const [name, key] of past) {
    if (!key || current.has(name)) continue
    const names = previous.get(key) ?? []
    names.push(name)
    previous.set(key, names)
  }
  for (const [name, key] of current) {
    if (key) byName.set(name, [key, name, ...previous.get(key) ?? []])
  }
  return { byName, previous }
}

export function partValue<T>(values: Record<string, T> | undefined, name: string, keys?: PartKeys): T | undefined {
  if (values) for (const key of keys?.byName.get(name) ?? [name]) {
    if (Object.hasOwn(values, key)) return values[key]
  }
  return undefined
}

export function byCadName<T>(values: Record<string, T>, keys: PartKeys): Record<string, T> {
  const result = new Map(Object.entries(values))
  for (const name of keys.byName.keys()) {
    const value = partValue(values, name, keys)
    if (value !== undefined) result.set(name, value)
  }
  return Object.fromEntries(result)
}
