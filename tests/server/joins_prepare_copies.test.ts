// A prepare's identical stationary work is taught once: the same operations on the same faces of the same CAD body are
// copies of the first instance (repeat.ts), shown done together by the existing copies step. Different machining and a
// mirrored body stay taught on their own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-prepare-copies-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface Track { target: string; channel: string; from: number[]; to: number[] }

interface Part { id: string; body: string; at: Vec3 }
const SIZE: Vec3 = [20, 20, 300];
function occurrence(p: Part): Occurrence {
  const half = SIZE.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.body}`, name: p.body, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const ids = parts.map(p => p.id);
  const samples: Sample[] = [{ key: 'frame=all', params: { frame: 'all' }, family: 'frame=all', label: 'all', code: 'all', evaluation: 'frame=all', occIds: new Set(ids), seatsHash: 'all', stored: true, seat: (id: string) => occ.get(id) }];
  return { dataset: 'uprights', projectId: 'uprights', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'frame', values: ['all'] }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], steps: Json): Graph {
  const graph = emptyGraph('uprights'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: steps as NonNullable<Graph['presentation']['steps']> };
  return graph;
}
fs.mkdirSync(path.join(root, 'variants', 'projects', 'uprights'), { recursive: true });
fs.writeFileSync(path.join(root, 'variants', 'projects', 'uprights', 'face_groups.json'), JSON.stringify({ format: 'monolith-face-groups-v1', groups: {
  fg_front: { geometry: 'geo_upright', mesh: 0, ranges: [[0, 4]] }, fg_side: { geometry: 'geo_upright', mesh: 0, ranges: [[4, 4]] }, fg_back: { geometry: 'geo_upright', mesh: 0, ranges: [[8, 4]] },
} }));

// Uprights standing in a row, each drilled through two faces: its first face, then the adjacent one.
const upright = (i: number, body = 'upright'): Part => ({ id: `up${i}`, body, at: [i * 100, 0, 150] });
const drilling = (parts: readonly Part[], faces: (p: Part) => [string, string], workingFrame?: Json): Json[] => [
  { id: 'drill_first', verb: 'prepare', chapter: 'Drill the uprights', ...(workingFrame ? { workingFrame, rests: { face: 'FRONT', reason: 'Clamped on its front, both drill lines clear' } } : {}), base: { part: { occ: parts.map(p => p.id) } }, operations: [{ id: 'first', faces: parts.map(p => ({ part: { occ: [p.id] }, groups: [faces(p)[0]] })) }] },
  { id: 'drill_adjacent', verb: 'prepare', chapter: 'Drill the uprights', base: { result: 'drill_first' }, operations: [{ id: 'adjacent', faces: parts.map(p => ({ part: { occ: [p.id] }, groups: [faces(p)[1]] })) }] },
];
const titles = { drill_first: { title: 'Drill the first face', classes: ['Drill the other upright'] }, drill_adjacent: { title: 'Drill the adjacent face', classes: ['Drill its adjacent face'], copies: 'Drill the other uprights' } };
const compiled = (parts: Part[], faces: (p: Part) => [string, string], workingFrame?: Json) => {
  const model = buildModel(design(parts), graphOf(drilling(parts, faces, workingFrame), titles));
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  assert.deepEqual(checkInvariants(model, model.graph).violations.filter(v => v.invariant !== 3 && v.invariant !== 4), []);
  const out = compileGraph(model);
  assert.deepEqual(out.errors, []);
  return { model, doc: out.doc as unknown as { seq: { steps: { key: string; title: string }[]; stageTimelines: Record<string, { segments: { stepKey: string; tracks: Track[] }[]; narrationDuplicates?: { createdAtStepKey: string; copies: number; standsFor?: string[] }[] }> } } };
};
const classes = (model: GraphModel, join: string): string[][] => must(model.samples[0], 'sample').copies.classes.get(join) ?? [];
const standsFor = (doc: ReturnType<typeof compiled>['doc']): string[][] => Object.values(doc.seq.stageTimelines).flatMap(s => s.narrationDuplicates ?? []).map(d => [...(d.standsFor ?? [])].sort());
const SAME: (p: Part) => [string, string] = () => ['fg_front', 'fg_side'];

test('four identical drilled uprights are taught once, then shown done together as the remaining copies', () => {
  const parts = [0, 1, 2, 3].map(i => upright(i));
  // Turned in its working frame to rest on its front while it is drilled.
  const { model, doc } = compiled(parts, SAME, { axis: [1, 0, 0], angle: 90, pivot: { part: { occ: parts.map(p => p.id) }, at: [0.5, 0.5, 0] } });
  assert.deepEqual(classes(model, 'drill_first'), [['drill_first#0', 'drill_first#1', 'drill_first#2', 'drill_first#3']]);
  assert.deepEqual(classes(model, 'drill_adjacent'), [['drill_first#0', 'drill_first#1', 'drill_first#2', 'drill_first#3']]);
  // One taught two-face chain, the copies shown once after its last face: never four chains.
  assert.deepEqual(doc.seq.steps.map(s => [s.key, s.title]), [['js_drill_first', 'Drill the first face'], ['js_drill_adjacent', 'Drill the adjacent face'], ['js_drill_adjacent_copies', 'Drill the other uprights']]);
  const [pattern, ...more] = Object.values(doc.seq.stageTimelines).flatMap(s => s.narrationDuplicates ?? []);
  assert.deepEqual(more, []);
  assert.deepEqual([pattern?.createdAtStepKey, pattern?.copies, pattern?.standsFor], ['js_drill_adjacent_copies', 3, ['occ|up1', 'occ|up2', 'occ|up3']]);
  // The copies are render-only copies of the taught upright, posed as it is: only it holds the working turn, the real
  // copies are never played.
  const turned = (key: string): Track[] => Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).filter(s => s.stepKey === key).flatMap(s => s.tracks);
  const quarter = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  for (const key of ['js_drill_first', 'js_drill_adjacent', 'js_drill_adjacent_copies']) {
    const tracks = turned(key);
    assert.deepEqual(tracks.map(t => [t.target, t.channel]), [['occ|up0', 'rotation']], key);
    assert.ok(tracks.every(t => t.to.every((v, i) => Math.abs(v - (quarter[i] as number)) < 1e-9)), key);
  }
});

test('an upright drilled through other faces, or a mirrored one, keeps its own taught step beside the copies', () => {
  const odd = compiled([0, 1, 2, 3, 4].map(i => upright(i)), p => p.id === 'up4' ? ['fg_back', 'fg_back'] : ['fg_front', 'fg_side']);
  assert.deepEqual(classes(odd.model, 'drill_adjacent'), [['drill_first#0', 'drill_first#1', 'drill_first#2', 'drill_first#3'], ['drill_first#4']]);
  assert.deepEqual(odd.doc.seq.steps.map(s => s.key), ['js_drill_first', 'js_drill_first_2', 'js_drill_adjacent', 'js_drill_adjacent_2', 'js_drill_adjacent_copies']);
  assert.deepEqual(standsFor(odd.doc), [['occ|up1', 'occ|up2', 'occ|up3']]);
  // A mirrored body: the first, then the mirror, then the remaining copies of each.
  const mirrored = compiled([upright(0), upright(1, 'upright_mirror'), upright(2), upright(3, 'upright_mirror')], SAME);
  assert.deepEqual(classes(mirrored.model, 'drill_adjacent'), [['drill_first#0', 'drill_first#2'], ['drill_first#1', 'drill_first#3']]);
  assert.deepEqual(mirrored.doc.seq.steps.map(s => s.key), ['js_drill_first', 'js_drill_first_2', 'js_drill_adjacent', 'js_drill_adjacent_2', 'js_drill_adjacent_copies']);
  assert.deepEqual(standsFor(mirrored.doc), [['occ|up2'], ['occ|up3']]);
});
