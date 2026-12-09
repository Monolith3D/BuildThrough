import * as THREE from 'three';
import { buildOverrides, filterBuildScopedTargets, groupById, sani } from './util.js';
import { ST } from './state.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, modelSlotTarget } from './state-model.js';
import { at, must } from './checked.js';
import type { BuilderRegistryEntry } from './state.js';
import { sequenceUsesStageTimelines, timelineStepMovingTargets } from './stage-timeline.js';
import type { TimelineState, TimelineStep } from './stage-timeline.js';
import { currentAssemblySource } from './assembly-source.js';
import type { AssemblyGroups } from './assembly-source.js';

import { occurrenceSlotIndex, functionalParticipantRepresentative } from './playback-ordering.js';
import type { OccurrencePart } from './playback-ordering.js';
export { occurrenceSlotSignature } from './playback-ordering.js';
interface RotationChainItem { target:string;quaternion:THREE.Quaternion;pivot:THREE.Vector3 }
interface PathGroupCache { sequence:AssemblyGroups|null;registry:Map<string,BuilderRegistryEntry>;revision:number;index:Map<string,string> }
interface HierarchyCache { sequence:AssemblyGroups|null;registry:Map<string,BuilderRegistryEntry>;revision:number;occurrenceSlots:Map<string,readonly string[]>|null;groups:Map<string,{parent?:string|null}>;ancestors:Map<string,string[]>;descendants:Map<string,string[]>|null;atomGroups:Map<string,string[]>|null;memberships:Map<string,string[]> }

export const prep=(r:THREE.Object3D)=>r.traverse(o=>{ if(o instanceof THREE.Mesh&&o.material){ const mesh=o as THREE.Mesh; mesh.material=Array.isArray(mesh.material)?mesh.material.map((m:THREE.Material)=>m.clone()):mesh.material.clone(); } });

export function addCell(vi:number,root:THREE.Object3D){ prep(root); const cell=new THREE.Group(); cell.add(root);
  ST.spreadRoot.add(cell); MODEL_STATE.cells[vi]={group:cell, root}; }

export const occPosKey=(part:OccurrencePart)=>{
  if(part&&part.occId) return String(part.occId);
  const center:number[]=Array.isArray(part.c)?part.c:[0,0,0];
  const matrix:number[]=Array.isArray(part.m)?part.m:[];
  const rotation=[matrix[0],matrix[1],matrix[2],matrix[4],matrix[5],matrix[6]].map(value=>Math.round((value||0)*100)).join(',');
  return sani(part&&part.comp||part&&part.componentId||part&&part.geomId||'part')+'@'+center.map(value=>Math.round((value||0)*10)).join(',')+'@'+rotation;
};

interface OccurrenceSlotIndex { OCCURRENCE_SLOTS:Map<string,readonly string[]>;OCCURRENCE_SLOT_REP:Map<string,string> }

export function indexOccurrenceSlots(registry:Map<string,BuilderRegistryEntry>=MODEL_STATE.registry,into:OccurrenceSlotIndex=modelSlotTarget()){
  const index=occurrenceSlotIndex(registry||new Map());
  into.OCCURRENCE_SLOTS=index.slots;
  into.OCCURRENCE_SLOT_REP=index.representatives;
  return into.OCCURRENCE_SLOTS;
}

export function occurrenceSlotMembers(key:string):string[]{
  const members=MODEL_STATE.OCCURRENCE_SLOTS&&MODEL_STATE.OCCURRENCE_SLOTS.get(key);
  return members ? [...members] : [key];
}

export function occurrenceSlotRepresentative(key:string){
  return MODEL_STATE.OCCURRENCE_SLOT_REP&&MODEL_STATE.OCCURRENCE_SLOT_REP.get(key)||key;
}

export function functionalParticipantKey(target:string,key:string){
  const root=String(target||'').split('#')[0];
  if(!root||MODEL_STATE.registry.has(root)) return occurrenceSlotRepresentative(key);
  return functionalParticipantRepresentative(root,occurrenceSlotRepresentative(key),ancestorsOf(key));
}

export function uniqueOccurrenceSlots(keys:string[]|null|undefined){
  const seen=new Set<string>();
  return (keys||[]).filter(key=>{
    const rep=occurrenceSlotRepresentative(key);
    if(seen.has(rep)) return false;
    seen.add(rep);
    return true;
  });
}

export function claimOccurrenceSlot(owners:Map<string,string>, key:string, cellVi:number|null|undefined){
  const token=occurrenceSlotRepresentative(key)+'@'+String(cellVi==null?'':cellVi);
  const owner=owners.get(token);
  if(owner==null){ owners.set(token,key); return true; }
  return owner===key;
}

