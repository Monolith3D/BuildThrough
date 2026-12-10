type RecordValue = Record<string, unknown>;

interface ManifestEntriesOptions {
  keys?: (record: RecordValue) => string[];
  topLevel?: boolean;
}

interface ManifestPartsOptions extends ManifestEntriesOptions {
  onInvalidRoot?: () => void;
  onInvalidEntry?: (entryId: string, entry: unknown) => void;
  onInvalidPart?: (entryId: string, index: number, part: unknown) => void;
  onMissingParts?: () => void;
}

function isPlainObject(value: unknown): value is RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function manifestEntries(manifest: unknown, options: ManifestEntriesOptions = {}): Array<[string, RecordValue]> {
  if (!isPlainObject(manifest)) return [];
  if (options.topLevel !== false && Array.isArray(manifest['parts'])) return [['', manifest]];
  const keys = (options.keys ?? Object.keys)(manifest);
  const out: Array<[string, RecordValue]> = [];
  for (const entryId of keys) {
    const entry = manifest[entryId];
    if (isPlainObject(entry)) out.push([entryId, entry]);
  }
  return out;
}

export function manifestParts<TPart extends object>(
  manifest: Record<string, { parts?: readonly TPart[] | undefined }> | null | undefined,
  options?: ManifestPartsOptions,
): TPart[];
export function manifestParts(manifest: unknown, options?: ManifestPartsOptions): RecordValue[];
export function manifestParts(manifest: unknown, options: ManifestPartsOptions = {}): RecordValue[] {
  if (!isPlainObject(manifest)) {
    options.onInvalidRoot?.();
    options.onMissingParts?.();
    return [];
  }
  const out: RecordValue[] = [];
  let foundParts = false;
  const collect = (entryId: string, list: readonly unknown[]): void => {
    foundParts = true;
    list.forEach((part, index) => {
      if (isPlainObject(part)) out.push(part);
      else options.onInvalidPart?.(entryId, index, part);
    });
  };
  const topParts: unknown = manifest['parts'];
  if (options.topLevel !== false && Array.isArray(topParts)) {
    collect('parts', topParts);
    return out;
  }
  const keys = (options.keys ?? Object.keys)(manifest);
  for (const entryId of keys) {
    const entry = manifest[entryId];
    const parts: unknown = isPlainObject(entry) ? entry['parts'] : null;
    if (!Array.isArray(parts)) {
      options.onInvalidEntry?.(entryId, entry);
      continue;
    }
    collect(entryId, parts);
  }
  if (!foundParts) options.onMissingParts?.();
  return out;
}
