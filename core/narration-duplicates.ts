import * as THREE from 'three';
import { geometryWindow } from './geometry-window.js';
import type { GeometryWindow } from './geometry-window.js';
import { FRAME_CONTEXT_KIND, frameContextInputFor, frameContextParts } from './frame-context.js';
import type { FrameContextSpec } from './frame-context.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { activeBuild } from './sequence.js';
import { effectiveDimensionValues } from './dimensions.js';
import { descendantParts, effPose, effRotationChain } from './instance.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { setEntryAtoms } from './carts.js';
import { narrationCopyOffset, narrationDuplicateTarget, sampleTimelineState, stepTimelineKey, timelineRecord, sequenceSmartObjects, smartObjectTarget } from './stage-timeline.js';
import type { NarrationDuplicatePattern, TimelineSequence, TimelineState } from './stage-timeline.js';
import type { BuilderRegistryEntry } from './state.js';
import { joinSourceMaterialBuckets, leaveMaterialBuckets } from './materials.js';

const MAX_NARRATION_DUPLICATE_MESHES = 2048;

let registryRevision=0;
export function narrationDuplicateRegistryRevision(){ return registryRevision; }

interface NarrationDuplicateSyncResult {
  patterns:number;
  meshes:number;
  errors:string[];
}

export function narrationDuplicateVisibleInStage(entry:Pick<BuilderRegistryEntry,'narrationOnly'|'narrationStageId'|'sceneAsset'>|null|undefined,stageId:string|null|undefined){
  return !entry?.narrationOnly||(!!stageId&&(!!entry.sceneAsset||entry.narrationStageId===stageId));
}

function cloneMaterial(material:THREE.Material|THREE.Material[]){
  return Array.isArray(material)?material.map(item=>item.clone()):material.clone();
}

function disposeMaterial(material:THREE.Material|THREE.Material[]){
  (Array.isArray(material)?material:[material]).forEach(item=>item.dispose());
}

function removeNarrationRegistryEntries(){
  const targets:string[]=[];
  MODEL_STATE.registry.forEach((entry,key)=>{ if(entry.narrationPatternId) targets.push(key); });
  if(targets.length) registryRevision++;
  targets.forEach(key=>{
    const entry=MODEL_STATE.registry.get(key);
    entry?.meshes.forEach(mesh=>{
      if(mesh.parent) mesh.parent.remove(mesh);
      leaveMaterialBuckets(mesh);
      if(mesh.material) disposeMaterial(mesh.material);
      if(mesh.userData.narrationOwnedGeometry)mesh.geometry.dispose();
    });
    MODEL_STATE.registry.delete(key);
  });
}

export function sourceKeys(seq:TimelineSequence,stageId:string,pattern:NarrationDuplicatePattern){
  if(pattern.sourceTarget.startsWith('set|')){
    const setId=pattern.sourceTarget.slice(4), out=new Set<string>();
    const stage=seq.stageTimelines?.[stageId];
    const segments=(stage?.segments||[]), created=segments.filter(segment=>segment.stepKey===pattern.createdAtStepKey);
    for(const segment of created.length?created:segments){
      for(const set of (segment as unknown as {sets?:{id?:string;name?:string;members?:string[]}[]}).sets||[]){
        if(String(set.id||'')!==setId) continue;
        const members=Array.isArray(set.members)?set.members:setEntryAtoms(seq,set,segment.stepKey);
        const atoms=new Map((seq.groups||[]).map(group=>[group.id,group]));
        members.forEach(member=>{
          const base=String(member||'').split('#')[0]; if(!base) return;
          if(MODEL_STATE.registry.has(base)){ if(!MODEL_STATE.registry.get(base)?.narrationPatternId) out.add(base); return; }
          const atom=atoms.get(base);
          if(atom){ (atom.members||[]).forEach(key=>{ if(MODEL_STATE.registry.has(key)&&!MODEL_STATE.registry.get(key)?.narrationPatternId) out.add(key); }); return; }
          descendantParts(base).forEach(key=>{ if(!MODEL_STATE.registry.get(key)?.narrationPatternId) out.add(key); });
        });
      }
    }
    return [...out].sort();
  }
  if(pattern.sourceTarget==='stage-built'){
    let last=-1;
    seq.steps.forEach((step,index)=>{ if(String(step.stageId||'')===stageId) last=index; });
    if(last<0) return [];
    const state=sampleTimelineState(seq,last,1), out=new Set<string>();
    [...(state&&state.visible?state.visible:[])].forEach(target=>{
      const base=String(target||'').split('#')[0]; if(!base) return;
      if(MODEL_STATE.registry.has(base)){ if(!MODEL_STATE.registry.get(base)?.narrationPatternId) out.add(base); return; }
      descendantParts(base).forEach(key=>{ if(!MODEL_STATE.registry.get(key)?.narrationPatternId) out.add(key); });
    });
    return [...out].sort();
  }
  const direct=MODEL_STATE.registry.get(pattern.sourceTarget);
  if(direct&&!direct.narrationPatternId) return [pattern.sourceTarget];
  return descendantParts(pattern.sourceTarget).filter(key=>!MODEL_STATE.registry.get(key)?.narrationPatternId);
}

