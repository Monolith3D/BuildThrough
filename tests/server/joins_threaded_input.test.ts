import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Project, Occurrence, Sample } from '../../server/joins/project.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box } from '../../server/joins/vec.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { compileGraph } from '../../server/joins/compile.ts';

function fixture(changes: Record<string, unknown> = {}, shift = 0, coaxialOther = false, fact: Occurrence['fastener'] = null, futureMate = false) {
  const bodies: Record<string, Box> = {
    shaft: { min: [-4, -4, 0], max: [4, 4, 200] },
    nut: { min: [-12 + shift, -6, 100], max: [12 + shift, 6, 112] },
    other: { min: [coaxialOther ? -4 : 46, -4, 0], max: [coaxialOther ? 4 : 54, 4, 200] },
  };
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: id === 'nut' ? fact : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'threaded-fixture', projectId: 'threaded-fixture', root: '', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  const join = normalizeJoin({ id: 'fit', verb: 'join', base: { result: 'rest' }, inputs: [{ part: 'nut', threadedOnto: 'shaft', how: { kind: 'screw', dir: '+z', distance: 120 }, ...changes }] }, problems);
  if (join) graph.joins = [join];
  if (futureMate) {
    const later = normalizeJoin({ id: 'later', base: { result: 'fit' }, inputs: [{ part: 'shaft', how: { kind: 'place', dir: '+z', distance: 220 } }] }, problems);
    if (later) graph.joins.push(later);
  }
  graph.presentation = { steps: { fit: { title: 'Thread the nut onto the shaft' } } };
  const model = buildModel(project, graph), sm = model.samples[0];
  assert.ok(sm);
  const all = [...problems, ...model.problems, ...sm.problems]; return { project, graph, model, sm, problems: all.filter(p => !p.warning), warnings: all.filter(p => p.warning) };
}

test('an explicitly mated headless threaded part resolves, compiles with spin, and checks only its named thread', () => {
  const f = fixture();
  assert.deepEqual(f.problems, []);
  const op = f.sm.operations.get('fit')?.[0];
  assert.ok(op?.screw);
  const catalog: Catalog = { key: 'one', solids: new Map([...f.project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  const spec = testing.specOf(f.project, catalog, op);
  assert.deepEqual([...spec.turnsInto], ['shaft']);
  const compiled = compileGraph(f.model, { beatMs: 500 });
  assert.deepEqual(compiled.errors, []);
  assert.match(JSON.stringify(compiled.doc), /"screwIn":true/);
});

test('an explicit thread does not permit lateral or off-axis screw entry', () => {
  const off = fixture({}, 3);
  assert.ok(off.warnings.some(p => p.code === 'THREAD_NOT_COAXIAL') && !off.problems.length);
  assert.ok(off.sm.operations.get('fit')?.some(op => op.movers.includes('nut')), 'a thread that does not hold is left out and the nut still arrives');
  assert.ok(fixture({ how: { kind: 'screw', dir: '+x', distance: 120 } }).warnings.some(p => p.code === 'FASTENER_OFF_AXIS'));
});

test('an explicit mating thread must be a single already installed part', () => {
  assert.ok(fixture({ threadedOnto: 'other' }).warnings.some(p => p.code === 'THREAD_NOT_COAXIAL'));
  assert.ok(fixture({ threadedOnto: 'nut' }).warnings.some(p => p.code === 'THREAD_NOT_INSTALLED'));
  assert.ok(fixture({}, 0, false, null, true).warnings.some(p => p.code === 'THREAD_NOT_INSTALLED'));
  assert.ok(fixture({ threadedOnto: { name: '*' } }, 0, true).warnings.some(p => p.code === 'THREAD_AMBIGUOUS'));
});

test('a headless screw input with a written direction plays along it, and without one has nothing to play', () => {
  const written = fixture({ threadedOnto: undefined });
  assert.ok(written.warnings.some(p => p.code === 'NOT_A_FASTENER') && !written.problems.length);
  assert.deepEqual(written.sm.nodes.get('fit')?.instances[0]?.arrivals.map(a => [a.dir, a.screw]), [[[0, 0, 1], true]], 'the nut screws in along the written direction');
  assert.ok(fixture({ threadedOnto: undefined, how: { kind: 'screw', distance: 120 } }).problems.some(p => p.code === 'NOT_A_FASTENER'));
  assert.ok(fixture({ how: { kind: 'screw', distance: 120 } }).problems.some(p => p.code === 'THREAD_DIRECTION_REQUIRED'));
});

test('thread declarations belong only to one loose screwed part, never a carried or supplied assembly', () => {
  for (const changes of [{ how: { kind: 'place', dir: '+z', distance: 120 } }, { part: { name: 'nut', supplied: ['other'] } }, { held: true }]) {
    assert.ok(fixture(changes).problems.some(p => p.code === 'BAD_SHAPE'));
  }
});


test('a mating-thread declaration cannot override a headed fastener or a known different bore axis', () => {
  assert.ok(fixture({}, 0, false, { axis: [0, 0, 1], head: [0, 0, 1] }).warnings.some(p => p.code === 'THREAD_HAS_HEAD'));
  assert.ok(fixture({}, 0, false, { axis: [1, 0, 0], head: null }).warnings.some(p => p.code === 'FASTENER_OFF_AXIS'));
});
