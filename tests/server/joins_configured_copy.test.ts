import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertAuthoredCopy, copyContext, validateCopy } from '../../server/joins/copy.ts';
import { guideOf } from '../../core/guide.support.ts';
import { emptyGraph, normalizeJoin, Refused } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { stepPlanOf, stepStates } from '../../server/joins/guide.ts';
import type { Graph } from '../../server/joins/model.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Box } from '../../server/joins/vec.ts';

function fixture(together = false, hardwareSuffix?: string) {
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
  if (hardwareSuffix) {
    for (const id of ['slider', 'block']) {
      const part = occ.get(id)
      assert.ok(part)
      part.name += '__' + hardwareSuffix
      part.fastener = { axis: [0, 0, 1], head: [0, 0, 1] }
    }
  }
  const samples: Sample[] = ['narrow', 'wide'].map(kind => {
    const ids = new Set(['support', 'keeper', ...(together ? ['slider', 'block'] : [kind === 'narrow' ? 'slider' : 'block'])]);
    return { key: kind, params: { kind }, family: kind, label: kind, code: kind, evaluation: 'kind=' + kind,
      occIds: ids, seatsHash: 'configured-copy-' + kind, seat: id => ids.has(id) ? occ.get(id) : undefined };
  });
  const project = { dataset: 'configured-copy', root: process.cwd(), occ, samples,
    checkSamples: new Map(samples.map(s => [s.key, s])), space: { axes: [{ id: 'kind', values: ['narrow', 'wide'] }], dimensions: [] },
    connections: [], connectionsOf: new Map(), factsHash: 'made', contentHash: 'made', background: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'first', base: { result: 'rest' }, inputs: [{ part: { occ: ['slider'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' },
    { id: 'second', base: { result: 'first' }, inputs: [{ part: { occ: ['block'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' },
  ].map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { first: { title: 'Fit the carriage' }, second: { title: 'Fit the carriage' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph), compiled = compileGraph(model);
  assert.deepEqual([...model.problems, ...model.samples.flatMap(s => s.problems)].filter(p => !p.warning), []);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.untitled, []);
  return { project, graph, model };
}

/** How many steps repeat the title of the step before them in a configuration that plays both. */
function repeats(project: Project, graph: Graph): number {
  const model = buildModel(project, graph), { guide, builds, errors, untitled } = compileGraph(model);
  assert.deepEqual([...errors, ...untitled], []);
  return validateCopy(guide, copyContext(project, model), builds).filter(p => p.rule === 'REPEATED_TITLE').length;
}

test('operations no configuration plays together may have the same title, operations played together may not', () => {
  const apart = fixture(), together = fixture(true), write = ({ project, graph, model }: ReturnType<typeof fixture>) => () => { assertAuthoredCopy({ op: 'set-text', id: 'second', title: 'Fit the carriage' }, project, graph, model); };
  assert.equal(repeats(apart.project, apart.graph), 0);
  assert.doesNotThrow(write(apart));
  assert.equal(repeats(together.project, together.graph), 1);
  assert.throws(write(together), Refused);
});

test('the heads of one join are held to the same rule', () => {
  const twoHeads = ({ graph }: ReturnType<typeof fixture>): Graph => {
    const [first, second] = graph.joins, problems: Problem[] = [];
    const seed = normalizeJoin({ id: 'seed', base: { result: 'rest' }, inputs: [{ part: { occ: ['keeper'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], name: 'Guide unit', chapter: 'Carriage work' }, problems);
    assert.ok(first && second && seed);
    assert.deepEqual(problems, []);
    return { ...graph, joins: [seed, { ...first, base: { result: 'seed' }, inputs: [...(first.inputs ?? []), ...(second.inputs ?? [])] }],
      presentation: { steps: { seed: { title: 'Fit the keeper' }, first: { title: 'Fit the carriage', heads: ['Fit the carriage'], teaching: { batches: [[0], [1]] } } } } };
  };
  const apart = fixture(), together = fixture(true);
  assert.equal(repeats(apart.project, twoHeads(apart)), 0);
  assert.equal(repeats(together.project, twoHeads(together)), 1);
});

test('a step a configuration skips cannot hide a repeated title, a real continuation is none', () => {
  const guide = (follows?: true) => guideOf([['start', 'Fit the corner'], ['other', 'Check the spacing'], ['finish', 'Fit the corner']].map(([id = '', title = '']) => ({ id, title, stage: 'Corner work', shows: [id], ...(follows && id === 'finish' ? { follows } : {}) })));
  const rules = (follows?: true) => validateCopy(guide(follows), {}, [{ pages: [0, 2] }]).map(p => p.rule);
  assert.deepEqual([rules(), rules(true)], [['REPEATED_TITLE'], []]);
});

test('a copies step with no source or represented copy is absent in that configuration', () => {
  const graph=emptyGraph('example');
  graph.joins=[{id:'fit',verb:'join',name:'Assembly',chapter:'Build',base:{result:'rest'},inputs:[{part:{occ:['optional']},how:{kind:'place',dir:'+z',distance:5}}]}];
  const instance={id:'fit#0',startParts:['base'],baseParts:['base'],partsAfter:['base'],arrivals:[]};
  const sm={sample:{occIds:new Set(['base'])},nodes:new Map([['fit',{exists:true,join:graph.joins[0],instances:[instance]}]]),
    copies:{classes:new Map([['fit',[['fit#0']]]]),windows:new Map(),instances:new Map()},frames:new Map(),present:new Map()};
  const steps=[{key:'js_fit',join:'fit',kind:'taught',cls:0,stage:'Build'},
    {key:'js_fit_copies',join:'fit',kind:'copies',cls:0,stage:'Build'}];
  const states=stepStates(stepPlanOf(graph,['fit'],steps as never),sm as never);
  assert.equal(states.get('js_fit')?.active,false);
  assert.equal(states.get('js_fit_copies')?.represented?.length,0);
  assert.equal(states.get('js_fit_copies')?.active,false);
});

test('renaming hardware in CAD leaves the compiled guide and findings alone', () => {
  const compile = (suffix: string) => {
    const { project, graph } = fixture(true, suffix)
    const model = buildModel(project, graph), { guide, builds, errors } = compileGraph(model)
    const findings = validateCopy(guide, copyContext(project, model), builds)
    assert.deepEqual(errors, [])
    assert.ok(!findings.some(p => p.rule === 'REPEATED_TITLE'))
    return { guide, findings, problems: model.samples.map(s => s.problems) }
  }
  assert.deepEqual(compile('M3 SHCS'), compile('Plain'))
})

test('a hinge keeps its label with a pin cut from stock and a second occurrence of measured hardware', async () => {
  const { design, box, projectFile } = await import('./joins_boxes.support.ts')
  const project = design([box('hinge', 'Hinge'), box('pin', 'Sleeve'), box('other', 'Item'), { ...box('measured', 'Item'), axis: [0, 0, 1] }])
  const guide = guideOf([{ id: 'one', title: 'Hang the door', stage: 'Door', shows: ['occ|hinge', 'occ|pin', 'occ|other'],
    moves: [{ of: 1, start: 0, ms: 500, name: 'Hinge', cart: 'unit' }] }])
  const mismatches = () => validateCopy(guide, copyContext(project)).filter(p => p.rule === 'UNIT_LABEL')
  assert.equal(mismatches().length, 1)
  projectFile('bom_rules.json', { aliases: { Sleeve: 'Cut' }, sized: { lengths: { Cut: { mm: 24, supply: 'Tube' } } } })
  assert.deepEqual(mismatches(), [])
})
