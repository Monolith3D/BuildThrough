import * as THREE from 'three';
import { effPose, effRotationChain } from './instance.js';
import { playbackSpatialOrder } from './playback-ordering.js';
import type { OrderingBox } from './playback-ordering.js';
import { magazineFeed, magazineFeedDistance, magazineQueuePose } from './magazine-motion.js';
import { initSpin } from './meshlib.js';
import { activeBuild, meshInBuild } from './sequence.js';
import { narrationDuplicateRegistryRevision } from './narration-duplicates.js';
import { ST } from './state.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import type { BuilderSequenceStep } from './state.js';
import { rightHandScrewMotion } from './screw-motion.js';
import type { ScrewMotionTransform } from './screw-motion.js';
import type { TimelineState, TimelineTrack } from './stage-timeline.js';
import { buildOverrides, clamp, ease, groupMembers, inVar } from './util.js';
import { must } from './checked.js';
import { rotationChangesPlacement } from './stagger-slots.js';

type PlaybackVector3=readonly [number,number,number];

interface PlaybackSeat { x:number;y:number;z:number }

export interface PlaybackMagazinePlan {
  groupStart:number;
  order:number;
  gap:number;
  stagedOffset:number;
}

export interface PlaybackRuntimeRow {
  mesh:THREE.Mesh;
  key:string;
  cv:number;
  seat:PlaybackSeat;
  p0:PlaybackVector3;
  p1:PlaybackVector3;
  dx:number;
  dy:number;
  dz:number;
  dist:number;
  start:number;
  duration:number;
  stagger:number;
  slotOffset?:number;
  scheduled:boolean;
  rotates:boolean;
  screw:boolean;
  screwPhases?:{startMs:number;durationMs:number;from:PlaybackVector3;to:PlaybackVector3}[]|undefined;
  magazine:PlaybackMagazinePlan|null;
}

interface PlaybackFrame {
  tt:number;
  timelineState:Partial<TimelineState>|null;
  poses?:(key:string)=>string|null; rotations?:(key:string)=>string|null;
  entranceDistance?:number;
  entranceRight?:THREE.Vector3;
  unison?:number|null;
}

interface PlaybackRowResult {
  progress:number;
  spinAngle:number;
  position:PlaybackVector3;
}

export interface PlaybackOrderingStep extends BuilderSequenceStep {
  id:string;
  start:TimelineState;
  finish:TimelineState;
}

const orderVector=new THREE.Vector3(), orderBoxScratch=new THREE.Box3(), orderMatrix=new THREE.Matrix4();
const motionVector=new THREE.Vector3(), motionBoxScratch=new THREE.Box3();
let orderScopeSeq=0;
const orderScopeIds=new WeakMap<object,number>();
function orderScopeId(value:object|null|undefined){
  if(!value) return 0;
  let id=orderScopeIds.get(value);
  if(!id){ id=++orderScopeSeq; orderScopeIds.set(value,id); }
  return id;
}

function playbackUnitWorldBox(keys:string[],stage:Partial<TimelineState>|undefined,cv?:number){
  const box=new THREE.Box3(), poses=buildOverrides(stage?.pose);
  keys.forEach(key=>{
    const entry=MODEL_STATE.registry.get(key); if(!entry) return;
    const pose=effPose(stage,key,cv,poses);
    entry.meshes.forEach(mesh=>{
      const meshCv=mesh.userData.cellVi!=null?mesh.userData.cellVi:entry.vi;
      if((cv!=null&&meshCv!=null&&meshCv!==cv)||!mesh.geometry||!meshInBuild(key,mesh)||!inVar(entry,cv)) return;
      if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bounds=mesh.geometry.boundingBox; if(!bounds) return;
      const seat=mesh.userData.seat||{x:0,y:0,z:0}, baseQuat=mesh.userData.baseQuat||mesh.quaternion;
      orderMatrix.compose(orderVector.set(seat.x+pose[0],seat.y+pose[1],seat.z+pose[2]),baseQuat,mesh.scale);
      if(mesh.parent) orderMatrix.premultiply(mesh.parent.matrixWorld);
      box.union(orderBoxScratch.copy(bounds).applyMatrix4(orderMatrix));
    });
  });
  return box.isEmpty()?null:box;
}

