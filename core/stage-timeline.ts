import type { ScopedOperation } from './scoped-operations.js';
import { cartAtomsAt, cartCarriedAtomsAt, cartCarries, cartIndex, invalidateCartCarry, isStableSetEntry, setEntryAtoms, validateCarts, type Cart } from './carts.js';
import { chainSuccessorIndex, stepChainErrors, stepContinues, type ChainAdmits } from './step-chain.js';
import type { BuildConfig } from './build-lanes.js';
import type { CameraView } from './view-link.js';
import type { PhaseName } from './primitives.js';
import { at, must } from './checked.js';
import { ease, screwProgress } from './motion-progress.js';
import { FRAME_CONTEXT_KIND, frameContextSpecProblems } from './frame-context.js';

export const STAGE_TIMELINE_VERSION = 1;
export const SEQUENCE_VERSION = 2;
export const SEQUENCE_FORMAT = 'monolith-sequence-doc-v2';
export const SOURCE_INHERITED_MOTION_MODEL = 'source-inherited-v1';
export const MIN_INTER_STEP_BRIDGE_MS = 500;
export { NARRATION_DUPLICATE_TARGET_PREFIX,narrationDuplicateTarget } from './narration-identity.js';
import { NARRATION_DUPLICATE_TARGET_PREFIX,narrationDuplicateTarget } from './narration-identity.js';
export const MAX_NARRATION_DUPLICATE_COPIES = 32;

type Vector = number[];
type VectorMap = Record<string, Vector>;
export interface TimelineState { visible:string[]; pose:VectorMap; rotation:VectorMap; rotationPivot:VectorMap }
export interface TimelineVisibility { reveal:string[]; hide:string[] }
export interface TrackBehaviors {
  progress?:'linear'|'smooth'|'screw';
  feed?:boolean;
  screwIn?:boolean;
  magazine?:boolean;
  staggerMs?:number;
  spreadMm?:number;
  participantOrder?:string[];
  manualOrder?:boolean;
}
export interface PivotFrame { target:string; point:number[] }
export interface TimelineTrack {
  id:string; target:string; channel:string; startMs:number; durationMs:number;
  from:unknown; to:unknown; mid?:unknown; pivot?:unknown; pivotFrame?:PivotFrame; behaviors?:TrackBehaviors;
  set?:string;
  setName?:string;
  calloutOwner?:string;
  xf?:string;
  slotSet?:string;
}
interface StepBehaviors { staggerMs?:number; order?:string[]; manualOrder?:boolean; staggerInside?:string[] }
export interface TimelineItem { durationMs:number; visibility:TimelineVisibility; tracks:TimelineTrack[] }
export interface TimelineBridge extends TimelineItem { kind:'bridge' }
export interface StepSet { id:string; name?:string; members?:string[] }
export interface TimelineSegment extends TimelineItem {
  kind:'step'; stepKey:string; behaviors:StepBehaviors; focusEffective:string[]; bridgeBefore?:TimelineBridge;
  sets?:StepSet[];
}
export interface NarrationDuplicatePattern {
  kind?:'context';
  buildCells?:import('./scene-assets.js').SceneCells;
  clip?:string;
  id:string;
  sourceTarget:string;
  createdAtStepKey:string;
  copies:number;
  offset:[number,number,number];
  columns?:number;
  rowOffset?:[number,number,number];
  slot?:number;
  destinations?:{source:string;target:string}[];
  standsFor?:string[];
}
export interface SmartStepStateTimed { state:string; startMs?:number; durationMs?:number }
export type SmartStepState=string|SmartStepStateTimed;
export function smartStepStateId(value:SmartStepState|null|undefined):string{
  if(typeof value==='string') return value;
  return value&&typeof value==='object'&&typeof value.state==='string'?value.state:'';
}
export function smartStepStateTiming(value:SmartStepState|null|undefined):{startMs:number;durationMs:number}|null{
  if(!value||typeof value!=='object') return null;
  const start=typeof value.startMs==='number'&&Number.isFinite(value.startMs)?Math.max(0,value.startMs):0;
  const duration=typeof value.durationMs==='number'&&Number.isFinite(value.durationMs)&&value.durationMs>0?value.durationMs:null;
  return duration==null&&!(typeof value.startMs==='number')?null:{startMs:start,durationMs:duration??0};
}
export interface SmartObjectRecord {
  role?:'build'|'narration';
  buildCells?:import('./scene-assets.js').SceneCells;
  id:string;
  kind:string;
  descriptor:string;
  initialState:string;
  stepStates:Record<string,SmartStepState>;
  represents?:string[];
  context?:unknown;
}
export interface TimelineStage {
  version:number; id:string; label:string; initial:TimelineState; segments:TimelineSegment[]; motionModel?:string;
  narrationDuplicates?:NarrationDuplicatePattern[];
  smartObjects?:SmartObjectRecord[];
}
interface LegacyAnimation { duration?:number; delay?:number; stagger?:number; staggerGroups?:boolean }
export interface TimelineStep {
  key?:string; _k?:string; _ins?:string; id?:string; title?:string; desc?:string; phase?:PhaseName|undefined;
  group?:string|undefined; stepGroup?:string; stageId?:string;
  continues?:true;
  focus?:string[]; start?:Partial<TimelineState>; finish?:Partial<TimelineState>;
  anim?:LegacyAnimation; order?:string[]; orderManual?:boolean; staggerIn?:string[]|undefined; motion?:unknown;
  views?:Record<string,CameraView|number[]>;
  orientationLink?:{stepKey:string;transform:'identity'|'mirror-yz'};
  when?:{options?:Record<string,string|string[]>;configs?:BuildConfig[]};
  bCell?:Record<string,boolean|0|1>; vCell?:Record<string,boolean|0|1>;
  autoIns?:boolean; isStageThumbnail?:boolean; faceHighlights?:unknown[]; scopedOperations?:ScopedOperation[];
  inspection?:boolean;
  borrowed?:boolean;
  inspectionTargets?:string[];
  stateTargets?:string[];
  cover?:{views?:Record<string,{r:number[];f?:number;z?:number;projection?:'orthographic'}>;focus?:string[]};
  coh?:boolean; internalWorkflow?:string;
}
export interface TimelineGroup {
  id:string; name?:string; parent?:string|null; spread?:number; cfgExclude?:boolean; cfgExcludeTabs?:string[]; bomExclude?:boolean; screws?:boolean;
  members?:string[];
}
export interface SequenceAuthority {
  version:1; authoring:'sequence'; migratedFrom?:string; joinGraphRev?:number;
  stages?:Record<string,{joinGraphRev:number}>;
}
export function sizeTableStages(seq:Pick<TimelineSequence,'authority'|'stageOrder'|'stageTimelines'>,graphRev:number):Set<string>{
  const authority=seq.authority, all=Object.keys(seq.stageTimelines||{});
  if(authority?.joinGraphRev===graphRev) return new Set(all);
  return new Set(all.filter(id=>authority?.stages?.[id]?.joinGraphRev===graphRev));
}
export interface TimelineSequence {
  timelineVersion?:number; stageOrder?:string[]; stageTimelines?:Record<string,TimelineStage>; steps:TimelineStep[];
  subassembly?:string; unit?:string; groups:TimelineGroup[]; roleGroup:Record<string,string>; faceGroups?:unknown;
  authority?:SequenceAuthority;
  covers?:Record<string,string>[];
  xforms?:Record<string,string>;
  carts?:Cart[];
}
export type HydratedTimelineSequence=TimelineSequence;
export interface TimelineRecord {
  stage:TimelineStage; stageId:string; stageIndex:number; documentIndex:number; segment:TimelineSegment;
  readonly bridgeStart:TimelineState; readonly bridgeFinish:TimelineState;
  readonly start:TimelineState; readonly finish:TimelineState;
  carryTracks?:TimelineTrack[]; carryBridgeTracks?:TimelineTrack[];
}
interface CompiledTimeline {
  byStepKey:Map<string,TimelineRecord>; byIndex:Map<number,TimelineRecord>;
  records?:TimelineRecord[];
  documentFirstAppearance?:Map<string,number>;
  visibleAt?:(record:TimelineRecord)=>TimelineVisibleBoundaries|null;
}
export interface TimelineVisibleBoundaries { readonly bridgeStart:readonly string[]; readonly bridgeFinish:readonly string[]; readonly start:readonly string[]; readonly finish:readonly string[] }

const LEGACY_STEP_MOTION_FIELDS = [
  'start', 'finish', 'anim', 'order', 'orderManual', 'staggerIn', 'motion'
];

function clone<T>(value:T):T { return value == null ? value : JSON.parse(JSON.stringify(value)) as T; }
function number(value:unknown, fallback=0){ return typeof value==='number' && Number.isFinite(value) ? value : fallback; }
function vec3(value:unknown):Vector { return Array.isArray(value) && value.length===3 ? value.map(v=>number(v,0)) : [0,0,0]; }
function quat(value:unknown):Vector { return Array.isArray(value) && value.length===4 ? value.map((v,i)=>number(v,i===3?1:0)) : [0,0,0,1]; }
function same(a:unknown,b:unknown){ return JSON.stringify(a)===JSON.stringify(b); }
function unique(values:unknown):string[] { return [...new Set((Array.isArray(values)?values:[]).filter((v):v is string=>typeof v==='string'&&!!v))]; }
function inheritedFocus(step:TimelineStep|undefined,previous:string[]=[]){
  return step&&Object.prototype.hasOwnProperty.call(step,'focus')?unique(step.focus):unique(previous);
}

export function stepTimelineKey(step:TimelineStep|null|undefined, index=0){
  return String(step&&(
    step.key || step._k || step._ins || step.id
  ) || ('step_'+(index+1)));
}

function shortHash(value:unknown){
  let h=2166136261;
  for(const ch of String(value||'')){ h^=ch.charCodeAt(0); h=Math.imul(h,16777619); }
  return (h>>>0).toString(36).slice(0,6);
}

export const SMART_OBJECT_RESERVED_KINDS=new Set(['occ','set','unit','tmpdup']);
export function smartObjectTarget(record:Pick<SmartObjectRecord,'kind'|'id'>){ return String(record.kind||'')+'|'+String(record.id||''); }
export function sequenceSmartObjects(seq:TimelineSequence|null|undefined){
  const out:{stageId:string;record:SmartObjectRecord}[]=[];
  if(!seq) return out;
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    for(const record of seq.stageTimelines?.[stageId]?.smartObjects||[]) out.push({stageId,record});
  }
  return out;
}
export function smartObjectTargets(seq:TimelineSequence|null|undefined){
  return new Set(sequenceSmartObjects(seq).map(item=>smartObjectTarget(item.record)));
}
export function smartRepresentsTokenProblem(token:unknown):string|null{
  if(typeof token!=='string'||!token.startsWith('occ|')||token.length===4||token.includes('#')) return 'accepts occ| occurrence ids only - the stand-in covers real parts, never a copy, a set, a cart or an atom';
  return null;
}
export function smartRepresentationOverlaps(seq:TimelineSequence){
  const owners=new Map<string,string[]>();
  for(const {record} of sequenceSmartObjects(seq)){
    const target=smartObjectTarget(record);
    for(const occurrence of new Set(Array.isArray(record.represents)?record.represents:[])){
      const list=owners.get(occurrence)||[];
      list.push(target); owners.set(occurrence,list);
    }
  }
  const shared=[...owners].filter(([,targets])=>targets.length>1);
  const out:{stepKey:string;occurrence:string;targets:string[]}[]=[];
  if(!shared.length) return out;
  visitTimelineStages(seq,record=>{
    const visible=new Set(record.finish.visible||[]);
    for(const [occurrence,targets] of shared){
      const shown=targets.filter(target=>visible.has(target));
      if(shown.length>1) out.push({stepKey:record.segment.stepKey,occurrence,targets:shown.sort()});
    }
  });
  return out;
}

