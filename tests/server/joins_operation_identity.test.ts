import { displacedOf, presentOf } from '../../server/joins/operations.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { at, got, must } from '../../server/checked.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { acceptedPhysicalIssue, physicalIssues, proofOf, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import type { Graph } from '../../server/joins/model.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import { PartSet, sharingParts } from '../../server/joins/part_set.ts';
import { Timeline } from '../../server/joins/timeline.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'operation-identity-'));
process.env['JOINS_STORE_DIR'] = root;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const project = await loadProject('enclosure');
const graph: Graph = { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, positions: {}, presentation: {}, joins: [
  { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] },
  { id: 'sheet', verb: 'given', parts: [{ name: '*_back_sheet' }] },
  { id: 'fit', verb: 'join', base: { result: 'frame' }, inputs: [{ result: 'sheet', how: { kind: 'place', dir: '-y', distance: 100 } }] },
] };
function fixture() {
  const model = buildModel({ ...project }, structuredClone(graph));
  const sm = must(model.samples.find(s => s.sample === project.checkSamples.get(s.sample.family) && s.sample.label.startsWith('FI')), 'fixture value');
  const catalog: Catalog = { key: 'fixture', solids: new Map(), missing: new Map() };
  for (const id of sm.sample.occIds) {
    const seat = sm.sample.seat(id);
    if (seat) catalog.solids.set(id, [{ hash: id, world: seat.world, box: seat.box }]);
  }
  const made = at(got(sm.operations, 'fit'), 0), op = Object.assign(made, { present: [...presentOf(made)], displaced: displacedOf(made) });
  got(sm.operations, 'fit').push({ ...structuredClone(op), key: 'sibling' });
  const issue = (where = 14.01) => {
    const piece = at(testing.piecesOf(op), 0);
    const key = must(testing.keyOf(project, sm, catalog, op, piece.movers), 'fixture value');
    assert.ok(key.partners.length);
    writeAnswer('enclosure', key.key, { status: 'collision', probes: 1, findings: [{ m: 0, p: 0, phase: 0, at: where }], seat: [], deflection: [], thread: [], contact: [], excusedNames: [], order: key.order });
    return must(physicalIssues(proofOf(project, model, new Map(), s => s === sm ? catalog : null)).find(i => i.operation === op.key), 'fixture value');
  };
  return { model, sm, catalog, op, issue };
}

test('sibling route changes preserve the finding while the motion of the join is measured afresh', () => {
  const f = fixture(), before = f.issue();
  at(at(got(f.sm.operations, 'fit'), 1).phases, 0).from.offset[1] -= 25;
  const after = f.issue();
  assert.notDeepEqual(after.motionKeys, before.motionKeys);
  assert.equal(after.identity, before.identity);
});

test('a scoped acceptance survives a sibling edit and refuses a changed contact', () => {
  const f = fixture(), before = f.issue();
  at(f.model.graph.joins, 2).intent = { acceptances: [{ code: before.code as 'SWEEP_COLLISION', identity: before.identity, reason: 'The sheet seats against the frame by design.' }] };
  at(at(got(f.sm.operations, 'fit'), 1).phases, 0).from.offset[1] -= 25;
  assert.equal(acceptedPhysicalIssue(f.model, f.issue())?.reason, 'The sheet seats against the frame by design.');
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue(f.model, f.issue()), null);
});

test('own route, receiver state, solids, facts and permissions each invalidate the finding', () => {
  const mutations = [
    (f: ReturnType<typeof fixture>) => { at(f.op.phases, 0).from.offset[1] -= 1; },
    (f: ReturnType<typeof fixture>) => { f.op.displaced.push([at(f.op.present, 0), [1, 0, 0]]); },
    (f: ReturnType<typeof fixture>) => { at(got(f.catalog.solids, at(f.op.present, 0)), 0).hash += '-changed'; },
    (f: ReturnType<typeof fixture>) => { at(f.op.phases, 0).permits.thread = !at(f.op.phases, 0).permits.thread; },
    (f: ReturnType<typeof fixture>) => { f.op.rotations = new Map([[at(f.op.present, 0), { matrix: [[1,0,0,1],[0,1,0,0],[0,0,1,0],[0,0,0,1]], pivot: [0,0,0], part: at(f.op.present, 0), local: [0,0,0] }]]); },
  ];
  for (const mutate of mutations) {
    const f = fixture(), before = f.issue();
    mutate(f);
    assert.notEqual(f.issue().identity, before.identity);
  }
  const f = fixture(), before = f.issue(), id = at(f.op.present, 0), fact = must(project.occ.get(id), 'fixture value');
  try { project.occ.set(id, { ...fact, name: fact.name + ' changed' }); assert.notEqual(f.issue().identity, before.identity); }
  finally { project.occ.set(id, fact); }
});

test('a rotation of a part the operation does not read leaves its finding standing', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  const before = f.issue();
  // A part elsewhere in the build is turned (another join's nut corrected): not an input of this operation.
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  const after = f.issue();
  assert.equal(after.identity, before.identity, 'the unchanged contact keeps its identity');
  // Turning a part the operation reads is a new finding.
  f.op.rotations = new Map([...(f.op.rotations ?? []), [at(f.op.present, 0), { ...turned, part: at(f.op.present, 0) }]]);
  assert.notEqual(f.issue().identity, before.identity);
});

