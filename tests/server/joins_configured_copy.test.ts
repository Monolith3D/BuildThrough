import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertAuthoredCopy, copyContext, validateCopy } from '../../server/joins/copy.ts';
import type { CopyContext } from '../../server/joins/copy.ts';
import { checkCopy, gateContext } from '../../server/joins/gate.ts';
import { emptyGraph, normalizeJoin, Refused } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { stepStates } from '../../server/joins/guide.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Box } from '../../server/joins/vec.ts';

function fixture(together = false) {
  const boxes: Record<string, Box> = {
    support: { min: [-10, -10, -2], max: [10, 10, 0] },
    keeper: { min: [-1, -1, 0], max: [1, 1, 1] },
    slider: { min: [-6, -1, 0], max: [-4, 1, 2] },
    block: { min: [4, -1, 0], max: [6, 1, 2] },
  };
  const names: Record<string, string> = { support: 'Support', keeper: 'Keeper', slider: 'Slider carriage', block: 'Block carriage' };
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: 'occ|' + id, occId: id, geomId: id, name: names[id] ?? id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: [(box.min[0] + box.max[0]) / 2, 0, (box.min[2] + box.max[2]) / 2], fastener: null, deflection: null,
  }]));
  const samples: Sample[] = ['narrow', 'wide'].map(kind => {
    const ids = new Set(['support', 'keeper', ...(together ? ['slider', 'block'] : [kind === 'narrow' ? 'slider' : 'block'])]);
    return { key: kind, params: { kind }, family: kind, label: kind, code: kind, evaluation: 'kind=' + kind,
      occIds: ids, seatsHash: 'configured-copy-' + kind, stored: true, seat: id => ids.has(id) ? occ.get(id) : undefined };
  });
  const project = { dataset: 'configured-copy', projectId: 'configured-copy', root: process.cwd(), occ, samples,
    checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(), space: { axes: [{ id: 'kind', values: ['narrow', 'wide'] }], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'made', contentHash: 'made', deflectionFile: '', omitted: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'first', base: { result: 'rest' }, inputs: [{ part: { occ: ['slider'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' },
    { id: 'second', base: { result: 'first' }, inputs: [{ part: { occ: ['block'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' },
  ].map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { first: { title: 'Fit the carriage' }, second: { title: 'Fit the carriage' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph), compiled = compileGraph(model, { beatMs: 400 });
  assert.deepEqual([...model.problems, ...model.samples.flatMap(s => s.problems)].filter(p => !p.warning), []);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  return { project, graph, model, compiled };
}

test('exclusive configured operations can retain the same action title', () => {
  const { project, model, compiled } = fixture();
  assert.deepEqual(validateCopy(compiled.doc, copyContext(project, model, compiled)).filter(p => p.rule === 'REPEATED_TITLE'), []);
});

test('the compiled gate uses the same configured copy policy', () => {
  const { graph, model, compiled } = fixture();
  assert.deepEqual(checkCopy(gateContext(compiled.doc, graph, { model, compiledCopy: compiled })).filter(p => p.code === 'REPEATED_TITLE'), []);
});

test('a title-only write is allowed when its neighbouring operation is exclusive', () => {
  const { project, graph, model } = fixture();
  assert.doesNotThrow(() => assertAuthoredCopy({ op: 'set-text', id: 'second', title: 'Fit the carriage' }, project, graph, model));
});

test('operations admitted together still require distinct titles', () => {
  const { project, graph, model, compiled } = fixture(true);
  assert.ok(validateCopy(compiled.doc, copyContext(project, model, compiled)).some(p => p.rule === 'REPEATED_TITLE'));
  assert.ok(checkCopy(gateContext(compiled.doc, graph, { model, compiledCopy: compiled })).some(p => p.code === 'REPEATED_TITLE'));
  assert.throws(() => assertAuthoredCopy({ op: 'set-text', id: 'second', title: 'Fit the carriage' }, project, graph, model), Refused);
});

function document(continues = false) {
  return { dataset: 'example', seq: { groups: [], stageOrder: ['bench'],
    steps: [{ key: 'start', title: 'Fit the corner', stageId: 'bench' }, { key: 'other', title: 'Check the spacing', stageId: 'bench' }, { key: 'finish', title: 'Fit the corner', stageId: 'bench', continues }],
    stageTimelines: { bench: { label: 'Corner work', segments: ['start', 'other', 'finish'].map(stepKey => ({ kind: 'step', stepKey, tracks: [] })) } } } };
}

test('an inactive middle operation cannot conceal a real adjacent repeated title', () => {
  const context = { playbackSamples: [{ sample: 'one', steps: ['start', 'finish'] }], playbackSteps: ['start', 'other', 'finish'] } as CopyContext;
  assert.equal(validateCopy(document(), context).filter(p => p.rule === 'REPEATED_TITLE').length, 1);
});

test('a real continuation stays allowed after inactive work is removed', () => {
  const context = { playbackSamples: [{ sample: 'one', steps: ['start', 'finish'] }], playbackSteps: ['start', 'other', 'finish'] } as CopyContext;
  assert.deepEqual(validateCopy(document(true), context), []);
});

test('later emitted heads still participate in the repeated-title check', () => {
  const { project, graph } = fixture(true);
  const [first, second] = graph.joins;
  assert.ok(first && second);
  const next = { ...graph, joins: [{ ...first, inputs: [...(first.inputs ?? []), ...(second.inputs ?? [])] }],
    presentation: { steps: { first: { title: 'Fit the carriage', heads: ['Fit the carriage'], teaching: { batches: [[0], [1]] } } } } };
  const model = buildModel(project, next), compiled = compileGraph(model, { beatMs: 400 });
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  assert.ok(compiled.steps.some(step => step.key.endsWith('_b2')));
  assert.ok(validateCopy(compiled.doc, copyContext(project, model, compiled)).some(p => p.rule === 'REPEATED_TITLE'));
  assert.ok(checkCopy(gateContext(compiled.doc, next, { model, compiledCopy: compiled })).some(p => p.code === 'REPEATED_TITLE'));
});

test('unrecognised instruction rows retain conservative duplicate checking', () => {
  const doc = document();
  doc.seq.steps[1] = { key: 'other', title: 'Fit the corner', stageId: 'bench' };
  doc.seq.steps[2] = { key: 'finish', title: 'Check the spacing', stageId: 'bench', continues: false };
  const context = { playbackSamples: [{ sample: 'one', steps: ['start'] }], playbackSteps: ['start'] } as CopyContext;
  assert.ok(validateCopy(doc, context).some(p => p.rule === 'REPEATED_TITLE'));
});

test('exclusive heads within one join can retain their existing title', () => {
  const { project, graph } = fixture();
  const [first, second] = graph.joins;
  assert.ok(first && second);
  const problems: Problem[] = [];
  const seed = normalizeJoin({ id: 'seed', base: { result: 'rest' }, inputs: [{ part: { occ: ['keeper'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' }, problems);
  assert.ok(seed);
  assert.deepEqual(problems, []);
  const next = { ...graph, joins: [seed, { ...first, base: { result: 'seed' }, inputs: [...(first.inputs ?? []), ...(second.inputs ?? [])] }],
    presentation: { steps: { seed: { title: 'Fit the keeper' }, first: { title: 'Fit the carriage', heads: ['Fit the carriage'], teaching: { batches: [[0], [1]] } } } } };
  const model = buildModel(project, next), compiled = compileGraph(model, { beatMs: 400 });
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  assert.deepEqual(validateCopy(compiled.doc, copyContext(project, model, compiled)).filter(p => p.rule === 'REPEATED_TITLE'), []);
  assert.deepEqual(checkCopy(gateContext(compiled.doc, next, { model, compiledCopy: compiled })).filter(p => p.code === 'REPEATED_TITLE'), []);
});

test('a copies step with no source or represented copy is absent in that configuration', () => {
  const graph=emptyGraph('example');
  graph.joins=[{id:'fit',verb:'join',name:'Assembly',chapter:'Build',base:{result:'rest'},inputs:[{part:{occ:['optional']},how:{kind:'place',dir:'+z',distance:5}}]}];
  const instance={id:'fit#0',startParts:['base'],baseParts:['base'],partsAfter:['base'],arrivals:[]};
  const sm={sample:{occIds:new Set(['base'])},nodes:new Map([['fit',{exists:true,join:graph.joins[0],instances:[instance]}]]),
    copies:{classes:new Map([['fit',[['fit#0']]]]),windows:new Map(),instances:new Map()},frames:new Map(),present:new Map()};
  const steps=[{key:'js_fit',join:'fit',kind:'taught',cls:0,stage:'Build'},
    {key:'js_fit_copies',join:'fit',kind:'copies',cls:0,stage:'Build'}];
  const states=stepStates({graph,walk:['fit']},sm as never,steps as never);
  assert.equal(states.get('js_fit')?.active,false);
  assert.equal(states.get('js_fit_copies')?.represented?.length,0);
  assert.equal(states.get('js_fit_copies')?.active,false);
});
