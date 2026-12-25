import { at } from './checked.js';
export interface OccurrencePart {
  occId?: string;
  c?: number[] | undefined;
  m?: number[] | undefined;
  comp?: string | undefined;
  componentId?: string;
  geomId?: string;
  name?: string;
  path?: string
}
export type OrderingBox = readonly [min: readonly number[], max: readonly number[], corners?: readonly (readonly number[])[]];

const slotNumber = (v: unknown) => Number.isFinite(Number(v)) ? Math.round(Number(v) * 1e6) / 1e6 : 0;
export function occurrenceSlotSignature(part: OccurrencePart | null | undefined) {
  const geometry = String(part && (part.geomId || part.componentId || part.comp || part.name) || '').trim();
  if (!geometry) return '';
  const m = Array.isArray(part?.m) && part.m.length === 16 ? part.m.map(slotNumber) : Array.isArray(part?.c) ? part.c.map(slotNumber) : [];
  return m.length ? geometry + '@' + m.join(',') : '';
}

export function occurrenceSlotIndex(parts: Iterable<readonly [string, OccurrencePart]>) {
  const buckets = new Map<string, string[]>();
  const slots = new Map<string, readonly string[]>();
  const representatives = new Map<string, string>();
  for (const [key, part] of parts) {
    const sig = occurrenceSlotSignature(part);
    if (!sig) continue;
    const b = buckets.get(sig) || [];
    b.push(key);
    buckets.set(sig, b);
  }
  buckets.forEach(keys => {
    keys.sort((a, b) => String(a).localeCompare(String(b)));
    const frozen = Object.freeze(keys.slice());
    keys.forEach(k => {
      slots.set(k, frozen);
      representatives.set(k, at(frozen, 0));
    });
  });
  return { slots, representatives };
}
