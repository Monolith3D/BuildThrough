import { at, must } from '../../server/checked.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Answer } from '../../server/joins/api.ts';
import { codes, type Json } from './joins_answer.support.ts';
import { storePlan } from './stored_plan.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-port-intent-'));
process.env.JOINS_STORE_DIR = root;
process.env.MONOLITH_STUDIO_STATE_ROOT = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env.JOINS_SEQUENCE_DIR = path.join(root, 'output');
const { handle } = await import('../../server/joins/api.ts');
const { readGraph, storePaths } = await import('../../server/joins/store.ts');
const original = 'The corners stand on their lower edges on the bench.';
function seed() {
  const paths = storePaths('enclosure');
  storePlan(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 10, presentation: {}, positions: {}, joins: [
    // Established intent on a join that names parts in place (a given that lists parts is refused: authored in reverse).
    { id: 'p1_corner_insert', verb: 'reference', parts: [{ name: '*_back_sheet' }], intent: { notes: original, reason: 'Keep the established physical setup recoverable.' } },
  ] });
  return paths;
}
/** A write's findings, by code and kind. */
const findingsOf = (answer: Json): { code: string; kind: string }[] => answer['findings'] as { code: string; kind: string }[];
const request = (extra: Json) => handle({ dataset: 'enclosure', expectedRev: 10, reason: 'Replace the bench setup after inspecting its supporting face.', ...extra } as never) as Promise<Answer & { rev?: number }>;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('S0: erasing or demoting established intent refuses without changing graph, history or output', async () => {
  const paths = seed(), before = fs.readFileSync(paths.graph);
  const history = fs.existsSync(paths.history) ? fs.readFileSync(paths.history) : null;
  for (const intent of [null, { notes: 'New', reason: 'New' }]) {
    const result = await request({ op: 'edit', id: 'p1_corner_insert', set: { intent } });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.ok(codes(result).includes('INTENT_REPLACEMENT_REQUIRED'));
    assert.deepEqual(fs.readFileSync(paths.graph), before);
    assert.deepEqual(fs.existsSync(paths.history) ? fs.readFileSync(paths.history) : null, history);
  }
});

test('S0: deliberate scoped replacement keeps both intent revisions and exact affected anchors', async () => {
  const paths = seed();
  const result = await request({ op: 'edit', id: 'p1_corner_insert', replaceIntent: true, set: { intent: { notes: 'Use the inspected broad supporting face.' } } });
  assert.equal(result.ok, true, JSON.stringify(result));
  const history = JSON.parse(must(fs.readFileSync(paths.history, 'utf8').trim().split('\n').at(-1), 'the item of the answer of split')) as { reason: string; replaceIntent: boolean; anchors: { joins: string[]; parts: string[] }; changes: Record<'before' | 'after', { intent: { notes: string } }>[] };
  assert.equal(history.reason, 'Replace the bench setup after inspecting its supporting face.');
  assert.deepEqual(history.anchors.joins, ['p1_corner_insert']);
  assert.ok(history.anchors.parts.length > 0);
  assert.equal(at(history.changes, 0).before.intent.notes, original);
  assert.equal(at(history.changes, 0).after.intent.notes, 'Use the inspected broad supporting face.');
  assert.equal(history.replaceIntent, true);
  // One revision per project: the seeded store sits below the served guide's revision, so its write goes above it.
  const rev = must(result.rev, 'rev');
  assert.ok(rev > 10, `revision ${rev}`);
  assert.equal(readGraph('enclosure').rev, rev);
  const bytes = fs.readFileSync(paths.history);
  assert.equal((await request({ op: 'set-text', id: 'p1_corner_insert', title: 'Inspect the corner' })).ok, false);
  assert.deepEqual(fs.readFileSync(paths.history), bytes, 'stale preflight writes no history');
});

test('S0: every write requires its physical reason, and a decision citation is kept as written without a finding', async () => {
  seed();
  const noReason = await request({ op: 'set-text', id: 'p1_corner_insert', title: 'Inspect the corner', reason: '' });
  assert.equal(noReason.ok, false);
  assert.ok(codes(noReason).includes('WRITE_REASON_REQUIRED'));
  // A citation, as stored graphs carry them: nothing reads it, nothing proves it and the receipt lists no decisions.
  const cited = await request({ op: 'edit', id: 'p1_corner_insert', set: { source: 'maintainer', intent: { ...at(readGraph('enclosure').joins, 0).intent, decisions: ['rul_stored'] } } });
  assert.equal(cited.ok, true, JSON.stringify(cited).slice(0, 400));
  assert.deepEqual(findingsOf(cited), []);
  assert.deepEqual(at(readGraph('enclosure').joins, 0).intent?.decisions, ['rul_stored']);
  const receipt = JSON.parse(fs.readFileSync(storePaths('enclosure').history, 'utf8').trim().split('\n').at(-1) ?? '{}') as Json;
  assert.equal('decisions' in receipt, false);
});

test('S0: Rear right mount / Insert the stepper retains pulley park and later alignment intent', async () => {
  const paths = seed();
  const graph = readGraph('enclosure');
  at(graph.joins, 0).id = 'rrmm_s08';
  at(graph.joins, 0).intent = { notes: 'Park the pulley at 2 mm while the shaft and stator seat. Align and secure the pulley later in rrmm_s11.' };
  storePlan(paths.graph, graph);
  const result = await request({ op: 'set-text', id: 'rrmm_s08', title: 'Insert the stepper', reason: 'Keep the separate pulley height-setting lesson.' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(at(readGraph('enclosure').joins, 0).intent?.notes, at(graph.joins, 0).intent?.notes);
});