export function narrationCopyOffset(pattern:Pick<NarrationDuplicatePattern,'offset'|'columns'|'rowOffset'|'slot'>,copyIndex:number):[number,number,number]{
  const o=pattern.offset;
  if(!pattern.columns||pattern.columns<1) return [o[0]*copyIndex,o[1]*copyIndex,o[2]*copyIndex];
  const position=(pattern.slot&&pattern.slot>0?pattern.slot:1)+copyIndex-1, col=position%pattern.columns, row=Math.floor(position/pattern.columns), r=pattern.rowOffset||[0,0,0];
  return [o[0]*col+r[0]*row,o[1]*col+r[1]*row,o[2]*col+r[2]*row];
}
export function isNarrationDuplicateTarget(target:unknown){ return typeof target==='string'&&target.startsWith(NARRATION_DUPLICATE_TARGET_PREFIX); }
export function narrationDuplicatePattern(seq:TimelineSequence|null|undefined,target:unknown){
  if(!seq||!isNarrationDuplicateTarget(target)) return null;
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    const stage=seq.stageTimelines?.[stageId];
    const pattern=(stage?.narrationDuplicates||[]).find(item=>narrationDuplicateTarget(item.id)===target);
    if(pattern) return {stageId,stage,pattern};
  }
  return null;
}

function stageSlug(label:unknown){
  const base=String(label||'Assembly').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,42)||'assembly';
  return 'stage_'+base+'_'+shortHash(label||'Assembly');
}

function stateOf(raw:Partial<TimelineState>|null|undefined):TimelineState{
  return {
    visible:unique(raw&&raw.visible),
    pose:clone(raw&&raw.pose||{}),
    rotation:clone(raw&&raw.rotation||{}),
    rotationPivot:clone(raw&&raw.rotationPivot||{})
  };
}

const groupMemberCache=new WeakMap<TimelineSequence,Map<string,string[]>>();
export function groupMemberIndex(seq:TimelineSequence|null|undefined){
  const cached=seq&&groupMemberCache.get(seq);
  if(cached) return cached;
  const index=new Map<string,string[]>();
  const groups=Array.isArray(seq&&seq.groups)?(seq as TimelineSequence).groups:[];
  const byId=new Map(groups.map(group=>[group.id,group]));
  const add=(groupId:string,key:string)=>{ const list=index.get(groupId); if(list){ if(!list.includes(key)) list.push(key); } else index.set(groupId,[key]); };
  const chain=(groupId:string)=>{ const out:string[]=[]; let current=groupId; const seen=new Set<string>();
    while(current&&byId.has(current)&&!seen.has(current)){ seen.add(current); out.push(current); current=String(byId.get(current)?.parent||''); }
    return out; };
  groups.forEach(group=>{ (Array.isArray(group.members)?group.members:[]).forEach(member=>chain(group.id).forEach(id=>add(id,String(member)))); });
  Object.entries((seq&&seq.roleGroup)||{}).forEach(([key,groupId])=>chain(String(groupId)).forEach(id=>add(id,key)));
  if(seq) groupMemberCache.set(seq,index);
  return index;
}

export function segmentSetMembers(segment:Partial<TimelineSegment>|null|undefined,seq?:TimelineSequence|null){
  const map=new Map<string,string[]>();
  if(!segment||typeof segment!=='object') return map;
  const atoms=seq?groupMemberIndex(seq):null;
  const resolve=(member:string)=>atoms&&atoms.has(member)?(atoms.get(member) as string[]):[member];
  (Array.isArray(segment.sets)?segment.sets:[]).forEach(set=>{ if(set&&set.id) map.set(String(set.id),[...new Set(setEntryAtoms(seq,set,segment.stepKey).flatMap(member=>resolve(String(member))))]); });
  [...(segment.tracks||[]),...((segment.bridgeBefore&&segment.bridgeBefore.tracks)||[])].forEach(track=>{
    if(!track||!track.set||typeof track.target!=='string') return;
    const list=map.get(String(track.set));
    if(list){ if(!list.includes(track.target)) list.push(track.target); }
    else map.set(String(track.set),[track.target]);
  });
  return map;
}

type VisibilityExpander=(target:string,stepKey?:string|null)=>string[];
const visibilityExpanderCache=new WeakMap<TimelineSequence,{expand:VisibilityExpander;carts:unknown}>();
export function makeVisibilityExpander(seq:TimelineSequence|null|undefined){
  const cached=seq&&visibilityExpanderCache.get(seq);
  if(cached&&cached.carts===cartIndex(seq)) return cached.expand;
  const groups=Array.isArray(seq&&seq.groups)?(seq as TimelineSequence).groups:[], byId=new Map(groups.map(group=>[group.id,group]));
  const stepSets=new Map<string,string[]>(), stableIds=new Set<string>();
  Object.values((seq&&seq.stageTimelines)||{}).forEach(stage=>((stage&&stage.segments)||[]).forEach(segment=>{
    (Array.isArray(segment.sets)?segment.sets:[]).forEach(set=>{ if(set&&set.id&&isStableSetEntry(set)) stableIds.add(String(set.id)); });
    segmentSetMembers(segment,seq).forEach((list,id)=>{
      if(stableIds.has(id)) return;
      const existing=stepSets.get(id);
      if(existing) list.forEach(member=>{ if(!existing.includes(member)) existing.push(member); });
      else stepSets.set(id,[...list]);
    });
  }));
  const members=groupMemberIndex(seq);
  const cartMembers=(cartId:string,stepKey?:string|null)=>[...new Set(cartAtomsAt(seq,cartId,stepKey).flatMap(atom=>members.get(atom)||[atom]))];
  const knownCarts=cartIndex(seq);
  const expand=(target:string,stepKey?:string|null)=>{
    if(target.startsWith('set|')){
      const id=target.slice(4);
      if(stableIds.has(id)) return cartMembers(id,stepKey);
      if(stepSets.has(id)) return stepSets.get(id) as string[];
      return knownCarts.has(id)?cartMembers(id,stepKey):[];
    }
    return byId.has(target)?(members.get(target)||[]):[target];
  };
  if(seq) visibilityExpanderCache.set(seq,{expand,carts:knownCarts});
  return expand;
}

function expandVisibleList(list:string[]|null|undefined,expand:VisibilityExpander,stepKey?:string|null){
  return [...new Set(unique(list).flatMap(target=>expand(target,stepKey)))];
}

function applyVisibility(state:TimelineState, visibility:Partial<TimelineVisibility>|null|undefined, expand:VisibilityExpander, stepKey?:string|null){
  if(!visibility?.reveal?.length&&!visibility?.hide?.length&&state.visible) return;
  const visible=new Set(state.visible||[]);
  unique(visibility&&visibility.reveal).forEach(key=>expand(key,stepKey).forEach(member=>visible.add(member)));
  unique(visibility&&visibility.hide).forEach(key=>expand(key,stepKey).forEach(member=>visible.delete(member)));
  state.visible=[...visible];
}

let pivotResolver:((frame:PivotFrame)=>number[]|null)|null=null;
export function setTimelinePivotResolver(resolve:((frame:PivotFrame)=>number[]|null)|null){ pivotResolver=resolve; }
function trackPivot(track:Pick<TimelineTrack,'pivot'|'pivotFrame'>):Vector{
  const resolved=track.pivotFrame&&pivotResolver?pivotResolver(track.pivotFrame):null;
  return resolved?vec3(resolved):vec3(track.pivot);
}

type ChannelField='pose'|'rotation'|'rotationPivot';
function sameVector(a:unknown,b:readonly number[]){
  return Array.isArray(a)&&a.length===b.length&&a.every((value,index)=>value===b[index]);
}
function setChannel(state:TimelineState,field:ChannelField,key:string,value:Vector){
  const map=state[field];
  if(Object.hasOwn(map,key)&&sameVector(map[key],value)) return;
  if(Object.isFrozen(map)) state[field]={...map};
  state[field][key]=value;
}

function applyTrackEnd(state:TimelineState, track:TimelineTrack|null|undefined){
  if(!track||!track.target) return;
  if(track.channel==='translation') setChannel(state,'pose',track.target,vec3(track.to));
  else if(track.channel==='rotation'){
    setChannel(state,'rotation',track.target,quat(track.to));
    setChannel(state,'rotationPivot',track.target,trackPivot(track));
  }
}

function materializeMissingTrackSources(state:TimelineState,item:Partial<TimelineItem>|null|undefined){
  [...(item&&item.tracks||[])].sort((a,b)=>number(a&&a.startMs,0)-number(b&&b.startMs,0)).forEach(track=>{
    if(!track||!track.target) return;
    if(track.channel==='translation'){
      if(!Object.hasOwn(state.pose,track.target)||number(track.startMs,0)<=0) setChannel(state,'pose',track.target,vec3(track.from));
    }else if(track.channel==='rotation'&&!Object.hasOwn(state.rotation,track.target)){
      setChannel(state,'rotation',track.target,quat(track.from));
      setChannel(state,'rotationPivot',track.target,trackPivot(track));
    }
  });
  return state;
}

function applyItemEnd(state:TimelineState, item:Partial<TimelineItem>|null|undefined, expand:VisibilityExpander, stepKey?:string|null){
  applyVisibility(state,item&&item.visibility,expand,stepKey);
  [...(item&&item.tracks||[])].sort((a,b)=>number(a&&a.startMs,0)-number(b&&b.startMs,0)).forEach(track=>applyTrackEnd(state,track));
  return state;
}

function visibilityDelta(from:string[]|undefined,to:string[]|undefined):TimelineVisibility{
  const a=new Set(from||[]), b=new Set(to||[]);
  return {
    reveal:[...b].filter(key=>!a.has(key)),
    hide:[...a].filter(key=>!b.has(key))
  };
}

function translationTracks(fromPose:VectorMap|undefined,toPose:VectorMap|undefined,prefix:string,durationMs:unknown):TimelineTrack[]{
  const tracks:TimelineTrack[]=[];
  const keys=new Set([...Object.keys(fromPose||{}),...Object.keys(toPose||{})]);
  keys.forEach(target=>{
    const from=vec3(fromPose&&fromPose[target]), to=vec3(toPose&&toPose[target]);
    if(same(from,to)) return;
    tracks.push({
      id:prefix+'_move_'+shortHash(target), target, channel:'translation',
      startMs:0, durationMs:Math.max(1,number(durationMs,500)), from, to
    });
  });
  return tracks;
}

function legacyBehaviors(step:TimelineStep|null|undefined):StepBehaviors{
  const behavior:StepBehaviors={};
  const staggerMs=Math.max(0,number(step&&step.anim&&step.anim.stagger,0));
  if(staggerMs) behavior.staggerMs=staggerMs;
  if(Array.isArray(step?.order)&&step.order.length) behavior.order=unique(step.order);
  if(step&&step.orderManual) behavior.manualOrder=true;
  if(Array.isArray(step?.staggerIn)&&step.staggerIn.length) behavior.staggerInside=unique(step.staggerIn);
  return behavior;
}

function migrateStepBehaviorsToTransforms(seq:TimelineSequence){
  const groupById=new Map((seq.groups||[]).map(group=>[group.id,group]));
  Object.values(seq.stageTimelines||{}).forEach(stage=>(stage.segments||[]).forEach(segment=>{
    const legacy=segment.behaviors||{}, staggerMs=Math.max(0,number(legacy.staggerMs,0));
    const magazineTargets=new Set(unique(legacy.staggerInside));
    if(magazineTargets.size){
      const bundles=new Map<string,TimelineTrack[]>();
      (segment.tracks||[]).forEach(track=>{
        const key=[track.target,number(track.startMs,0),number(track.durationMs,1)].join('|'), bundle=bundles.get(key)||[];
        bundle.push(track); bundles.set(key,bundle);
      });
      bundles.forEach(tracks=>{
        const target=at(String(tracks[0]?.target||'').split('#'),0);
        if(!magazineTargets.has(target)) return;
        const spread=Math.max(0,number(groupById.get(target)?.spread,0));
        tracks.forEach(track=>{
          track.behaviors=track.behaviors||{};
          if(track.behaviors.staggerMs==null) track.behaviors.staggerMs=staggerMs;
          if(track.behaviors.magazine==null) track.behaviors.magazine=true;
          if(track.behaviors.spreadMm==null&&spread>0) track.behaviors.spreadMm=spread;
        });
      });
    }
    segment.behaviors={};
  }));
}

