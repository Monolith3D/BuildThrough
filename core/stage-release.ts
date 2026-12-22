import { SETTINGS_STATE } from './state-settings.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { asRecord } from './doc-check.js';
import { currentProjectKey } from './phase-surfaces.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { inBuild } from './in-build.js';

interface StageReleaseView { hidden: Set<string>; comingSoon: boolean }

export const isStageReleased = (projectKey: string, stageId: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  asRecord(asRecord(asRecord(settings)?.stageReleases)?.[projectKey])?.[stageId] === true;

export function unreleasedParts(settings: unknown, projectKey: string): string[] {
  const parts = asRecord(asRecord(settings)?.unreleasedParts)?.[projectKey];
  return Array.isArray(parts) ? parts.filter(part => typeof part === 'string') : [];
}

export function stageReleaseView(settings: unknown, projectKey: string, stages: Iterable<string>, has: (part: string) => boolean): StageReleaseView {
  const hidden = new Set([...stages].filter(id => !isStageReleased(projectKey, id, settings)));
  return { hidden, comingSoon: hidden.size > 0 || unreleasedParts(settings, projectKey).some(has) };
}

const NOTHING: StageReleaseView = Object.freeze({ hidden: new Set<string>(), comingSoon: false });
let memo: { of: readonly unknown[]; view: StageReleaseView } | null = null;

export function currentStageReleaseView(projectKey: string = currentProjectKey()): StageReleaseView {
  if (localPathsShown()) return NOTHING;
  const settings = SETTINGS_STATE.BUILDER_SETTINGS, review = isLocalReview(), of = [GUIDE_STATE.OPEN, settings, projectKey, review];
  if (memo && of.every((value, i) => value === memo?.of[i])) return memo.view;
  const view = stageReleaseView(settings, projectKey, review ? pages().map(page => page.stage.id) : [], key => MODEL_STATE.registry.has(key) && inBuild(key));
  memo = { of, view };
  return view;
}
