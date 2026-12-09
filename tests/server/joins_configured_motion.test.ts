import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { gateContext, checkOffsets } from '../../server/joins/gate.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

function fixture(when: Record<string, string[]> = { addon: ['on'] }, returns = true) {
  const parts: { id: string; name: string; at: Vec3; size: Vec3 }[] = [
    { id: 'frame', name: 'Frame', at: [0, 100, 0], size: [100, 10, 10] },
    { id: 'plate', name: 'Plate', at: [0, 0, 0], size: [20, 20, 2] },
    { id: 'nut', name: 'Nut', at: [0, 0, 6], size: [4, 4, 2] },
  ];
  const occ = new Map<string, Occurrence>(parts.map((p): [string, Occurrence] => {
    const half = p.size.map(x => x / 2) as Vec3;
    const box = { min: p.at.map((x, i) => x - (half[i] ?? 0)) as Vec3, max: p.at.map((x, i) => x + (half[i] ?? 0)) as Vec3 };
    return [p.id, { key: 'occ|' + p.id, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [],
      world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box, local: { min: half.map(x => -x) as Vec3, max: half }, center: p.at, fastener: null, deflection: null }];
  }));
  const samples: Sample[] = ['on', 'off'].map(addon => {
    const ids = new Set(occ.keys());
    return { key: addon, params: { addon }, family: addon, label: addon, code: addon, evaluation: 'addon=' + addon, occIds: ids, seatsHash: addon, stored: true, seat: id => ids.has(id) ? occ.get(id) : undefined };
  });
  const project = { dataset: 'optional-inventory', projectId: 'optional-inventory', root: process.cwd(), occ, samples, checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(),
    space: { axes: [{ id: 'addon', values: ['on', 'off'] }], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = [
    { id: 'unit', chapter: 'Prepare', base: { part: { name: 'Plate' } }, inputs: [{ part: { name: 'Nut' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'move', verb: 'actuate', chapter: 'Prepare', base: { result: 'unit' }, motion: { kind: 'translate', dir: '+y', distance: 10, when }, returns },
    { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'move', how: { kind: 'place', dir: '+y', distance: 30 } }] },
  ].map(raw => { const join = normalizeJoin(raw, problems); assert.ok(join); return join; });
  graph.presentation = { steps: { unit: { title: 'Fit the nut' }, move: { title: 'Check the movement' }, fit: { title: 'Install the plate unit' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  return { model, graph };
}

test('a false mechanism condition passes the whole result to later assembly', () => {
  const { graph, model } = fixture();
  assert.deepEqual(model.samples.flatMap(s => s.problems).filter(p => !p.warning), []);
  for (const sm of model.samples) {
    assert.equal(sm.nodes.get('move')?.instances.length, 1);
    assert.deepEqual([...sm.nodes.get('move')?.instances[0]?.partsAfter ?? []].sort(), ['nut', 'plate']);
    assert.equal(sm.states.get('js_move')?.active ?? false, sm.sample.key === 'on');
    assert.equal(sm.states.get('js_fit')?.active, true);
    assert.equal(sm.operations.get('move')?.length === 0, sm.sample.key === 'off');
  }
  assert.deepEqual(checkInvariants(model, graph).violations.filter(v => v.code === 'STEP_MISSING'), []);
});

test('conditions use the existing wildcard and per-axis matching rule', () => {
  const { model } = fixture({ addon: ['o*'] });
  assert.ok(model.samples.every(sm => (sm.operations.get('move')?.length ?? 0) > 0));
});

test('a misspelled condition axis cannot silently suppress mechanism work', () => {
  const { model } = fixture({ unknown: ['on'] });
  assert.ok(model.samples.flatMap(s => s.problems).some(p => p.code === 'UNKNOWN_CONDITION_AXIS'));
});

test('the native timeline admits shared movers only in the motion condition', async () => {
  const { model } = fixture();
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  globalThis.location = { search: '', pathname: '/builder.html' } as Location;
  const { setModel } = await import('../../core/state-model.js');
  const { setMatrix } = await import('../../core/state-matrix.js');
  const { partialBuild } = await import('../../core/state-doubles.support.ts');
  const { partsFromMotionTargets } = await import('../../core/instance.js');
  const { hydrateTimelineRuntime, timelineStepMovingTargets } = await import('../../core/stage-timeline.js');
  const seq = compiled.doc['seq'] as Parameters<typeof hydrateTimelineRuntime>[0];
  hydrateTimelineRuntime(seq);
  setMatrix('MAT', { axes: [{ id: 'addon', values: [{ code: 'on' }, { code: 'off' }] }], rows: [], sections: [] } as unknown as Parameters<typeof setMatrix<'MAT'>>[1]);
  setModel('registry', new Map(['plate', 'nut', 'frame'].map(id => ['occ|' + id, {}])) as Parameters<typeof setModel<'registry'>>[1]);
  setModel('VIEW_BUILD', null);
  try {
    for (const addon of ['on', 'off']) {
      setModel('BUILD', partialBuild({ config: { addon } }));
      const index = seq.steps.findIndex(step => step.key === 'js_move');
      assert.ok(index >= 0);
      assert.equal(partsFromMotionTargets(timelineStepMovingTargets(seq, index)).length > 0, addon === 'on');
    }
  } finally { setModel('BUILD', null); }
});

test('persistent conditional movement retains each build’s own finish pose', async () => {
  const { model } = fixture({ addon: ['on'] }, false);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const { setModel } = await import('../../core/state-model.js');
  const { setMatrix } = await import('../../core/state-matrix.js');
  const { partialBuild } = await import('../../core/state-doubles.support.ts');
  const { effPose } = await import('../../core/instance.js');
  const { hydrateTimelineRuntime, timelineRecord } = await import('../../core/stage-timeline.js');
  const seq = compiled.doc['seq'] as Parameters<typeof hydrateTimelineRuntime>[0];
  hydrateTimelineRuntime(seq);
  setMatrix('MAT', { axes: [{ id: 'addon', values: [{ code: 'on' }, { code: 'off' }] }], rows: [], sections: [] } as unknown as Parameters<typeof setMatrix<'MAT'>>[1]);
  setModel('VIEW_BUILD', null);
  try {
    for (const sm of model.samples) {
      setModel('BUILD', partialBuild({ config: { addon: sm.sample.key } }));
      const record = timelineRecord(seq, seq.steps.findIndex(step => step.key === 'js_move'));
      assert.ok(record);
      assert.deepEqual(effPose(record.finish, 'occ|plate'), sm.posesAfter.get('move')?.get('plate') ?? [0, 0, 0]);
    }
  } finally { setModel('BUILD', null); }
});

test('the offset checker reads each configured pose instead of the unscoped fallback', () => {
  const { graph, model } = fixture({ addon: ['on'] }, false);
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(checkOffsets(gateContext(compiled.doc, graph, { model })), []);
});

test('a damaged scoped pose still refuses only the affected build', () => {
  const { graph, model } = fixture({ addon: ['on'] }, false);
  const compiled = compileGraph(model);
  const seq = compiled.doc['seq'] as import('../../core/stage-timeline.js').TimelineSequence;
  const stage = seq.stageTimelines?.[seq.stageOrder?.[0] ?? ''];
  assert.ok(stage);
  const target = Object.keys(stage.initial.pose).find(key => key === 'occ|plate#build:on');
  assert.ok(target);
  const original = stage.initial.pose[target];
  assert.ok(original);
  stage.initial.pose[target] = [(original[0] ?? 0) + 5, original[1] ?? 0, original[2] ?? 0];
  const failures = checkOffsets(gateContext(compiled.doc, graph, { model }));
  assert.ok(failures.some(f => f.sample === 'on' || f.part === target));
  assert.ok(!failures.some(f => f.sample === 'off'));
});
