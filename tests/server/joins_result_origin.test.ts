// A grouped join's instances continued each on its own: four identical uprights take their slot nuts in one join,
// then four later joins each continue their own upright, bound by origin. Without origin the first later join takes
// all four and the rest find them consumed (a reproducer from a printer guide). An origin that names several takes
// each of them. Synthetic boxes stand in for CAD. No SolidCraft or OCCT worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_result_origin.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeCamera, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, got, must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel, resolveSelector } from '../../server/joins/resolve.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
interface Part { id: string; name: string; at: Vec3; size: Vec3 }
/** A part as the CAD has it, every one in the one Frame subassembly, so `in` cannot tell the uprights apart. */
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: ['Frame', p.id], scope: ['Frame'], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
const CORNERS: Vec3[] = [[0, 0, 150], [400, 0, 150], [0, 400, 150], [400, 400, 150]];
function design(): Project {
  return projectOf(CORNERS.flatMap((c, i) => [
    { id: `upright${i}`, name: 'upright', at: c, size: [20, 20, 300] as Vec3 },
    ...[0, 1, 2].map(k => ({ id: `outside${i}_${k}`, name: 'nut', at: [c[0] + 8, c[1], 40 + k * 60] as Vec3, size: [4, 6, 10] as Vec3 })),
    ...[0, 1].map(k => ({ id: `next${i}_${k}`, name: 'nut', at: [c[0], c[1] + 8, 60 + k * 80] as Vec3, size: [6, 4, 10] as Vec3 })),
  ]));
}
function projectOf(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', seat: id => occ.get(id) };
  return { dataset: 'origin', root: '', occ, samples: [sample], checkSamples: new Map([['one', sample]]),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', background: new Set() } as unknown as Project;
}
function graphOf(joins: Json[]): { graph: Graph; problems: Problem[] } {
  const graph = emptyGraph('origin'), problems: Problem[] = [];
  graph.joins = joins.flatMap(j => { const n = normalizeJoin(j, problems); return n ? [n] : []; });
  return { graph, problems };
}
const slot = (i: number, k: number[], prefix: string): Json => ({ carrier: { occ: [`upright${i}`] }, stack: k.map(n => ({ occ: [`${prefix}${i}_${n}`] })), how: { kind: 'stack', dir: [0, 0, -1], distance: 307.5 } });
/** The grouped outside slot of all four uprights, then each upright's next slot continuing its own upright. */
function uprights(base: (i: number) => Json): Json[] {
  return [
    { id: 'outside', chapter: 'Uprights', base: { part: { name: 'upright' } }, inputs: [0, 1, 2, 3].map(i => slot(i, [0, 1, 2], 'outside')) },
    ...[0, 1, 2, 3].map(i => ({ id: `next${i}`, chapter: `Upright ${i}`, base: base(i), inputs: [slot(i, [0, 1], 'next')] })),
  ];
}
const build = (joins: Json[]): GraphModel => {
  const { graph, problems } = graphOf(joins);
  assert.deepEqual(problems, []);
  return buildModel(design(), graph);
};
const errorCodes = (model: GraphModel): string[] => [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(p => p.code);

test('without origin the later joins cannot continue their own upright of the grouped join', () => {
  const codes = errorCodes(build(uprights(() => ({ result: 'outside' }))));
  assert.ok(codes.includes('RESULT_CONSUMED'), codes.join(','));
  assert.ok(codes.includes('TRAY_RESULT'), codes.join(','));
});

test('origin binds each later join to the instance its upright started, cargo and all', () => {
  const model = build(uprights(i => ({ result: 'outside', origin: { occ: [`upright${i}`] } })));
  assert.deepEqual(errorCodes(model), []);
  const sample = at(model.samples, 0);
  const outside = got(sample.nodes, 'outside');
  assert.equal(outside.instances.length, 4, 'the grouped join keeps four whole uprights');
  for (const i of [0, 1, 2, 3]) {
    const inst = must(got(sample.nodes, `next${i}`).instances.length === 1 ? got(sample.nodes, `next${i}`).instances[0] : undefined, `next${i} continues one upright`);
    assert.deepEqual(inst.origin, [`upright${i}`]);
    for (const k of [0, 1, 2]) assert.ok(inst.partsAfter.includes(`outside${i}_${k}`), `upright ${i} keeps its outside nut ${k}`);
    for (const k of [0, 1]) assert.ok(inst.partsAfter.includes(`next${i}_${k}`), `upright ${i} takes its next nut ${k}`);
  }
});

test('origin takes every instance that started from a part it names, as many joins as there are ways to go on', () => {
  const twoAndTwo = [[0, 1], [2, 3]].map(([a = 0, b = 0]) => ({ id: `next${a}`, chapter: 'Uprights', base: { result: 'outside', origin: { occ: [`upright${a}`, `upright${b}`] } }, inputs: [a, b].map(i => slot(i, [0, 1], 'next')) }));
  const model = build([...uprights(() => ({})).slice(0, 1), ...twoAndTwo]), { nodes } = at(model.samples, 0);
  assert.deepEqual(errorCodes(model), []);
  assert.deepEqual(['next0', 'next2'].map(id => got(nodes, id).instances.map(inst => inst.origin)), [[['upright0'], ['upright1']], [['upright2'], ['upright3']]]);
  assert.deepEqual(['next0', 'next2'].map(id => at(model.samples, 0).copies.classes.get(id)?.length), [1, 1], 'the second one goes in as a copy of the first');
  const named = build([...uprights(() => ({})).slice(0, 1), { id: 'next0', chapter: 'Uprights', base: { result: 'outside', origin: { name: 'upright' } }, inputs: [0, 1, 2, 3].map(i => slot(i, [0, 1], 'next')) }]);
  assert.equal(got(at(named.samples, 0).nodes, 'next0').instances.length, 4, 'by CAD name as well');
});

test('origin names its instances: combining it with count or in, or using it on a part input, is a shape refusal', () => {
  for (const extra of [{ count: 1 }, { in: ['Frame'] }]) {
    const { problems } = graphOf([{ id: 'x', base: { result: 'outside', origin: { occ: ['upright0'] }, ...extra }, inputs: [slot(0, [0], 'next')] }]);
    assert.ok(problems.some(p => /origin binds the instances/.test(p.message)), JSON.stringify(problems));
  }
  const { problems } = graphOf([{ id: 'x', base: { part: { occ: ['upright0'] } }, inputs: [{ part: { occ: ['next0_0'] }, origin: { occ: ['upright0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }]);
  assert.ok(problems.some(p => /count, in and origin choose instances of a result input/.test(p.message)), JSON.stringify(problems));
});

test('a camera focus takes no instances, so origin on it is a shape refusal', () => {
  const problems: Problem[] = [];
  normalizeCamera({ focus: [{ result: 'outside', origin: { name: 'upright' } }] }, 'next0', problems);
  assert.ok(problems.some(p => /camera\.focus\[0\]\.origin binds the instances a base or a result input takes/.test(p.message)), JSON.stringify(problems));
});

test('an origin that started no instance anywhere is refused as an empty choice', () => {
  const model = build(uprights(i => ({ result: 'outside', origin: { occ: [`upright${i}`] } })).map(j => j['id'] === 'next3' ? { ...j, base: { result: 'outside', origin: { occ: ['next3_0'] } } } : j));
  assert.ok(model.problems.some(p => p.code === 'FILTER_EMPTY' && p.join === 'next3'), errorCodes(model).join(','));
});

test('a selector names the same parts for a join that takes them as for a read that lists them', () => {
  const { graph, problems } = graphOf([
    { id: 'pair', chapter: 'Rails', base: { part: { name: 'rail' } }, inputs: [0, 1].map(i => ({ carrier: { occ: [`rail${i}`] }, stack: [{ occ: [`clip${i}`] }], how: { kind: 'stack', dir: '-z', distance: 40 } })) },
    { id: 'long', chapter: 'Rails', base: { result: 'pair', origin: { name: 'rail', along: 'x' } }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '-z', distance: 40 } }] },
    { id: 'pressed', chapter: 'Rails', base: { result: 'pair', origin: { name: 'rail', in: 'Frame', along: 'y', seatedIn: { name: 'cap' } } }, inputs: [{ part: { occ: ['foot'] }, how: { kind: 'place', dir: '-z', distance: 40 } }] },
  ]);
  assert.deepEqual(problems, []);
  const model = buildModel(projectOf([
    { id: 'rail0', name: 'rail', at: [0, 0, 0], size: [300, 20, 20] }, { id: 'rail1', name: 'rail', at: [0, 300, 0], size: [20, 300, 20] },
    { id: 'clip0', name: 'clip', at: [100, 0, 12], size: [6, 6, 4] }, { id: 'clip1', name: 'clip', at: [0, 300, 12], size: [6, 6, 4] },
    { id: 'cap', name: 'cap', at: [0, 0, 15], size: [20, 20, 10] }, { id: 'foot', name: 'foot', at: [0, 200, 15], size: [20, 20, 10] },
  ]), graph), sample = at(model.samples, 0);
  for (const [join, listed] of [['long', ['rail0']], ['pressed', []]] as const) {
    const { base } = must(graph.joins.find(j => j.id === join), join), origin = must(base && 'origin' in base ? base.origin : undefined, 'origin');
    assert.deepEqual(resolveSelector(model.project, graph, sample.sample, origin), listed, `${join} read`);
    assert.deepEqual(got(sample.nodes, join).instances.flatMap(inst => inst.origin), listed, `${join} taken`);
  }
});
