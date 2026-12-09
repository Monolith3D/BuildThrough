import { cartAtomsAt, stepOrderIndex } from './carts.js';
import {
  groupMemberIndex, isNarrationDuplicateTarget, makeVisibilityExpander, segmentSetMembers, timelineBoundary,
  type NarrationDuplicatePattern, type TimelineSequence,
} from './stage-timeline.js';
import { at } from './checked.js';

interface StandsForFinding {
  code:'duplicate-stands-for-missing';
  stageId:string;
  stepKey:string;
  patternId:string;
  copies:number;
  sourceCount:number;
  candidates:{cartId:string;label:string;stepKey:string;occurrences:string[]}[];
  message:string;
}

export function narrationDuplicateSourceOccurrences(seq:TimelineSequence|null|undefined,stageId:string,pattern:NarrationDuplicatePattern):string[]{
  const stage=seq&&seq.stageTimelines?.[stageId];
  if(!seq||!stage) return [];
  const base=(key:unknown)=>at(String(key||'').split('#'),0);
  const source=String(pattern.sourceTarget||'');
  if(source==='stage-built'){
    let last=-1;
    (seq.steps||[]).forEach((step,index)=>{ if(String(step.stageId||'')===stageId) last=index; });
    if(last<0) return [];
    const expand=makeVisibilityExpander(seq), out=new Set<string>();
    (timelineBoundary(seq,last,'finish').visible||[]).forEach(target=>{
      const key=base(target);
      if(!key||isNarrationDuplicateTarget(key)) return;
      const members=expand(target);
      if(members.length) members.forEach(member=>{ const id=base(member); if(id&&!isNarrationDuplicateTarget(id)) out.add(id); });
      else out.add(key);
    });
    return [...out].sort();
  }
  if(source.startsWith('set|')){
    const creation=(stage.segments||[]).find(segment=>segment&&segment.stepKey===pattern.createdAtStepKey);
    if(!creation) return [];
    return [...new Set((segmentSetMembers(creation,seq).get(source.slice(4))||[]).map(base).filter(Boolean))].sort();
  }
  const atoms=groupMemberIndex(seq);
  if(atoms.has(source)) return [...new Set((atoms.get(source)||[]).map(base).filter(Boolean))].sort();
  return source.startsWith('occ|')?[source]:[];
}

export function narrationDuplicateStandsForFindings(seq:TimelineSequence|null|undefined):StandsForFinding[]{
  const findings:StandsForFinding[]=[];
  if(!seq) return findings;
  const order=stepOrderIndex(seq);
  const carts=Array.isArray(seq.carts)?seq.carts:[];
  const atoms=groupMemberIndex(seq);
  const cartOccurrences=(cartId:string,stepKey:string)=>{
    const out=new Set<string>();
    cartAtomsAt(seq,cartId,stepKey).forEach(atom=>{
      (atoms.get(atom)||[atom]).forEach(member=>{ const id=String(member||'').split('#')[0]; if(id) out.add(id); });
    });
    return [...out].sort();
  };
  for(const stageId of seq.stageOrder||Object.keys(seq.stageTimelines||{})){
    const stage=seq.stageTimelines?.[stageId];
    for(const pattern of stage?.narrationDuplicates||[]){
      if(Array.isArray(pattern.standsFor)&&pattern.standsFor.length) continue;
      const sources=narrationDuplicateSourceOccurrences(seq,stageId,pattern);
      if(sources.length<2) continue;
      const createdAt=order.has(pattern.createdAtStepKey)?(order.get(pattern.createdAtStepKey) as number):Number.POSITIVE_INFINITY;
      const sourceSet=new Set(sources);
      const candidates=carts.map(cart=>{
        const id=String(cart?.id||''), firstStep=String(cart?.history?.[0]?.step||'');
        if(!id||!firstStep) return null;
        const at=order.has(firstStep)?(order.get(firstStep) as number):-1;
        if(!(at>createdAt)) return null;
        const occurrences=cartOccurrences(id,firstStep);
        if(occurrences.length!==sources.length||occurrences.some(key=>sourceSet.has(key))) return null;
        return {cartId:id,label:String(cart?.label||''),stepKey:firstStep,occurrences};
      }).filter((entry):entry is StandsForFinding['candidates'][number]=>!!entry);
      findings.push({
        code:'duplicate-stands-for-missing',stageId,stepKey:pattern.createdAtStepKey,patternId:pattern.id,
        copies:pattern.copies,sourceCount:sources.length,candidates,
        message:'narration duplicate '+pattern.id+' teaches a twin the tracker cannot fold: without standsFor the twin\'s later install lists its '+sources.length+' parts again instead of one sub-assembly row'
          +(candidates.length?'; candidate carts: '+candidates.map(entry=>entry.label+' ('+entry.cartId+', first at '+entry.stepKey+')').join(', '):'; no later cart of that size to offer - name the twin\'s occurrences from the manifest'),
      });
    }
  }
  return findings;
}
