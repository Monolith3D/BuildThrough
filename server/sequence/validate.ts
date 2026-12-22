import { isRecord } from '../../core/doc-check.js';
import { contextGeneratorByKind, isContextGeneratorKind } from '../../core/project-plugins.js';
import type { BuildMatrix } from '../../core/build-lanes.js';
import { errorText } from '../errors.ts';
import { cartIndex, isStableSetEntry, validateCarts } from './carts.ts';
import { writeCarriedParts } from './carry.ts';
import { stepChainErrors } from './step-chain.ts';
import {
  baseKey, groupMemberIndex, inheritedFocus, isFiniteNum, isNarrationDuplicateTarget, narrationDuplicateTarget, nonEmpty, number, same, segmentSetMembers, sequenceSmartObjects, smartObjectTarget, visibilityKeys, visitTimelineStages,
  type NarrationDuplicatePattern, type TimelineSequence, type TimelineState, type TimelineStep, type TimelineTrack, type TimelineVisibility,
} from './stage-timeline.ts';

export const SEQUENCE_FORMAT = 'monolith-sequence-doc-v2';
const TIMELINE_VERSION = 1, SEQUENCE_VERSION = 2, MOST_COPIES = 32;
const RESERVED_KINDS = new Set(['occ', 'set', 'unit', 'tmpdup']);

const representsProblem = (token: string): string | null =>
  !token.startsWith('occ|') || token.length === 4 || token.includes('#') ? 'accepts occ| occurrence ids only - the stand-in covers real parts, never a copy, a set, a cart or an atom' : null;
function representedTwice(seq: TimelineSequence): { stepKey: string; occurrence: string; targets: string[] }[] {
  const owners = new Map<string, string[]>(), out: { stepKey: string; occurrence: string; targets: string[] }[] = [];
  for (const { record } of sequenceSmartObjects(seq)) for (const occ of new Set(record.represents)) owners.set(occ, [...owners.get(occ) ?? [], smartObjectTarget(record)]);
  const shared = [...owners].filter(([, targets]) => targets.length > 1);
  if (shared.length) visitTimelineStages(seq, ({ finish, segment }) => {
    for (const [occurrence, targets] of shared) {
      const shown = targets.filter(target => finish.visible.includes(target));
      if (shown.length > 1) out.push({ stepKey: segment.stepKey, occurrence, targets: shown.sort() });
    }
  });
  return out;
}

const timelineFiniteVector = (value: unknown, width: number): value is number[] => Array.isArray(value) && value.length === width && value.every(isFiniteNum);
const timelineUnitQuaternion = (value: unknown) => timelineFiniteVector(value, 4) && Math.hypot(...value) > 1e-8 && Math.abs(Math.hypot(...value) - 1) <= 1e-3;
const SLUG_ID_RE = /^[A-Za-z0-9_~-]+$/;
const FIELDS = {
  track: ['id', 'target', 'channel', 'startMs', 'durationMs', 'from', 'to', 'mid', 'pivot', 'pivotFrame', 'behaviors', 'set', 'setName', 'calloutOwner', 'xf', 'slotSet'],
  trackBehavior: ['screwIn', 'thread', 'magazine', 'staggerMs', 'spreadMm', 'participantOrder', 'manualOrder', 'progress', 'feed'],
  narrationDup: ['id', 'sourceTarget', 'createdAtStepKey', 'copies', 'offset', 'columns', 'rowOffset', 'slot', 'destinations', 'standsFor', 'kind', 'clip', 'buildCells'],
  smartObject: ['id', 'kind', 'descriptor', 'initialState', 'stepStates', 'represents', 'context', 'role', 'buildCells'],
  stage: ['version', 'id', 'label', 'initial', 'segments', 'motionModel', 'narrationDuplicates', 'smartObjects'],
  initial: ['visible', 'pose', 'rotation', 'rotationPivot'],
  segment: ['kind', 'stepKey', 'durationMs', 'visibility', 'tracks', 'behaviors', 'focusEffective', 'bridgeBefore', 'sets'],
  segmentBehavior: ['staggerMs', 'order', 'manualOrder', 'staggerInside'],
  bridge: ['kind', 'durationMs', 'visibility', 'tracks']
} as const;
interface NarrationEntry {
  pattern: NarrationDuplicatePattern;
  creationIndex: number;
  reveals: { index: number; phase: string }[];
  hides: { index: number; phase: string }[];
  standsFor: string[]
}
function collectResolvedBases(key: string, localSets: Map<string, string[]> | null, stageAtoms: Map<string, string[]>, out: Set<string>, onlyOcc = false) {
  if (key.startsWith('set|')) (localSets?.get(key.slice(4)) || []).forEach(m => out.add(baseKey(m)));
  else if (stageAtoms.has(key)) (stageAtoms.get(key) || []).forEach(m => out.add(baseKey(m)));
  else if (!onlyOcc || key.startsWith('occ|')) out.add(key);
}

