export const libraryKey = (id: string): string => 'part:' + id
export const partNameKey = (comp: string): string => String(comp || '').replace(/:\d+$/, '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '').replace(/\s+\(\d+\)$/, '').trim()

export interface LibraryOccurrence {
  comp?: string
  libraryId?: string
  previousNames?: string[]
}

export interface PartKeys {
  owners: Map<string, string | null>
  byName: Map<string, string[]>
  byId: Map<string, string[]>
}

export const exactPartKey = (comp: string): string => String(comp || '').trim().replace(/:\d+$/, '').trim()

function cadNames(comp: string): string[] {
  const name = partNameKey(comp), base = name.split('__')[0]?.trim()
  return [...new Set([exactPartKey(comp), name, base || ''].filter(Boolean))]
}

export function partKeys(parts: readonly LibraryOccurrence[]): PartKeys {
  const exact = new Map<string, string | null>(), current = new Map<string, string | null>(), past = new Map<string, string | null>()
  function claim(owners: Map<string, string | null>, name: string, key: string | null) {
    owners.set(name, owners.has(name) && owners.get(name) !== key ? null : key)
  }
  const byId = new Map<string, string[]>()
  for (const part of parts) {
    const id = part.libraryId?.trim(), key = id ? libraryKey(id) : null
    if (key && !byId.has(key)) byId.set(key, [])
    const comp = exactPartKey(part.comp || '')
    if (comp) claim(exact, comp, key)
    for (const name of cadNames(comp)) claim(current, name, key)
    if (key) for (const old of part.previousNames ?? []) {
      for (const name of cadNames(old)) claim(past, name, key)
    }
  }
  for (const [name, key] of exact) current.set(name, key)
  const byName = new Map<string, string[]>()
  function append(key: string, name: string) {
    byId.get(key)?.push(name)
  }
  for (const [name, key] of current) if (key) append(key, name)
  for (const [name, key] of past) if (key && !current.has(name)) append(key, name)
  for (const [name, key] of current) {
    if (!key) continue
    const own = cadNames(name).filter(alias => current.get(alias) === key)
    byName.set(name, [...new Set([key, ...own, ...byId.get(key) ?? []])])
  }
  for (const [name, key] of exact) {
    if (key) continue
    const aliases = cadNames(name)
    if (aliases.some(alias => current.get(alias))) byName.set(name, [...new Set([name, partNameKey(name)])])
  }
  return { owners: new Map([...past, ...current]), byName, byId }
}

export function partAliases(keys: PartKeys, id: string, name: string): string[] {
  const aliases = keys.byId.get(id) ?? []
  const owner = keys.owners.get(partNameKey(name))
  return name && (owner === undefined || owner === id) ? [...new Set([name, ...aliases])] : aliases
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
    const value = partValue(values, name, keys) ?? partValue(values, partNameKey(name))
    if (value !== undefined) result.set(name, value)
  }
  return Object.fromEntries(result)
}
