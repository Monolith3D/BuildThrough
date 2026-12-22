import { currentBuild, guideOf, leftOut, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide, type Guide, type GuideBuild } from './guide.js';
import { buildHas, partsOf } from './in-build.js';
import { copyFits, isCopy } from './copies.js';
import { atSize, spotAtSize } from './sizing.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { setCursor } from './state-cursor.js';
import { GUIDE_STATE, currentPage, setGuide } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import type { BuilderRegistryEntry } from './state.js';

function openedFor(guide: Guide, config: Record<string, string>, registry: ReadonlyMap<string, BuilderRegistryEntry>, has: (key: string, entry: BuilderRegistryEntry | undefined) => boolean, size: Pick<GuideBuild, 'size' | 'spot'> = {}): BuildGuide {
  const own = partsOf(registry, has);
  return new BuildGuide(guide, { config, has: key => isCopy(key) ? copyFits(key, guide, config) : own(key), ...size });
}

let opened: readonly unknown[] = [];
export const forgetOpenGuide = (): void => { opened = []; };
export function openGuideOfBuild(): void {
  const { GUIDE: guide } = GUIDE_STATE, now = [guide, MODEL_STATE.BUILD, MODEL_STATE.registry, MATRIX_STATE.SIZES, JSON.stringify(CONFIGURATION_STATE.cfgSize ?? null)];
  if (now.every((value, i) => value === opened[i])) return;
  opened = now;
  const at = currentPage()?.id ?? '', config = MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}, build = currentBuild(config), own = guideOf(build), sized = atSize(build, own, 'picture');
  setGuide('OPEN', guide && openedFor(guide, config, MODEL_STATE.registry, key => buildHas(MODEL_STATE.BUILD, key), { size: sized?.key ? build.size : null, spot: spotAtSize(own, sized) }));
  setGuide('guideRev', (GUIDE_STATE.guideRev || 0) + 1);
  setCursor('cur', Math.max(0, GUIDE_STATE.OPEN?.find(at)?.index ?? 0));
}

export function guideOfPartner(build: Build, project: BuildProject): BuildGuide | null {
  const out = leftOut(build, project);
  return project.guide && openedFor(project.guide, project.config, project.registry, key => !out.has(key));
}