function bakedSourceTransform(mesh:THREE.Mesh,key:string,state:TimelineState){
  const cellVi=mesh.userData.cellVi!=null?Number(mesh.userData.cellVi):null;
  const pose=effPose(state,key,cellVi), seat=mesh.userData.seat||mesh.position;
  const position=new THREE.Vector3(Number(seat.x||0),Number(seat.y||0),Number(seat.z||0));
  const rotation=new THREE.Quaternion();
  effRotationChain(state,key,cellVi).forEach(item=>{
    position.sub(item.pivot).applyQuaternion(item.quaternion).add(item.pivot);
    rotation.multiply(item.quaternion);
  });
  position.add(new THREE.Vector3(...pose));
  const base=mesh.userData.baseQuat instanceof THREE.Quaternion?mesh.userData.baseQuat:mesh.quaternion;
  return {position,quaternion:rotation.multiply(base)};
}

function patternLabel(seq:TimelineSequence,pattern:NarrationDuplicatePattern,keys:string[],stageLabel=''){
  if(pattern.sourceTarget==='stage-built') return 'Temporary duplicate · '+(stageLabel||'stage build')+' ×'+pattern.copies;
  const group=seq.groups?.find(item=>item.id===pattern.sourceTarget), firstKey=keys[0], entry=firstKey===undefined?undefined:MODEL_STATE.registry.get(firstKey);
  if(pattern.kind==='context')return 'Context · '+String(group?.name||entry?.name||entry?.comp||pattern.sourceTarget);
  return 'Temporary duplicate · '+String(group?.name||entry?.name||entry?.comp||pattern.sourceTarget)+' ×'+pattern.copies;
}

function clonePatternMeshes(seq:TimelineSequence,stageId:string,pattern:NarrationDuplicatePattern,state:TimelineState,keys:string[],window?:GeometryWindow){
  const target=narrationDuplicateTarget(pattern.id), meshes:THREE.Mesh[]=[], members=new Set<number>();
  keys.forEach(sourceKey=>{
    const entry=MODEL_STATE.registry.get(sourceKey); if(!entry) return;
    entry.meshes.forEach(source=>{
      const cellVi=source.userData.cellVi!=null?Number(source.userData.cellVi):entry.vi;
      if(cellVi!=null) members.add(cellVi);
      const destinations=pattern.destinations?.filter(p=>p.source===sourceKey);
      const placements=destinations?.map(p=>{
        const target=MODEL_STATE.registry.get(p.target);
        const mesh=target?.meshes.find(m=>(m.userData.cellVi??target.vi)===cellVi)??(target?.meshes.length===1?target.meshes[0]:undefined);
        return mesh?bakedSourceTransform(mesh,sourceKey,state):null;
      })??Array.from({length:pattern.copies},(_,i)=>{
        const baked=bakedSourceTransform(source,sourceKey,state);
        baked.position.add(new THREE.Vector3(...narrationCopyOffset(pattern,i+1)));
        return baked;
      });
      for(const baked of placements){
        if(!baked) continue;
        const mesh=source.clone(false);
        mesh.material=cloneMaterial(source.material);
        mesh.position.copy(baked.position);
        mesh.quaternion.copy(baked.quaternion);
        if(window){
          const placement=new THREE.Matrix4().compose(mesh.position,mesh.quaternion,mesh.scale);
          mesh.geometry=geometryWindow(source.geometry,placement,window);
          if(!mesh.geometry.getAttribute('position').count){mesh.geometry.dispose();disposeMaterial(mesh.material);continue;}
        }
        const sources=Array.isArray(source.material)?source.material:[source.material], copies=Array.isArray(mesh.material)?mesh.material:[mesh.material];
        joinSourceMaterialBuckets(sources.map((m,k)=>[m,copies[k] as THREE.Material]));
        mesh.visible=false;
        mesh.userData={
          ...source.userData,
          partKey:target,
          narrationSourceKey:sourceKey,
          ...(window?{narrationOwnedGeometry:true}:{}),
          narrationPatternId:pattern.id,
          seat:mesh.position.clone(),
          baseQuat:mesh.quaternion.clone(),
          faceHighlightOverlays:[],
          faceAppearanceOverlays:[],
          spun:false,
          timelineRotated:false
        };
        source.parent?.add(mesh);
        meshes.push(mesh);
      }
    });
  });
  const registryEntry:BuilderRegistryEntry={
    meshes,
    members:members.size?members:undefined,
    name:patternLabel(seq,pattern,keys,(seq.stageTimelines?.[stageId]?.label)||''),
    narrationOnly:true,
    ...(pattern.buildCells?{buildCells:pattern.buildCells}:{}),
    narrationStageId:stageId,
    narrationPatternId:pattern.id,
    narrationSourceKeys:keys.slice()
  };
  MODEL_STATE.registry.set(target,registryEntry);
  registryRevision++;
  return meshes.length;
}

