import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeJoin} from '../../server/joins/model.ts';
import type {Graph,Problem} from '../../server/joins/model.ts';
import {must,numAt} from '../../server/checked.ts';
import type {Connection,Occurrence,Project,Sample} from '../../server/joins/project.ts';
import type {Vec3} from '../../server/joins/vec.ts';
import {buildModel} from '../../server/joins/resolve.ts';
const root=process.cwd();type Json=Record<string,unknown>;
interface Part { id: string; name: string; at: Vec3; size: Vec3; head?: Vec3; axis?: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.name}`, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3,
    fastener: p.head ? { axis: p.head, head: p.head } : p.axis ? { axis: p.axis, head: null } : null, deflection: null };
}
/** A design with one configuration per entry of `configs`: its matrix values and the parts it has. */
function design(parts: Part[], configs: { params: Record<string, string>; parts: string[] }[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = configs.map(c => {
    const key = Object.entries(c.params).map(([k, v]) => `${k}=${v}`).join(',');
    return { key, params: c.params, family: key, label: Object.values(c.params).join(' '), code: Object.values(c.params).join('-'), evaluation: key, occIds: new Set(c.parts), seatsHash: key, stored: true, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined };
  });
  const axes = [...new Set(configs.flatMap(c => Object.keys(c.params)))].map(id => ({ id, values: [...new Set(configs.map(c => c.params[id] as string))] }));
  return { dataset: 'manuals', projectId: 'manuals', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes, dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], steps: Json = {}): Graph {
  const graph = emptyGraph('manuals'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: steps as NonNullable<Graph['presentation']['steps']> };
  return graph;
}

const box=(id:string,x:number,z:number,size:Vec3):Part=>({id,name:id,at:[x,0,z],size});
function fixture(options:{anchor?:boolean;unverified?:boolean;movingLink?:boolean;internalSlide?:boolean;omitCargo?:boolean;remote?:boolean;clamp?:boolean;anchorStatus?:string;clampConnection?:boolean;clampBoth?:boolean}={}){
 const pieces=[box('rail',0,0,[100,10,10]),box('carriage',0,20,[10,10,10]),box('housing',options.remote?300:30,0,[10,10,10]),box('bearing',options.remote?300:30,30,[2,2,2]),box('nut',options.remote?300:30,0,[2,2,2]),box('bolt',options.remote?300:30,4,[2,2,4]),box('cargo',0,40,[2,2,2]),box('beam',0,60,[20,10,10]),...(options.clamp?[box('clamp',options.clampBoth?0:34,options.clampBoth?10:0,options.clampBoth?[2,2,12]:[2,2,2])]:[])];
 const project=design(pieces,[{params:{size:'one'},parts:pieces.map(p=>p.id)}]);
 const link=(id:string,kind:string,ids:string[]):Connection=>({id,kind,status:'verified',axis:[1,0,0],pattern:'',members:ids.map(occId=>({occId,role:'clamped'}))});
 project.connections=[link('slide','slides-on',['rail','carriage']),link('mount','fastens',['housing','bolt','nut']),...(options.anchor===false?[]:[{...link('seat','seats',['nut','rail']),status:options.anchorStatus??'verified'}]),...(options.movingLink?[link('moving-link','fastens',['bearing','carriage'])]:[]),...(options.internalSlide?[link('internal-slide','slides-on',['housing','bearing'])]:[]),link('cargo-link','fastens',['cargo','carriage']),...(options.clamp&&options.clampConnection!==false?[link('clamp-link','fastens',['clamp','nut'])]:[])];
 project.connectionsOf=new Map(pieces.map(p=>[p.id,project.connections.filter(c=>c.members.some(m=>m.occId===p.id))]));
 const joins=[{id:'prepared',base:{part:{occ:['housing']}},inputs:[{part:{occ:['bearing']},how:{kind:'place',dir:'+z',distance:10}},{part:{occ:['nut']},how:{kind:'place',dir:'+z',distance:10}},{part:{occ:['bolt']},how:{kind:'place',dir:'+z',distance:10}}]},
 {id:'sliding',base:{part:{occ:['rail']}},inputs:[{part:{occ:['carriage']},how:{kind:'place',dir:'+z',distance:20}},{part:{occ:['cargo']},how:{kind:'place',dir:'+z',distance:20}},...(options.clamp?[{part:{occ:['clamp']},how:{kind:'place',dir:'+z',distance:20}}]:[])]},
 {id:'mounted',base:{result:'sliding'},inputs:[{result:'prepared',how:{kind:'place',dir:'+z',distance:20}}]},
 {id:'joined',base:{part:{occ:['beam']}},inputs:[{result:'mounted',how:{kind:'place',dir:'+z',distance:30}}]},
 {id:'move',verb:'actuate',base:{result:'joined'},parts:[{occ:options.omitCargo?['carriage','beam']:['carriage','cargo','beam']}],motion:{kind:'translate',dir:'+x',distance:10}}];
 const model=buildModel(project,graphOf(joins,Object.fromEntries(joins.map(j=>[j.id,{title:j.id}]))));
 return [...model.problems,...model.samples.flatMap(sm=>sm.problems)].filter(p=>!p.warning||p.code==='PARTIAL_MOVER');
}
test('a complete rigid unit retains its unambiguous stationary contact across a mixed receiver',()=>{assert.deepEqual(fixture({anchor:false}),[]);});
test('a rigid unit touching neither side remains unresolved',()=>{for(const options of [{anchor:false,remote:true}])assert.ok(fixture(options).some(p=>p.code==='PARTIAL_MOVER'));});
test('a fixed unit cannot conceal its connection to the moving member',()=>{assert.ok(fixture({movingLink:true}).some(p=>p.code==='PARTIAL_MOVER'));});
test('internal sliding members remain individually classified',()=>{assert.ok(fixture({internalSlide:true}).some(p=>p.code==='PARTIAL_MOVER'));});
test('stationary anchoring does not excuse omitted moving cargo',()=>{assert.ok(fixture({omitCargo:true}).some(p=>p.code==='PARTIAL_MOVER'));});

test('existing non-articulated connection evidence propagates through a mixed unit after it is carried whole',()=>{for(const anchorStatus of ['verified','joint','inferred'])assert.deepEqual(fixture({clamp:true,anchorStatus}),[]);});

test('stationary seat contact remains readable after a mixed unit is transferred',()=>{assert.deepEqual(fixture({clamp:true,clampConnection:false}),[]);});
test('contact with both moving and fixed sides does not establish a stationary attachment',()=>{assert.ok(fixture({clamp:true,clampConnection:false,clampBoth:true}).some(p=>p.code==='PARTIAL_MOVER'));});
