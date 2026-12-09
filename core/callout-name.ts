import { MODEL_STATE } from './state-model.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { at } from './checked.js';
import { calloutPartName, tablePartName } from './part-names.js';
import { partTypeName } from './util.js';
import { ancestorsOf } from './instance.js';
import { functionalGroupLabel } from './functional-group-label.js';
import { stepSetUnitName } from './playback-units.js';
import { cartAtomsAt, cartCreatedAt, cartIndex } from './carts.js';
import { inBuild } from './sequence.js';
import { groupMemberIndex, isNarrationDuplicateTarget, smartObjectTargets } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';
import type { BuilderRegistryEntry } from './state.js';

function readablePartName(key:string):string{
  return String(partTypeName(key)||MODEL_STATE.registry.get(key)?.name||'').replace(/_/g,' ').replace(/\s+/g,' ').trim();
}

export function manualNameForComp(comp:string):string{
  const base=String(comp||'').replace(/__.*$/,'').trim();
  const named=tablePartName(base)||calloutPartName(base);
  if(named) return named;
  return base
    .replace(/\s*\([^)]*\)/g,'')
    .replace(/^_+/,'')
    .replace(/_/g,' ')
    .replace(/\b(M\d+x\d+(?:\.\d+)?)mm\b/g,'$1')
    .replace(/\s+/g,' ')
    .trim();
}

export function manualPartName(key:string):string{
  const entry=MODEL_STATE.registry.get(key);
  const sources=entry?.narrationSourceKeys||[];
  if(entry&&sources.length){
    const copied=[...new Set(sources.filter(source=>source!==key).map(source=>manualPartName(source)).filter(Boolean))];
    if(copied.length===1) return at(copied,0);
    return copiedUnitName(entry,sources);
  }
  const comp=entry?.sceneAsset?String(entry.name||''):(entry?.comp?String(entry.comp):'');
  return comp?manualNameForComp(comp):manualNameForComp(readablePartName(key));
}

function copiedUnitName(entry:BuilderRegistryEntry,sources:readonly string[]):string{
  const seq=SEQUENCE_STATE.SEQ;
  const pattern=seq?.stageTimelines?.[String(entry.narrationStageId)]?.narrationDuplicates?.find(item=>item.id===entry.narrationPatternId);
  const standsFor=pattern?.standsFor||[];
  const unit=seq&&standsFor.length?twinCartLabel(seq,standsFor):'';
  if(unit) return unit;
  const real=(standsFor.length?standsFor:sources).filter(key=>inBuild(key));
  if(real.length===1) return manualPartName(at(real,0));
  return real.length?real.length+' parts':'';
}

function twinCartLabel(seq:TimelineSequence,standsFor:readonly string[]):string{
  const want=new Set(standsFor), members=groupMemberIndex(seq), labels=new Set<string>();
  cartIndex(seq).forEach(cart=>{
    const created=cartCreatedAt(seq,cart.id);
    if(!created||!cart.label) return;
    const keys=new Set(cartAtomsAt(seq,cart.id,created).flatMap(atom=>members.get(atom)||[atom]));
    if(keys.size===want.size&&[...want].every(key=>keys.has(key))) labels.add(String(cart.label));
  });
  return labels.size===1?at([...labels],0):'';
}

export function calloutMultiplier(name:string,count:number):string{
  return count>1?count+'x '+name:name;
}

export function builderCalloutName(seq:TimelineSequence|null|undefined,index:number,keys:string[],fallbackIndex?:number):string{
  if(!keys.length) return '';
  const grouped=seq?(stepSetUnitName(seq,index,keys,manualPartName)
    ??(fallbackIndex!=null&&fallbackIndex!==index?stepSetUnitName(seq,fallbackIndex,keys,manualPartName):null)):null;
  if(grouped) return grouped;
  if(grouped===null){
    const functional=functionalGroupLabel(keys,seq?.groups||[],ancestorsOf);
    if(functional) return functional;
  }
  const riders=smartObjectTargets(seq);
  const carried=keys.filter(key=>!riders.has(key)&&!isNarrationDuplicateTarget(key));
  const parts=carried.length?carried:keys;
  const types=[...new Set(parts.map(manualPartName).filter(Boolean))];
  if(types.length===1) return calloutMultiplier(at(types,0),parts.length);
  if(!carried.length) return types.length<=2?types.join(' + '):types.slice(0,2).join(' + ')+' + '+(types.length-2)+' more';
  return parts.length+' parts';
}