export function validateStageTimelineSequence(seq: unknown) {
  const errors: string[] = [], trackIds = new Set<string>();
  const fail = (msg: string) => { errors.push(msg); };
  const check = (rules: readonly [unknown, string][]) => { for (const [bad, msg] of rules) if (bad) fail(msg); };
  const uniqueAdd = (set: Set<string>, id: string, msg: string) => { if (set.has(id)) fail(msg); else set.add(id); };
  const record = (v: unknown, prefix: string): v is Record<string, unknown> => isRecord(v) || (fail(prefix + ' must be an object'), false);
  const strict = (v: unknown, allowed: readonly string[], prefix: string): v is Record<string, unknown> => {
    if (!record(v, prefix)) return false;
    const bad = Object.keys(v).filter(f => !allowed.includes(f));
    if (bad.length) fail(prefix + ' has unsupported fields ' + bad.sort().join(', '));
    return true;
  };
  const stringList = (v: unknown, prefix: string): string[] => {
    if (!Array.isArray(v) || v.some(item => !nonEmpty(item))) {
      fail(prefix + ' must be list[str]');
      return [];
    }
    if (new Set(v).size !== v.length) fail(prefix + ' must not contain duplicates');
    return v as string[];
  };
  const nonNeg = (obj: Record<string, unknown>, field: string, prefix: string, msg = ' must be >= 0') => {
    if (field in obj && (!isFiniteNum(obj[field]) || obj[field] < 0)) fail(prefix + '.' + field + msg);
  };
  const vec = (v: unknown, width: number, prefix: string) => timelineFiniteVector(v, width) || (fail(prefix + ' must contain ' + width + ' finite numbers'), false);
  const quatCheck = (v: unknown, prefix: string) => {
    if (vec(v, 4, prefix) && !timelineUnitQuaternion(v)) fail(prefix + ' must be a unit quaternion');
  };
  const boolFields = (obj: Record<string, unknown>, fields: readonly string[], prefix: string) => {
    for (const f of fields) if (f in obj && typeof obj[f] !== 'boolean') fail(prefix + '.' + f + ' must be bool');
  };
  const intRange = (v: unknown, min: number, max: number, msg: string) => {
    if (!Number.isInteger(v) || number(v, 0) < min || number(v, 0) > max) fail(msg);
  };
  const listOf = (raw: unknown, prefix: string): unknown[] => {
    if (raw != null && !Array.isArray(raw)) fail(prefix + ' must be a list');
    return Array.isArray(raw) ? raw : [];
  };
  const cells = (v: unknown, prefix: string, owner: unknown, expected: string) => {
    if (v === undefined) return;
    if (!isRecord(v) || !Object.keys(v).length || Object.values(v).some(m => !isRecord(m) || !Object.keys(m).length || Object.values(m).some(val => val !== 'need' && val !== 'out'))) fail(prefix + '.buildCells must name matrix cells with need or out');
    if (owner !== expected) fail(prefix + '.buildCells belongs to a ' + expected + ' view');
  };
  const visibility = (v: unknown, prefix: string): TimelineVisibility => {
    if (!strict(v, ['reveal', 'hide'], prefix)) return { reveal: [], hide: [] };
    const reveal = stringList(v.reveal, prefix + '.reveal');
    const hide = stringList(v.hide, prefix + '.hide');
    const revealed = new Set(reveal);
    if (hide.some(t => revealed.has(t))) fail(prefix + ' cannot reveal and hide the same target');
    return { reveal, hide };
  };
  const validateTracks = (list: unknown, span: number, prefix: string) => {
    const channelClaims = new Map<string, [number, number][]>();
    if (!Array.isArray(list)) {
      fail(prefix + ' must be a list');
      return;
    }
    list.forEach((track, i) => {
      const tp = prefix + '[' + i + ']';
      if (!strict(track, FIELDS.track, tp)) return;
      for (const f of ['slotSet', 'calloutOwner'] as const) if (f in track && (typeof track[f] !== 'string' || !track[f].trim())) fail(tp + '.' + f + ' must be non-empty');
      if ('setName' in track && typeof track.setName !== 'string') fail(tp + '.setName must be a string (empty requests native part names/counts)');
      if (!nonEmpty(track.id)) fail(tp + '.id must be non-empty');
      else uniqueAdd(trackIds, track.id, tp + '.id must be unique across the sequence');
      check([[!nonEmpty(track.target), tp + '.target must be non-empty'], [track.channel !== 'translation' && track.channel !== 'rotation', tp + '.channel must be translation or rotation']]);
      if (track.channel === 'rotation') {
        quatCheck(track.from, tp + '.from');
        quatCheck(track.to, tp + '.to');
        if (track.mid != null) quatCheck(track.mid, tp + '.mid');
        vec(track.pivot, 3, tp + '.pivot');
      } else {
        check([[track.mid != null, tp + '.mid is for a rotation'], [(track.pivot != null || track.pivotFrame != null) && !(isRecord(track.behaviors) && track.behaviors.thread), tp + '.pivot is for a rotation or a thread']]);
        if (track.pivot != null) vec(track.pivot, 3, tp + '.pivot');
        vec(track.from, 3, tp + '.from');
        vec(track.to, 3, tp + '.to');
      }
      if (track.pivotFrame != null && strict(track.pivotFrame, ['target', 'point'], tp + '.pivotFrame')) {
        if (!nonEmpty(track.pivotFrame.target)) fail(tp + '.pivotFrame.target must be non-empty');
        vec(track.pivotFrame.point, 3, tp + '.pivotFrame.point');
      }
      if (track.behaviors != null && strict(track.behaviors, FIELDS.trackBehavior, tp + '.behaviors')) {
        const bp = tp + '.behaviors';
        boolFields(track.behaviors, ['screwIn', 'magazine', 'feed', 'manualOrder'], bp);
        if ('progress' in track.behaviors && (!['linear', 'smooth', 'screw'].includes(String(track.behaviors.progress)) || track.channel !== 'translation')) fail(bp + '.progress is linear, smooth or screw on a translation');
        const thread = track.behaviors.thread;
        if (thread !== undefined && (!isRecord(thread) || Object.keys(thread).sort().join() !== 'pitchMm,travelMm' || !Object.values(thread).every(v => isFiniteNum(v) && v > 0) || track.channel !== 'translation' || track.behaviors.screwIn !== true)) fail(bp + '.thread is {pitchMm, travelMm}, both positive, on a screwIn translation');
        nonNeg(track.behaviors, 'staggerMs', bp);
        nonNeg(track.behaviors, 'spreadMm', bp);
        if ('participantOrder' in track.behaviors) stringList(track.behaviors.participantOrder, bp + '.participantOrder');
      }
      const start = number(track.startMs, -1);
      const duration = number(track.durationMs, -1);
      const end = start + duration;
      const claim = String(track.target) + '|' + String(track.channel);
      const ranges = channelClaims.get(claim) || [];
      check([[start < 0, tp + '.startMs must be >= 0'], [duration <= 0, tp + '.durationMs must be positive'], [end > span + 1e-6, tp + ' exceeds its containing span'], [ranges.some(([a, b]) => start < b && end > a), tp + ' overlaps another track on the same target channel']]);
      ranges.push([start, end]);
      channelClaims.set(claim, ranges);
    });
  };
  if (!record(seq, 'seq')) return errors;
  if (seq.timelineVersion !== TIMELINE_VERSION) fail('seq.timelineVersion must be 1');
  if (!Array.isArray(seq.steps)) {
    fail('seq.steps must be a list');
    return errors;
  }
  if (!Array.isArray(seq.stageOrder)) {
    fail('seq.stageOrder must be list[str]');
    return errors;
  }
  const stageOrder = stringList(seq.stageOrder, 'seq.stageOrder');
  if (!record(seq.stageTimelines, 'seq.stageTimelines')) return errors;
  const authority = isRecord(seq.authority) ? seq.authority : null;
  if (authority?.stages !== undefined && record(authority.stages, 'seq.authority.stages')) for (const [id, own] of Object.entries(authority.stages)) {
    const rev = isRecord(own) ? own.joinGraphRev : undefined;
    if (!stageOrder.includes(id)) fail('seq.authority.stages names ' + id + ', which is not a stage of this sequence');
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0 || Object.keys(own as object).some(k => k !== 'joinGraphRev')) fail('seq.authority.stages.' + id + ' must be {joinGraphRev: <graph revision>}');
    else if (authority.joinGraphRev !== undefined && authority.joinGraphRev !== rev) fail('seq.authority.stages.' + id + '.joinGraphRev ' + rev + ' disagrees with the sequence revision ' + String(authority.joinGraphRev));
  }
  if (seq.covers !== undefined && (!Array.isArray(seq.covers) || !seq.covers.length || seq.covers.some(e => !isRecord(e) || !Object.keys(e).length || Object.values(e).some(val => !nonEmpty(val)))))
    fail('seq.covers must be a non-empty list of configurations, each {axis: value} with at least one value');
  const stepByKey = new Map<string, TimelineStep>();
  seq.steps.forEach((step, index) => {
    const prefix = 'seq.steps[' + index + ']';
    if (!record(step, prefix)) return;
    if (!nonEmpty(step.key)) fail(prefix + '.key must be non-empty');
    else if (stepByKey.has(step.key)) fail('seq.steps keys must be unique');
    else stepByKey.set(step.key, step);
    for (const retired of ['centeringExclusions', 'focusTargets']) if (retired in step) fail(prefix + '.' + retired + ' is retired; express it as .focus');
    if ('focus' in step) stringList(step.focus, prefix + '.focus');
    for (const [label, views] of [['views', step.views], ['cover.views', (step.cover as { views?: unknown } | undefined)?.views]] as const)
      for (const [vi, view] of Object.entries(isRecord(views) ? views : {})) if (isRecord(view) && 'projection' in view && view.projection !== 'orthographic') fail(prefix + '.' + label + '[' + vi + '].projection must be orthographic when present');
  });
  errors.push(...stepChainErrors(seq.steps));
  const rawGroups = Array.isArray(seq.groups) ? seq.groups : [];
  const declaredGroupIds = new Set(rawGroups.map(g => isRecord(g) ? String(g.id || '') : '').filter(Boolean));
  rawGroups.forEach((group, index) => {
    if (!isRecord(group) || group.members == null) return;
    const gp = 'seq.groups[' + index + ']';
    if (!Array.isArray(group.members) || group.members.some(m => !nonEmpty(m))) fail(gp + '.members must be non-empty strings');
    else if (group.members.some(m => declaredGroupIds.has(String(m)))) fail(gp + '.members must list occurrences, not other atoms; use parent for composites');
  });
  if (seq.xforms != null && record(seq.xforms, 'seq.xforms')) for (const [xfId, name] of Object.entries(seq.xforms)) if (typeof name !== 'string' || !name.trim()) fail('seq.xforms[' + xfId + '] must be a non-empty name');
  const stepKeys = new Set(stepByKey.keys());
  const stageIdsSet = new Set(stageOrder);
  const narrationOwners = new Map<string, string>();
  for (const [stageId, stage] of Object.entries(seq.stageTimelines)) {
    if (!stageIdsSet.has(stageId)) fail('seq.stageTimelines.' + stageId + ' is not present in seq.stageOrder');
    if (isRecord(stage) && Array.isArray(stage.narrationDuplicates)) for (const p of stage.narrationDuplicates)
      if (isRecord(p) && nonEmpty(p.id)) {
        const t = narrationDuplicateTarget(p.id);
        if (!narrationOwners.has(t)) narrationOwners.set(t, stageId);
      }
  }
  const claimed = new Set<string>();
  const narrationIds = new Set<string>();
  const smartTargets = new Set<string>();
  const stageLabels = new Set<string>();
  const flattenedStepKeys: string[] = [];
  const typedSeq = seq as unknown as TimelineSequence;
  const stageAtoms = groupMemberIndex(typedSeq);
  const knownCarts = cartIndex(seq as unknown as Parameters<typeof cartIndex>[0]);
  const trackTargets = (item: unknown): unknown[] => isRecord(item) && Array.isArray(item.tracks) ? item.tracks.map(t => isRecord(t) ? t.target : null) : [];
  for (const stageId of stageOrder) {
    const stage = seq.stageTimelines[stageId], stagePrefix = 'seq.stageTimelines[' + stageId + ']';
    if (!strict(stage, FIELDS.stage, stagePrefix)) continue;
    check([[stage.version !== TIMELINE_VERSION, stagePrefix + '.version must be 1'], [stage.id !== stageId, stagePrefix + '.id must match its key'], [stage.motionModel != null && stage.motionModel !== 'source-inherited-v1', stagePrefix + '.motionModel is unsupported']]);
    if (!nonEmpty(stage.label)) fail(stagePrefix + '.label must be non-empty');
    else uniqueAdd(stageLabels, stage.label, stagePrefix + '.label must be unique');
    if (strict(stage.initial, FIELDS.initial, stagePrefix + '.initial')) {
      stringList(stage.initial.visible, stagePrefix + '.initial.visible');
      for (const field of ['pose', 'rotation', 'rotationPivot']) {
        const values = stage.initial[field];
        if (!record(values, stagePrefix + '.initial.' + field)) continue;
        for (const [target, val] of Object.entries(values)) {
          if (!target) fail(stagePrefix + '.initial.' + field + ' keys must be non-empty');
          if (field === 'rotation') quatCheck(val, stagePrefix + '.initial.' + field + '[' + target + ']');
          else vec(val, 3, stagePrefix + '.initial.' + field + '[' + target + ']');
        }
      }
    }
    if (!Array.isArray(stage.segments)) {
      fail(stagePrefix + '.segments must be list');
      continue;
    }
    const stageSegments = stage.segments;
    const stageMoved = new Set<string>();
    const narrationLifecycle = new Map<string, NarrationEntry>();
    if (!stageSegments.length) fail(stagePrefix + '.segments must contain at least one step');
    listOf(stage.narrationDuplicates, stagePrefix + '.narrationDuplicates').forEach((raw, index) => {
      const prefix = stagePrefix + '.narrationDuplicates[' + index + ']';
      if (!strict(raw, FIELDS.narrationDup, prefix)) return;
      if (raw.destinations != null) {
        if (!Array.isArray(raw.destinations) || !raw.destinations.length) fail(prefix + '.destinations must be a non-empty list');
        else raw.destinations.forEach((d, i) => {
          if (strict(d, ['source', 'target'], prefix + '.destinations[' + i + ']')) {
            for (const f of ['source', 'target']) if (typeof d[f] !== 'string' || !String(d[f]).startsWith('occ|')) fail(prefix + '.destinations[' + i + '].' + f + ' must name an occurrence');
            check([[d.source === d.target, prefix + '.destinations must represent a different occurrence'], [!Array.isArray(raw.standsFor) || !raw.standsFor.includes(d.target), prefix + '.destinations target must be in standsFor']]);
          }
        });
      }
      if (raw.columns != null) intRange(raw.columns, 1, MOST_COPIES, prefix + '.columns must be an integer from 1 to ' + MOST_COPIES);
      if (raw.rowOffset != null) vec(raw.rowOffset, 3, prefix + '.rowOffset');
      const id = typeof raw.id === 'string' ? raw.id : '';
      const target = narrationDuplicateTarget(id);
      const sourceTarget = typeof raw.sourceTarget === 'string' ? raw.sourceTarget : '';
      if (!SLUG_ID_RE.test(id)) fail(prefix + '.id must contain only letters, numbers, _, ~ or -');
      else uniqueAdd(narrationIds, id, prefix + '.id must be unique across the sequence');
      const creationIndex = stageSegments.findIndex(seg => isRecord(seg) && seg.stepKey === (typeof raw.createdAtStepKey === 'string' ? raw.createdAtStepKey : ''));
      const init = stage.initial as TimelineState;
      intRange(raw.copies, 1, MOST_COPIES, prefix + '.copies must be an integer from 1 to ' + MOST_COPIES);
      const validOff = vec(raw.offset, 3, prefix + '.offset');
      cells(raw.buildCells, prefix, raw.kind, 'context');
      check([
        [raw.slot != null && (!Number.isInteger(raw.slot) || number(raw.slot, 0) < 1), prefix + '.slot must be a positive integer'],
        [(raw.rowOffset != null || raw.slot != null) && raw.columns == null, prefix + ' lays its copies in a grid only with columns'],
        [!sourceTarget || sourceTarget.includes('#') || isNarrationDuplicateTarget(sourceTarget), prefix + '.sourceTarget must identify one real part or group'],
        [sourceTarget === target, prefix + '.sourceTarget cannot reference itself'],
        [creationIndex < 0, prefix + '.createdAtStepKey must identify a step in the same stage'],
        [validOff && raw.kind !== 'context' && !(raw.offset as number[]).some(val => Math.abs(val) > 1e-9), prefix + '.offset must be non-zero'],
        [raw.kind !== undefined && raw.kind !== 'context', prefix + '.kind must be context'],
        [raw.kind === 'context' && (raw.copies !== 1 || raw.standsFor !== undefined || raw.destinations !== undefined || raw.columns !== undefined), prefix + ' context borrows one view, without assembled inventory or a copy grid'],
        [raw.clip !== undefined && (raw.kind !== 'context' || typeof raw.clip !== 'string' || !sequenceSmartObjects(typedSeq).some(o => smartObjectTarget(o.record) === raw.clip && (isContextGeneratorKind(o.record.kind) || o.record.context !== undefined))), prefix + '.clip must name a generated context'],
        [(init.visible || []).includes(target) || ['pose', 'rotation', 'rotationPivot'].some(f => Object.hasOwn((init as unknown as Record<string, Record<string, unknown>>)[f] || {}, target)), prefix + ' target must not appear in stage.initial'],
      ]);
      const standsFor = raw.standsFor == null ? [] : stringList(raw.standsFor, prefix + '.standsFor');
      const standsSeen = new Set<string>();
      for (const token of standsFor) {
        if (!token.startsWith('occ|') || token.includes('#')) fail(prefix + '.standsFor accepts occ| occurrence ids only: ' + token);
        else uniqueAdd(standsSeen, token, prefix + '.standsFor lists ' + token + ' twice');
        if (token === sourceTarget) fail(prefix + '.standsFor must not repeat the source the copy is rendered from: ' + token);
      }
      narrationLifecycle.set(target, { pattern: raw as unknown as NarrationDuplicatePattern, creationIndex, reveals: [], hides: [], standsFor });
    });
    const stageStepKeySet = new Set(stageSegments.filter(isRecord).map(s => String(s.stepKey || '')));
    listOf(stage.smartObjects, stagePrefix + '.smartObjects').forEach((raw, index) => {
      const prefix = stagePrefix + '.smartObjects[' + index + ']';
      if (!strict(raw, FIELDS.smartObject, prefix)) return;
      cells(raw.buildCells, prefix, raw.role, 'narration');
      const id = typeof raw.id === 'string' ? raw.id : '';
      const kind = typeof raw.kind === 'string' ? raw.kind : '';
      const target = kind + '|' + id;
      const contextGen = contextGeneratorByKind(kind);
      check([
        [raw.role !== undefined && raw.role !== 'build' && raw.role !== 'narration', prefix + '.role must be build or narration'],
        [raw.role === 'narration' && raw.represents !== undefined, prefix + ' narration never represents assembled inventory'],
        [Boolean(contextGen) && isRecord(raw.stepStates) && Object.keys(raw.stepStates).length, prefix + '.stepStates must be empty: a context holds its initial state in its one step'],
        [!contextGen && raw.context !== undefined, prefix + '.context requires a registered context generator'],
        [!SLUG_ID_RE.test(id), prefix + '.id must contain only letters, numbers, _, ~ or -'],
      ]);
      if (contextGen) contextGen.specProblems(raw.context).forEach(p => fail(prefix + '.' + p));
      if (raw.represents !== undefined) {
        const represents = stringList(raw.represents, prefix + '.represents');
        if (Array.isArray(raw.represents) && !raw.represents.length) fail(prefix + '.represents must not be empty (omit it instead)');
        represents.forEach(token => {
          const p = representsProblem(token);
          if (p) fail(prefix + '.represents ' + p + ': ' + token);
        });
      }
      if (!/^[a-z0-9_-]+$/.test(kind)) fail(prefix + '.kind must be a lowercase slug');
      else if (RESERVED_KINDS.has(kind)) fail(prefix + '.kind must not shadow the reserved target grammar ' + kind + '|');
      uniqueAdd(smartTargets, target, prefix + ' target ' + target + ' must be unique across the sequence');
      for (const f of ['descriptor', 'initialState']) if (!nonEmpty(raw[f])) fail(prefix + '.' + f + ' must be a non-empty string');
      if (!record(raw.stepStates, prefix + '.stepStates')) return;
      for (const [stepKey, state] of Object.entries(raw.stepStates)) {
        if (!stageStepKeySet.has(stepKey)) fail(prefix + '.stepStates key ' + stepKey + ' must identify a step in the same stage');
        const item = prefix + '.stepStates[' + stepKey + ']';
        if (typeof state === 'string') {
          if (!state) fail(item + ' must be a non-empty state id');
          continue;
        }
        if (!isRecord(state)) {
          fail(item + ' must be a state id or a timed state {state,startMs,durationMs}');
          continue;
        }
        const bad = Object.keys(state).filter(f => !['state', 'startMs', 'durationMs'].includes(f));
        check([[bad.length, item + ' has unknown fields: ' + bad.join(', ')], [!nonEmpty(state.state), item + '.state must be a non-empty state id'], ['durationMs' in state && !(isFiniteNum(state.durationMs) && state.durationMs > 0), item + '.durationMs must be a positive number']]);
        nonNeg(state, 'startMs', item, ' must be a non-negative number');
      }
    });
    let heldFocus: string[] = [];
    stageSegments.forEach((segment, index) => {
      const prefix = stagePrefix + '.segments[' + index + ']';
      if (!strict(segment, FIELDS.segment, prefix)) return;
      (Array.isArray(segment.sets) ? segment.sets : []).forEach((set, setIndex) => {
        const sp = prefix + '.sets[' + setIndex + ']';
        if (!set || typeof set !== 'object') {
          fail(sp + ' must be object');
          return;
        }
        if (!strict(set, ['id', 'name', 'members'], sp)) return;
        check([[!nonEmpty(set.id), sp + '.id must be non-empty string'], [set.name != null && typeof set.name !== 'string', sp + '.name must be string']]);
        if (isStableSetEntry(set)) return;
        if (!Array.isArray(set.members) || set.members.some(m => !nonEmpty(m))) fail(sp + '.members must be non-empty strings');
        else if (set.members.some(m => declaredGroupIds.has(String(m))) && !set.members.every(m => declaredGroupIds.has(String(m)))) fail(sp + '.members mixes permanent atoms with loose occurrences; a selection set references whole atoms only (split the atom instead of listing part of it)');
      });
      const segKey = typeof segment.stepKey === 'string' ? segment.stepKey : '';
      const step = stepByKey.get(segKey);
      const duration = number(segment.durationMs, -1);
      if (segKey) flattenedStepKeys.push(segKey);
      if (!stepKeys.has(segKey)) fail(prefix + '.stepKey must identify a step');
      else uniqueAdd(claimed, segKey, prefix + '.stepKey must be unique across timelines');
      const segVis = visibility(segment.visibility, prefix + '.visibility');
      const focusEff = stringList(segment.focusEffective, prefix + '.focusEffective');
      heldFocus = inheritedFocus(step, heldFocus);
      check([[segment.kind !== 'step', prefix + '.kind must be step'], [step && step.stageId !== stageId, prefix + '.stepKey belongs to a different stageId'], [duration <= 0, prefix + '.durationMs must be positive'], [step && JSON.stringify([...focusEff].sort()) !== JSON.stringify([...heldFocus].sort()), prefix + '.focusEffective must match the effective step focus visible in the Sets panel']]);
      if (strict(segment.behaviors, FIELDS.segmentBehavior, prefix + '.behaviors')) {
        nonNeg(segment.behaviors, 'staggerMs', prefix + '.behaviors');
        boolFields(segment.behaviors, ['manualOrder'], prefix + '.behaviors');
        for (const f of ['order', 'staggerInside']) if (f in segment.behaviors) stringList(segment.behaviors[f], prefix + '.behaviors.' + f);
      }
      validateTracks(segment.tracks, Math.max(0, duration), prefix + '.tracks');
      const xfBehaviors = new Map<string, Record<string, unknown>>(), xfScrewConflicts = new Set<string>();
      for (const track of Array.isArray(segment.tracks) ? segment.tracks : []) {
        if (!isRecord(track) || !(track as unknown as TimelineTrack).xf) continue;
        const cast = track as unknown as TimelineTrack;
        const xfId = String(cast.xf);
        const merged = xfBehaviors.get(xfId) || {};
        for (const [k, val] of Object.entries((cast.behaviors as Record<string, unknown>) || {})) {
          if (k === 'participantOrder' || k === 'feed' || k === 'thread') continue;
          if (k in merged && !same(merged[k], val)) {
            if (k === 'screwIn') xfScrewConflicts.add(xfId);
            else fail(prefix + ' linked transform ' + xfId + ' has conflicting ' + k + ' values across its tracks; one transform means one behavior');
          }
          merged[k] = val;
        }
        xfBehaviors.set(xfId, merged);
      }
      for (const xfId of xfScrewConflicts) {
        const m = xfBehaviors.get(xfId) || {};
        if (!(m.magazine === true || Number(m.spreadMm) > 0)) fail(prefix + ' linked transform ' + xfId + ' has conflicting screwIn values across its tracks; one transform means one behavior');
      }
      const bridge = segment.bridgeBefore, bridgePrefix = prefix + '.bridgeBefore';
      let bridgeVis: TimelineVisibility = { reveal: [], hide: [] };
      if (strict(bridge, FIELDS.bridge, bridgePrefix)) {
        const bd = number(bridge.durationMs, -1);
        check([[bridge.kind !== 'bridge', bridgePrefix + '.kind must be bridge'], [bd < 0, bridgePrefix + '.durationMs must be >= 0']]);
        bridgeVis = visibility(bridge.visibility, bridgePrefix + '.visibility');
        validateTracks(bridge.tracks, Math.max(1, bd), bridgePrefix + '.tracks');
      }
      const localSets = segmentSetMembers(segment, typedSeq);
      for (const [phase, vis] of [['bridge', bridgeVis], ['step', segVis]] as const) {
        for (const target of visibilityKeys(vis)) if (typeof target === 'string' && target.startsWith('set|') && !localSets.has(target.slice(4)) && !knownCarts.has(target.slice(4))) fail(prefix + ' ' + phase + ' visibility references group ' + target + ' that is not declared on this step (bridge and step form one unit)');
        vis.reveal.forEach(t => narrationLifecycle.get(t)?.reveals.push({ index, phase }));
        vis.hide.forEach(t => narrationLifecycle.get(t)?.hides.push({ index, phase }));
      }
      for (const target of [...visibilityKeys(segVis), ...visibilityKeys(bridgeVis), ...trackTargets(segment), ...trackTargets(bridge)]) {
        const key = baseKey(target);
        if (key && !isNarrationDuplicateTarget(key)) collectResolvedBases(key, localSets, stageAtoms, stageMoved);
        if (typeof target === 'string' && isNarrationDuplicateTarget(target)) {
          const owner = narrationOwners.get(target);
          if (!owner) fail(prefix + ' references unknown narration duplicate ' + target);
          else if (owner !== stageId) fail(prefix + ' references narration duplicate owned by stage ' + owner);
        }
      }
    });
    narrationLifecycle.forEach(({ pattern, creationIndex, reveals, hides, standsFor }, target) => {
      const prefix = stagePrefix + '.narrationDuplicates[' + pattern.id + ']';
      standsFor.forEach(token => {
        if (stageMoved.has(token)) fail(prefix + '.standsFor names ' + token + ', which a step of this stage already moves; a copy stands for the twin, never for the parts the stage builds');
      });
      if (standsFor.length) {
        const sourceOccurrences = new Set<string>(), creation: unknown = stageSegments[creationIndex];
        collectResolvedBases(String(pattern.sourceTarget || ''), isRecord(creation) ? segmentSetMembers(creation, typedSeq) : null, stageAtoms, sourceOccurrences, true);
        standsFor.forEach(token => {
          if (sourceOccurrences.has(token)) fail(prefix + '.standsFor must not repeat the occurrences the copy is rendered from: ' + token);
        });
      }
      check([
        [reveals.length !== 1 || reveals[0]?.index !== creationIndex || reveals[0]?.phase !== 'bridge', prefix + ' must be revealed exactly once by its creation step bridge'],
        [hides.length > 1, prefix + ' may be removed only once'],
        [hides.some(item => item.index <= creationIndex), prefix + ' can only be removed after its creation step'],
        [reveals.some((item, i) => i > 0 || item.index !== creationIndex || item.phase !== 'bridge'), prefix + ' cannot be revealed again after creation'],
        [narrationOwners.get(target) !== stageId, prefix + ' target ownership is invalid'],
      ]);
    });
  }
  stepKeys.forEach(k => { if (!claimed.has(k)) fail('step ' + k + ' is not present in a stage timeline'); });
  if (!same(seq.steps.map(step => isRecord(step) && typeof step.key === 'string' ? step.key : ''), flattenedStepKeys)) fail('seq.steps must exactly follow stageOrder and each stage segment order');
  errors.push(...validateCarts(seq as unknown as Parameters<typeof validateCarts>[0]));
  if (!errors.length) {
    try {
      representedTwice(typedSeq).forEach(({ stepKey, occurrence, targets }) => fail('smart objects ' + targets.join(' and ') + ' both represent ' + occurrence + ' while visible at the end of step ' + stepKey + ' (an occurrence stands behind one visible smart object at a time)'));
    } catch (error) {
      fail('smart object represents could not be checked against the step ends: ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  return errors;
}

const ROOT_FIELDS = new Set(['version', '_rev', 'graphRev', 'format', 'dataset', 'seq']);
const nonNegInt = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function sequenceDocProblems(doc: unknown, manifest?: unknown, matrix?: BuildMatrix | null): string[] {
  if (!isRecord(doc)) return ['sequence doc must be an object'];
  if (!(isRecord(doc.seq) && Array.isArray(doc.seq.steps))) return ['sequence doc seq must be an object with a steps array'];
  if (doc.version !== SEQUENCE_VERSION && doc.format !== SEQUENCE_FORMAT) return [];
  const problems: string[] = [];
  if (doc.version !== SEQUENCE_VERSION) problems.push('sequence doc version must be ' + SEQUENCE_VERSION);
  if (doc.format !== SEQUENCE_FORMAT) problems.push('sequence doc format must be ' + SEQUENCE_FORMAT);
  if (!nonNegInt(doc._rev)) problems.push('sequence doc _rev must be a non-negative integer');
  if ('dataset' in doc && typeof doc.dataset !== 'string') problems.push('sequence doc dataset must be a string');
  if ('graphRev' in doc && !nonNegInt(doc.graphRev)) problems.push('sequence doc graphRev must be a non-negative integer');
  const unknown = Object.keys(doc).filter(field => !ROOT_FIELDS.has(field)).sort();
  if (unknown.length) problems.push('sequence doc has unsupported fields ' + unknown.join(', '));
  try { problems.push(...validateStageTimelineSequence(writeCarriedParts(doc.seq as unknown as TimelineSequence, manifest, matrix))); }
  catch (error) { problems.push('sequence doc timeline validation could not complete: ' + errorText(error)); }
  return problems;
}
