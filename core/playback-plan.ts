import { ST } from './state.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at } from './checked.js';
import { playbackParticipantLeaders, playbackParticipantSlots } from './playback-ordering.js';
import { ancestorsOf, effPose, functionalParticipantKey, movingParts } from './instance.js';
import { magazineQueuePlan, safeMagazineStagger } from './magazine-motion.js';
import { partMotionExtent, slotPartEnd, staggerSlotOffsets, unionExtent } from './stagger-slots.js';
import type { SlotExtent } from './stagger-slots.js';
import { activeBuild, logicalBuildPaths, playbackVariant, variantInBuild } from './sequence.js';
import type { LogicalBuildPath } from './sequence.js';
import { stepHasResolvedFaceHighlights } from './scoped-operations.js';
import { sequenceSmartObjects, smartObjectTarget, smartStepStateTiming, timelineRecord, timelineRecordTracks, timelineTrackBehavior } from './stage-timeline.js';
import type { TimelineRecord, TimelineState, TimelineStep, TimelineTrack } from './stage-timeline.js';
import { bundleParticipantOrder, trackSlotGroup, transformBundles } from './playback-bundles.js';
import type { PlaybackTransformBundle } from './playback-bundles.js';
export type { PlaybackTransformBundle } from './playback-bundles.js';
import { activeBuildOverrideTarget, buildOverrides, inVar } from './util.js';
import { playbackAutoOrder, playbackPartMotionBox } from './playback-runtime.js';
import type { PlaybackOrderingStep } from './playback-runtime.js';

export interface PlaybackPartPlan {
  slot:number;start:number;duration:number;stagger:number;screw?:boolean;
  offset?:number;
  begin?:number;
  end?:number;
  spreadGroup?:string;spread?:number;spreadBase?:number;spreadStart?:number;spreadOrder?:number;
  spreadOffset?:number;spreadMin?:number;spreadMax?:number;
}

export interface PlaybackCellPlan {
  span:number;dur:number;stag:number;delay:number;entrance:boolean;transformOwned:true;
  parts:Record<string,PlaybackPartPlan>;
}

export interface PlaybackMotionPlan { v:2;cells:Record<string,PlaybackCellPlan> }

export interface CompiledPlaybackStep {
  motion:PlaybackMotionPlan;
  slots:Map<number,Map<string,number>>;
  bundles:PlaybackTransformBundle[];
}

interface MotionInterval { min:number;max:number }
interface MagazineCellPlan {
  base:number;gap:number;orderBySlot:Map<number,number>;offsetBySlot:Map<number,number>;intervalBySlot:Map<number,MotionInterval>;
}
type MagazinePlans=Map<string,Map<number,MagazineCellPlan>>;
interface PlaybackPlanCacheEntry {
  sequence:typeof SEQUENCE_STATE.SEQ;revision:number;registry:typeof MODEL_STATE.registry;matrix:typeof MATRIX_STATE.MAT;build:ReturnType<typeof activeBuild>;
  previewVariant:number|null;variants:typeof MODEL_STATE.variants;paths:typeof ST._logicalBuildPaths;compiled:CompiledPlaybackStep;
}

const compiledPlaybackCache=new WeakMap<TimelineStep,PlaybackPlanCacheEntry>();
const isMagazineBundle=(behaviors:PlaybackTransformBundle['behaviors']|undefined)=>behaviors?.magazine===true||Number(behaviors?.spreadMm)>0;
const bundlePlanId=(bundle:PlaybackTransformBundle)=>bundle.xf?('xf|'+bundle.xf):('set|'+bundle.set);

function stepSequence(){
  if(!SEQUENCE_STATE.SEQ) throw new Error('Playback planning requires an active sequence.');
  return SEQUENCE_STATE.SEQ;
}

export function playbackTimelineTracks(record:TimelineRecord|null,key:string,cv:number):TimelineTrack[]{
  if(!record) return [];
  const targets=new Set([key,key+'#'+cv,...ancestorsOf(key)]);
  const tracks=timelineRecordTracks(record);
  const scoped=activeBuildOverrideTarget(key,tracks.map(track=>track.target));
  if(scoped) targets.add(scoped);
  return tracks.filter(track=>targets.has(track.target));
}

