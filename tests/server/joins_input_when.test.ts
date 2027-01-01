// An input with `when` plays only in the builds that have a part it names, so one unit can go in early in the builds
// with a printed bracket and late in all others. Synthetic boxes stand in for CAD.
//
// Run from the repository root: node --test tests/server/joins_input_when.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, got } from '../../server/checked.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
const PARTS: Record<string, Vec3> = { frame: [0, 0, 0], printed: [0, 0, 15], milled: [0, 0, 15], arm: [40, 0, 15], nut: [40, 0, 25], cover: [0, 40, 15] };
const BUILDS = { early: ['frame', 'printed', 'arm', 'nut', 'cover'], late: ['frame', 'milled', 'arm', 'nut', 'cover'] };
function design(): Project {
  const occ = new Map(Object.entries(PARTS).map(([id, center]): [string, Occurrence] => {
    const half: Vec3 = id === 'frame' ? [100, 100, 10] : [5, 5, 5];
    return [id, { key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: [[1, 0, 0, center[0]], [0, 1, 0, center[1]], [0, 0, 1, center[2]], [0, 0, 0, 1]], center, fastener: null, deflection: null,
      box: { min: center.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: center.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half } } as Occurrence];
  }));
  const samples = Object.entries(BUILDS).map(([key, ids]): Sample => ({ key, params: {}, family: key, label: key, code: key, evaluation: key, occIds: new Set(ids), seatsHash: key, seat: id => ids.includes(id) ? occ.get(id) : undefined }));
  return { dataset: 'when', root: '', occ, samples, checkSamples: new Map(samples.map(sm => [sm.key, sm])), space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', background: new Set() } as unknown as Project;
}
const from = { kind: 'place', dir: '+z', distance: 40 }, only = (name: string): Json => ({ when: { name } });
/** The arm unit goes in with the brackets, or after the cover. */
function graphOf(early: Json, late: Json): Graph {
  const graph = emptyGraph('when'), problems: Problem[] = [];
  graph.joins = [
    { id: 'arm_unit', base: { part: { name: 'arm' } }, inputs: [{ part: { name: 'nut' }, how: from }] },
    { id: 'brackets', base: { part: { name: 'frame' } }, inputs: [{ part: { name: 'printed' }, how: from }, { part: { name: 'milled' }, how: from }, { result: 'arm_unit', how: from, ...early }] },
    { id: 'close', base: { result: 'brackets' }, inputs: [{ part: { name: 'cover' }, how: from }, { result: 'arm_unit', how: from, ...late }] },
  ].flatMap(join => normalizeJoin({ chapter: 'Assemble', ...join }, problems) ?? []);
  assert.deepEqual(problems, []);
  return graph;
}
const errors = (model: GraphModel): string[] => [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(p => p.code);
const arrives = (model: GraphModel, build: number, join: string): string[] => got(at(model.samples, build).nodes, join).instances.flatMap(inst => inst.arrivals.flatMap(a => a.occ));

test('a unit goes in at one join in the builds with the named part, and at another in the rest', () => {
  const model = buildModel(design(), graphOf(only('printed'), only('milled')));
  assert.deepEqual(errors(model), []);
  assert.deepEqual([0, 1].map(build => [arrives(model, build, 'brackets'), arrives(model, build, 'close')]), [[['printed', 'arm', 'nut'], ['cover']], [['milled'], ['cover', 'arm', 'nut']]]);
});

test('a unit that two inputs take in the same build is still told', () => {
  assert.ok(errors(buildModel(design(), graphOf(only('frame'), only('milled')))).includes('RESULT_CONSUMED'));
  assert.ok(errors(buildModel(design(), graphOf({}, {}))).includes('RESULT_CONSUMED'));
});

test('a guard that names no part of any build is told, and one without a selector is refused', () => {
  const graph = graphOf(only('printed'), only('mild')), found = checkGraph(design(), graph).problems;
  assert.ok(found.some(p => p.code === 'UNKNOWN_PART' && p.join === 'close' && p.message.includes('inputs[1].when')), JSON.stringify(found));
  const problems: Problem[] = [];
  normalizeJoin({ id: 'x', base: { part: { name: 'frame' } }, inputs: [{ part: { name: 'cover' }, how: from, when: 3 }] }, problems);
  assert.ok(problems.some(p => p.message.includes('inputs[0].when')), JSON.stringify(problems));
});
