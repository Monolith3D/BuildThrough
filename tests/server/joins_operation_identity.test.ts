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
import { acceptedPhysicalIssue, physicalIdentities, physicalIdentity, physicalIssues, proofOf, testing } from '../../server/joins/geometry.ts';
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
  const model = buildModel(project, structuredClone(graph));
  const sm = must(model.samples.find(s => s.sample === project.checkSamples.get(s.sample.family) && s.sample.label.startsWith('FI')), 'fixture value');
  const catalog: Catalog = { key: 'fixture', solids: new Map(), missing: new Map() };
  for (const id of sm.sample.occIds) {
    const seat = sm.sample.seat(id);
    if (seat) catalog.solids.set(id, [{ hash: id, world: seat.world, box: seat.box }]);
  }
  const made = at(got(sm.operations, 'fit'), 0), op = Object.assign(made, { present: [...presentOf(made)], displaced: displacedOf(made) });
  got(sm.operations, 'fit').push({ ...structuredClone(op), key: 'sibling' });
  const issue = () => {
    const piece = at(testing.piecesOf(op), 0);
    const key = must(testing.keyOf(project, sm, catalog, op, piece.movers), 'fixture value');
    assert.ok(key.partners.length);
    writeAnswer('enclosure', key.key, { status: 'collision', probes: 1, findings: [{ m: 0, p: 0, phase: 0, at: 14.01 }], seat: [], deflection: [], thread: [], contact: [], excusedNames: [], order: key.order });
    return must(physicalIssues(proofOf(project, model, new Map(), s => s === sm ? catalog : null)).find(i => i.operation === op.key), 'fixture value');
  };
  return { model, sm, catalog, op, issue };
}
const legacy = (issue: ReturnType<ReturnType<typeof fixture>['issue']>) => {
  const old = issue;
  return must(physicalIssues([{ family: 'FI', checkedAt: old.sample, joins: [{ join: old.join, identity: old.proofIdentity, motionKeys: old.motionKeys, status: 'collision', collisions: [{ part: '', blocker: '', mover: at(old.parts, 0), other: at(old.parts, 1), operation: must(old.operation, 'fixture value'), phase: must(old.phase, 'fixture value'), at: must(old.at, 'fixture value') }] }] }])[0], 'fixture value');
};

test('sibling route changes preserve the finding while whole-join freshness changes', () => {
  const f = fixture(), before = f.issue(), whole = physicalIdentity(f.model, f.sm, 'fit', f.catalog);
  at(at(got(f.sm.operations, 'fit'), 1).phases, 0).from.offset[1] -= 25;
  const after = f.issue();
  assert.notEqual(physicalIdentity(f.model, f.sm, 'fit', f.catalog), whole);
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
  const f = fixture(), before = f.issue(), old = legacy(before);
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: old.code as 'SWEEP_COLLISION', identity: old.identity, decision: 'sanction' }] };
  const untouched = JSON.stringify(at(f.model.graph.joins, 2).intent);
  assert.ok(acceptedPhysicalIssue(f.model, before));
  at(at(got(f.sm.operations, 'fit'), 1).phases, 0).from.offset[1] -= 25;
  const after = f.issue();
  assert.equal(acceptedPhysicalIssue(f.model, after), null, 'an acceptance alone cannot bridge a legacy hash');
  const accepted = acceptedPhysicalIssue(f.model, after, [before]);
  assert.deepEqual(accepted?.acceptanceEvidence, before);
  assert.equal(acceptedPhysicalIssue(f.model, { ...after, at: 15 }, [before]), null);
  assert.equal(acceptedPhysicalIssue(f.model, { ...after, parts: [...after.parts].reverse() }, [before]), null);
  writeOutput(storePaths('enclosure').graph, f.model.graph);
  commitGraph('enclosure', 1, current => current, { physical: { accepted: [{ ...after, acceptanceEvidence: must(accepted, 'accepted finding').acceptanceEvidence }] } });
  const reopened = { ...f.model, graph: readGraph('enclosure') };
  assert.ok(acceptedPhysicalIssue(reopened, after));
  assert.equal(JSON.stringify(at(reopened.graph.joins, 2).intent), untouched);
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue(reopened, f.issue(), [before]), null, 'changed own motion cannot inherit the acceptance');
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
  const serialized = legacy({ ...before, proofIdentity: physicalIdentities(f.model, f.sm, f.catalog, true)('fit') }).identity;
  assert.deepEqual(before.formerIdentities, [serialized], 'nothing to bridge before the change but the proof serialization');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: before.code as 'SWEEP_COLLISION', identity: before.identity, decision: 'sanction' }] };
  // The same leg now excuses a declared flexure within its bound: the operation, and so the finding, has a new identity.
  leg.permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
  const after = f.issue();
  assert.notEqual(after.identity, before.identity);
  assert.ok(after.formerIdentities?.includes(before.identity), 'the finding remembers the identity it had');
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
  const before = f.issue(), old = legacy(before);
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: old.code as 'SWEEP_COLLISION', identity: old.identity, decision: 'sanction' }] };
  assert.ok(acceptedPhysicalIssue(f.model, before), 'accepted by its witness before the change');
  leg.permits = { seat: false, deflection: true, thread: false, boundedFlexure: true };
  const after = f.issue();
  assert.ok(after.formerIdentities?.includes(before.identity));
  assert.deepEqual(acceptedPhysicalIssue(f.model, after, [before])?.acceptanceEvidence, before, 'the witness names the finding by the identity it had');
  assert.equal(acceptedPhysicalIssue(f.model, { ...after, at: 15 }, [before]), null, 'a changed contact is not bridged');
});

