import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cartStationResolverFromManifest,setCartStationResolver} from '../../core/carts.js';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin,normalizeStepPresentation,labelKey} from '../../server/joins/model.ts';
import type {Problem,StepPresentation} from '../../server/joins/model.ts';
import type {Project,Occurrence,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {presentationProblems} from '../../server/joins/views.ts';
import {setModel} from '../../core/state-model.js';
import {builderCalloutName} from '../../core/callout-name.js';
import {carrierTracks,validateStageTimelineSequence} from '../../core/stage-timeline.js';
const occ=new Map<string,Occurrence>(['frame','pulley'].map((id,i)=>[id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,i*20],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[i*20-1,-1,-1],max:[i*20+1,1,1]},local:{min:[-1,-1,-1],max:[1,1,1]},center:[i*20,0,0],fastener:null,deflection:null}]));
const sample={key:'one',params:{mode:'one'},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:(id:string)=>occ.get(id)} as unknown as Sample;
const project={dataset:'labels',projectId:'labels',root:'.',occ,samples:[sample],checkSamples:new Map([['one',sample]]),references:new Map(),space:{axes:[{id:'mode',values:['one']}],dimensions:[]},connections:[],connectionsOf:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
function fixture(labels?:Record<string,string>){
 const graph=emptyGraph('labels'),problems:Problem[]=[];
 graph.joins=[{id:'fit',chapter:'Work',base:{part:{occ:['frame']}},inputs:[{part:{occ:['pulley']},how:{kind:'place',dir:'+x',distance:20}}],name:'Loaded carrier'},{id:'adjust',verb:'actuate',chapter:'Work',base:{result:'fit'},parts:[{occ:['pulley']}],motion:{kind:'translate',dir:'+x',distance:2}}].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
 graph.presentation={steps:{fit:{title:'Fit the pulley'},adjust:{title:'Align the pulley',...(labels?{labels}:{})}}};
 assert.deepEqual(problems,[]);return graph;
}
function compiled(labels?:Record<string,string>){const graph=fixture(labels),model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const out=compileGraph(model);assert.deepEqual(out.errors,[]);return out.doc as unknown as Parameters<typeof builderCalloutName>[0] & {seq:Parameters<typeof builderCalloutName>[0]};}
test('motion is a canonical label target through the existing presentation parser',()=>{
 const problems:Problem[]=[];assert.equal(labelKey('motion'),'motion');const p=normalizeStepPresentation({labels:{motion:'Aligned pulley'}},'adjust',problems);assert.deepEqual(problems,[]);assert.equal(p.labels?.motion,'Aligned pulley');
});
test('a fitted member takes its explicit motion name without changing physical tracks',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const bare=compiled().seq,named=compiled({motion:'Aligned pulley'}).seq;assert.ok(bare&&named);const index=named.steps.findIndex(s=>s.key==='js_adjust');assert.equal(builderCalloutName(named,index,['occ|pulley']),'Aligned pulley');assert.equal(builderCalloutName(bare,index,['occ|pulley']),'Loaded carrier');
 const tracks=(seq:NonNullable<typeof named>)=>Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_adjust')?.tracks.map(({setName:_name,calloutOwner:_owner,...track})=>track);
 assert.deepEqual(tracks(named),tracks(bare));
});
test('a motion label is refused on an arrival join and keeps ordinary input labels valid',()=>{
 const graph=fixture();const fit=graph.presentation.steps?.fit;assert.ok(fit);fit.labels={motion:'Wrong scope'};assert.ok(presentationProblems(graph).some(p=>p.code==='BAD_SHAPE'&&p.join==='fit'));fit.labels={'0':'Pulley'};assert.deepEqual(presentationProblems(graph),[]);
 for(const value of [null,8,' ','x'.repeat(61)]){const p:Problem[]=[];normalizeStepPresentation({labels:{motion:value}},'adjust',p);assert.ok(p.length);}
 const typed:StepPresentation={labels:{motion:'Aligned pulley'}};assert.equal(typed.labels?.motion,'Aligned pulley');
});

test('an individual fitted-fastener label keeps precedence over the motion label',()=>{
 const part=occ.get('pulley');assert.ok(part);const old=part.fastener;part.fastener={axis:[0,0,1],head:[0,0,1]};try{
 const graph=fixture(),fit=graph.joins.find(j=>j.id==='fit'),adjust=graph.joins.find(j=>j.id==='adjust');assert.ok(fit?.inputs?.[0]&&adjust);fit.inputs[0].how={kind:'screw',distance:20};adjust.verb='unscrew';delete adjust.motion;adjust.distance=2;graph.presentation.steps??={};for(const motion of ['Carrier adjustment','']){graph.presentation.steps.adjust={title:'Back out the screw',labels:{motion,'0':'Adjustment screw'}};
 assert.deepEqual(presentationProblems(graph),[]);const model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const out=compileGraph(model);assert.deepEqual(out.errors,[]);const seq=(out.doc as unknown as {seq:NonNullable<Parameters<typeof builderCalloutName>[0]>}).seq,index=seq.steps.findIndex(s=>s.key==='js_adjust');assert.equal(builderCalloutName(seq,index,['occ|pulley']),'Adjustment screw');}
 }finally{part.fastener=old;}
});

