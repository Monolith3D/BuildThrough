import assert from 'node:assert/strict';
import {openPage} from './opened_guide.support.ts';
import type {Guide} from '../../core/guide.ts';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin,normalizeStepPresentation,labelKey} from '../../server/joins/model.ts';
import type {Problem,StepPresentation} from '../../server/joins/model.ts';
import type {Project,Occurrence,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {presentationProblems} from '../../server/joins/views.ts';
import {setModel} from '../../core/state-model.js';
import {builderCalloutName} from '../../core/callout-name.js';
const occ=new Map<string,Occurrence>(['frame','pulley'].map((id,i)=>[id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,i*20],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[i*20-1,-1,-1],max:[i*20+1,1,1]},local:{min:[-1,-1,-1],max:[1,1,1]},center:[i*20,0,0],fastener:null,deflection:null}]));
const sample={key:'one',params:{mode:'one'},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:(id:string)=>occ.get(id)} as unknown as Sample;
const project={dataset:'labels',projectId:'labels',root:'.',occ,samples:[sample],checkSamples:new Map([['one',sample]]),references:new Map(),space:{axes:[{id:'mode',values:['one']}],dimensions:[]},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',background:new Set()} as unknown as Project;
function fixture(labels?:Record<string,string>){
 const graph=emptyGraph('labels'),problems:Problem[]=[];
 graph.joins=[{id:'fit',chapter:'Work',base:{part:{occ:['frame']}},inputs:[{part:{occ:['pulley']},how:{kind:'place',dir:'+x',distance:20}}],name:'Loaded carrier'},{id:'adjust',verb:'actuate',chapter:'Work',base:{result:'fit'},parts:[{occ:['pulley']}],motion:{kind:'translate',dir:'+x',distance:2}}].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
 graph.presentation={steps:{fit:{title:'Fit the pulley'},adjust:{title:'Align the pulley',...(labels?{labels}:{})}}};
 assert.deepEqual(problems,[]);return graph;
}
function compiled(labels?:Record<string,string>){const graph=fixture(labels),model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const out=compileGraph(model);assert.deepEqual(out.errors,[]);return out.guide;}
const called=(guide:Guide,keys:string[],step='js_adjust'):string=>builderCalloutName(openPage(guide,step),keys);
const moves=(guide:Guide)=>openPage(guide,'js_adjust').moves.map(({name:_name,owner:_owner,...move})=>move);
test('motion is a canonical label target through the existing presentation parser',()=>{
 const problems:Problem[]=[];assert.equal(labelKey('motion'),'motion');const p=normalizeStepPresentation({labels:{motion:'Aligned pulley'}},'adjust',problems);assert.deepEqual(problems,[]);assert.equal(p.labels?.motion,'Aligned pulley');
});
test('a fitted member takes its explicit motion name without changing physical tracks',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const bare=compiled(),named=compiled({motion:'Aligned pulley'});assert.equal(called(named,['occ|pulley']),'Aligned pulley');assert.equal(called(bare,['occ|pulley']),'Loaded carrier');
 assert.deepEqual(moves(named),moves(bare));
});
test('a motion label is refused on an arrival join and keeps ordinary input labels valid',()=>{
 const graph=fixture();const fit=graph.presentation.steps?.fit;assert.ok(fit);fit.labels={motion:'Wrong scope'};assert.ok(presentationProblems(graph).some(p=>p.code==='BAD_SHAPE'&&p.join==='fit'));fit.labels={'0':'Pulley'};assert.deepEqual(presentationProblems(graph),[]);
 for(const value of [null,8,' ','x'.repeat(61)]){const p:Problem[]=[];normalizeStepPresentation({labels:{motion:value}},'adjust',p);assert.ok(p.length);}
 const typed:StepPresentation={labels:{motion:'Aligned pulley'}};assert.equal(typed.labels?.motion,'Aligned pulley');
});

test('an individual fitted-fastener label keeps precedence over the motion label',()=>{
 const part=occ.get('pulley');assert.ok(part);const old=part.fastener;part.fastener={axis:[0,0,1],head:[0,0,1]};try{
 const graph=fixture(),fit=graph.joins.find(j=>j.id==='fit'),adjust=graph.joins.find(j=>j.id==='adjust');assert.ok(fit?.inputs?.[0]&&adjust);fit.inputs[0].how={kind:'screw',distance:20};adjust.verb='unscrew';delete adjust.motion;adjust.distance=2;graph.presentation.steps??={};for(const motion of ['Carrier adjustment','']){graph.presentation.steps.adjust={title:'Back out the screw',labels:{motion,'0':'Adjustment screw'}};
 assert.deepEqual(presentationProblems(graph),[]);const model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const out=compileGraph(model);assert.deepEqual(out.errors,[]);assert.equal(called(out.guide,['occ|pulley']),'Adjustment screw');}
 }finally{part.fastener=old;}
});

test('an empty motion label selects native captions while other empty labels refuse',()=>{
 const p:Problem[]=[];assert.equal(normalizeStepPresentation({labels:{motion:''}},'adjust',p).labels?.motion,'');assert.deepEqual(p,[]);
 for(const labels of [{'0':''},{'batch:0':''},{motion:' '}]){const problems:Problem[]=[];normalizeStepPresentation({labels},'adjust',problems);assert.ok(problems.length);}
 const g=fixture(),fit=g.presentation.steps?.fit;assert.ok(fit);fit.labels={motion:''};assert.ok(presentationProblems(g).some(p=>p.code==='BAD_SHAPE'));
});
test('an empty fitted-member caption uses its part name without changing physics',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const bare=compiled(),parts=compiled({motion:''});assert.equal(called(parts,['occ|pulley']),'pulley');
 assert.deepEqual(moves(parts),moves(bare));
});
test('native mixed-part counts ignore prepared group names and procedural riders',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const graph=fixture({motion:''}),adjust=graph.joins.find(j=>j.id==='adjust');assert.ok(adjust);adjust.parts=[{occ:['frame','pulley']}];
 const model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const {guide,errors}=compileGraph(model);assert.deepEqual(errors,[]);
 assert.equal(called(guide,['occ|frame','occ|pulley']),'2 parts');assert.equal(called(guide,['occ|frame','occ|pulley','tmpdup|diagram']),'2 parts');assert.equal(called(guide,['occ|pulley']),'pulley');
});
