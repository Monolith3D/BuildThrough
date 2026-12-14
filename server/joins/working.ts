import { at, numAt } from '../checked.ts';
import type { Mat } from '../numeric.ts';
import { add, boxOf, invertRigid, len, mul, sub, transformDir, transformPoint, type Box, type Vec3 } from './vec.ts';
import type { SampleModel } from './resolve.ts';
import type { Beat, Operation, Pose } from './operations.ts';

export const HALF_TURN_RAD = Math.PI - 1e-2;
export interface FrameRotation { matrix: Mat; pivot: Vec3; part: string; local: Vec3; axis?: Vec3 }
export const IDENTITY: Mat = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
export function turnMatrix(axis: Vec3, origin: Vec3, angle: number): Mat {
  const [x,y,z] = axis, c = Math.cos(angle), s = Math.sin(angle), t = 1-c;
  const r = [[t*x*x+c,t*x*y-s*z,t*x*z+s*y,0],[t*x*y+s*z,t*y*y+c,t*y*z-s*x,0],[t*x*z-s*y,t*y*z+s*x,t*z*z+c,0],[0,0,0,1]];
  const v = sub(origin, transformDir(r, origin));
  for (let i=0;i<3;i++) at(r,i)[3] = numAt(v,i);
  return r;
}
export function transformedBox(box: Box, matrix: Mat): Box {
  return boxOf(Array.from({length:8}, (_,k) => {
    const p = transformPoint(matrix, [k&1?box.max[0]:box.min[0],k&2?box.max[1]:box.min[1],k&4?box.max[2]:box.min[2]]);
    return {min:p,max:p};
  }));
}
export function sameRotation(a?: FrameRotation, b?: FrameRotation): boolean {
  const x = a?.matrix ?? IDENTITY, y = b?.matrix ?? IDENTITY;
  return x.slice(0,3).every((row,i) => row.slice(0,3).every((v,j) => Math.abs(v-numAt(at(y,i),j))<1e-6));
}
export function sameTransform(a?: FrameRotation, b?: FrameRotation): boolean {
  const x = a?.matrix ?? IDENTITY, y = b?.matrix ?? IDENTITY;
  return x.every((row,i) => row.every((v,j) => Math.abs(v-numAt(at(y,i),j))<1e-6));
}
export function rotationAt(op: Operation, p: string, pose: Pose): FrameRotation | undefined {
  const base = op.rotations?.get(p);
  if (!op.hinge || Math.abs(pose.angle)<1e-12) return base;
  const h = op.hinge;
  const matrix = mul(turnMatrix(h.axis,h.origin,pose.angle),base?.matrix ?? IDENTITY);
  const pivot = base ? transformPoint(invertRigid(base.matrix),h.origin) : h.origin;
  return {matrix,pivot,part:h.part,local:h.local,axis:h.axis};
}

export function matrixQuaternion(m: Mat): number[] {
  const a=at(m,0), b=at(m,1), c=at(m,2), a0=numAt(a,0), a1=numAt(a,1), a2=numAt(a,2), b0=numAt(b,0), b1=numAt(b,1), b2=numAt(b,2), c0=numAt(c,0), c1=numAt(c,1), c2=numAt(c,2), trace=a0+b1+c2;
  let q: number[];
  if(trace>0) { const s=2*Math.sqrt(1+trace); q=[(c1-b2)/s,(a2-c0)/s,(b0-a1)/s,s/4]; }
  else if(a0>b1&&a0>c2) { const s=2*Math.sqrt(1+a0-b1-c2); q=[s/4,(a1+b0)/s,(a2+c0)/s,(c1-b2)/s]; }
  else if(b1>c2) { const s=2*Math.sqrt(1+b1-a0-c2); q=[(a1+b0)/s,s/4,(b2+c1)/s,(a2-c0)/s]; }
  else { const s=2*Math.sqrt(1+c2-a0-b1); q=[(a2+c0)/s,(b2+c1)/s,s/4,(b0-a1)/s]; }
  const n=Math.hypot(...q);
  return q.map(v=>v/n);
}

