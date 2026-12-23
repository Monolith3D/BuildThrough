// Copies of one part on several stacks of one taught batch (a disc spring on each end of a live shaft), as each build plays them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { planPage, type BoxOf } from '../../core/motion.ts';
import { hasOnly, openGuide } from './opened_guide.support.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-stack-copies-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

type Json = Record<string, unknown>;
interface Part { id: string; name: string; at: Vec3; size: Vec3 }
interface Config { params: Record<string, string>; parts: string[] }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.name}`, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3,
    fastener: null, deflection: null };
}
function design(parts: Part[], configs: Config[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = configs.map(c => {
    const key = Object.entries(c.params).map(([k, v]) => `${k}=${v}`).join(',');
    return { key, params: c.params, family: key, label: Object.values(c.params).join(' '), code: Object.values(c.params).join('-'), evaluation: key, occIds: new Set(c.parts), seatsHash: key, stored: true, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined };
  });
  const axes = [...new Set(configs.flatMap(c => Object.keys(c.params)))].map(id => ({ id, values: [...new Set(configs.map(c => c.params[id] as string))] }));
  return { dataset: 'stacks', projectId: 'stacks', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes, dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
/** A shaft with a stack input per entry of `ends` (+1 loads from above, -1 from below), taught as one batch. */
function shaftGraph(stacks: string[][], ends: number[], inspectFirst: boolean): Graph {
  const graph = emptyGraph('stacks'), problems: Problem[] = [];
  const joins: Json[] = [...(inspectFirst ? [{ id: 'seat', verb: 'inspect', parts: [{ occ: ['shaft'] }] }] : []),
    { id: 'load', base: { part: { occ: ['shaft'] } }, inputs: stacks.map((occ, i) => ({ carrier: { occ: ['shaft'] }, stack: [{ occ }], how: { kind: 'stack', dir: [0, 0, ends[i]], distance: 26 } })) }];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { ...(inspectFirst ? { seat: { title: 'Inspect the shaft' } } : {}), load: { title: 'Load the shaft', teaching: { batches: [stacks.map((_, i) => i)] } } } };
  return graph;
}

/** A part's native plan in one configuration: when it starts, and the magazine queue it is staged in, if any. */
interface PartPlan { start: number; spread?: number; spreadOffset?: number; spreadOrder?: number }
interface Played { admitted: string[]; displayed: string[]; starts: Record<string, number>; plan: Record<string, PartPlan>; span: number }
function play(doc: Json, parts: Part[], configs: Config[]): Played[] {
  const boxOf: BoxOf = (key, { at }) => {
    const { box } = occurrence(must(parts.find(p => `occ|${p.id}` === key), key)), by = (v: Vec3) => v.map((n, i) => n + numAt(at, i));
    return [by(box.min), by(box.max)];
  };
  return configs.map(({ parts: own, params }) => {
    const { pages } = openGuide(doc['seq'], { has: hasOnly(own), config: params }), timing = planPage(must(pages.find(page => page.id === 'js_load'), 'js_load'), boxOf);
    const plan = Object.fromEntries([...timing.parts].map(([key, { start, queue }]) => [key, { start, ...(queue ? { spread: queue.gap, spreadOffset: queue.offset, spreadOrder: queue.ahead.length } : {}) }]));
    return { admitted: pages.map(page => page.id), displayed: pages.filter(page => !page.follows).map(page => page.id), starts: Object.fromEntries(Object.entries(plan).map(([key, { start }]) => [key, start])), plan, span: timing.span };
  });
}
function compiled(parts: Part[], configs: Config[], graph: Graph): Json {
  const model = buildModel(design(parts, configs), graph);
  assert.deepEqual(model.problems, []);
  for (const sm of model.samples) assert.deepEqual(sm.problems, [], sm.sample.label);
  const result = compileGraph(model);
  assert.deepEqual(result.errors, []);
  return result.doc;
}
const shaft: Part = { id: 'shaft', name: 'shaft', at: [0, 0, 0], size: [2, 2, 20] };
const piece = (id: string, name: string, z: number): Part => ({ id, name, at: [0, 0, z], size: [4, 4, 1] });

test('a spring on each end of a shaft plays one after the other where every configuration has both', () => {
  // Rear corners: each configuration loads its own two springs (its own occurrences) on its own pulley. Each
  // pair is the same train wherever it plays, so each configuration plays its springs one stagger apart.
  const parts = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12), piece('t0', 'spring', 12), piece('t1', 'spring', -12)];
  const configs: Config[] = [{ params: { size: 'small' }, parts: ['shaft', 's0', 's1'] }, { params: { size: 'large' }, parts: ['shaft', 't0', 't1'] }];
  for (const inspectFirst of [false, true]) {
    const doc = compiled(parts, configs, shaftGraph([['s0', 't0'], ['s1', 't1']], [1, -1], inspectFirst));
    const played = play(doc, parts, configs);
    const steps = [...(inspectFirst ? ['js_seat'] : []), 'js_load'];
    for (const p of played) assert.deepEqual([p.admitted, p.displayed], [steps, steps], `inspect first: ${inspectFirst}`);
    assert.deepEqual([played[0]?.plan, played[0]?.span], [{ 'occ|s0': { start: 0 }, 'occ|s1': { start: 500 } }, 1000], 'the second spring one stagger after the first');
    assert.deepEqual([played[1]?.plan, played[1]?.span], [{ 'occ|t0': { start: 0 }, 'occ|t1': { start: 500 } }, 1000]);
  }
});

test('a train of a multi-piece stack and a single spring plays each piece in turn from where it was checked waiting', () => {
  const parts = [{ ...shaft, size: [2, 2, 100] as Vec3 }, piece('s0', 'spring', 12), piece('s1', 'spring', 16), piece('s2', 'spring', -12)];
  const configs: Config[] = [{ params: { size: 'all' }, parts: parts.map(p => p.id) }];
  const doc = compiled(parts, configs, shaftGraph([['s0', 's1'], ['s2']], [1, -1], true));
  const [all] = play(doc, parts, configs);
  // No queue to stage: each piece waits where the checks place it and goes in on its own slot.
  assert.deepEqual([all?.plan, all?.span], [{ 'occ|s0': { start: 0 }, 'occ|s1': { start: 500 }, 'occ|s2': { start: 1000 } }, 1500]);
});

test('different parts on the same stack inputs still load at once', () => {
  // The same two inputs bring two springs in one configuration and a washer and a shim in another: only the springs are
  // copies of one part, so only they go in one after the other.
  const parts = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12), piece('w0', 'washer', 12), piece('w1', 'shim', -12)];
  const configs: Config[] = [{ params: { size: 'springs' }, parts: ['shaft', 's0', 's1'] }, { params: { size: 'different' }, parts: ['shaft', 'w0', 'w1'] }];
  const doc = compiled(parts, configs, shaftGraph([['s0', 'w0'], ['s1', 'w1']], [1, -1], true));
  const [springs, different] = play(doc, parts, configs);
  assert.deepEqual([springs?.starts, springs?.span], [{ 'occ|s0': 0, 'occ|s1': 500 }, 1000]);
  assert.deepEqual([different?.starts, different?.span], [{ 'occ|w0': 0, 'occ|w1': 0 }, 500]);
});

test('copies that configurations hold differently load at once, each stack its own staged magazine', () => {
  // Where one configuration has a copy another lacks, a piece would be a train's in one and its own stack's in the other:
  // the step plays as it does without copies (the tool text says to teach such stacks as separate batches or joins).
  const parts = [{ ...shaft, size: [2, 2, 100] as Vec3 }, piece('s0', 'spring', 12), piece('s1', 'spring', 16), piece('s2', 'spring', -12)];
  const springs = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12)];
  // Springs on both ends, one configuration without the first.
  {
    const configs: Config[] = [{ params: { size: 'both' }, parts: ['shaft', 's0', 's1'] }, { params: { size: 'onlySecond' }, parts: ['shaft', 's1'] }];
    for (const inspectFirst of [false, true]) {
      const [both, onlySecond] = play(compiled(springs, configs, shaftGraph([['s0'], ['s1']], [1, -1], inspectFirst)), springs, configs);
      assert.deepEqual([both?.starts, both?.span], [{ 'occ|s0': 0, 'occ|s1': 0 }, 500]);
      assert.deepEqual([onlySecond?.starts, onlySecond?.span], [{ 'occ|s1': 0 }, 500]);
    }
  }
  // A two-piece stack and a single spring: one configuration without the single spring, or one with the first piece only.
  for (const [a, b] of [[['s0', 's1', 's2'], ['s0', 's1']], [['s0', 's2'], ['s0', 's1']]] as const) {
    const configs: Config[] = [{ params: { size: 'a' }, parts: ['shaft', ...a] }, { params: { size: 'b' }, parts: ['shaft', ...b] }];
    const played = play(compiled(parts, configs, shaftGraph([['s0', 's1'], ['s2']], [1, -1], true)), parts, configs);
    // The two-piece stack keeps its native queue: its second piece staged behind the first by its spread, fed forward.
    const second = played[1]?.plan['occ|s1'];
    assert.deepEqual([second?.start, second?.spread, second?.spreadOrder], [500, 12, 1], JSON.stringify(played[1]?.plan));
    assert.ok((second?.spreadOffset ?? 0) > 0, JSON.stringify(second));
    if (a.includes('s2')) assert.equal(played[0]?.plan['occ|s2']?.start, 0, 'the single spring loads at once with the stack');
  }
});
