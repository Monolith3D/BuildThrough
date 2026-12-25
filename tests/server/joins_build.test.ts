// The build of a guide (server/joins/build.ts): the graph compiled, checked and written at its own revision over the
// guide in place. A file that is newer, or that moved while the build ran, is never replaced. Of what the engine finds
// only pieces that go in wrong refuse a build: the answer says what is new, what stood and what is fixed. No geometry here.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_build.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { guideText, NO_GUIDE, readGuide } from '../../server/guide_file.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-build-'));
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'served');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { handle } = await import('../../server/joins/api.ts');
const { commitGraph, graphAt, projectRevisionFloor, readGraph, storePaths } = await import('../../server/joins/store.ts');
after(() => { fs.rmSync(root, { recursive: true, force: true }); });

interface Counted { count: number; byCode: Record<string, number> }
interface Answer {
  ok: boolean; rev?: number; problems?: { code: string; join?: string; subject?: string; alternatives?: string[] }[]; graphRev?: number; guideSha?: string; renumbered?: unknown;
  changes?: { new: Counted; carried: Counted; fixed: Counted & { keys: string[] } } | null; findings?: { physical: Counted & { status: string } }; invariants?: Counted & { ok: boolean };
  affectedStages?: { chapter: string | null; direct: boolean }[]; staleCameras?: { join: string; chapter: string | null; reasons: string[] }[];
}
const served = path.join(root, 'served', 'enclosure.json');
const sha = (): string => crypto.createHash('sha256').update(fs.readFileSync(served)).digest('hex');
const codes = (answer: Answer): string[] => (answer.problems ?? []).map(p => p.code);
const ask = async (req: Record<string, unknown> & { op: string }): Promise<Answer> => await handle({ dataset: 'enclosure', ...req });
const works = async (req: Record<string, unknown> & { op: string }): Promise<Answer> => { const answer = await ask(req); assert.equal(answer.ok, true, JSON.stringify(answer.problems ?? answer).slice(0, 600)); return answer; };
const revision = (): number => readGraph('enclosure').rev;
const build = (): Promise<Answer> => works({ op: 'build', expectedRev: revision() });
const write = (req: Record<string, unknown> & { op: string }): Promise<Answer> => works({ expectedRev: revision(), reason: 'A write of the build test.', ...req });
const guideInPlace = (): number => readGuide(fs.readFileSync(served, 'utf8'), served).rev;
/** Puts a guide of this revision in place, as an earlier build left it. */
function serve(rev: number): string {
  fs.mkdirSync(path.dirname(served), { recursive: true });
  fs.writeFileSync(served, guideText({ ...NO_GUIDE, dataset: 'enclosure', rev }));
  return sha();
}

// Every test starts from an empty graph of its own.
let store = 0;
beforeEach(() => {
  const dir = path.join(root, `store${++store}`);
  Object.assign(process.env, { JOINS_STORE_DIR: dir, MONOLITH_STUDIO_REVISION_DIR: path.join(dir, 'project-revisions') });
  fs.rmSync(served, { force: true });
  commitGraph('enclosure', 0, g => g, { op: 'fixture', reason: 'A private graph for the build.', decisions: [] });
});

test('a new store goes on from the revision of the guide in place, never from 1', () => {
  process.env['JOINS_STORE_DIR'] = path.join(root, 'fresh');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'fresh', 'project-revisions');
  serve(41);
  assert.equal(projectRevisionFloor('enclosure').rev, 41);
  assert.equal(commitGraph('enclosure', 0, g => g, { op: 'fixture', reason: 'The first write.', decisions: [] }).rev, 42);
});

test('a build writes the guide at the revision of the graph, over an older one, a placeholder or none', async () => {
  for (const place of [() => { fs.rmSync(served, { force: true }); }, () => { serve(revision()); }, () => { fs.writeFileSync(served, '{"format":"served"}'); }]) {
    place();
    const answer = await build();
    assert.deepEqual([guideInPlace(), answer.graphRev], [revision(), revision()]);
    const report = fs.readFileSync(storePaths('enclosure').report, 'utf8');
    assert.deepEqual([answer.guideSha, (JSON.parse(report) as Answer).guideSha, (await ask({ op: 'gate' })).guideSha], [sha(), sha(), sha()], 'one digest for one guide');
    assert.ok(!report.includes(path.basename(root)), 'the report names no folder of this computer');
  }
});

test('a build of another revision, and one over a newer guide, write nothing until the graph is renumbered above it', async () => {
  const at = serve(revision() + 1000);
  assert.deepEqual(codes(await ask({ op: 'build', expectedRev: revision() + 1 })), ['STALE_REVISION']);
  assert.deepEqual(codes(await ask({ op: 'build', expectedRev: revision() })), ['REVISION_BELOW_SERVED']);
  assert.equal(sha(), at);
  const newer = guideInPlace(), lifted = await works({ op: 'renumber', expectedRev: revision() });
  assert.deepEqual([lifted.rev, lifted.renumbered], [newer + 1, null]);
  assert.equal((await works({ op: 'renumber', expectedRev: revision() })).rev, newer + 1, 'a store above the guide is left as it is');
  await build();
  assert.equal(guideInPlace(), newer + 1);
});

