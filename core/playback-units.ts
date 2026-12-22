import { compilePlaybackStep, playbackTimelineTracks } from './playback-plan.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { isNarrationDuplicateTarget, segmentSetMembers, smartObjectTargets, timelineRecord, timelineRecordTracks } from './stage-timeline.js';
import { at } from './checked.js';
import { slotPartWindow, trackChangesPlacement } from './stagger-slots.js';

export const HIGHLIGHT_END_T = 0.999;
type HighlightWindow = { keys: string[]; win: readonly [number, number] };
type UnitNameTrack = { target?: string; set?: string; setName?: string; calloutOwner?: string; xf?: string };
type UnitNameSegment = { stepKey?: string; sets?: Array<{ id: string; name?: string; members?: string[] }>; tracks?: UnitNameTrack[]; bridgeBefore?: { tracks?: UnitNameTrack[] } };
type UnitNameSequence = { steps: unknown[]; groups?: Array<{ id?: string; members?: string[] }>; stageTimelines?: Record<string, { segments?: UnitNameSegment[] }> };

const baseOf = (k: string | undefined) => at(String(k || '').split('#'), 0);
const playbackCell = (index: number, variant: number | null | undefined) => variant == null ? null : compilePlaybackStep(index).motion.cells[String(variant)] || null;

export function stepSetUnitName(seq: UnitNameSequence, index: number, keys: string[], partName: (key: string) => string): string | null {
  if (!keys.length) return null;
  const types = [...new Set(keys.map(partName).filter(Boolean))];
  const homogeneous = types.length === 1 ? (keys.length > 1 ? keys.length + 'x ' : '') + types[0] : null;
  const step = seq.steps[index] as { key?: string; id?: string; stageId?: string } | undefined;
  if (!step) return homogeneous;
  const stepKey = String(step.key || step.id || '');
  const segment = (step.stageId ? seq.stageTimelines?.[step.stageId]?.segments : null)?.find(i => i.stepKey === stepKey);
  if (!segment) return homogeneous;
  const raw = [...(segment.tracks || []), ...(segment.bridgeBefore?.tracks || [])];
  const ownerMain = new Map<string, Set<string>>();
  for (const t of raw) if (t.calloutOwner && t.set && typeof t.setName === 'string') ownerMain.set(t.calloutOwner, (ownerMain.get(t.calloutOwner) ?? new Set()).add(JSON.stringify([t.set, t.setName])));
  const tracks = types.length === 1 ? raw : raw.map(t => {
    const main = t.calloutOwner && typeof t.setName !== 'string' ? ownerMain.get(t.calloutOwner) : undefined;
    if (main?.size !== 1) return t;
    const [set, setName] = JSON.parse([...main][0] as string) as [string, string];
    return { ...t, set, setName };
  });
  const riders = smartObjectTargets(seq as unknown as Parameters<typeof smartObjectTargets>[0]);
  const carried = keys.filter(k => {
    const b = baseOf(k);
    return !riders.has(b) && !isNarrationDuplicateTarget(b);
  });
  const owned = carried.length ? carried : keys;
  const explicit = owned.map(k => tracks.find(t => baseOf(t.target) === baseOf(k) && typeof t.setName === 'string'));
  if (explicit.length && explicit.every(t => t?.setName === '')) return '';
  const named = keys.map(k => tracks.find(t => baseOf(t.target) === baseOf(k) && t.set && t.setName));
  const firstName = named[0];
  const firstSetName = firstName?.setName;
  if (firstName && firstSetName && !segment.sets?.some(s => s.id === firstName.set) && named.every(t => t?.set === firstName.set && t?.setName === firstSetName))
    return types.length === 1 && keys.length > 1 && !/^\d+x\s/.test(firstSetName) ? keys.length + 'x ' + firstSetName : firstSetName;
  if (homogeneous) return homogeneous;
  const resolved = segmentSetMembers(segment as Parameters<typeof segmentSetMembers>[0], seq as unknown as Parameters<typeof segmentSetMembers>[1]);
  const setEntries = (segment.sets || []).map(set => ({ set, members: new Set((resolved.get(String(set.id)) || []).map(baseOf)) }));
  const bases = owned.map(baseOf);
  const smallest = setEntries.filter(e => bases.every(b => e.members.has(b))).sort((a, b) => a.members.size - b.members.size)[0];
  if (smallest?.set.name) return smallest.set.name;
  const owners = new Map<string, { id: string; name?: string | undefined }>();
  setEntries.forEach(({ set, members }) => members.forEach(b => {
    if (b && !owners.has(b)) owners.set(b, { id: set.id, name: set.name });
  }));
  tracks.forEach(t => {
    const b = baseOf(t.target);
    if (b && t.set && !owners.has(b)) owners.set(b, { id: t.set, name: t.setName });
  });
  const first = owners.get(at(bases, 0));
  if (!first || !bases.every(b => {
    const o = owners.get(b);
    return !!o && (o.id === first.id || (!!first.name && o.name === first.name));
  })) return null;
  return first.name || null;
}