test('a rotation of a part the operation does not read leaves its finding standing, and one stored before still accepts it', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  const before = f.issue();
  // A part elsewhere in the build is turned (another join's nut corrected): not an input of this operation.
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  const after = f.issue();
  assert.equal(after.identity, before.identity, 'the unchanged contact keeps its identity');
  // An acceptance stored when every rotation of the build was read still names it.
  const legacy = must(after.formerIdentities?.[0], 'the identity it had with every rotation');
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
  const legacy = must(bound.formerIdentities?.[0], 'the identity it had with every rotation');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: bound.code as 'SWEEP_COLLISION', identity: legacy, decision: 'sanction' }] };
  const first = must(acceptedPhysicalIssue(f.model, bound), 'accepted through its earlier identity');
  assert.deepEqual(first.acceptanceEvidence, bound, 'the finding itself is the witness');
  // Another part elsewhere is turned: the every-rotation identity moves on, the finding does not.
  f.op.rotations = new Map([...f.op.rotations, ['farther', { ...turned, part: 'farther' }]]);
  const later = f.issue();
  assert.equal(later.identity, bound.identity);
  assert.ok(!later.formerIdentities?.includes(legacy));
  assert.equal(acceptedPhysicalIssue(f.model, later), null, 'nothing binds it without a witness');
  assert.ok(acceptedPhysicalIssue(f.model, later, [bound]), 'the write before it is the witness');
  // A reload reads the witness its write kept.
  writeOutput(storePaths('enclosure').graph, f.model.graph);
  commitGraph('enclosure', readGraph('enclosure').rev, current => current, { physical: { accepted: [{ ...bound, acceptanceEvidence: bound }] } });
  assert.ok(acceptedPhysicalIssue({ ...f.model, graph: readGraph('enclosure') }, later), 'history is the witness');
  // A changed contact is still a new finding.
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue({ ...f.model, graph: readGraph('enclosure') }, f.issue(), [bound]), null);
});

