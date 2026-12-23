import { GUIDE_FORMAT, writeList, type About, type Cells, type Guide, type GuideCart, type GuidePage, type MoveHow, type PageLay, type PageMove, type PageView, type Quat, type Vec } from '../core/guide.ts';
import { cartAtomsAt, cartCreatedAt, cartIndex, cartParentAt, isStableSetEntry } from './sequence/carts.ts';
import { modelParts, writeCarriedParts } from './sequence/carry.ts';
import { matrixAxes, matrixBuildConfigs, type BuildMatrix } from '../core/build-lanes.js';
import { cellsSelected, selectedOccurrenceIds } from '../core/matrix-selection-domain.js';
import { operationMatchesConfig, operationTargets, type ScopedOperation } from './sequence/scoped-operations.ts';
import { coverOwnsFocus, resolveCoverView, resolvedFocusSet, resolveStepView, type CameraView } from './sequence/view-link.ts';
import { smartStepStateId, smartStepStateTiming, smartObjectTarget, groupMemberIndex, narrationDuplicateTarget, segmentDurationMs, segmentSetMembers, sequenceSmartObjects, sizeTableStages, timelineRecordTracks, timelineStepMovingTargets, usefulGroupName, visitTimelineStages, type NarrationDuplicatePattern, type TimelineRecord, type TimelineSequence, type TimelineState, type TimelineStep, type TimelineTrack } from './sequence/stage-timeline.ts';
import { stepAdmissionInput } from './sequence/step-admission.ts';
import { descriptorFields } from '../core/smart-descriptor.js';
import { occurrenceSlotIndex } from '../core/playback-ordering.js';
import type { SizePlaybackDoc } from '../core/size-recipe.js';
import { must } from './checked.ts';

const LEAD_MS = 500;
type Key = string;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const baseOf = (key: string): string => key.split('#')[0] ?? key;
const zero = (v: readonly number[] | undefined): boolean => !v || v.every(n => n === 0);
const still = (q: readonly number[] | undefined): boolean => !q || (q[0] === 0 && q[1] === 0 && q[2] === 0);

export interface PublishInputs {
  sequence: TimelineSequence;
  manifest?: unknown;
  rev?: number;
  dataset?: string;
  matrix?: BuildMatrix | null;
  descriptors?: unknown;
  playback?: SizePlaybackDoc | null;
}

