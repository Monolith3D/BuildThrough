import * as THREE from 'three';
import { ISO } from './constants.js';
import { at } from './checked.js';
import { cartAtomsAt, cartIndex } from './carts.js';
import { groupMemberIndex, segmentSetMembers } from './stage-timeline.js';

const ORIENTATION_LINK_EXACT_TRANSFORM='identity';
const ORIENTATION_LINK_MIRROR_TRANSFORM='mirror-yz';
const ORIENTATION_LINK_TRANSFORM=ORIENTATION_LINK_MIRROR_TRANSFORM;
type OrientationLinkTransform=typeof ORIENTATION_LINK_EXACT_TRANSFORM|typeof ORIENTATION_LINK_MIRROR_TRANSFORM;

interface ViewGround { face:string;reason?:string }
export interface CameraView { r:number[];f?:number;z?:number;ground?:ViewGround;projection?:'orthographic' }
interface StepCover { views?:Record<string,CameraView|number[]>;focus?:string[] }
interface OrientationLink { stepKey:string;transform:OrientationLinkTransform }
interface RawOrientationLink { stepKey?:string;transform?:string }
interface ViewStep {
  key?:string;_k?:string;id?:string;stageId?:string;group?:string|undefined;stepGroup?:string;
  orientationLink?:RawOrientationLink|null;views?:Record<string,CameraView|number[]>;focus?:string[];
  isStageThumbnail?:boolean;cover?:StepCover|null;
}
interface ViewStepSet { id?:string;name?:string;members?:string[] }
interface ViewTrackSetMember { target?:string;set?:string;setName?:string }
interface ViewSegment {
  stepKey?:string;sets?:ViewStepSet[];tracks?:ViewTrackSetMember[];
  bridgeBefore?:{tracks?:ViewTrackSetMember[]};
}
interface ViewSequence {
  steps?:ViewStep[];groups?:Array<{id?:string;cfgExclude?:boolean}>;
  stageTimelines?:Record<string,{segments?:ViewSegment[]}>;
}
interface FocusCache { revision:number;stepsLength:number;byStep:Map<number,ReadonlySet<string>>;byCover:Map<number,ReadonlySet<string>> }
const focusCache=new WeakMap<object,FocusCache>();

export function hasExplicitStepView(step:ViewStep|null|undefined){
  return !!(step&&step.views&&typeof step.views==='object'&&Object.keys(step.views).some((key)=>step.views?.[key]!=null));
}

export function normalizeOrientationLink(value:unknown):OrientationLink|null{
  if(!value || typeof value!=='object' || Array.isArray(value)) return null;
  const record=value as RawOrientationLink;
  const stepKey=typeof record.stepKey==='string'?record.stepKey.trim():'';
  const transform=record.transform||ORIENTATION_LINK_TRANSFORM;
  if(!stepKey || !isOrientationLinkTransform(transform)) return null;
  return {stepKey,transform};
}

function isOrientationLinkTransform(value:unknown):value is OrientationLinkTransform{
  return value===ORIENTATION_LINK_EXACT_TRANSFORM||value===ORIENTATION_LINK_MIRROR_TRANSFORM;
}

function normalizedView(value:CameraView|number[]|null|undefined){
  const r=Array.isArray(value)?value:(value&&Array.isArray(value.r)?value.r:null);
  if(!r || r.length!==4 || !r.every(Number.isFinite)) return null;
  const q=new THREE.Quaternion().fromArray(r);
  if(q.lengthSq()<1e-12) return null;
  q.normalize();
  const record=!Array.isArray(value)?value:null;
  return {
    q,
    f:record?.f?1:0,
    z:record&&typeof record.z==='number'&&Number.isFinite(record.z)&&record.z>0?record.z:1,
    projection:record?.projection
  };
}

function cameraBasis(dir:THREE.Vector3){
  const f=dir.clone().normalize();
  const r=new THREE.Vector3(0,1,0).cross(f);
  if(r.lengthSq()<1e-8) r.set(1,0,0);
  r.normalize();
  const u=f.clone().cross(r).normalize();
  return new THREE.Matrix4().makeBasis(r,u,f);
}

