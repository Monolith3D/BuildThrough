import { SETTINGS_STATE } from './state-settings.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { asRecord } from './doc-check.js';
import { currentProjectKey } from './phase-surfaces.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { inBuild } from './in-build.js';
import { cellsSelected, type MatrixConfig } from './matrix-selection-domain.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import type { BuildGuide, Guide } from './guide.js';

interface StageReleaseView { hidden: Set<string>; comingSoon: boolean }

export const isStageReleased = (projectKey: string, stageId: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  asRecord(asRecord(asRecord(settings)?.stageReleases)?.[projectKey])?.[stageId] === true;

type Unreleased = Guide['parts'][number];
export function unreleasedParts(settings: unknown, projectKey: string): Unreleased[] {
  const parts = asRecord(asRecord(settings)?.unreleasedParts)?.[projectKey];
  return Array.isArray(parts) ? parts.filter((part): part is Unreleased => typeof part === 'string' || (Array.isArray(part) && typeof part[0] === 'string' && !!asRecord(part[1]))) : [];
}

export function stageReleaseView(settings: unknown, projectKey: string, stages: Iterable<string>, has: (part: Unreleased) => boolean): StageReleaseView {
  const hidden = new Set([...stages].filter(id => !isStageReleased(projectKey, id, settings)));
  return { hidden, comingSoon: hidden.size > 0 || unreleasedParts(settings, projectKey).some(has) };
}

const inBuildOf = (has: (key: string) => boolean, config: MatrixConfig) => (part: Unreleased): boolean => {
  const [key, cells] = typeof part === 'string' ? [part] : part;
  return (!key.startsWith('occ|') || has(key)) && (!cells || cellsSelected(cells, config));
};

const NOTHING: StageReleaseView = Object.freeze({ hidden: new Set<string>(), comingSoon: false });
let memo: { of: readonly unknown[]; view: StageReleaseView } | null = null;

export function currentStageReleaseView(projectKey: string = currentProjectKey()): StageReleaseView {
  if (localPathsShown()) return NOTHING;
  const settings = SETTINGS_STATE.BUILDER_SETTINGS, review = isLocalReview(), of = [GUIDE_STATE.OPEN, settings, projectKey, review];
  if (memo && of.every((value, i) => value === memo?.of[i])) return memo.view;
  const view = stageReleaseView(settings, projectKey, review ? pages().map(page => page.stage.id) : [], inBuildOf(key => MODEL_STATE.registry.has(key) && inBuild(key), MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}));
  memo = { of, view };
  return view;
}

export const partnerStageReleaseView = (projectKey: string, { pages: own, build }: BuildGuide): StageReleaseView =>
  localPathsShown() ? NOTHING : stageReleaseView(SETTINGS_STATE.BUILDER_SETTINGS, projectKey, isLocalReview() ? own.map(page => page.stage.id) : [], inBuildOf(build.has, build.config));
