export interface ChainStep {
  continues?: unknown;
  stageId?: unknown;
  isStageThumbnail?: unknown;
  key?: unknown;
  focus?: unknown;
  views?: unknown
}
export type ChainAdmits = (index: number) => boolean;

const stageIdOf = (step: ChainStep | null | undefined) => String(step?.stageId || '');
export const stepContinues = (step: ChainStep | null | undefined): boolean => !!step && step.continues === true;
const linksBackwards = (steps: readonly ChainStep[], i: number): boolean => i > 0 && stepContinues(steps[i]) && stageIdOf(steps[i]) === stageIdOf(steps[i - 1]);

export function chainHeadIndex(steps: readonly ChainStep[], index: number): number {
  let i = index;
  while (linksBackwards(steps, i)) i--;
  return i;
}

export function chainMemberIndexes(steps: readonly ChainStep[], headIndex: number): number[] {
  const head = chainHeadIndex(steps, headIndex), out = [head];
  for (let i = head + 1; i < steps.length && linksBackwards(steps, i); i++) out.push(i);
  return out;
}

export function chainPredecessorIndex(steps: readonly ChainStep[], index: number, admits: ChainAdmits): number | null {
  for (let i = index; linksBackwards(steps, i);) if (admits(--i)) return i;
  return null;
}

export function chainSuccessorIndex(steps: readonly ChainStep[], index: number, admits: ChainAdmits): number | null {
  for (let i = index + 1; i < steps.length && linksBackwards(steps, i); i++) if (admits(i)) return i;
  return null;
}

export const displayedIndexOf = (steps: readonly ChainStep[], index: number, admits: ChainAdmits): number => chainPredecessorIndex(steps, index, admits) ?? index;

export function displayedStepIndexes(steps: readonly ChainStep[], admitted: readonly number[]): number[] {
  const shown = new Set(admitted);
  return admitted.filter(i => !stepContinues(steps[i]) || chainPredecessorIndex(steps, i, p => shown.has(p)) === null);
}

export function chainCameraIndex(steps: readonly ChainStep[], index: number, admits: ChainAdmits): number {
  let i = index;
  for (let step = steps[i]; step && !Object.prototype.hasOwnProperty.call(step, 'focus') && !step.views; step = steps[i]) {
    const before = chainPredecessorIndex(steps, i, admits);
    if (before === null) break;
    i = before;
  }
  return i;
}

export function chainLastMemberIndex(steps: readonly ChainStep[], index: number, admits: ChainAdmits): number {
  let last = index;
  for (let next = chainSuccessorIndex(steps, last, admits); next != null; next = chainSuccessorIndex(steps, last, admits)) last = next;
  return last;
}

export function stepChainErrors(steps: readonly ChainStep[], prefix = 'seq.steps'): string[] {
  const errors: string[] = [];
  steps.forEach((step, i) => {
    if (!step || typeof step !== 'object' || !('continues' in step)) return;
    const loc = `${prefix}[${i}].continues`;
    if (step.continues !== true) errors.push(`${loc} must be true when present (a plain step simply omits it)`);
    else if (i === 0) errors.push(`${loc} has no step to continue: the first step of the document is always a chain head`);
    else if (stageIdOf(step) !== stageIdOf(steps[i - 1])) errors.push(`${loc} must follow a step of the same stage: a step chain cannot cross a stage boundary`);
    else if (step.isStageThumbnail === true) errors.push(`${loc} cannot be combined with isStageThumbnail: a chain shows one displayed step, so only its head may be the stage cover`);
  });
  return errors;
}

export function stepChainAdmissionErrors(steps: readonly ChainStep[], admits: ChainAdmits) {
  const out: { index: number; key: string; headIndex: number; headKey: string }[] = [];
  steps.forEach((step, index) => {
    if (!stepContinues(step) || !admits(index) || chainPredecessorIndex(steps, index, admits) !== null) return;
    const head = chainHeadIndex(steps, index);
    out.push({ index, key: String(step.key || ''), headIndex: head, headKey: String(steps[head]?.key || '') });
  });
  return out;
}
