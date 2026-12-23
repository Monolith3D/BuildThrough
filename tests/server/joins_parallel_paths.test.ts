import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin,normalizeStepPresentation} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import type {Vec3} from '../../server/joins/vec.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {checkOffsets,checkTiming,gateContext} from '../../server/joins/gate.ts';
import {checkInvariants} from '../../server/joins/invariants.ts';
import {sampleTimelineState} from '../../server/sequence/stage-timeline.ts';
import type {TimelineSequence,TimelineTrack} from '../../server/sequence/stage-timeline.ts';

function fixture(concurrent=true){
  const points:{id:string;at:Vec3}[]=[{id:'frame',at:[0,0,-10]},{id:'body',at:[0,0,10]},{id:'pin',at:[0,0,20]},{id:'bolt1',at:[30,0,5]},{id:'bolt2',at:[-30,0,5]}];
  const occ=new Map<string,Occurrence>(points.map(p=>[p.id,{key:'occ|'+p.id,occId:p.id,geomId:p.id,name:p.id,path:[p.id],scope:[],world:[[1,0,0,p.at[0]],[0,1,0,p.at[1]],[0,0,1,p.at[2]],[0,0,0,1]],box:{min:p.at.map(v=>v-2) as Vec3,max:p.at.map(v=>v+2) as Vec3},local:{min:[-2,-2,-2],max:[2,2,2]},center:p.at,fastener:p.id.startsWith('bolt')?{axis:[0,0,1],head:[0,0,1]}:null,deflection:null}]));
  const samples:Sample[]=[{key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)}];
  const project={dataset:'parallel-paths',projectId:'parallel-paths',root:process.cwd(),occ,samples,checkSamples:new Map(samples.map(s=>[s.key,s])),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),references:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
  const g=emptyGraph(project.dataset),problems:Problem[]=[];
  g.joins=[{id:'prepare',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['pin']},how:{kind:'place',dir:'+z',distance:5}}]},
    {id:'install',chapter:'Install',base:{part:{occ:['frame']}},inputs:[{result:'prepare',how:{kind:'place',dir:'+z',distance:40}},...['bolt1','bolt2'].map(id=>({part:{occ:[id]},how:{kind:'path',via:[[0,0,60],[0,0,54]]}}))]}].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
  g.presentation={steps:{prepare:{title:'Prepare the carrier'},install:normalizeStepPresentation({title:'Install the assembly',heads:['Install the first bolt','Install the other bolt'],teaching:{batches:[[0],[1],[2]],...(concurrent?{concurrent:[[0,1,2]]}:{}),magazine:false,copies:false}},'install',problems)}};
  assert.deepEqual(problems,[]);const model=buildModel(project,g);return{g,model};
}

test('concurrent batches retain complete multi-leg feeder trains alongside a prepared unit',()=>{
  const {model}=fixture(),sm=model.samples[0];assert.ok(sm);assert.deepEqual([...model.problems,...sm.problems].filter(p=>!p.warning),[]);
  const plans=[...sm.states.values()].filter(s=>s.plan.some(b=>b.moves.some(m=>m.ops.some(o=>o.join==='install'))));assert.equal(plans.length,1);assert.equal(plans[0]?.plan.length,1);
  const compiled=compileGraph(model);assert.deepEqual(compiled.errors,[]);
  const seq=compiled.doc['seq'] as TimelineSequence,steps=seq.steps.filter(s=>s.key?.startsWith('js_install'));assert.equal(steps.length,1);
  const first=steps[0];assert.ok(first);const index=seq.steps.indexOf(first),stage=Object.values(seq.stageTimelines??{}).find(s=>s.segments.some(r=>r.stepKey===steps[0]?.key));assert.ok(stage);const segment=stage.segments.find(r=>r.stepKey===steps[0]?.key);assert.ok(segment);
  assert.equal(segment.durationMs,1000);
  for(const target of ['bolt1','bolt2']){const tracks:TimelineTrack[]=segment.tracks.filter(t=>t.target==='occ|'+target);assert.equal(tracks.length,2);assert.deepEqual(tracks.map(t=>t.startMs),[0,500]);assert.equal(tracks[0]?.behaviors?.screwIn??false,false);assert.equal(tracks[1]?.behaviors?.screwIn,true);}
  const half=sampleTimelineState(seq,index,500);assert.ok(half);assert.deepEqual(half.pose['occ|body']??[0,0,0],[0,0,0]);assert.deepEqual(half.pose['occ|bolt1'],[0,0,54]);assert.deepEqual(half.pose['occ|bolt2'],[0,0,54]);
  const finish=sampleTimelineState(seq,index,1000);assert.ok(finish);assert.deepEqual(finish.pose['occ|bolt1']??[0,0,0],[0,0,0]);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc,model.graph,{model})),[]);
  assert.deepEqual(checkTiming(gateContext(compiled.doc,model.graph,{model})),[]);
  assert.deepEqual(checkInvariants(model,model.graph).violations.filter(v=>v.invariant===2),[]);
});

test('ordinary sequential teaching still completes each multi-leg input before the next batch',()=>{
  const {model}=fixture(false),out=compileGraph(model);assert.deepEqual(out.errors,[]);const seq=out.doc['seq'] as TimelineSequence,steps=seq.steps.filter(s=>s.key?.startsWith('js_install'));assert.equal(steps.length,5);assert.equal(steps.filter(s=>!s.continues).length,3);
});

test('offset checking refuses a jump between scheduled legs',()=>{
  const {model}=fixture(),compiled=compileGraph(model),seq=compiled.doc['seq'] as TimelineSequence;
  const segment=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_install');assert.ok(segment);
  const second=segment.tracks.find(t=>t.target==='occ|bolt1'&&t.startMs===500);assert.ok(second);second.from=[0,0,55];
  assert.ok(checkOffsets(gateContext(compiled.doc,model.graph,{model})).some(p=>p.code==='TRACK_START_JUMP'));
});

test('scheduled timing needs the checked train and refuses an invented delay',()=>{
  const {model}=fixture(),compiled=compileGraph(model),seq=compiled.doc['seq'] as TimelineSequence;
  assert.ok(checkTiming(gateContext(compiled.doc,model.graph)).some(p=>p.code==='TRACK_TIMING'));
  const second=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).flatMap(s=>s.tracks).find(t=>t.target==='occ|bolt1'&&t.startMs===500);assert.ok(second);second.startMs=550;
  assert.ok(checkTiming(gateContext(compiled.doc,model.graph,{model})).some(p=>p.code==='TRACK_TIMING'));
});
