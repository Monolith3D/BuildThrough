// The `uses` read (server/joins/uses.ts): what a join shares with the rest of the guide. Work doing the same job is
// matched by verb and the CAD bodies it moves, never by names, its values split into equal and different, camera links
// are found both ways, lists are paged, and nothing is written. Synthetic boxes stand in for CAD.
//
// Run from the repository root (after the browser build): node tests/server/joins_uses.test.ts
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
import { usesOf } from '../../server/joins/uses.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-uses-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface Row { join: string; input?: number; value?: unknown; proof?: string; from?: string; to?: string; transform?: string }
interface Page { count: number; items: Row[]; next?: number }
const pageOf = (v: unknown): Page => v as Page;
const fieldOf = (answer: Json, name: string): Json => must((answer['fields'] as Json[]).find(f => f['field'] === name), name);
const joinsOf = (v: unknown): string[] => pageOf(v).items.map(r => r.join);

interface Part { id: string; name: string; at: Vec3; size: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'uses', projectId: 'uses', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], presentation: Json = {}): Graph {
  const graph = emptyGraph('uses'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = presentation;
  return graph;
}

/** Four corners: three get the same insert (two from 10 mm, one from 25 mm), the fourth a different body. */
function corners(): { project: Project; graph: Graph } {
  const parts: Part[] = [0, 1, 2, 3].flatMap(i => [
    { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 20, 10] as Vec3 },
    { id: `insert${i}`, name: i === 3 ? 'bolt' : 'insert', at: [i * 100, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const insert = (id: string, i: number, distance: number): Json => ({ id, chapter: 'Prepare', base: { part: { occ: [`corner${i}`] } }, inputs: [{ part: { occ: [`insert${i}`] }, how: { kind: 'place', dir: '+z', distance } }] });
  return { project: design(parts), graph: graphOf([insert('left', 0, 10), insert('right', 1, 10), insert('other', 2, 25), insert('odd', 3, 10)], {
    steps: { left: { title: 'Left', camera: { view: 'FRONT+RIGHT+TOP', zoom: 0.9, reason: 'Insert side faces the reader' } }, right: { title: 'Right', camera: { orientationLink: { join: 'left', transform: 'mirror-yz' } } } },
  }) };
}

test('a join sees the same field on work doing the same job, equal and different, and its camera links both ways', () => {
  const { project, graph } = corners();
  const before = JSON.stringify(graph);
  const left = usesOf(buildModel(project, graph), graph, { join: 'left' });
  const distance = fieldOf(left, 'inputs[0].how.distance');
  assert.equal(distance['value'], 10);
  assert.equal(distance['authored'], true);
  assert.deepEqual(joinsOf(distance['sameValueOn']), ['right']);
  assert.deepEqual(pageOf(distance['differentOn']).items.map(r => [r.join, r.value]), [['other', 25]]);
  // A different body at the same seat is other work, whatever its join is called.
  assert.ok(![...joinsOf(distance['sameValueOn']), ...joinsOf(distance['differentOn'])].includes('odd'));
  assert.deepEqual(pageOf(left['candidates']).items.map(c => [c.join, c.proof]), [['right', 'unproven'], ['other', 'unproven']]);
  assert.equal(fieldOf(left, 'camera.view')['source'], 'join');
  assert.deepEqual(pageOf(left['linkedFrom']).items, [{ from: 'right', to: 'left', transform: 'mirror-yz' }]);
  assert.deepEqual(usesOf(buildModel(project, graph), graph, { join: 'right' })['linksTo'], [{ from: 'right', to: 'left', transform: 'mirror-yz' }]);
  assert.equal(JSON.stringify(graph), before, 'a read writes nothing');
});

test('without a join, groups of the same work come first where their values disagree, a page at a time', () => {
  const { project, graph } = corners();
  const all = usesOf(buildModel(project, graph), graph, {});
  const first = must((all['groups'] as { items: Json[] }).items[0], 'first group');
  assert.equal(first['kind'], 'input');
  assert.equal(first['agree'], false);
  assert.deepEqual(first['values'], { 'how.distance': [10, 25], 'how.dir': ['+z'] });
  assert.deepEqual(joinsOf(first['members']), ['left', 'right', 'other']);
  const paged = usesOf(buildModel(project, graph), graph, { join: 'left', limit: 1 });
  assert.equal(pageOf(paged['candidates']).count, 2);
  assert.equal(pageOf(paged['candidates']).items.length, 1);
  assert.equal(pageOf(paged['candidates']).next, 1);
  assert.deepEqual(joinsOf(usesOf(buildModel(project, graph), graph, { join: 'left', limit: 1, cursor: 1 })['candidates']), ['other']);
});

test('identical instances of one join are a proven class, and say so', () => {
  const parts: Part[] = [0, 1].flatMap(i => [
    { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 20, 10] as Vec3 },
    { id: `insert${i}`, name: 'insert', at: [i * 100, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const graph = graphOf([{ id: 'prep', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }]);
  const prep = usesOf(buildModel(design(parts), graph), graph, { join: 'prep' });
  assert.deepEqual(prep['classes'], [{ instances: ['prep#0', 'prep#1'], proof: 'repeat.ts witness' }]);
});

test('agreement is one comparison over every field, near-equal values agree in both views, and secondary lists never page', () => {
  const { project, graph } = corners();
  // The same inserts at one distance, two zooms 0.02 apart (one convention) and two rest faces (two).
  graph.joins = graph.joins.map(j => j.id === 'other' ? { ...j, inputs: (j.inputs ?? []).map(i => ({ ...i, how: { ...i.how, distance: 10 } })) } : j);
  graph.joins = graph.joins.map(j => j.id === 'left' ? { ...j, rests: { face: 'LEFT' as const, reason: 'Mouth up' } } : j.id === 'right' ? { ...j, rests: { face: 'RIGHT' as const, reason: 'Mouth up' } } : j);
  graph.presentation = { steps: { left: { camera: { zoom: 0.9, reason: 'x' } }, right: { camera: { zoom: 0.92, reason: 'x' } }, other: { camera: { zoom: 0.92, reason: 'x' } } } };
  const model = buildModel(project, graph);
  const groups = (usesOf(model, graph, {})['groups'] as { items: Json[] }).items;
  const joinGroup = must(groups.find(g => g['kind'] === 'join'), 'join group');
  assert.equal(joinGroup['agree'], false, 'two rest faces are two conventions though the zooms agree');
  assert.deepEqual((joinGroup['values'] as Json)['rests.face'], ['LEFT', 'RIGHT']);
  const inputGroup = must(groups.find(g => g['kind'] === 'input'), 'input group');
  assert.equal(inputGroup['agree'], true);
  const zoom = fieldOf(usesOf(model, graph, { join: 'left' }), 'camera.zoom');
  assert.deepEqual(joinsOf(zoom['sameValueOn']), ['right', 'other'], 'the join view agrees with the project view');
  const paged = usesOf(model, graph, { join: 'left', limit: 1 });
  const sameValue = fieldOf(paged, 'camera.zoom')['sameValueOn'] as Json;
  assert.equal(sameValue['next'], undefined, 'only the main list takes a cursor');
  assert.equal(sameValue['truncated'], true);
});

test('the same moving bodies are the same job however inputs divide them', () => {
  const parts: Part[] = [0, 1].flatMap(i => [
    { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 20, 10] as Vec3 },
    { id: `insertA${i}`, name: 'insert', at: [i * 100 - 5, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
    { id: `insertB${i}`, name: 'insert', at: [i * 100 + 5, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const graph = graphOf([
    { id: 'together', chapter: 'Prepare', base: { part: { occ: ['corner0'] } }, inputs: [{ part: { occ: ['insertA0', 'insertB0'] }, how: { kind: 'place', dir: '+z', distance: 10 }, together: true }] },
    { id: 'apart', chapter: 'Prepare', base: { part: { occ: ['corner1'] } }, inputs: [{ part: { occ: ['insertA1'] }, how: { kind: 'place', dir: '+z', distance: 10 } }, { part: { occ: ['insertB1'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
  ]);
  assert.deepEqual(joinsOf(usesOf(buildModel(design(parts), graph), graph, { join: 'together' })['candidates']), ['apart']);
});

test('agreement does not depend on the order of the members', () => {
  const { project, graph } = corners();
  graph.joins = graph.joins.map(j => j.id === 'other' ? { ...j, inputs: (j.inputs ?? []).map(i => ({ ...i, how: { ...i.how, distance: 10 } })) } : j);
  const verdict = (zooms: Record<string, number>): unknown => {
    graph.presentation = { steps: Object.fromEntries(Object.entries(zooms).map(([id, zoom]) => [id, { camera: { zoom, reason: 'x' } }])) };
    const groups = (usesOf(buildModel(project, graph), graph, {})['groups'] as { items: Json[] }).items;
    return must(groups.find(g => g['kind'] === 'join'), 'join group')['agree'];
  };
  // 0.86 and 0.94 are two conventions, wherever the 0.90 between them stands.
  assert.equal(verdict({ left: 0.9, right: 0.94, other: 0.86 }), false);
  assert.equal(verdict({ left: 0.86, right: 0.9, other: 0.94 }), false);
  assert.equal(verdict({ left: 0.9, right: 0.92, other: 0.88 }), true);
});

test('uses resolves a chapter camera mirror plane var to its plane', () => {
  const authored = { ...emptyGraph('uses'), joins: [{ id: 'one', verb: 'join', chapter: 'Frame', base: { part: { occ: ['a'] } }, inputs: [] }], presentation: { chapters: { Frame: { camera: { view: { var: 'side', mirror: { var: 'flip' } } } } } } } as unknown as Graph;
  authored.vars = { side: { type: 'view', value: 'FRONT', why: 'the open side' }, flip: { type: 'plane', value: 'YZ', why: 'the far side mirrors it' } };
  const resolved = structuredClone(authored);
  must(resolved.presentation.chapters?.['Frame']?.camera, 'camera').view = 'BACK';
  const model = { graph: resolved, samples: [], project: { checkSamples: new Map() } } as unknown as ReturnType<typeof buildModel>;
  const users = (usesOf(model, authored, { var: 'flip' })['users'] as { items: unknown[] }).items;
  assert.deepEqual(users, [{ chapter: 'Frame', field: 'camera.view.mirror', resolves: 'YZ' }]);
});
