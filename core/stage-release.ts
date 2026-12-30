import { SETTINGS_STATE } from './state-settings.ts';
import { GUIDE_STATE, pages } from './state-guide.ts';
import { MODEL_STATE } from './state-model.ts';
import { asRecord } from './doc-check.ts';
import { currentProjectKey } from './state-project.ts';
import { isLocalReview, localPathsShown } from './deploy-flags.ts';
import { buildHas, partsOf } from './in-build.ts';
import { cellsSelected, type MatrixConfig } from './matrix-selection-domain.ts';
import { CONFIGURATION_STATE } from './state-configuration.ts';
import type { BuildGuide, Cells, Guide } from './guide.ts';

interface StageReleaseView { hidden: Set<string>; comingSoon: boolean }

export const isStageReleased = (projectKey: string, stageId: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  asRecord(asRecord(asRecord(settings)?.stageReleases)?.[projectKey])?.[stageId] === true;

export function comesPreassembled(projectKey: string, stageId: string, config: MatrixConfig, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean {
  const cells = asRecord(asRecord(asRecord(asRecord(settings)?.projectPresentation)?.[projectKey])?.preassembledStages)?.[stageId];
  const condition = Object.values(asRecord(cells) ?? {}).every(marks => { const own = asRecord(marks); return !!own && Object.values(own).every(mark => mark === 'need' || mark === 'out'); });
  return !!asRecord(cells) && condition && cellsSelected(cells as Cells, config);
}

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
  return has(key) && (!cells || cellsSelected(cells, config));
};

const NOTHING: StageReleaseView = Object.freeze({ hidden: new Set<string>(), comingSoon: false });
let memo: { of: readonly unknown[]; view: StageReleaseView } | null = null;

export function currentStageReleaseView(projectKey: string = currentProjectKey()): StageReleaseView {
  if (localPathsShown()) return NOTHING;
  const settings = SETTINGS_STATE.BUILDER_SETTINGS, review = isLocalReview(), of = [GUIDE_STATE.OPEN, settings, projectKey, review];
  if (memo && of.every((value, i) => value === memo?.of[i])) return memo.view;
  const view = stageReleaseView(settings, projectKey, review ? pages().map(page => page.stage.id) : [], inBuildOf(partsOf(MODEL_STATE.registry, key => buildHas(MODEL_STATE.BUILD, key)), MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}));
  memo = { of, view };
  return view;
}

export const partnerStageReleaseView = (projectKey: string, { pages: own, build }: BuildGuide): StageReleaseView =>
  localPathsShown() ? NOTHING : stageReleaseView(SETTINGS_STATE.BUILDER_SETTINGS, projectKey, isLocalReview() ? own.map(page => page.stage.id) : [], inBuildOf(build.has, build.config));
