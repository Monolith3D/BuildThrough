// install-preview: a pinned graph installed over a served preview through the write-sequence transaction,
// without adopting it. Each project has one revision: the written _rev is the graph revision, never below the served
// file it replaces, and a served file that moved is refused. What the engine finds refuses no preview. adopt and
// write-sequence refuse only a gate failure the guide being served does not have (that case is in
// joins_install_preview_gate.test.ts, which runs beside this file). No geometry here.
//
// Run from the repository root (after the browser build): node tests/server/joins_install_preview.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-install-preview-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'served');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { handle } = await import('../../server/joins/api.ts');
const { commitGraph, projectRevisionFloor, readGraph: graphOf, storePaths } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

interface Destination { rev: number; sha256: string }
interface Counted { count: number; byCode: Record<string, number> }
interface Installed { ok: boolean; problems?: { code: string; message?: string }[]; sequenceRev?: number; destination?: { before: Destination; after: Destination }; findings?: { physical: { status: string } }; gate?: { served: boolean; new: Counted; carried: Counted; fixed: Counted }; invariants?: { ok: boolean } & Counted }
interface Written { _rev: number; graphRev?: number; seq: { authority: { joinGraphRev: number; graphSha256: string } } }
const served = path.join(root, 'served', 'enclosure.json');
const sha = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const codes = (answer: Installed): string[] => (answer.problems ?? []).map(p => p.code);
const why = (answer: Installed): string => JSON.stringify(answer.problems ?? answer).slice(0, 600);
/** A served sequence at a revision, as a lane finds it: a placeholder, or a guide document with groups the Builder cannot read. */
function serve(rev: number, groups?: unknown): Destination {
  fs.mkdirSync(path.dirname(served), { recursive: true });
  const seq = groups === undefined ? {} : { steps: [], timelineVersion: 1, stageOrder: [], stageTimelines: {}, groups };
  fs.writeFileSync(served, JSON.stringify({ version: 2, _rev: rev, format: groups === undefined ? 'served' : 'monolith-sequence-doc-v2', dataset: 'enclosure', seq }, null, 2));
  return { rev, sha256: sha(served) };
}

// A private graph, committed with its audit. Write mechanics only: every part declared omitted so the empty guide
// holds the invariants (a test file, never a declaration the API would take).
const paths = storePaths('enclosure');
// The project's own served sequence in the builder root is its floor: a new store starts above it, never at 1.
const floor = projectRevisionFloor('enclosure').rev;
let { rev } = commitGraph('enclosure', 0, g => g, { op: 'fixture', reason: 'A private graph for the install transaction.', decisions: [] });
const build = async (expectedRev = rev, extra: Record<string, unknown> = {}): Promise<Installed> => await handle({ op: 'build', dataset: 'enclosure', expectedRev, ...extra });
fs.writeFileSync(path.join(paths.dir, 'omissions.json'), JSON.stringify({ format: 'monolith-join-omissions-v1', rev: 1, omissions: [{ component: '*', duplicates: [], reason: 'write mechanics fixture' }] }));

test('a new store continues from the revision the project served', () => {
  assert.equal(rev, floor + 1);
});

// A placeholder, then two guide documents whose groups cannot be read: a container that is no list, a member list that is none.
for (const [below, what, groups] of [[1, 'a placeholder', undefined], [0, 'unreadable groups', {}], [0, 'an unreadable member list', [{ id: 'g', name: 'Fixture unit', members: {} }]]] as const) test(`a served sequence ${below} below the graph (${what}) is replaced at the graph revision by build`, async () => {
  fs.rmSync(path.join(paths.dir, 'authority.json'), { force: true });
  serve(rev - below, groups);
  const answer = await build(rev, { sizes: false }) as Installed & { adopted?: string };
  assert.equal(answer.ok, true, why(answer));
  const written = JSON.parse(fs.readFileSync(served, 'utf8')) as Written;
  assert.equal(written._rev, rev, 'the sequence revision is the graph revision');
  assert.equal(answer.sequenceRev, rev);
  // One revision: no second counter beside it.
  assert.equal(written.graphRev, undefined);
  assert.equal(written.seq.authority.joinGraphRev, rev);
  assert.equal(answer.findings?.physical.status, 'proven');
  // The file it replaces is no guide the Builder can read: nothing is compared.
  assert.deepEqual([answer.gate?.served, answer.gate?.new.count, answer.gate?.carried.count, answer.gate?.fixed.count], [false, 0, 0, 0]);
  assert.ok(answer.adopted && fs.existsSync(path.join(paths.dir, 'authority.json')), 'first build auto-adopts');
});

test('retired sync ops redirect to build and stale build revisions are refused', async () => {
  const at = serve(rev);
  for (const retired of ['install-preview', 'adopt', 'write-sequence', 'publish']) {
    const answer = await handle({ op: retired, dataset: 'enclosure', expectedRev: rev }) as Installed;
    assert.ok(codes(answer).includes('RENAMED_OP'), `${retired}: ${why(answer)}`);
    assert.equal(sha(served), at.sha256);
  }
  assert.ok(codes(await build(rev + 1)).includes('STALE_REVISION'));
  assert.equal(sha(served), at.sha256);
});

