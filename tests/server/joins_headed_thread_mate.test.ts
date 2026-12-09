import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Project, Occurrence, Sample, Connection } from '../../server/joins/project.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box } from '../../server/joins/vec.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { compileGraph } from '../../server/joins/compile.ts';

type Options = { held?: boolean; carry?: boolean; shift?: number; future?: boolean; coaxialOther?: boolean; headless?: boolean; wrongAxis?: boolean; negativeHead?: boolean };
function fixture(changes: Record<string, unknown> = {}, options: Options = {}) {
  const shift = options.shift ?? 0;
  const bodies: Record<string, Box> = {
    anchor: { min: [-40,-40,-40], max: [-30,-30,-30] },
    host: { min: [-10,-10,-5], max: [10,10,6] },
    insert: { min: [-3,-3,0], max: [3,3,5] },
    insertOther: { min: [options.coaxialOther ? -3 : 27,-3,10], max: [options.coaxialOther ? 3 : 33,3,15] },
    screw: { min: [-2+shift,-2,-3], max: [2+shift,2,8] },
  };
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: id === 'screw'
      ? { axis: options.wrongAxis ? [1,0,0] : [0,0,1], head: options.headless ? null : options.wrongAxis ? [1,0,0] : [0,0,options.negativeHead ? -1 : 1] }
      : id.startsWith('insert') ? { axis: [0,0,1], head: null } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'headed-thread', stored: true, seat: id => occ.get(id) };
  // Some imports identify the outer host, without identifying its installed threaded insert.
  const connection: Connection = { id: 'mount', kind: 'fastens', status: 'verified', axis: [0,0,1], pattern: '', members: [{occId:'screw',role:'fastener'},{occId:'host',role:'threaded-into'}] };
  const project = { dataset: 'headed-thread', projectId: 'headed-thread', root: '', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] }, connections: [connection], connectionsOf: new Map([['screw',[connection]],['host',[connection]]]), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), normalization: Problem[] = [];
  const raw: Record<string,unknown>[] = [{ id: 'fit', base: options.carry ? {result:'carrier'} : {result:'rest'}, inputs: [{ part:'screw', threadedInto:'insert', how:{kind:options.held?'place':'screw',dir:'+z',distance:20}, ...(options.held?{held:true}:{}), ...changes }] }];
  if (options.carry) raw.unshift({id:'carrier',base:{part:'host'},inputs:[{part:'insert',how:{kind:'place',dir:'+z',distance:20}}]});
  if (options.future) raw.push({id:'later',base:{result:'fit'},inputs:[{part:'insert',how:{kind:'place',dir:'+z',distance:20}}]});
  if (options.carry) raw.push({id:'mount',base:{result:'rest'},inputs:[{result:'fit',how:{kind:'place',dir:'+x',distance:30}}]});
  if (options.held) raw.push({id:'tighten',verb:'retighten',base:{result:options.carry?'mount':'fit'},parts:['screw'],distance:1});
  graph.joins = raw.flatMap(j=>{const n=normalizeJoin(j,normalization);return n?[n]:[];});
  graph.presentation = {steps:Object.fromEntries(raw.map(j=>[String(j['id']),{title:String(j['id'])}]))};
  const model=buildModel(project,graph),sm=model.samples[0];assert.ok(sm);
  const all=[...normalization,...model.problems,...sm.problems]; return {project,graph,model,sm,problems:all.filter(p=>!p.warning),warnings:all.filter(p=>p.warning)};
}
function threadSpec(f: ReturnType<typeof fixture>, join: string) {
  const op=f.sm.operations.get(join)?.find(op=>op.movers.includes('screw'));assert.ok(op);
  const catalog: Catalog = {key:'one',solids:new Map([...f.project.occ].map(([id,o])=>[id,[{hash:id,world:o.world,box:o.box}]])),missing:new Map()};
  return {op,spec:testing.specOf(f.project, catalog,op)};
}
test('a headed screw names its installed thread without changing imported facts',()=>{
  const f=fixture();assert.deepEqual(f.problems,[]);
  const {op,spec}=threadSpec(f,'fit');assert.ok(op.screw);assert.ok(spec.turnsInto.has('insert'));assert.ok(!spec.turnsInto.has('insertOther'));
  assert.deepEqual(f.project.connections[0]?.members,[{occId:'screw',role:'fastener'},{occId:'host',role:'threaded-into'}]);
  assert.deepEqual(compileGraph(f.model).errors,[]);
});
test('a held headed screw keeps its declared thread through final tightening',()=>{
  const f=fixture({}, {held:true});assert.deepEqual(f.problems,[]);
  const held=threadSpec(f,'fit'),tight=threadSpec(f,'tighten');
  assert.equal(held.op.fastenerState,'held');assert.equal(held.op.end.offset[2]-held.op.frame[2],1);
  assert.ok(held.spec.turnsInto.has('insert'));assert.ok(tight.spec.turnsInto.has('insert'));
  assert.deepEqual(compileGraph(f.model).errors,[]);
});
test('a held screw stays one millimetre out while its threaded carrier is transported',()=>{
  const f=fixture({}, {held:true,carry:true});assert.deepEqual(f.problems,[]);
  const held=threadSpec(f,'fit');assert.equal(held.op.end.offset[2]-held.op.frame[2],1);
  const tight=threadSpec(f,'tighten');assert.ok(tight.spec.turnsInto.has('insert'));
  assert.deepEqual(compileGraph(f.model).errors,[]);
});
test('a headed screw can use its known head side without an extra direction',()=>{
  const f=fixture({how:{kind:'screw',distance:20}});assert.deepEqual(f.problems,[]);
  assert.ok(threadSpec(f,'fit').spec.turnsInto.has('insert'));
});
test('the declared thread cannot permit a lateral, opposite-head or different-axis approach',()=>{
  for(const dir of ['+x','-z'])assert.ok(fixture({how:{kind:'place',dir,distance:20},held:true},{held:true}).warnings.some(p=>p.code==='FASTENER_OFF_AXIS'));
  assert.ok(fixture({}, {shift:4}).warnings.some(p=>p.code==='THREAD_NOT_COAXIAL'));
  assert.ok(fixture({how:{kind:'screw',dir:'+x',distance:20}}, {wrongAxis:true}).warnings.some(p=>p.code==='FASTENER_OFF_AXIS'));
});
test('the thread must be installed and unambiguous',()=>{
  assert.ok(fixture({}, {future:true}).warnings.some(p=>p.code==='THREAD_NOT_INSTALLED'));
  assert.ok(fixture({threadedInto:'screw'}).warnings.some(p=>p.code==='THREAD_NOT_INSTALLED'));
  assert.ok(fixture({threadedInto:{name:'insert*'}},{coaxialOther:true}).warnings.some(p=>p.code==='THREAD_AMBIGUOUS'));
});
test('headed and headless declarations stay distinct',()=>{
  assert.ok(fixture({}, {headless:true}).warnings.some(p=>p.code==='THREAD_NO_HEAD'));
  assert.ok(fixture({threadedInto:undefined,threadedOnto:'insert'}).warnings.some(p=>p.code==='THREAD_HAS_HEAD'));
});
test('a claim the geometry does not bear out is left out and the written move still plays',()=>{
  const played=(f:ReturnType<typeof fixture>)=>{const op=f.sm.operations.get('fit')?.[0];return op?[op.start.offset,op.screw]:null;};
  assert.deepEqual(played(fixture({how:{kind:'screw',dir:'+x',distance:20}})),[[20,0,0],true],'a rejected thread keeps the written direction');
  assert.deepEqual(played(fixture({}, {headless:true})),[[0,0,20],true],'a headless part still screws on along the written direction');
  assert.deepEqual(played(fixture({threadedInto:undefined,held:true,how:{kind:'place',dir:'+z',distance:20}},{headless:true})),[[0,0,20],false],'held without a head arrives, not held');
  assert.deepEqual(played(fixture({threadedInto:undefined,how:{kind:'path',via:[[20,0,0],[10,0,0]]}})),[[20,0,0],false],'a path across the axis plays without a screw turn');
});
test('a thread declaration cannot describe a carried or supplied assembly or two mating modes',()=>{
  for(const change of [{part:{name:'screw',supplied:['insertOther']}},{part:undefined,result:'other-unit'},{short:1},{threadedOnto:'insert'}])assert.ok(fixture(change).problems.some(p=>p.code==='BAD_SHAPE'));
});

for (const negativeHead of [false, true]) test(`a declared mating thread preserves dir head on the ${negativeHead ? 'negative' : 'positive'} head side`, () => {
  const f = fixture({how:{kind:'screw',dir:'head',distance:20}}, {negativeHead});
  assert.deepEqual(f.problems, []);
  const explicit = fixture({how:{kind:'screw',dir:negativeHead?'-z':'+z',distance:20}}, {negativeHead});
  assert.deepEqual(explicit.problems, []);
  const own = threadSpec(f, 'fit'), control = threadSpec(explicit, 'fit');
  assert.deepEqual(own.op.phases, control.op.phases);
  assert.ok(own.op.phases.some(phase => (phase.from.offset[2] - phase.to.offset[2]) * (negativeHead ? -1 : 1) > 0));
  assert.ok(own.spec.turnsInto.has('insert'));
  assert.ok(!own.spec.turnsInto.has('insertOther'));
  assert.deepEqual(compileGraph(f.model).errors, []);
});