export function playbackAutoOrder(step:PlaybackOrderingStep,units:string[],movers:Set<string>,fromStart=false,cv?:number){
  if(units.length<2) return units;
  const cache=ST._aoCache||(ST._aoCache=new Map<string,string[]>());
  const build=activeBuild(), buildTag=build?`${orderScopeId(build)}:${build.config?JSON.stringify(build.config):''}`:'';
  const cacheKey=`${step.id}:${SEQUENCE_STATE.seqRev}:${orderScopeId(MODEL_STATE.registry)}:${narrationDuplicateRegistryRevision()}:${cv??''}:${buildTag}:${fromStart?'c:':''}${units.join('¦')}`;
  const cached=cache.get(cacheKey); if(cached) return cached;
  ST.spreadRoot.updateMatrixWorld(true);
  const info=units.map(id=>{
    const keys=MODEL_STATE.registry.has(id)?[id]:groupMembers(id).filter(key=>movers.has(key));
    const b0=playbackUnitWorldBox(keys,step.start,cv), b1=playbackUnitWorldBox(keys,step.finish,cv);
    const bounds=(box:THREE.Box3|null):OrderingBox|null=>box?[box.min.toArray(),box.max.toArray()]:null;
    return {id,b0:bounds(b0),b1:bounds(b1)};
  });
  const ordered=playbackSpatialOrder(info,fromStart);
  if(cache.size>40) cache.clear();
  cache.set(cacheKey,ordered);
  return ordered;
}

