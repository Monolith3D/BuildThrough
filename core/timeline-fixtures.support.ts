// Complete timeline documents for tests, built from the few fields a test cares about.
//
// A fixture that names only `stepKey` and `durationMs` used to be handed to code
// typed for a whole TimelineSegment. These builders fill every required field
// with its empty value, so a fixture is a real document and the compiler checks
// the fields a test does set. Nothing here is used at runtime.
import type {
  TimelineBridge,
  TimelineSegment,
  TimelineSequence,
  TimelineStage,
  TimelineState,
} from './stage-timeline.js';

export function emptyState(fields: Partial<TimelineState> = {}): TimelineState {
  return {visible: [], pose: {}, rotation: {}, rotationPivot: {}, ...fields};
}

export function bridge(durationMs: number, fields: Partial<TimelineBridge> = {}): TimelineBridge {
  return {kind: 'bridge', durationMs, visibility: {reveal: [], hide: []}, tracks: [], ...fields};
}

export function segment(fields: Partial<TimelineSegment> & {stepKey: string}): TimelineSegment {
  return {kind: 'step', durationMs: 0, behaviors: {}, focusEffective: [], visibility: {reveal: [], hide: []}, tracks: [], ...fields};
}

export function stage(segments: TimelineSegment[], fields: Partial<TimelineStage> = {}): TimelineStage {
  return {version: 1, id: 'stage', label: 'Stage', initial: emptyState(), segments, ...fields};
}

export function sequence(fields: Partial<TimelineSequence> = {}): TimelineSequence {
  return {steps: [], groups: [], roleGroup: {}, ...fields};
}
