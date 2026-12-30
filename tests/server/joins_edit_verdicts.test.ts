// A write asked for `verdicts` also answers what a compile finds and whether the steps it changed can be seen.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_edit_verdicts.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-edit-verdicts-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { fixtureHandle } = await import('./joins_fixture.ts');
const { handle } = await import('../../server/joins/api.ts');
const { readGraph, storePaths } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

interface Found { code: string; join?: string }
interface Verdicts { comparedWith: number | null; new: Found[]; fixed: string[]; carried: Found[]; unread?: Found[]; cameras: { verdict: string; steps: number; failing: string[]; problemCounts: Record<string, number>; unread?: Found[] } }
const dataset = 'enclosure', corner = (id: string, where: string): object => ({ id, chapter: 'Prepare', rests: { face: 'BOTTOM', reason: 'the corner lies on its base' },
  base: { part: { name: '[a]_gusset_x12', in: where } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
const write = (own: { op: string } & Record<string, unknown>): Promise<Record<string, unknown>> => handle({ dataset, expectedRev: readGraph(dataset).rev, reason: 'Tests the verdicts.', ...own });
async function judged(own: { op: string } & Record<string, unknown>): Promise<Verdicts> {
  const answer = await write({ ...own, verdicts: true });
  assert.equal(answer['ok'], true, JSON.stringify(answer).slice(0, 600));
  const verdicts = answer['verdicts'] as Verdicts;
  assert.equal(verdicts.unread ?? verdicts.cameras.unread, undefined, JSON.stringify(verdicts).slice(0, 600));
  return verdicts;
}
const untitled = (found: Found[]): string[] => [...new Set(found.filter(({ code }) => /TITLE/.test(code)).map(({ join }) => join ?? ''))];

test('a write answers what it brought, what it mended and what was there, and looks at the steps it changed', { timeout: 120_000 }, async () => {
  const added = await fixtureHandle({ op: 'add', dataset, expectedRev: 0, join: corner('prep_rear', '*_Back') });
  assert.equal(added.ok, true, JSON.stringify(added).slice(0, 600));
  const plain = await write({ op: 'set-label', id: 'prep_rear', input: 0, label: 'Insert' });
  assert.equal(plain['ok'], true, JSON.stringify(plain).slice(0, 600));
  assert.equal('verdicts' in plain, false, 'only when asked');

  const brought = await judged({ op: 'batch', ops: [{ op: 'add', join: corner('prep_top', '*_Lid') }] });
  assert.equal(brought.comparedWith, null, 'nothing was compiled before');
  assert.deepEqual(untitled(brought.new), ['prep_top']);
  assert.deepEqual([brought.fixed, brought.carried], [[], []]);
  assert.match(brought.cameras.verdict, /^(pass|fail)$/);
  assert.ok(brought.cameras.steps > 0);
  const rev = readGraph(dataset).rev;
  assert.equal((JSON.parse(fs.readFileSync(storePaths(dataset).report, 'utf8')) as { graphRev: number }).graphRev, rev, 'the report is stored, so the next write compares with it');

  const left = await judged({ op: 'set-label', id: 'prep_top', input: 0, label: 'Insert' });
  assert.equal(left.comparedWith, rev);
  assert.deepEqual([untitled(left.new), untitled(left.carried)], [[], ['prep_top']]);

  const elsewhere = await judged({ op: 'set-label', id: 'prep_rear', input: 0, label: 'Threaded insert' });
  assert.deepEqual([untitled(elsewhere.new), untitled(elsewhere.carried)], [[], []], 'what stands at a step the write left alone is not told again');

  const mended = await judged({ op: 'set-text', id: 'prep_top', title: 'Prepare the lid corner', copies: 'Prepare the other lid corners' });
  assert.ok(mended.fixed.some(key => /TITLE.*\|prep_top\|/.test(key)), JSON.stringify(mended).slice(0, 900));
  assert.deepEqual(untitled(mended.new), []);
});

test('verdicts belongs to the whole write', async () => {
  const { rev } = readGraph(dataset);
  for (const own of [{ op: 'set-label', id: 'prep_top', input: 0, label: 'Nut', verdicts: 'yes' }, { op: 'batch', ops: [{ op: 'set-label', id: 'prep_top', input: 0, label: 'Nut', verdicts: true }] }]) {
    const answer = await write(own);
    assert.equal(answer['ok'], false);
    assert.equal((answer['problems'] as Found[])[0]?.code, 'BAD_SHAPE');
  }
  assert.equal(readGraph(dataset).rev, rev, 'nothing was written');
});