test('a served sequence above the graph is never overwritten with a lower _rev: renumbered, the graph builds above it', async () => {
  const at = serve(rev + 1000);
  const below = await build(rev, { sizes: false });
  assert.ok(codes(below).includes('REVISION_BELOW_SERVED'), why(below));
  assert.equal(sha(served), at.sha256);
  // The renumber op lifts the store above the project's revision: a store in line takes the next one, changing nothing.
  const lifted = await handle({ op: 'renumber', dataset: 'enclosure', expectedRev: rev }) as unknown as Installed & { rev: number; renumbered: { offset: number; from: number; to: number } | null };
  assert.equal(lifted.ok, true, why(lifted));
  assert.equal(lifted.renumbered, null, 'its revisions were reserved: none is renumbered');
  assert.equal(lifted.rev, rev + 1001);
  assert.equal(graphOf('enclosure').rev, lifted.rev);
  const again = await handle({ op: 'renumber', dataset: 'enclosure', expectedRev: lifted.rev }) as unknown as Installed & { rev: number; renumbered: unknown };
  assert.deepEqual([again.ok, again.rev, again.renumbered], [true, lifted.rev, null], 'a store above the floor is left as it is');
  rev = lifted.rev;
  const answer = await build(rev, { sizes: false });
  assert.equal(answer.ok, true, why(answer));
  assert.equal((JSON.parse(fs.readFileSync(served, 'utf8')) as Written)._rev, rev);
  fs.rmSync(path.join(paths.dir, 'authority.json'), { force: true });
});

test('compile sizes: true writes the size playback beside the store sequence, without gating or installing', async () => {
  const shape = async (req: Record<string, unknown>): Promise<string[]> => codes(await handle({ op: 'compile', dataset: 'enclosure', ...req }));
  assert.deepEqual(await shape({ sizes: 'yes' }), ['BAD_SHAPE']);
  assert.deepEqual(await shape({ sizes: true, write: false }), ['BAD_SHAPE']);
  const paths = storePaths('enclosure');
  const file = path.join(path.dirname(paths.sequence), 'size_playback.json');
  fs.rmSync(file, { force: true });
  const before = fs.existsSync(served) ? sha(served) : null;
  const answer = await handle({ op: 'compile', dataset: 'enclosure', sizes: true }) as Installed & { sizePlayback?: string; rev?: number };
  assert.equal(answer.ok, true, why(answer));
  assert.equal(answer.sizePlayback, file);
  const written = JSON.parse(fs.readFileSync(file, 'utf8')) as { graphRev?: number; families?: Record<string, unknown> };
  assert.equal(written.graphRev, answer.rev, 'the size playback names the revision compiled');
  assert.ok(Object.keys(written.families ?? {}).length > 0, 'every family has its sizes');
  assert.equal(fs.existsSync(served) ? sha(served) : null, before, 'the served guide is not touched');
});

test('build auto-adopts, writes playable sequence non-blocking, respects revision guards, and writes return blast radius', async () => {
  const stale = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev + 1 }) as Installed;
  assert.ok(codes(stale).includes('STALE_REVISION'), why(stale));

  const added = await handle({
    op: 'add', dataset: 'enclosure', expectedRev: rev, reason: 'Add cover join for build and blast-radius test.',
    join: { id: 'cover', chapter: 'Cover', verb: 'join', base: { result: 'rest' }, inputs: [{ part: { name: 'Lid' }, how: { kind: 'place', dir: [0, 0, 1], distance: 20 } }] },
  }) as Installed & { rev?: number; affectedStages?: { chapter: string | null; direct: boolean }[]; staleCameras?: unknown[] };
  assert.equal(added.ok, true, why(added));
  rev = added.rev as number;
  assert.equal(added.staleCameras, undefined, 'brand-new join has no prior camera pulled out from under it');

  const edited = await handle({
    op: 'edit', dataset: 'enclosure', expectedRev: rev, reason: 'Adjust cover lift distance to verify write blast radius.',
    id: 'cover', set: { inputs: [{ part: { name: 'Lid' }, how: { kind: 'place', dir: [0, 0, 1], distance: 35 } }] },
  }) as Installed & { rev?: number; affectedStages?: { chapter: string | null; direct: boolean }[]; staleCameras?: { join: string; chapter: string | null; reasons: string[] }[] };
  assert.equal(edited.ok, true, why(edited));
  rev = edited.rev as number;
  assert.ok((edited.affectedStages ?? []).some(s => s.chapter === 'Cover' && s.direct), JSON.stringify(edited.affectedStages));
  assert.ok((edited.staleCameras ?? []).some(c => c.join === 'cover' && c.chapter === 'Cover' && c.reasons.includes('motion')), JSON.stringify(edited.staleCameras));

  const built = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev, sizes: false }) as Installed & { adopted?: string; sequenceRev?: number; sizes?: unknown };
  assert.equal(built.ok, true, why(built));
  assert.ok(built.adopted && fs.existsSync(built.adopted), 'first build auto-adopts the dataset');
  assert.equal(built.sequenceRev, rev);
  assert.equal(built.sizes, null, 'sizes: false skips size playback generation');
  assert.equal((JSON.parse(fs.readFileSync(served, 'utf8')) as Written)._rev, rev);

  const second = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev }) as Installed & { adopted?: string; sizes?: { file?: string } | null };
  assert.equal(second.ok, true, why(second));
  assert.equal(second.adopted, undefined, 'subsequent build does not re-adopt');
  assert.ok(second.sizes?.file, 'default build generates size playback');
  const sizesPath = path.join(root, 'served', 'enclosure.size_playback.json');
  assert.ok(fs.existsSync(sizesPath), 'size playback exists after default build');

  const noSizes = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev, sizes: false }) as Installed & { sizes?: unknown };
  assert.equal(noSizes.ok, true, why(noSizes));
  assert.equal(noSizes.sizes, null);
  assert.equal(fs.existsSync(sizesPath), false, 'sizes: false removes stale size_playback.json so browser never plays mismatched sizes');

  serve(rev + 500);
  const below = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev, sizes: false }) as Installed;
  assert.ok(codes(below).includes('REVISION_BELOW_SERVED'), why(below));
});