export function syncNarrationDuplicateRegistry(seq:TimelineSequence|null|undefined=SEQUENCE_STATE.SEQ):NarrationDuplicateSyncResult{
  removeNarrationRegistryEntries();
  const result:NarrationDuplicateSyncResult={patterns:0,meshes:0,errors:[]};
  if(!seq){ setModel('narrationDuplicateErrors', []); return result; }
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    const stage=seq.stageTimelines?.[stageId]; if(!stage) continue;
    for(const pattern of stage.narrationDuplicates||[]){
      const stepIndex=seq.steps.findIndex((step,index)=>stepTimelineKey(step,index)===pattern.createdAtStepKey);
      const keys=sourceKeys(seq,stageId,pattern), record=stepIndex>=0?timelineRecord(seq,stepIndex):null;
      if(!keys.length){ result.errors.push('Narration duplicate '+pattern.id+' cannot resolve '+pattern.sourceTarget); continue; }
      if(!record||record.stageId!==stageId){ result.errors.push('Narration duplicate '+pattern.id+' has no creation step in '+stageId); continue; }
      const sources=new Set(keys);
      (pattern.standsFor||[]).forEach(token=>{
        const entry=MODEL_STATE.registry.get(token);
        if(!entry||entry.narrationOnly) result.errors.push('Narration duplicate '+pattern.id+' stands for '+token+', which is not a real occurrence');
        else if(sources.has(token)) result.errors.push('Narration duplicate '+pattern.id+' stands for '+token+', which is one of the parts it is rendered from');
      });
      const projected=keys.reduce((sum,key)=>sum+(MODEL_STATE.registry.get(key)?.meshes.length||0)*pattern.copies,0);
      if(!projected){ result.errors.push('Narration duplicate '+pattern.id+' has no renderable source meshes'); continue; }
      if(result.meshes+projected>MAX_NARRATION_DUPLICATE_MESHES){
        result.errors.push('Narration duplicate '+pattern.id+' exceeds the '+MAX_NARRATION_DUPLICATE_MESHES+' mesh safety limit');
        continue;
      }
      let window:GeometryWindow|undefined;
      if(pattern.clip){
        const owner=sequenceSmartObjects(seq).find(o=>smartObjectTarget(o.record)===pattern.clip&&o.record.kind===FRAME_CONTEXT_KIND);
        if(!owner){result.errors.push('Context '+pattern.id+' cannot resolve its window '+pattern.clip);continue;}
        const spec=owner.record.context as FrameContextSpec;
        const config={...(CONFIGURATION_STATE.treeCfg||{}),...(activeBuild()?.config||{})} as Record<string,string>;
        const size=effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,config),input=frameContextInputFor(spec,config);
        if(!input)continue;
        window=frameContextParts({...input,build_x:Number(size['build_x']??250),build_y:Number(size['build_y']??250)},spec).region;
      }
      const count=clonePatternMeshes(seq,stageId,pattern,record.bridgeStart,keys,window);
      if(!count){MODEL_STATE.registry.delete(narrationDuplicateTarget(pattern.id));result.errors.push(pattern.clip?'Context '+pattern.id+' has no source triangles in its window':'Narration duplicate '+pattern.id+' has no renderable source placements');continue;}
      result.meshes+=count;
      result.patterns++;
    }
  }
  setModel('narrationDuplicateErrors', result.errors.slice());
  if(result.errors.length) console.warn('[builder] narration duplicate runtime skipped invalid patterns',result.errors);
  return result;
}

export function narrationStepStandsFor(seq:TimelineSequence|null|undefined,index:number,include:(key:string)=>boolean=()=>true):string[]{
  const step=seq?.steps[index];
  if(!seq||!step) return [];
  const key=stepTimelineKey(step,index), stage=seq.stageTimelines?.[String(step.stageId)];
  return [...new Set((stage?.narrationDuplicates??[]).filter(p=>p.createdAtStepKey===key).flatMap(p=>p.standsFor??[]))].filter(include);
}

export function narrationCalloutRows(seq:TimelineSequence|null|undefined,index:number,nameOf:(key:string)=>string=()=>'',configured:(key:string)=>boolean=()=>true):{count:string;name:string;keys:string[]}[]{
  const step=seq?.steps?.[index] as {stageId?:string}|undefined;
  if(!seq||!step) return [];
  const key=stepTimelineKey(seq.steps[index],index), stage=step.stageId?seq.stageTimelines?.[step.stageId]:undefined;
  const segment=(stage?.segments||[]).find(item=>item.stepKey===key) as unknown as {sets?:{id?:string;name?:string}[]}|undefined;
  const rows:{count:string;name:string;keys:string[]}[]=[];
  for(const pattern of stage?.narrationDuplicates||[]){
    if(pattern.createdAtStepKey!==key) continue;
    const target=narrationDuplicateTarget(pattern.id);
    if(!configured(target)) continue;
    const set=pattern.sourceTarget.startsWith('set|')?(segment?.sets||[]).find(item=>String(item.id)===pattern.sourceTarget.slice(4)):undefined;
    const named=/^(\d+)x\s+(.+)$/.exec(String(set?.name||''));
    const name=named?String(named[2]):(String(set?.name||'')||nameOf(target));
    if(!name) continue;
    rows.push({count:pattern.copies+'x',name,keys:[target]});
  }
  return rows;
}
