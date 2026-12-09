// A graph store's history keeps one receipt per write and nothing derived (server/joins/history_format.ts): the
// physical report's standing and introduced findings are kept as tallies, so a long series of writes of a large graph
// stays in the tens of megabytes. Reading every past revision back (graphAt), the receipts, the acceptance witnesses
// and the draft debt are unchanged. A history written before the rule still reads, and the next write converts it
// once, crash-safe.
//
// Run from the repository root: node --test tests/server/joins_lean_history.test.ts
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-lean-history-'));
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
const { commitGraph, graphAt, leanHistory, leanSteps, readGraph, storePaths, writeOutput } = await import('../../server/joins/store.ts');
const { appendReportReceipt, compileSummary } = await import('../../server/joins/revision_reports.ts');
const { readReceipts } = await import('../../server/joins/audit.ts');
const { acceptanceWitnesses } = await import('../../server/joins/acceptance_history.ts');
const { LEAN_HISTORY_FORMAT, historyIdentity, readLeanMarker } = await import('../../server/joins/history_format.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

type Json = Record<string, unknown>;
const witness = { code: 'SWEEP_COLLISION', join: 'fit', sample: 'small', identity: 'old', proofIdentity: 'whole-route', operationIdentity: 'own-motion',
  motionKeys: ['fit:0'], message: 'synthetic contact', parts: ['plate', 'frame'], operation: 'fit', phase: 'seat', at: 0.5 };
/** A standing finding as a write's physical report lists it: about 2 kB, as on a large authored store. */
const finding = (k: number): Json => ({ join: `j${k % 300}`, sample: 'small', proofIdentity: `proof-${k}`, motionKeys: [`j${k % 300}:0`], code: k % 5 ? 'SWEEP_COLLISION' : 'FLOATING_PART',
  parts: [`occ_${k}`, `occ_${k + 1}`], message: `synthetic finding ${k} `.padEnd(1800, '.'), identity: `id-${k}`, formerIdentities: [] });
/** A write's record as the API makes it: its physical report with the findings standing in the graph. */
const record = (standing: readonly Json[], draft: string[] = []): Json => ({
  op: 'fixture', reason: 'A write of the lean history test.',
  physical: { status: 'incomplete', measured: ['fit'], introduced: draft.map(identity => ({ code: 'SWEEP_COLLISION', identity })), standing, accepted: [{ acceptanceEvidence: witness, accepted: { decision: 'd1' } }] },
  ...(draft.length ? { draft: { findings: draft, invariants: [] } } : {}),
});
let n = 0;
const write = (dataset: string, standing: readonly Json[], draft: string[] = []): number => {
  const graph = readGraph(dataset);
  return commitGraph(dataset, graph.rev, g => ({ ...structuredClone(g), positions: { ...g.positions, [`p${++n}`]: { name: `part_${n}` } } }), record(standing, draft)).rev;
};
const sha = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const receipts = (file: string): unknown[] => readReceipts(file).map(l => ({ malformed: l.malformed, receipt: l.receipt ? { ...l.receipt, start: 0, end: 0 } : null }));
/** Every revision the store recorded, read back through its receipts. */
const everyRevision = (dataset: string): Map<number, string> => {
  const graph = readGraph(dataset), out = new Map<number, string>();
  for (const l of readReceipts(storePaths(dataset).history)) if (l.receipt) {
    for (const rev of [l.receipt.rev, l.receipt.previousRev ?? 0]) {
      const at = graphAt(dataset, graph, rev);
      assert.ok(at, `${dataset} revision ${rev} reads back`);
      out.set(rev, JSON.stringify(at));
    }
  }
  return out;
};

test('a receipt keeps the tallies of the derived findings, its witnesses and its draft debt', () => {
  const standing = Array.from({ length: 500 }, (_v, k) => finding(k));
  write('tally', standing);
  write('tally', standing, ['id-7']);
  const file = storePaths('tally').history;
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Json);
  for (const line of lines) {
    const physical = line['physical'] as Json;
    assert.equal((physical['standing'] as Json)['count'], 500);
    assert.deepEqual((physical['standing'] as Json)['byCode'], { SWEEP_COLLISION: 400, FLOATING_PART: 100 });
    assert.deepEqual(physical['measured'], ['fit']);
    assert.ok(Array.isArray(physical['accepted']), 'accepted findings stay whole');
  }
  assert.deepEqual(((lines[1]?.['physical'] as Json)['introduced'] as Json)['count'], 1);
  assert.deepEqual((lines[1]?.['draft'] as Json)['findings'], ['id-7']);
  assert.ok(fs.statSync(file).size < 8 * 1024, `${fs.statSync(file).size} bytes for two receipts`);
  assert.deepEqual(acceptanceWitnesses(file), [witness]);
  assert.deepEqual(readReceipts(file).map(l => l.receipt?.draft ?? null), [null, { findings: ['id-7'], invariants: [], problems: [] }]);
  everyRevision('tally');
});