interface FrameTrack { id:string; target:string; channel:string; from:number[]; to:number[]; mid?:number[]; pivot?:number[]; pivotFrame?:{target:string;point:number[]}; startMs:number;durationMs:number;behaviors?:Record<string,unknown> }
const rotatingTargets=new WeakMap<FrameTrack[],{seen:number;targets:Set<string>}>();
function rotating(tracks:FrameTrack[]):Set<string>{
  const known=rotatingTargets.get(tracks)??{seen:0,targets:new Set<string>()};
  for(rotatingTargets.set(tracks,known);known.seen<tracks.length;known.seen++){ const t=tracks[known.seen]; if(t?.channel==='rotation') known.targets.add(t.target); }
  return known.targets;
}
export function applyWorkingFrameTracks(tracks:FrameTrack[], sm:SampleModel, join:string, beats:Beat[], index:number, visible:Iterable<string>, beatKey:string, ms:number, from=0):void {
  const firstOwn=new Map<string,FrameTrack>();
  let indexed=Math.min(from,tracks.length);
  const own=(target:string,channel:'translation'|'rotation'):FrameTrack|undefined=>{ for(;indexed<tracks.length;indexed++){ const t=tracks[indexed] as FrameTrack, k=t.target+'\u0000'+t.channel; if(!firstOwn.has(k)) firstOwn.set(k,t); } return firstOwn.get(target+'\u0000'+channel); };
  const before=sm.rotationsBefore?.get(join), turned=new Map<string,FrameRotation|undefined>(), rotations={get:(p:string)=>turned.has(p)?turned.get(p):before?.get(p),set:(p:string,r:FrameRotation)=>turned.set(p,r),delete:(p:string)=>turned.set(p,undefined)};
  const active=new Map<string,{op:Operation;from:Pose;to:Pose}>();
  for(let b=0;b<=index;b++) for(const move of beats[b]?.moves ?? []) for(const op of move.ops) {
    const ph=op.phases[move.phase];
    if(!ph) continue;
    for(const p of op.movers) {
      const r=rotationAt(op,p,ph.to);
      if(r) rotations.set(p,r); else rotations.delete(p);
      if(b===index) active.set(p,{op,from:ph.from,to:ph.to});
    }
  }
  const waiting=new Map<string,{r:FrameRotation;at:Vec3}>(), seen=new Set<string>();
  for(let b=0;b<=index;b++) for(const move of beats[b]?.moves ?? []) for(const op of move.ops) for(const p of op.movers) seen.add(p);
  for(let b=index+1;beats[b]?.continues;b++) for(const move of beats[b]?.moves ?? []) for(const op of move.ops) {
    const ph=op.phases[move.phase];
    if(!ph) continue;
    for(const p of op.movers) {
      if(seen.has(p)) continue;
      seen.add(p);
      const r=rotationAt(op,p,ph.from);
      if(r) waiting.set(p,{r,at:ph.from.offset});
    }
  }
  for(const p of visible) {
    const a=active.get(p), base=a?.op.rotations?.get(p), held=waiting.get(p)?.r??rotations.get(p);
    const known=base??held??sm.rotationsBefore?.get(join)?.get(p);
    if(!known) continue;
    const r0=a?rotationAt(a.op,p,a.from):held, r1=a?rotationAt(a.op,p,a.to):held;
    if(!a&&sameRotation(r0,undefined)&&sameRotation(r1,undefined)&&!rotating(tracks).has('occ|'+p)) continue;
    const pivot=(a?.op.hinge&&base)?transformPoint(invertRigid(base.matrix),a.op.hinge.origin):known.pivot;
    const correction=sub(transformPoint((r0?.matrix??IDENTITY),pivot),pivot);
    const target='occ|'+p;
    const old=own(target,'rotation');
    const part=a?.op.hinge?.part??known.part, seat=sm.sample.seat(part);
    const local=seat?transformPoint(invertRigid(seat.world),pivot):pivot;
    const mid=a?.op.hinge&&Math.abs(a.to.angle-a.from.angle)>=HALF_TURN_RAD?matrixQuaternion(rotationAt(a.op,p,{offset:a.from.offset,angle:(a.from.angle+a.to.angle)/2})?.matrix??IDENTITY):undefined;
    const values={from:matrixQuaternion(r0?.matrix??IDENTITY),to:matrixQuaternion(r1?.matrix??IDENTITY),...(mid?{mid}:{}),pivot:[...pivot],pivotFrame:{target:'occ|'+part,point:[...local]}};
    const moved=own(target,'translation') as (FrameTrack&{xf?:string;set?:string;slot?:number})|undefined;
    const bundle=moved?{...(moved.xf?{xf:moved.xf}:{}),...(moved.set?{set:moved.set}:{}),...(moved.slot!==undefined?{slot:moved.slot}:{})}:{};
    if(old){ Object.assign(old,values,bundle); if(!mid) delete old.mid; }
    else tracks.push({id:'r_'+beatKey+'_'+p,target,channel:'rotation',startMs:0,durationMs:ms,...values,...bundle});
    if(len(correction)>1e-9) {
      const translation=own(target,'translation');
      if(translation) { translation.from=add(translation.from as Vec3,correction); translation.to=add(translation.to as Vec3,correction); }
      else { const off=a?.from.offset??waiting.get(p)?.at??sm.posesBefore.get(join)?.get(p)??sm.initialPose(p); const at=add(off,correction); tracks.push({id:'t_frame_'+beatKey+'_'+p,target,channel:'translation',startMs:0,durationMs:ms,from:at,to:at}); }
    }
  }
}
