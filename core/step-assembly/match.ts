import { invertRigid, multiply } from './step-structure.js';
import type { Matrix16 } from './step-structure.js';
import { at } from '../checked.js';

export const MATCH_TOLERANCE_MM=0.5;
export const POSE_TOLERANCE_MM=0.05;
const ROTATION_TOLERANCE=1e-3;

export function partKey(name:string):string{
  return String(name||'').replace(/:\d+$/,'').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/,'').replace(/\s+\(\d+\)$/,'')
    .replace(/\s+/g,' ').trim().toLowerCase();
}

export interface MatchCandidate { key:string;matrix:Matrix16 }

const translationGap=(a:Matrix16,b:Matrix16)=>Math.hypot(at(a,3)-at(b,3),at(a,7)-at(b,7),at(a,11)-at(b,11));
const sameRotation=(a:Matrix16,b:Matrix16)=>[0,1,2,4,5,6,8,9,10].every(k=>Math.abs(at(a,k)-at(b,k))<=ROTATION_TOLERANCE);
const samePose=(a:Matrix16,b:Matrix16)=>translationGap(a,b)<=POSE_TOLERANCE_MM&&sameRotation(a,b);

function byKey(parts:readonly MatchCandidate[]):Map<string,number[]>{
  const out=new Map<string,number[]>();
  parts.forEach((part,i)=>{ const list=out.get(part.key);if(list) list.push(i);else out.set(part.key,[i]); });
  return out;
}

export function fileFrame(leaves:readonly MatchCandidate[],parts:readonly MatchCandidate[]):{matrix:number[]|null;score:number}{
  const index=byKey(parts);
  const counts=new Map<string,number>();
  leaves.forEach(leaf=>counts.set(leaf.key,(counts.get(leaf.key)||0)+1));
  const score=(frame:Matrix16)=>leaves.reduce((sum,leaf)=>{
    const world=multiply(frame,leaf.matrix);
    return sum+((index.get(leaf.key)||[]).some(i=>translationGap(at(parts,i).matrix,world)<=MATCH_TOLERANCE_MM)?1:0);
  },0);
  let best:number[]|null=null,bestScore=0;
  const tried=new Set<string>();
  const rarest=Math.min(...leaves.filter(leaf=>index.has(leaf.key)).map(leaf=>counts.get(leaf.key)||0));
  const anchor=Math.max(2,Number.isFinite(rarest)?rarest:0);
  const reach=leaves.length<=32?Infinity:8;
  for(const leaf of leaves){
    if((counts.get(leaf.key)||0)>anchor) continue;
    for(const i of (index.get(leaf.key)||[]).slice(0,reach)){
      const frame=multiply(at(parts,i).matrix,invertRigid(leaf.matrix));
      const signature=frame.map(v=>Math.round(v*100)).join(',');
      if(tried.has(signature)) continue;
      tried.add(signature);
      const value=score(frame);
      if(value>bestScore){ best=frame;bestScore=value; }
    }
  }
  return {matrix:best,score:bestScore};
}

export function matchParts(leaves:readonly MatchCandidate[],parts:readonly MatchCandidate[],frame:Matrix16,claimed=new Set<number>(),
  {sameAxes=false}:{sameAxes?:boolean}={}):number[]{
  const index=byKey(parts);
  const worlds=leaves.map(leaf=>multiply(frame,leaf.matrix));
  const out=leaves.map(()=>-1);
  const pairs:Array<[number,number,number]>=[];
  leaves.forEach((leaf,l)=>(index.get(leaf.key)||[]).forEach(p=>{
    const gap=translationGap(at(parts,p).matrix,at(worlds,l));
    if(gap<=MATCH_TOLERANCE_MM&&(!sameAxes||sameRotation(at(parts,p).matrix,at(worlds,l)))) pairs.push([gap,l,p]);
  }));
  pairs.sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2]);
  for(const [,l,p] of pairs){
    if(out[l]!==-1||claimed.has(p)) continue;
    out[l]=p;claimed.add(p);
  }
  if(sameAxes) return out;
  leaves.forEach((_,l)=>{
    if(out[l]!==-1) return;
    const p=parts.findIndex((part,i)=>!claimed.has(i)&&samePose(part.matrix,at(worlds,l)));
    if(p>=0){ out[l]=p;claimed.add(p); }
  });
  return out;
}