export function playbackTransformBundles(step:TimelineStep):PlaybackTransformBundle[]{
  const sequence=stepSequence(), index=sequence.steps.indexOf(step), record=timelineRecord(sequence,index);
  const bundles=transformBundles(timelineRecordTracks(record));
  if(!bundles.length){
    const duration=Math.max(1,Number(step.anim?.duration)||600), stagger=Math.max(0,Number(step.anim?.stagger)||0);
    new Set(step.staggerIn||[]).forEach(target=>{
      const spread=Math.max(0,Number(sequence.groups.find(group=>group.id===target)?.spread)||0);
      bundles.push({target,startMs:0,durationMs:duration,tracks:[],behaviors:{magazine:spread>0,staggerMs:stagger,spreadMm:spread}});
    });
  }
  return bundles.sort((a,b)=>a.startMs-b.startMs||a.target.localeCompare(b.target));
}

function transformMembers(target:string,movers:Set<string>):string[]{
  const base=at(String(target||'').split('#'),0);
  return MODEL_STATE.registry.has(base)?(movers.has(base)?[base]:[]):[...movers].filter(key=>ancestorsOf(key).includes(base));
}

function bundleMembers(bundle:PlaybackTransformBundle,movers:Set<string>):string[]{
  if((bundle.set||bundle.xf)&&bundle.targets&&bundle.targets.length){
    const out:string[]=[];
    bundle.targets.forEach(target=>{ const base=at(String(target||'').split('#'),0); if(base&&movers.has(base)&&!out.includes(base)) out.push(base); });
    return out;
  }
  return transformMembers(bundle.target,movers);
}

function bundleParticipantKey(bundle:PlaybackTransformBundle,key:string):string{
  return functionalParticipantKey((bundle.set||bundle.xf)?key:bundle.target,key);
}

export function playbackBuildSlots(step:TimelineStep,bundles:PlaybackTransformBundle[]=playbackTransformBundles(step)):Map<number,Map<string,number>>{
  const moversArr=movingParts(step), movers=new Set(moversArr);
  const activeVariant=playbackVariant();
  const cells:number[]=activeVariant!=null?[activeVariant]:MODEL_STATE.variants.flatMap(variant=>variant!=null?[variant.vi]:[]);
  const slotByCell=new Map<number,Map<string,number>>();
  cells.forEach(vi=>{
    const slot=new Map<string,number>();
    slotByCell.set(vi,slot);
    const paths=logicalBuildPaths(vi)||[null];
    paths.forEach((path:LogicalBuildPath|null)=>{
      const local=new Map<string,number>();
      const here=(key:string)=>{
        const entry=MODEL_STATE.registry.get(key);
        if(!(entry&&inVar(entry,vi)&&variantInBuild(key,vi))) return false;
        if(!path||!path.spec) return true;
        if(path.spec.exclude) return !path.spec.exclude.has(key);
        return !path.spec.keep||path.spec.keep.has(key);
      };
      const moversHere=new Set(moversArr.filter(here));
      moversHere.forEach(key=>local.set(key,0));
      bundles.forEach(bundle=>{
        const members=bundleMembers(bundle,movers).filter(here);
        if(!members.length) return;
        const groupOf=new Map<string,string>();
        const groups=bundle.xf&&bundle.groups&&bundle.groups.length>1?bundle.groups:[];
        if(groups.length) bundle.tracks.forEach(track=>{const base=at(String(track.target||'').split('#'),0),group=trackSlotGroup(bundle,track);if(base&&group&&(!groupOf.has(base)||group!==track.set)) groupOf.set(base,group);});
        const participants=members.map(id=>({id,representative:bundleParticipantKey(bundle,id),group:groupOf.get(id)||''}));
        const spatial=playbackAutoOrder(step as PlaybackOrderingStep,playbackParticipantLeaders(participants),moversHere,isMagazineBundle(bundle.behaviors),vi);
        const plan=playbackParticipantSlots(participants,spatial,{groups,participantOrder:bundleParticipantOrder(bundle,members)});
        plan.slots.forEach((slot,key)=>local.set(key,slot));
      });
      local.forEach((value,key)=>slot.set(key,Math.max(slot.get(key)??-1,value)));
    });
  });
  return slotByCell;
}