test('a history from before the rule still reads, and the next write converts it once, crash-safe', () => {
  const dataset = 'legacy';
  for (let i = 0; i < 6; i++) write(dataset, [], i === 3 ? ['id-3'] : []);
  const paths = storePaths(dataset);
  const expected = everyRevision(dataset);
  // The history as the engine wrote it before the rule: every receipt with its standing findings in full.
  const standing = Array.from({ length: 2000 }, (_v, k) => finding(k));
  const lines = fs.readFileSync(paths.history, 'utf8').trim().split('\n');
  fs.writeFileSync(paths.history, lines.map(line => {
    const r = JSON.parse(line) as Json;
    return JSON.stringify({ ...r, physical: { ...(r['physical'] as Json), standing } });
  }).join('\n') + '\n');
  fs.rmSync(paths.lean, { force: true });
  const fat = fs.statSync(paths.history).size, fatSha = sha(paths.history), fatReceipts = receipts(paths.history), witnesses = acceptanceWitnesses(paths.history);
  assert.ok(fat > 20 * 1024 * 1024, `the old history is large (${fat} bytes)`);
  assert.deepEqual(everyRevision(dataset), expected, 'an old history reads every revision as it is');

  // A conversion stopped after its copy and before the rename leaves the history as it was.
  fs.writeFileSync(`${paths.history}.999.1.lean.tmp`, 'a copy from a crash');
  leanSteps.after = step => { if (step === 'copy') throw new Error('stopped after the copy'); };
  try { assert.throws(() => write(dataset, []), /stopped after the copy/); } finally { delete leanSteps.after; }
  assert.equal(sha(paths.history), fatSha);
  assert.deepEqual(fs.readdirSync(path.dirname(paths.history)).filter(name => name.endsWith('.lean.tmp')), [], 'no copy is left behind');
  assert.equal(readLeanMarker(paths.lean), null);
  assert.deepEqual(everyRevision(dataset), expected);

  // The next write converts it, then appends its own receipt.
  const rev = write(dataset, standing);
  const lean = fs.statSync(paths.history).size;
  assert.ok(lean < 64 * 1024, `${fat} -> ${lean} bytes`);
  assert.deepEqual(receipts(paths.history).slice(0, -1), fatReceipts, 'every receipt the engine reads is unchanged');
  assert.deepEqual(acceptanceWitnesses(paths.history), witnesses);
  const after = everyRevision(dataset);
  for (const [at, graph] of expected) assert.equal(after.get(at), graph, `revision ${at} reads back as it did`);
  assert.ok(graphAt(dataset, readGraph(dataset), rev));
  assert.deepEqual(readLeanMarker(paths.lean), { format: LEAN_HISTORY_FORMAT, identity: historyIdentity(paths.history) });
  assert.deepEqual(readReceipts(paths.history).flatMap(l => l.receipt?.draft?.findings ?? []), ['id-3'], 'the draft debt is kept');

  // A marked history is neither reread nor rewritten.
  const reads = test.mock.method(fs, 'readSync', fs.readSync);
  try {
    assert.equal(leanHistory(paths), false);
    assert.equal(reads.mock.calls.length, 0);
  } finally { reads.mock.restore(); }
  // A history replaced behind the marker is checked again.
  const copy = `${paths.history}.copy`;
  fs.copyFileSync(paths.history, copy);
  fs.renameSync(copy, paths.history);
  assert.equal(leanHistory(paths), false);
  assert.deepEqual(readLeanMarker(paths.lean)?.identity, historyIdentity(paths.history));
});