let _pathGroupCache:PathGroupCache|null=null;
let _hierarchyCache:HierarchyCache|null=null;
function hierarchyCache(){
  const sequence=currentAssemblySource(), registry=MODEL_STATE.registry, revision=SEQUENCE_STATE.seqRev||0, occurrenceSlots=MODEL_STATE.OCCURRENCE_SLOTS||null;
  if(!_hierarchyCache||_hierarchyCache.sequence!==sequence||_hierarchyCache.registry!==registry||_hierarchyCache.revision!==revision||_hierarchyCache.occurrenceSlots!==occurrenceSlots){
    _hierarchyCache={sequence,registry,revision,occurrenceSlots,groups:new Map((sequence?.groups||[]).map(group=>[group.id,group])),ancestors:new Map(),descendants:null,atomGroups:null,memberships:new Map()};
  }
  return _hierarchyCache;
}
function sourceParentPrefixes(entry:BuilderRegistryEntry){
  const parts=String(entry&&(entry.sourcePath||entry.path)||'').split('+').map(value=>value.trim()).filter(Boolean);
  if(parts.length<2) return [];
  parts.pop();
  const out:string[]=[];
  while(parts.length){ out.push(parts.join('+')); parts.pop(); }
  return out;
}
function groupChain(groupId:string){ const out:string[]=[]; let current:string|null=groupId, guard=0;
  while(current&&guard++<32){ out.push(current); const group=groupById(current); current=group?.parent||null; }
  return out;
}
function commonGroupAncestor(groupIds:string[]){ const groups=[...new Set(groupIds)].filter(Boolean); if(!groups.length) return null;
  const rest=groups.slice(1).map(group=>new Set(groupChain(group)));
  return groupChain(at(groups,0)).find(group=>rest.every(chain=>chain.has(group)))||null;
}
function occurrencePathGroupIndex(){ const sequence=currentAssemblySource(), registry=MODEL_STATE.registry, revision=SEQUENCE_STATE.seqRev||0;
  if(_pathGroupCache&&_pathGroupCache.sequence===sequence&&_pathGroupCache.registry===registry&&_pathGroupCache.revision===revision) return _pathGroupCache.index;
  const candidates=new Map<string,string[]>();
  if(registry&&registry.get) Object.entries(sequence?.roleGroup||{}).forEach(([key,group])=>{
    const entry=registry.get(key); if(!entry||!group) return;
    sourceParentPrefixes(entry).forEach(prefix=>{ const bucket=candidates.get(prefix)||[]; if(!candidates.has(prefix)) candidates.set(prefix,bucket); bucket.push(group); });
  });
  const index=new Map<string,string>(); candidates.forEach((groups,prefix)=>{ const common=commonGroupAncestor(groups); if(common) index.set(prefix,common); });
  _pathGroupCache={sequence,registry,revision,index}; return index;
}
function inferredPathGroup(key:string){ const registry=MODEL_STATE.registry, entry=registry&&registry.get&&registry.get(key); if(!entry) return null;
  const index=occurrencePathGroupIndex();
  for(const prefix of sourceParentPrefixes(entry)){ const group=index.get(prefix); if(group) return group; }
  return null;
}

export function partMaterial(_key?:string):string|null{ return null; }

export function effPose(stage:Partial<TimelineState>|null|undefined,r:string,vi?:number|null,overrides=buildOverrides(stage&&stage.pose)):[number,number,number]{ const token=overrides(r), bp=(token&&stage&&stage.pose)?stage.pose[r+'#'+token]:null;
  const pc=(vi!=null&&stage&&stage.pose)?stage.pose[r+'#'+vi]:null;
  const own=bp||pc||(stage&&stage.pose&&stage.pose[r])||[0,0,0]; const o:[number,number,number]=[at(own,0),at(own,1),at(own,2)];
  ancestorsOf(r).forEach(g=>{ const gp=(stage&&stage.pose&&stage.pose[g])||[0,0,0]; o[0]+=at(gp,0); o[1]+=at(gp,1); o[2]+=at(gp,2); }); return o; }

export function effRotationChain(stage:Partial<TimelineState>|null|undefined,r:string,vi?:number|null,overrides=buildOverrides(stage&&stage.rotation)){
  const rotation=stage&&stage.rotation||{}, pivots=stage&&stage.rotationPivot||{}, token=overrides(r), out:RotationChainItem[]=[];
  const push=(key:string)=>{ const value=rotation[key]; if(Array.isArray(value)&&value.length===4) out.push({target:at(key.split('#'),0),quaternion:new THREE.Quaternion(at(value,0),at(value,1),at(value,2),at(value,3)).normalize(),pivot:new THREE.Vector3(...(pivots[key]||[0,0,0]) as [number,number,number])}); };
  [...ancestorsOf(r)].reverse().forEach(push);
  const own=(token&&rotation[r+'#'+token])?r+'#'+token:(vi!=null&&rotation[r+'#'+vi])?r+'#'+vi:r;
  push(own);
  return out;
}

