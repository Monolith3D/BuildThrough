import { timelineAdmissionTargets, timelineBoundary, timelineStepMovingTargets, timelineWorkTargets, type TimelineSequence, type TimelineStep } from './stage-timeline.ts';
import type { ScopedOperation } from './scoped-operations.ts';

export interface StepAdmissionInput {
  motionTargets: string[];
  workTargets: string[];
  introductionTargets: string[];
  firstVisible: string[];
  faceHighlights: unknown[];
  scopedOperations: ScopedOperation[];
  inspectionTargets?: string[];
  stateTargets?: string[];
}

const rootOf = (key: string): string => key.split('#')[0] ?? key;

export function stepAdmissionInput(sequence: TimelineSequence, step: TimelineStep): StepAdmissionInput {
  const index = sequence.steps.indexOf(step), workTargets = timelineWorkTargets(sequence, index);
  const declared = new Set((step.stateTargets ?? []).map(rootOf)), groups = new Map(sequence.groups.map(group => [group.id, (group.members ?? []).map(rootOf)]));
  const onlyState = (key: string): boolean => { const root = rootOf(key), parts = groups.get(root) ?? [root]; return parts.length > 0 && parts.every(part => declared.has(part)); };
  return {
    motionTargets: timelineStepMovingTargets(sequence, index), workTargets,
    introductionTargets: workTargets.some(key => !onlyState(key)) ? [] : step.inspection === true ? timelineBoundary(sequence, index).visible : timelineAdmissionTargets(sequence, index),
    firstVisible: index === 0 ? timelineBoundary(sequence, index).visible : [],
    faceHighlights: step.faceHighlights ?? [], scopedOperations: step.scopedOperations ?? [],
    ...(step.inspectionTargets ? { inspectionTargets: step.inspectionTargets } : {}), ...(step.stateTargets ? { stateTargets: step.stateTargets } : {}),
  };
}