test('an empty motion label selects native captions while other empty labels refuse',()=>{
 const p:Problem[]=[];assert.equal(normalizeStepPresentation({labels:{motion:''}},'adjust',p).labels?.motion,'');assert.deepEqual(p,[]);
 for(const labels of [{'0':''},{'batch:0':''},{motion:' '}]){const problems:Problem[]=[];normalizeStepPresentation({labels},'adjust',problems);assert.ok(problems.length);}
 const g=fixture(),fit=g.presentation.steps?.fit;assert.ok(fit);fit.labels={motion:''};assert.ok(presentationProblems(g).some(p=>p.code==='BAD_SHAPE'));
});
test('an empty fitted-member caption uses its part name without changing physics',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const bare=compiled().seq,parts=compiled({motion:''}).seq;assert.ok(bare&&parts);const i=parts.steps.findIndex(s=>s.key==='js_adjust');assert.equal(builderCalloutName(parts,i,['occ|pulley']),'pulley');
 const tracks=(seq:typeof parts)=>Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_adjust')?.tracks.map(({setName:_name,calloutOwner:_owner,...track})=>track);assert.deepEqual(tracks(parts),tracks(bare));
});
function counted(){const graph=fixture({motion:''});const adjust=graph.joins.find(j=>j.id==='adjust');assert.ok(adjust);adjust.parts=[{occ:['frame','pulley']}];const model=buildModel(project,graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);const result=compileGraph(model);assert.deepEqual(result.errors,[]);return (result.doc as unknown as {seq:NonNullable<Parameters<typeof builderCalloutName>[0]>}).seq;}
test('native mixed-part counts ignore prepared group names and procedural riders',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const seq=counted(),i=seq.steps.findIndex(s=>s.key==='js_adjust');assert.equal(builderCalloutName(seq,i,['occ|frame','occ|pulley']),'2 parts');assert.equal(builderCalloutName(seq,i,['occ|frame','occ|pulley','tmpdup|diagram']),'2 parts');assert.equal(builderCalloutName(seq,i,['occ|pulley']),'pulley');assert.deepEqual(validateStageTimelineSequence(seq),[]);
 const segment=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_adjust');assert.ok(segment);for(const track of segment.tracks){track.calloutOwner='one-input';if(track.target==='occ|pulley')delete track.setName;}assert.equal(builderCalloutName(seq,i,['occ|frame','occ|pulley']),'2 parts','held members inherit the main input\'s explicit native-parts choice');
});
test('an explicit native-parts choice survives a continuation caption fallback',()=>{
 setModel('registry',new Map([...occ].map(([id,p])=>['occ|'+id,{comp:p.name,name:p.name,meshes:[]}])) as never);
 const seq=counted(),i=seq.steps.findIndex(s=>s.key==='js_adjust'),other=seq.steps.findIndex(s=>s.key==='js_fit');assert.equal(builderCalloutName(seq,i,['occ|frame','occ|pulley'],other),'2 parts');
});
test('compiled callout names retain string validation including the empty choice',()=>{
 const seq=counted(),record=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_adjust');assert.ok(record?.tracks[0]);(record.tracks[0] as unknown as {setName:unknown}).setName=3;assert.ok(validateStageTimelineSequence(seq).some(e=>e.includes('.setName')));
});

test('stable carrier expansion preserves an explicit native-parts caption',()=>{
 const data=JSON.parse(readFileSync(new URL('../../core/cart-carry.fixture.json',import.meta.url),'utf8')) as {manifest:Parameters<typeof cartStationResolverFromManifest>[0];sequence:{seq:NonNullable<Parameters<typeof builderCalloutName>[0]>}};
 setCartStationResolver(cartStationResolverFromManifest(data.manifest));try{const seq=data.sequence.seq,segment=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='s3');assert.ok(segment);for(const track of segment.tracks)if(track.set==='c_side')track.setName='';const derived=carrierTracks(seq,segment,'step');assert.ok(derived.length);assert.ok(derived.every(track=>track.setName===''));}finally{setCartStationResolver(null);}
});