export function publishGuide({ sequence, rev = 0, dataset, manifest, matrix, descriptors, playback }: PublishInputs): Guide {
  const seq = writeCarriedParts(sequence, manifest, matrix), places = occurrenceSlotIndex(modelParts(manifest).map(part => ['occ|' + part.occId, part])).representatives;
  const parts: Guide['parts'] = [], partIds = new Map<string, number>(), lists: number[][] = [], listIds = new Map<string, number>();
  const axes = matrixAxes(matrix), cellsOf = new Map<Key, Cells>();
  const atomOf = (part: string, only: Cells = {}): number => {
    const cells: Cells = { ...cellsOf.get(part), ...borrowed.find(([prefix]) => part.startsWith(prefix))?.[1], ...only }, name = part + (Object.keys(cells).length ? JSON.stringify(cells) : '');
    let id = partIds.get(name);
    if (id === undefined) partIds.set(name, id = parts.push(Object.keys(cells).length ? [part, cells] : part) - 1);
    return id;
  };
  const ids = new Map<Key, number>();
  const idOf = (key: Key): number => {
    const token = key.indexOf('#build:'), known = ids.get(key), id = known ?? (token < 0 ? atomOf(baseOf(key)) : atomOf(key.slice(0, token), Object.fromEntries(key.slice(token + 7).split('|').flatMap((code, at) => { const axis = axes[at]; return code && axis ? [[axis.id, { [code]: 'need' as const }]] : []; }))));
    if (known === undefined) ids.set(key, id);
    return id;
  };
  const listOf = (ids: Iterable<number>): number => {
    const short = writeList([...new Set(ids)]), name = short.join(',');
    let at = listIds.get(name);
    if (at === undefined) listIds.set(name, at = lists.push(short) - 1);
    return at;
  };
  const list = (keys: Iterable<Key>): number => listOf([...keys].map(idOf)), sorted = (keys: Iterable<Key>): number => listOf([...keys].map(idOf).sort((a, b) => a - b));

  const steps = seq.steps, members = groupMemberIndex(seq), stageIds = seq.stageOrder ?? Object.keys(seq.stageTimelines ?? {});
  const expand = (key: Key): Key[] => members.get(baseOf(key)) ?? [key];
  const smart = sequenceSmartObjects(seq);
  const table = (descriptors as { descriptors?: Record<string, { extends?: string; kind?: string; buildCells?: Cells }> } | null | undefined)?.descriptors;
  for (const { record } of smart) cellsOf.set(smartObjectTarget(record), { ...descriptorFields(table, record.descriptor)?.buildCells, ...record.buildCells });
  const borrowed = Object.entries(table ?? {}).flatMap(([id, { kind, buildCells }]) => kind === 'asset' && buildCells ? [[`occ|occ_narr_${id}_`, buildCells] as const] : []);
  for (const id of stageIds) for (const pattern of seq.stageTimelines?.[id]?.narrationDuplicates ?? []) if (pattern.buildCells) cellsOf.set(narrationDuplicateTarget(pattern.id), pattern.buildCells);

  const shifts: Record<string, number>[] = [], shiftIds = new Map<string, number>();
  const shiftOf = (read: (family: SizePlaybackDoc['families'][string]) => number | undefined): number | null => {
    const entry: Record<string, number> = {};
    for (const [name, family] of Object.entries(playback?.families ?? {})) { const at = read(family); if (at !== undefined) entry[name] = at; }
    if (!Object.keys(entry).length) return null;
    const name = JSON.stringify(entry);
    let id = shiftIds.get(name);
    if (id === undefined) shiftIds.set(name, id = shifts.push(entry) - 1);
    return id;
  };
  const sized = playback ? sizeTableStages(seq, playback.graphRev) : new Set<string>();
  const heldShift = new Map<Key, number>(), heldAbout = new Map<Key, number>();
  const hold = (held: Map<Key, number>, key: Key, by: number | null): void => { if (by === null) held.delete(key); else held.set(key, by); };
  const enterStage = (id: string): void => {
    for (const [held, field] of [[heldShift, 'poses'], [heldAbout, 'pivots']] as const) {
      held.clear();
      if (sized.has(id)) for (const key of new Set(Object.values(playback?.families ?? {}).flatMap(family => Object.keys(family[field][id] ?? {})))) hold(held, key, shiftOf(family => family[field][id]?.[key]));
    }
  };
  const holdTracks = (tracks: readonly TimelineTrack[], bound: boolean, before?: TimelineState): void => {
    const begun = new Set<string>();
    for (const { id, target, channel, startMs } of [...tracks].sort((a, b) => a.startMs - b.startMs)) {
      const turns = channel === 'rotation', known = before && Object.hasOwn(turns ? before.rotation : before.pose, target);
      if (before && (begun.has(channel + target) || (known && (turns || startMs > 0)))) continue;
      begun.add(channel + target);
      hold(turns ? heldAbout : heldShift, target, bound ? shiftOf(family => family.tracks[id]?.[turns ? 'pivot' : before ? 'from' : 'to']) : null);
    }
  };
  const aboutOf = (pivot: unknown, frame?: { target: string; point: number[] }): About => ({ at: (pivot ?? [0, 0, 0]) as Vec, ...(frame ? { on: idOf(frame.target), point: frame.point as Vec } : {}) });
  const framed = new Map<Key, About>();

  let buildList: { config: Record<string, string>; has: (key: Key) => boolean }[] | null = null;
  const stageAt = new Map(stageIds.map((id, at) => [id, at] as const)), stages: Guide['stages'] = [], pages: GuidePage[] = [];
  const entryOf = new Map<string, number>(), copyLays = new Map<string, PageLay[]>();
  const records: TimelineRecord[] = [];
  visitTimelineStages(seq, record => { records.push(record); });
  for (const record of records) for (const key of record.finish.visible) idOf(key);
  const pageOfKey = new Map(records.map((record, at) => [record.segment.stepKey, at] as const));

  const viewOf = (view: CameraView | number[] | null): PageView | undefined => !view ? undefined : Array.isArray(view) ? { r: view as Quat }
    : { r: view.r as Quat, ...(view.f ? { f: 1 } : {}), ...(typeof view.z === 'number' && view.z > 0 && view.z !== 1 ? { z: view.z } : {}), ...(view.projection ? { projection: view.projection } : {}) };
  const focusOf = (index: number, cover: boolean): number => sorted([...resolvedFocusSet(seq, index, cover, descriptors)].flatMap(expand));
  const orderOf = (order: readonly Key[], moved: readonly TimelineTrack[]): number => {
    const standIns = new Map<Key, Key[]>();
    for (const { target } of moved) { const place = places.get(baseOf(target)); if (place && place !== baseOf(target)) standIns.set(place, [...standIns.get(place) ?? [], target]); }
    return listOf(order.flatMap(key => [key, ...standIns.get(baseOf(key)) ?? []]).map(idOf));
  };
  const beatOf = (track: TimelineTrack): string => [track.xf ? 'xf|' + track.xf : track.set ? 'set|' + track.set : track.target, Number(track.startMs) || 0, Number(track.durationMs) || 1].join('|');
  const how = (track: TimelineTrack, together: NonNullable<TimelineTrack['behaviors']>, moved: readonly TimelineTrack[]): MoveHow | undefined => {
    const own = track.behaviors ?? {}, order = together.manualOrder ? own.participantOrder ?? together.participantOrder : undefined, out: MoveHow = {};
    if (own.screwIn === true) out.screw = true;
    if (own.thread) out.thread = own.thread;
    if (own.progress) out.ease = own.progress;
    if (own.feed === true) out.feed = true;
    if (together.magazine === true) out.queue = true;
    if (Number(together.spreadMm) > 0) out.gap = Number(together.spreadMm);
    if (Number(together.staggerMs) > 0) out.stagger = Number(together.staggerMs);
    if (Array.isArray(order)) out.order = orderOf(order, moved);
    return Object.keys(out).length ? out : undefined;
  };
  const movesOf = (tracks: readonly TimelineTrack[], bound: boolean): PageMove[] => {
    const groups = new Map<string, { move: Omit<PageMove, 'of'>; keys: Key[] }>(), beats = new Map<string, NonNullable<TimelineTrack['behaviors']>>();
    for (const track of tracks) beats.set(beatOf(track), { ...beats.get(beatOf(track)), ...track.behaviors });
    for (const track of tracks) {
      const by = bound ? (['from', 'to', 'pivot', 'pivotPoint'] as const).map(edge => shiftOf(family => family.tracks[track.id]?.[edge])) as NonNullable<PageMove['by']> : null;
      const turn = track.channel === 'rotation', behavior = how(track, beats.get(beatOf(track)) ?? {}, tracks);
      const move: Omit<PageMove, 'of'> = {
        start: Number(track.startMs) || 0, ms: Number(track.durationMs) || 0,
        ...(turn ? { turn: (track.mid == null ? [track.from, track.to] : [track.from, track.to, track.mid]) as NonNullable<PageMove['turn']>, about: aboutOf(track.pivot, track.pivotFrame) } : { from: track.from as Vec, to: track.to as Vec, ...(track.pivot ? { about: aboutOf(track.pivot, track.pivotFrame) } : {}) }),
        ...(by?.some(at => at !== null) ? { by } : {}), ...(behavior ? { how: behavior } : {}),
        ...(track.set ? { cart: track.set } : {}), ...(typeof track.setName === 'string' ? { name: track.setName } : {}), ...(track.calloutOwner ? { owner: track.calloutOwner } : {}),
        ...(track.xf ? { pool: track.xf } : {}), ...(track.slotSet ? { slot: track.slotSet } : {}),
      };
      const name = JSON.stringify(move), group = groups.get(name);
      if (group) group.keys.push(track.target); else groups.set(name, { move, keys: [track.target] });
    }
    return [...groups.values()].map(({ move, keys }) => ({ of: list(keys), ...move }));
  };

  records.forEach((record, index) => {
    const { segment, start, finish, bridgeStart, stageId } = record, step = must(steps[record.documentIndex], 'step of a page'), bound = sized.has(stageId);
    if (record.stageIndex === 0) { entryOf.set(stageId, sorted(bridgeStart.visible)); enterStage(stageId); }
    const tracks = timelineRecordTracks(record), moves = movesOf(tracks, bound), bridge = segment.bridgeBefore?.tracks ?? [];
    for (const track of [...bridge, ...tracks]) if (track.channel === 'rotation') framed.set(track.target + '|' + JSON.stringify(track.pivot), aboutOf(track.pivot, track.pivotFrame));
    holdTracks(bridge, bound, record.stageIndex === 0 ? record.stage.initial : records[index - 1]?.finish);
    for (const pattern of record.stage.narrationDuplicates ?? []) if (pattern.createdAtStepKey === segment.stepKey) {
      const sources = new Set(copySource(stageId, pattern));
      copyLays.set(stageId + '|' + pattern.id, laysOf(bridgeStart, heldKeys(bridgeStart).filter(key => sources.has(baseOf(key))), () => true));
    }
    holdTracks(bridge, bound);
    holdTracks(tracks, bound, record.bridgeFinish);
    const drawn = new Set([...start.visible, ...finish.visible]);
    const states = heldKeys(start).filter(key => drawn.has(key) || drawn.has(baseOf(key)));
    const turned = new Set(tracks.flatMap(track => track.channel === 'rotation' ? [baseOf(track.target)] : []));
    const table = laysOf(start, states, key => turned.has(baseOf(key)));
    const input = stepAdmissionInput(seq, step), raw = timelineStepMovingTargets(seq, record.documentIndex).flatMap(expand), marks = marksOf(step);
    const stated = new Set((input.stateTargets ?? []).flatMap(expand)), beside = stated.size > 0 && ([...input.motionTargets, ...input.workTargets, ...input.introductionTargets].some(key => !expand(key).every(part => stated.has(part)))
      || input.faceHighlights.length > 0 || input.scopedOperations.length > 0 || input.inspectionTargets !== undefined);
    const onlyState = (key: Key): boolean => beside && expand(key).every(part => stated.has(part));
    const acts = input.inspectionTargets !== undefined ? input.inspectionTargets.flatMap(expand).map(idOf) : [...raw.filter(key => !onlyState(baseOf(key))).map(idOf), ...marks.flatMap(({ keys, only }) => keys.map(key => only ? atomOf(baseOf(key), only) : idOf(key)))];
    const work = input.workTargets.filter(key => !onlyState(key)), fallback = input.inspectionTargets !== undefined || input.scopedOperations.length ? []
      : [...(index === 0 ? input.firstVisible : []), ...(work.length ? work : input.introductionTargets.filter(key => !onlyState(key)))].flatMap(expand);
    const view = viewOf(resolveStepView(steps, record.documentIndex, 0)), focus = focusOf(record.documentIndex, false), sets = setsOf(record);
    const cover = step.cover ? { view: viewOf(resolveCoverView(steps, record.documentIndex, 0)), focus: coverOwnsFocus(step) ? focusOf(record.documentIndex, true) : focus } : null;
    const windows = drawnOn(record, drawn), moving = list(raw), acting = listOf(acts), opens = sorted(start.visible), shows = sorted(finish.visible);
    pages.push({
      id: segment.stepKey, stage: must(stageAt.get(stageId), stageId), title: step.title ?? '', ...(step.desc ? { text: step.desc } : {}),
      ...(step.continues === true ? { follows: true } : {}), ...(step.inspection === true ? { look: true } : {}),
      ms: segmentDurationMs(segment), lead: record.stageIndex === 0 ? 0 : Math.max(LEAD_MS, Number(segment.bridgeBefore?.durationMs) || 0),
      ...(opens === shows ? {} : { opens }), shows,
      ...(table.length ? { lay: table } : {}), ...(moves.length ? { moves } : {}), ...(sets.length ? { sets } : {}),
      moving, ...(acting === moving ? {} : { acts: acting }), ...(fallback.length ? { work: list(fallback) } : {}),
      ...(marks.length ? { marks: marks.map(({ keys, only, id, faces }) => ({ ...(id ? { id } : {}), of: listOf(keys.map(key => only ? atomOf(baseOf(key), only) : idOf(key))), ...(faces?.length ? { faces } : {}) })) } : {}), ...(windows.length ? { drawn: windows } : {}),
      ...(view ? { view } : {}), ...(lists[focus]?.length ? { focus } : {}), ...(Object.hasOwn(step, 'focus') || step.views ? { keyed: true } : {}), ...(step.isStageThumbnail ? { tile: true } : {}),
      ...(cover && !(same(cover.view, view) && cover.focus === focus) ? { cover: { ...(cover.view ? { view: cover.view } : {}), ...(lists[cover.focus]?.length ? { focus: cover.focus } : {}) } } : {}),
    });
    holdTracks(tracks, bound);
  });

  function heldKeys(state: TimelineState): Key[] { return [...new Set([...Object.keys(state.pose), ...Object.keys(state.rotation), ...heldShift.keys(), ...heldAbout.keys()])]; }
  function laysOf(state: TimelineState, keys: Iterable<Key>, turns: (key: Key) => boolean): PageLay[] {
    const lays = new Map<string, { lay: Omit<PageLay, 'of'>; keys: Key[] }>();
    for (const key of keys) {
      const at = state.pose[key], turn = turns(key) ? state.rotation[key] : undefined, pivot = state.rotationPivot[key], by = heldShift.get(key), aboutBy = heldAbout.get(key);
      if (zero(at) && by === undefined && still(turn)) continue;
      const lay: Omit<PageLay, 'of'> = {
        ...(zero(at) ? {} : { at: at as Vec }), ...(by === undefined ? {} : { by }),
        ...(still(turn) ? {} : { turn: turn as Quat, about: framed.get(key + '|' + JSON.stringify(pivot)) ?? aboutOf(pivot), ...(aboutBy === undefined ? {} : { aboutBy }) }),
      };
      const name = JSON.stringify(lay), group = lays.get(name);
      if (group) group.keys.push(key); else lays.set(name, { lay, keys: [key] });
    }
    return [...lays.values()].map(({ lay, keys: own }) => ({ of: list(own), ...lay }));
  }

  function marksOf(step: TimelineStep): { keys: Key[]; only?: Cells; id?: string; faces?: unknown[] }[] {
    const marked = (faces: unknown[] | undefined): Key[] => (faces ?? []).flatMap(face => { const target = (face as { target?: unknown } | null)?.target; return typeof target === 'string' ? [target] : []; });
    const own = step.faceHighlights?.length ? [{ keys: marked(step.faceHighlights), faces: step.faceHighlights }] : [];
    return [...own, ...(step.scopedOperations ?? []).map(operation => {
      const keys = [...operationTargets(operation).flatMap(expand), ...marked(operation.faceHighlights)], only = markCells(step, operation, keys);
      return { keys, ...(only ? { only } : {}), ...(operation.id ? { id: operation.id } : {}), ...(operation.faceHighlights?.length ? { faces: operation.faceHighlights } : {}) };
    })];
  }
  function markCells(step: TimelineStep, operation: ScopedOperation, keys: readonly Key[]): Cells | undefined {
    if (!matrix || !operation.when) return undefined;
    const there = builds().filter(({ has }) => keys.some(has)), shown = there.filter(({ config }) => operationMatchesConfig(operation, config));
    if (shown.length === there.length) return undefined;
    const cells: Cells = Object.fromEntries(axes.flatMap(axis => {
      const codes = (list: typeof there): string[] => [...new Set(list.map(({ config }) => config[axis.id] ?? ''))], used = codes(shown);
      return used.length && used.length < codes(there).length ? [[axis.id, Object.fromEntries(used.map(code => [code, 'need' as const]))]] : [];
    }));
    if (there.some(build => cellsSelected(cells, build.config) !== shown.includes(build))) throw new Error(`${step.key ?? ''}: no decision matrix cells describe the builds of the mark ${operation.id ?? ''}`);
    return cells;
  }
  function builds(): NonNullable<typeof buildList> {
    if (buildList) return buildList;
    const bound = new Set((matrix?.rows ?? []).flatMap(row => row.kind === 'option' ? [] : row.occurrences ?? []).map(id => 'occ|' + id));
    return buildList = matrixBuildConfigs(matrix).map(config => {
      const kept = new Set([...selectedOccurrenceIds(matrix as Parameters<typeof selectedOccurrenceIds>[0], config)].map(id => 'occ|' + id));
      return { config, has: key => (!bound.has(baseOf(key)) || kept.has(baseOf(key))) && cellsSelected(cellsOf.get(baseOf(key)), config) };
    });
  }
  function setsOf(record: TimelineRecord): NonNullable<GuidePage['sets']> {
    const resolved = segmentSetMembers(record.segment, seq);
    return (record.segment.sets ?? []).map(set => ({ id: String(set.id), of: list((resolved.get(String(set.id)) ?? []).flatMap(expand)), ...(set.name ? { name: set.name } : {}), ...(isStableSetEntry(set) ? { cart: true as const } : {}) }));
  }
  function drawnOn(record: TimelineRecord, drawn: ReadonlySet<Key>): NonNullable<GuidePage['drawn']> {
    const out: NonNullable<GuidePage['drawn']> = [];
    for (const { stageId, record: object } of smart) {
      const key = smartObjectTarget(object);
      if (!drawn.has(key)) continue;
      const own = stageId === record.stageId, later = must(stageAt.get(stageId), stageId) < must(stageAt.get(record.stageId), record.stageId);
      let from = object.initialState, to = from;
      for (const segment of own ? record.stage.segments.slice(0, record.stageIndex + 1) : later ? seq.stageTimelines?.[stageId]?.segments ?? [] : []) {
        from = to;
        to = smartStepStateId(object.stepStates[segment.stepKey]) || to;
      }
      if (!own) from = to;
      const timing = own ? smartStepStateTiming(object.stepStates[record.segment.stepKey]) : null;
      out.push(timing && timing.durationMs > 0 ? [idOf(key), from, to, timing.startMs, timing.durationMs] : [idOf(key), from, to]);
    }
    return out;
  }

  function copySource(stageId: string, pattern: NarrationDuplicatePattern): Key[] {
    const at = pageOfKey.get(pattern.createdAtStepKey), record = at === undefined ? undefined : records[at];
    const keys = pattern.sourceTarget === 'stage-built' ? records.filter(r => r.stageId === stageId).at(-1)?.finish.visible ?? []
      : !pattern.sourceTarget.startsWith('set|') ? expand(pattern.sourceTarget) : record ? (segmentSetMembers(record.segment, seq).get(pattern.sourceTarget.slice(4)) ?? []).flatMap(expand) : [];
    return keys.filter(key => !key.startsWith('tmpdup|')).map(baseOf);
  }
  const copyTitle = (stageId: string, pattern: NarrationDuplicatePattern): string => {
    const stand = new Set(pattern.standsFor ?? []), labels = new Set<string>();
    if (stand.size) for (const cart of cartIndex(seq).values()) {
      const made = cartCreatedAt(seq, cart.id), own = made && cart.label ? new Set(cartAtomsAt(seq, cart.id, made).flatMap(atom => members.get(atom) ?? [atom])) : null;
      if (own?.size === stand.size && [...stand].every(key => own.has(key))) labels.add(String(cart.label));
    }
    return labels.size === 1 ? [...labels][0] ?? '' : pattern.sourceTarget === 'stage-built' ? String(seq.stageTimelines?.[stageId]?.label ?? '') : '';
  };
  const copies = stageIds.flatMap((stageId, stage) => (seq.stageTimelines?.[stageId]?.narrationDuplicates ?? []).map(pattern => {
    const by = sized.has(stageId) ? (['offset', 'rowOffset'] as const).map(edge => shiftOf(family => family.copies?.[stageId]?.[pattern.id]?.[edge])) as [number | null, number | null] : null;
    const keys = copySource(stageId, pattern), page = must(pageOfKey.get(pattern.createdAtStepKey), pattern.createdAtStepKey), lay = copyLays.get(stageId + '|' + pattern.id) ?? [];
    const setName = pattern.sourceTarget.startsWith('set|') ? must(records[page], 'page of a copy').segment.sets?.find(set => String(set.id) === pattern.sourceTarget.slice(4))?.name : undefined, title = copyTitle(stageId, pattern);
    idOf(narrationDuplicateTarget(pattern.id));
    return {
      id: pattern.id, of: list(keys), ...(setName ? { name: setName } : {}), ...(title ? { title } : {}), ...(lay.length ? { lay } : {}), stage, page, copies: pattern.copies, offset: pattern.offset,
      ...(pattern.columns ? { columns: pattern.columns } : {}), ...(pattern.rowOffset ? { rowOffset: pattern.rowOffset } : {}), ...(pattern.slot ? { slot: pattern.slot } : {}), ...(by?.some(at => at !== null) ? { by } : {}),
      ...(pattern.destinations ? { destinations: pattern.destinations } : {}), ...(pattern.standsFor?.length ? { standsFor: list(pattern.standsFor) } : {}), ...(pattern.kind === 'context' ? { context: true as const } : {}), ...(pattern.clip ? { clip: pattern.clip } : {}),
    };
  }));
  const groups = seq.groups ?? [], partsOf = (group: { id: string }): Key[] => members.get(group.id) ?? [];
  const carts: GuideCart[] = [...cartIndex(seq).values()].map(cart => {
    const at: GuideCart['at'] = [];
    for (const [index, { segment: { stepKey: key } }] of records.entries()) {
      const of = sorted(cartAtomsAt(seq, cart.id, key).flatMap(atom => members.get(atom) ?? [atom])), inside = cartParentAt(seq, cart.id, key), last = at.at(-1);
      if (last ? last[1] !== of || last[2] !== inside : lists[of]?.length || inside) at.push([index, of, inside]);
    }
    return { id: cart.id, ...(cart.label ? { name: cart.label } : {}), ...(cart.unit ? { unit: true as const } : {}), ...(cart.open ? { open: true as const } : {}), at };
  });
  const unlisted = groups.filter(group => group.bomExclude).flatMap(partsOf);
  stages.push(...stageIds.map(id => {
    const phase = steps.find(step => step.stageId === id)?.phase, graph = typeof (seq.authority?.stages?.[id]?.joinGraphRev ?? seq.authority?.joinGraphRev) === 'number';
    return { id, label: String(seq.stageTimelines?.[id]?.label ?? id), ...(phase ? { phase } : {}), entry: entryOf.get(id) ?? list([]), ...(graph ? { graph: true as const } : {}) };
  }));
  return {
    format: GUIDE_FORMAT, rev, ...(dataset ? { dataset } : {}), ...(seq.covers ? { covers: seq.covers } : {}), parts, lists, ...(shifts.length ? { shifts } : {}),
    atoms: groups.flatMap(group => { const name = usefulGroupName(group), keys = partsOf(group); return name && keys.length ? [[list(keys), name] as [number, string]] : []; }),
    hidden: groups.flatMap(group => group.cfgExclude || group.cfgExcludeTabs?.length ? [{ group: group.id, of: sorted(partsOf(group)), ...(group.cfgExclude ? {} : { tabs: group.cfgExcludeTabs ?? [] }) }] : []),
    ...(unlisted.length ? { unlisted: sorted(unlisted) } : {}), carts, copies,
    drawn: smart.map(({ stageId, record }) => ({ key: smartObjectTarget(record), id: record.id, kind: record.kind, descriptor: record.descriptor, initialState: record.initialState, stage: must(stageAt.get(stageId), stageId), ...(record.role ? { role: record.role } : {}), ...(record.represents ? { represents: record.represents } : {}), ...(record.context !== undefined ? { context: record.context } : {}) })),
    ...(seq.faceGroups ? { faceGroups: seq.faceGroups } : {}), stages, pages,
  };
}
