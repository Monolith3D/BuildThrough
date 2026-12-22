import { ST } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { currentAssemblySource } from './assembly-source.js';
import { clearFaceHighlights } from './face-highlights.js';
import { claimOccurrenceSlot, groupsOf } from './instance.js';
import { meshInBuild } from './sequence.js';
import { applySmartObjectsConfigureState } from './smart-objects.js';
import { inCell, inVar, meshOpacity } from './util.js';
import { syncConfigureSizing } from './configure-sizing.js';
import { onStage, stageContext, syncMembers } from './members.js';
import { configureGroupHides } from './configure-hidden.js';
import { markSceneForeign } from './scene-epoch.js';

export function applyCanonicalConfigureState(opts: { baseline?: boolean } = {}) {
  markSceneForeign();
  clearFaceHighlights();
  const sequence = currentAssemblySource();
  const tab = SURFACES_STATE.configOn ? (CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'project')] || '') : '';
  if (Array.isArray(MODEL_STATE.cells)) for (const cell of MODEL_STATE.cells) cell?.group?.quaternion?.identity();
  if (typeof MODEL_STATE.registry?.forEach !== 'function') return;
  const isExcluded = configureGroupHides(sequence, tab, groupsOf);
  const occurrenceOwners = new Map<string, string>();
  MODEL_STATE.registry.forEach((entry, key) => {
    if (!Array.isArray(entry?.meshes)) return;
    const baseVisible = !entry.narrationOnly && !isExcluded(key) && (CURSOR_STATE.previewVariant == null || inVar(entry, CURSOR_STATE.previewVariant));
    for (const mesh of entry.meshes) {
      const userData = mesh.userData || {}, seat = userData.seat;
      if (seat && mesh.position) mesh.position.set(seat.x, seat.y, seat.z);
      delete userData.compositionDelta;
      if (userData.baseQuat && mesh.quaternion) mesh.quaternion.copy(userData.baseQuat);
      userData.spun = false;
      userData.timelineRotated = false;
      const cellVi = userData.cellVi ?? (CURSOR_STATE.previewVariant ?? entry.vi);
      mesh.visible = baseVisible && meshInBuild(key, mesh) && inCell(mesh) && claimOccurrenceSlot(occurrenceOwners, key, cellVi);
      if (mesh.visible) meshOpacity(mesh, 1);
    }
  });
  applySmartObjectsConfigureState(sequence, isExcluded);
  const configuring = !opts.baseline && !!SURFACES_STATE.configOn && !SURFACES_STATE.introScene;
  const sync = () => {
    syncConfigureSizing(configuring);
    syncMembers();
    return configuring ? stageContext(() => true).replaced : [];
  };
  for (const key of [...(configuring ? onStage(sync) : sync()), ...(MODEL_STATE.BUILD?.exclude ?? [])]) MODEL_STATE.registry.get(key)?.meshes.forEach(mesh => { mesh.visible = false; });
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
