export interface ChainStep {
  continues?: unknown;
  stageId?: unknown;
  isStageThumbnail?: unknown;
  key?: unknown;
  focus?: unknown;
  views?: unknown
}

const stageIdOf = (step: ChainStep | null | undefined): string => String(step?.stageId || '');
const linksBackwards = (steps: readonly ChainStep[], i: number): boolean => i > 0 && steps[i]?.continues === true && stageIdOf(steps[i]) === stageIdOf(steps[i - 1]);

export function chainMemberIndexes(steps: readonly ChainStep[], index: number): number[] {
  let head = index;
  while (linksBackwards(steps, head)) head--;
  const out = [head];
  for (let i = head + 1; linksBackwards(steps, i); i++) out.push(i);
  return out;
}

export function chainCameraIndex(steps: readonly ChainStep[], index: number, admits: (index: number) => boolean): number {
  let holder = index;
  for (let i = index; linksBackwards(steps, i);) {
    if (Object.hasOwn(steps[holder] ?? {}, 'focus') || steps[holder]?.views) break;
    if (admits(--i)) holder = i;
  }
  return holder;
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
