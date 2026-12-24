// Which piece goes in when, in a guide of several configurations. Synthetic boxes stand in for CAD.
import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import { planPage, placeAt } from '../../core/motion.ts';
import type { BuildPage } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildMechanics, buildModel, finishModel } from '../../server/joins/resolve.ts';
import { shiftBox, type Vec3 } from '../../server/joins/vec.ts';
import { openAt } from './opened_guide.support.ts';

interface Part { id: string; at: Vec3; size: Vec3 }
function design(parts: Part[], configs: { key: string; parts: string[] }[]): Project {
  const occ = new Map(parts.map(p => {
    const half = p.size.map(v => v / 2) as Vec3;
    const o: Occurrence = { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.id}`, name: p.id, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
      box: { min: p.at.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: p.at.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
    return [p.id, o];
  }));
  const samples: Sample[] = configs.map(c => ({ key: `cfg=${c.key}`, params: { cfg: c.key }, family: `cfg=${c.key}`, label: c.key, code: c.key, evaluation: c.key, occIds: new Set(c.parts), seatsHash: c.key, stored: true, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined }));
  return { dataset: 'slots', projectId: 'slots', root: os.tmpdir(), occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'cfg', values: configs.map(c => c.key) }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
const parts: Part[] = [
  { id: 'plate', at: [0, 0, 0], size: [100, 100, 4] },
  ...['a', 'b', 'c', 'd'].map((id, i): Part => ({ id, at: [20 * i - 20, 0, 4.5], size: [5, 5, 5] })),
];
type Config = { key: string; parts: string[] };
function load(inputs: string[][], batches: number[][], more: { frame?: boolean; concurrent?: number[][] } = {}): Graph {
  const graph = emptyGraph('slots'), problems: Problem[] = [];
  graph.joins = [
    { id: 'plate', verb: 'given', parts: [{ occ: ['plate'] }], chapter: 'Load', ...(more.frame ? { workingFrame: { axis: '+x', pivot: { part: { occ: ['plate'] }, point: [0, 0, 0] }, angle: 90 } } : {}) },
    { id: 'load', chapter: 'Load', base: { result: 'plate' }, inputs: inputs.map(occ => ({ part: { occ }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } })) },
  ].map(raw => must(normalizeJoin(raw, problems), raw.id));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { load: { title: 'Load the pieces', teaching: { batches, ...(more.concurrent ? { concurrent: more.concurrent } : {}) } } } };
  return graph;
}
/** The pages of `load` as each configuration plays them. */
function played(graph: Graph, configs: Config[]): Record<string, BuildPage[]> {
  const model = buildModel(design(parts, configs), graph), { guide, errors } = compileGraph(model);
  assert.deepEqual([...model.problems.filter(p => !p.warning), ...errors], []);
  return Object.fromEntries(configs.map(({ key }) => [key, openAt(guide, model, key).pages.filter(page => page.id.startsWith('js_load'))]));
}
/** When each piece goes and where it is on the way. */
const seen = (pages: readonly BuildPage[]): unknown => pages.map(page => {
  const plan = planPage(page, (part, { at }) => { const own = parts.find(({ id }) => `occ|${id}` === part); return own ? (({ min, max }) => [min, max])(shiftBox({ min: own.at, max: own.at }, at)) : null; });
  return [page.id, plan.span, page.shows, page.moving.map(part => [part, plan.parts.get(part)?.start, ...[0, 250, 500].map(ms => placeAt(page, part, ms))])];
});

const every = ['plate', 'a', 'b', 'c', 'd'], each = [['a'], ['b'], ['c'], ['d']];
for (const [name, graph, configs] of [
  ['one of them moves a piece alone that another plays in a train', load(each, [[0, 1, 2, 3]]), [{ key: 'A', parts: ['plate', 'b'] }, { key: 'B', parts: ['plate', 'a', 'b'] }]],
  ['one of them lacks the first piece', load(each, [[0, 1, 2, 3]]), [{ key: 'A', parts: every }, { key: 'B', parts: ['plate', 'b', 'c'] }]],
  ['one of them lacks a whole train', load(each, [[0, 1], [2, 3]], { concurrent: [[0, 1]] }), [{ key: 'A', parts: ['plate', 'c', 'd'] }, { key: 'B', parts: every }]],
  ['the work lies on its side', load(each, [[0, 1, 2, 3]], { frame: true }), [{ key: 'A', parts: ['plate', 'a', 'b'] }, { key: 'B', parts: ['plate', 'b', 'c'] }]],
] as [string, Graph, Config[]][]) test(`each configuration plays what a guide of it alone plays, listed in either order: ${name}`, () => {
  for (const order of [configs, [...configs].reverse()]) {
    const together = played(graph, order);
    for (const config of configs) assert.deepEqual(seen(together[config.key] ?? []), seen(played(graph, [config])[config.key] ?? []), config.key);
  }
});

test('the pieces of a train go one after another, those of a second train beside it', () => {
  const starts = (graph: Graph): unknown => { const [page] = played(graph, [{ key: 'A', parts: every }])['A'] ?? []; const plan = planPage(must(page, 'the page'), () => null); return each.map(([id]) => plan.parts.get(`occ|${id}`)?.start); };
  assert.deepEqual(starts(load(each, [[0, 1, 2, 3]])), [0, 500, 1000, 1500]);
  assert.deepEqual(starts(load(each, [[0, 1], [2, 3]], { concurrent: [[0, 1]] })), [0, 500, 0, 500]);
});

test('a kept model keeps the plan of each configuration apart, and heads written later still tell what they fold', () => {
  const plans = buildModel(design(parts, ['A', 'C'].map(key => ({ key, parts: every }))), load(each, [[0, 1], [2, 3]])).samples.map(sm => must(sm.states.get('js_load')?.plan?.[0], 'its first beat'));
  must(plans[0], 'A').continues = true;
  assert.equal(plans[1]?.continues, false);
  const untaught = (heads: string[]): Graph => ({ ...load([['a', 'b']], [[0]]), presentation: { steps: { load: { title: 'Load the pieces', heads } } } });
  const kept = buildMechanics(design(parts, [{ key: 'A', parts: ['plate', 'a', 'b'] }]), untaught([]));
  const { errors, warnings } = compileGraph(finishModel(kept, untaught(['Second piece'])));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some(w => w.code === 'HEAD_FOLDED'));
});