interface SpreadGroupPlanSource { id:string; spread:number; members?:Set<string> }
function timelineSpreadGroups(step:TimelineStep,bundles:PlaybackTransformBundle[]):SpreadGroupPlanSource[]{
  const sequence=stepSequence(), index=sequence.steps.indexOf(step), selected=new Set(step.staggerIn||[]);
  const setGroups:SpreadGroupPlanSource[]=[];
  bundles.forEach(bundle=>{
    if(!isMagazineBundle(bundle.behaviors)) return;
    if((bundle.set||bundle.xf)&&bundle.targets&&bundle.targets.length){
      const spread=Number(bundle.behaviors.spreadMm)||0;
      if(spread>0) setGroups.push({id:bundlePlanId(bundle),spread,members:new Set(bundle.targets.map(target=>at(String(target||'').split('#'),0)))});
      return;
    }
    selected.add(at(String(bundle.target).split('#'),0));
  });
  return setGroups.concat(sequence.groups.filter(group=>selected.has(group.id)).map(group=>{
    const behavior=timelineTrackBehavior(sequence,index,[group.id]);
    return {id:group.id,spread:behavior.spreadMm!=null?+behavior.spreadMm:Number(group.spread)||0};
  }).filter(group=>group.spread>0));
}

function buildMagazinePlans(step:TimelineStep,S0:Partial<TimelineState>,S1:Partial<TimelineState>,poses0:ReturnType<typeof buildOverrides>,poses1:ReturnType<typeof buildOverrides>,slots:Map<number,Map<string,number>>,bundles:PlaybackTransformBundle[]):MagazinePlans{
  const plans:MagazinePlans=new Map();
  timelineSpreadGroups(step,bundles).forEach(group=>{
    slots.forEach((cellSlots,cv)=>{
      const bySlot=new Map<number,string[]>();
      cellSlots.forEach((slot,key)=>{
        const inGroup=group.members?group.members.has(key):ancestorsOf(key).includes(group.id);
        if(!inGroup) return;
        const p0=effPose(S0,key,cv,poses0),p1=effPose(S1,key,cv,poses1);
        if(Math.hypot(p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2])>1e-3){ const list=bySlot.get(slot)||[]; list.push(key); bySlot.set(slot,list); }
      });
      const rows=[...bySlot].sort((a,b)=>a[0]-b[0]).map(([slot,keys])=>({slot,keys}));
      const queue=magazineQueuePlan(rows.map(row=>{
        const p0=effPose(S0,at(row.keys,0),cv,poses0),p1=effPose(S1,at(row.keys,0),cv,poses1);
        const boxes=row.keys.flatMap(key=>{
          const box=playbackPartMotionBox(key,S0,cv,poses0);
          return box?[[box.min.toArray(),box.max.toArray()] as const]:[];
        });
        return {travel:p1.map((value,i)=>value-at(p0,i)),boxes};
      }),group.spread);
      if(!queue) return;
      const orderBySlot=new Map<number,number>(),offsetBySlot=new Map<number,number>(),intervalBySlot=new Map<number,MotionInterval>();
      rows.forEach((row,order)=>{ orderBySlot.set(row.slot,order); offsetBySlot.set(row.slot,at(queue,order).offset); intervalBySlot.set(row.slot,at(queue,order)); });
      let groupPlans=plans.get(group.id); if(!groupPlans){ groupPlans=new Map(); plans.set(group.id,groupPlans); }
      groupPlans.set(cv,{base:at(rows,0).slot,gap:group.spread,orderBySlot,offsetBySlot,intervalBySlot});
    });
  });
  return plans;
}

