export const PACKED_SEQUENCE_FORMAT = 'monolith-sequence-pack-v1';

export interface PackedSequenceDocument {
  format: typeof PACKED_SEQUENCE_FORMAT;
  occurrences: string[];
  guide: Record<string, unknown>;
}

const PACKED_FIELDS = new Set(['focus', 'focusEffective']);
const OCC_PREFIX = 'occ|', REF_KEY = '$occ';
const encoder = new TextEncoder();
const utf8Bytes = (text: string): number => encoder.encode(text).length;
const WRAPPER_BYTES = utf8Bytes(JSON.stringify({ format: PACKED_SEQUENCE_FORMAT, occurrences: [], guide: null })) - 4;
const REF_WRAPPER_DELTA = utf8Bytes(`{"${REF_KEY}":[]}`) - 2;
const digitCount = (i: number): number => i < 10 ? 1 : i < 100 ? 2 : i < 1000 ? 3 : i < 10000 ? 4 : String(i).length;
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const isEligibleOccList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(item => typeof item === 'string' && item.startsWith(OCC_PREFIX));
const hasOwnRef = (v: unknown): v is Record<string, unknown> =>
  isPlainObject(v) && Object.prototype.hasOwnProperty.call(v, REF_KEY);
const setOwn = (target: Record<string, unknown>, key: string, value: unknown): void => {
  if (key === '__proto__') Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  else target[key] = value;
};

function mapTree(value: unknown, mapField: (key: string, child: unknown) => unknown, stop?: () => boolean): unknown {
  if (stop?.()) return value;
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i], next = mapTree(item, mapField, stop);
      if (next !== item) (out ??= value.slice())[i] = next;
    }
    return out ?? value;
  }
  if (!isPlainObject(value)) return value;
  let out: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    if (stop?.()) return value;
    const child = value[key];
    const mapped = PACKED_FIELDS.has(key) ? mapField(key, child) : undefined;
    const next = mapped !== undefined ? mapped : mapTree(child, mapField, stop);
    if (next !== child) {
      if (!out) { out = {}; for (const k of Object.keys(value)) setOwn(out, k, value[k]); }
      setOwn(out, key, next);
    }
  }
  return out ?? value;
}

export const isPackedSequenceDoc = (value: unknown): value is PackedSequenceDocument =>
  isPlainObject(value) && value.format === PACKED_SEQUENCE_FORMAT;

export function packSequenceDoc(document: unknown): unknown {
  if (!isPlainObject(document) || isPackedSequenceDoc(document)) return document;
  const occurrences: string[] = [], occurrenceBytes: number[] = [], indexByOcc = new Map<string, number>();
  let refDelta = 0, tableBytes = 0, collision = false;
  const guide = mapTree(document, (_key, child) => {
    if (hasOwnRef(child)) { collision = true; return child; }
    if (!isEligibleOccList(child)) return undefined;
    refDelta += REF_WRAPPER_DELTA;
    const ids = child.map(occ => {
      let id = indexByOcc.get(occ);
      if (id === undefined) {
        id = occurrences.length;
        const bytes = utf8Bytes(JSON.stringify(occ));
        occurrences.push(occ); occurrenceBytes.push(bytes); indexByOcc.set(occ, id);
        tableBytes += bytes + (id > 0 ? 1 : 0);
      }
      refDelta += digitCount(id) - (occurrenceBytes[id] ?? 0);
      return id;
    });
    return { [REF_KEY]: ids };
  }, () => collision);
  if (collision || !occurrences.length || guide === document || WRAPPER_BYTES + tableBytes + refDelta >= 0) return document;
  return { format: PACKED_SEQUENCE_FORMAT, occurrences, guide: guide as Record<string, unknown> };
}

export function unpackSequenceDoc(document: unknown): unknown {
  if (!isPackedSequenceDoc(document)) return document;
  const rootKeys = Object.keys(document);
  if (rootKeys.length !== 3 || !rootKeys.every(k => k === 'format' || k === 'occurrences' || k === 'guide'))
    throw new Error('packaged sequence has unexpected root fields');
  const occurrences: unknown = document.occurrences;
  if (!isEligibleOccList(occurrences)) throw new Error('packaged sequence occurrences table must be a nonempty list of occurrence keys');
  const guide: unknown = document.guide;
  if (!isPlainObject(guide) || isPackedSequenceDoc(guide)) throw new Error('packaged sequence guide must be a sequence document object');
  return mapTree(guide, (key, child) => {
    if (!hasOwnRef(child)) return undefined;
    const ids: unknown = child[REF_KEY];
    if (Object.keys(child).length !== 1 || !Array.isArray(ids) || !ids.length)
      throw new Error(`packaged sequence ${key} reference must be a nonempty index list`);
    return ids.map(idx => {
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= occurrences.length)
        throw new Error(`packaged sequence ${key} index out of range`);
      return occurrences[idx] as string;
    });
  });
}
