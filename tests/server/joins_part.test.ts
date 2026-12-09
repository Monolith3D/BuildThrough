// The `part` read (server/joins/part.ts): everything the guide knows about one part, gathered once. A CAD name answers
// for every occurrence of it, an occurrence id for that one: its facts, configurations, the joins that take or move it,
// the shared values those joins hold and the findings accepted on it, grouped by reason. Nothing is written.
//
// Run from the repository root (after the browser build): node tests/server/joins_part.test.ts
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
import { partIds, partOf } from '../../server/joins/part.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-part-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface List { count: number; items: Json[] }
const listOf = (v: unknown): List => v as List;

interface Part { id: string; name: string; at: Vec3; size: Vec3 }
function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'part', projectId: 'part', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], presentation: Json = {}): Graph {
  const graph = emptyGraph('part'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = presentation;
  return graph;
}

/** Three corners each get an insert, the third from a shared depth. Two findings on the inserts are accepted by one stored citation, which reads as their reason. */
function corners(): { project: Project; graph: Graph } {
  const parts: Part[] = [0, 1, 2].flatMap(i => [
    { id: `corner${i}`, name: 'corner', at: [i * 100, 0, 0] as Vec3, size: [20, 20, 10] as Vec3 },
    { id: `insert${i}`, name: 'insert', at: [i * 100, 0, 6] as Vec3, size: [4, 4, 2] as Vec3 },
  ]);
  const accepted = (i: number): Json => ({ code: 'SWEEP_COLLISION', identity: String(i).repeat(64), decision: 'rul_insert_fit', mover: { occ: `insert${i}`, name: 'insert', path: '' }, other: { occ: `corner${i}`, name: 'corner', path: '' }, phase: 'into the seat', at: { value: 1, unit: 'mm' }, extent: null, extentNote: 'contact begins here' });
  const insert = (id: string, i: number, distance: unknown, acceptances: Json[] = []): Json => ({ id, chapter: 'Prepare', base: { part: { occ: [`corner${i}`] } }, inputs: [{ part: { occ: [`insert${i}`] }, how: { kind: 'place', dir: '+z', distance } }], ...(acceptances.length ? { intent: { acceptances } } : {}) });
  const graph = graphOf([insert('first', 0, 10, [accepted(0)]), insert('second', 1, 10, [accepted(1)]), insert('third', 2, { var: 'insert_depth' })], { steps: { first: { title: 'Heat-set the first corner' } } });
  graph.vars = { insert_depth: { type: 'distance', value: 12, why: 'every insert starts clear of its corner' } };
  return { project: design(parts), graph };
}

test('a CAD name answers for every occurrence: configurations, the joins that take and move it, shared values and accepted findings', () => {
  const { project, graph } = corners();
  const before = JSON.stringify(graph);
  const ids = partIds(project, 'insert');
  assert.deepEqual(ids, ['insert0', 'insert1', 'insert2']);
  const answer = partOf(buildModel(project, graph), graph, ids);
  assert.equal(answer['part'], 'insert');
  assert.equal(listOf(answer['occurrences']).count, 3);
  assert.deepEqual(answer['configurations'], [{ sample: 'one', code: 'one', count: 3 }]);
  const joins = listOf(answer['joins']).items;
  assert.deepEqual(joins.map(j => j['join']).sort(), ['first', 'second', 'third']);
  const first = must(joins.find(j => j['join'] === 'first'), 'first');
  assert.equal(first['title'], 'Heat-set the first corner');
  assert.deepEqual(first['roles'], ['input', 'moves']);
  assert.deepEqual(listOf(answer['vars']).items, [{ join: 'third', path: 'inputs[0].how.distance', var: 'insert_depth', type: 'distance', value: 12, why: 'every insert starts clear of its corner' }]);
  assert.deepEqual(listOf(answer['acceptances']).items, [{ reason: 'rul_insert_fit', code: 'SWEEP_COLLISION', with: 'corner', phases: ['into the seat'], findings: 2, joins: ['first', 'second'] }]);
  assert.match(String(answer['reading']), /rul_insert_fit x2/);
  assert.equal(JSON.stringify(graph), before, 'a read writes nothing');
});

test('an occurrence id answers for that occurrence, and the part it is built on sees the joins that build on it', () => {
  const { project, graph } = corners();
  const one = partOf(buildModel(project, graph), graph, partIds(project, 'occ|insert2'));
  assert.equal(listOf(one['occurrences']).count, 1);
  assert.deepEqual(listOf(one['joins']).items.map(j => j['join']), ['third']);
  assert.equal(listOf(one['acceptances']).count, 0);
  const corner = partOf(buildModel(project, graph), graph, partIds(project, 'corner'));
  assert.ok(listOf(corner['joins']).items.every(j => (j['roles'] as string[]).includes('base')), JSON.stringify(corner['joins']));
  assert.deepEqual(partIds(project, 'nothing*'), []);
});

test('a join built on a result that holds the part sees it, and facts are each occurrence\'s own', () => {
  const { project, graph } = corners();
  const extra: Part = { id: 'cap0', name: 'cap', at: [0, 0, 12], size: [6, 6, 2] };
  project.occ.set(extra.id, occurrence(extra));
  for (const s of project.samples) s.occIds.add(extra.id);
  const problems: Problem[] = [];
  graph.joins.push(must(normalizeJoin({ id: 'onto', chapter: 'Prepare', base: { result: 'first' }, inputs: [{ part: { occ: ['cap0'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }, problems), 'join'));
  assert.deepEqual(problems, []);
  // Fasteners point their own ways, one insert is a threaded insert with its leading radius, one corner is named a spring.
  const insert = (id: string) => must(project.occ.get(id), id);
  insert('insert0').fastener = { axis: [0, 0, 1], head: [0, 0, 1] };
  insert('insert1').fastener = { axis: [0, 0, -1], head: [0, 0, -1] };
  insert('insert2').fastener = { axis: [0, 0, 1], head: [0, 0, 1] };
  insert('insert0').directional = { axis: [0, 0, 1], trailing: [0, 0, 1], leadingRadius: 2.15 };
  insert('corner0').deflection = { kind: 'spring-named', into: null };
  const inserts = partOf(buildModel(project, graph), graph, partIds(project, 'insert'));
  const facts = inserts['facts'] as Json;
  assert.deepEqual((facts['fastener'] as Json[]).map(f => [f['value'], f['count']]), [[{ axis: [0, 0, 1], head: [0, 0, 1] }, 2], [{ axis: [0, 0, -1], head: [0, 0, -1] }, 1]]);
  assert.deepEqual((facts['directional'] as Json[])[0]?.['value'], { axis: [0, 0, 1], trailing: [0, 0, 1], leadingRadius: 2.15 });
  const first = partOf(buildModel(project, graph), graph, partIds(project, 'occ|insert0'));
  assert.ok(listOf(first['joins']).items.some(j => j['join'] === 'onto' && (j['roles'] as string[]).includes('base')), JSON.stringify(first['joins']));
  const corner = partOf(buildModel(project, graph), graph, partIds(project, 'occ|corner0'));
  assert.equal((corner['facts'] as Json)['deflection'], null, 'a spring inferred from its name is not a declared exemption');
  assert.match(String((corner['facts'] as Json)['inferredSpring']), /excuse nothing/);
  assert.match(String(corner['reading']), /Named a spring, not declared/);
});

test('placements group a name\'s occurrences in one unit by the shaft they sit on, with the selector and side that pick each', () => {
  // A corner unit: two bearings on a standoff, one at each end of a pin, and one pressed into the plate on no shaft.
  const parts: Part[] = [
    { id: 'plate', name: 'plate', at: [10, 0, -5], size: [60, 30, 6] },
    { id: 'standoff', name: 'standoff', at: [0, 0, 10], size: [5, 5, 30] },
    { id: 'pin', name: 'pin', at: [20, 0, 10], size: [5, 5, 36] },
    { id: 'b1', name: 'bearing', at: [0, 0, 13], size: [15, 15, 4] },
    { id: 'b2', name: 'bearing', at: [0, 0, 19], size: [15, 15, 4] },
    { id: 'p1', name: 'bearing', at: [20, 0, -6], size: [15, 15, 4] },
    { id: 'p2', name: 'bearing', at: [20, 0, 26], size: [15, 15, 4] },
    { id: 'pocket', name: 'bearing', at: [35, 0, -5], size: [15, 15, 4] },
  ];
  const project = design(parts);
  for (const occ of project.occ.values()) { occ.path = ['Assembly', 'Corner:1', occ.occId]; occ.scope = ['assembly', 'corner']; }
  const graph = graphOf([]);
  const read = partOf(buildModel(project, graph), graph, partIds(project, 'bearing'), undefined, project.samples);
  const [unit] = read['placements'] as Json[];
  assert.equal(unit?.['unit'], 'Assembly > Corner:1');
  const groups = unit?.['groups'] as Json[];
  const on = (shaft: string) => must(groups.find(g => g['shaft'] === shaft), shaft);
  assert.deepEqual((on('standoff')['occurrences'] as Json[]).map(o => o['occ']), ['b1', 'b2']);
  assert.deepEqual(on('standoff')['select'], { carrier: { name: 'standoff', in: ['Assembly', 'Corner'] }, stack: { name: 'bearing', in: ['Assembly', 'Corner'] } });
  assert.equal(on('standoff')['sides'], undefined, 'both on one side of the standoff centre');
  assert.deepEqual((on('pin')['sides'] as Json[]).map(s => [s['side'], s['occurrences']]), [['base:+z', ['p2']], ['base:-z', ['p1']]]);
  assert.deepEqual(groups.find(g => g['within'] === 'plate')?.['occurrences'], ['pocket']);
});
