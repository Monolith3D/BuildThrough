import { SETTINGS_STATE } from './state-settings.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { asRecord } from './doc-check.js';
import { currentProjectKey, stageWithheldForBuild } from './phase-surfaces.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { activeBuild, consumerPreviewVariant, stepAdmissionAffectsVariant, stepAffectsVariant } from './sequence.js';
import type { StepAdmissionInput } from './step-admission.js';
import type { TimelineStep } from './stage-timeline.js';

export interface StageGates { reach: StepAdmissionInput[]; hold: Record<string, StepAdmissionInput[]> }
interface StageReachInputs {
  steps: readonly TimelineStep[];
  released: (stageId: string) => boolean;
  admits: (step: TimelineStep) => boolean;
  admitsInput: (input: StepAdmissionInput) => boolean
}
interface StageReleaseView { hidden: Set<string>; comingSoon: boolean }

export const isStageReleased = (projectKey: string, stageId: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean => {
  const entry = asRecord(asRecord(asRecord(settings)?.stageReleases)?.[projectKey])?.[stageId];
  return entry === true || !!asRecord(entry);
};

const admissionInput = (value: unknown): value is StepAdmissionInput => {
  const record = asRecord(value);
  return !!record && ['motionTargets', 'workTargets', 'introductionTargets', 'firstVisible', 'faceHighlights', 'scopedOperations'].every(f => Array.isArray(record[f]));
};

export function unreleasedStageGates(settings: unknown, projectKey: string): StageGates {
  const own = asRecord(asRecord(asRecord(settings)?.unreleasedStageGates)?.[projectKey]);
  const raw = asRecord(own?.hold);
  const hold: Record<string, StepAdmissionInput[]> = {};
  if (raw) for (const [stageId, list] of Object.entries(raw)) if (Array.isArray(list)) hold[stageId] = list.filter(admissionInput);
  return { reach: Array.isArray(own?.reach) ? own.reach.filter(admissionInput) : [], hold };
}

export function stageReleaseView(settings: unknown, projectKey: string, inputs: StageReachInputs): StageReleaseView {
  const hidden = new Set<string>(), seen = new Set<string>();
  let comingSoon = false;
  for (const step of inputs.steps) {
    const stageId = String(step.stageId || '');
    if (!stageId) continue;
    if (!seen.has(stageId)) {
      seen.add(stageId);
      if (!inputs.released(stageId)) hidden.add(stageId);
    }
    if (!comingSoon && hidden.has(stageId) && inputs.admits(step)) comingSoon = true;
  }
  const gates = unreleasedStageGates(settings, projectKey);
  if (!comingSoon && gates.reach.some(inputs.admitsInput)) comingSoon = true;
  for (const [stageId, list] of Object.entries(gates.hold)) if ((list || []).some(inputs.admitsInput)) {
    hidden.add(stageId);
    comingSoon = true;
  }
  return { hidden, comingSoon };
}

const NOTHING: StageReleaseView = Object.freeze({ hidden: new Set<string>(), comingSoon: false });
let memo: { key: string; settings: unknown; sequence: unknown; registry: unknown; build: unknown; seqRev: number; vi: number; value: StageReleaseView } | null = null;

export function currentStageReleaseView(projectKey: string = currentProjectKey()): StageReleaseView {
  if (localPathsShown()) return NOTHING;
  const settings = SETTINGS_STATE.BUILDER_SETTINGS;
  const sequence = SEQUENCE_STATE.SEQ;
  const vi = consumerPreviewVariant();
  const registry = MODEL_STATE.registry;
  const build = activeBuild();
  const seqRev = SEQUENCE_STATE.seqRev || 0;
  const local = isLocalReview(), config = CONFIGURATION_STATE.treeCfg;
  const key = projectKey + '\n' + JSON.stringify([asRecord(asRecord(settings)?.stageReleases)?.[projectKey] ?? null, config ?? null]) + '\n' + String(local);
  if (memo && memo.key === key && memo.settings === settings && memo.sequence === sequence && memo.registry === registry && memo.build === build && memo.seqRev === seqRev && memo.vi === vi) return memo.value;
  const value = stageReleaseView(settings, projectKey, {
    steps: Array.isArray(sequence?.steps) ? sequence.steps : [],
    released: stageId => (!local || isStageReleased(projectKey, stageId, settings)) && !stageWithheldForBuild(settings, projectKey, stageId, config),
    admits: step => stepAffectsVariant(step, vi), admitsInput: input => stepAdmissionAffectsVariant(input, vi)
  });
  memo = { key, settings, sequence, registry, build, seqRev, vi, value };
  return value;
}
