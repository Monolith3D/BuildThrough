const SCREW_SLOW=5;
export const SCREW_MM=5, SCREW_TURNS=1, SCREW_MIN_PHASE=0.5;
export const ease=(x:number)=>x<=0?0:x>=1?1:x*x*(3-2*x);
export function screwTimeSplit(dist:number):number|null{ if(dist<=SCREW_MM) return null;
  const naturalTimeSplit=(dist-SCREW_MM)/(dist+(SCREW_SLOW-1)*SCREW_MM);
  return Math.min(naturalTimeSplit,1-SCREW_MIN_PHASE); }
export function screwProgress(pt:number,dist:number){ const timeSplit=screwTimeSplit(dist); if(timeSplit===null) return pt;
  const travelSplit=1-SCREW_MM/dist;
  return pt<=timeSplit ? pt*travelSplit/timeSplit : travelSplit+(pt-timeSplit)*(1-travelSplit)/(1-timeSplit); }
