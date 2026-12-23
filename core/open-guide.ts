import { pairKeeps, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide } from './guide.js';
import { buildHas } from './in-build.js';
import { copyFits, isCopy } from './copies.js';
import { matrixExclusion } from './matrix-selection-domain.js';
import { isSceneAsset } from './scene-assets.js';
import { sizeShift, sizedSpot, sizeKey } from './parametric-scene.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { setCursor } from './state-cursor.js';
import { GUIDE_STATE, currentPage, setGuide } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { occurrenceRegistryKey } from './util.js';

let opened: readonly unknown[] = [];
export const forgetOpenGuide = (): void => { opened = []; };
export function openGuideOfBuild(): void {
  const { GUIDE: guide } = GUIDE_STATE, now = [guide, MODEL_STATE.BUILD, MODEL_STATE.registry, sizeKey(), JSON.stringify(CONFIGURATION_STATE.cfgSize ?? null)];
  if (now.every((value, i) => value === opened[i])) return;
  opened = now;
  const at = currentPage()?.id ?? '';
  setGuide('OPEN', guide ? new BuildGuide(guide, { config: MODEL_STATE.BUILD?.config ?? CONFIGURATION_STATE.treeCfg ?? {}, has: key => isCopy(key) ? copyFits(key) : MODEL_STATE.registry.has(key) && buildHas(MODEL_STATE.BUILD, key), shift: sizeShift, spot: sizedSpot }) : null);
  setGuide('guideRev', (GUIDE_STATE.guideRev || 0) + 1);
  setCursor('cur', Math.max(0, GUIDE_STATE.OPEN?.find(at)?.index ?? 0));
}

export function guideOfPartner(build: Build, { id, guide, matrix, config, registry }: BuildProject): BuildGuide | null {
  if (!guide) return null;
  const keeps = pairKeeps(build, id), out = new Set([...matrixExclusion(matrix, config).excludedOccurrenceIds].map(occurrenceRegistryKey));
  return new BuildGuide(guide, { config, has: key => { const entry = registry.get(key); return isCopy(key) ? copyFits(key, guide, config) : isSceneAsset(key) || !!entry && !out.has(key) && keeps(entry.occId || key, entry); } });
}