test('the retired ways to write a guide name the build and write nothing', async () => {
  const at = serve(revision());
  for (const op of ['install-preview', 'adopt', 'write-sequence', 'publish']) assert.ok(codes(await ask({ op, expectedRev: revision() })).includes('RENAMED_OP'), op);
  assert.equal(sha(), at);
});

test('a guide whose pieces go in wrong is refused with the join, the page and the way out, and the guide in place stays', async () => {
  const at = serve(revision()), bars = ['occ_e23a5c2428bd2d66cf65', 'occ_bc594cc2e514f03c7cb8', 'occ_fcac460c8cd44fbdc416'], batches = bars.map((_, i) => [i]);
  await write({ op: 'add', join: { id: 'bars', chapter: 'Frame', base: { result: 'rest' }, inputs: bars.map(occ => ({ part: { occ: [occ] }, how: { kind: 'place', dir: '+z', distance: 40 } })) } });
  await write({ op: 'set-teaching', id: 'bars', teaching: { batches, concurrent: [[0, 1, 2]] } });
  const refused = await ask({ op: 'build', expectedRev: revision() });
  assert.deepEqual([refused.ok, codes(refused), refused.problems?.map(({ join, subject, alternatives }) => [join, subject, alternatives?.length])], [false, ['GOES_IN_TOGETHER'], [['bars', 'js_bars', 1]]]);
  assert.equal(sha(), at);
  const gate = await ask({ op: 'gate' }) as unknown as { admitted: boolean; findings: Counted };
  assert.deepEqual([gate.admitted, gate.findings.byCode['GOES_IN_TOGETHER']], [false, 1], 'the gate knows what a build refuses');
  await write({ op: 'set-teaching', id: 'bars', teaching: { batches } });
  await build();
  assert.equal(guideInPlace(), revision());
});

test('a write tells which stages and cameras it reaches', async () => {
  const lid = (distance: number) => [{ part: { name: '*_lid_sheet' }, how: { kind: 'place', dir: [0, 0, 1], distance } }];
  const added = await write({ op: 'add', join: { id: 'cover', chapter: 'Cover', base: { result: 'rest' }, inputs: lid(20) } });
  assert.equal(added.staleCameras, undefined, 'a new join had no camera before');
  const edited = await write({ op: 'edit', id: 'cover', set: { inputs: lid(35) } });
  assert.ok(edited.affectedStages?.some(stage => stage.chapter === 'Cover' && stage.direct), JSON.stringify(edited.affectedStages));
  assert.ok(edited.staleCameras?.some(camera => camera.join === 'cover' && camera.reasons.includes('motion')), JSON.stringify(edited.staleCameras));
});

test('a build says what is new, what stood and what is fixed since the last one, and refuses nothing for it', async () => {
  const start = revision(), snapshots = new Map([[start, JSON.stringify(readGraph('enclosure'))]]);
  const step = async (req: Record<string, unknown> & { op: string }): Promise<void> => { await write(req); snapshots.set(revision(), JSON.stringify(readGraph('enclosure'))); };
  // A join without a title of its own: a finding that stands until it has one.
  await step({ op: 'add', join: { id: 'fit', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] } });
  const first = await build();
  assert.equal(first.changes, null, 'nothing to compare with');
  assert.ok((first.findings?.physical.count ?? 0) > 0, 'its motion is not measured');
  await step({ op: 'set-var', name: 'reach', type: 'distance', value: 20, why: 'A shared value nothing reads' });
  const same = await build();
  assert.deepEqual([same.changes?.new.count, same.changes?.fixed.count], [0, 0]);
  assert.ok((same.changes?.carried.byCode['TITLE_MISSING'] ?? 0) > 0, JSON.stringify(same.changes));
  // What only the played pages of a compile show is not measured by a build: it stands until the next compile.
  const report = storePaths('enclosure').report, stored = JSON.parse(fs.readFileSync(report, 'utf8')) as { open: string[] }, played = ['PLAYED_PASS_THROUGH', 'REST_NOT_LARGEST'];
  fs.writeFileSync(report, JSON.stringify({ ...stored, open: [...stored.open, ...played.map(code => `${code}|fit|js_fit`)] }));
  // A reference no step shows breaks an invariant. A misnamed step is a new finding, the title it had missing is fixed.
  await step({ op: 'add', join: { id: 'spare', verb: 'reference', parts: [{ name: '*_lid_sheet' }] } });
  for (const [rev, json] of snapshots) assert.equal(JSON.stringify(graphAt('enclosure', readGraph('enclosure'), rev)?.graph), json, `revision ${rev} reads back`);
  await write({ op: 'set-text', id: 'fit', title: 'Fit the rear sheet' });
  const next = await build();
  assert.ok((next.changes?.fixed.byCode['TITLE_MISSING'] ?? 0) > 0, JSON.stringify(next.changes));
  assert.deepEqual(played.map(code => [next.changes?.carried.byCode[code], next.changes?.fixed.byCode[code]]), [[1, undefined], [1, undefined]]);
  assert.ok((next.invariants?.byCode['INVARIANT_3_NEVER_SHOWN'] ?? 0) > (same.invariants?.byCode['INVARIANT_3_NEVER_SHOWN'] ?? 0), JSON.stringify(next.invariants));
  assert.equal(guideInPlace(), revision());
});