function bridgeFromStates(from:TimelineState,to:TimelineState,durationMs:unknown,prefix:string):TimelineBridge{
  const visibility=visibilityDelta(from.visible,to.visible);
  const changedPose=!same(from.pose||{},to.pose||{});
  const requested=typeof durationMs==='number'&&Number.isFinite(durationMs)?Math.max(0,durationMs):(changedPose||visibility.reveal.length||visibility.hide.length?500:0);
  return {
    kind:'bridge',
    durationMs:requested,
    visibility,
    tracks:translationTracks(from.pose,to.pose,prefix,Math.max(1,requested))
  };
}

export function normalizeStageBridgeDurations(seq:TimelineSequence){
  if(!sequenceUsesStageTimelines(seq)) return seq;
  Object.values(seq.stageTimelines||{}).forEach(stage=>{
    (stage.segments||[]).forEach((segment,index)=>{
      const bridge=segment.bridgeBefore||{kind:'bridge' as const,durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]};
      if(index===0){
        segment.bridgeBefore=bridge;
        return;
      }
      bridge.durationMs=Math.max(MIN_INTER_STEP_BRIDGE_MS,number(bridge.durationMs,0));
      segment.bridgeBefore=bridge;
    });
  });
  invalidateStageTimeline(seq);
  return seq;
}

function segmentFromStep(step:TimelineStep,index:number):TimelineSegment{
  const start=stateOf(step&&step.start), finish=stateOf(step&&step.finish);
  const durationMs=Math.max(1,number(step&&step.anim&&step.anim.duration,500));
  const key=stepTimelineKey(step,index);
  return {
    kind:'step', stepKey:key, durationMs,
    visibility:visibilityDelta(start.visible,finish.visible),
    tracks:translationTracks(start.pose,finish.pose,key,durationMs),
    behaviors:legacyBehaviors(step),
    focusEffective:unique(step&&step.focus)
  };
}

export function sequenceUsesStageTimelines(seq:TimelineSequence|null|undefined):seq is TimelineSequence & {timelineVersion:1;stageTimelines:Record<string,TimelineStage>}{
  return !!(seq && seq.timelineVersion===STAGE_TIMELINE_VERSION && seq.stageTimelines && typeof seq.stageTimelines==='object');
}

export function synchronizeStageFocus(seq:TimelineSequence){
  if(!sequenceUsesStageTimelines(seq)) return seq;
  const stepsByKey=new Map((seq.steps||[]).map((step,index)=>[stepTimelineKey(step,index),step]));
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    const stage=seq.stageTimelines&&seq.stageTimelines[stageId]; if(!stage) continue;
    let inherited:string[]=[];
    for(const segment of stage.segments||[]){
      inherited=inheritedFocus(stepsByKey.get(segment.stepKey),inherited);
      segment.focusEffective=inherited.slice();
    }
  }
  return seq;
}

export function migrateSequenceToStageTimelines(source:Partial<TimelineSequence>|null|undefined):TimelineSequence{
  const seq=clone(source||{}) as TimelineSequence;
  if(!Array.isArray(seq.steps)) seq.steps=[];
  if(sequenceUsesStageTimelines(seq)) return canonicalSequence(seq);

  const stages:Record<string,TimelineStage>={}, stageOrder:string[]=[], previousByStage=new Map<string,TimelineState>(), focusByStage=new Map<string,string[]>();
  seq.steps.forEach((step,index)=>{
    const label=String(step.group||step.stepGroup||'Assembly');
    const stageId=String(step.stageId||stageSlug(label));
    step.stageId=stageId;
    if(!stages[stageId]){
      stages[stageId]={
        version:STAGE_TIMELINE_VERSION,
        id:stageId,
        label,
        initial:stateOf(step.start),
        segments:[]
      };
      stageOrder.push(stageId);
      previousByStage.set(stageId,stateOf(step.start));
      focusByStage.set(stageId,[]);
    }
    const start=stateOf(step.start), previous=previousByStage.get(stageId)||stateOf(start);
    const segment=segmentFromStep(step,index);
    const focus=inheritedFocus(step,focusByStage.get(stageId));
    segment.focusEffective=focus;
    segment.bridgeBefore=bridgeFromStates(previous,start,step&&step.anim&&step.anim.delay,segment.stepKey+'_bridge');
    stages[stageId].segments.push(segment);
    previousByStage.set(stageId,stateOf(step.finish));
    focusByStage.set(stageId,focus);
  });
  seq.timelineVersion=STAGE_TIMELINE_VERSION;
  seq.stageOrder=stageOrder;
  seq.stageTimelines=stages;
  return canonicalSequence(seq);
}

export function canonicalSequence(source:Partial<TimelineSequence>|null|undefined):TimelineSequence{
  const seq=clone(source||{}) as TimelineSequence;
  if(!sequenceUsesStageTimelines(seq)) return migrateSequenceToStageTimelines(seq);
  seq.timelineVersion=STAGE_TIMELINE_VERSION;
  if(!Array.isArray(seq.stageOrder)) seq.stageOrder=Object.keys(seq.stageTimelines||{});
  normalizeStageBridgeDurations(seq);
  migrateStepBehaviorsToTransforms(seq);
  (seq.steps||[]).forEach((step,index)=>{
    if(!step.stageId){
      const label=String(step.group||step.stepGroup||'Assembly');
      step.stageId=stageSlug(label);
    }
    if(!step.key) step.key=stepTimelineKey(step,index);
    if(!step.id) step.id=step.key;
    delete step.when;
    LEGACY_STEP_MOTION_FIELDS.forEach(field=>delete (step as unknown as Record<string,unknown>)[field]);
    delete step._k;
    delete step._ins;
  });
  return synchronizeStageFocus(seq);
}

const compiledCache=new WeakMap<TimelineSequence,CompiledTimeline>();
const readerTimelines=new WeakSet<TimelineSequence>();
const READER_STAGE_CACHE_LIMIT=2;

function freezeCompiledState(state:TimelineState):TimelineState{
  Object.freeze(state.visible);
  Object.freeze(state.pose);
  Object.freeze(state.rotation);
  Object.freeze(state.rotationPivot);
  return Object.freeze(state);
}

function compileBoundary(previous:TimelineState,item:Partial<TimelineItem>,expand:VisibilityExpander,stepKey:string,edge:'sources'|'finish'):TimelineState{
  const state={...previous}, tracks=item.tracks||[];
  if(edge==='sources') materializeMissingTrackSources(state,item);
  else{
    applyItemEnd(state,item,expand,stepKey);
    if(state.visible!==previous.visible&&state.visible.length===previous.visible.length&&state.visible.every((key,index)=>key===previous.visible[index])) state.visible=previous.visible;
  }
  for(const track of tracks){
    if(!track?.target) continue;
    if(track.channel==='translation') Object.freeze(state.pose[track.target]);
    else if(track.channel==='rotation'){
      Object.freeze(state.rotation[track.target]);
      Object.freeze(state.rotationPivot[track.target]);
    }
  }
  return freezeCompiledState(state);
}

const IDENTITY_QUATERNION_TOL=1e-6;
function ownIsIdentity(value:unknown){
  if(!Array.isArray(value)||value.length!==4) return true;
  const [x,y,z,w]=value as number[];
  return Math.abs(x??0)<IDENTITY_QUATERNION_TOL&&Math.abs(y??0)<IDENTITY_QUATERNION_TOL&&Math.abs(z??0)<IDENTITY_QUATERNION_TOL&&Math.abs(Math.abs(w??1)-1)<IDENTITY_QUATERNION_TOL;
}
function ownIsZero(value:unknown){
  return !Array.isArray(value)||(value as number[]).every(v=>Math.abs(Number(v)||0)<1e-6);
}
function recordInstalled(state:TimelineState,installed:Set<string>){
  for(const key of state.visible||[]){
    const own=String(key);
    if(installed.has(own)) continue;
    if(!own.startsWith('occ|')||own.includes('#')) continue;
    if(ownIsZero(state.pose[own])&&ownIsIdentity(state.rotation[own])) installed.add(own);
  }
}
function keepInstalledRotations(state:TimelineState,installed:Set<string>){
  for(const key of Object.keys(state.rotation||{})){
    if(!installed.has(key)||ownIsIdentity(state.rotation[key])) continue;
    delete state.rotation[key];
    if(state.rotationPivot) delete state.rotationPivot[key];
  }
}

type VisibleCensusRecord={documentIndex:number;bridgeStart:{readonly visible:readonly string[]};bridgeFinish:{readonly visible:readonly string[]};finish:{readonly visible:readonly string[]}};
function recordFirstAppearances(record:VisibleCensusRecord,first:Map<string,number>,seen:Set<string>){
  const base=(key:string)=>at(String(key||'').split('#'),0);
  if(record.documentIndex===0) record.bridgeStart.visible.forEach(key=>seen.add(base(key)));
  [record.bridgeFinish,record.finish].forEach(state=>state.visible.forEach(key=>{
    const keyBase=base(key);
    if(!seen.has(keyBase)){ seen.add(keyBase); first.set(keyBase,record.documentIndex); }
  }));
}

type CarrierItems={bridge:TimelineTrack[];step:TimelineTrack[]};
function foldStage(stage:TimelineStage,stageId:string,documentStart:number,expand:VisibilityExpander,installed:Set<string>,carried:CarrierItems[],visit:(record:TimelineRecord)=>void){
  const entry=stateOf(stage.initial);
  keepInstalledRotations(entry,installed);
  let state=seedCarrierSources(entry,stage,carried);
  state.visible=expandVisibleList(state.visible,expand,(stage.segments||[])[0]?.stepKey);
  [state.pose,state.rotation,state.rotationPivot].forEach(map=>Object.values(map).forEach(value=>Object.freeze(value)));
  freezeCompiledState(state);
  (stage.segments||[]).forEach((segment,stageIndex)=>{
    const extra=carried[stageIndex]||{bridge:[],step:[]};
    const bridgeItem=withCarrierTracks(segment.bridgeBefore||{},extra.bridge), stepItem=withCarrierTracks(segment,extra.step);
    const bridgeStart=compileBoundary(state,bridgeItem,expand,segment.stepKey,'sources');
    const bridgeFinish=compileBoundary(bridgeStart,bridgeItem,expand,segment.stepKey,'finish');
    const start=compileBoundary(bridgeFinish,stepItem,expand,segment.stepKey,'sources');
    const finish=compileBoundary(start,stepItem,expand,segment.stepKey,'finish');
    const record:TimelineRecord={stage,stageId,stageIndex,documentIndex:documentStart+stageIndex,segment,bridgeStart,bridgeFinish,start,finish};
    if(extra.step.length) record.carryTracks=extra.step;
    if(extra.bridge.length) record.carryBridgeTracks=extra.bridge;
    Object.freeze(record);
    visit(record);
    recordInstalled(finish,installed);
    state=finish;
  });
}

function foldStageVisibility(stage:TimelineStage,expand:VisibilityExpander):TimelineVisibleBoundaries[]{
  const segments=stage.segments||[];
  const after=(visible:string[],item:Partial<TimelineItem>|null|undefined,stepKey:string)=>{
    const state={visible} as TimelineState;
    applyVisibility(state,item&&item.visibility,expand,stepKey);
    return state.visible.length===visible.length&&state.visible.every((key,index)=>key===visible[index])?visible:Object.freeze(state.visible) as string[];
  };
  let visible=Object.freeze(expandVisibleList(unique(stage.initial&&stage.initial.visible),expand,segments[0]?.stepKey)) as string[];
  return segments.map(segment=>{
    const bridgeStart=visible, bridgeFinish=after(bridgeStart,segment.bridgeBefore,segment.stepKey), finish=after(bridgeFinish,segment,segment.stepKey);
    visible=finish;
    return Object.freeze({bridgeStart,bridgeFinish,start:bridgeFinish,finish});
  });
}

function visitTimelineStage(seq:TimelineSequence,stage:TimelineStage,visit:(record:TimelineRecord)=>void,installed=new Set<string>(),stageId='',documentStart=0){
  const carried=(stage.segments||[]).map(segment=>({bridge:carrierTracks(seq,segment,'bridge'),step:carrierTracks(seq,segment,'step')}));
  foldStage(stage,stageId,documentStart,makeVisibilityExpander(seq),installed,carried,visit);
}

