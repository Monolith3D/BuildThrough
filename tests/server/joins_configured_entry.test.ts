// A chapter's entry and transitions are written from the configurations that play it. A configuration that plays
// nothing in a bench chapter still carries what it has installed in place (guide.ts keeps that scene for the checks),
// and none of it may reach another configuration's bench lesson. Synthetic boxes stand in for CAD.
//
// Run from the repository root (after the browser build): node tests/server/joins_configured_entry.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-configured-entry-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { compileGraph } = await import('../../server/joins/compile.ts');
const { timelineRecord } = await import('../../server/sequence/stage-timeline.ts');

type Json = Record<string, unknown>;
interface Part { id: string; at: Vec3; size: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.id, name: p.id, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}

// A frame with a cable chain installed in place, then three bench units each mounted on it: a heater duct and its fan
// (only where the heater is selected), a bed plate and its screw, and a panel liner and its screw (everywhere).
const parts: Part[] = [
  { id: 'frame', at: [0, 0, 0], size: [400, 400, 20] },
  { id: 'chain', at: [0, 150, 15], size: [300, 10, 10] },
  { id: 'duct', at: [100, 0, 30], size: [40, 40, 20] },
  { id: 'fan', at: [100, 0, 45], size: [30, 30, 10] },
  { id: 'bedplate', at: [-100, 0, 13], size: [60, 60, 6] },
  { id: 'bedscrew', at: [-100, 0, 19], size: [4, 4, 6] },
  { id: 'liner', at: [0, -100, 13], size: [60, 60, 6] },
  { id: 'linerscrew', at: [0, -100, 19], size: [4, 4, 6] },
];
const HEATER = new Set(['duct', 'fan']);
function project(selections: ('on' | 'off')[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = selections.map(heater => ({ key: `heater=${heater}`, params: { heater }, family: `heater=${heater}`, label: `Heater ${heater}`, code: heater, evaluation: `heater=${heater}`,
    occIds: new Set(parts.map(p => p.id).filter(id => heater === 'on' || !HEATER.has(id))), seatsHash: heater, stored: true, seat: id => occ.get(id) }));
  return { dataset: 'configured-entry', projectId: 'configured-entry', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graph(): Graph {
  const g = emptyGraph('configured-entry'), problems: Problem[] = [];
  const place = (dir: string, distance = 10) => ({ kind: 'place', dir, distance });
  g.joins = ([
    { id: 'frame', verb: 'reference', chapter: 'Frame', parts: [{ occ: ['frame'] }] },
    { id: 'chain', chapter: 'Frame', base: { result: 'frame' }, inputs: [{ part: { occ: ['chain'] }, how: place('-z') }] },
    { id: 'heater', chapter: 'Prepare the heater duct', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: place('-z') }] },
    { id: 'bed', chapter: 'Prepare the heated bed', base: { part: { occ: ['bedplate'] } }, inputs: [{ part: { occ: ['bedscrew'] }, how: place('-z') }] },
    { id: 'liner', chapter: 'Prepare the panel liner', base: { part: { occ: ['liner'] } }, inputs: [{ part: { occ: ['linerscrew'] }, how: place('-z') }] },
    { id: 'mount_heater', chapter: 'Mount', base: { result: 'chain' }, inputs: [{ result: 'heater', how: place('-z', 40) }] },
    { id: 'mount_bed', chapter: 'Mount', base: { result: 'mount_heater' }, inputs: [{ result: 'bed', how: place('-z', 40) }] },
    { id: 'mount_liner', chapter: 'Mount', base: { result: 'mount_bed' }, inputs: [{ result: 'liner', how: place('-z', 40) }] },
  ] as Json[]).map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(g.joins.filter(j => j.verb !== 'reference').map(j => [j.id, { title: `Work on ${j.id}` }])) };
  return g;
}