test('a part turned that the join neither moves nor shows leaves its proof standing, and one it shows does not', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  const proof = physicalIdentity(f.model, f.sm, 'fit', f.catalog);
  // A part not built yet is turned (a later join's nut corrected): no input of this join's proof.
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  assert.equal(physicalIdentity(f.model, f.sm, 'fit', f.catalog), proof);
  const finding = f.issue();
  assert.equal(finding.proofIdentity, proof);
  // A part the join shows at its end is turned: its support reads that.
  const shown = must([...got(f.sm.states, must(f.model.steps.find(st => st.join === 'fit'), 'fit step').key).finish][0], 'a shown part');
  f.sm.rotationsAfter?.set('fit', new Map([...(f.sm.rotationsAfter.get('fit') ?? []), [shown, { ...turned, part: shown }]]));
  assert.notEqual(physicalIdentity(f.model, f.sm, 'fit', f.catalog), proof);
});

test('a finding named by its proof identity is still accepted by the one its join had with every rotation', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  f.op.rotations = new Map([...(f.op.rotations ?? []), ['elsewhere', turned]]);
  const now = f.issue();
  // The finding as an acceptance stored before named it: by its join's proof identity with every rotation read.
  const before = legacy({ ...now, proofIdentity: physicalIdentities(f.model, f.sm, f.catalog, true)('fit') });
  assert.notEqual(before.identity, legacy(now).identity, 'the two serializations differ here');
  assert.ok(now.formerIdentities?.includes(before.identity), 'the finding remembers the identity it had');
  at(f.model.graph.joins, 2).intent = { decisions: ['sanction'], acceptances: [{ code: before.code as 'SWEEP_COLLISION', identity: before.identity, decision: 'sanction' }] };
  assert.deepEqual(acceptedPhysicalIssue(f.model, now)?.acceptanceEvidence, now, 'the finding itself is the witness');
  // A changed contact changes both serializations: nothing bridges it.
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.equal(acceptedPhysicalIssue(f.model, f.issue()), null);
});

test('the bench plane reads the turn of every part of the join at its end, shown or not', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'member', local: [0, 0, 0] as [number, number, number] };
  const member = must(at(must(f.sm.nodes.get('fit'), 'fit node').instances, 0).partsAfter[0], 'an instance member');
  // Out of sight in every step of the join (a copied arrival shown only by a continuation).
  for (const st of f.model.steps.filter(s => s.join === 'fit')) { const state = got(f.sm.states, st.key); state.start = new Set([...state.start].filter(p => p !== member)); state.finish = new Set([...state.finish].filter(p => p !== member)); }
  const proof = physicalIdentity(f.model, f.sm, 'fit', f.catalog);
  f.sm.rotationsAfter?.set('fit', new Map([...(f.sm.rotationsAfter.get('fit') ?? []), [member, { ...turned, part: member }]]));
  assert.notEqual(physicalIdentity(f.model, f.sm, 'fit', f.catalog), proof);
});

