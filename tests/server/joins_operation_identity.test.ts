import { displacedOf, presentOf } from '../../server/joins/operations.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { at, got, must } from '../../server/checked.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { acceptanceLookup, acceptedPhysicalIssue, physicalIssues, proofOf, testing, type PhysicalIssue } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { commitGraph, readGraph, storePaths, writeOutput } from '../../server/joins/store.ts';
import type { Graph } from '../../server/joins/model.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import { PartSet, sharingParts } from '../../server/joins/part_set.ts';
import { Timeline } from '../../server/joins/timeline.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'operation-identity-'));
process.env['JOINS_STORE_DIR'] = root;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'deflections.json');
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
const seenBefore = (model: GraphModel, ...issues: PhysicalIssue[]) => ({ ...acceptanceLookup(model), witnesses: () => testing.byName(issues) });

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
  assert.equal(acceptedPhysicalIssue(f.model, f.issue())?.acceptance.reason, 'The sheet seats against the frame by design.');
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

test('legacy acceptance requires the same scoped finding and survives a history read without graph edits', () => {
  const f = fixture(), before = f.issue(), earliest = testing.earliestName(before);
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: 'SWEEP_COLLISION', identity: earliest, decision: 'sanction' }] };
  const untouched = JSON.stringify(at(f.model.graph.joins, 2).intent);
  assert.ok(acceptedPhysicalIssue(f.model, before, seenBefore(f.model, before)));
  at(at(got(f.sm.operations, 'fit'), 1).phases, 0).from.offset[1] -= 25;
  const after = f.issue();
  assert.equal(acceptedPhysicalIssue(f.model, after), null, 'an acceptance alone cannot bridge a legacy hash');
  const accepted = acceptedPhysicalIssue(f.model, after, seenBefore(f.model, before));
  assert.deepEqual(accepted?.acceptanceEvidence, before);
  assert.equal(acceptedPhysicalIssue(f.model, f.issue(15), seenBefore(f.model, before)), null);
  writeOutput(storePaths('enclosure').graph, f.model.graph);
  commitGraph('enclosure', 1, current => current, { physical: { accepted: [{ ...after, acceptanceEvidence: must(accepted, 'accepted finding').acceptanceEvidence }] } });
  const reopened = { ...f.model, graph: readGraph('enclosure') };
  assert.ok(acceptedPhysicalIssue(reopened, after));
  assert.equal(JSON.stringify(at(reopened.graph.joins, 2).intent), untouched);
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue(reopened, f.issue(), seenBefore(reopened, before)), null, 'changed own motion cannot inherit the acceptance');
  fs.rmSync(storePaths('enclosure').history);
  assert.equal(acceptedPhysicalIssue(reopened, after), null, 'missing evidence fails closed');
});

test('a stored acceptance still names its finding once lowering held tilted excuses a bounded flexure', () => {
  const f = fixture();
  // The operation as it was checked before: a leg lowered held tilted that excused nothing.
  const leg = at(f.op.phases, 0);
  leg.label = 'lowered, held tilted';
  leg.permits = { seat: false, deflection: false, thread: false };
  const before = f.issue();
  assert.deepEqual(testing.olderNamesOf(before), [], 'nothing to bridge before the change');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: before.code as 'SWEEP_COLLISION', identity: before.identity, decision: 'sanction' }] };
  // The same leg now excuses a declared flexure within its bound: the operation, and so the finding, has a new identity.
  leg.permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
  const after = f.issue();
  assert.notEqual(after.identity, before.identity);
  assert.ok(testing.olderNamesOf(after).includes(before.identity), 'the finding remembers the identity it had');
  assert.ok(acceptedPhysicalIssue(f.model, after), 'its stored acceptance still accepts it');
  // A changed contact is a new finding, bridged or not.
  leg.from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue(f.model, f.issue()), null);
});

test('a legacy acceptance whose witness was measured before lowering excused a flexure still accepts the same finding', () => {
  const f = fixture();
  const leg = at(f.op.phases, 0);
  leg.label = 'lowered, held tilted';
  leg.permits = { seat: false, deflection: false, thread: false };
  const before = f.issue(), earliest = testing.earliestName(before);
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: 'SWEEP_COLLISION', identity: earliest, decision: 'sanction' }] };
  assert.ok(acceptedPhysicalIssue(f.model, before, seenBefore(f.model, before)), 'accepted by its witness before the change');
  leg.permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
  const after = f.issue();
  assert.ok(testing.olderNamesOf(after).includes(before.identity));
  assert.deepEqual(acceptedPhysicalIssue(f.model, after, seenBefore(f.model, before))?.acceptanceEvidence, before, 'the witness names the finding by the identity it had');
  assert.equal(acceptedPhysicalIssue(f.model, f.issue(15), seenBefore(f.model, before)), null, 'a changed contact is not bridged');
});

