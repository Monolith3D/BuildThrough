import { SETTINGS_STATE } from './state-settings.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { activeBuild, consumerPreviewVariant, stepAdmissionAffectsVariant, stepAffectsVariant } from './sequence.js';
import type { StepAdmissionInput } from './step-admission.js';
import type { TimelineStep } from './stage-timeline.js';

type Dict=Record<string,unknown>;

function plain(value:unknown):Dict|null{
  return value&&typeof value==='object'&&!Array.isArray(value) ? value as Dict : null;
}

export function isStageReleased(projectKey:string, stageId:string, settings:unknown=SETTINGS_STATE.BUILDER_SETTINGS):boolean{
  return plain(plain(plain(settings)?.stageReleases)?.[projectKey])?.[stageId]===true;
}

function admissionInput(value:unknown):value is StepAdmissionInput{
  const record=plain(value);
  return !!record&&['motionTargets','workTargets','introductionTargets','firstVisible','faceHighlights','scopedOperations'].every(field=>Array.isArray(record[field]));
}

export interface StageGates { reach:StepAdmissionInput[]; hold:Record<string,StepAdmissionInput[]> }

export function unreleasedStageGates(settings:unknown, projectKey:string):StageGates{
  const own=plain(plain(plain(settings)?.unreleasedStageGates)?.[projectKey]);
  const reach=Array.isArray(own?.reach) ? own.reach.filter(admissionInput) : [];
  const hold:Record<string,StepAdmissionInput[]>={};
  const raw=plain(own?.hold);
  if(raw) Object.keys(raw).forEach(stageId=>{ const list=raw[stageId]; if(Array.isArray(list)) hold[stageId]=list.filter(admissionInput); });
  return {reach, hold};
}

interface StageReachInputs {
  steps:readonly TimelineStep[];
  admits:(step:TimelineStep)=>boolean;
  admitsInput:(input:StepAdmissionInput)=>boolean;
}

interface StageReleaseView {
  hidden:Set<string>;
  comingSoon:boolean;
}

export function stageReleaseView(settings:unknown, projectKey:string, inputs:StageReachInputs):StageReleaseView{
  const hidden=new Set<string>();
  let comingSoon=false;
  const seen=new Set<string>();
  for(const step of inputs.steps){
    const stageId=String(step.stageId||'');
    if(!stageId) continue;
    if(!seen.has(stageId)){ seen.add(stageId); if(!isStageReleased(projectKey, stageId, settings)) hidden.add(stageId); }
    if(!comingSoon&&hidden.has(stageId)&&inputs.admits(step)) comingSoon=true;
  }
  const gates=unreleasedStageGates(settings, projectKey);
  if(!comingSoon&&gates.reach.some(inputs.admitsInput)) comingSoon=true;
  for(const stageId of Object.keys(gates.hold)){
    if((gates.hold[stageId]||[]).some(inputs.admitsInput)){ hidden.add(stageId); comingSoon=true; }
  }
  return {hidden, comingSoon};
}

function currentProjectKey(){
  return String(PROJECT_STATE.projKey||(PROJECT_STATE.DS&&PROJECT_STATE.DS.project)||PROJECT_STATE.dsKey||'');
}

const NOTHING:StageReleaseView=Object.freeze({hidden:new Set<string>(), comingSoon:false});
let memo:{key:string;settings:unknown;sequence:unknown;registry:unknown;build:unknown;seqRev:number;vi:number;value:StageReleaseView}|null=null;

export function currentStageReleaseView(projectKey:string=currentProjectKey()):StageReleaseView{
  if(localPathsShown()) return NOTHING;
  const settings=SETTINGS_STATE.BUILDER_SETTINGS, sequence=SEQUENCE_STATE.SEQ;
  const vi=consumerPreviewVariant(), registry=MODEL_STATE.registry, build=activeBuild(), seqRev=SEQUENCE_STATE.seqRev||0;
  const switches=JSON.stringify(plain(plain(settings)?.stageReleases)?.[projectKey]??null);
  const key=projectKey+'\n'+switches+'\n'+String(isLocalReview());
  if(memo&&memo.key===key&&memo.settings===settings&&memo.sequence===sequence&&memo.registry===registry&&memo.build===build&&memo.seqRev===seqRev&&memo.vi===vi) return memo.value;
  const steps=isLocalReview()&&sequence&&Array.isArray(sequence.steps) ? sequence.steps : [];
  const value=stageReleaseView(settings, projectKey, {
    steps,
    admits:step=>stepAffectsVariant(step, vi),
    admitsInput:input=>stepAdmissionAffectsVariant(input, vi)
  });
  memo={key,settings,sequence,registry,build,seqRev,vi,value};
  return value;
}
