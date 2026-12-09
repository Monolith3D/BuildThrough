import { SCREW_MM, SCREW_TURNS } from './constants.js';
import { clamp, screwProgress } from './util.js';

export interface ScrewMotionTransform { progress:number;threadProgress:number;angle:number;axisX:number;axisY:number;axisZ:number }

export function rightHandScrewMotion(ptime:number, dx:number, dy:number, dz:number, dist:number, out:ScrewMotionTransform={progress:0,threadProgress:0,angle:0,axisX:0,axisY:0,axisZ:0}){
  const safeDist=Number.isFinite(dist)&&dist>1e-9 ? dist : Math.hypot(dx,dy,dz);
  const progress=screwProgress(clamp(ptime,0,1),safeDist);
  const threadStart=Math.max(0,1-SCREW_MM/safeDist);
  const threadProgress=safeDist>1e-9 ? clamp((progress-threadStart)/(1-threadStart||1),0,1) : 0;
  out.progress=progress;
  out.threadProgress=threadProgress;
  out.angle=threadProgress*SCREW_TURNS*2*Math.PI;
  if(safeDist>1e-9){ out.axisX=dx/safeDist; out.axisY=dy/safeDist; out.axisZ=dz/safeDist; }
  else { out.axisX=0; out.axisY=0; out.axisZ=0; }
  return out;
}
