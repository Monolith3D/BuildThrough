import { CURSOR_STATE } from './state-cursor.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { descendantParts, uniqueOccurrenceSlots } from './instance.js';
import { inBuild, stepInvolved } from './sequence.js';
import { inVar, listPhrase, partTypeName } from './util.js';
import type { TimelineStep } from './stage-timeline.js';

function namedCounts(keys:readonly string[]){
  const counts=new Map<string,number>();
  keys.forEach(key=>{
    const name=String(partTypeName(key)||'').replace(/_/g,' ').replace(/\s+/g,' ').trim();
    if(name) counts.set(name,(counts.get(name)||0)+1);
  });
  return counts;
}

function plainPartPhrase(keys:readonly string[]){
  return listPhrase([...namedCounts(keys).keys()]);
}

function countedPartPhrase(keys:readonly string[]){
  return listPhrase([...namedCounts(keys)].map(([name,count])=>count+'× '+name));
}

function tokenKeys(step:TimelineStep,vi:number,token:string,{counted=false}:{counted?:boolean}={}):string[]|null{
  const t=token.trim().toLowerCase();
  if(t==='parts'||t==='moving') return stepInvolved(step,vi);
  if(t==='new'){
    const v0=new Set((step.start&&step.start.visible)||[]);
    return stepInvolved(step,vi).filter((key:string)=>!v0.has(key));
  }
  if(counted) return null;
  const group=SEQUENCE_STATE.SEQ?.groups.find(item=>(item.name||'').trim().toLowerCase()===t);
  return group
    ? descendantParts(group.id).filter(key=>inVar(MODEL_STATE.registry.get(key),vi)&&inBuild(key))
    : null;
}

export function resolveDescription(text:string|null|undefined,vi:number|null|undefined,step:TimelineStep|null=null):string{
  const variant=vi==null?(MODEL_STATE.variants&&MODEL_STATE.variants[0]?MODEL_STATE.variants[0].vi:0):vi;
  if(!text) return text||'';
  step=step||(SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps&&SEQUENCE_STATE.SEQ.steps[CURSOR_STATE.cur])||null;
  if(!step) return text||'';
  return String(text).replace(/\{\{\s*([^}]+?)\s*\}\}/g,(match:string,rawToken:string)=>{
    const counted=/^counted\s*:/i.test(rawToken);
    const token=counted?rawToken.replace(/^counted\s*:/i,'').trim():rawToken.trim();
    const keys=tokenKeys(step,variant,token,{counted});
    if(keys==null) return match;
    const physicalKeys=uniqueOccurrenceSlots(keys);
    return (counted?countedPartPhrase(physicalKeys):plainPartPhrase(physicalKeys))||match;
  });
}
