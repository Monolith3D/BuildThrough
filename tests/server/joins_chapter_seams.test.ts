// A part the reader sees never jumps, across a chapter seam too where the scene continues in place. A bench scene on
// either side of a seam opens on a free cut. Synthetic boxes stand in for CAD.
//
// Run from the repository root (after the browser build): node tests/server/joins_chapter_seams.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, got, must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-chapter-seams-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const name of ['BUILDER_PROJECTS', 'SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { compileGraph } = await import('../../server/joins/compile.ts');

type Json = Record<string, unknown>;
interface Part { id: string; at: Vec3; size: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.id, name: p.id, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}

// A plate fitted to a frame, then a bolt into the plate in the next chapter: one scene in place across the seam. A duct
// and its fan prepared on the bench, then a cap on that duct in the next chapter: one bench unit across the seam.
const parts: Part[] = [
  { id: 'frame', at: [0, 0, 0], size: [400, 400, 20] },
  { id: 'plate', at: [0, 100, 15], size: [60, 60, 10] },
  { id: 'bolt', at: [0, 100, 25], size: [4, 4, 10] },
  { id: 'duct', at: [-100, -100, 40], size: [40, 40, 20] },
  { id: 'fan', at: [-100, -100, 55], size: [30, 30, 10] },
  { id: 'cap', at: [-100, -100, 65], size: [30, 30, 4] },
];
function seamProject(): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'chapter-seams', projectId: 'chapter-seams', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function model(): GraphModel {
  const project = seamProject();
  const g: Graph = emptyGraph('chapter-seams'), problems: Problem[] = [];
  const place = (distance = 10) => ({ kind: 'place', dir: '-z', distance });
  g.joins = ([
    { id: 'frame', verb: 'reference', chapter: 'Fit the plate', parts: [{ occ: ['frame'] }] },
    { id: 'plate', chapter: 'Fit the plate', base: { result: 'frame' }, inputs: [{ part: { occ: ['plate'] }, how: place() }] },
    { id: 'bolt', chapter: 'Bolt the plate', base: { result: 'plate' }, inputs: [{ part: { occ: ['bolt'] }, how: place() }] },
    { id: 'duct', chapter: 'Prepare the duct', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: place() }] },
    { id: 'cap', chapter: 'Cap the duct', base: { result: 'duct' }, inputs: [{ part: { occ: ['cap'] }, how: place() }] },
    { id: 'mount', chapter: 'Mount the duct', base: { result: 'bolt' }, inputs: [{ result: 'cap', how: place(40) }] },
  ] as Json[]).map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(g.joins.filter(j => j.verb !== 'reference').map(j => [j.id, { title: `Work on ${j.id}` }])) };
  return buildModel(project, g);
}
/** Where a step finds an occurrence that is already shown: moved, as a scene the guide and its checks disagree on. */
function displaced(m: GraphModel, join: string, part: string): GraphModel {
  const sm=at(m.samples,0);
  sm.posesBefore=new Map(sm.posesBefore).set(join,new Map(got(sm.posesBefore,join)).set(part,[0,0,50]));
  return m;
}
const jumps = (m: GraphModel): Problem[] => compileGraph(m).errors.filter(e => e.code === 'SCENE_JUMP');

test('the chapters as written compile without a jump, with each scene where the chapter before it left it', () => {
  const m = model();
  assert.deepEqual(m.steps.map(s => s.key), ['js_plate', 'js_bolt', 'js_duct', 'js_cap', 'js_mount']);
  const sm = at(m.samples, 0);
  assert.equal(got(sm.states, 'js_bolt').bench, false, 'the bolt chapter continues the plate in place');
  assert.equal(got(sm.states, 'js_cap').bench, true, 'the cap chapter continues the duct on the bench');
  assert.deepEqual(compileGraph(m).errors, []);
});

test('a part shown in place as a chapter ends cannot be somewhere else as the next chapter starts in place', () => {
  const found = jumps(displaced(model(), 'bolt', 'plate'));
  assert.equal(found.length, 1, 'the seam is refused like a jump inside a chapter');
  assert.equal(found[0]?.join, 'bolt');
});

test('a bench scene on either side of a seam opens on a free cut', () => {
  const m = model(), sm = at(m.samples, 0);
  assert.ok(got(sm.states, 'js_duct').finish.has('duct') && got(sm.states, 'js_cap').start.has('duct'), 'the duct is in sight at both ends of the seam');
  assert.deepEqual(jumps(displaced(m, 'cap', 'duct')), [], 'the bench chapter starts its own scene');
});

function inspectionModel(): GraphModel {
  const base = seamProject(), { occ } = base;
  const samples: Sample[] = ['plain', 'capped'].map(mode => {
    const occIds = new Set([...occ.keys()].filter(id => id !== 'cap' || mode === 'capped'));
    return { key: mode, params: { mode }, family: mode, label: mode, code: mode, evaluation: mode, occIds, seatsHash: mode, stored: true, seat: id => occIds.has(id) ? occ.get(id) : undefined };
  });
  const dataset = 'inspection';
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { inspection: { manifest: 'manifest.json', smartObjects: 'smart.json' } } }));
  fs.writeFileSync(path.join(root, 'smart.json'), JSON.stringify({ descriptors: { belt: { kind: 'belt', states: { loose: {}, routed: {} } } } }));
  const project: Project = { ...base, dataset, projectId: dataset, samples, checkSamples: new Map(samples.map(s => [s.key, s])),
    space: { source: 'declared', axes: [{ id: 'mode', values: ['plain', 'capped'] }], dimensions: [] } };
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = [
    { id: 'belt', verb: 'smart', descriptor: 'belt', initial: 'loose', chapter: 'Inspect' },
    { id: 'first', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['duct', 'fan'] }] },
    { id: 'optional', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['cap'] }] },
    { id: 'again', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['duct'] }] },
    { id: 'route', verb: 'state', chapter: 'Inspect', sets: { belt: 'routed' } },
    { id: 'last', verb: 'inspect', chapter: 'Inspect', parts: [{ occ: ['duct'] }] },
    { id: 'sub', chapter: 'Prepare', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    { id: 'fit', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'sub', how: { kind: 'place', dir: '+z', distance: 30 } }] },
  ].map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(g.joins.filter(j => j.verb !== 'smart').map(j => [j.id, { title: `Work on ${j.id}` }])) };
  return buildModel(project, g);
}

test('skipped inspections and state changes keep the visible pose until the next inspection', () => {
  const m = inspectionModel(), plain = at(m.samples, 0);
  assert.deepEqual([...m.problems, ...m.samples.flatMap(s => s.problems)], []);
  assert.equal(got(plain.states, 'js_optional').active, false);
  assert.equal(got(plain.states, 'js_route').active, true);
  assert.equal(got(plain.states, 'js_route').played, null);
  assert.deepEqual(plain.initialPose('duct'), [0, 0, 30]);
  assert.deepEqual(jumps(m), []);
});

test('a displaced part at the next played inspection is still a jump', () => {
  const found = jumps(displaced(inspectionModel(), 'again', 'duct'));
  assert.ok(found.some(e => e.join === 'again' && e.sample === 'plain'));
});
