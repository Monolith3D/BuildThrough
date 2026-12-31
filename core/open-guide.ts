import { currentBuild, guideOf, isLeftOut, leftOut, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide, type Guide, type GuideBuild } from './guide.js';
import { buildHas, partsOf } from './in-build.js';
import { isCopy } from './copies.js';
import { hasGuide } from './build-lanes.js';
import { atSize, grownAtSize, spotAtSize } from './sizing.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { setCursor } from './state-cursor.js';
import { GUIDE_STATE, currentPage, setGuide } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';

type GuideSizing = Pick<GuideBuild, 'size' | 'spot' | 'grown' | 'quantities'>;

function guideSizing(build: Build, project: BuildProject): GuideSizing {
  const sized = atSize(build, project, 'picture');
  const dimensions = Object.keys(project.guide?.sizes?.grid ?? {});
  const usesPartnerSize = build.projects.length > 1 && !project.ds?.sizes && !project.sizes && !project.matrix?.dimensions?.length
    && dimensions.length > 0 && dimensions.every(dim => Number.isFinite(build.size[dim]));
  return { quantities: sized?.quantities, size: sized?.key || usesPartnerSize ? build.size : null, spot: spotAtSize(project, sized), grown: grownAtSize(project, sized) };
}

function openedFor(guide: Guide, { matrix, registry }: BuildProject, config: Record<string, string>, has: (key: string) => boolean, sizing: GuideSizing): BuildGuide {
  const own = partsOf(registry, has);
  return new BuildGuide(guide, { config, guided: hasGuide(matrix, config), has: key => isCopy(key) || own(key), ...sizing });
}

let opened: readonly unknown[] = [];
export const forgetOpenGuide = (): void => { opened = []; };
export function openGuideOfBuild(): void {
  const { GUIDE: guide } = GUIDE_STATE, now = [guide, MODEL_STATE.BUILD, MODEL_STATE.registry, MATRIX_STATE.SIZES, JSON.stringify(CONFIGURATION_STATE.cfgSize ?? null)];
  if (now.every((value, i) => value === opened[i])) return;
  opened = now;
  const at = currentPage()?.id ?? '', config = MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}, build = currentBuild(config), own = guideOf(build);
  setGuide('OPEN', guide && openedFor(guide, own, config, key => buildHas(MODEL_STATE.BUILD, key), guideSizing(build, own)));
  setGuide('guideRev', (GUIDE_STATE.guideRev || 0) + 1);
  setCursor('cur', Math.max(0, GUIDE_STATE.OPEN?.find(at)?.index ?? 0));
}

const openedPartners = new WeakMap<Guide, { of: string; registry: BuildProject['registry']; open: BuildGuide }>();
export function guideOfPartner(build: Build, project: BuildProject): BuildGuide | null {
  const { guide, config, registry } = project;
  if (!guide) return null;
  const sizing = guideSizing(build, project), out = leftOut(build, project), of = JSON.stringify([config, sizing.size, sizing.quantities && [...sizing.quantities], registry.size, ...out]), known = openedPartners.get(guide);
  if (known?.of === of && known.registry === registry) return known.open;
  const open = openedFor(guide, project, config, key => !isLeftOut(out, key), sizing);
  openedPartners.set(guide, { of, registry, open });
  return open;
}