export function playbackPartMotionBox(key:string,stage:Partial<TimelineState>|undefined,cv?:number,poses=buildOverrides(stage?.pose)){
  const entry=MODEL_STATE.registry.get(key), box=new THREE.Box3();
  if(!entry) return null;
  const pose=effPose(stage,key,cv,poses);
  entry.meshes.forEach(mesh=>{
    const meshCv=mesh.userData.cellVi!=null?mesh.userData.cellVi:entry.vi;
    if((cv!=null&&meshCv!=null&&meshCv!==cv)||!mesh.geometry||!meshInBuild(key,mesh)||!inVar(entry,cv)) return;
    if(!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bounds=mesh.geometry.boundingBox; if(!bounds) return;
    const seat=mesh.userData.seat||{x:0,y:0,z:0}, baseQuat=mesh.userData.baseQuat||mesh.quaternion;
    orderMatrix.compose(motionVector.set((seat.x||0)+pose[0],(seat.y||0)+pose[1],(seat.z||0)+pose[2]),baseQuat,mesh.scale);
    box.union(motionBoxScratch.copy(bounds).applyMatrix4(orderMatrix));
  });
  return box.isEmpty()?null:box;
}

const screwMotion:ScrewMotionTransform={progress:0,threadProgress:0,angle:0,axisX:0,axisY:0,axisZ:0};
const screwQuat=new THREE.Quaternion(), screwAxis=new THREE.Vector3(), screwOffset=new THREE.Vector3();
const entranceOffset=new THREE.Vector3(), entranceQuat=new THREE.Quaternion();
const timelinePoint=new THREE.Vector3(), timelineQuat=new THREE.Quaternion(), timelineBaseQuat=new THREE.Quaternion();

export function playbackEntranceOffset(target:THREE.Vector3,parent:THREE.Object3D,distance:number,right:THREE.Vector3,progress:number){
  return target.copy(right).applyQuaternion(parent.getWorldQuaternion(entranceQuat).invert()).multiplyScalar(distance*(1-progress));
}

function applyTimelineRotation(mesh:THREE.Mesh,state:Partial<TimelineState>|null,rotations:PlaybackFrame['rotations'],key:string,cv:number,bx:number,by:number,bz:number,ox:number,oy:number,oz:number){
  if(!state) return false;
  const chain=effRotationChain(state,key,cv,rotations);
  if(!chain.length) return false;
  if(mesh.userData.baseQuat===undefined) initSpin(mesh);
  timelinePoint.set(bx,by,bz);
  timelineQuat.identity();
  chain.forEach(item=>{
    timelinePoint.sub(item.pivot).applyQuaternion(item.quaternion).add(item.pivot);
    timelineQuat.multiply(item.quaternion);
  });
  timelineBaseQuat.copy(mesh.userData.spun?mesh.quaternion:must(mesh.userData.baseQuat,'rest orientation'));
  mesh.position.set(timelinePoint.x+ox,timelinePoint.y+oy,timelinePoint.z+oz);
  mesh.quaternion.copy(timelineQuat).multiply(timelineBaseQuat);
  mesh.userData.timelineRotated=true;
  return true;
}

export function playbackSlotOffset(part:{slot?:number|undefined;stagger?:number|undefined;offset?:number|undefined}|null|undefined){
  const offset=part?.offset!=null?Number(part.offset):(Number(part?.slot)||0)*(Number(part?.stagger)||0);
  return Number.isFinite(offset)&&offset>0?offset:0;
}

export function playbackFrameState(timelineState:Partial<TimelineState>){
  let poses:ReturnType<typeof buildOverrides>|undefined, rotations:typeof poses;
  return {timelineState,poses:(key:string)=>(poses??=buildOverrides(timelineState.pose))(key),rotations:(key:string)=>(rotations??=buildOverrides(timelineState.rotation))(key)};
}
export function playbackTimelineFrame<State>(tt:number,duration:number,sample:(timeMs:number)=>State){
  const states=new Map<number,State>();
  return (slotOffset=0)=>{
    const time=Math.min(duration,Math.max(0,tt-slotOffset));
    let state=states.get(time);
    if(state===undefined){ state=sample(time); states.set(time,state); }
    return state;
  };
}

export function playbackUsesTimelineTranslation(tracks:TimelineTrack[],duration:number){
  const translations=tracks.filter(track=>track.channel==='translation');
  return translations.some(track=>track.behaviors?.progress!==undefined)||(translations.length>0&&rotationChangesPlacement(tracks))||translations.length>1||translations.some(track=>(+track.startMs||0)!==0||Math.abs((+track.durationMs||duration)-duration)>1e-6);
}

export function samplePlaybackRuntimeRow(row:Omit<PlaybackRuntimeRow,'mesh'|'seat'|'rotates'>,frame:PlaybackFrame):PlaybackRowResult{
  const {key,cv,p0,p1,dx,dy,dz,dist,start,duration,stagger,scheduled,screw,magazine}=row;
  const ptime=clamp((frame.tt-start)/Math.max(1,duration),0,1);
  let progress=ease(ptime), spinAngle=0;
  if(screw){
    const motion=rightHandScrewMotion(ptime,dx,dy,dz,dist,screwMotion);
    progress=motion.progress;
    spinAngle=motion.angle;
    if(spinAngle) screwAxis.set(motion.axisX,motion.axisY,motion.axisZ);
  }
  if(row.screwPhases){
    spinAngle=0;
    for(const phase of row.screwPhases){
      if(frame.tt<=phase.startMs)continue;
      const dx=phase.to[0]-phase.from[0],dy=phase.to[1]-phase.from[1],dz=phase.to[2]-phase.from[2],dist=Math.hypot(dx,dy,dz);
      if(dist<=1e-9)continue;
      const motion=rightHandScrewMotion((frame.tt-phase.startMs)/phase.durationMs,dx,dy,dz,dist,screwMotion);
      spinAngle+=motion.angle;screwAxis.set(motion.axisX,motion.axisY,motion.axisZ);
    }
  }
  const unison=frame.unison;
  if(unison!=null){ progress=unison; spinAngle=0; }
  let startPose:PlaybackVector3=p0, interpolate=true;
  if(magazine){
    const feed=magazineFeed(frame.tt-magazine.groupStart,duration,stagger);
    const feedDistance=magazineFeedDistance(feed,magazine.order,magazine.gap);
    const staged=magazineQueuePose(p0,p1,magazine.stagedOffset,0);
    if(unison!=null){
      startPose=[
        staged[0]+(p1[0]-staged[0])*unison,
        staged[1]+(p1[1]-staged[1])*unison,
        staged[2]+(p1[2]-staged[2])*unison,
      ];
      interpolate=false;
    }else startPose=magazineQueuePose(p0,p1,magazine.stagedOffset,feedDistance);
  }
  if(screw&&magazine&&unison==null&&!row.screwPhases){
    const mx=p1[0]-startPose[0],my=p1[1]-startPose[1],mz=p1[2]-startPose[2];
    const motion=rightHandScrewMotion(ptime,mx,my,mz,Math.hypot(mx,my,mz),screwMotion);
    progress=motion.progress;spinAngle=motion.angle;
    if(spinAngle)screwAxis.set(motion.axisX,motion.axisY,motion.axisZ);
  }
  const sampled=scheduled&&frame.timelineState?effPose(frame.timelineState,key,cv,frame.poses):null;
  const position:PlaybackVector3=sampled||(!interpolate?startPose:[
    startPose[0]+(p1[0]-startPose[0])*progress,
    startPose[1]+(p1[1]-startPose[1])*progress,
    startPose[2]+(p1[2]-startPose[2])*progress,
  ]);
  return {progress,spinAngle,position};
}

export function applyPlaybackRuntimeRow(row:PlaybackRuntimeRow,frame:PlaybackFrame):PlaybackRowResult{
  const {mesh,key,cv,seat}=row;
  const result=samplePlaybackRuntimeRow(row,frame);
  const {progress,spinAngle,position}=result;
  const bx=seat.x+position[0], by=seat.y+position[1], bz=seat.z+position[2];
  if(spinAngle){
    if(mesh.userData.baseQuat===undefined) initSpin(mesh);
    const spinOffset=mesh.userData.spinOffset;
    screwQuat.setFromAxisAngle(screwAxis,spinAngle);
    mesh.quaternion.copy(screwQuat).multiply(must(mesh.userData.baseQuat,'rest orientation'));
    const offset=must(spinOffset,'spin offset');
    screwOffset.copy(offset).applyQuaternion(screwQuat);
    mesh.position.set(bx+offset.x-screwOffset.x,by+offset.y-screwOffset.y,bz+offset.z-screwOffset.z);
    mesh.userData.spun=true;
  }else{
    const entranceDistance=frame.entranceDistance||0, entranceRight=frame.entranceRight;
    if(entranceDistance&&entranceRight&&mesh.parent){
      playbackEntranceOffset(entranceOffset,mesh.parent,entranceDistance,entranceRight,progress);
      mesh.position.set(bx+entranceOffset.x,by+entranceOffset.y,bz+entranceOffset.z);
    }else mesh.position.set(bx,by,bz);
    if(mesh.userData.spun){ mesh.quaternion.copy(must(mesh.userData.baseQuat,'rest orientation')); mesh.userData.spun=false; }
  }
  if(!spinAngle&&mesh.userData.timelineRotated){
    mesh.quaternion.copy(must(mesh.userData.baseQuat,'rest orientation'));
    mesh.userData.timelineRotated=false;
  }
  if(row.rotates) applyTimelineRotation(mesh,frame.timelineState,frame.rotations,key,cv,seat.x,seat.y,seat.z,mesh.position.x-seat.x,mesh.position.y-seat.y,mesh.position.z-seat.z);
  return result;
}