export function compilePlaybackStep(index:number):CompiledPlaybackStep{
  const sequence=stepSequence(),step=sequence.steps[index],build=activeBuild(),activeVariant=playbackVariant();
  if(!step) throw new Error('Playback step '+index+' does not exist.');
  const cached=compiledPlaybackCache.get(step);
  if(cached&&cached.sequence===sequence&&cached.revision===(SEQUENCE_STATE.seqRev||0)&&cached.registry===MODEL_STATE.registry&&cached.matrix===MATRIX_STATE.MAT&&cached.build===build&&cached.previewVariant===activeVariant&&cached.variants===MODEL_STATE.variants&&cached.paths===ST._logicalBuildPaths) return cached.compiled;
  const S0=step.start||{visible:[],pose:{}},S1=step.finish||{visible:[],pose:{}},poses0=buildOverrides(S0.pose),poses1=buildOverrides(S1.pose),dur=(step.anim&&step.anim.duration)||600,delay=0;
  const record=timelineRecord(sequence,index),bundles=playbackTransformBundles(step),slots=playbackBuildSlots(step,bundles),movers=movingParts(step),moverSet=new Set(movers);
  const motionFor=(key:string,cv:number)=>{
    const tracks=playbackTimelineTracks(record,key,cv),ids=new Set(tracks.map(track=>[track.target,+track.startMs||0,+track.durationMs||1].join('|')));
    const hits=(item:PlaybackTransformBundle)=>((item.set||item.xf)&&item.targets?item.targets:[item.target]).some(target=>ids.has([target,item.startMs,item.durationMs].join('|')));
    const bundle=bundles.find(item=>hits(item)&&item.tracks.some(track=>track.channel==='translation'))
      ||bundles.find(item=>hits(item))
      ||(!record?bundles.find(item=>transformMembers(item.target,new Set([key])).includes(key)):null)||null;
    const duration=bundle?.durationMs||dur,raw=Math.max(0,Number(bundle?.behaviors.staggerMs)||0);
    return {bundle,start:bundle?.startMs||0,duration,stagger:safeMagazineStagger(duration,raw,isMagazineBundle(bundle?.behaviors))};
  };
  const timelineTargets=timelineRecordTracks(record).map(track=>track.target);
  const isScrew=(key:string,cv:number)=>{
    const targets=[key,key+'#'+cv,...ancestorsOf(key)],scoped=activeBuildOverrideTarget(key,timelineTargets);
    if(scoped) targets.push(scoped);
    return timelineTrackBehavior(sequence,index,targets).screwIn===true;
  };
  const magazinePlans=buildMagazinePlans(step,S0,S1,poses0,poses1,slots,bundles),cells:Record<string,PlaybackCellPlan>={};
  const stag=Math.max(0,...bundles.map(bundle=>safeMagazineStagger(bundle.durationMs,Math.max(0,Number(bundle.behaviors.staggerMs)||0),isMagazineBundle(bundle.behaviors))));
  slots.forEach((cellSlots,cv)=>{
    const parts:Record<string,PlaybackPartPlan>={},visibleStart=new Set(S0.visible||[]),visibleFinish=new Set(S1.visible||[]);
    let span=dur;
    const pools=new Map<PlaybackTransformBundle|null,{extents:Map<number,SlotExtent>;count:number}>(), extentOf=new Map<string,SlotExtent>();
    cellSlots.forEach((slot,key)=>{
      if(!MODEL_STATE.registry.get(key)||!moverSet.has(key)) return;
      const timing=motionFor(key,cv), extent=partMotionExtent(playbackTimelineTracks(record,key,cv),timing.start,timing.duration);
      const pool=pools.get(timing.bundle)||{extents:new Map<number,SlotExtent>(),count:0};
      pool.extents.set(slot,unionExtent(pool.extents.get(slot),extent)); pool.count=Math.max(pool.count,slot+1);
      pools.set(timing.bundle,pool); extentOf.set(key,extent);
    });
    const offsetsOf=new Map<PlaybackTransformBundle|null,number[]>();
    const slotOffset=(timing:ReturnType<typeof motionFor>,slot:number)=>{
      let offsets=offsetsOf.get(timing.bundle);
      if(!offsets){ const pool=pools.get(timing.bundle); offsets=staggerSlotOffsets(pool?.extents||new Map(),pool?.count||0,timing.start,timing.duration,timing.stagger); offsetsOf.set(timing.bundle,offsets); }
      return offsets[slot]??slot*timing.stagger;
    };
    cellSlots.forEach((slot,key)=>{
      const entry=MODEL_STATE.registry.get(key); if(!entry||!moverSet.has(key)) return;
      const timing=motionFor(key,cv),offset=slotOffset(timing,slot),start=timing.start+offset,p0=effPose(S0,key,cv,poses0),p1=effPose(S1,key,cv,poses1),dist=Math.hypot(p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]);
      const part:PlaybackPartPlan={slot,start,duration:timing.duration,stagger:timing.stagger};
      if(offset!==slot*timing.stagger) part.offset=offset;
      const extent=extentOf.get(key);
      if(extent&&offset+extent.lo<start) part.begin=offset+extent.lo;
      if(extent&&offset+extent.hi>start+timing.duration) part.end=offset+extent.hi;
      if(isScrew(key,cv)&&dist>1e-3) part.screw=true;
      let group=ancestorsOf(key).find(id=>magazinePlans.has(id));
      if(!group){
        const owner=bundles.find(item=>(item.set||item.xf)&&item.targets&&isMagazineBundle(item.behaviors)&&item.targets.some(target=>at(String(target||'').split('#'),0)===key));
        if(owner){ const planId=bundlePlanId(owner); if(magazinePlans.has(planId)) group=planId; }
      }
      if(group&&dist>1e-3&&timing.stagger>0){
        const plan=magazinePlans.get(group)?.get(cv),order=plan&&plan.orderBySlot.get(slot),interval=plan&&plan.intervalBySlot.get(slot),offset=plan&&plan.offsetBySlot.get(slot);
        if(plan&&order!=null&&interval&&offset!=null){
          part.spreadGroup=group; part.spread=plan.gap; part.spreadBase=plan.base; part.spreadStart=timing.start+slotOffset(timing,plan.base);
          part.spreadOrder=order; part.spreadOffset=offset; part.spreadMin=interval.min; part.spreadMax=interval.max;
        }
      }
      parts[key]=part;
      if(entry.meshes.length&&(visibleStart.has(key)||visibleFinish.has(key))) span=Math.max(span,slotPartEnd(part,start,timing.duration));
    });
    if(record){
      sequenceSmartObjects(sequence).forEach(item=>{
        if(item.stageId!==record.stageId) return;
        const timing=smartStepStateTiming(item.record.stepStates?.[record.segment.stepKey]);
        if(!timing||!(timing.durationMs>0)) return;
        const key=smartObjectTarget(item.record);
        parts[key]={slot:0,start:timing.startMs,duration:timing.durationMs,stagger:0};
        span=Math.max(span,timing.startMs+timing.durationMs);
      });
    }
    const entrance=index===0&&!stepHasResolvedFaceHighlights(step,build)&&!movers.some(key=>{ const entry=MODEL_STATE.registry.get(key); return entry&&inVar(entry,cv); })&&(step.finish?.visible||[]).some(key=>{ const entry=MODEL_STATE.registry.get(key); return entry&&inVar(entry,cv); });
    cells[String(cv)]={span:Math.max(1,span),dur,stag,delay,entrance,transformOwned:true,parts};
  });
  const compiled:CompiledPlaybackStep={motion:{v:2,cells},slots,bundles};
  compiledPlaybackCache.set(step,{sequence,revision:SEQUENCE_STATE.seqRev||0,registry:MODEL_STATE.registry,matrix:MATRIX_STATE.MAT,build,previewVariant:activeVariant,variants:MODEL_STATE.variants,paths:ST._logicalBuildPaths,compiled});
  return compiled;
}