export function playbackSubstepUnits(index: number, variant: number | null | undefined, candidateKeys: Iterable<string>): { keys: string[]; win: [number, number] }[] {
  const cell = playbackCell(index, variant);
  if (!cell) return [];
  const listed = [...new Set([...candidateKeys].map(String))];
  const scheduled = new Set<string>();
  const units = new Map<string, { keys: string[]; win: [number, number] }>();
  const seq = SEQUENCE_STATE.SEQ;
  const record = seq ? timelineRecord(seq, index) : null;
  // A part only held in its turned pose is not part of the action, unless nothing else is.
  const acting = listed.filter(key => {
    const tracks = playbackTimelineTracks(record, key, variant ?? 0);
    return !tracks.length || tracks.some(t => trackChangesPlacement(t, tracks));
  });
  const candidates = new Set(acting.length ? acting : listed);
  const hasFeed = timelineRecordTracks(record).some(t => t.behaviors?.feed === true);
  const add = (token: string, win: [number, number], keys: string[]) => {
    const u = units.get(token) || { keys: [], win };
    u.keys.push(...keys);
    units.set(token, u);
  };
  for (const [key, part] of Object.entries(cell.parts)) {
    if (!candidates.has(key)) continue;
    scheduled.add(key);
    let [begin, end] = slotPartWindow(part, part.start, part.duration);
    const allTracks = hasFeed ? playbackTimelineTracks(record, key, variant ?? 0) : [];
    const tracks = allTracks.filter(t => trackChangesPlacement(t, allTracks));
    if (tracks.some(t => t.behaviors?.feed === true)) {
      const assembly = tracks.filter(t => t.behaviors?.feed !== true);
      if (!assembly.length) continue;
      begin = Math.max(begin, part.start + Math.min(...assembly.map(t => t.startMs)) - Math.min(...tracks.map(t => t.startMs)));
    }
    add(JSON.stringify([part.start, part.duration, begin, end]), [begin, end], [key]);
  }
  const staticKeys = [...candidates].filter(k => !scheduled.has(k));
  if (staticKeys.length) add(JSON.stringify([0, cell.span]), [0, cell.span], staticKeys);
  return [...units.values()].sort((a, b) => a.win[0] - b.win[0] || a.win[1] - b.win[1]);
}

export function activeHighlightUnit<U extends HighlightWindow>(units: readonly U[] | null | undefined, tt: number): U | null {
  let act: U | null = null, nxt: U | null = null;
  for (const u of units || []) {
    if (tt >= u.win[0] && tt < u.win[1] && (!act || u.win[0] > act.win[0])) act = u;
    if (u.win[0] > tt && (!nxt || u.win[0] < nxt.win[0])) nxt = u;
  }
  return act || nxt;
}

export function heldHighlightUnit<U extends HighlightWindow>(units: readonly U[] | null | undefined, nextUnits: readonly HighlightWindow[] | null | undefined, span?: number): U | null {
  const list = units || [];
  const endSpan = typeof span === 'number' && span > 0 ? span : list.reduce((m, u) => Math.max(m, u.win[1]), 0);
  const last = (endSpan > 0 ? activeHighlightUnit(list, endSpan * HIGHLIGHT_END_T) : null) ?? list[list.length - 1] ?? null;
  const opening = last ? activeHighlightUnit(nextUnits, 0) : null;
  if (!last || !opening) return null;
  const cont = new Set(opening.keys), keys = last.keys.filter(k => cont.has(k));
  return !keys.length ? null : keys.length === last.keys.length ? last : { ...last, keys };
}

export function playbackMagazinePeerKeys(index: number, variant: number | null | undefined, seedKeys: Iterable<string>): string[] {
  const parts = playbackCell(index, variant)?.parts;
  if (!parts) return [];
  const seeds = new Set([...seedKeys].map(String)), groups = new Set<string>();
  seeds.forEach(k => {
    const g = parts[k]?.spreadGroup;
    if (g) groups.add(g);
  });
  return Object.entries(parts).filter(([k, p]) => seeds.has(k) || !!(p.spreadGroup && groups.has(p.spreadGroup))).map(([k]) => k);
}
