import type { TimelineTrack, TrackBehaviors } from './stage-timeline.js';

export interface PlaybackTransformBundle {
  target:string;startMs:number;durationMs:number;tracks:TimelineTrack[];behaviors:TrackBehaviors;
  set?:string|undefined;xf?:string|undefined;targets?:string[];groups?:string[];
}

export function transformBundles(tracks:TimelineTrack[]):PlaybackTransformBundle[]{
  const bundles=new Map<string,PlaybackTransformBundle>();
  tracks.forEach(track=>{
    const poolKey=track.xf?('xf|'+track.xf):track.set?('set|'+track.set):track.target;
    const key=[poolKey,+track.startMs||0,+track.durationMs||1].join('|');
    const bundle=bundles.get(key)||{target:track.target,startMs:+track.startMs||0,durationMs:+track.durationMs||1,tracks:[] as TimelineTrack[],behaviors:{},set:track.set,xf:track.xf,targets:[] as string[],groups:[] as string[]};
    bundle.tracks.push(track);
    if(bundle.targets&&!bundle.targets.includes(track.target)) bundle.targets.push(track.target);
    if(track.set&&bundle.groups&&!bundle.groups.includes(track.set)) bundle.groups.push(track.set);
    Object.assign(bundle.behaviors,track.behaviors||{});
    bundles.set(key,bundle);
  });
  bundles.forEach(bundle=>{
    const riding=new Set(bundle.tracks.flatMap(track=>track.slotSet&&track.set&&track.slotSet!==track.set&&bundle.groups?.includes(track.slotSet)?[track.set]:[]));
    if(riding.size&&bundle.groups) bundle.groups=bundle.groups.filter(group=>!riding.has(group));
  });
  return [...bundles.values()].sort((a,b)=>a.startMs-b.startMs||a.target.localeCompare(b.target));
}

export function trackSlotGroup(bundle:Pick<PlaybackTransformBundle,'groups'>,track:Pick<TimelineTrack,'set'|'slotSet'>):string|undefined{
  return track.slotSet&&bundle.groups?.includes(track.slotSet)?track.slotSet:track.set;
}

export function bundleParticipantOrder(bundle:PlaybackTransformBundle,members:readonly string[]):readonly string[]{
  if(!bundle.behaviors.manualOrder) return [];
  const present=new Set(members),orders=new Map<string,{order:string[];named:number;first:number}>();
  bundle.tracks.forEach(track=>{
    const order=track.behaviors?.participantOrder;
    if(!Array.isArray(order)||!present.has(String(track.target||'').split('#')[0]||'')) return;
    const id=JSON.stringify(order);
    if(!orders.has(id)) orders.set(id,{order,named:order.filter(key=>present.has(String(key).split('#')[0]||'')).length,first:orders.size});
  });
  if(!orders.size) return Array.isArray(bundle.behaviors.participantOrder)?bundle.behaviors.participantOrder:[];
  const merged:string[]=[],seen=new Set<string>();
  [...orders.values()].sort((a,b)=>b.named-a.named||a.first-b.first).forEach(row=>row.order.forEach(key=>{ if(!seen.has(key)){ seen.add(key); merged.push(key); } }));
  return merged;
}
