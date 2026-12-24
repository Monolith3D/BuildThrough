// A rock turns about an axis in the pivot part's own CAD frame (part:<axis>), so every instance of a template turns
// about its own local axis, and a copy repeats the whole motion: approach, pivot, axis and angle.
// Run from the repository root: node --test tests/server/joins_rock_axis.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, must } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Mat } from '../../server/numeric.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { transformBox } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-rock-axis-'));
process.env['JOINS_STORE_DIR'] = root;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** A box part placed by a world matrix: a quarter turn about +z when `turned`. */
function occurrence(id: string, name: string, at: Vec3, size: Vec3, turned: boolean): Occurrence {
  const half = size.map(v => v / 2) as Vec3, local: Box = { min: half.map(v => -v) as Vec3, max: half };
  const world: Mat = turned ? [[0, -1, 0, at[0]], [1, 0, 0, at[1]], [0, 0, 1, at[2]], [0, 0, 0, 1]] : [[1, 0, 0, at[0]], [0, 1, 0, at[1]], [0, 0, 1, at[2]], [0, 0, 0, 1]];
  return { key: `occ|${id}`, occId: id, geomId: name, name, path: [id], scope: [], world, box: transformBox(world, local), local, center: [...at] as Vec3, fastener: null, deflection: null };
}
/** Two receivers, each with a clip on top. The second pair is the first turned a quarter about +z. */
function design(secondTurned = true): Project {
  const occ = new Map<string, Occurrence>();
  for (const [i, x, turned] of [[0, 0, false], [1, 100, secondTurned]] as const) {
    occ.set(`plate${i}`, occurrence(`plate${i}`, 'plate', [x, 0, 0], [40, 20, 4], turned));
    occ.set(`clip${i}`, occurrence(`clip${i}`, 'clip', [x, 0, 4], [10, 6, 4], turned));
  }
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'rock-axis', projectId: 'rock-axis', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graphOf(axis: string): Graph {
  const graph = emptyGraph('rock-axis'), problems: Problem[] = [];
  const joins: Json[] = [{ id: 'fit', chapter: 'Clips', base: { part: { name: 'plate' } }, inputs: [{ part: { name: 'clip' }, how: { kind: 'place', dir: '+z', distance: 20,
    rock: { axis, angle: 20, pivot: { part: { name: 'clip' }, at: [0, 0.5, 0] }, coupled: true } } }] }];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  return graph;
}
const hingeAxes = (axis: string): Vec3[] => {
  const sm = at(buildModel(design(), graphOf(axis)).samples, 0);
  return (sm.nodes.get('fit')?.instances ?? []).map(inst => must(at(inst.arrivals, 0).hinge, 'a hinge').axis.map(v => Math.round(v * 1e9) / 1e9 + 0) as Vec3);
};

test('a rock axis written in the pivot part\'s frame turns each instance about its own local axis', () => {
  const model = buildModel(design(), graphOf('part:+x')), sm = at(model.samples, 0);
  assert.deepEqual(sm.problems.filter(p => p.code === 'PIVOT_UNRESOLVED'), []);
  assert.deepEqual(hingeAxes('part:+x'), [[1, 0, 0], [0, 1, 0]], 'the turned clip turns about its own x, which is world +y');
  assert.equal(sm.copies.classes.get('fit')?.length, 1, 'the same motion in each clip\'s frame: one taught clip, the other its copy');
  // A world axis is still a world axis.
  assert.deepEqual(hingeAxes('+x'), [[1, 0, 0], [1, 0, 0]]);
  // An unknown token in the part frame is refused as before.
  const bad = at(buildModel(design(), graphOf('part:sideways')).samples, 0);
  assert.ok(bad.problems.some(p => p.code === 'PIVOT_UNRESOLVED' && p.message.includes('part:-z')), JSON.stringify(bad.problems));
});

test('a copy repeats the turn too: a world rock axis that differs in each clip\'s frame is no copy', () => {
  const sm = at(buildModel(design(), graphOf('+x')).samples, 0);
  // The approach (+z) is the same in both clip frames, but the turn axis is the clip's x in one and its -y in the other.
  assert.equal(sm.copies.classes.get('fit')?.length, 2, 'each clip is taught: their turns differ in their own frames');
});

test('the same physical turn written another way is still a copy: a signed axis, or a pivot moved along its hinge line', () => {
  // Both pairs at the same orientation, 100 mm apart, each clip with its own input.
  type Rock = { axis: string; angle: number; at: [number, number, number] };
  const classes = (second: Rock): number => {
    const problems: Problem[] = [], graph = emptyGraph('rock-axis');
    const input = (occ: string, rock: Rock): Json => ({ part: { occ: [occ] }, how: { kind: 'place', dir: '+z', distance: 20, rock: { axis: rock.axis, angle: rock.angle, pivot: { part: { occ: [occ] }, at: rock.at }, coupled: true } } });
    graph.joins = [{ id: 'fit', chapter: 'Clips', base: { part: { name: 'plate' } }, inputs: [input('clip0', { axis: '+x', angle: 20, at: [0, 0.25, 0] }), input('clip1', second)] }].map(j => must(normalizeJoin(j, problems), 'join'));
    assert.deepEqual(problems, []);
    const sm = at(buildModel(design(false), graph).samples, 0);
    assert.deepEqual(sm.problems.filter(p => !p.warning), []);
    return sm.copies.classes.get('fit')?.length ?? 0;
  };
  assert.equal(classes({ axis: '+x', angle: 20, at: [0, 0.25, 0] }), 1, 'the same turn');
  assert.equal(classes({ axis: '-x', angle: -20, at: [0, 0.25, 0] }), 1, 'about -x by -20 is about +x by 20');
  assert.equal(classes({ axis: '+x', angle: 20, at: [1, 0.25, 0] }), 1, 'a pivot moved along the hinge line turns the same');
  assert.equal(classes({ axis: '-x', angle: -20, at: [1, 0.25, 0] }), 1, 'both together');
  // A different turn is still no copy: another angle, or a hinge line moved off its axis.
  assert.equal(classes({ axis: '+x', angle: 30, at: [0, 0.25, 0] }), 2);
  assert.equal(classes({ axis: '+x', angle: 20, at: [0, 0.75, 0] }), 2);
});

test('a whole unit rocked in is a copy only when its rock is the same in its own frame', () => {
  // Two sets of a base, a unit and its cargo, the second set turned a quarter about +z. Each unit is prepared with its
  // cargo, then rocked whole onto its base, levelled and slid in.
  const turnedProject = (secondTurned: boolean): Project => {
    const occ = new Map<string, Occurrence>();
    for (const [i, x, turned] of [[0, 0, false], [1, 200, secondTurned]] as const) {
      occ.set(`base${i}`, occurrence(`base${i}`, 'base', [x, 0, 0], [40, 40, 10], turned));
      occ.set(`unit${i}`, occurrence(`unit${i}`, 'unit', [x, 0, 10], [20, 20, 10], turned));
      occ.set(`cargo${i}`, occurrence(`cargo${i}`, 'cargo', [x, 0, 17], [6, 6, 4], turned));
    }
    const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
    return { dataset: 'rock-axis', projectId: 'rock-axis', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
      space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
  };
  const classes = (secondTurned: boolean, axis: string): number => {
    const graph = emptyGraph('rock-axis'), problems: Problem[] = [];
    graph.joins = [
      { id: 'prep', chapter: 'Prepare', base: { part: { name: 'unit' } }, inputs: [{ part: { name: 'cargo' }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'fit', chapter: 'Fit', base: { part: { name: 'base' } }, inputs: [{ result: 'prep', how: { kind: 'path', via: [[0, 0, 30], [0, 0, 5]], rock: { axis, angle: 30, pivot: { part: { name: 'unit' }, at: [0.5, 0, 0.5] }, slideIn: true } } }] },
    ].map(j => must(normalizeJoin(j, problems), 'join'));
    assert.deepEqual(problems, []);
    const sm = at(buildModel(turnedProject(secondTurned), graph).samples, 0);
    assert.deepEqual(sm.problems.filter(p => !p.warning), []);
    return sm.copies.classes.get('fit')?.length ?? 0;
  };
  assert.equal(classes(false, '+x'), 1, 'two sets alike: one taught, one copy');
  assert.equal(classes(true, '+x'), 2, 'a world rock axis is another turn in the turned unit\'s frame: each is taught');
  assert.equal(classes(true, 'part:+x'), 1, 'the same rock in each unit\'s own frame is a copy');
});