test('the streamed operation identity is the hash of the whole record it always was, with the turns of the parts it reads', async () => {
  const { operationIdentity } = await import('../../server/joins/geometry.ts');
  const { ownRotations } = await import('../../server/joins/operations.ts');
  const crypto = await import('node:crypto');
  const { CHECKER_VERSION } = await import('../../server/joins/geometry.ts');
  const f = fixture();
  // The identity as it was written before it streamed: physicalJson of the whole record, hashed.
  const json = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v instanceof Map ? [...v].sort(([a], [b]) => String(a).localeCompare(String(b))) : v instanceof Set ? [...v].sort() : v);
  // A seat or occurrence as an identity reads it: without its directional fact.
  const facts = <T extends object>(value: T | undefined): T | undefined => value && 'directional' in value ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'directional')) as T : value;
  const reference = (op: Parameters<typeof ownRotations>[0]): string => crypto.createHash('sha256').update(json({
    version: 'operation-finding-1', checker: CHECKER_VERSION, family: f.sm.sample.family, config: f.sm.sample.key, op: ownRotations(op),
    motionKeys: testing.piecesOf(op).map(piece => testing.keyOf(project, f.sm, f.catalog, op, piece.movers)?.key ?? null),
    parts: [...new Set([...op.movers, ...op.present])].sort().map(id => ({ id, seat: facts(f.sm.sample.seat(id)), facts: facts(project.occ.get(id)), solids: f.catalog.solids.get(id), missing: f.catalog.missing.get(id), connections: project.connectionsOf.get(id) ?? [] })),
  })).digest('hex');
  f.op.rotations = new Map([[at(f.op.present, 0), { matrix: [[1,0,0,1],[0,1,0,0],[0,0,1,0],[0,0,0,1]], pivot: [0,0,0], part: at(f.op.present, 0), local: [0,0,0] }]]);
  f.catalog.missing.set(at(f.op.present, 1), 'not in the source');
  for (const op of got(f.sm.operations, 'fit')) assert.equal(operationIdentity(project, f.sm, f.catalog, op), reference(op));
  // Through proofOf, where each part is serialized once for the family: the same identity.
  assert.equal(f.issue().operationIdentity, reference(f.op));
});

test('a timeline reads back like the map it replaces at every snapshot, and part sets like sets', () => {
  let seed = 7;
  const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const timeline = new Timeline<number>(), map = new Map<string, number>(), views: [ReadonlyMap<string, number>, [string, number][]][] = [];
  for (let k = 0; k < 3000; k++) {
    const key = `k${rnd(12)}`, op = rnd(10);
    if (op < 6) { timeline.set(key, op); map.set(key, op); } else if (op < 9) { timeline.delete(key); map.delete(key); } else { timeline.clear(); map.clear(); }
    if (!rnd(5)) views.push([timeline.view(), [...map]]);
    assert.deepEqual([...timeline], [...map]);
  }
  for (const [view, was] of views) { assert.deepEqual([...new Map(view)], was); assert.equal(view.size, was.length); for (const [key, value] of was) assert.equal(view.get(key), value); }
  const parts = new PartSet(['b', 'a', 'b', 'c']);
  assert.deepEqual([...parts], ['b', 'a', 'c']);
  assert.deepEqual([parts.size, parts.has('a'), parts.has('d'), JSON.stringify(parts)], [3, true, false, '{}']);
  sharingParts(() => assert.equal(PartSet.of(['x', 'y']), PartSet.of(['x', 'y'])));
  assert.notEqual(PartSet.of(['x', 'y']), PartSet.of(['x', 'y']));
});

test('a part set built while another is still reading its parts keeps both exact, and a throwing reader leaves none behind', () => {
  sharingParts(() => {
    const inners: PartSet[] = [];
    const outer = PartSet.of((function* () {
      yield 'a';
      inners.push(PartSet.of(['b', 'c']));
      inners.push(PartSet.of(['a']).union(PartSet.of(['z'])));
      inners.push(PartSet.of(['a', 'q']).without(['q']));
      yield 'd';
    })());
    assert.deepEqual([...outer].sort(), ['a', 'd']);
    assert.deepEqual(inners.map(s => [...s].sort()), [['b', 'c'], ['a', 'z'], ['a']]);
    const base = PartSet.of(['a', 'b', 'c', 'd']);
    const trimmed = base.without((function* () { yield 'b'; assert.deepEqual([...PartSet.of(['c', 'n'])].sort(), ['c', 'n']); yield 'd'; })());
    assert.deepEqual([...trimmed].sort(), ['a', 'c']);
    assert.throws(() => PartSet.of((function* () { yield 'e'; PartSet.of((function* () { yield 'f'; throw new Error('inner'); })()); })()), /inner/);
    assert.deepEqual([...PartSet.of(['g'])], ['g']);
    assert.deepEqual([...PartSet.of((function* () { yield 'h'; assert.deepEqual([...PartSet.of(['i'])], ['i']); })())], ['h']);
  });
});

test('an interned part set exposes its words read only', () => {
  sharingParts(() => {
    const set = PartSet.of(['a', 'b']);
    const writeWords = (): void => {
      // @ts-expect-error the backing words are read only at the public boundary
      set.words[0] = 0;
    };
    assert.equal(typeof writeWords, 'function');
    assert.equal(PartSet.of(['b', 'a']), set);
    assert.deepEqual([...set], ['a', 'b']);
  });
});
