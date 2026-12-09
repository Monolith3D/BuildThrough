import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {hydrateTimelineRuntime,timelineRecord} from '../../core/stage-timeline.ts';
import type {TimelineSequence} from '../../core/stage-timeline.ts';

function fixture(offset:unknown=[0,0,0],continued=false){
  const occ=new Map<string,Occurrence>(['frame','body','cap'].map((id,i)=>{const z=i*5;return[id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]],center:[0,0,z],box:{min:[-4,-4,z-1],max:[4,4,z+1]},local:{min:[-4,-4,-1],max:[4,4,1]},fastener:null,deflection:null}];}));
  const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)};
  const project={dataset:'bench-test',projectId:'bench-test',root:process.cwd(),occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[],dimensions:[]},references:new Map(),connections:[],connectionsOf:new Map(),omitted:new Set(),contentHash:'one',factsHash:'one',evaluator:null} as unknown as Project;
  const graph=emptyGraph(project.dataset),problems:Problem[]=[];
  const joins=[{id:'unit',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['cap']},how:{kind:'place',dir:'+z',distance:10}}],workingFrame:{offset},rests:{face:'BOTTOM',reason:'Rest the broad body on the workbench.'}},...(continued?[{id:'continued',verb:'inspect',chapter:'Prepare',base:{result:'unit'},parts:[{occ:['body']}],workingFrame:{offset:[20,0,0]}}]:[]),{id:'fit',chapter:'Install',base:{part:{occ:['frame']}},inputs:[{result:continued?'continued':'unit',how:{kind:'place',dir:'+z',distance:30}}]}];
  graph.joins=joins.map(raw=>normalizeJoin(raw,problems)).filter(j=>!!j);
  graph.presentation={steps:{unit:{title:'Fit the cap'},...(continued?{continued:{title:'Inspect the body'}}:{}),fit:{title:'Install the unit'}}};
  const model=buildModel(project,graph),sm=model.samples[0];assert.ok(sm);return{graph,model,sm,problems:[...problems,...model.problems,...sm.problems]};
}

test('a bench unit is built at its declared placement independently of the reverse waiting pose',()=>{
  const {sm,problems}=fixture();assert.deepEqual(problems.filter(p=>!p.warning),[]);
  const frame=sm.frames.get('unit#0');assert.equal(frame?.kind,'bench');assert.deepEqual(frame?.offset,[0,0,0]);
  const prepare=sm.operations.get('unit')?.[0],fit=sm.operations.get('fit')?.[0];assert.ok(prepare);assert.ok(fit);
  assert.deepEqual(prepare.end.offset,[0,0,0]);assert.deepEqual(fit.start.offset,[0,0,30]);assert.deepEqual(fit.end.offset,[0,0,0]);
  assert.equal([...sm.operations.values()].flat().filter(o=>o.kind==='actuate').length,0,'a completed-unit chapter scene cut invents no assembly move');
});

test('native chapter boundaries retain the complete bench pose and the later installation approach',()=>{
  const {model,problems}=fixture([15,0,0]);assert.deepEqual(problems.filter(p=>!p.warning),[]);
  const compiled=compileGraph(model);assert.deepEqual(compiled.errors,[]);
  const seq=hydrateTimelineRuntime(compiled.doc['seq'] as TimelineSequence),unit=timelineRecord(seq,seq.steps.findIndex(s=>s.key==='js_unit')),fit=timelineRecord(seq,seq.steps.findIndex(s=>s.key==='js_fit'));assert.ok(unit);assert.ok(fit);
  assert.deepEqual(unit.finish.pose['occ|body'],[15,0,0]);assert.deepEqual(unit.finish.pose['occ|cap'],[15,0,0]);
  assert.deepEqual(fit.start.pose['occ|body'],[0,0,30]);assert.deepEqual(fit.start.pose['occ|cap'],[0,0,30]);
  assert.deepEqual(fit.finish.pose['occ|body']??[0,0,0],[0,0,0]);
});

test('a continuing unit cannot replace its working frame to disguise an intervening physical movement',()=>{
  const {problems}=fixture([0,0,0],true);assert.ok(problems.some(p=>p.code==='WORKING_FRAME_REDEFINED'));
});

for(const offset of [[0,0],['x',0,0],[Infinity,0,0]])test('a bench offset must be a finite displacement '+JSON.stringify(offset),()=>{
  const {problems}=fixture(offset);assert.ok(problems.some(p=>p.code==='BAD_SHAPE'));
});

test('a visible continuation transports the unit from its real bench position without a scene teleport',()=>{
  const {graph,model}=fixture([15,0,0]),fit=graph.joins.find(j=>j.id==='fit');assert.ok(fit);fit.chapter='Prepare';
  const next=buildModel(model.project,graph),sm=next.samples[0];assert.ok(sm);
  const op=sm.operations.get('fit')?.[0];assert.ok(op);assert.deepEqual(op.start.offset,[15,0,0]);assert.deepEqual(op.end.offset,[0,0,0]);
  assert.deepEqual(sm.frames.get('unit#0')?.offset,[15,0,0]);assert.equal(op.fromBench,true);
  assert.deepEqual(compileGraph(next).errors,[]);
});

test('initial bench displacement cannot reposition reference parts',()=>{
  const {model}=fixture(),graph=emptyGraph('bench-test'),shape:Problem[]=[];
  const join=normalizeJoin({id:'fixed',verb:'reference',parts:[{occ:['frame']}],workingFrame:{offset:[15,0,0]}},shape);assert.ok(join);assert.deepEqual(shape,[]);graph.joins=[join];
  const next=buildModel(model.project,graph);assert.ok(next.samples.some(sm=>sm.problems.some(p=>p.code==='WORKING_FRAME_REFERENCE')));
});
