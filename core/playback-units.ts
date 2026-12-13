import { compilePlaybackStep, playbackTimelineTracks } from './playback-plan.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { timelineRecord, timelineRecordTracks } from './stage-timeline.js';
import { at } from './checked.js';
import { isNarrationDuplicateTarget, segmentSetMembers, smartObjectTargets } from './stage-timeline.js';
import { slotPartWindow, trackChangesPlacement } from './stagger-slots.js';

interface PlaybackSubstepUnit {
  keys:string[];
  win:[number,number];
}

function playbackCell(index:number,variant:number|null|undefined){
  if(variant==null) return null;
  return compilePlaybackStep(index).motion.cells[String(variant)]||null;
}

type UnitNameTrack={target?:string;set?:string;setName?:string;calloutOwner?:string;xf?:string};
type UnitNameSegment={stepKey?:string;sets?:Array<{id:string;name?:string;members?:string[]}>;tracks?:UnitNameTrack[];bridgeBefore?:{tracks?:UnitNameTrack[]}};
type UnitNameSequence={steps:unknown[];groups?:Array<{id?:string;members?:string[]}>;stageTimelines?:Record<string,{segments?:UnitNameSegment[]}>};

export function stepSetUnitName(seq:UnitNameSequence,index:number,keys:string[],partName:(key:string)=>string):string|null{
  if(!keys.length) return null;
  const types=[...new Set(keys.map(partName).filter(Boolean))];
  const homogeneous=types.length===1 ? (keys.length>1?keys.length+'x ':'')+types[0] : null;
  const step=seq.steps[index] as {key?:string;id?:string;stageId?:string}|undefined; if(!step) return homogeneous;
  const stepKey=String(step.key||step.id||'');
  const stage=step.stageId?seq.stageTimelines?.[step.stageId]:null;
  const segment=(stage&&stage.segments||[]).find(item=>item.stepKey===stepKey); if(!segment) return homogeneous;
  const raw=[...(segment.tracks||[]),...((segment.bridgeBefore&&segment.bridgeBefore.tracks)||[])];
  const ownerMain=new Map<string,Set<string>>();
  for(const track of raw) if(track.calloutOwner&&track.set&&typeof track.setName==='string') ownerMain.set(track.calloutOwner,(ownerMain.get(track.calloutOwner)??new Set<string>()).add(JSON.stringify([track.set,track.setName])));
  const tracks=types.length===1?raw:raw.map(track=>{
    if(!track.calloutOwner||typeof track.setName==='string') return track;
    const main=ownerMain.get(track.calloutOwner);
    if(main?.size!==1) return track;
    const [set,setName]=JSON.parse([...main][0] as string) as [string,string];
    return {...track,set,setName};
  });
  const countRiders=smartObjectTargets(seq as unknown as Parameters<typeof smartObjectTargets>[0]);
  const countParts=keys.filter(key=>{const base=at(String(key).split('#'),0);return !countRiders.has(base)&&!isNarrationDuplicateTarget(base);});
  const countOwned=countParts.length?countParts:keys;
  const explicit=countOwned.map(key=>tracks.find(track=>String(track.target||'').split('#')[0]===String(key).split('#')[0]&&typeof track.setName==='string'));
  if(explicit.length&&explicit.every(track=>track?.setName==='')) return '';
  const named=keys.map(key=>tracks.find(track=>String(track.target||'').split('#')[0]===String(key).split('#')[0]&&track.set&&track.setName));
  const firstName=named[0];
  const firstSetName=firstName?.setName;
  if(firstName&&firstSetName&&!segment.sets?.some(set=>set.id===firstName.set)&&named.every(track=>track?.set===firstName.set&&track?.setName===firstSetName)) {
    return types.length===1&&keys.length>1&&!/^\d+x\s/.test(firstSetName) ? keys.length+'x '+firstSetName : firstSetName;
  }
  if(homogeneous) return homogeneous;
  const resolved=segmentSetMembers(segment as Parameters<typeof segmentSetMembers>[0],seq as unknown as Parameters<typeof segmentSetMembers>[1]);
  const setEntries=(segment.sets||[]).map(set=>({set,members:new Set((resolved.get(String(set.id))||[]).map(entry=>at(String(entry).split('#'),0)))}));
  const riders=smartObjectTargets(seq as unknown as Parameters<typeof smartObjectTargets>[0]);
  const carried=keys.filter(key=>{ const base=at(String(key).split('#'),0); return !riders.has(base)&&!isNarrationDuplicateTarget(base); });
  const owned=carried.length?carried:keys;
  const bases=owned.map(key=>at(String(key).split('#'),0));
  const covering=setEntries.filter(entry=>bases.every(base=>entry.members.has(base))).sort((a,b)=>a.members.size-b.members.size);
  const smallest=covering[0];
  if(smallest&&smallest.set.name) return smallest.set.name;
  const owners=new Map<string,{id:string;name?:string|undefined}>();
  setEntries.forEach(({set,members})=>members.forEach(base=>{ if(base&&!owners.has(base)) owners.set(base,{id:set.id,name:set.name}); }));
  tracks.forEach(track=>{ const base=at(String(track.target||'').split('#'),0); if(base&&track.set&&!owners.has(base)) owners.set(base,{id:track.set,name:track.setName}); });
  const first=owners.get(at(bases,0)); if(!first) return null;
  if(!bases.every(base=>{ const owner=owners.get(base); return !!owner&&(owner.id===first.id||(!!first.name&&owner.name===first.name)); })) return null;
  return first.name||null;
}

