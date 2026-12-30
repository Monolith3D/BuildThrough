import { ST } from './state.ts';
import { SURFACES_STATE } from './state-surfaces.ts';
import { MODEL_STATE } from './state-model.ts';
import { clearFaceHighlights } from './face-highlights.ts';
import { inBuild } from './in-build.ts';
import { claimOccurrenceSlot } from './instance.ts';
import { applySmartObjectsConfigureState } from './smart-objects.ts';
import { putBack } from './meshlib.ts';
import { arrangeConfigure } from './build-scene.ts';
import { openProject } from './build-projects.ts';
import { configureHides } from './configure-hidden.ts';
import { markSceneForeign } from './scene-epoch.ts';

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
    }
  });
  applySmartObjectsConfigureState(hides);
  arrangeConfigure(!opts.baseline && !!SURFACES_STATE.configOn && !SURFACES_STATE.introScene);
  MODEL_STATE.BUILD?.out.forEach(key => MODEL_STATE.registry.get(key)?.meshes.forEach(mesh => { mesh.visible = false; }));
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