export function visitTimelineStages(seq:TimelineSequence,visit:(record:TimelineRecord)=>void,beforeStage?:(stageId:string,installed:ReadonlySet<string>)=>void,throughStage?:string){
  const installed=new Set<string>();
  let documentIndex=0;
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    const stage=seq.stageTimelines?.[stageId];
    if(!stage) continue;
    beforeStage?.(stageId,installed);
    visitTimelineStage(seq,stage,visit,installed,stageId,documentIndex);
    documentIndex+=(stage.segments||[]).length;
    if(stageId===throughStage) break;
  }
}

function compileSequence(seq:TimelineSequence):CompiledTimeline{
  const cached=compiledCache.get(seq);
  if(cached) return cached;
  const byStepKey=new Map<string,TimelineRecord>(), byIndex=new Map<number,TimelineRecord>();
  const indexByKey=new Map((seq.steps||[]).map((step,index)=>[stepTimelineKey(step,index),index]));
  const expand=makeVisibilityExpander(seq), installed=new Set<string>();
  const reader=readerTimelines.has(seq);
  const records:TimelineRecord[]=[];
  if(reader){
    type Context={stage:TimelineStage;stageId:string;documentStart:number;installed?:Set<string>;carried:CarrierItems[]};
    const contexts:Context[]=[], materialized=new Map<string,TimelineRecord[]>();
    const visibleByStage=new Map<number,TimelineVisibleBoundaries[]>(), place=new WeakMap<TimelineRecord,[number,number]>();
    let documentIndex=0,prepared=0,census:Map<string,number>|null=null;
    const stageVisibility=(index:number)=>{
      let values=visibleByStage.get(index);
      if(!values){ values=foldStageVisibility(at(contexts,index).stage,expand); visibleByStage.set(index,values); }
      return values;
    };
    const carry=(context:Context,index:number):CarrierItems=>{
      let value=context.carried[index];
      if(!value){
        const segment=at(context.stage.segments,index);
        value={bridge:carrierTracks(seq,segment,'bridge'),step:carrierTracks(seq,segment,'step')};
        context.carried[index]=value;
      }
      return value;
    };
    const remember=(stageId:string,values:TimelineRecord[])=>{
      materialized.delete(stageId); materialized.set(stageId,values);
      if(materialized.size>READER_STAGE_CACHE_LIMIT) materialized.delete(must(materialized.keys().next().value,'oldest resident stage'));
      return values;
    };
    const fold=(context:Context,history:Set<string>,visit:(record:TimelineRecord)=>void)=>{
      const carried=context.stage.segments.map((_,index)=>carry(context,index));
      foldStage(context.stage,context.stageId,context.documentStart,expand,history,carried,visit);
    };
    const prepareThrough=(last:number)=>{
      while(prepared<=last){
        const context=at(contexts,prepared);
        context.installed=new Set(installed);
        const values:TimelineRecord[]=[];
        fold(context,installed,record=>values.push(record));
        remember(context.stageId,values);
        prepared++;
      }
    };
    const stageRecords=(index:number):TimelineRecord[]=>{
      prepareThrough(index);
      const context=at(contexts,index),resident=materialized.get(context.stageId);
      if(resident) return remember(context.stageId,resident);
      const values:TimelineRecord[]=[];
      fold(context,new Set(context.installed),record=>values.push(record));
      return remember(context.stageId,values);
    };
    for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
      const stage=seq.stageTimelines?.[stageId];
      if(!stage) continue;
      const context:Context={stage,stageId,documentStart:documentIndex,carried:[]},contextIndex=contexts.length;
      contexts.push(context);
      stage.segments.forEach((segment,stageIndex)=>{
        const record:TimelineRecord={stage,stageId,stageIndex,documentIndex:documentIndex+stageIndex,segment,
          get bridgeStart(){ return at(stageRecords(contextIndex),stageIndex).bridgeStart; },
          get bridgeFinish(){ return at(stageRecords(contextIndex),stageIndex).bridgeFinish; },
          get start(){ return at(stageRecords(contextIndex),stageIndex).start; },
          get finish(){ return at(stageRecords(contextIndex),stageIndex).finish; }
        };
        Object.defineProperties(record,{
          carryTracks:{get:()=>carry(context,stageIndex).step},
          carryBridgeTracks:{get:()=>carry(context,stageIndex).bridge}
        });
        Object.freeze(record);
        place.set(record,[contextIndex,stageIndex]);
        byStepKey.set(segment.stepKey,record);
        const index=indexByKey.get(segment.stepKey);
        if(index!=null) byIndex.set(index,record);
      });
      documentIndex+=stage.segments.length;
    }
    const compiled:CompiledTimeline={byStepKey,byIndex,
      get documentFirstAppearance(){
        if(!census){
          const first=new Map<string,number>(), seen=new Set<string>();
          contexts.forEach((context,contextIndex)=>stageVisibility(contextIndex).forEach((visible,stageIndex)=>recordFirstAppearances({
            documentIndex:context.documentStart+stageIndex,bridgeStart:{visible:visible.bridgeStart},bridgeFinish:{visible:visible.bridgeFinish},finish:{visible:visible.finish}
          },first,seen)));
          census=first;
        }
        return census;
      },
      visibleAt(record){ const at=place.get(record); return at?(stageVisibility(at[0])[at[1]]||null):null; }
    };
    compiledCache.set(seq,compiled);
    return compiled;
  }

  visitTimelineStages(seq,record=>{
      records.push(record);
      byStepKey.set(record.segment.stepKey,record);
      const globalIndex=indexByKey.get(record.segment.stepKey);
      if(globalIndex!=null) byIndex.set(globalIndex,record);
  });
  const compiled:CompiledTimeline={byStepKey,byIndex,records};
  compiledCache.set(seq,compiled);
  return compiled;
}

export function invalidateStageTimeline(seq:TimelineSequence|null|undefined){ if(seq){ compiledCache.delete(seq); visibilityExpanderCache.delete(seq); invalidateCartCarry(seq); } }

export const CARRIER_TRACK_PREFIX='carry|';

function meaningfulBehaviors(value:TrackBehaviors|undefined):TrackBehaviors{
  const out:Record<string,unknown>={};
  if(!value||typeof value!=='object') return out;
  Object.keys(value).sort().forEach(key=>{
    const item=(value as Record<string,unknown>)[key];
    if(item==null||item===false||item===0||(Array.isArray(item)&&!item.length)) return;
    out[key]=clone(item);
  });
  return out;
}

function blanketSignature(track:TimelineTrack){
  return JSON.stringify([
    String(track.channel||''),track.from??null,track.to??null,track.mid??null,number(track.startMs,0),number(track.durationMs,0),
    track.pivot??null,meaningfulBehaviors(track.behaviors)
  ]);
}

function withCarrierTracks<T extends Partial<TimelineItem>>(item:T,extra:TimelineTrack[]):T{
  return extra.length?{...item,tracks:[...(item.tracks||[]),...extra]}:item;
}

function atomOccurrenceTargets(seq:TimelineSequence,atomId:string):string[]{
  const group=(seq.groups||[]).find(item=>item&&item.id===atomId);
  return unique((group&&Array.isArray(group.members)?group.members:[]).map(member=>{
    const text=at(String(member).split('#'),0);
    return text.startsWith('occ|')?text:'occ|'+text;
  }));
}

export function carrierTracks(seq:TimelineSequence,segment:TimelineSegment,phase:'step'|'bridge'):TimelineTrack[]{
  const item=phase==='step'?segment:segment.bridgeBefore;
  if(!item||!Array.isArray(segment.sets)||!segment.sets.length) return [];
  const tracks=Array.isArray(item.tracks)?item.tracks:[];
  const claimed=new Set(tracks.map(track=>String(track&&track.channel||'')+'|'+String(track&&track.target||'').split('#')[0]));
  const out:TimelineTrack[]=[];
  segment.sets.forEach(set=>{
    if(!set||!set.id||!isStableSetEntry(set)||!cartCarries(seq,String(set.id))) return;
    const own=tracks.filter(track=>track&&track.set===set.id);
    if(!own.length) return;
    const template=own[0] as TimelineTrack, signature=blanketSignature(template);
    if(own.some(track=>blanketSignature(track)!==signature)) return;
    const xf=own.every(track=>track.xf===template.xf)?template.xf:undefined;
    const setName=own.find(track=>typeof track.setName==='string')?.setName;
    const behaviors=meaningfulBehaviors(template.behaviors);
    cartCarriedAtomsAt(seq,String(set.id),segment.stepKey).forEach(atom=>{
      atomOccurrenceTargets(seq,atom).forEach(target=>{
        const key=String(template.channel||'')+'|'+target;
        if(claimed.has(key)) return;
        claimed.add(key);
        const track:TimelineTrack={
          id:CARRIER_TRACK_PREFIX+set.id+'|'+target,target,channel:template.channel,
          startMs:number(template.startMs,0),durationMs:number(template.durationMs,0),
          from:clone(template.from),to:clone(template.to),set:String(set.id)
        };
        if(template.mid!==undefined) track.mid=clone(template.mid);
        if(template.pivot!==undefined) track.pivot=clone(template.pivot);
        if(Object.keys(behaviors).length) track.behaviors=clone(behaviors);
        if(xf) track.xf=xf;
        if(setName!==undefined) track.setName=setName;
        out.push(track);
      });
    });
  });
  return out;
}

function seedCarrierSources(state:TimelineState,stage:TimelineStage,carried:{bridge:TimelineTrack[];step:TimelineTrack[]}[]):TimelineState{
  if(!carried.some(entry=>entry.bridge.length||entry.step.length)) return state;
  const first=new Map<string,TimelineTrack>();
  (stage.segments||[]).forEach((segment,index)=>{
    const extra=carried[index]||{bridge:[],step:[]};
    for(const tracks of [[...(segment.bridgeBefore?.tracks||[]),...extra.bridge],[...(segment.tracks||[]),...extra.step]]){
      [...tracks].sort((a,b)=>number(a&&a.startMs,0)-number(b&&b.startMs,0)).forEach(track=>{
        if(!track||!track.target) return;
        const key=track.target+'|'+track.channel;
        if(!first.has(key)) first.set(key,track);
      });
    }
  });
  first.forEach(track=>{
    if(!String(track.id||'').startsWith(CARRIER_TRACK_PREFIX)) return;
    if(track.channel==='translation'){
      if(!Object.hasOwn(state.pose,track.target)) state.pose[track.target]=vec3(track.from);
    }else if(track.channel==='rotation'&&!Object.hasOwn(state.rotation,track.target)){
      state.rotation[track.target]=quat(track.from);
      state.rotationPivot[track.target]=trackPivot(track);
    }
  });
  return state;
}

export function timelineRecordTracks(record:Pick<TimelineRecord,'segment'|'carryTracks'>|null|undefined):TimelineTrack[]{
  if(!record) return [];
  const own=record.segment.tracks||[];
  return record.carryTracks&&record.carryTracks.length?[...own,...record.carryTracks]:own;
}
export function timelineRecordBridgeTracks(record:Pick<TimelineRecord,'segment'|'carryBridgeTracks'>|null|undefined):TimelineTrack[]{
  if(!record) return [];
  const own=record.segment.bridgeBefore?.tracks||[];
  return record.carryBridgeTracks&&record.carryBridgeTracks.length?[...own,...record.carryBridgeTracks]:own;
}

export function timelineRecord(seq:TimelineSequence, stepOrIndex:TimelineStep|number):TimelineRecord|null{
  const compiled=compileSequence(seq);
  if(typeof stepOrIndex==='number') return compiled.byIndex.get(stepOrIndex)||null;
  const index=(seq.steps||[]).indexOf(stepOrIndex);
  if(index>=0 && compiled.byIndex.has(index)) return compiled.byIndex.get(index)||null;
  return compiled.byStepKey.get(stepTimelineKey(stepOrIndex,index<0?0:index))||null;
}

export function timelineVisible(seq:TimelineSequence|null|undefined,step:TimelineStep|null|undefined,edge:'start'|'finish'):readonly string[]{
  if(seq&&step&&readerTimelines.has(seq)&&sequenceUsesStageTimelines(seq)){
    const compiled=compileSequence(seq), record=timelineRecord(seq,step), visible=record&&compiled.visibleAt?.(record);
    if(visible) return visible[edge];
  }
  return (step&&step[edge]&&step[edge].visible)||[];
}