test('a contact reads the operation own motion and the two parts that meet, not the rest of its scene', () => {
  const f = fixture(), turned = { matrix: [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], pivot: [0, 0, 0] as [number, number, number], part: 'elsewhere', local: [0, 0, 0] as [number, number, number] };
  const first = f.issue(), contact = must(first.contactIdentity, 'contact identity');
  // Another part present is turned (a nut corrected in the same scene): the same contact.
  const other = at(f.issue().parts, 1), bystander = must(f.op.present.find(p => p !== other), 'another part present');
  f.op.rotations = new Map([...(f.op.rotations ?? []), [bystander, { ...turned, part: bystander }]]);
  assert.notEqual(f.issue().operationIdentity, first.operationIdentity, 'the operation reads the part it holds present');
  assert.equal(f.issue().contactIdentity, contact);
  // A part carried along in the same move (a nut that now travels with its unit): the same contact.
  const opNow = f.op as { movers: string[] };
  opNow.movers.push(bystander);
  assert.equal(f.issue().contactIdentity, contact);
  opNow.movers.pop();
  // A concurrent train neither part is in, rerouted: the same contact.
  f.op.concurrent = [{ movers: [bystander], displaced: [], phases: structuredClone(f.op.phases) }];
  assert.equal(f.issue().contactIdentity, contact);
  at(at(f.op.concurrent, 0).phases, 0).from.offset[1] -= 5;
  assert.equal(f.issue().contactIdentity, contact);
  delete f.op.concurrent;
  // The part met is turned: another contact.
  f.op.rotations = new Map([...f.op.rotations, [other, { ...turned, part: other }]]);
  const turnedOther = must(f.issue().contactIdentity, 'contact identity');
  assert.notEqual(turnedOther, contact);
  // The mover's own route changes: another contact.
  at(f.op.phases, 0).from.offset[1] -= 1;
  assert.notEqual(f.issue().contactIdentity, turnedOther);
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

test('merkle physicalIdentity tracks earlier movers, ground faces, solids and parts without false invalidation', () => {
  const f = fixture(), base = physicalIdentity(f.model, f.sm, 'fit', f.catalog);
  assert.equal(physicalIdentities(f.model, f.sm, f.catalog)('fit'), base);
  const earlierOp = structuredClone(f.op);
  earlierOp.join = 'frame';
  earlierOp.key = 'earlier-frame';
  earlierOp.movers = [at(f.op.present, 0)];
  f.sm.operations.set('frame', [earlierOp]);
  const withEarlier = physicalIdentity(f.model, f.sm, 'fit', f.catalog);
  assert.notEqual(withEarlier, base, 'an earlier op moving a present part invalidates physicalIdentity');
  at(earlierOp.phases, 0).from.offset[0] += 5;
  assert.notEqual(physicalIdentity(f.model, f.sm, 'fit', f.catalog), withEarlier, 'editing an earlier op invalidates physicalIdentity');
  const unrelatedOp = structuredClone(f.op);
  unrelatedOp.join = 'frame';
  unrelatedOp.key = 'unrelated';
  unrelatedOp.movers = ['occ_unrelated_part'];
  f.sm.operations.set('frame', [unrelatedOp]);
  assert.equal(physicalIdentity(f.model, f.sm, 'fit', f.catalog), base, 'an earlier op moving an unrelated part leaves physicalIdentity unchanged');
});

test('a catalog without a content hash reads moved and resized solids, not only their shape hashes', () => {
  const f = fixture(), id = at(f.op.present, 0), solid = at(got(f.catalog.solids, id), 0), before = physicalIdentities(f.model, f.sm, f.catalog)('fit');
  assert.equal(f.catalog.contentSha, undefined);
  solid.world = solid.world.map((row, r) => row.map((v, c) => c === 3 && r === 0 ? v + 7 : v));
  const moved = physicalIdentities(f.model, f.sm, f.catalog)('fit');
  assert.equal(moved, physicalIdentity(f.model, f.sm, 'fit', f.catalog));
  assert.notEqual(moved, before);
  solid.box = { min: [solid.box.min[0] - 3, solid.box.min[1], solid.box.min[2]], max: solid.box.max };
  const resized = physicalIdentities(f.model, f.sm, f.catalog)('fit');
  assert.notEqual(resized, moved);
  assert.equal(resized, physicalIdentity(f.model, f.sm, 'fit', f.catalog));
  assert.equal(physicalIdentities(f.model, f.sm, f.catalog)('fit'), physicalIdentity(f.model, f.sm, 'fit', f.catalog));
  f.catalog.missing.set('occ_missing', 'no solid');
  assert.equal(physicalIdentities(f.model, f.sm, f.catalog)('fit'), physicalIdentity(f.model, f.sm, 'fit', f.catalog));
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
    const set = PartSet.of(['a', 'b']), view = set.bitWords();
    const writeWords = (): void => {
      // @ts-expect-error the backing words are read only at the public boundary
      set.words[0] = 0;
    };
    const writeBits = (): void => {
      // @ts-expect-error bitWords() hands out read only bits
      view.bits[0] = 0;
    };
    assert.equal(typeof writeWords, 'function');
    assert.equal(typeof writeBits, 'function');
    assert.equal(PartSet.of(['b', 'a']), set);
    assert.deepEqual([...set], ['a', 'b']);
  });
});