export function partsFromMotionTargets(targets:Iterable<string>){
  const out=new Set<string>();
  filterBuildScopedTargets(targets).forEach(target=>{
    const base=at(String(target).split('#'),0);
    if(MODEL_STATE.registry.has(base)) out.add(base);
    else descendantParts(base).forEach(key=>out.add(key));
  });
  return [...out];
}

export function movingParts(step:TimelineStep){
  if(sequenceUsesStageTimelines(SEQUENCE_STATE.SEQ)){
    return partsFromMotionTargets(timelineStepMovingTargets(SEQUENCE_STATE.SEQ,SEQUENCE_STATE.SEQ.steps.indexOf(step)));
  }
  const v0=new Set(step.start?.visible||[]), v1=new Set(step.finish?.visible||[]), out:string[]=[], poses0=buildOverrides(step.start?.pose), poses1=buildOverrides(step.finish?.pose);
  const cellMoved=new Set<string>(); [step.start?.pose,step.finish?.pose].forEach(p=>{ if(p) for(const key in p){ const h=key.indexOf('#'); if(h>0) cellMoved.add(key.slice(0,h)); } });
  MODEL_STATE.registry.forEach((e,k)=>{ if(!e.meshes.length) return; const a=v0.has(k), b=v1.has(k); if(!a&&!b) return;
    if(a!==b || cellMoved.has(k) || JSON.stringify(effPose(step.start,k,undefined,poses0))!==JSON.stringify(effPose(step.finish,k,undefined,poses1))) out.push(k); }); return out; }

export function resetCells(){ MODEL_STATE.cells.forEach(c=>{ if(c&&c.group) c.group.quaternion.identity(); }); invalidate(); }

function cachedAncestorsOf(k:string,cache:HierarchyCache){ const known=cache.ancestors.get(k); if(known) return known; const out:string[]=[]; let g=cache.sequence?.roleGroup[k]||null, guard=0;
  if(!g) g=cache.registry.get(k)?.generatedGroup||null;
  if(!g){ const groupedAlternative=occurrenceSlotMembers(k).find(member=>cache.sequence?.roleGroup[member]); g=groupedAlternative&&cache.sequence?must(cache.sequence.roleGroup[groupedAlternative],'role group of '+groupedAlternative):inferredPathGroup(k); }
  while(g&&guard++<32){ out.push(g); const gg=cache.groups.get(g); g=gg?(gg.parent||null):null; } cache.ancestors.set(k,out); return out; }

export function ancestorsOf(k:string){ return cachedAncestorsOf(k,hierarchyCache()); }

function atomGroupIndex(cache:HierarchyCache){
  if(cache.atomGroups) return cache.atomGroups;
  const index=new Map<string,string[]>();
  const chain=(groupId:string)=>{ const out:string[]=[]; let current:string|null|undefined=groupId; const seen=new Set<string>();
    while(current&&cache.groups.has(current)&&!seen.has(current)){ seen.add(current); out.push(current); current=cache.groups.get(current)?.parent||null; }
    return out; };
  (cache.sequence?.groups||[]).forEach(group=>{
    const own=Array.isArray(group.members)?group.members:[];
    if(!own.length) return;
    const groupChain=chain(group.id);
    own.forEach(member=>{ const key=String(member), list=index.get(key);
      if(list){ groupChain.forEach(id=>{ if(!list.includes(id)) list.push(id); }); }
      else index.set(key,[...groupChain]); });
  });
  cache.atomGroups=index;
  return index;
}

export function groupsOf(k:string){
  const cache=hierarchyCache(), known=cache.memberships.get(k);
  if(known) return known;
  const out=[...cachedAncestorsOf(k,cache)];
  (atomGroupIndex(cache).get(k)||[]).forEach(id=>{ if(!out.includes(id)) out.push(id); });
  cache.memberships.set(k,out);
  return out;
}

export function descendantParts(gid:string){ const cache=hierarchyCache();
  if(!cache.descendants){ const descendants=new Map<string,string[]>();
    for(const key of cache.registry.keys()) groupsOf(key).forEach(group=>{ const members=descendants.get(group)||[]; members.push(key); descendants.set(group,members); });
    cache.descendants=descendants; }
  return cache.descendants.get(gid)||[]; }

export function authoredParts(targets:Iterable<string>):string[]{
  const out=new Set<string>();
  for(const target of targets){ const root=at(String(target).split('#'),0);
    if(MODEL_STATE.registry.has(root)) out.add(root);
    else { const members=descendantParts(root); if(members.length) members.forEach(key=>out.add(key)); else out.add(root); } }
  return [...out]; }
export function namesOnlyState(declared:ReadonlySet<string>,target:string):boolean{
  return declared.size>0&&authoredParts([target]).every(key=>declared.has(key)); }

export function invalidate(n?:number){ ST.needsRender=Math.max(ST.needsRender, n||2); if(ST.hooks&&typeof ST.hooks.requestFrame==='function') ST.hooks.requestFrame(); }
