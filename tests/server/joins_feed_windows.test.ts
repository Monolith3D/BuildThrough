import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openPage} from './opened_guide.support.ts';
import {emptyGraph,normalizeJoin,normalizeStepPresentation} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import type {Vec3} from '../../server/joins/vec.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
globalThis.location={search:'?builder=1',pathname:'/builder.html'} as Location;
import type {TimelineSequence} from '../../server/sequence/stage-timeline.ts';

function fixture(concurrent=true,feed?:Record<string,number>){
  const points:{id:string;at:Vec3}[]=[{id:'frame',at:[0,0,-10]},{id:'body',at:[0,0,10]},{id:'pin',at:[0,0,20]},{id:'bolt1',at:[30,0,5]},{id:'bolt2',at:[-30,0,5]}];
  const occ=new Map<string,Occurrence>(points.map(p=>[p.id,{key:'occ|'+p.id,occId:p.id,geomId:p.id,name:p.id,path:[p.id],scope:[],world:[[1,0,0,p.at[0]],[0,1,0,p.at[1]],[0,0,1,p.at[2]],[0,0,0,1]],box:{min:p.at.map(v=>v-2) as Vec3,max:p.at.map(v=>v+2) as Vec3},local:{min:[-2,-2,-2],max:[2,2,2]},center:p.at,fastener:p.id.startsWith('bolt')?{axis:[0,0,1],head:[0,0,1]}:null,deflection:null}]));
  const samples:Sample[]=[{key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)}];
  const project={dataset:'parallel-paths',projectId:'parallel-paths',root:process.cwd(),occ,samples,checkSamples:new Map(samples.map(s=>[s.key,s])),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),references:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
  const g=emptyGraph(project.dataset),problems:Problem[]=[];
  g.joins=[{id:'prepare',chapter:'Prepare',base:{part:{occ:['body']}},inputs:[{part:{occ:['pin']},how:{kind:'place',dir:'+z',distance:5}}]},
    {id:'install',chapter:'Install',base:{part:{occ:['frame']}},inputs:[{result:'prepare',how:{kind:'place',dir:'+z',distance:40}},...['bolt1','bolt2'].map(id=>({part:{occ:[id]},how:{kind:'path',via:[[0,0,60],[0,0,54]]}}))]}].map(raw=>{const j=normalizeJoin(raw,problems);assert.ok(j);return j;});
  g.presentation={steps:{prepare:{title:'Prepare the carrier'},install:normalizeStepPresentation({title:'Install the assembly',heads:['Install the first bolt','Install the other bolt'],teaching:{batches:[[0],[1],[2]],...(concurrent?{concurrent:[[0,1,2]]}:{}),magazine:false,copies:false,...(feed?{feed}:{})}},'install',problems)}};
  assert.deepEqual(problems,[]);const model=buildModel(project,g);return{g,model};
}

test('a checked feeder prefix preserves physical motion but starts its pickup window later',async()=>{
 const {model}=fixture(true,{'1':1,'2':1}),plain=fixture(),out=compileGraph(model),before=compileGraph(plain.model);assert.deepEqual(out.errors,[]);const seq=out.doc['seq'] as TimelineSequence;
 const tracks=(doc:typeof out.doc)=>Object.values((doc['seq'] as TimelineSequence).stageTimelines??{}).flatMap(s=>s.segments).flatMap(s=>s.tracks).filter(t=>t.target==='occ|bolt1').map(t=>{const copy=structuredClone(t);if(copy.behaviors)delete(copy.behaviors as Record<string,unknown>)['feed'];return copy;});assert.deepEqual(tracks(out.doc),tracks(before.doc),'feeder teaching does not change poses, physical times or driver behavior');
 const THREE=await import('three'),{setModel}=await import('../../core/state-model.js'),{unitsOf}=await import('../../core/page-player.js'),{indexOccurrenceSlots}=await import('../../core/instance.js');
 const registry=new Map([...model.project.occ].map(([id,p])=>{const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,4),new THREE.MeshBasicMaterial());mesh.position.set(...p.center);mesh.userData.seat=mesh.position.clone();return['occ|'+id,{name:p.name,meshes:[mesh]}] as const;}));setModel('registry',registry as never);indexOccurrenceSlots(registry as never);
 const target=Object.values(seq.stageTimelines??{}).flatMap(s=>s.segments).find(s=>s.stepKey==='js_install');assert.ok(target);target.tracks.push({id:'hold',target:'occ|bolt1',channel:'rotation',startMs:0,durationMs:1000,from:[0,0,0,1],to:[0,0,0,1],pivot:[0,0,0]});
 const units=unitsOf(openPage(seq,'js_install'),['occ|body','occ|pin','occ|bolt1','occ|bolt2']);assert.deepEqual(units.map(u=>({keys:[...u.keys].sort(),win:u.win})),[{keys:['occ|body','occ|pin'],win:[0,500]},{keys:['occ|bolt1','occ|bolt2'],win:[500,1000]}]);
});
test('a feeder prefix needs an existing input and a later assembly phase',()=>{for(const feed of [{'99':1},{'1':2}] as Record<string,number>[]){const {model}=fixture(true,feed);assert.ok([...model.problems,...model.samples.flatMap(s=>s.problems)].some(p=>p.code==='BAD_TEACHING'));}});
test('an unmarked path retains its whole pickup window',()=>{const {model}=fixture();assert.deepEqual([...model.problems,...model.samples.flatMap(s=>s.problems)].filter(p=>!p.warning),[]);});