test('a rotation of a part the operation does not read leaves its finding standing, and one stored before still accepts it', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  const before = f.issue();
  // A part elsewhere in the build is turned (another join's nut corrected): not an input of this operation.
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  const after = f.issue();
  assert.equal(after.identity, before.identity, 'the unchanged contact keeps its identity');
  // An acceptance stored when every rotation of the build was read still names it.
  const legacy = must(testing.olderNamesOf(after)[0], 'the identity it had with every rotation');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: after.code as 'SWEEP_COLLISION', identity: legacy, decision: 'sanction' }] };
  assert.ok(acceptedPhysicalIssue(f.model, after));
  // Turning a part the operation reads is a new finding.
  f.op.rotations = new Map([...(f.op.rotations ?? []), [at(f.op.present, 0), { ...turned, part: at(f.op.present, 0) }]]);
  assert.notEqual(f.issue().identity, before.identity);
});

test('an acceptance bound through an earlier identity outlives later unrelated edits, from the write before and from history', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  const bound = f.issue();
  const legacy = must(testing.olderNamesOf(bound)[0], 'the identity it had with every rotation');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: bound.code as 'SWEEP_COLLISION', identity: legacy, decision: 'sanction' }] };
  const first = must(acceptedPhysicalIssue(f.model, bound), 'accepted through its earlier identity');
  assert.deepEqual(first.acceptanceEvidence, { ...bound, formerIdentities: testing.olderNamesOf(bound) }, 'the finding itself is the witness');
  // Another part elsewhere is turned: the every-rotation identity moves on, the finding does not.
  f.op.rotations = new Map([...f.op.rotations, ['farther', { ...turned, part: 'farther' }]]);
  const later = f.issue();
  assert.equal(later.identity, bound.identity);
  assert.ok(!testing.olderNamesOf(later).includes(legacy));
  assert.equal(acceptedPhysicalIssue(f.model, later), null, 'nothing binds it without a witness');
  assert.ok(acceptedPhysicalIssue(f.model, later, seenBefore(f.model, must(first.acceptanceEvidence, 'its witness'))), 'the write before it is the witness');
  // A reload reads the witness its write kept.
  writeOutput(storePaths('enclosure').graph, f.model.graph);
  commitGraph('enclosure', readGraph('enclosure').rev, current => current, { physical: { accepted: [{ ...bound, acceptanceEvidence: first.acceptanceEvidence }] } });
  assert.ok(acceptedPhysicalIssue({ ...f.model, graph: readGraph('enclosure') }, later), 'history is the witness');
  // A changed contact is still a new finding.
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue({ ...f.model, graph: readGraph('enclosure') }, f.issue(), seenBefore({ ...f.model, graph: readGraph('enclosure') }, bound)), null);
});

test('the streamed operation identity is the hash of the whole record it always was, in both rotation ways', async () => {
  const { operationIdentity } = await import('../../server/joins/geometry.ts');
  const { ownRotations } = await import('../../server/joins/operations.ts');
  const crypto = await import('node:crypto');
  const { CHECKER_VERSION } = await import('../../server/joins/geometry.ts');
  const f = fixture();
  // The identity as it was written before it streamed: physicalJson of the whole record, hashed.
  const json = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v instanceof Map ? [...v].sort(([a], [b]) => String(a).localeCompare(String(b))) : v instanceof Set ? [...v].sort() : v);
  // A seat or occurrence as an identity reads it: without its directional fact.
  const facts = <T extends object>(value: T | undefined): T | undefined => value && 'directional' in value ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'directional')) as T : value;
  const reference = (op: Parameters<typeof ownRotations>[0], everyRotation: boolean): string => crypto.createHash('sha256').update(json({
    version: 'operation-finding-1', checker: CHECKER_VERSION, family: f.sm.sample.family, config: f.sm.sample.key, op: everyRotation ? op : ownRotations(op),
    motionKeys: testing.piecesOf(op).map(piece => testing.keyOf(project, f.sm, f.catalog, op, piece.movers)?.key ?? null),
    parts: [...new Set([...op.movers, ...op.present])].sort().map(id => ({ id, seat: facts(f.sm.sample.seat(id)), facts: facts(project.occ.get(id)), solids: f.catalog.solids.get(id), missing: f.catalog.missing.get(id), connections: project.connectionsOf.get(id) ?? [] })),
  })).digest('hex');
  f.op.rotations = new Map([[at(f.op.present, 0), { matrix: [[1,0,0,1],[0,1,0,0],[0,0,1,0],[0,0,0,1]], pivot: [0,0,0], part: at(f.op.present, 0), local: [0,0,0] }]]);
  f.catalog.missing.set(at(f.op.present, 1), 'not in the source');
  for (const op of got(f.sm.operations, 'fit')) for (const every of [false, true]) assert.equal(operationIdentity(project, f.sm, f.catalog, op, every), reference(op, every));
  // Through proofOf, where each part is serialized once for the family: the same identity.
  assert.equal(f.issue().operationIdentity, reference(f.op, false));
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
