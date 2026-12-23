import { SETTINGS_STATE } from './state-settings.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { asRecord } from './doc-check.js';
import { currentProjectKey } from './phase-surfaces.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { inBuild } from './in-build.js';
import { cellsSelected } from './matrix-selection-domain.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import type { Guide } from './guide.js';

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

function inOpenBuild(part: Unreleased): boolean {
  const [key, cells] = typeof part === 'string' ? [part] : part, modelled = key.startsWith('occ|');
  return (!modelled || (MODEL_STATE.registry.has(key) && inBuild(key))) && (!cells || cellsSelected(cells, MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}));
}

const NOTHING: StageReleaseView = Object.freeze({ hidden: new Set<string>(), comingSoon: false });
let memo: { of: readonly unknown[]; view: StageReleaseView } | null = null;

export function currentStageReleaseView(projectKey: string = currentProjectKey()): StageReleaseView {
  if (localPathsShown()) return NOTHING;
  const settings = SETTINGS_STATE.BUILDER_SETTINGS, review = isLocalReview(), of = [GUIDE_STATE.OPEN, settings, projectKey, review];
  if (memo && of.every((value, i) => value === memo?.of[i])) return memo.view;
  const view = stageReleaseView(settings, projectKey, review ? pages().map(page => page.stage.id) : [], inOpenBuild);
  memo = { of, view };
  return view;
}
