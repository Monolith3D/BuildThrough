import { ST } from './state.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { MODEL_STATE } from './state-model.js';
import { clearFaceHighlights } from './face-highlights.js';
import { inBuild } from './in-build.js';
import { claimOccurrenceSlot } from './instance.js';
import { applySmartObjectsConfigureState } from './smart-objects.js';
import { putBack } from './meshlib.js';
import { meshOpacity } from './util.js';
import { arrangeConfigure } from './build-scene.js';
import { openProject } from './build-projects.js';
import { configureHides } from './configure-hidden.js';
import { markSceneForeign } from './scene-epoch.js';

export function applyCanonicalConfigureState(opts: { baseline?: boolean } = {}) {
  markSceneForeign();
  clearFaceHighlights();
  MODEL_STATE.cells?.[0]?.group.quaternion.identity();
  if (!MODEL_STATE.registry) return;
  const hides = configureHides(openProject().matrix), owners = new Map<string, string>();
  MODEL_STATE.registry.forEach((entry, key) => {
    const visible = !entry.narrationOnly && !hides(key) && inBuild(key) && claimOccurrenceSlot(owners, key);
    for (const mesh of entry.meshes) {
      putBack(mesh);
      mesh.visible = visible;
      if (visible) meshOpacity(mesh, 1);
    }
  });
  applySmartObjectsConfigureState(hides);
  arrangeConfigure(!opts.baseline && !!SURFACES_STATE.configOn && !SURFACES_STATE.introScene);
  MODEL_STATE.BUILD?.out.forEach(key => MODEL_STATE.registry.get(key)?.meshes.forEach(mesh => { mesh.visible = false; }));
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