export function timelineBoundary(seq:TimelineSequence, stepOrIndex:TimelineStep|number, edge='finish'){
  const record=timelineRecord(seq,stepOrIndex);
  return stateOf(record&&(edge==='start'?record.start:edge==='bridge-start'?record.bridgeStart:edge==='bridge-finish'?record.bridgeFinish:record.finish));
}

export function timelineBridgeDuration(seq:TimelineSequence,stepOrIndex:TimelineStep|number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record||record.stageIndex===0) return 0;
  return Math.max(MIN_INTER_STEP_BRIDGE_MS,number(record.segment.bridgeBefore&&record.segment.bridgeBefore.durationMs,0));
}

export function timelineMovingTargets(seq:TimelineSequence,stepOrIndex:TimelineStep|number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return [];
  const bridge=record.segment.bridgeBefore, targets=new Set(timelineStepMovingTargets(seq,stepOrIndex));
  const localSets=segmentSetMembers(record.segment,seq);
  timelineRecordBridgeTracks(record).forEach(track=>targets.add(track.target));
  [bridge?.visibility].forEach(vis=>{
    unique([...(vis?.reveal||[]),...(vis?.hide||[])]).forEach(key=>{
      if(key.startsWith('set|')) (localSets.get(key.slice(4))||[]).forEach(member=>targets.add(member));
      else targets.add(key);
    });
  });
  return [...targets];
}

function documentFirstAppearances(seq:TimelineSequence){
  const compiled=compileSequence(seq);
  if(!compiled.documentFirstAppearance){
    const first=new Map<string,number>(),seen=new Set<string>();
    for(const record of compiled.records||[]) recordFirstAppearances(record,first,seen);
    compiled.documentFirstAppearance=first;
  }
  return compiled.documentFirstAppearance;
}

export function timelineWorkTargets(seq:TimelineSequence,stepOrIndex:TimelineStep|number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return [];
  const targets=new Set<string>();
  timelineRecordTracks(record).forEach(track=>targets.add(track.target));
  timelineRecordBridgeTracks(record).forEach(track=>targets.add(track.target));
  for(const smart of record.stage.smartObjects||[]){
    if(smart.stepStates&&Object.prototype.hasOwnProperty.call(smart.stepStates,record.segment.stepKey)) targets.add(smartObjectTarget(smart));
  }
  return [...targets];
}

export function timelineAdmissionTargets(seq:TimelineSequence,stepOrIndex:TimelineStep|number,cannotAppear?:(key:string)=>boolean){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return [];
  const targets=new Set(timelineWorkTargets(seq,stepOrIndex));
  const position=record.documentIndex;
  const first=documentFirstAppearances(seq);
  const localSets=segmentSetMembers(record.segment,seq), expand=makeVisibilityExpander(seq);
  unique([...(record.segment.bridgeBefore?.visibility?.reveal||[]),...(record.segment.visibility?.reveal||[])]).forEach(key=>{
    const members=key.startsWith('set|')?(localSets.get(key.slice(4))||[]):expand(key);
    members.forEach(member=>{
      const root=at(String(member).split('#'),0);
      if(first.get(root)!==position) return;
      if(cannotAppear&&cannotAppear(root)) return;
      targets.add(member);
    });
  });
  return [...targets];
}

export function timelineStepMovingTargets(seq:TimelineSequence,stepOrIndex:TimelineStep|number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return [];
  const step=seq.steps[record.documentIndex];
  const scoped=!!step?.scopedOperations?.length||step?.inspection===true;
  const targets=new Set(timelineRecordTracks(record).filter(track=>!scoped||!same(track.from,track.to)||track.mid!=null).map(track=>track.target));
  const localSets=segmentSetMembers(record.segment,seq), visibility=record.segment.visibility;
  unique([...(visibility?.reveal||[]),...(visibility?.hide||[])]).forEach(key=>{
    if(key.startsWith('set|')) (localSets.get(key.slice(4))||[]).forEach(member=>targets.add(member));
    else targets.add(key);
  });
  for(const smart of record.stage.smartObjects||[]){
    if(smart.stepStates&&Object.prototype.hasOwnProperty.call(smart.stepStates,record.segment.stepKey)) targets.add(smartObjectTarget(smart));
  }
  return [...targets];
}

export function timelineStepContextSmartTargets(seq:TimelineSequence,stepOrIndex:TimelineStep|number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return [];
  const step=seq.steps[record.documentIndex];
  if(!(step?.scopedOperations?.length||step?.inspection===true)) return [];
  const out:string[]=[];
  for(const smart of record.stage.smartObjects||[]){
    if(!smart.stepStates||!Object.prototype.hasOwnProperty.call(smart.stepStates,record.segment.stepKey)) continue;
    if(smartStateBefore(record.stage,smart,record.segment.stepKey)===smartStateName(smart.stepStates[record.segment.stepKey])) out.push(smartObjectTarget(smart));
  }
  return out;
}

function smartStateName(state:SmartStepState|undefined){ return typeof state==='string'?state:state?.state; }
function smartStateBefore(stage:TimelineStage,smart:SmartObjectRecord,stepKey:string){
  let state:string|undefined=smart.initialState;
  for(const segment of stage.segments||[]){
    if(segment.stepKey===stepKey) break;
    if(segment.stepKey&&Object.prototype.hasOwnProperty.call(smart.stepStates,segment.stepKey)) state=smartStateName(smart.stepStates[segment.stepKey]);
  }
  return state;
}

export function timelineTrackBehavior(seq:TimelineSequence,stepOrIndex:TimelineStep|number,targets:Iterable<string>){
  const record=timelineRecord(seq,stepOrIndex), accepted=new Set(targets||[]), behavior:TrackBehaviors={};
  if(!record) return behavior;
  timelineRecordTracks(record).forEach(track=>{ if(accepted.has(track.target)&&track.behaviors) Object.assign(behavior,track.behaviors); });
  return behavior;
}

export function continuedMagazineEntryTargets(seq:TimelineSequence|null|undefined,toStep:number,admits:ChainAdmits):Set<string>{
  const out=new Set<string>(), steps=seq?.steps||[], head=steps[toStep], authority=seq?.authority;
  if(!seq||!head||stepContinues(head)) return out;
  if(typeof authority?.joinGraphRev!=='number'&&typeof authority?.stages?.[String(head.stageId||'')]?.joinGraphRev!=='number') return out;
  const members=[toStep];
  for(let at=chainSuccessorIndex(steps,toStep,admits);at!==null;at=chainSuccessorIndex(steps,at,admits)) members.push(at);
  if(members.length>1) members.forEach(index=>timelineRecordTracks(timelineRecord(seq,index)).forEach(track=>{ if(track.behaviors?.magazine===true) out.add(track.target); }));
  return out;
}

function lerp(a:number,b:number,t:number){ return a+(b-a)*t; }
function slerpQuaternion(a:unknown,b:unknown,t:number):Vector{
  const qa=quat(a);
  let qb=quat(b), dot=qa.reduce((sum,value,index)=>sum+value*at(qb,index),0);
  if(dot<0){ qb=qb.map(value=>-value); dot=-dot; }
  let out:Vector;
  if(dot>0.9995) out=qa.map((value,index)=>lerp(value,at(qb,index),t));
  else {
    const theta=Math.acos(Math.max(-1,Math.min(1,dot))), sin=Math.sin(theta);
    const wa=Math.sin((1-t)*theta)/sin, wb=Math.sin(t*theta)/sin;
    out=qa.map((value,index)=>value*wa+at(qb,index)*wb);
  }
  const length=Math.hypot(...out)||1;
  return out.map(value=>value/length);
}
function progress(item:Pick<TimelineTrack,'startMs'|'durationMs'>|null|undefined,timeMs:number){
  const start=Math.max(0,number(item&&item.startMs,0));
  const dur=Math.max(1,number(item&&item.durationMs,1));
  return Math.max(0,Math.min(1,(timeMs-start)/dur));
}
interface CompiledSampleTrack {
  progress?:TrackBehaviors['progress'];
  target:string;
  channel:string;
  startMs:number;
  durationMs:number;
  from:Vector;
  to:Vector;
  mid?:Vector;
  pivot:Vector;
  pivotFrame?:PivotFrame;
}
interface CompiledSampleRecord {
  span:number;
  reveal:string[];
  hide:string[];
  tracks:CompiledSampleTrack[];
}
const timelineSampleCache=new WeakMap<TimelineRecord,CompiledSampleRecord>();
function compiledSampleRecord(record:TimelineRecord,expand:VisibilityExpander):CompiledSampleRecord{
  const cached=timelineSampleCache.get(record);
  if(cached) return cached;
  const visibility=record.segment.visibility||{}, span=Math.max(1,number(record.segment.durationMs,500));
  const tracks=[...timelineRecordTracks(record)].sort((a,b)=>number(a&&a.startMs,0)-number(b&&b.startMs,0)).map(track=>({
    target:track.target,
    channel:track.channel,
    startMs:Math.max(0,number(track.startMs,0)),
    durationMs:Math.max(1,number(track.durationMs,1)),
    from:track.channel==='rotation'?quat(track.from):vec3(track.from),
    to:track.channel==='rotation'?quat(track.to):vec3(track.to),
    ...(track.channel==='rotation'&&track.mid!=null?{mid:quat(track.mid)}:{}),
    pivot:vec3(track.pivot),
    ...(track.behaviors?.progress?{progress:track.behaviors.progress}:{}),
    ...(track.pivotFrame?{pivotFrame:track.pivotFrame}:{})
  }));
  const compiled={span,reveal:unique(visibility.reveal).flatMap(key=>expand(key,record.segment.stepKey)),hide:unique(visibility.hide).flatMap(key=>expand(key,record.segment.stepKey)),tracks};
  timelineSampleCache.set(record,compiled);
  return compiled;
}

export function sampleTimelineState(seq:TimelineSequence,stepOrIndex:TimelineStep|number,timeMs:number){
  const record=timelineRecord(seq,stepOrIndex);
  if(!record) return stateOf(null);
  return sampleTimelineRecordState(record,timeMs,makeVisibilityExpander(seq));
}

export function sampleTimelineRecordState(record:TimelineRecord,timeMs:number,expand:VisibilityExpander=key=>[key]){
  const state=stateOf(record.start), compiled=compiledSampleRecord(record,expand), span=compiled.span;
  const t=Math.max(0,Math.min(span,number(timeMs,0)));
  if(t>0) compiled.reveal.forEach(key=>{ if(!state.visible.includes(key)) state.visible.push(key); });
  if(t>=span) applyVisibility(state,{hide:compiled.hide},expand);
  compiled.tracks.forEach(track=>{
    if(t<track.startMs) return;
    let p=progress(track,t);
    if(track.channel==='translation'&&track.progress==='smooth')p=ease(p);
    if(track.channel==='translation'&&track.progress==='screw')p=screwProgress(p,Math.hypot(...track.to.map((v,i)=>v-at(track.from,i))));
    if(track.channel==='translation'){
      state.pose[track.target]=track.from.map((v,i)=>lerp(v,at(track.to,i),p));
    } else if(track.channel==='rotation'){
      state.rotation[track.target]=track.mid
        ?(p<=0.5?slerpQuaternion(track.from,track.mid,p*2):slerpQuaternion(track.mid,track.to,(p-0.5)*2))
        :slerpQuaternion(track.from,track.to,p);
      state.rotationPivot[track.target]=track.pivotFrame?trackPivot(track):track.pivot.slice();
    }
  });
  return state;
}

export function segmentDurationMs(segment:{durationMs?:unknown}|null|undefined){
  return Math.max(1,number(segment&&segment.durationMs,500));
}

