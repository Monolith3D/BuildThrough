import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin,normalizeStepPresentation} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import type {Vec3} from '../../server/joins/vec.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {checkOffsets,gateContext} from '../../server/joins/gate.ts';
import {checkInvariants} from '../../server/joins/invariants.ts';
import {phasePose} from '../../server/joins/operations.ts';
import {sampleTimelineState} from '../../server/sequence/stage-timeline.ts';
import type {TimelineSequence} from '../../server/sequence/stage-timeline.ts';

function fixture(stops=true,via:Vec3[]=[[-20,57,0],[-20,7,0],[20,0,0]]) {
  const points:{id:string;at:Vec3}[]=[{id:'frame',at:[0,0,-10]},{id:'body',at:[0,0,10]},{id:'pin',at:[5,0,20]}];
  const occ=new Map<string,Occurrence>(points.map(p=>[p.id,{key:'occ|'+p.id,occId:p.id,geomId:p.id,name:p.id,path:[p.id],scope:[],world:[[1,0,0,p.at[0]],[0,1,0,p.at[1]],[0,0,1,p.at[2]],[0,0,0,1]],box:{min:p.at.map(v=>v-2) as Vec3,max:p.at.map(v=>v+2) as Vec3},local:{min:[-2,-2,-2],max:[2,2,2]},center:p.at,fastener:null,deflection:null}]));
  const samples:Sample[]=[{key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)}];
  const project={dataset:'route-stops',projectId:'route-stops',root:process.cwd(),occ,samples,checkSamples:new Map(samples.map(s=>[s.key,s])),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),references:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
  const g=emptyGraph(project.dataset),problems:Problem[]=[];
  const rock={axis:'+z',angle:-10,pivot:{part:{occ:['body']},point:[0,0,0]},coupled:'entry',slideIn:true};
  g.joins=[{id:'prepare',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['pin']},how:{kind:'place',dir:'+z',distance:5}}]},
    {id:'install',chapter:'Install',base:{part:{occ:['frame']}},inputs:[{result:'prepare',how:{kind:'path',via,rock}}]}].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
  g.presentation={steps:{prepare:{title:'Prepare the carrier'},install:normalizeStepPresentation({title:'Insert one end',...(stops?{heads:['Shift the carrier','Level the carrier','Center the carrier'],teaching:{stops:true}}:{})},'install',problems)}};
  assert.deepEqual(problems,[]);
  const model=buildModel(project,g);
  assert.deepEqual(model.samples.flatMap(sm=>sm.problems).filter(p=>!p.warning),[]);
  const op=model.samples[0]?.operations.get('install')?.[0];assert.ok(op);
  return {g,model,op,rock};
}

test('a coupled entry tilts during its first leg and holds the tilt through independent teaching stops',()=>{
  const {model,op}=fixture();
  assert.deepEqual(op.phases.map(p=>p.kind),['turn','line','turn','line']);
  const angle=-Math.PI/18;
  assert.deepEqual(op.phases.map(p=>[p.from.angle,p.to.angle]),[[0,angle],[angle,angle],[angle,0],[0,0]]);
  const compiled=compileGraph(model);assert.deepEqual(compiled.errors,[]);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc,model.graph,{model})),[]);
  assert.deepEqual(checkInvariants(model,model.graph).violations.filter(v=>v.invariant===2),[]);
  const seq=compiled.doc['seq'] as TimelineSequence,steps=seq.steps.filter(s=>s.key?.startsWith('js_install'));
  assert.deepEqual(steps.map(s=>s.title),['Insert one end','Shift the carrier','Level the carrier','Center the carrier']);
  assert.ok(steps.every(s=>!s.continues),'each phase is an independent teaching stop');
  for(const [n,step]of steps.entries()) {
    const index=seq.steps.indexOf(step),phase=op.phases[n];assert.ok(phase);
    for(const f of [0,0.5,1]) {
      const state=sampleTimelineState(seq,index,f*500);assert.ok(state);
      const expected=phasePose(phase,f),actual=state.pose['occ|body'];assert.ok(actual);
      assert.ok(actual.every((v,i)=>Math.abs(v-(expected.offset[i]??NaN))<1e-3));
      const q=state.rotation['occ|body']??[0,0,0,1];
      assert.ok(Math.abs(2*Math.atan2(q[2]??0,q[3]??1)-expected.angle)<1e-5);
    }
  }
});
test('without explicit stops the same checked route remains one continuous teaching chain',()=>{
  const {model}=fixture(false),out=compileGraph(model);assert.deepEqual(out.errors,[]);
  const seq=out.doc['seq'] as TimelineSequence,steps=seq.steps.filter(s=>s.key?.startsWith('js_install'));
  assert.equal(steps.length,4);assert.equal(steps.filter(s=>!s.continues).length,1);
});
test('entry coupling refuses an ambiguous half turn or no explicit entry leg',()=>{
  assert.throws(()=>fixture(true,[[-20,57,0],[-20,57,0]]),/ROUTE_ENTRY_EMPTY/);
  for(const how of [
    {kind:'place',dir:'+y',distance:20,rock:{axis:'+z',angle:10,pivot:{part:'body',point:[0,0,0]},coupled:'entry',slideIn:true}},
    {kind:'path',via:[[0,20,0],[0,10,0]],rock:{axis:'+z',angle:180,pivot:{part:'body',point:[0,0,0]},coupled:'entry',slideIn:true}},
  ]) {const problems:Problem[]=[];normalizeJoin({id:'invalid',base:'frame',inputs:[{result:'prepare',how}]},problems);assert.ok(problems.some(p=>p.code==='BAD_SHAPE'));}
});