test('an interrupted last line and malformed lines are kept as they are', () => {
  const dataset = 'torn';
  write(dataset, []);
  const paths = storePaths(dataset);
  const good = fs.readFileSync(paths.history, 'utf8');
  const fat = { ...(JSON.parse(good) as Json), rev: 999998, physical: { status: 'proven', standing: [finding(1), finding(5)] } };
  const torn = JSON.stringify({ ...fat, rev: 999999 }).slice(0, 300);
  fs.writeFileSync(paths.history, `${good}${JSON.stringify(fat)}\nnot json\n!\n${torn}`);
  fs.rmSync(paths.lean, { force: true });
  assert.equal(leanHistory(paths), true);
  const lean = JSON.stringify({ ...fat, physical: { status: 'proven', standing: { count: 2, byCode: { SWEEP_COLLISION: 1, FLOATING_PART: 1 } } } });
  assert.equal(fs.readFileSync(paths.history, 'utf8'), `${good}${lean}\nnot json\n!\n${torn}`);
});

test('80 revisions of a 45 MB graph keep a history under 100 MB, and the store grows under 1 MB a write besides its graph', () => {
  const dataset = 'large';
  const paths = storePaths(dataset);
  // A store whose graph is already 45 MB (450 positions of 100 kB), then 80 writes that each change one of them, each
  // with its physical report standing at 15 000 findings (about 30 MB in full, as a large project write was), and each
  // compiled: the head report and its receipt as compile writes them.
  fs.mkdirSync(paths.dir, { recursive: true });
  const positions = Object.fromEntries(Array.from({ length: 450 }, (_v, k) => [`big${k}`, { name: `part_${k}_${'x'.repeat(100_000)}` }]));
  const empty = readGraph(dataset);
  fs.writeFileSync(paths.graph, JSON.stringify({ ...empty, positions }, null, 2) + '\n');
  assert.ok(fs.statSync(paths.graph).size > 45_000_000);
  const standing = Array.from({ length: 15_000 }, (_v, k) => finding(k));
  const meta = (graphRev: number): Json => ({ format: 'monolith-join-compile-report-v1', dataset, graphRev, stats: { steps: 300, stages: 14, tracks: 3000, groups: 600, carts: 40 },
    steps: Array.from({ length: 300 }, (_v, k) => ({ key: `js_${k}`, join: `j${k}`, kind: 'install', stage: 's', title: `Step ${k}`, beats: 2, families: ['A'], samples: ['a'] })),
    warnings: standing.slice(0, 2000), standing, physical: { status: 'incomplete', findings: standing.slice(0, 6000), accepted: [] } });
  const besidesGraph = (): number => [paths.dir, path.dirname(paths.history)].flatMap(dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => path.join(dir, e.name)))
    .filter(file => file !== paths.graph && file !== paths.notes).reduce((total, file) => total + fs.statSync(file).size, 0);
  // Each write names the revision the write before it returned: reading the 45 MB graph back only for that number cost
  // a seventh of the case.
  let before = besidesGraph(), largest = 0, rev = readGraph(dataset).rev;
  for (let i = 0; i < 80; i++) {
    const next = commitGraph(dataset, rev, g => ({ ...g, positions: { ...g.positions, [`big${i}`]: { name: `part_${i}_${'y'.repeat(100_000)}` } } }), record(standing));
    const summary = compileSummary(meta(next.rev));
    writeOutput(paths.report, summary);
    appendReportReceipt(paths.history, 'compile', next.rev, null, summary);
    rev = next.rev;
    const now = besidesGraph();
    largest = Math.max(largest, now - before);
    before = now;
  }
  assert.ok(largest < 1024 * 1024, `the store grew ${largest} bytes in one write besides its graph`);
  assert.ok(fs.statSync(paths.report).size < 64 * 1024, 'the head report is its summary');
  const size = fs.statSync(paths.history).size;
  assert.ok(size < 100 * 1024 * 1024, `history ${size} bytes`);
  assert.equal(readReceipts(paths.history).filter(l => l.receipt).length, 80);
  const graph = readGraph(dataset), first = readReceipts(paths.history)[0]?.receipt;
  const oldest = graphAt(dataset, graph, first?.previousRev ?? 0);
  assert.equal((oldest?.graph.positions['big79'] as { name: string }).name.slice(0, 9), 'part_79_x', 'the oldest revision reads back');
});
