import { at, must } from './checked.js';
export interface OccurrencePart {
  occId?: string;
  c?: number[] | undefined;
  m?: number[] | undefined;
  comp?: string | undefined;
  componentId?: string;
  geomId?: string;
  name?: string;
  sourcePath?: string;
  path?: string
}
export type OrderingBox = readonly [readonly number[], readonly number[]];
export interface OrderingUnit { id: string; b0: OrderingBox | null; b1: OrderingBox | null }
interface PlaybackParticipant {
  id: string;
  representative: string;
  group?: string;
  ancestors?: string[]
}

export const functionalParticipantRepresentative = (root: string, representative: string, ancestors: readonly string[]) => {
  const i = root ? ancestors.indexOf(root) : -1;
  return i > 0 ? at(ancestors, i - 1) : representative;
};

export function playbackParticipantLeaders(participants: PlaybackParticipant[]): string[] {
  const leaders = new Map<string, string>();
  participants.forEach(p => { if (!leaders.has(p.representative)) leaders.set(p.representative, p.id); });
  return [...leaders.values()];
}

export function playbackParticipantSlots(participants: PlaybackParticipant[], spatial: string[], options: { groups?: readonly string[]; participantOrder?: readonly string[] } = {}) {
  const byId = new Map(participants.map(p => [p.id, p])), physical = new Map<string, PlaybackParticipant[]>();
  participants.forEach(p => {
    const l = physical.get(p.representative) || [];
    l.push(p);
    physical.set(p.representative, l);
  });
  const groups = options.groups || [], groupSlots = groups.length > 1;
  const ranked = groupSlots ? [...spatial].sort((a, b) => {
    const ga = groups.indexOf(byId.get(a)?.group || '');
    const gb = groups.indexOf(byId.get(b)?.group || '');
    return (ga < 0 ? groups.length : ga) - (gb < 0 ? groups.length : gb);
  }) : spatial;
  const automatic = ranked.map(id => must(byId.get(id), `participant ${id}`).representative);
  const authored = [...new Set((options.participantOrder || []).map(id => byId.get(id)?.representative ?? id).filter(rep => physical.has(rep)))];
  const seen = new Set(authored);
  const order = authored.concat(automatic.filter(rep => !seen.has(rep)));
  const assigned = new Map<string, number>();
  const slots = new Map<string, number>();
  order.forEach(rep => {
    const peers = must(physical.get(rep), `participants of ${rep}`);
    const slotKey = groupSlots ? 'g|' + (at(peers, 0).group || rep) : rep;
    if (!assigned.has(slotKey)) assigned.set(slotKey, assigned.size);
    const slot = must(assigned.get(slotKey), `slot ${slotKey}`);
    peers.forEach(p => slots.set(p.id, slot));
  });
  return { order, slots };
}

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

const center = (box: OrderingBox) => [0, 1, 2].map(i => (at(box[0], i) + at(box[1], i)) * 0.5);
const dot = (a: readonly number[], b: readonly number[]) => at(a, 0) * at(b, 0) + at(a, 1) * at(b, 1) + at(a, 2) * at(b, 2);
export function playbackSpatialOrder(units: OrderingUnit[], fromStart = false): string[] {
  if (units.length < 2) return units.map(r => r.id);
  const info = units.map(r => {
    const s = r.b0 && center(r.b0);
    const f = r.b1 && center(r.b1);
    return { ...r, travel: s && f ? f.map((v, i) => v - at(s, i)) : [0, 0, 0] };
  });
  let dir = [0, 0, 0];
  info.forEach(r => { dir = dir.map((v, i) => v + at(r.travel, i)); });
  if (dot(dir, dir) < 1e-6) {
    const best = info.reduce<typeof info[number] | null>((c, r) => !c || dot(r.travel, r.travel) > dot(c.travel, c.travel) ? r : c, null);
    if (best && dot(best.travel, best.travel) > 1e-6) dir = best.travel.slice();
    else return units.map(r => r.id).sort();
  }
  const scale = 1 / Math.sqrt(dot(dir, dir));
  dir = dir.map(v => v * scale);
  const depth = new Map(info.map(r => {
    const box = fromStart ? r.b0 : r.b1;
    return [r.id, box ? (fromStart ? dot(center(box), dir) : dot(dir.map((v, i) => at(box[v >= 0 ? 1 : 0], i)), dir)) : -Infinity];
  }));
  return units.map(r => r.id).sort((a, b) => {
    const d = must(depth.get(b), `depth of ${b}`) - must(depth.get(a), `depth of ${a}`);
    return Math.abs(d) > 1e-4 ? d : a < b ? -1 : a > b ? 1 : 0;
  });
}
