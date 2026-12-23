import { isIncludeField, matrixAxes, matrixBuildConfigs, matrixTabs, type BuildMatrix } from '../../core/build-lanes.js';
import { isRecord } from '../../core/doc-check.js';
import { rowSelected, type MatrixRow } from '../../core/matrix-selection-domain.js';
import type { OccurrencePart } from '../../core/playback-ordering.js';
import { isCarryEvent, isStableSetEntry, stepOrderIndex, type Cart, type CartEvent } from './carts.ts';
import type { TimelineSegment, TimelineSequence, TimelineStage, TimelineTrack } from './stage-timeline.ts';

const partOf = (value: unknown): string => { const text = String(value ?? '').split('#')[0] as string; return text.startsWith('occ|') ? text.slice(4) : text; };
const rowKey = (value: unknown): string => partOf(value).trim().replace(/\s/g, '_').replace(/[[\].:/]/g, '');

type ModelPart = OccurrencePart & { rel?: string[] };
export const modelParts = (manifest: unknown): ModelPart[] => isRecord(manifest) ? Object.values(manifest).flatMap(entry => isRecord(entry) && Array.isArray(entry.parts) ? entry.parts as ModelPart[] : []) : [];

function stationsOf(manifest: unknown): Map<string, string> {
  const stations = new Map<string, string>();
  for (const { occId, rel, path } of modelParts(manifest)) {
    const station = String(rel?.[0] ?? path?.split('+')[0] ?? '').replace(/:\d+$/, '');
    if (occId && station && !stations.has(occId)) stations.set(occId, station);
  }
  return stations;
}

function buildsOf(matrix: BuildMatrix): (target: string) => bigint {
  const tab = matrixTabs(matrix).find(own => own.guide === true), axes = matrixAxes(matrix).filter(axis => !tab || (axis.tab === tab.id && !isIncludeField(matrix, axis.id)));
  const names = new Set(axes.map(axis => axis.id)), rows: MatrixRow[] = matrix.rows ?? [], configs = matrixBuildConfigs({ ...matrix, axes, rows: rows.filter(row => row.kind !== 'option' || !tab || names.has(row.optAxis ?? '')) });
  const bits = (has: (config: Record<string, string>) => boolean): bigint => configs.reduce((all, config, at) => has(config) ? all | 1n << BigInt(at) : all, 0n);
  const all = bits(() => true), byPart = new Map<string, bigint>(), byScope = new Map<string, bigint>();
  for (const row of rows) if (row.kind !== 'option' && row.occurrences?.length) {
    const own = bits(config => rowSelected(axes, row, config));
    for (const part of row.occurrences) byPart.set(rowKey(part), (byPart.get(rowKey(part)) ?? 0n) | own);
  }
  return target => {
    const [part = '', scope = ''] = target.split('#', 2), codes = scope.startsWith('build:') ? scope.slice(6).split('|') : [];
    let only = byScope.get(scope);
    if (only === undefined) byScope.set(scope, only = bits(config => axes.every((axis, at) => !codes[at] || config[axis.id] === codes[at])));
    return (byPart.get(rowKey(part)) ?? all) & only;
  };
}

const quiet = (item: unknown): boolean => item == null || item === false || item === 0 || (Array.isArray(item) && !item.length);
const behaviorsOf = (track: TimelineTrack): TimelineTrack['behaviors'] => Object.fromEntries(Object.entries(track.behaviors ?? {}).filter(([, item]) => !quiet(item)).sort(([a], [b]) => a < b ? -1 : 1));
const pathOf = (track: TimelineTrack): string => JSON.stringify([track.channel, track.from ?? null, track.to ?? null, track.mid ?? null, track.startMs || 0, track.durationMs || 0, track.pivot ?? null, behaviorsOf(track)]);