export function mirrorViewAcrossYZ(value:CameraView|number[]|null|undefined, cameraDir:THREE.Vector3=ISO):CameraView|null{
  const src=normalizedView(value);
  if(!src) return null;

  const objectMirror=new THREE.Matrix4().makeScale(-1,1,1);
  const basis=cameraBasis(cameraDir);
  const screenRightMirror=basis.clone()
    .multiply(new THREE.Matrix4().makeScale(-1,1,1))
    .multiply(basis.clone().invert());
  const sourceRotation=new THREE.Matrix4().makeRotationFromQuaternion(src.q);
  const mirroredRotation=screenRightMirror.multiply(sourceRotation).multiply(objectMirror);
  const q=new THREE.Quaternion().setFromRotationMatrix(mirroredRotation).normalize();
  const ground=Array.isArray(value)?undefined:value?.ground;
  const mirroredGround=ground?{...ground,face:ground.face==='LEFT'?'RIGHT':ground.face==='RIGHT'?'LEFT':ground.face}:undefined;
  return {r:q.toArray(),f:src.f,z:src.z,...(mirroredGround?{ground:mirroredGround}:{}),...(src.projection?{projection:src.projection}:{})};
}

export function stepKey(step:ViewStep|null|undefined){
  if(!step || typeof step!=='object') return '';
  if(typeof step.key==='string'&&step.key.trim()) return step.key.trim();
  return typeof step._k==='string'&&step._k.trim()?step._k.trim():(typeof step.id==='string'?step.id.trim():'');
}

function stepIndexByKey(steps:ViewStep[]|null|undefined, sourceKey:string){
  if(!Array.isArray(steps) || !sourceKey) return -1;
  let found=-1;
  for(let i=0;i<steps.length;i++){
    if(stepKey(steps[i])===sourceKey){
      if(found>=0) return -1;
      found=i;
    }
  }
  return found;
}

function stepStageKey(step:ViewStep|null|undefined){
  if(!step || typeof step!=='object') return '';
  return String(step.stageId||step.group||step.stepGroup||'');
}

export function previousStepInStage(steps:ViewStep[]|null|undefined, stepIdx:number){
  if(!Array.isArray(steps) || !Number.isInteger(stepIdx) || stepIdx<=0 || stepIdx>=steps.length) return -1;
  const stage=stepStageKey(steps[stepIdx]);
  for(let index=stepIdx-1;index>=0;index--){
    if(stepStageKey(steps[index])===stage) return index;
  }
  return -1;
}

export function resolveStepView(steps:ViewStep[]|null|undefined, stepIdx:number, variantId:string|number, visited:Set<number>=new Set()):CameraView|number[]|null{
  return resolveStepViewDetails(steps,stepIdx,variantId,visited)?.view??null;
}

interface ResolvedStepView {
  view:CameraView|number[];
  kind:'explicit'|'inherited'|'link:identity'|'link:mirror-yz';
  sourceIdx:number;
}

export function resolveStepViewDetails(steps:ViewStep[]|null|undefined, stepIdx:number, variantId:string|number, visited:Set<number>=new Set()):ResolvedStepView|null{
  if(!Array.isArray(steps) || !Number.isInteger(stepIdx) || stepIdx<0 || stepIdx>=steps.length) return null;
  if(visited.has(stepIdx)) return null;
  const step=steps[stepIdx];
  if(!step) return null;
  const link=normalizeOrientationLink(step.orientationLink);
  if(!link){
    const views=step.views;
    if(views&&views[variantId]!=null) return {view:views[variantId],kind:'explicit',sourceIdx:stepIdx};
    const previous=previousStepInStage(steps,stepIdx);
    if(previous<0) return null;
    const nextVisited=new Set(visited); nextVisited.add(stepIdx);
    const resolved=resolveStepViewDetails(steps,previous,variantId,nextVisited);
    return resolved?{view:resolved.view,kind:'inherited',sourceIdx:resolved.kind==='inherited'?resolved.sourceIdx:previous}:null;
  }
  const sourceIdx=stepIndexByKey(steps,link.stepKey);
  if(sourceIdx<0 || sourceIdx===stepIdx) return null;
  const status=orientationLinkStatus(steps,stepIdx);
  if(!status.ok||!hasExplicitStepView(steps[sourceIdx])||normalizeOrientationLink(steps[sourceIdx]?.orientationLink)) return null;
  const source=steps[sourceIdx]?.views?.[variantId]??null;
  const view=link.transform===ORIENTATION_LINK_EXACT_TRANSFORM?source:mirrorViewAcrossYZ(source);
  return view==null?null:{view,kind:link.transform===ORIENTATION_LINK_EXACT_TRANSFORM?'link:identity':'link:mirror-yz',sourceIdx};
}

