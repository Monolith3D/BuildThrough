import { displacedOf, presentOf } from '../../server/joins/operations.ts';
import assert from 'node:assert/strict';import{test}from'node:test';import{emptyGraph,normalizeJoin}from'../../server/joins/model.ts';import type{Graph,Problem}from'../../server/joins/model.ts';import{must,numAt}from'../../server/checked.ts';import type{Occurrence,Project,Sample}from'../../server/joins/project.ts';import type{Vec3}from'../../server/joins/vec.ts';import{buildModel}from'../../server/joins/resolve.ts';import{testing}from'../../server/joins/geometry.ts';const root=process.cwd();type Json=Record<string,unknown>;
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
function boxProbe(project: Project) {
  type B = { min: Vec3; max: Vec3 };
  const placed = (id: string, pose?: { offset: Vec3 }): B | null => {
    const b = project.occ.get(id)?.box;
    return b ? { min: b.min.map((v, i) => v + numAt(pose?.offset ?? [0, 0, 0], i)) as Vec3, max: b.max.map((v, i) => v + numAt(pose?.offset ?? [0, 0, 0], i)) as Vec3 } : null;
  };
  const lap = (a: B, b: B, i: number): number => Math.min(numAt(a.max, i), numAt(b.max, i)) - Math.max(numAt(a.min, i), numAt(b.min, i));
  const each = <T>(poses: Map<string, { offset: Vec3 }>, pairs: [string, string][], f: (a: B, b: B) => T) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, f(must(placed(m, poses.get(m)), m), must(placed(c, poses.get(c)), c))]));
  return {
    measure: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.hypot(...[0, 1, 2].map(i => Math.max(0, -lap(a, b, i))))),
    depth: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.max(0, Math.min(lap(a, b, 0), lap(a, b, 1), lap(a, b, 2)))),
    common: async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => {
      const l = [0, 1, 2].map(i => Math.max(0, lap(a, b, i)));
      const v = (x: B) => [0, 1, 2].reduce((s, i) => s * (numAt(x.max, i) - numAt(x.min, i)), 1);
      return { volume: numAt(l, 0) * numAt(l, 1) * numAt(l, 2), small: Math.min(v(a), v(b)) };
    }),
  };
}


async function read(paths:number[][][],crossing=false,gap=5,obstacle=false){
 const parts:Part[]=[{id:'receiver',name:'receiver',at:obstacle?[0,0,15]:[50,0,0],size:[2,2,2]},{id:'first',name:'cube',at:[0,0,0],size:[2,2,2]},{id:'second',name:'block',at:[0,0,crossing?0:gap],size:[2,2,2]}];
 const project=design(parts,[{params:{build:'one'},parts:parts.map(p=>p.id)}]);
 const graph=graphOf([{id:'pair',base:{part:{occ:['receiver']}},inputs:['first','second'].map((id,i)=>({part:{occ:[id]},how:{kind:'path',via:paths[i]}}))}],{pair:{title:'Fit the parts',teaching:{batches:[[0],[1]],concurrent:[[0,1]]}}});
 const model=buildModel(project,graph),sm=must(model.samples[0],'sample');assert.deepEqual([...model.problems,...sm.problems].filter(p=>!p.warning),[]);
 const pieces=must(sm.operations.get('pair'),'ops').flatMap(op=>testing.piecesOf(op)),relative=pieces.filter(p=>presentOf(p.op).length&&presentOf(p.op).every(q=>q==='first'||q==='second'));
 const answers=await Promise.all(pieces.map(piece=>testing.sweepWith({movers:piece.movers,present:presentOf(piece.op),displaced:new Map(displacedOf(piece.op)),phases:piece.phases,hinge:null,box:(id:string)=>project.occ.get(id)?.box,turnsInto:new Set<string>(),deflects:()=>false},boxProbe(project) as never)));
 return{answers,relative};
}
test('complete concurrent feeder paths retain their true relative gap through every leg',async()=>{const result=await read([[[0,0,20],[0,0,10]],[[0,0,20],[0,0,10]]]);assert.ok(result.answers.every(a=>a.status==='clear'),JSON.stringify(result.answers.map(a=>a.status)));});
test('a real crossing during multi-leg concurrent travel remains a collision',async()=>{const result=await read([[[10,0,0],[-10,0,0]],[[0,10,0],[0,-10,0]]],true);assert.ok(result.answers.some(a=>a.status==='collision'));});

test('a completed peer is held at its real finish while a longer train continues',async()=>{const result=await read([[[0,0,10]],[[0,0,20],[0,0,10]]]);assert.ok(result.answers.every(a=>a.status==='clear'),JSON.stringify(result.answers.map(a=>a.status)));});
test('an earlier peer never remains frozen inside the later identical train',async()=>{const result=await read([[[0,0,20],[0,0,10]],[[0,0,20],[0,0,10]]],false,-5);assert.ok(result.answers.every(a=>a.status==='clear'),JSON.stringify(result.answers.map(a=>a.status)));});

test('a later leg is still checked against a peer that already finished',async()=>{const result=await read([[[0,0,20],[0,0,10]],[[20,0,0]]]);assert.ok(result.answers.some(a=>a.status==='collision'));});
test('stationary receivers remain in every complete concurrent path check',async()=>{const result=await read([[[0,0,20],[0,0,10]],[[0,0,20],[0,0,10]]],false,5,true);assert.ok(result.answers.some(a=>a.status==='collision'));});
