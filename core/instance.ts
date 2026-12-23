import { sani } from './util.js';
import { ST, type BuilderRegistryEntry } from './state.js';
import { MODEL_STATE, modelSlotTarget } from './state-model.js';
import { occurrenceSlotIndex, type OccurrencePart } from './playback-ordering.js';

export const occPosKey = (part: OccurrencePart) => {
  if (part?.occId) return String(part.occId);
  const c = Array.isArray(part.c) ? part.c : [0, 0, 0], m = Array.isArray(part.m) ? part.m : [];
  const rot = [m[0], m[1], m[2], m[4], m[5], m[6]].map(v => Math.round((v || 0) * 100)).join(',');
  return sani(part?.comp || part?.componentId || part?.geomId || 'part') + '@' + c.map(v => Math.round((v || 0) * 10)).join(',') + '@' + rot;
};

export function indexOccurrenceSlots(registry: Map<string, BuilderRegistryEntry> = MODEL_STATE.registry, into: { OCCURRENCE_SLOTS: Map<string, readonly string[]>; OCCURRENCE_SLOT_REP: Map<string, string> } = modelSlotTarget()) {
  const index = occurrenceSlotIndex(registry || new Map());
  into.OCCURRENCE_SLOTS = index.slots;
  into.OCCURRENCE_SLOT_REP = index.representatives;
  return into.OCCURRENCE_SLOTS;
}

export const occurrenceSlotRepresentative = (key: string) => MODEL_STATE.OCCURRENCE_SLOT_REP?.get(key) || key;
export function uniqueOccurrenceSlots(keys: readonly string[]) {
  const owners = new Map<string, string>();
  return keys.filter(key => claimOccurrenceSlot(owners, key));
}
export function claimOccurrenceSlot(owners: Map<string, string>, key: string) {
  const slot = occurrenceSlotRepresentative(key), owner = owners.get(slot);
  if (owner == null) owners.set(slot, key);
  return owner == null || owner === key;
}

export function resetCells() {
  MODEL_STATE.cells.forEach(c => { c?.group?.quaternion.identity(); });
  invalidate();
}
export function invalidate(n?: number) {
  ST.needsRender = Math.max(ST.needsRender, n || 2);
  ST.hooks?.requestFrame?.();
}
