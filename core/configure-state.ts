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
import { configureGroupHides } from './configure-hidden.js';
import { markSceneForeign } from './scene-epoch.js';

export function applyCanonicalConfigureState(opts:{baseline?:boolean}={}){
  markSceneForeign();
  clearFaceHighlights();
  const sequence=currentAssemblySource();
  const tab=SURFACES_STATE.configOn?(CONFIGURATION_STATE.cfgPreviewTab?.[String(PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'project')]||''):'';

  if(Array.isArray(MODEL_STATE.cells)){
    MODEL_STATE.cells.forEach(cell=>{
      if(cell&&cell.group&&cell.group.quaternion) cell.group.quaternion.identity();
    });
  }

  if(!MODEL_STATE.registry||typeof MODEL_STATE.registry.forEach!=='function') return;
  const isExcluded=configureGroupHides(sequence,tab,groupsOf);
  const occurrenceOwners=new Map<string,string>();
  MODEL_STATE.registry.forEach((entry,key)=>{
    if(!entry||!Array.isArray(entry.meshes)) return;
    const excluded=isExcluded(key);
    const variantVisible=CURSOR_STATE.previewVariant==null||inVar(entry,CURSOR_STATE.previewVariant);
    const surfaceVisible=!entry.narrationOnly;

    entry.meshes.forEach(mesh=>{
      const userData=mesh.userData||{};
      const seat=userData.seat;
      if(seat&&mesh.position) mesh.position.set(seat.x,seat.y,seat.z);
      if(userData.baseQuat&&mesh.quaternion) mesh.quaternion.copy(userData.baseQuat);
      userData.spun=false;
      userData.timelineRotated=false;

      const cellVi=userData.cellVi!=null?userData.cellVi:(CURSOR_STATE.previewVariant!=null?CURSOR_STATE.previewVariant:entry.vi);
      mesh.visible=surfaceVisible&&!excluded&&variantVisible&&meshInBuild(key,mesh)&&inCell(mesh);
      if(mesh.visible&&!claimOccurrenceSlot(occurrenceOwners,key,cellVi)) mesh.visible=false;
      if(mesh.visible) meshOpacity(mesh,1);
    });
  });
  applySmartObjectsConfigureState(sequence,isExcluded);
  syncConfigureSizing(!opts.baseline&&!!SURFACES_STATE.configOn&&!SURFACES_STATE.introScene);
  ST.needsRender=Math.max(Number(ST.needsRender)||0,2);
}
