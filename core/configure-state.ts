import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { clearFaceHighlights } from './face-highlights.js';
import { inBuild } from './in-build.js';
import { claimOccurrenceSlot } from './instance.js';
import { applySmartObjectsConfigureState } from './smart-objects.js';
import { meshOpacity } from './util.js';
import { syncConfigureSizing } from './configure-sizing.js';
import { syncMembers } from './members.js';
import { configureHides } from './configure-hidden.js';
import { markSceneForeign } from './scene-epoch.js';

export function applyCanonicalConfigureState(opts: { baseline?: boolean } = {}) {
  markSceneForeign();
  clearFaceHighlights();
  const tab = SURFACES_STATE.configOn ? CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'project')] : '';
  MODEL_STATE.cells?.[0]?.group.quaternion.identity();
  if (!MODEL_STATE.registry) return;
  const hides = configureHides(GUIDE_STATE.GUIDE, tab || ''), owners = new Map<string, string>();
  MODEL_STATE.registry.forEach((entry, key) => {
    const visible = !entry.narrationOnly && !hides(key) && inBuild(key) && claimOccurrenceSlot(owners, key);
    for (const mesh of entry.meshes) {
      const { userData } = mesh, { seat } = userData;
      if (seat) mesh.position.set(seat.x, seat.y, seat.z);
      delete userData.compositionDelta;
      if (userData.baseQuat) mesh.quaternion.copy(userData.baseQuat);
      userData.spun = userData.timelineRotated = false;
      mesh.visible = visible;
      if (visible) meshOpacity(mesh, 1);
    }
  });
  applySmartObjectsConfigureState(hides);
  syncConfigureSizing(!opts.baseline && !!SURFACES_STATE.configOn && !SURFACES_STATE.introScene);
  syncMembers();
  MODEL_STATE.BUILD?.exclude?.forEach(key => MODEL_STATE.registry.get(key)?.meshes.forEach(mesh => { mesh.visible = false; }));
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
