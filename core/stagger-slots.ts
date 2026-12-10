interface SlotTrack {
  channel?:unknown; target?:unknown; startMs?:unknown; durationMs?:unknown;
  from?:unknown; to?:unknown; mid?:unknown; pivot?:unknown; pivotFrame?:unknown;
}

export interface SlotExtent { lo:number; hi:number }

const finite=(value:unknown,fallback:number)=>typeof value==='number'&&Number.isFinite(value)?value:fallback;
const trackStart=(track:SlotTrack)=>Math.max(0,finite(track.startMs,0));
const trackEnd=(track:SlotTrack)=>trackStart(track)+Math.max(1,finite(track.durationMs,1));
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

export function trackChangesPlacement(track:SlotTrack,tracks:readonly SlotTrack[]):boolean{
  if(!same(track.from,track.to)||track.mid!=null&&(!same(track.mid,track.from)||!same(track.mid,track.to))||trackStart(track)>0) return true;
  return tracks.some(other=>other!==track&&other.target===track.target&&other.channel===track.channel
    &&(!same(other.from,track.from)||!same(other.to,track.to)||!same(other.mid,track.mid)||!same(other.pivot,track.pivot)||!same(other.pivotFrame,track.pivotFrame)));
}

export function rotationChangesPlacement(tracks:readonly SlotTrack[]):boolean{
  return tracks.some(track=>track.channel==='rotation'&&trackChangesPlacement(track,tracks));
}

export function partMotionExtent(tracks:readonly SlotTrack[],start:number,duration:number):SlotExtent{
  let lo=start, hi=start+duration;
  for(const track of tracks){
    if(!trackChangesPlacement(track,tracks)) continue;
    lo=Math.min(lo,trackStart(track)); hi=Math.max(hi,trackEnd(track));
  }
  return {lo,hi};
}

export function unionExtent(a:SlotExtent|undefined,b:SlotExtent):SlotExtent{
  return a?{lo:Math.min(a.lo,b.lo),hi:Math.max(a.hi,b.hi)}:b;
}

export function staggerSlotOffsets(extents:ReadonlyMap<number,SlotExtent>,count:number,start:number,duration:number,stagger:number):number[]{
  const window:SlotExtent={lo:start,hi:start+duration};
  const extentOf=(slot:number)=>extents.get(slot)??window;
  const runsPast=(slot:number)=>{ const extent=extentOf(slot); return extent.lo<window.lo-1e-9||extent.hi>window.hi+1e-9; };
  const offsets:number[]=[];
  let extended=false;
  for(let slot=0;slot<count;slot+=1) if(stagger>0&&runsPast(slot)) extended=true;
  for(let slot=0;slot<count;slot+=1){
    if(!extended){ offsets.push(slot*stagger); continue; }
    if(slot===0){ offsets.push(0); continue; }
    const previous=offsets[slot-1] as number;
    let offset=previous+stagger;
    if(runsPast(slot-1)||runsPast(slot)) offset=Math.max(offset,previous+extentOf(slot-1).hi-extentOf(slot).lo);
    offsets.push(offset);
  }
  return offsets;
}

interface SlotPartTiming { start?:unknown;duration?:unknown;begin?:unknown;end?:unknown }

export function slotPartEnd(part:SlotPartTiming,start:number,duration:number):number{
  const own=finite(part.start,start)+finite(part.duration,duration);
  return Math.max(own,finite(part.end,own));
}

export function slotPartWindow(part:SlotPartTiming,start:number,duration:number):[number,number]{
  const own=finite(part.start,start);
  return [Math.min(own,finite(part.begin,own)),slotPartEnd(part,start,duration)];
}
