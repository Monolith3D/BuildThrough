import { at } from './checked.js';

type Vector3Tuple=readonly [number,number,number];
interface Interval { min?:number;max?:number }
export interface MagazineQueueRow {
  travel:readonly number[];
  boxes:(readonly [readonly number[],readonly number[]])[];
}
interface MagazineQueueEntry { min:number;max:number;offset:number }

export function magazineQueuePlan(rows:MagazineQueueRow[], spreadMm:number):MagazineQueueEntry[]|null{
  if(!rows.length) return null;
  let direction:number[]|null=null;
  const intervals:{min:number;max:number}[]=[];
  for(const row of rows){
    const length=Math.hypot(...row.travel);
    if(length<=1e-3||!row.boxes.length) return null;
    const unit=row.travel.map(value=>value/length);
    if(direction&&direction.reduce((sum,value,i)=>sum+value*at(unit,i),0)<0.98) return null;
    direction ||= unit;
    let min=Infinity,max=-Infinity;
    for(const box of row.boxes){
      let low=0,high=0;
      for(let i=0;i<3;i++){
        low+=at(unit,i)*at(box[at(unit,i)>=0?0:1],i);
        high+=at(unit,i)*at(box[at(unit,i)>=0?1:0],i);
      }
      min=Math.min(min,low);max=Math.max(max,high);
    }
    intervals.push({min,max});
  }
  const offsets=magazineStagedOffsets(intervals,spreadMm);
  return intervals.map((interval,index)=>({...interval,offset:at(offsets,index)}));
}

function finiteNonNegative(value:unknown, fallback=0){
  return (typeof value==='number' && Number.isFinite(value)) ? Math.max(0,value) : fallback;
}

export function safeMagazineStagger(durationMs:unknown, staggerMs:unknown, enabled:boolean){
  const duration=finiteNonNegative(durationMs);
  const stagger=finiteNonNegative(staggerMs);
  return enabled && stagger>0 ? Math.max(stagger,duration) : stagger;
}

export function magazineFeed(elapsedMs:unknown, durationMs:unknown, staggerMs:unknown){
  const elapsed=finiteNonNegative(elapsedMs);
  const duration=Math.max(1,finiteNonNegative(durationMs,1));
  const stagger=finiteNonNegative(staggerMs);
  if(stagger<=0) return 0;
  const completed=Math.floor(elapsed/stagger);
  const inside=elapsed-completed*stagger;
  const phase=Math.min(1,inside/duration);
  const eased=phase*phase*(3-2*phase);
  return completed+eased;
}

export function magazineFeedDistance(feedSlots:unknown, partOrder:unknown, spreadMm:unknown){
  return Math.min(finiteNonNegative(feedSlots),finiteNonNegative(partOrder))*finiteNonNegative(spreadMm);
}

export function magazineStagedOffsets(intervals:Interval[]|null|undefined, spreadMm:unknown){
  const gap=finiteNonNegative(spreadMm);
  if(!Array.isArray(intervals) || !intervals.length) return [];
  const offsets=[0];
  for(let index=1;index<intervals.length;index++){
    const previous=intervals[index-1]||{}, current=intervals[index]||{};
    const previousMin=typeof previous.min==='number'&&Number.isFinite(previous.min)?previous.min:0;
    const currentMax=typeof current.max==='number'&&Number.isFinite(current.max)?current.max:0;
    offsets.push(at(offsets,index-1)+Math.max(0,currentMax-previousMin+gap));
  }
  return offsets;
}

export function magazineQueuePose(startPose:Vector3Tuple, finishPose:Vector3Tuple, stagedOffsetMm:unknown, feedDistanceMm:unknown=0):Vector3Tuple{
  const p0=startPose, p1=finishPose;
  const dx=p1[0]-p0[0], dy=p1[1]-p0[1], dz=p1[2]-p0[2];
  const distance=Math.hypot(dx,dy,dz);
  const queueDistance=finiteNonNegative(stagedOffsetMm)-finiteNonNegative(feedDistanceMm);
  if(distance<=1e-3 || Math.abs(queueDistance)<=1e-9) return p0;
  const factor=queueDistance/distance;
  return [p0[0]-dx*factor,p0[1]-dy*factor,p0[2]-dz*factor];
}