export function hydrateTimelineRuntime(seq:TimelineSequence,options:{mode?:'reader'|'authoring'}={}){
  if(!sequenceUsesStageTimelines(seq)) return seq;
  if(options.mode==='reader') readerTimelines.add(seq);
  else if(options.mode==='authoring') readerTimelines.delete(seq);
  const reader=readerTimelines.has(seq);
  invalidateStageTimeline(seq);
  (seq.steps||[]).forEach((step,index)=>{
    const record=timelineRecord(seq,index);
    if(!record) return;
    step._k=step.key||stepTimelineKey(step,index);
    if(/^ins_\d+$/.test(step._k)) step._ins=step._k;
    if(reader){
      Object.defineProperties(step,{
        start:{configurable:true,enumerable:false,get:()=>timelineRecord(seq,step)?.start},
        finish:{configurable:true,enumerable:false,get:()=>timelineRecord(seq,step)?.finish}
      });
    }else{
      Object.defineProperties(step,{
        start:{configurable:true,enumerable:true,writable:true,value:stateOf(record.start)},
        finish:{configurable:true,enumerable:true,writable:true,value:stateOf(record.finish)}
      });
    }
    step.anim={
      duration:segmentDurationMs(record.segment),
      delay:record.stageIndex===0?0:Math.max(MIN_INTER_STEP_BRIDGE_MS,number(record.segment.bridgeBefore&&record.segment.bridgeBefore.durationMs,0)),
      stagger:Math.max(0,number(record.segment.behaviors&&record.segment.behaviors.staggerMs,0))
    };
    step.order=unique(record.segment.behaviors&&record.segment.behaviors.order);
    step.orderManual=!!(record.segment.behaviors&&record.segment.behaviors.manualOrder);
    step.staggerIn=unique(record.segment.behaviors&&record.segment.behaviors.staggerInside);
  });
  return seq;
}

function timelinePlainObject(value:unknown):value is Record<string,unknown>{ return !!value&&typeof value==='object'&&!Array.isArray(value); }

function timelineFiniteVector(value:unknown,width:number):value is number[]{ return Array.isArray(value)&&value.length===width&&value.every(item=>typeof item==='number'&&Number.isFinite(item)); }
function timelineUnitQuaternion(value:unknown){ return timelineFiniteVector(value,4)&&Math.hypot(...value)>1e-8&&Math.abs(Math.hypot(...value)-1)<=1e-3; }