export function writeCarriedParts(sequence: TimelineSequence, manifest: unknown, matrix: BuildMatrix | null | undefined): TimelineSequence {
  const carts = sequence.carts ?? [];
  if (!carts.some(cart => cart.history?.some(isCarryEvent))) return sequence;
  const { steps, groups } = sequence, stations = stationsOf(manifest), builds = matrix ? buildsOf(matrix) : () => 1n, order = stepOrderIndex(sequence);
  const segments = new Map(Object.values(sequence.stageTimelines ?? {}).flatMap(stage => stage.segments.map(segment => [segment.stepKey, segment] as const)));
  const segmentAt = (at: number): TimelineSegment | undefined => segments.get(String(steps[at]?.key)), tracksAt = (at: number): TimelineTrack[] => { const own = segmentAt(at); return own ? [...own.tracks, ...own.bridgeBefore?.tracks ?? []] : []; };
  const played = steps.map((_, at) => tracksAt(at).reduce((all, { target }) => target.startsWith('occ|') ? all | builds(target) : all, matrix ? 0n : 1n));
  const installs = new Map<string, number[]>();
  for (const cart of carts) for (const event of cart.history) if (!isCarryEvent(event)) for (const atom of event.add ?? []) installs.set(atom, [...installs.get(atom) ?? [], order.get(event.step) ?? Infinity]);

  const carriedBy = (cart: Cart, event: CartEvent): string[] => {
    const at = order.get(event.step), wanted = new Set(event.carry);
    if (at === undefined) return [];
    let reach = 0n, moves = false;
    for (const start of [at, ...steps.flatMap((_, later) => later > at && segmentAt(later)?.sets?.some(set => set.id === cart.id && isStableSetEntry(set)) ? [later] : [])])
      for (let later = start; later < steps.length && steps[later]?.stageId === steps[start]?.stageId; later++) {
        reach |= played[later] as bigint;
        moves ||= tracksAt(later).some(track => track.set === cart.id);
      }
    return groups.flatMap(({ id, members = [] }) => {
      const added = installs.get(id) ?? [], before = added.filter(step => step < at), after = added.filter(step => step >= at && step < Infinity);
      if (!before.length || !members.length || !members.every(part => wanted.has(stations.get(partOf(part)) ?? ''))) return [];
      const present = members.reduce((all, part) => all | builds('occ|' + partOf(part)), 0n), sum = (list: number[]): bigint => list.reduce((all, step) => all | (played[step] as bigint), 0n);
      return (moves && present & ~reach) || !(present & reach & sum(before) & ~sum(after)) ? [] : [id];
    });
  };

  const carriedAt = new Map<string, (at: number) => Set<string>>();
  const written = carts.map(cart => {
    const held = new Set<string>(), carried = new Set<string>(), after: [number, Set<string>][] = [];
    const history = cart.history.map(event => {
      for (const atom of event.remove ?? []) { held.delete(atom); carried.delete(atom); }
      for (const atom of event.add ?? []) { held.add(atom); carried.delete(atom); }
      const more = isCarryEvent(event) ? carriedBy(cart, event).filter(atom => !held.has(atom)) : [];
      for (const atom of more) { held.add(atom); carried.add(atom); }
      after.push([order.get(event.step) ?? Infinity, new Set(carried)]);
      return more.length ? { ...event, add: [...event.add ?? [], ...more] } : event;
    });
    carriedAt.set(cart.id, at => after.filter(([from]) => from <= at).at(-1)?.[1] ?? new Set());
    return { ...cart, history };
  });

  const parts = new Map(groups.map(group => [group.id, [...new Set((group.members ?? []).map(part => 'occ|' + partOf(part)))]]));
  const rides = (segment: TimelineSegment, tracks: readonly TimelineTrack[], phase: string): TimelineTrack[] => {
    const claimed = new Set(tracks.map(track => track.channel + '|' + track.target.split('#')[0])), out: TimelineTrack[] = [];
    for (const set of segment.sets ?? []) {
      const own = tracks.filter(track => track.set === set.id), [lead] = own;
      if (!lead || !isStableSetEntry(set) || own.some(track => pathOf(track) !== pathOf(lead))) continue;
      const { slotSet: _slot, calloutOwner: _owner, pivotFrame: _frame, xf, setName: _name, ...move } = lead, name = own.find(track => typeof track.setName === 'string')?.setName;
      for (const atom of carriedAt.get(set.id)?.(order.get(segment.stepKey) ?? Infinity) ?? []) for (const target of parts.get(atom) ?? []) {
        if (claimed.has(lead.channel + '|' + target)) continue;
        claimed.add(lead.channel + '|' + target);
        out.push({ ...move, id: `carry|${segment.stepKey}|${phase}|${lead.channel}|${target}`, target, behaviors: behaviorsOf(lead) ?? {}, ...(xf && own.every(track => track.xf === xf) ? { xf } : {}), ...(name === undefined ? {} : { setName: name }) });
      }
    }
    return out;
  };
  const stageOf = (stage: TimelineStage): TimelineStage => {
    const pose = { ...stage.initial.pose }, first = new Set<string>();
    const added = stage.segments.map(segment => {
      const bridge = segment.bridgeBefore, before = bridge ? rides(segment, bridge.tracks, 'bridge') : [], during = rides(segment, segment.tracks, 'step');
      for (const track of [...bridge?.tracks ?? [], ...before, ...segment.tracks, ...during]) {
        const name = track.target + '|' + track.channel;
        if (!first.has(name) && (before.includes(track) || during.includes(track)) && track.channel === 'translation') pose[track.target] ??= track.from as number[];
        first.add(name);
      }
      return before.length || during.length ? { ...segment, tracks: [...segment.tracks, ...during], ...(bridge ? { bridgeBefore: { ...bridge, tracks: [...bridge.tracks, ...before] } } : {}) } : segment;
    });
    return { ...stage, initial: { ...stage.initial, pose }, segments: added };
  };
  return { ...sequence, carts: written, stageTimelines: Object.fromEntries(Object.entries(sequence.stageTimelines ?? {}).map(([id, stage]) => [id, stageOf(stage)])) };
}
