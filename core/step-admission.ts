import { timelineAdmissionTargets, timelineBoundary, timelineStepMovingTargets, timelineWorkTargets } from './stage-timeline.js';
import type { TimelineSequence, TimelineStep } from './stage-timeline.js';
import type { ScopedOperation } from './scoped-operations.js';

export interface StepAdmissionInput {
  motionTargets:string[];
  workTargets:string[];
  introductionTargets:string[];
  firstVisible:string[];
  faceHighlights:unknown[];
  scopedOperations:ScopedOperation[];
  inspectionTargets?:string[];
  stateTargets?:string[];
  covers?:Record<string,string>[];
}

function inspectionTargets(sequence:TimelineSequence,step:TimelineStep):string[]{
  const index=sequence.steps.indexOf(step);
  return index<0?[]:[...(timelineBoundary(sequence,index,'finish').visible||[])];
}

export function stepAdmissionInput(sequence:TimelineSequence,step:TimelineStep):StepAdmissionInput {
  const covers=sequence.stageTimelines?.[String(step.stageId??'')]?.covers;
  let work:string[]|undefined;
  const workTargets=()=>work??(work=timelineWorkTargets(sequence,step));
  const rootOf=(key:string):string=>String(key).split('#')[0]??String(key);
  const declared=new Set((step.stateTargets||[]).map(rootOf));
  let members:Map<string,string[]>|undefined;
  const groupOf=(root:string):string[]|undefined=>(members??=new Map((sequence.groups||[]).map(group=>[group.id,(group.members||[]).map(rootOf)]))).get(root);
  const onlyState=(key:string):boolean=>{ if(!declared.size) return false; const root=rootOf(key), named=groupOf(root); return named?named.length>0&&named.every(part=>declared.has(part)):declared.has(root); };
  return {
    get motionTargets(){ return timelineStepMovingTargets(sequence,sequence.steps.indexOf(step)); },
    get workTargets(){ return workTargets(); },
    get introductionTargets(){ return workTargets().some(key=>!onlyState(key))?[]:step.inspection===true?inspectionTargets(sequence,step):timelineAdmissionTargets(sequence,step); },
    get firstVisible(){ return step===sequence.steps[0]?(step.finish?.visible||[]):[]; },
    faceHighlights:step.faceHighlights||[],
    scopedOperations:step.scopedOperations||[],
    ...(step.inspectionTargets?{inspectionTargets:step.inspectionTargets}:{}),
    ...(step.stateTargets?{stateTargets:step.stateTargets}:{}),
    ...(covers?{covers}:{})
  };
}