export function validateStageTimelineSequence(seq:unknown){
  const errors:string[]=[];
  const strict=(value:unknown,allowed:readonly string[],prefix:string):value is Record<string,unknown>=>{
    if(!timelinePlainObject(value)){ errors.push(prefix+' must be an object'); return false; }
    const bad=Object.keys(value).filter(field=>!allowed.includes(field));
    if(bad.length) errors.push(prefix+' has unsupported fields '+bad.sort().join(', '));
    return true;
  };
  const stringList=(value:unknown,prefix:string):string[]=>{
    if(!Array.isArray(value)||value.some(item=>typeof item!=='string'||!item)){ errors.push(prefix+' must be list[str]'); return []; }
    if(new Set(value).size!==value.length) errors.push(prefix+' must not contain duplicates');
    return value as string[];
  };
  const finiteVector=(value:unknown,width:number,prefix:string)=>{
    if(!timelineFiniteVector(value,width)){ errors.push(prefix+' must contain '+width+' finite numbers'); return false; }
    return true;
  };
  const quaternion=(value:unknown,prefix:string)=>{
    if(!finiteVector(value,4,prefix)) return;
    if(!timelineUnitQuaternion(value)) errors.push(prefix+' must be a unit quaternion');
  };
  const validateVisibility=(visibility:unknown,prefix:string):TimelineVisibility=>{
    if(!strict(visibility,['reveal','hide'],prefix)) return {reveal:[],hide:[]};
    const reveal=stringList(visibility.reveal,prefix+'.reveal');
    const hide=stringList(visibility.hide,prefix+'.hide');
    const revealed=new Set(reveal);
    if(hide.some(target=>revealed.has(target))) errors.push(prefix+' cannot reveal and hide the same target');
    return {reveal,hide};
  };
  const validateState=(state:unknown,prefix:string):Pick<TimelineState,'visible'>=>{
    if(!strict(state,['visible','pose','rotation','rotationPivot'],prefix)) return {visible:[]};
    const visible=stringList(state.visible,prefix+'.visible');
    for(const field of ['pose','rotation','rotationPivot']){
      const values=state[field];
      if(!timelinePlainObject(values)){ errors.push(prefix+'.'+field+' must be an object'); continue; }
      Object.entries(values).forEach(([target,value])=>{
        if(!target) errors.push(prefix+'.'+field+' keys must be non-empty');
        if(field==='rotation') quaternion(value,prefix+'.'+field+'['+target+']');
        else finiteVector(value,3,prefix+'.'+field+'['+target+']');
      });
    }
    return {visible};
  };
  const validateStepBehaviors=(behaviors:unknown,prefix:string)=>{
    if(!strict(behaviors,['staggerMs','order','manualOrder','staggerInside'],prefix)) return;
    if('staggerMs' in behaviors&&(typeof behaviors.staggerMs!=='number'||!Number.isFinite(behaviors.staggerMs)||behaviors.staggerMs<0)) errors.push(prefix+'.staggerMs must be >= 0');
    if('order' in behaviors) stringList(behaviors.order,prefix+'.order');
    if('manualOrder' in behaviors&&typeof behaviors.manualOrder!=='boolean') errors.push(prefix+'.manualOrder must be bool');
    if('staggerInside' in behaviors) stringList(behaviors.staggerInside,prefix+'.staggerInside');
  };
  const claimed=new Set<string>(), trackIds=new Set<string>();
  const validateTracks=(tracks:unknown,span:number,prefix:string)=>{
    const channelClaims=new Map<string,[number,number][]>();
    if(!Array.isArray(tracks)){ errors.push(prefix+' must be a list'); return; }
    tracks.forEach((track,trackIndex)=>{
      const tp=prefix+'['+trackIndex+']';
      if(!strict(track,['id','target','channel','startMs','durationMs','from','to','mid','pivot','pivotFrame','behaviors','set','setName','calloutOwner','xf','slotSet'],tp)) return;
      if('slotSet' in track&&(typeof track.slotSet!=='string'||!track.slotSet.trim())) errors.push(tp+'.slotSet must be non-empty');
      if('setName' in track&&typeof track.setName!=='string') errors.push(tp+'.setName must be a string (empty requests native part names/counts)');
      if('calloutOwner' in track&&(typeof track.calloutOwner!=='string'||!track.calloutOwner.trim())) errors.push(tp+'.calloutOwner must be non-empty');
      if(!track.id||typeof track.id!=='string') errors.push(tp+'.id must be non-empty');
      else if(trackIds.has(track.id)) errors.push(tp+'.id must be unique across the sequence');
      else trackIds.add(track.id);
      if(!track.target||typeof track.target!=='string') errors.push(tp+'.target must be non-empty');
      if(typeof track.channel!=='string'||!['translation','rotation'].includes(track.channel)) errors.push(tp+'.channel must be translation or rotation');
      if(track.channel==='rotation'){
        quaternion(track.from,tp+'.from'); quaternion(track.to,tp+'.to');
        if(track.mid!=null) quaternion(track.mid,tp+'.mid');
        finiteVector(track.pivot,3,tp+'.pivot');
        if(track.pivotFrame!=null){
          const frame=track.pivotFrame as unknown as Record<string,unknown>;
          if(strict(frame,['target','point'],tp+'.pivotFrame')){
            if(typeof frame.target!=='string'||!frame.target) errors.push(tp+'.pivotFrame.target must be non-empty');
            finiteVector(frame.point,3,tp+'.pivotFrame.point');
          }
        }
      }else{
        if(track.mid!=null) errors.push(tp+'.mid is for a rotation');
        if(track.pivotFrame!=null) errors.push(tp+'.pivotFrame is for a rotation');
        finiteVector(track.from,3,tp+'.from'); finiteVector(track.to,3,tp+'.to');
      }
      if(track.behaviors!=null){
        if(strict(track.behaviors,['screwIn','magazine','staggerMs','spreadMm','participantOrder','manualOrder','progress','feed'],tp+'.behaviors')){
          for(const field of ['screwIn','magazine','feed']) if(field in track.behaviors&&typeof track.behaviors[field]!=='boolean') errors.push(tp+'.behaviors.'+field+' must be bool');
          if('progress' in track.behaviors&&(!['linear','smooth','screw'].includes(String(track.behaviors['progress']))||track.channel!=='translation')) errors.push(tp+'.behaviors.progress is linear, smooth or screw on a translation');
          if('staggerMs' in track.behaviors&&(typeof track.behaviors.staggerMs!=='number'||!Number.isFinite(track.behaviors.staggerMs)||track.behaviors.staggerMs<0)) errors.push(tp+'.behaviors.staggerMs must be >= 0');
          if('spreadMm' in track.behaviors&&(typeof track.behaviors.spreadMm!=='number'||!Number.isFinite(track.behaviors.spreadMm)||track.behaviors.spreadMm<0)) errors.push(tp+'.behaviors.spreadMm must be >= 0');
          if('participantOrder' in track.behaviors) stringList(track.behaviors.participantOrder,tp+'.behaviors.participantOrder');
          if('manualOrder' in track.behaviors&&typeof track.behaviors.manualOrder!=='boolean') errors.push(tp+'.behaviors.manualOrder must be bool');
        }
      }
      const start=number(track.startMs,-1), duration=number(track.durationMs,-1), end=start+duration;
      if(start<0) errors.push(tp+'.startMs must be >= 0');
      if(duration<=0) errors.push(tp+'.durationMs must be positive');
      if(end>span+1e-6) errors.push(tp+' exceeds its containing span');
      const claim=String(track.target)+'|'+String(track.channel), ranges=channelClaims.get(claim)||[];
      if(ranges.some(([a,b])=>start<b&&end>a)) errors.push(tp+' overlaps another track on the same target channel');
      ranges.push([start,end]); channelClaims.set(claim,ranges);
    });
  };

  if(!timelinePlainObject(seq)) return ['seq must be an object'];
  if(seq.timelineVersion!==STAGE_TIMELINE_VERSION) errors.push('seq.timelineVersion must be 1');
  if(!Array.isArray(seq.steps)){ errors.push('seq.steps must be a list'); return errors; }
  if(!Array.isArray(seq.stageOrder)){ errors.push('seq.stageOrder must be list[str]'); return errors; }
  const stageOrder=stringList(seq.stageOrder,'seq.stageOrder');
  if(!timelinePlainObject(seq.stageTimelines)){ errors.push('seq.stageTimelines must be an object'); return errors; }
  const authority=timelinePlainObject(seq.authority)?seq.authority:null;
  if(authority&&authority.stages!==undefined){
    if(!timelinePlainObject(authority.stages)) errors.push('seq.authority.stages must be an object');
    else for(const [id,own] of Object.entries(authority.stages)){
      const rev=timelinePlainObject(own)?own.joinGraphRev:undefined;
      if(!stageOrder.includes(id)) errors.push('seq.authority.stages names '+id+', which is not a stage of this sequence');
      if(typeof rev!=='number'||!Number.isInteger(rev)||rev<0||Object.keys(own as object).some(k=>k!=='joinGraphRev')) errors.push('seq.authority.stages.'+id+' must be {joinGraphRev: <graph revision>}');
      else if(authority.joinGraphRev!==undefined&&authority.joinGraphRev!==rev) errors.push('seq.authority.stages.'+id+'.joinGraphRev '+rev+' disagrees with the sequence revision '+String(authority.joinGraphRev));
    }
  }
  if(seq.covers!==undefined&&(!Array.isArray(seq.covers)||!seq.covers.length||seq.covers.some(entry=>!timelinePlainObject(entry)||!Object.keys(entry).length||Object.values(entry).some(v=>typeof v!=='string'||!v))))
    errors.push('seq.covers must be a non-empty list of configurations, each {axis: value} with at least one value');
  const stepByKey=new Map<string,TimelineStep>();
  seq.steps.forEach((step,index)=>{
    const prefix='seq.steps['+index+']';
    if(!timelinePlainObject(step)){ errors.push(prefix+' must be an object'); return; }
    if(typeof step.key!=='string'||!step.key) errors.push(prefix+'.key must be non-empty');
    else if(stepByKey.has(step.key)) errors.push('seq.steps keys must be unique');
    else stepByKey.set(step.key,step);
    if('centeringExclusions' in step) errors.push(prefix+'.centeringExclusions is retired; express it as .focus');
    if('focusTargets' in step) errors.push(prefix+'.focusTargets is retired; express it as .focus');
    if('focus' in step) stringList(step.focus,prefix+'.focus');
    for(const [at,views] of [['views',step.views],['cover.views',(step.cover as {views?:unknown}|undefined)?.views]] as const) for(const [vi,view] of Object.entries(timelinePlainObject(views)?views:{}))
      if(timelinePlainObject(view)&&'projection' in view&&view.projection!=='orthographic') errors.push(prefix+'.'+at+'['+vi+'].projection must be orthographic when present');
  });
  errors.push(...stepChainErrors(seq.steps));
  const declaredGroupIds=new Set((Array.isArray(seq.groups)?seq.groups:[]).map(group=>timelinePlainObject(group)?String(group.id||''):'').filter(Boolean));
  (Array.isArray(seq.groups)?seq.groups:[]).forEach((group,index)=>{
    if(!timelinePlainObject(group)) return;
    const gp='seq.groups['+index+']';
    if(group.members!=null){
      if(!Array.isArray(group.members)||group.members.some(member=>typeof member!=='string'||!member)) errors.push(gp+'.members must be non-empty strings');
      else if(group.members.some(member=>declaredGroupIds.has(String(member)))) errors.push(gp+'.members must list occurrences, not other atoms; use parent for composites');
    }
  });
  if(seq.xforms!=null){
    if(!timelinePlainObject(seq.xforms)) errors.push('seq.xforms must be an object');
    else for(const [xfId,name] of Object.entries(seq.xforms)){
      if(typeof name!=='string'||!name.trim()) errors.push('seq.xforms['+xfId+'] must be a non-empty name');
    }
  }
  const stepKeys=new Set(stepByKey.keys()), stageIds=new Set(stageOrder), narrationOwners=new Map<string,string>();
  Object.entries(seq.stageTimelines).forEach(([stageId,stage])=>{
    if(!timelinePlainObject(stage)||!Array.isArray(stage.narrationDuplicates)) return;
    stage.narrationDuplicates.forEach(pattern=>{
      if(!timelinePlainObject(pattern)||typeof pattern.id!=='string'||!pattern.id) return;
      const target=narrationDuplicateTarget(pattern.id);
      if(!narrationOwners.has(target)) narrationOwners.set(target,stageId);
    });
  });
  const validateRepresentationCells=(value:unknown,prefix:string)=>{if(!timelinePlainObject(value)||!Object.keys(value).length||Object.values(value).some(m=>!timelinePlainObject(m)||!Object.keys(m).length||Object.values(m).some(v=>v!=='need'&&v!=='out')))errors.push(prefix+'.buildCells must name matrix cells with need or out');};
  const narrationIds=new Set<string>(), smartTargets=new Set<string>(), stageLabels=new Set<string>(), flattenedStepKeys:string[]=[];
  const stageAtoms=groupMemberIndex(seq as unknown as TimelineSequence);
  Object.keys(seq.stageTimelines).forEach(stageId=>{ if(!stageIds.has(stageId)) errors.push('seq.stageTimelines.'+stageId+' is not present in seq.stageOrder'); });
  for(const stageId of stageOrder){
    const stage=seq.stageTimelines[stageId], stagePrefix='seq.stageTimelines['+stageId+']';
    if(!strict(stage,['version','id','label','initial','segments','motionModel','narrationDuplicates','smartObjects'],stagePrefix)) continue;
    if(stage.version!==STAGE_TIMELINE_VERSION) errors.push(stagePrefix+'.version must be 1');
    if(stage.id!==stageId) errors.push(stagePrefix+'.id must match its key');
    if(typeof stage.label!=='string'||!stage.label) errors.push(stagePrefix+'.label must be non-empty');
    else if(stageLabels.has(stage.label)) errors.push(stagePrefix+'.label must be unique');
    else stageLabels.add(stage.label);
    if(stage.motionModel!=null&&stage.motionModel!==SOURCE_INHERITED_MOTION_MODEL) errors.push(stagePrefix+'.motionModel is unsupported');
    validateState(stage.initial,stagePrefix+'.initial');
    if(!Array.isArray(stage.segments)){ errors.push(stagePrefix+'.segments must be list'); continue; }
    const stageSegments=stage.segments;
    if(!stageSegments.length) errors.push(stagePrefix+'.segments must contain at least one step');
    const narrationLifecycle=new Map<string,{pattern:NarrationDuplicatePattern;creationIndex:number;reveals:{index:number;phase:string}[];hides:{index:number;phase:string}[];standsFor:string[]}>();
    const stageMoved=new Set<string>();
    if(stage.narrationDuplicates!=null&&!Array.isArray(stage.narrationDuplicates)) errors.push(stagePrefix+'.narrationDuplicates must be a list');
    (Array.isArray(stage.narrationDuplicates)?stage.narrationDuplicates:[]).forEach((raw,index)=>{
      const prefix=stagePrefix+'.narrationDuplicates['+index+']';
      if(!strict(raw,['id','sourceTarget','createdAtStepKey','copies','offset','columns','rowOffset','slot','destinations','standsFor','kind','clip','buildCells'],prefix)) return;
      if(raw.destinations!=null){
        if(!Array.isArray(raw.destinations)||!raw.destinations.length) errors.push(prefix+'.destinations must be a non-empty list');
        else for(const [i,d] of raw.destinations.entries()) if(strict(d,['source','target'],prefix+'.destinations['+i+']')){
          for(const field of ['source','target']) if(typeof d[field]!=='string'||!String(d[field]).startsWith('occ|')) errors.push(prefix+'.destinations['+i+'].'+field+' must name an occurrence');
          if(d.source===d.target) errors.push(prefix+'.destinations must represent a different occurrence');
          if(!Array.isArray(raw.standsFor)||!raw.standsFor.includes(d.target)) errors.push(prefix+'.destinations target must be in standsFor');
        }
      }
      if(raw.columns!=null&&(!Number.isInteger(raw.columns)||number(raw.columns,0)<1||number(raw.columns,0)>MAX_NARRATION_DUPLICATE_COPIES)) errors.push(prefix+'.columns must be an integer from 1 to '+MAX_NARRATION_DUPLICATE_COPIES);
      if(raw.slot!=null&&(!Number.isInteger(raw.slot)||number(raw.slot,0)<1)) errors.push(prefix+'.slot must be a positive integer');
      if(raw.rowOffset!=null) finiteVector(raw.rowOffset,3,prefix+'.rowOffset');
      if((raw.rowOffset!=null||raw.slot!=null)&&raw.columns==null) errors.push(prefix+' lays its copies in a grid only with columns');
      const id=typeof raw.id==='string'?raw.id:'';
      if(!/^[A-Za-z0-9_~-]+$/.test(id)) errors.push(prefix+'.id must contain only letters, numbers, _, ~ or -');
      else if(narrationIds.has(id)) errors.push(prefix+'.id must be unique across the sequence');
      else narrationIds.add(id);
      const target=narrationDuplicateTarget(id), sourceTarget=typeof raw.sourceTarget==='string'?raw.sourceTarget:'';
      if(!sourceTarget||sourceTarget.includes('#')||isNarrationDuplicateTarget(sourceTarget)) errors.push(prefix+'.sourceTarget must identify one real part or group');
      if(sourceTarget===target) errors.push(prefix+'.sourceTarget cannot reference itself');
      const createdAtStepKey=typeof raw.createdAtStepKey==='string'?raw.createdAtStepKey:'';
      const creationIndex=stageSegments.findIndex(segment=>timelinePlainObject(segment)&&segment.stepKey===createdAtStepKey);
      if(creationIndex<0) errors.push(prefix+'.createdAtStepKey must identify a step in the same stage');
      if(!Number.isInteger(raw.copies)||number(raw.copies,0)<1||number(raw.copies,0)>MAX_NARRATION_DUPLICATE_COPIES) errors.push(prefix+'.copies must be an integer from 1 to '+MAX_NARRATION_DUPLICATE_COPIES);
      if(finiteVector(raw.offset,3,prefix+'.offset')&&raw.kind!=='context'&&!(raw.offset as number[]).some(value=>Math.abs(value)>1e-9)) errors.push(prefix+'.offset must be non-zero');
      if(raw.buildCells!==undefined){validateRepresentationCells(raw.buildCells,prefix);if(raw.kind!=='context')errors.push(prefix+'.buildCells belongs to a context view');}
      if(raw.kind!==undefined&&raw.kind!=='context')errors.push(prefix+'.kind must be context');
      if(raw.kind==='context'&&(raw.copies!==1||raw.standsFor!==undefined||raw.destinations!==undefined||raw.columns!==undefined))errors.push(prefix+' context borrows one view, without assembled inventory or a copy grid');
      if(raw.clip!==undefined&&(raw.kind!=='context'||typeof raw.clip!=='string'||!sequenceSmartObjects(seq as unknown as TimelineSequence).some(o=>smartObjectTarget(o.record)===raw.clip&&o.record.kind===FRAME_CONTEXT_KIND)))errors.push(prefix+'.clip must name a generated frame context');
      const initialState=stage.initial as TimelineState;
      if((initialState.visible||[]).includes(target)||['pose','rotation','rotationPivot'].some(field=>Object.prototype.hasOwnProperty.call((initialState as unknown as Record<string,Record<string,unknown>>)[field]||{},target))) errors.push(prefix+' target must not appear in stage.initial');
      const standsFor=raw.standsFor==null?[]:stringList(raw.standsFor,prefix+'.standsFor');
      const standsSeen=new Set<string>();
      standsFor.forEach(token=>{
        if(!token.startsWith('occ|')||token.includes('#')) errors.push(prefix+'.standsFor accepts occ| occurrence ids only: '+token);
        else if(standsSeen.has(token)) errors.push(prefix+'.standsFor lists '+token+' twice');
        else standsSeen.add(token);
        if(token===sourceTarget) errors.push(prefix+'.standsFor must not repeat the source the copy is rendered from: '+token);
      });
      narrationLifecycle.set(target,{pattern:raw as unknown as NarrationDuplicatePattern,creationIndex,reveals:[],hides:[],standsFor});
    });
    if(stage.smartObjects!=null&&!Array.isArray(stage.smartObjects)) errors.push(stagePrefix+'.smartObjects must be a list');
    const stageStepKeySet=new Set(stageSegments.filter(timelinePlainObject).map(segment=>String(segment.stepKey||'')));
    (Array.isArray(stage.smartObjects)?stage.smartObjects:[]).forEach((raw,index)=>{
      const prefix=stagePrefix+'.smartObjects['+index+']';
      if(!strict(raw,['id','kind','descriptor','initialState','stepStates','represents','context','role','buildCells'],prefix)) return;
      if(raw.buildCells!==undefined){validateRepresentationCells(raw.buildCells,prefix);if(raw.role!=='narration')errors.push(prefix+'.buildCells belongs to a narration view');}
      if(raw.role!==undefined&&raw.role!=='build'&&raw.role!=='narration')errors.push(prefix+'.role must be build or narration');
      if(raw.role==='narration'&&raw.represents!==undefined)errors.push(prefix+' narration never represents assembled inventory');
      const id=typeof raw.id==='string'?raw.id:'', kind=typeof raw.kind==='string'?raw.kind:'';
      if(kind===FRAME_CONTEXT_KIND){
        frameContextSpecProblems(raw.context).forEach(problem=>errors.push(prefix+'.'+problem));
        if(timelinePlainObject(raw.stepStates)&&Object.keys(raw.stepStates).length) errors.push(prefix+'.stepStates must be empty: a context holds its initial state in its one step');
      }else if(raw.context!==undefined) errors.push(prefix+'.context belongs to a '+FRAME_CONTEXT_KIND+' record');
      if(raw.represents!==undefined){
        const represents=stringList(raw.represents,prefix+'.represents');
        if(Array.isArray(raw.represents)&&!raw.represents.length) errors.push(prefix+'.represents must not be empty (omit it instead)');
        represents.forEach(token=>{ const problem=smartRepresentsTokenProblem(token); if(problem) errors.push(prefix+'.represents '+problem+': '+token); });
      }
      if(!/^[A-Za-z0-9_~-]+$/.test(id)) errors.push(prefix+'.id must contain only letters, numbers, _, ~ or -');
      if(!/^[a-z0-9_-]+$/.test(kind)) errors.push(prefix+'.kind must be a lowercase slug');
      else if(SMART_OBJECT_RESERVED_KINDS.has(kind)) errors.push(prefix+'.kind must not shadow the reserved target grammar '+kind+'|');
      const target=kind+'|'+id;
      if(smartTargets.has(target)) errors.push(prefix+' target '+target+' must be unique across the sequence');
      else smartTargets.add(target);
      if(typeof raw.descriptor!=='string'||!raw.descriptor) errors.push(prefix+'.descriptor must be a non-empty string');
      if(typeof raw.initialState!=='string'||!raw.initialState) errors.push(prefix+'.initialState must be a non-empty string');
      if(!timelinePlainObject(raw.stepStates)){ errors.push(prefix+'.stepStates must be an object'); return; }
      Object.entries(raw.stepStates).forEach(([stepKey,state])=>{
        if(!stageStepKeySet.has(stepKey)) errors.push(prefix+'.stepStates key '+stepKey+' must identify a step in the same stage');
        const item=prefix+'.stepStates['+stepKey+']';
        if(typeof state==='string'){ if(!state) errors.push(item+' must be a non-empty state id'); return; }
        if(!timelinePlainObject(state)){ errors.push(item+' must be a state id or a timed state {state,startMs,durationMs}'); return; }
        const timed=state;
        const bad=Object.keys(timed).filter(field=>!['state','startMs','durationMs'].includes(field));
        if(bad.length) errors.push(item+' has unknown fields: '+bad.join(', '));
        if(typeof timed.state!=='string'||!timed.state) errors.push(item+'.state must be a non-empty state id');
        if('startMs' in timed&&!(typeof timed.startMs==='number'&&Number.isFinite(timed.startMs)&&timed.startMs>=0)) errors.push(item+'.startMs must be a non-negative number');
        if('durationMs' in timed&&!(typeof timed.durationMs==='number'&&Number.isFinite(timed.durationMs)&&timed.durationMs>0)) errors.push(item+'.durationMs must be a positive number');
      });
    });
    let heldFocus:string[]=[];
    stageSegments.forEach((segment,index)=>{
      const prefix=stagePrefix+'.segments['+index+']';
      if(!strict(segment,['kind','stepKey','durationMs','visibility','tracks','behaviors','focusEffective','bridgeBefore','sets'],prefix)) return;
      (Array.isArray(segment.sets)?segment.sets:[]).forEach((set,setIndex)=>{
        const sp=prefix+'.sets['+setIndex+']';
        if(!set||typeof set!=='object'){ errors.push(sp+' must be object'); return; }
        if(!strict(set,['id','name','members'],sp)) return;
        if(typeof set.id!=='string'||!set.id) errors.push(sp+'.id must be non-empty string');
        if(set.name!=null&&typeof set.name!=='string') errors.push(sp+'.name must be string');
        if(isStableSetEntry(set)) return;
        if(!Array.isArray(set.members)||set.members.some(member=>typeof member!=='string'||!member)) errors.push(sp+'.members must be non-empty strings');
        else if(set.members.some(member=>declaredGroupIds.has(String(member)))&&!set.members.every(member=>declaredGroupIds.has(String(member))))
          errors.push(sp+'.members mixes permanent atoms with loose occurrences; a selection set references whole atoms only (split the atom instead of listing part of it)');
      });
      if(segment.kind!=='step') errors.push(prefix+'.kind must be step');
      const segmentStepKey=typeof segment.stepKey==='string'?segment.stepKey:'';
      if(segmentStepKey) flattenedStepKeys.push(segmentStepKey);
      if(!stepKeys.has(segmentStepKey)) errors.push(prefix+'.stepKey must identify a step');
      if(claimed.has(segmentStepKey)) errors.push(prefix+'.stepKey must be unique across timelines');
      else if(stepKeys.has(segmentStepKey)) claimed.add(segmentStepKey);
      const step=stepByKey.get(segmentStepKey);
      if(step&&step.stageId!==stageId) errors.push(prefix+'.stepKey belongs to a different stageId');
      const duration=number(segment.durationMs,-1);
      if(duration<=0) errors.push(prefix+'.durationMs must be positive');
      const segmentVisibility=validateVisibility(segment.visibility,prefix+'.visibility');
      const focusEffective=stringList(segment.focusEffective,prefix+'.focusEffective');
      heldFocus=inheritedFocus(step,heldFocus);
      if(step&&JSON.stringify([...focusEffective].sort())!==JSON.stringify([...heldFocus].sort())) errors.push(prefix+'.focusEffective must match the effective step focus visible in the Sets panel');
      validateStepBehaviors(segment.behaviors,prefix+'.behaviors');
      validateTracks(segment.tracks,Math.max(0,duration),prefix+'.tracks');
      const xfBehaviors=new Map<string,Record<string,unknown>>();
      const xfScrewConflicts=new Set<string>();
      (Array.isArray(segment.tracks)?segment.tracks:[]).forEach(track=>{
        if(!track||typeof track!=='object'||!(track as TimelineTrack).xf) return;
        const cast=track as TimelineTrack, xfId=String(cast.xf);
        const merged=xfBehaviors.get(xfId)||{};
        Object.entries((cast.behaviors as Record<string,unknown>)||{}).forEach(([key,value])=>{
          if(key==='participantOrder'||key==='feed') return;
          if(key in merged&&JSON.stringify(merged[key])!==JSON.stringify(value)){
            if(key==='screwIn') xfScrewConflicts.add(xfId);
            else errors.push(prefix+' linked transform '+xfId+' has conflicting '+key+' values across its tracks; one transform means one behavior');
          }
          merged[key]=value;
        });
        xfBehaviors.set(xfId,merged);
      });
      xfScrewConflicts.forEach(xfId=>{
        const merged=xfBehaviors.get(xfId)||{};
        const magazine=merged.magazine===true||Number(merged.spreadMm)>0;
        if(!magazine) errors.push(prefix+' linked transform '+xfId+' has conflicting screwIn values across its tracks; one transform means one behavior');
      });
      const bridge=segment.bridgeBefore, bridgePrefix=prefix+'.bridgeBefore';
      let bridgeVisibility:TimelineVisibility={reveal:[],hide:[]};
      if(strict(bridge,['kind','durationMs','visibility','tracks'],bridgePrefix)){
        if(bridge.kind!=='bridge') errors.push(bridgePrefix+'.kind must be bridge');
        const bridgeDuration=number(bridge.durationMs,-1);
        if(bridgeDuration<0) errors.push(bridgePrefix+'.durationMs must be >= 0');
        bridgeVisibility=validateVisibility(bridge.visibility,bridgePrefix+'.visibility');
        validateTracks(bridge.tracks,Math.max(1,bridgeDuration),bridgePrefix+'.tracks');
      }
      const localSets=segmentSetMembers(segment,seq as unknown as TimelineSequence);
      const knownCarts=cartIndex(seq as unknown as Parameters<typeof cartIndex>[0]);
      for(const visibility of [bridgeVisibility,segmentVisibility]){
        const phase=visibility===bridgeVisibility?'bridge':'step';
        [...visibility.reveal,...visibility.hide].forEach(target=>{
          if(typeof target==='string'&&target.startsWith('set|')&&!localSets.has(target.slice(4))&&!knownCarts.has(target.slice(4))) errors.push(prefix+' '+phase+' visibility references group '+target+' that is not declared on this step (bridge and step form one unit)');
        });
        visibility.reveal.forEach(target=>narrationLifecycle.get(target)?.reveals.push({index,phase}));
        visibility.hide.forEach(target=>narrationLifecycle.get(target)?.hides.push({index,phase}));
      }
      const stepTargets=[
        ...segmentVisibility.reveal,...segmentVisibility.hide,
        ...bridgeVisibility.reveal,...bridgeVisibility.hide,
        ...(Array.isArray(segment.tracks)?segment.tracks:[]).map(track=>timelinePlainObject(track)?track.target:null),
        ...(timelinePlainObject(bridge)&&Array.isArray(bridge.tracks)?bridge.tracks:[]).map(track=>timelinePlainObject(track)?track.target:null)
      ];
      stepTargets.forEach(target=>{
        const key=String(target||'').split('#')[0];
        if(!key||isNarrationDuplicateTarget(key)) return;
        if(key.startsWith('set|')) (localSets.get(key.slice(4))||[]).forEach(member=>stageMoved.add(at(String(member).split('#'),0)));
        else if(stageAtoms.has(key)) (stageAtoms.get(key)||[]).forEach(member=>stageMoved.add(at(String(member).split('#'),0)));
        else stageMoved.add(key);
      });
      const referencedTargets=stepTargets.filter((target):target is string=>typeof target==='string'&&isNarrationDuplicateTarget(target));
      referencedTargets.forEach(target=>{
        const owner=narrationOwners.get(target);
        if(!owner) errors.push(prefix+' references unknown narration duplicate '+target);
        else if(owner!==stageId) errors.push(prefix+' references narration duplicate owned by stage '+owner);
      });
    });
    narrationLifecycle.forEach(({pattern,creationIndex,reveals,hides,standsFor},target)=>{
      const prefix=stagePrefix+'.narrationDuplicates['+pattern.id+']';
      standsFor.forEach(token=>{ if(stageMoved.has(token)) errors.push(prefix+'.standsFor names '+token+', which a step of this stage already moves; a copy stands for the twin, never for the parts the stage builds'); });
      if(standsFor.length){
        const sourceOccurrences=new Set<string>(), sourceTarget=String(pattern.sourceTarget||'');
        if(sourceTarget.startsWith('set|')){
          const creation:unknown=stageSegments[creationIndex];
          if(timelinePlainObject(creation)) (segmentSetMembers(creation,seq as unknown as TimelineSequence).get(sourceTarget.slice(4))||[]).forEach(member=>sourceOccurrences.add(at(String(member).split('#'),0)));
        }else if(stageAtoms.has(sourceTarget)) (stageAtoms.get(sourceTarget)||[]).forEach(member=>sourceOccurrences.add(at(String(member).split('#'),0)));
        else if(sourceTarget.startsWith('occ|')) sourceOccurrences.add(sourceTarget);
        standsFor.forEach(token=>{ if(sourceOccurrences.has(token)) errors.push(prefix+'.standsFor must not repeat the occurrences the copy is rendered from: '+token); });
      }
      if(reveals.length!==1||reveals[0]?.index!==creationIndex||reveals[0]?.phase!=='bridge') errors.push(prefix+' must be revealed exactly once by its creation step bridge');
      if(hides.length>1) errors.push(prefix+' may be removed only once');
      if(hides.some(item=>item.index<=creationIndex)) errors.push(prefix+' can only be removed after its creation step');
      const laterReveal=reveals.some((item,index)=>index>0||item.index!==creationIndex||item.phase!=='bridge');
      if(laterReveal) errors.push(prefix+' cannot be revealed again after creation');
      if(narrationOwners.get(target)!==stageId) errors.push(prefix+' target ownership is invalid');
    });
  }
  stepKeys.forEach(key=>{ if(!claimed.has(key)) errors.push('step '+key+' is not present in a stage timeline'); });
  const durableStepKeys=seq.steps.map(step=>timelinePlainObject(step)&&typeof step.key==='string'?step.key:'');
  if(JSON.stringify(durableStepKeys)!==JSON.stringify(flattenedStepKeys)) errors.push('seq.steps must exactly follow stageOrder and each stage segment order');
  errors.push(...validateCarts(seq as unknown as Parameters<typeof validateCarts>[0]));
  if(!errors.length){
    try{
      smartRepresentationOverlaps(seq as unknown as TimelineSequence).forEach(({stepKey,occurrence,targets})=>{
        errors.push('smart objects '+targets.join(' and ')+' both represent '+occurrence+' while visible at the end of step '+stepKey+' (an occurrence stands behind one visible smart object at a time)');
      });
    }catch(error){
      errors.push('smart object represents could not be checked against the step ends: '+(error instanceof Error?error.message:String(error)));
    }
  }
  return errors;
}
