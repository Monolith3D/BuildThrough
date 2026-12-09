// The compile report lists a displayed step for a configuration only where the Builder admits it there. A step whose
// first beat fits a part some configurations do not have (a full travel spacer before the cap closes the unit) is
// folded by the Builder where that part is absent, so the report must not count it there: tools that number steps from
// the report (publish counts, frames findings, screenshot ranges) would be one off after it. Synthetic boxes stand in
// for CAD.
//
// Run from the repository root (after the browser build): node tests/server/joins_step_families.test.ts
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
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-step-families-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { compileGraph } = await import('../../server/joins/compile.ts');

type Json = Record<string, unknown>;
interface Part { id: string; at: Vec3; size: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.id, name: p.id, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}

// A plate with its pin, a spacer on it where the build has one, and a cap closing the unit on top in every build.
const parts: Part[] = [
  { id: 'plate', at: [0, 0, 0], size: [60, 60, 6] },
  { id: 'pin', at: [20, 20, 5], size: [4, 4, 4] },
  { id: 'spacer', at: [-40, 0, 0], size: [20, 60, 6] },
  { id: 'cap', at: [0, 0, 8], size: [60, 60, 10] },
];
function project(): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = (['FT', 'NP'] as const).map(travel => ({ key: `travel=${travel}`, params: { travel }, family: `travel=${travel}`, label: `Travel ${travel}`, code: travel, evaluation: `travel=${travel}`,
    occIds: new Set(parts.map(p => p.id).filter(id => travel === 'FT' || id !== 'spacer')), seatsHash: travel, stored: true, seat: id => occ.get(id) }));
  return { dataset: 'step-families', projectId: 'step-families', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'travel', values: ['FT', 'NP'] }], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graph(): Graph {
  const g = emptyGraph('step-families'), problems: Problem[] = [];
  g.joins = ([
    { id: 'pin', chapter: 'Close the unit', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: { kind: 'place', dir: '-z', distance: 20 } }] },
    { id: 'close', chapter: 'Close the unit', base: { result: 'pin' }, inputs: [
      { part: { occ: ['spacer'] }, how: { kind: 'place', dir: '-x', distance: 20 } },
      { part: { occ: ['cap'] }, how: { kind: 'place', dir: '-z', distance: 30 } },
    ] },
  ] as Json[]).map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  g.presentation = { steps: { pin: { title: 'Fit the pin' }, close: { title: 'Fit the full travel spacer', heads: ['Close the unit'], teaching: { batches: [[0], [1]] } } } };
  return g;
}

test('a step whose only participant a configuration lacks is not listed for that configuration', () => {
  const compiled = compileGraph(buildModel(project(), graph()));
  assert.deepEqual(compiled.errors, [], JSON.stringify(compiled.errors));
  const listed = compiled.steps.map(s => [s.title, s.families]);
  assert.deepEqual(listed, [['Fit the pin', ['FT', 'NP']], ['Fit the full travel spacer', ['FT']], ['Close the unit', ['FT', 'NP']]], JSON.stringify(listed));
  // The spacer's row moves the spacer alone: where it is absent the Builder admits nothing on it and folds it.
  const seq = (compiled.doc as { seq: { stageTimelines: Record<string, { segments: Json[] }> } }).seq;
  const row = Object.values(seq.stageTimelines).flatMap(stage => stage.segments).find(segment => segment['stepKey'] === compiled.steps[1]?.key);
  assert.deepEqual([...new Set((must(row, 'the spacer row')['tracks'] as { target: string }[]).map(t => t.target))], ['occ|spacer']);
  // Each configuration displays as many steps as the report lists for it.
  const count = (family: string): number => compiled.steps.filter(s => s.families.includes(family)).length;
  assert.deepEqual([count('FT'), count('NP')], [3, 2]);
});