export function playbackSubstepUnits(index:number,variant:number|null|undefined,candidateKeys:Iterable<string>):PlaybackSubstepUnit[]{
  const cell=playbackCell(index,variant);
  if(!cell) return [];
  const parts=cell.parts;
  const candidates=new Set([...candidateKeys].map(String));
  const scheduled=new Set<string>();
  const units=new Map<string,PlaybackSubstepUnit>();
  const seq=SEQUENCE_STATE.SEQ,record=seq?timelineRecord(seq,index):null,hasFeed=timelineRecordTracks(record).some(track=>track.behaviors?.feed===true);
  Object.entries(parts).forEach(([key,part])=>{
    if(!candidates.has(key)) return;
    scheduled.add(key);
    const [firstMotion,end]=slotPartWindow(part,part.start,part.duration);let begin=firstMotion;
    const allTracks=hasFeed?playbackTimelineTracks(record,key,variant??0):[];
    const tracks=allTracks.filter(track=>trackChangesPlacement(track,allTracks));
    if(tracks.some(track=>track.behaviors?.feed===true)){
      const assembly=tracks.filter(track=>track.behaviors?.feed!==true);
      if(!assembly.length)return;
      const first=Math.min(...tracks.map(track=>track.startMs)),pickup=Math.min(...assembly.map(track=>track.startMs));
      begin=Math.max(begin,part.start+pickup-first);
    }
    const token=JSON.stringify([part.start,part.duration,begin,end]);
    let unit=units.get(token);
    if(!unit){ unit={keys:[],win:[begin,end]}; units.set(token,unit); }
    unit.keys.push(key);
  });
  const staticKeys=[...candidates].filter(key=>!scheduled.has(key));
  if(staticKeys.length){
    const token=JSON.stringify([0,cell.span]);
    let unit=units.get(token);
    if(!unit){ unit={keys:[],win:[0,cell.span]}; units.set(token,unit); }
    unit.keys.push(...staticKeys);
  }
  return [...units.values()].sort((a,b)=>a.win[0]-b.win[0]||a.win[1]-b.win[1]);
}

type HighlightWindow={keys:string[];win:readonly [number,number]};

export function activeHighlightUnit<U extends HighlightWindow>(units:readonly U[]|null|undefined,tt:number):U|null{
  let act:U|null=null,nxt:U|null=null;
  for(const unit of units||[]){
    if(tt>=unit.win[0]&&tt<unit.win[1]&&(!act||unit.win[0]>act.win[0])) act=unit;
    if(unit.win[0]>tt&&(!nxt||unit.win[0]<nxt.win[0])) nxt=unit;
  }
  return act||nxt;
}

export const HIGHLIGHT_END_T=0.999;

export function heldHighlightUnit<U extends HighlightWindow>(units:readonly U[]|null|undefined,nextUnits:readonly HighlightWindow[]|null|undefined,span?:number):U|null{
  const list=units||[];
  const endSpan=typeof span==='number'&&span>0?span:list.reduce((max,unit)=>Math.max(max,unit.win[1]),0);
  const last=(endSpan>0?activeHighlightUnit(list,endSpan*HIGHLIGHT_END_T):null)??list[list.length-1]??null;
  const opening=last?activeHighlightUnit(nextUnits,0):null;
  if(!last||!opening) return null;
  const continuing=new Set(opening.keys);
  const keys=last.keys.filter(key=>continuing.has(key));
  if(!keys.length) return null;
  return keys.length===last.keys.length?last:{...last,keys};
}

export function playbackMagazinePeerKeys(index:number,variant:number|null|undefined,seedKeys:Iterable<string>):string[]{
  const parts=playbackCell(index,variant)?.parts;
  if(!parts) return [];
  const seeds=new Set([...seedKeys].map(String)),groups=new Set<string>();
  seeds.forEach(key=>{ const group=parts[key]?.spreadGroup; if(group) groups.add(group); });
  return Object.entries(parts).filter(([key,part])=>seeds.has(key)||!!(part.spreadGroup&&groups.has(part.spreadGroup))).map(([key])=>key);
}
