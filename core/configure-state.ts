import { ST } from './state.ts';
import { CONFIGURATION_STATE } from './state-configuration.ts';
import { SURFACES_STATE } from './state-surfaces.ts';
import { GUIDE_STATE } from './state-guide.ts';
import { MODEL_STATE } from './state-model.ts';
import { PROJECT_STATE } from './state-project.ts';
import { clearFaceHighlights } from './face-highlights.ts';
import { inBuild } from './in-build.ts';
import { claimOccurrenceSlot } from './instance.ts';
import { applySmartObjectsConfigureState } from './smart-objects.ts';
import { putBack } from './meshlib.ts';
import { meshOpacity } from './util.ts';
import { arrangeConfigure } from './build-scene.ts';
import { configureHides } from './configure-hidden.ts';
import { markSceneForeign } from './scene-epoch.ts';

export function applyCanonicalConfigureState(opts: { baseline?: boolean } = {}) {
  markSceneForeign();
  clearFaceHighlights();
  const tab = SURFACES_STATE.configOn ? CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'project')] : '';
  MODEL_STATE.cells?.[0]?.group.quaternion.identity();
  if (!MODEL_STATE.registry) return;
  const hides = configureHides({ guide: GUIDE_STATE.GUIDE, registry: MODEL_STATE.registry }, tab || ''), owners = new Map<string, string>();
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
