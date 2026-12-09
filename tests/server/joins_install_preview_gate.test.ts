// build on a guide being served (server/joins/api.ts): build writes non-blocking while reporting carried and new
// invariant violations and gate findings, and retired sync ops (adopt, write-sequence, install-preview) redirect to
// build. Every revision the case writes reads back. Its own file, beside tests/server/joins_install_preview.test.ts,
// because it compiles and gates the enclosure many times. No geometry here.
//
// Run from the repository root (after the browser build): node tests/server/joins_install_preview_gate.test.ts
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
const { commitGraph, storePaths } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

interface Counted { count: number; byCode: Record<string, number> }
interface Installed { ok: boolean; problems?: { code: string; message?: string }[]; sequenceRev?: number; findings?: { physical: { status: string } }; gate?: { served: boolean; new: Counted; carried: Counted; fixed: Counted }; invariants?: { ok: boolean } & Counted }
interface Written { _rev: number; graphRev?: number; seq: { authority: { joinGraphRev: number; graphSha256: string } } }
const served = path.join(root, 'served', 'enclosure.json');
fs.mkdirSync(path.dirname(served), { recursive: true });
const sha = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const codes = (answer: Installed): string[] => (answer.problems ?? []).map(p => p.code);
const why = (answer: Installed): string => JSON.stringify(answer.problems ?? answer).slice(0, 600);

// A private graph, committed with its audit. Write mechanics only: every part declared omitted so the empty guide
// holds the invariants (a test file, never a declaration the API would take).
const paths = storePaths('enclosure');
commitGraph('enclosure', 0, g => g, { op: 'fixture', reason: 'A private graph for the install transaction.', decisions: [] });
const build = async (expectedRev: number): Promise<Installed> => await handle({ op: 'build', dataset: 'enclosure', expectedRev });
fs.writeFileSync(path.join(paths.dir, 'omissions.json'), JSON.stringify({ format: 'monolith-join-omissions-v1', rev: 1, omissions: [{ component: '*', duplicates: [], reason: 'write mechanics fixture' }] }));

test('build installs non-blocking and reports carried and new invariant violations and gate findings, while retired sync ops redirect to build', async () => {
  const { graphAt, readGraph } = await import('../../server/joins/store.ts');
  // Every part no join takes is the rest of the machine, so the violations every revision here already has are the
  // frame's: named by its reference, shown by no step. The omissions are taken away so no declaration accounts for any.
  const omissions = path.join(paths.dir, 'omissions.json'), declared = fs.readFileSync(omissions), authority = path.join(paths.dir, 'authority.json');
  fs.rmSync(omissions);
  try {
    const start = (readGraph('enclosure') as { rev: number }).rev;
    const snapshots = new Map<number, string>([[start, JSON.stringify(readGraph('enclosure'))]]);
    const write = async (request: Record<string, unknown> & { op: string }): Promise<number> => {
      const answer = await handle({ dataset: 'enclosure', reason: 'A receipt the history reads back.', ...request }) as { ok: boolean; problems?: unknown };
      assert.equal(answer.ok, true, JSON.stringify(answer.problems ?? answer).slice(0, 600));
      const now = readGraph('enclosure') as { rev: number };
      snapshots.set(now.rev, JSON.stringify(now));
      return now.rev;
    };
    let at = await write({ op: 'add', expectedRev: start, join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] } });
    at = await write({ op: 'set-var', expectedRev: at, name: 'clearance', type: 'distance', value: 12, why: 'every approach starts clear of the frame' });
    at = await write({ op: 'edit', expectedRev: at, id: 'frame', set: { name: 'The frame' } });
    const graph = readGraph('enclosure');
    for (const [rev, json] of snapshots) assert.equal(JSON.stringify(graphAt('enclosure', graph, rev)?.graph), json, `revision ${rev} reads back`);
    // The served guide is this revision compiled, as write-sequence serves it: its _rev the graph revision.
    const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as { ok: boolean; problems?: unknown };
    assert.equal(compiled.ok, true, JSON.stringify(compiled.problems ?? compiled).slice(0, 600));
    assert.equal((JSON.parse(fs.readFileSync(paths.sequence, 'utf8')) as { _rev: number })._rev, at);
    fs.copyFileSync(paths.sequence, served);
    // A shared value changes no part: the served guide's gate failures are carried, none is new.
    at = await write({ op: 'set-var', expectedRev: at, name: 'reach', type: 'distance', value: 20, why: 'a second shared value' });
    const carried = await build(at);
    assert.equal(carried.ok, true, why(carried));
    assert.deepEqual([carried.gate?.served, carried.gate?.new.count], [true, 0], JSON.stringify(carried.gate));
    assert.ok((carried.gate?.carried.count ?? 0) > 0, JSON.stringify(carried.gate));
    const standing = carried.invariants?.byCode['INVARIANT_3_NEVER_SHOWN'] ?? 0;
    assert.ok(carried.invariants?.ok === false && standing > 0, JSON.stringify(carried.invariants));
    // A second reference no step shows names parts the served graph left in the rest: new invariant violations.
    // build writes non-blocking and reports them.
    at = await write({ op: 'add', expectedRev: at, join: { id: 'spare', verb: 'reference', parts: [{ name: '*_lid_sheet' }] } });
    const more = await build(at);
    assert.equal(more.ok, true, why(more));
    assert.ok((more.invariants?.byCode['INVARIANT_3_NEVER_SHOWN'] ?? 0) > standing, JSON.stringify(more.invariants));
    at = await write({ op: 'delete', expectedRev: at, id: 'spare' });
    assert.equal((await build(at)).ok, true);
    // A step whose motion nothing has checked is a gate failure the served guide does not have.
    // build installs non-blocking and names it as new, while retired sync ops redirect to build.
    const fit = { id: 'fit', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] };
    const taught = async (): Promise<number> => await write({ op: 'batch', expectedRev: at, ops: [{ op: 'add', join: fit }, { op: 'set-text', id: 'fit', title: 'Fit the rear sheet' }] });
    at = await taught();
    const before = sha(served);
    for (const retired of ['adopt', 'write-sequence', 'install-preview']) {
      const redirected = await handle({ op: retired, dataset: 'enclosure', expectedRev: at }) as Installed;
      assert.ok(codes(redirected).includes('RENAMED_OP'), `${retired}: ${why(redirected)}`);
      assert.equal(sha(served), before, `${retired} writes nothing`);
    }
    const built = await build(at);
    assert.equal(built.ok, true, why(built));
    assert.ok((built.gate?.new.byCode['MOTION_UNPROVEN'] ?? 0) > 0, 'build writes non-blocking and reports new gate findings');
    assert.equal((JSON.parse(fs.readFileSync(served, 'utf8')) as Written).seq.authority.joinGraphRev, at);
    at = await write({ op: 'delete', expectedRev: at, id: 'fit' });
    // The tests after this one start from a graph without the reference, as the frame takes omitted duplicates.
    await write({ op: 'delete', expectedRev: at, id: 'frame' });
  } finally { fs.writeFileSync(omissions, declared); fs.rmSync(authority, { force: true }); }
});
