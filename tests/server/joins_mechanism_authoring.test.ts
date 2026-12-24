import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
const root = process.cwd();
type Json = Record<string, unknown>;
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
function design(dataset: string, bodies: Record<string, Box>, connections: Connection[] = []): Project {
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds),
    fastener: id.startsWith('screw') ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    evaluator: null, factsHash: dataset, contentHash: dataset, deflectionFile: '', background: new Set() } as unknown as Project;
}
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}


const slide: Connection = { id: 'slide', kind: 'slides-on', status: 'verified', axis: [1,0,0], pattern: '', members: [{occId:'slider',role:'moving'},{occId:'rail',role:'fixed'}] };
const bodies = { rail: box([0,0,0],[100,10,10]), slider: box([0,0,10],[10,10,12]), pad: box([40,0,15],[50,5,16]) };

test('a shared translation distance survives normalization and resolves on both strokes', () => {
 const p=design('shared-travel',{rail:bodies.rail,slider:bodies.slider},[slide]);
 const g=graph(p.dataset,[{id:'out',verb:'actuate',base:{result:'rest'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'+x',distance:{var:'travel'}},returns:false},{id:'back',verb:'actuate',base:{result:'out'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'-x',distance:{var:'travel'}},returns:false}]);
 assert.deepEqual(g.joins[0]?.motion?.distance,{var:'travel'});
 g.vars={travel:{type:'distance',value:7,why:'Both strokes follow the same physical travel.'}};
 for(const distance of [7,11]){
  const next=structuredClone(g);if(next.vars?.['travel']) next.vars['travel'].value=distance;
  const sm=buildModel(p,next).samples[0];assert.ok(sm);assert.deepEqual(sm.problems.filter(x=>!x.warning),[]);
  assert.deepEqual(['out','back'].map(id=>{const op=sm.operations.get(id)?.[0];return op?op.end.offset[0]-op.start.offset[0]:null;}),[distance,-distance]);
  assert.deepEqual(sm.operations.get('back')?.[0]?.end.offset,[0,0,0]);
 }
});

for(const mode of ['fixed origin','moving origin','mixed origin','no articulation','attached to slider','touching slider','attached to rail'] as const)test(`late mechanism cargo: ${mode}`,()=>{
 const connections:Connection[]=mode==='no articulation'?[]:[slide];
 if(mode.startsWith('attached')) connections.push({id:'attachment',kind:'fastens',status:'verified',axis:null,pattern:'',members:[{occId:'pad',role:'part'},{occId:mode==='attached to slider'?'slider':'rail',role:'part'}]});
 const p=design('late-'+mode,{...bodies,pad:mode==='touching slider'?box([0,0,12],[5,5,13]):bodies.pad},connections);
 const joins:Json[]=mode==='moving origin'?[{id:'pad',base:{part:{occ:['slider']}},inputs:[{part:{occ:['pad']},how:{kind:'place',dir:'+z',distance:20}}]},{id:'installed',base:{result:'rest'},inputs:[{result:'pad',how:{kind:'place',dir:'+z',distance:20}}]}]:[
  ...(mode==='mixed origin'?[]:[{id:'installed',base:{result:'rest'},inputs:[{part:{occ:['slider']},how:{kind:'place',dir:'+z',distance:20}}]}]),
  {id:'pad',base:{result:mode==='mixed origin'?'rest':'installed'},inputs:[{part:{occ:['pad']},how:{kind:'place',dir:'+z',distance:20}}]}
 ];
 joins.push({id:'move',verb:'actuate',base:{result:mode==='moving origin'?'installed':'pad'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'+x',distance:3}});
 const sm=buildModel(p,graph(p.dataset,joins)).samples[0];assert.ok(sm);
 const problems=sm.problems.filter(x=>x.code==='PARTIAL_MOVER'&&x.join==='move');
 if(mode==='fixed origin'||mode==='attached to rail'){assert.deepEqual(sm.problems.filter(x=>!x.warning),[]);assert.deepEqual(sm.operations.get('move')?.flatMap(o=>o.movers),['slider']);}
 else assert.ok(problems.some(x=>x.message.includes('pad')), 'Cargo or ambiguity must stay visible: '+mode);
});

// Put in short, a part stands short of its seat until its push: what touches it is read where it stands.
for(const mode of ['stationary shim','riding collar'] as const)test(`a short part advanced through a newly joined piece: ${mode}`,()=>{
 const p=design('short-advance-'+mode,{plate:box([-20,-20,-5],[20,20,0]),motor:box([-2,-2,-30],[2,2,20]),piece:mode==='stationary shim'?box([-3,-3,-6],[3,3,-5]):box([-3,-3,55],[3,3,57])});
 const sm=buildModel(p,graph(p.dataset,[{id:'motor',base:{part:{occ:['plate']}},inputs:[{part:{occ:['motor']},short:40,how:{kind:'place',dir:'+z',distance:60}}]},
  {id:'piece',base:{result:'motor'},inputs:[{part:{occ:['piece']},how:{kind:'place',dir:'+x',distance:30}}]},
  {id:'advance',verb:'actuate',base:{result:'piece'},parts:[{occ:['motor']}],motion:{kind:'translate',dir:'-z',distance:3},returns:false},
  {id:'home',verb:'push',base:{result:'advance'},parts:[{occ:['motor']}]}])).samples[0];assert.ok(sm);
 if(mode==='riding collar')assert.ok(sm.problems.some(x=>x.code==='PARTIAL_MOVER'&&x.join==='advance'&&x.message.includes('stays behind')),'a piece it carries where it stands is named as left behind');
 else{assert.deepEqual(sm.problems.filter(x=>!x.warning),[]);assert.deepEqual(['advance','home'].map(id=>{const op=sm.operations.get(id)?.[0];return [op?.movers,op?.start.offset,op?.end.offset];}),[[['motor'],[0,0,40],[0,0,37]],[['motor'],[0,0,37],[0,0,0]]]);}
});