interface Stage { initial: { visible: string[]; pose: Record<string, number[]> }; segments: Json[] }
type Seq = Parameters<typeof timelineRecord>[0] & { stageOrder: string[]; stageTimelines: Record<string, Stage>; steps: { key: string; stageId: string }[] };
function compile(selections: ('on' | 'off')[]): Seq {
  const model = buildModel(project(selections), graph());
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, [], JSON.stringify(compiled.errors));
  return (compiled.doc as { seq: Seq }).seq;
}
const stageOf = (seq: Seq, label: string): string => must(seq.stageOrder.find(id => (seq.stageTimelines[id] as unknown as { label: string }).label === label), label);
/** What a configuration sees as each step of a chapter starts: the Builder's fold, filtered to the parts it has. */
function seen(seq: Seq, stage: string, heater: 'on' | 'off'): string[][] {
  const has = (k: string) => !k.startsWith('occ|') || heater === 'on' || !HEATER.has(k.slice(4));
  return seq.steps.flatMap((s, i) => s.stageId === stage ? [[...must(timelineRecord(seq, i), `record ${i}`).start.visible].filter(has).sort()] : []);
}

test('a heater bench lesson shows only its own unit when another configuration carries installed parts there', () => {
  const both = compile(['on', 'off']);
  const heater = stageOf(both, 'Prepare the heater duct');
  // The heater-off build plays nothing in this chapter: its frame and cable chain are installed in place, in sight
  // nowhere in it. The heater-on bench enters with the duct alone and the fan arrives into it.
  assert.deepEqual(must(both.stageTimelines[heater], heater).initial.visible, ['occ|duct']);
  assert.deepEqual(seen(both, heater, 'on'), [['occ|duct', 'occ|fan']]);
  const onOnly = compile(['on']);
  assert.deepEqual(both.stageTimelines[heater], onOnly.stageTimelines[stageOf(onOnly, 'Prepare the heater duct')], 'the heater-off carry state writes nothing into the heater chapter');
});

test('bench chapters every configuration plays keep their entries', () => {
  const both = compile(['on', 'off']), onOnly = compile(['on']), offOnly = compile(['off']);
  for (const [label, entry, finish] of [['Prepare the heated bed', 'occ|bedplate', ['occ|bedplate', 'occ|bedscrew']], ['Prepare the panel liner', 'occ|liner', ['occ|liner', 'occ|linerscrew']]] as const) {
    const id = stageOf(both, label);
    assert.deepEqual(must(both.stageTimelines[id], id).initial.visible, [entry], label);
    for (const heater of ['on', 'off'] as const) assert.deepEqual(seen(both, id, heater), [[...finish]], `${label} ${heater}`);
    assert.deepEqual(both.stageTimelines[id], onOnly.stageTimelines[stageOf(onOnly, label)], `${label} as the heater-on build alone writes it`);
    assert.deepEqual(both.stageTimelines[id], offOnly.stageTimelines[stageOf(offOnly, label)], `${label} as the heater-off build alone writes it`);
  }
});

test('a configuration admitted later in a chapter reveals its own scene where its work starts', () => {
  const both = compile(['on', 'off']);
  const mount = stageOf(both, 'Mount');
  const keys = both.steps.filter(s => s.stageId === mount).map(s => s.key);
  assert.deepEqual(keys.slice(0, 2), ['js_mount_heater', 'js_mount_bed']);
  // The heater-off build plays its first mount at the bed: everything installed there is in sight when it starts,
  // and the heater-on build sees the same frame from its first mount on.
  const off = seen(both, mount, 'off'), on = seen(both, mount, 'on');
  assert.ok(['occ|frame', 'occ|chain', 'occ|bedplate', 'occ|bedscrew'].every(k => at(off, 1).includes(k)), JSON.stringify(off));
  assert.ok(['occ|frame', 'occ|chain', 'occ|duct', 'occ|fan'].every(k => at(on, 0).includes(k)), JSON.stringify(on));
});