function coverOf(step:ViewStep|null|undefined):StepCover|null{
  const cover=step?.cover;
  return cover&&typeof cover==='object'&&!Array.isArray(cover)?cover:null;
}

export function coverOwnsFocus(step:ViewStep|null|undefined){
  const cover=coverOf(step);
  return !!(cover&&Object.prototype.hasOwnProperty.call(cover,'focus'));
}

export function resolveCoverView(steps:ViewStep[]|null|undefined,stepIdx:number,variantId:string|number):CameraView|number[]|null{
  if(!Array.isArray(steps)||!Number.isInteger(stepIdx)||stepIdx<0||stepIdx>=steps.length) return null;
  const own=coverOf(steps[stepIdx])?.views?.[String(variantId)];
  if(own!=null) return own;
  return resolveStepView(steps,stepIdx,variantId);
}

export function resolveCoverFocus(steps:ViewStep[]|null|undefined,stepIdx:number):string[]{
  if(!Array.isArray(steps)||!Number.isInteger(stepIdx)||stepIdx<0||stepIdx>=steps.length) return [];
  const cover=coverOf(steps[stepIdx]);
  if(cover&&Object.prototype.hasOwnProperty.call(cover,'focus')){
    return Array.isArray(cover.focus)?[...new Set(cover.focus.filter(value=>typeof value==='string'&&value))]:[];
  }
  return resolveStepFocus(steps,stepIdx);
}

export function resolveStepFocus(steps:ViewStep[]|null|undefined, stepIdx:number, cover=false):string[]{
  if(cover) return resolveCoverFocus(steps,stepIdx);
  if(!Array.isArray(steps) || !Number.isInteger(stepIdx) || stepIdx<0 || stepIdx>=steps.length) return [];
  const step=steps[stepIdx];
  if(!step) return [];
  if(Object.prototype.hasOwnProperty.call(step,'focus')){
    return Array.isArray(step.focus)?[...new Set(step.focus.filter(value=>typeof value==='string'&&value))]:[];
  }
  const previous=previousStepInStage(steps,stepIdx);
  return previous<0?[]:resolveStepFocus(steps,previous);
}

function owningStepSegment(sequence:ViewSequence|null|undefined,stepIdx:number):ViewSegment|null{
  const steps=Array.isArray(sequence?.steps)?sequence.steps:[], key=stepKey(steps[stepIdx]);
  if(!key) return null;
  const matches=Object.values(sequence?.stageTimelines||{}).flatMap(stage=>(stage?.segments||[]).filter(segment=>segment?.stepKey===key));
  return matches.length===1?at(matches,0):null;
}

export function stepLocalSets(sequence:ViewSequence|null|undefined,stepIdx:number){
  const segment=owningStepSegment(sequence,stepIdx);
  if(!segment) return [];
  const members=segmentSetMembers(segment as Parameters<typeof segmentSetMembers>[0],sequence as Parameters<typeof segmentSetMembers>[1]), names=new Map<string,string>();
  (segment.sets||[]).forEach(set=>{ if(set?.id&&set.name) names.set(String(set.id),String(set.name)); });
  [...(segment.tracks||[]),...(segment.bridgeBefore?.tracks||[])].forEach(track=>{
    if(track?.set&&track.setName&&!names.has(String(track.set))) names.set(String(track.set),String(track.setName));
  });
  return [...members].map(([id,setMembers])=>({id,name:names.get(id)||id,members:[...setMembers]}));
}

