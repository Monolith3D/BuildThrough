import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { guideSteps } from '../../server/joins/guide.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

interface Part { id: string; name: string; at: Vec3; size: Vec3 }

function fixture(withReady=false) {
  const parts: Part[] = [
    { id: 'frame', name: 'Frame', at: [50, 100, 0], size: [200, 10, 10] },
    ...[0, 1].flatMap((i): Part[] => [
      { id: 'plate' + i, name: 'Plate', at: [i * 100, 0, 0], size: [20, 20, 2] },
      { id: 'block' + i, name: 'Block', at: [i * 100, 0, 3], size: [10, 10, 4] },
      { id: 'insert' + i, name: 'Insert', at: [i * 100, 0, 6], size: [4, 4, 2] },
      ...(withReady?[{id:'cap'+i,name:'Cap',at:[i*100,0,9] as Vec3,size:[6,6,2] as Vec3}]:[]),
    ]),
  ];
  const occ = new Map<string, Occurrence>(parts.map((p): [string, Occurrence] => {
    const half = p.size.map(x => x / 2);
    const box = { min: p.at.map((x, i) => x - (half[i] ?? 0)) as Vec3, max: p.at.map((x, i) => x + (half[i] ?? 0)) as Vec3 };
    return [p.id, { key: 'occ|' + p.id, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [],
      world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box, local: { min: half.map(x => -x) as Vec3, max: half as Vec3 }, center: p.at, fastener: null, deflection: null }];
  }));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'nested-completion', projectId: 'nested-completion', root: process.cwd(), occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'inner', chapter: 'Prepare', base: { part: { name: 'Block' } }, inputs: [{ part: { name: 'Insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'outer', chapter: 'Prepare', base: { part: { name: 'Plate' } }, inputs: [{ result: 'inner', how: { kind: 'place', dir: '+z', distance: 20 } }] },
    ...(withReady?[{id:'ready',chapter:'Prepare',base:{result:'outer'},inputs:[{part:{name:'Cap'},how:{kind:'place',dir:'+z',distance:10}}]}]:[]),
    { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: withReady?'ready':'outer', how: { kind: 'place', dir: '+y', distance: 30 } }] },
  ].map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { inner: { title: 'Fit the insert' }, outer: { title: 'Fit the block', copies: 'Build the other plate unit' }, fit: { title: 'Install the plate units' },...(withReady?{ready:{title:'Fit the caps',copies:'Build the other capped unit'}}:{}) } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph), sm = model.samples[0];
  assert.ok(sm);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(sm.problems.filter(p => !p.warning), []);
  return { graph, model, sm };
}

test('a completed outer copy also shows its nested copied unit complete', () => {
  const { graph, model, sm } = fixture();
  assert.equal(model.steps.some(s => s.join === 'inner' && s.kind === 'copies'), false);
  assert.ok(model.steps.some(s => s.join === 'outer' && s.kind === 'copies'));
  assert.ok(sm.copies.instances.has('inner|inner#1'));
  const missing = checkInvariants(model, graph).violations.filter(v => v.code === 'STEP_MISSING' && v.join === 'inner');
  assert.deepEqual(missing, []);
});

test('an absent outer completion cannot finish the nested copy', () => {
  const { graph, model, sm } = fixture();
  const step = model.steps.find(s => s.join === 'outer' && s.kind === 'copies');
  assert.ok(step);
  const state = sm.states.get(step.key);
  assert.ok(state);
  state.finished = [];
  assert.ok(checkInvariants(model, graph).violations.some(v => v.code === 'STEP_MISSING' && v.join === 'inner'));
});

test('a partial outer completion cannot finish all parts of the nested copy', () => {
  const { graph, model, sm } = fixture();
  const step = model.steps.find(s => s.join === 'outer' && s.kind === 'copies');
  assert.ok(step);
  const state = sm.states.get(step.key);
  assert.ok(state);
  const finished = state.finished;
  assert.ok(finished?.some(i => i.partsAfter.includes('insert1')));
  state.finished = finished.map(i => ({ ...i, partsAfter: i.partsAfter.filter(p => p !== 'insert1') }));
  assert.ok(checkInvariants(model, graph).violations.some(v => v.code === 'STEP_MISSING' && v.join === 'inner'));
});

test('completion in another stage cannot replace the nested unit completion', () => {
  const { graph, model } = fixture();
  const step = model.steps.find(s => s.join === 'outer' && s.kind === 'copies');
  assert.ok(step);
  step.stage = 'another-stage';
  assert.ok(checkInvariants(model, graph).violations.some(v => v.code === 'STEP_MISSING' && v.join === 'inner'));
});

function deferredFixture() {
  const f=fixture(true);
  assert.equal(f.sm.copies.instances.delete('outer|outer#1'),true);
  assert.ok(f.sm.copies.instances.has('ready|outer#1'));
  return f;
}
test('a nested copy waits for a complete outer continuation even without an intermediate copy witness',()=>{
  const {model}=deferredFixture(),steps=guideSteps(model,model.samples);
  assert.equal(steps.some(s=>s.join==='inner'&&s.kind==='copies'),false);
  assert.ok(steps.some(s=>s.join==='ready'&&s.kind==='copies'));
});
test('transitive copy deferral still requires every permanent member in the same chapter',()=>{
  for(const cause of ['missing-member','other-chapter','no-completion']) {
    const {model,sm}=deferredFixture();
    if(cause==='other-chapter')model.chapterOf.set('ready','another-stage');
    if(cause==='no-completion')sm.copies.instances.delete('ready|outer#1');
    if(cause==='missing-member')for(const inst of sm.nodes.get('ready')?.instances??[])inst.partsAfter=inst.partsAfter.filter(p=>p!=='insert1');
    const steps=guideSteps(model,model.samples);
    assert.ok(steps.some(s=>s.join==='inner'&&s.kind==='copies'),cause);
  }
});
