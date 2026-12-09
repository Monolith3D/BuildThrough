import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../../server/builder_contexts.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Occurrence, Project } from '../../server/joins/project.ts';
globalThis.location={search:'',pathname:'/builder.html'} as Location;
const {setModel}=await import('../../core/state-model.js');
const {setSequence,SEQUENCE_STATE}=await import('../../core/state-sequence.js');
const {hydrateTimelineRuntime,canonicalSequence}=await import('../../core/stage-timeline.js');
const {stepAffectsVariant,stepAdmissionAffectsVariant}=await import('../../core/sequence.js');
const {stepAdmissionInput}=await import('../../core/step-admission.js');
type Seq=import('../../core/stage-timeline.js').TimelineSequence;
type Step=import('../../core/stage-timeline.js').TimelineStep;

// A body with a pulley only AWD builds have, a set-screw inspection of that pulley in the body's chain, and later work on
// the whole unit. The camera frames the body on purpose: what the step works on, not what it looks at, admits it.
const fixture=():{model:ReturnType<typeof buildModel>;step:Step}=>{
  const occ=new Map(['body','pulley','bolt'].map((id,i)=>[id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:IDENTITY,center:[0,0,i*5],box:{min:[-1,-1,i*5-1],max:[1,1,i*5+1]},local:{min:[-1,-1,-1],max:[1,1,1]},fastener:null,deflection:null} as unknown as Occurrence]));
  const samples=['2WD','AWD'].map(drive=>(({key:drive,params:{drive},family:drive,label:drive,code:drive,evaluation:drive,occIds:new Set(drive==='AWD'?occ.keys():['body','bolt']),seatsHash:drive,stored:true,seat:(id:string)=>occ.get(id)})));
  const project={dataset:'b38',projectId:'b38',root:'.',occ,samples,checkSamples:new Map(samples.map(s=>[s.family,s])),references:new Map(),space:{axes:[{id:'drive',values:['2WD','AWD']}],dimensions:[]},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
  const graph=emptyGraph('b38'),problems:Problem[]=[];
  graph.joins=[{id:'root',chapter:'Motors',base:{part:{occ:['body']}},inputs:[{part:{occ:['pulley']},how:{kind:'place',dir:'+z',distance:20}}]},
    {id:'lock',verb:'inspect',chapter:'Motors',base:{result:'root'},parts:[{occ:['pulley']}]},
    {id:'later',chapter:'Motors',base:{result:'lock'},inputs:[{part:{occ:['bolt']},how:{kind:'place',dir:'+z',distance:10}}]}].map(j=>normalizeJoin(j,problems)).filter(j=>!!j);
  assert.deepEqual(problems,[]);
  graph.presentation={steps:{root:{title:'Fit the pulley'},lock:{title:'Lock the pulley',camera:{focus:[{part:{occ:['body']}}]}},later:{title:'Continue the whole unit'}}};
  const model=buildModel(project,graph),compiled=compileGraph(model,{beatMs:500,headCameras:false});
  assert.deepEqual([...model.problems,...model.samples.flatMap(s=>s.problems),...compiled.errors],[]);
  setModel('registry',new Map(['body','pulley','bolt'].map(id=>['occ|'+id,{meshes:[],members:new Set(id==='pulley'?[1]:[0,1])}])) as never);
  setModel('BUILD',null);setModel('VIEW_BUILD',null);
  setSequence('SEQ',hydrateTimelineRuntime(canonicalSequence(structuredClone((compiled.doc as {seq:Seq}).seq))));
  setSequence('seqRev',(SEQUENCE_STATE.seqRev??0)+1);
  const step=SEQUENCE_STATE.SEQ?.steps.find(s=>s.key==='js_lock');assert.ok(step);
  return {model,step};
};
const compact=(step:Step)=>JSON.parse(JSON.stringify(stepAdmissionInput(SEQUENCE_STATE.SEQ as Seq,step))) as Parameters<typeof stepAdmissionAffectsVariant>[0];

test('an inspection is admitted only where what it works on is there, not where the unit around it is',()=>{
  const {model,step}=fixture(),two=model.samples.find(s=>s.sample.key==='2WD');assert.ok(two);
  assert.equal(two.nodes.get('lock')?.worked?.size,0);
  assert.deepEqual(two.nodes.get('later')?.instances[0]?.baseParts,two.nodes.get('lock')?.instances[0]?.partsAfter,'the whole unit still goes on');
  assert.deepEqual(step.inspectionTargets,['occ|pulley']);
  assert.deepEqual(step.focus,['occ|body'],'the camera frames the body');
  for(const vi of [0,1]){
    assert.equal(stepAffectsVariant(step,vi),vi===1,`full admission, build ${String(vi)}`);
    assert.equal(stepAdmissionAffectsVariant(compact(step),vi),vi===1,`compact admission, build ${String(vi)}`);
  }
});

test('an inspection declaring nothing is not admitted by its first scene or a held pose',()=>{
  fixture();
  const only={key:'only',stageId:'s',inspection:true,inspectionTargets:[],focus:['occ|body']};
  const seq={timelineVersion:1,steps:[only],stageOrder:['s'],groups:[],roleGroup:{},stageTimelines:{s:{version:1,id:'s',label:'s',initial:{visible:['occ|body'],pose:{},rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:'only',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[{id:'hold',target:'occ|body',channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,0,1]}]}]}}};
  setSequence('SEQ',hydrateTimelineRuntime(canonicalSequence(seq as never)));setSequence('seqRev',(SEQUENCE_STATE.seqRev??0)+1);
  const step=SEQUENCE_STATE.SEQ?.steps[0];assert.ok(step);
  assert.equal(stepAffectsVariant(step,0),false);
  assert.equal(stepAdmissionAffectsVariant(compact(step),0),false);
});

test('an inspection without the declared list keeps its scene admission, and a build exclusion still wins',()=>{
  const {step}=fixture();
  delete step.inspectionTargets;setSequence('seqRev',(SEQUENCE_STATE.seqRev??0)+1);
  assert.equal(stepAffectsVariant(step,0),true,'a sequence compiled before the list reads as before');
  const again=fixture().step,variants=new Set([1]);
  setModel('BUILD',{config:{drive:'AWD'},variants,vars:variants,vkeys:[],rows:[],exclude:new Set(['occ|pulley'])});
  assert.equal(stepAffectsVariant(again,1),false);
  assert.equal(stepAdmissionAffectsVariant(compact(again),1),false);
});