for(const distance of [0,-1])test(`a literal nonpositive mechanism distance remains refused: ${distance}`,()=>{
 const p=design('still-'+distance,{rail:bodies.rail,slider:bodies.slider},[slide]);
 const g=graph(p.dataset,[{id:'move',verb:'actuate',base:{result:'rest'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'+x',distance}}]);
 assert.ok(buildModel(p,g).samples.some(sm=>sm.problems.some(x=>x.code==='ZERO_MOVE')));
});

for(const mode of ['no CAD slide','seated-box overlap','attached cargo','current contact'] as const)test(`return after later fixed work: ${mode}`,()=>{
 const connections:Connection[]=mode==='no CAD slide'?[]:[slide];
 if(mode==='attached cargo')connections.push({id:'attachment',kind:'fastens',status:'verified',axis:null,pattern:'',members:[{occId:'pad',role:'part'},{occId:'slider',role:'part'}]});
 const pad=mode==='seated-box overlap'?box([0,0,12],[5,5,13]):mode==='current contact'?box([20,0,12],[25,5,13]):bodies.pad;
 const p=design('parked-'+mode,{...bodies,pad},connections);
 const g=graph(p.dataset,[
  {id:'installed',base:{result:'rest'},inputs:[{part:{occ:['slider']},how:{kind:'place',dir:'+z',distance:20}}]},
  {id:'park',verb:'actuate',base:{result:'installed'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'+x',distance:20},returns:false},
  {id:'pad',base:{result:'park'},inputs:[{part:{occ:['pad']},how:{kind:'place',dir:'+z',distance:20}}]},
  {id:'return',verb:'actuate',base:{result:'pad'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:'-x',distance:20},returns:false}
 ]);
 const sm=buildModel(p,g).samples[0];assert.ok(sm);
 if(mode==='no CAD slide'||mode==='seated-box overlap'){
  assert.deepEqual(sm.problems.filter(x=>!x.warning),[]);
  assert.deepEqual(sm.operations.get('return')?.flatMap(o=>o.movers),['slider']);
  assert.deepEqual(sm.operations.get('return')?.[0]?.start.offset,[20,0,0]);
  assert.deepEqual(sm.operations.get('return')?.[0]?.end.offset,[0,0,0]);
 }else assert.ok(sm.problems.some(x=>x.code==='PARTIAL_MOVER'&&x.join==='return'&&x.message.includes('pad')),'Real attachment or current contact still retains cargo');
});

for (const mode of ['returned', 'transient', 'perpendicular', 'attached', 'contact', 'both contacts', 'whole unit', 'rotated', 'part axis'] as const) test(`established mechanism after home: ${mode}`, () => {
 const connections: Connection[] = mode==='attached' ? [{id:'attachment',kind:'fastens',status:'verified',axis:null,pattern:'',members:[{occId:'pad',role:'part'},{occId:'slider',role:'part'}]}] : [];
 const pad=mode==='contact'?box([0,0,12],[5,5,13]):mode==='both contacts'?box([0,0,9],[5,5,13]):bodies.pad;
 const p=design('home-'+mode,{...bodies,pad},connections);
 const selection=mode==='whole unit'?{}:{parts:[{occ:['slider']}]};
 const joins: Json[]=[
  {id:'installed',base:{result:'rest'},inputs:[{part:{occ:['slider']},how:{kind:'place',dir:'+z',distance:20}}]},
  {id:'out',verb:'actuate',base:{result:'installed'},...selection,motion:{kind:'translate',dir:'+x',distance:20},returns:mode==='transient'},
  ...(mode==='transient'?[]:[{id:'home',verb:'actuate',base:{result:'out'},...selection,motion:{kind:'translate',dir:'-x',distance:20},returns:false}]),
  ...(mode==='rotated'?[{id:'turn',verb:'actuate',base:{result:'home'},motion:{kind:'turn',axis:'+z',angle:90,pivot:{part:{occ:['rail']},at:[0.5,0.5,0.5]}},returns:false}]:[]),
  {id:'pad',base:{result:mode==='rotated'?'turn':mode==='transient'?'out':'home'},inputs:[{part:{occ:['pad']},how:{kind:'place',dir:'+z',distance:20}}]},
  {id:'again',verb:'actuate',base:{result:'pad'},parts:[{occ:['slider']}],motion:{kind:'translate',dir:mode==='perpendicular'?'+y':mode==='part axis'?'part:+x':'+x',...(mode==='part axis'?{through:{occ:['slider']}}:{}),distance:20},returns:false},
 ];
 const sm=buildModel(p,graph(p.dataset,joins)).samples[0];assert.ok(sm);
 const refusal=sm.problems.filter(x=>x.code==='PARTIAL_MOVER'&&x.join==='again');
 if(mode==='returned'||mode==='transient'||mode==='part axis'){
  assert.deepEqual(sm.problems.filter(x=>!x.warning),[]);
  assert.deepEqual(sm.operations.get('again')?.flatMap(o=>o.movers),['slider']);
  assert.deepEqual(sm.operations.get('again')?.[0]?.start.offset,[0,0,0]);
  assert.deepEqual(sm.operations.get('again')?.[0]?.end.offset,[20,0,0]);
 }else assert.ok(refusal.length,`${mode} remains a real attachment or unresolved boundary`);
});
