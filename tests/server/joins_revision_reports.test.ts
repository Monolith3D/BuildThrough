// A store keeps a compact receipt of each compile and gate (server/joins/revision_reports.ts), never their full
// reports: compile-report.json is the head's summary, each revision keeps its summary receipt, a past revision's full
// report is regenerated from its graph on demand, and a full gate's lists go only to the ephemeral root.
// No geometry: SolidCraft is never started here.
//
// Run from the repository root: node --test tests/server/joins_revision_reports.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-revision-reports-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
process.env['MONOLITH_EPHEMERAL_DIR'] = path.join(root, 'ephemeral');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { raiseRevisionMark, storePaths } = await import('../../server/joins/store.ts');
const { COMPILE_SUMMARY_FORMAT, compileSummary, reportsFile } = await import('../../server/joins/revision_reports.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

type Json = Record<string, unknown>;
let rev = 0;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string }) as Json;
  if (answer['ok']) rev = answer['rev'] as number;
  return answer;
}
const why = (answer: Json): string => JSON.stringify(answer['problems'] ?? answer).slice(0, 600);
const receipts = (): Json[] => fs.readFileSync(reportsFile(storePaths('enclosure').history), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Json);

test('compile keeps the summary of its report per revision, and a past revision regenerates its full report', async () => {
  assert.equal((await write({ op: 'add', join: { id: 'unit', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } }))['ok'], true);
  const first = await write({ op: 'add', join: { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'unit', how: { kind: 'path', via: [[100, 0, 100], [0, 0, 100]] } }] } });
  assert.equal(first['ok'], true, why(first));
  const firstRev = rev;
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  assert.equal(compiled['format'], COMPILE_SUMMARY_FORMAT, 'the answer is the summary by default');
  assert.ok(JSON.stringify(compiled).length < 64 * 1024);
  const full = await handle({ op: 'compile', dataset: 'enclosure', report: 'full' }) as Json;
  assert.ok(Array.isArray(full['steps']), 'the full report only when asked for');
  const paths = storePaths('enclosure');
  const stored = JSON.parse(fs.readFileSync(paths.report, 'utf8')) as Json;
  assert.equal(stored['format'], COMPILE_SUMMARY_FORMAT);
  assert.equal(stored['steps'], (full['steps'] as unknown[]).length);
  assert.deepEqual(stored['stats'], full['stats']);
  assert.ok(fs.statSync(paths.report).size < 64 * 1024);
  assert.equal(receipts().filter(r => r['kind'] === 'compile').length, 1, 'an unchanged summary of the same revision is kept once');

  const second = await write({ op: 'set-text', id: 'unit', reason: 'A second revision of the report test.', title: 'Tape the rear sheet' });
  assert.equal(second['ok'], true, why(second));
  assert.equal((await handle({ op: 'compile', dataset: 'enclosure' }) as Json)['ok'], true);
  assert.deepEqual(receipts().map(r => r['rev']), [firstRev, rev]);

  const kept = await handle({ op: 'compile', dataset: 'enclosure', rev: firstRev, write: false }) as Json;
  assert.equal(kept['kept'], true);
  assert.equal(kept['steps'], stored['steps']);
  const regenerated = await handle({ op: 'compile', dataset: 'enclosure', rev: firstRev, write: false, report: 'full' }) as Json;
  assert.equal(regenerated['regenerated'], true, why(regenerated));
  assert.deepEqual(regenerated['steps'], full['steps'], 'the full report of a past revision comes back from its graph');
  assert.equal((await handle({ op: 'compile', dataset: 'enclosure', rev: firstRev }) as Json)['ok'], false, 'a past revision is never written');
});

test('a full gate writes its lists once under the ephemeral root and keeps a summary receipt', async () => {
  const gate = await handle({ op: 'gate', dataset: 'enclosure', full: true }) as Json;
  assert.equal(gate['ok'], true, why(gate));
  const full = gate['full'] as Json;
  assert.ok(String(full['path']).startsWith(path.join(root, 'ephemeral') + path.sep));
  assert.equal(fs.statSync(String(full['path'])).size, full['bytes']);
  const last = receipts().at(-1) as Json;
  assert.equal(last['kind'], 'gate');
  assert.equal((last['summary'] as Json)['admitted'], gate['admitted']);
  assert.ok(JSON.stringify(last).length < 8 * 1024);
});

test('a renumber moves the report receipts with their revisions, and an obsolete number reads nothing', async () => {
  const paths = storePaths('enclosure');
  const before = receipts().filter(r => r['kind'] === 'compile').map(r => r['rev'] as number);
  const oldest = Math.min(...before);
  // The store as written before the one-revision rule: receipts never reserved, the project's revision far above it.
  fs.writeFileSync(paths.history, fs.readFileSync(paths.history, 'utf8').split('\n').map(l => l ? JSON.stringify({ ...JSON.parse(l) as Json, reserved: undefined }) : l).join('\n'));
  raiseRevisionMark('enclosure', rev + 100, 'test');
  const lifted = await handle({ op: 'renumber', dataset: 'enclosure', expectedRev: rev }) as Json;
  assert.equal(lifted['ok'], true, why(lifted));
  const offset = (lifted['renumbered'] as Json)['offset'] as number;
  assert.ok(offset > 0);
  rev = lifted['rev'] as number;
  assert.deepEqual(receipts().filter(r => r['kind'] === 'compile').map(r => r['rev']), before.map(at => at + offset), 'every receipt moved with its revision');
  assert.ok(!fs.readdirSync(path.dirname(paths.history)).some(name => name.includes('reports.jsonl.before-')), 'no copy of the receipts is left');
  const obsolete = await handle({ op: 'compile', dataset: 'enclosure', rev: oldest, write: false }) as Json;
  assert.equal(obsolete['ok'], false);
  assert.deepEqual((obsolete['problems'] as Json[]).map(p => p['code']), ['UNKNOWN_REVISION']);
  const moved = await handle({ op: 'compile', dataset: 'enclosure', rev: oldest + offset, write: false }) as Json;
  assert.equal(moved['kept'], true, why(moved));
  assert.equal(moved['graphRev'], oldest + offset);
});

test('a warning-only report keeps examples of its warnings', () => {
  const warnings = Array.from({ length: 40 }, (_v, k) => ({ code: k % 2 ? 'HEAD_FOLDED' : 'LOOSE_WHEN_TURNED', join: `j${k}`, message: `warning ${k} `.padEnd(900, '.') }));
  const summary = compileSummary({ dataset: 'x', graphRev: 3, steps: [], stats: {}, warnings, standing: [], physical: { status: 'proven', findings: [], accepted: [] } });
  assert.equal(summary['verdict'], 'pass');
  assert.deepEqual(summary['examples'], []);
  const examples = summary['warningExamples'] as Json[];
  assert.deepEqual(examples.map(e => e['code']), ['LOOSE_WHEN_TURNED', 'HEAD_FOLDED', 'LOOSE_WHEN_TURNED', 'HEAD_FOLDED', 'LOOSE_WHEN_TURNED', 'HEAD_FOLDED']);
  assert.equal(examples[0]?.['join'], 'j0');
  assert.ok(examples.every(e => String(e['message']).length <= 300));
  assert.equal(summary['moreWarnings'], 34);
});