function focusSetMembers(sequence:ViewSequence|null|undefined,stepIdx:number,setId:string):string[]|null{
  const local=stepLocalSets(sequence,stepIdx).find(set=>set.id===setId);
  if(local) return local.members;
  const seq=sequence as Parameters<typeof cartIndex>[0];
  if(!cartIndex(seq).has(setId)) return null;
  const steps=Array.isArray(sequence?.steps)?sequence.steps:[];
  const atoms=groupMemberIndex(sequence as Parameters<typeof groupMemberIndex>[0]);
  return [...new Set(cartAtomsAt(seq,setId,stepKey(steps[stepIdx])).flatMap(atom=>atoms.get(atom)||[atom]))];
}

export function focusOrigin(steps:ViewStep[]|null|undefined,stepIdx:number,cover=false):{kind:'own'|'inherited'|'none';sourceIdx:number}{
  if(!Array.isArray(steps)||!Number.isInteger(stepIdx)||stepIdx<0||stepIdx>=steps.length) return {kind:'none',sourceIdx:-1};
  if(cover&&coverOwnsFocus(steps[stepIdx])) return {kind:'own',sourceIdx:stepIdx};
  let cursor=stepIdx;
  while(cursor>=0){
    const step=steps[cursor];
    if(step&&Object.prototype.hasOwnProperty.call(step,'focus')) return {kind:cursor===stepIdx?'own':'inherited',sourceIdx:cursor};
    cursor=previousStepInStage(steps,cursor);
  }
  return {kind:'none',sourceIdx:-1};
}

export function resolvedFocusSet(sequence:ViewSequence|null|undefined,stepIdx:number,revision=0,cover=false):ReadonlySet<string>{
  if(!sequence||typeof sequence!=='object') return new Set();
  const steps=Array.isArray(sequence.steps)?sequence.steps:[], normalizedRevision=Number.isFinite(Number(revision))?Number(revision):0;
  let cache=focusCache.get(sequence);
  if(!cache||cache.revision!==normalizedRevision||cache.stepsLength!==steps.length){
    cache={revision:normalizedRevision,stepsLength:steps.length,byStep:new Map(),byCover:new Map()};
    focusCache.set(sequence,cache);
  }
  const bucket=cover?cache.byCover:cache.byStep;
  const index=Number.isInteger(stepIdx)?stepIdx:-1, known=bucket.get(index);
  if(known) return known;
  const resolved=new Set<string>();
  resolveStepFocus(steps,index,cover).forEach(value=>{
    if(value.startsWith('set|')) (focusSetMembers(sequence,index,value.slice(4))||[]).forEach(member=>resolved.add(member));
    else resolved.add(value);
  });
  bucket.set(index,resolved);
  return resolved;
}

export function orientationLinkStatus(steps:ViewStep[]|null|undefined, stepIdx:number){
  const step=Array.isArray(steps)?steps[stepIdx]:null;
  const raw=step&&step.orientationLink;
  if(raw==null) return {linked:false,ok:true,sourceIdx:-1,link:null};
  const link=normalizeOrientationLink(raw);
  if(!link) return {linked:true,ok:false,sourceIdx:-1,link:null,reason:'Invalid orientation link'};
  const sourceIdx=stepIndexByKey(steps,link.stepKey);
  if(sourceIdx<0) return {linked:true,ok:false,sourceIdx:-1,link,reason:'Orientation link source is missing or ambiguous'};
  const seen=new Set([stepIdx]); let cursor=sourceIdx;
  while(cursor>=0){
    if(seen.has(cursor)) return {linked:true,ok:false,sourceIdx,link,reason:'Orientation link is circular'};
    seen.add(cursor);
    const nestedStep=steps?.[cursor];
    const nested=normalizeOrientationLink(nestedStep&&nestedStep.orientationLink);
    if(!nested) break;
    cursor=stepIndexByKey(steps,nested.stepKey);
    if(cursor<0) return {linked:true,ok:false,sourceIdx,link,reason:'Orientation link chain has a missing step'};
  }
  if(!hasExplicitStepView(steps?.[sourceIdx])||normalizeOrientationLink(steps?.[sourceIdx]?.orientationLink)) return {linked:true,ok:false,sourceIdx,link,reason:'Orientation link source has no explicit camera'};
  return {linked:true,ok:true,sourceIdx,link};
}
