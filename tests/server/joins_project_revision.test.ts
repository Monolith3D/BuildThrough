// One revision per project: each project has one revision number that only goes up, shared by the graph and its
// compiled sequence. Every write reserves the project's next revision under the machine's high-water mark, so a new
// store continues from the highest revision the project ever had, two stores never share a number, and a failed write
// burns its number. A store from before the rule below the floor is renumbered on its next write or by the renumber op,
// and a renumber stopped at any step is settled on the next read. No geometry here: the store is written directly, in a
// builder root of its own, and the high-water marks are this test's own.
//
// Run from the repository root: node --test tests/server/joins_project_revision.test.ts
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { writeProject } from '../project_folder.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-project-revision-'));
const builder = path.join(root, 'builder');
delete process.env['JOINS_STORE_DIR'];
delete process.env['JOINS_SEQUENCE_DIR'];
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
const { commitGraph, commitSteps, graphAt, projectRevisionFloor, raiseRevisionMark, readGraph, revisionMark, seedRevisionMark, seedServedRevisionMarks, storePaths, storedGraphSha } = await import('../../server/joins/store.ts');
const { readReceipts } = await import('../../server/joins/history.ts');
const { configureProjects } = await import('../../server/project_files.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** The guide the Builder serves for a project, at a revision. */
function serve(dataset: string, rev: number): void {
  const file = path.join(builder, 'variants', '_sequence', `${dataset}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, guideFile(rev, dataset));
}
const guideFile = (rev: number, dataset?: string): string => JSON.stringify({ format: 'buildthrough-guide-v1', rev, ...(dataset ? { dataset } : {}), pages: [] });
let n = 0;
/** One write of a store, by its stored revision, as the API makes it. */
const write = (dataset: string): number => {
  const graph = readGraph(dataset, builder);
  return commitGraph(dataset, graph.rev, g => ({ ...structuredClone(g), positions: { ...g.positions, [`p${++n}`]: { name: `part_${n}` } } }), { op: 'fixture', reason: 'A write of the revision test.' }, builder).rev;
};
const revs = (dataset: string): number[] => readReceipts(storePaths(dataset, builder).history).flatMap(l => l.receipt ? [l.receipt.rev] : []);
/** A store written before the rule: its receipts were never reserved, its numbers from 1, and the machine has no mark of it. */
const legacy = (dataset: string, writes: number): void => {
  for (let i = 0; i < writes; i++) write(dataset);
  const file = storePaths(dataset, builder).history;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').map(l => l ? JSON.stringify({ ...JSON.parse(l) as object, reserved: undefined }) : l).join('\n'));
  fs.rmSync(path.join(root, 'project-revisions', `${dataset}.json`));
};
/** Every revision of a store reads back through its receipts, gaps included. */
const readsBack = (dataset: string): void => {
  const graph = readGraph(dataset, builder);
  for (const rev of revs(dataset)) assert.ok(graphAt(dataset, graph, rev, builder), `${dataset} revision ${rev} reads back`);
};

test('a project with nothing served starts at 1', () => {
  assert.equal(projectRevisionFloor('unserved', builder).rev, 0);
  assert.equal(write('unserved'), 1);
  assert.equal(write('unserved'), 2);
});

test('a new graph for a project served at revision 2705 starts at 2706', () => {
  serve('served', 2705);
  assert.equal(projectRevisionFloor('served', builder).rev, 2705);
  assert.equal(write('served'), 2706);
  assert.equal(write('served'), 2707);
  // The revision before the store's first write reads back as the empty graph. The numbers it skipped are not its own.
  const graph = readGraph('served', builder);
  assert.equal(graphAt('served', graph, 0, builder)?.graph.joins.length, 0);
  assert.equal(graphAt('served', graph, 2705, builder), null, 'a number the store skipped is no revision of it');
  assert.ok(graphAt('served', graph, 2706, builder));
  assert.deepEqual(graph.audit, { since: 2706 });
});

test('a store from before the rule at rev 69, for a project served at 2705, is renumbered by its next write, its order and receipts kept', () => {
  legacy('fork', 69);
  assert.equal(readGraph('fork', builder).rev, 69);
  const before = readGraph('fork', builder), at40 = graphAt('fork', before, 40, builder);
  assert.ok(at40);
  serve('fork', 2705);
  // rev n becomes 2705 + n: the store's first write follows the floor, the write follows the renumbered store.
  const next = write('fork');
  assert.equal(next, 2775);
  assert.deepEqual(revs('fork'), Array.from({ length: 70 }, (_, i) => 2706 + i), 'one series, in order, above the floor');
  const graph = readGraph('fork', builder);
  assert.deepEqual(graph.audit, { since: 2706 });
  const lifted = graphAt('fork', graph, 2745, builder);
  assert.ok(lifted, 'a renumbered revision reads back through its receipts');
  assert.deepEqual(lifted.graph.positions, at40.graph.positions);
  assert.equal(lifted.sha256, at40.sha256, 'renumbered, the receipts still name the graphs they made');
  assert.equal(graphAt('fork', graph, 2705, builder)?.graph.joins.length, 0);
  const last = readReceipts(storePaths('fork', builder).history).at(-1)?.receipt;
  assert.deepEqual([last?.rev, last?.previousRev, last?.graphSha256], [2775, 2774, storedGraphSha('fork', builder)]);
  assert.ok(fs.existsSync(`${storePaths('fork', builder).history}.before-2775`), 'the history as it was is kept beside it');
  // It never goes lower again: the next write is the next revision.
  assert.equal(write('fork'), 2776);
  assert.equal(revisionMark('fork', builder), 2776);
});

test('the renumber op lifts a store from before the rule in one step that changes nothing, and leaves one in line alone', () => {
  legacy('lift', 3);
  serve('lift', 500);
  const before = readGraph('lift', builder);
  const renumber = (expected: number) => commitGraph('lift', expected, g => structuredClone(g), { op: 'renumber', reason: 'Lift the store above the project revision.' }, builder, { onlyBelowFloor: true });
  const lifted = renumber(3);
  assert.equal(lifted.rev, 504);
  assert.deepEqual(lifted.renumbered && { offset: lifted.renumbered.offset, from: lifted.renumbered.from, to: lifted.renumbered.to, floor: lifted.renumbered.floor }, { offset: 500, from: 3, to: 503, floor: 500 });
  assert.deepEqual(revs('lift'), [501, 502, 503, 504]);
  const after = readGraph('lift', builder);
  assert.deepEqual({ ...after, rev: 0, audit: null }, { ...before, rev: 0, audit: null }, 'the graph is the same graph');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(storePaths('lift', builder).graph)).digest('hex');
  assert.equal(renumber(504).rev, 504, 'a store in line is left as it is');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(storePaths('lift', builder).graph)).digest('hex'), sha);
  assert.deepEqual(revs('lift'), [501, 502, 503, 504]);
});

test('the highest revision ever had is kept: a served file restored to 10 does not bring a new graph back to 11', () => {
  // Served at 2705 (write-sequence raises the mark as it writes), then the file restored to an old revision.
  raiseRevisionMark('restored', 2705, 'write-sequence', builder);
  serve('restored', 10);
  assert.equal(write('restored'), 2706);
  // A write raises it too: the store removed and the file restored again, a new graph still goes above it.
  fs.rmSync(storePaths('restored', builder).dir, { recursive: true });
  fs.rmSync(storePaths('restored', builder).history, { force: true });
  assert.equal(write('restored'), 2707);
  // It never goes down.
  const file = path.join(root, 'project-revisions', 'restored.json'), before = fs.readFileSync(file);
  assert.equal(raiseRevisionMark('restored', 5, 'write-sequence', builder), 2707);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(revisionMark('restored', builder), 2707);
});

test('a second checkout of the machine sees the high-water mark of the first', () => {
  // The default place: beside the per-checkout state roots, shared by every checkout.
  const saved = { state: process.env['MONOLITH_STUDIO_STATE_ROOT'], local: process.env['LOCALAPPDATA'], marks: process.env['MONOLITH_STUDIO_REVISION_DIR'] };
  delete process.env['MONOLITH_STUDIO_STATE_ROOT'];
  delete process.env['MONOLITH_STUDIO_REVISION_DIR'];
  process.env['LOCALAPPDATA'] = path.join(root, 'appdata');
  try {
    const first = path.join(root, 'checkouts', 'first'), second = path.join(root, 'checkouts', 'second');
    const once = (checkout: string): number => commitGraph('shared', readGraph('shared', checkout).rev, g => ({ ...structuredClone(g), positions: { ...g.positions, [`p${++n}`]: { name: `part_${n}` } } }), { op: 'fixture', reason: 'A write of one checkout.' }, checkout).rev;
    assert.notEqual(storePaths('shared', first).history, storePaths('shared', second).history, 'each checkout keeps its own state');
    assert.equal(once(first), 1);
    assert.equal(once(first), 2);
    assert.equal(revisionMark('shared', second), 2);
    assert.equal(once(second), 3, 'the second checkout continues from the first');
    assert.equal(fs.existsSync(path.join(root, 'appdata', 'Monolith', 'Studio', 'project-revisions', 'shared.json')), true);
  } finally {
    process.env['MONOLITH_STUDIO_STATE_ROOT'] = saved.state;
    process.env['MONOLITH_STUDIO_REVISION_DIR'] = saved.marks;
    if (saved.local === undefined) delete process.env['LOCALAPPDATA']; else process.env['LOCALAPPDATA'] = saved.local;
  }
});

// A process stopped after each step of a renumbering write: the next read settles the store, which then reads as if
// the renumber had all happened (the graph was written) or never begun, and writes on as one series.
const STEPS = ['intent', 'history', 'receipt', 'notes', 'graph'] as const;
const store = path.resolve(import.meta.dirname, '../../server/joins/store.ts');
for (const stop of STEPS) test(`a renumber stopped after its ${stop} step is settled on the next read`, () => {
  const dataset = `stopped-${stop}`;
  legacy(dataset, 3);
  serve(dataset, 500);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const [store, builder, dataset, stop] = process.argv.slice(1);
    const { commitGraph, readGraph, commitSteps } = await import(store);
    commitSteps.after = step => { if (step === stop) process.exit(86); };
    const graph = readGraph(dataset, builder);
    commitGraph(dataset, graph.rev, g => ({ ...structuredClone(g), positions: { ...g.positions, stopped: { name: 'stopped' } } }), { op: 'fixture', reason: 'A write stopped part way.' }, builder);
    process.exit(0);
  `, store, builder, dataset, stop], { encoding: 'utf8', env: process.env });
  assert.equal(child.status, 86, child.stderr);
  const paths = storePaths(dataset, builder);
  assert.equal(fs.existsSync(paths.renumber), true, 'the stop left its intent');
  const graph = readGraph(dataset, builder);
  assert.equal(fs.existsSync(paths.renumber), false, 'reading settled it');
  const done = stop === 'graph';
  assert.equal(graph.rev, done ? 504 : 3);
  assert.deepEqual(revs(dataset), done ? [501, 502, 503, 504] : [1, 2, 3]);
  assert.equal('stopped' in graph.positions, done);
  readsBack(dataset);
  // The block was reserved before anything moved, so it stays taken either way.
  assert.equal(revisionMark(dataset, builder), 504);
  // It writes on above the floor: a renumber undone runs again into a new block.
  const next = write(dataset);
  assert.equal(next, done ? 505 : 508);
  assert.deepEqual(revs(dataset), done ? [501, 502, 503, 504, 505] : [505, 506, 507, 508]);
  readsBack(dataset);
});

test('a write that fails after reserving burns its number: the store keeps its revision, the next write goes above the burned one', () => {
  for (let i = 0; i < 2; i++) write('burned');
  const before = fs.readFileSync(storePaths('burned', builder).graph), history = fs.readFileSync(storePaths('burned', builder).history);
  for (const step of ['reserved', 'graph'] as const) {
    commitSteps.after = at => { if (at === step) throw new Error(`stopped at ${at}`); };
    try { assert.throws(() => write('burned'), new RegExp(`stopped at ${step}`)); } finally { delete commitSteps.after; }
    assert.equal(readGraph('burned', builder).rev, 2, 'the store is at its old revision');
    assert.deepEqual(fs.readFileSync(storePaths('burned', builder).graph), before);
    assert.deepEqual(fs.readFileSync(storePaths('burned', builder).history), history);
  }
  assert.equal(revisionMark('burned', builder), 4, 'the mark holds both reserved numbers');
  assert.equal(write('burned'), 5, 'the next write goes one above the mark, never reusing 3 or 4');
  assert.deepEqual(revs('burned'), [1, 2, 5]);
  readsBack('burned');
  assert.equal(graphAt('burned', readGraph('burned', builder), 3, builder), null, 'a burned number is no revision');
});

test('a refusal decided before reserving takes no number', () => {
  write('refused');
  assert.throws(() => commitGraph('refused', 1, () => { throw new Error('refused before reserving'); }, { op: 'fixture', reason: 'r' }, builder), /refused before reserving/);
  assert.throws(() => commitGraph('refused', 0, g => g, { op: 'fixture', reason: 'r' }, builder), /revision 1/);
  assert.equal(revisionMark('refused', builder), 1);
  assert.equal(write('refused'), 2);
});

test('two stores of one project in two checkouts, written at once, never share a revision', async () => {
  const { spawn } = await import('node:child_process');
  const checkouts = ['one', 'two'].map(name => path.join(root, 'concurrent', name));
  const run = (checkout: string): Promise<number> => new Promise(resolve => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const [store, checkout] = process.argv.slice(1);
      const { commitGraph, readGraph } = await import(store);
      for (let i = 0; i < 15; i++) {
        const graph = readGraph('together', checkout);
        commitGraph('together', graph.rev, g => ({ ...structuredClone(g), positions: { ...g.positions, ['p' + i]: { name: 'x' + i } } }), { op: 'fixture', reason: 'A write of one of two stores.' }, checkout);
      }
    `, store, checkout], { stdio: 'inherit', env: { ...process.env, MONOLITH_STUDIO_STATE_ROOT: `${checkout}-state` } });
    child.on('exit', code => resolve(code ?? 1));
  });
  assert.deepEqual(await Promise.all(checkouts.map(run)), [0, 0]);
  const taken = checkouts.flatMap(checkout => readReceipts(path.join(`${checkout}-state`, 'joins', 'together.history.jsonl')).flatMap(l => l.receipt ? [l.receipt.rev] : []));
  assert.equal(taken.length, 30);
  assert.equal(new Set(taken).size, 30, `every revision is one store's: ${taken.join(' ')}`);
  assert.equal(revisionMark('together', builder), Math.max(...taken));
  for (const checkout of checkouts) {
    process.env['MONOLITH_STUDIO_STATE_ROOT'] = `${checkout}-state`;
    const graph = readGraph('together', checkout);
    for (const l of readReceipts(path.join(`${checkout}-state`, 'joins', 'together.history.jsonl'))) if (l.receipt) assert.ok(graphAt('together', graph, l.receipt.rev, checkout), `revision ${l.receipt.rev} reads back across the numbers the other store took`);
  }
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
});

test('seeding raises a mark from a served sequence file, and what a server serves seeds every project, never lowering one', async () => {
  // Another checkout serves the project at a revision this one never saw.
  const elsewhere = path.join(root, 'elsewhere');
  const guided = (id: string, rev: number, of = id): string => path.join(writeProject(path.join(elsewhere, id), id, { 'guide/sequence.json': guideFile(rev, of) }), 'guide', 'sequence.json');
  const file = guided('seeded', 652);
  assert.deepEqual(seedRevisionMark('seeded', file, 'seed', builder), { before: 0, mark: 652, named: 652 });
  assert.equal(write('seeded'), 653);
  fs.writeFileSync(file, guideFile(10, 'seeded'));
  assert.deepEqual(seedRevisionMark('seeded', file, 'seed', builder), { before: 653, mark: 653, named: 10 }, 'never lowered');
  const other = guided('other', 2705);
  // A guide that names another project than the folder it lies in is skipped with why, and raises nothing.
  const misnamed = guided('misnamed', 9000, 'other');
  configureProjects([elsewhere]);
  const served = seedServedRevisionMarks(root, 'serve', builder);
  configureProjects([]);
  assert.deepEqual(served.raised, [{ dataset: 'other', before: 0, mark: 2705 }]);
  assert.deepEqual(served.skipped.map(s => s.file), [misnamed]);
  assert.match(served.skipped[0]?.why ?? '', /guide of other, not of misnamed/);
  assert.equal(revisionMark('misnamed', builder), 0);
  assert.equal(revisionMark('other', builder), 2705, 'the misnamed file never raises the dataset it names either');
  assert.equal(write('other'), 2706);
  // The op answers the same.
  const { handle } = await import('../../server/joins/api.ts');
  const answer = await handle({ op: 'seed', dataset: 'seeded', file }) as unknown as { ok: boolean; mark: number; before: number };
  assert.deepEqual([answer.ok, answer.before, answer.mark], [true, 653, 653]);
  assert.equal((await handle({ op: 'seed', dataset: 'seeded', file: path.join(elsewhere, 'missing.json') })).ok, false);
  // A file of another dataset never raises this one's mark.
  const mismatch = await handle({ op: 'seed', dataset: 'second-target', file: other }) as unknown as { ok: boolean; problems: { code: string }[] };
  assert.deepEqual([mismatch.ok, mismatch.problems.map(p => p.code)], [false, ['SEED_DATASET_MISMATCH']]);
  assert.equal(revisionMark('second-target', builder), 0);
  // Nor does one that names no dataset.
  const unnamed = path.join(elsewhere, 'unnamed.json');
  fs.writeFileSync(unnamed, guideFile(2705));
  assert.throws(() => seedRevisionMark('unnamed', unnamed, 'seed', builder), /SEED_DATASET_MISMATCH|not of unnamed/);
  assert.equal(revisionMark('unnamed', builder), 0);
});

test('a served file that names another dataset, or none, counts for nothing in the floor of a graph write', () => {
  const file = path.join(builder, 'variants', '_sequence', 'second-target.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, guideFile(2705, 'other'));
  const floor = projectRevisionFloor('second-target', builder);
  assert.equal(floor.rev, 0);
  assert.deepEqual(floor.sources.filter(source => source.file === file), []);
  assert.match(floor.ignored[0] ?? '', /guide of other, not of second-target/);
  assert.equal(write('second-target'), 1, 'never 2706: the file is not this project');
  fs.writeFileSync(file, guideFile(2705));
  assert.match(projectRevisionFloor('second-target', builder).ignored[0] ?? '', /guide of no named dataset/);
  assert.equal(write('second-target'), 2);
  // Named as this project's, it counts (within MAX_REVISION_JUMP of the mark: joins_revision_guard.test.ts).
  fs.writeFileSync(file, guideFile(705, 'second-target'));
  assert.equal(write('second-target'), 706);
});

test('a write after an older plan is restored branches off, and the later revisions still read back once their plan returns', () => {
  const graphFile = storePaths('branch', builder).graph, notesFile = storePaths('branch', builder).notes, kept = new Map<number, [string, string | null]>();
  const keep = (): void => { kept.set(readGraph('branch', builder).rev, [fs.readFileSync(graphFile, 'utf8'), fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : null]); };
  const restore = (rev: number): void => {
    const [graph, notes] = kept.get(rev) as [string, string | null];
    fs.writeFileSync(graphFile, graph);
    if (notes !== null) fs.writeFileSync(notesFile, notes);
  };
  for (let i = 0; i < 6; i++) { write('branch'); keep(); }
  restore(2);
  assert.equal(write('branch'), 7);
  keep();
  assert.deepEqual(revs('branch'), [1, 2, 3, 4, 5, 6, 7], 'nothing of the later history is removed');
  const branched = readGraph('branch', builder);
  assert.deepEqual([7, 2, 1].map(rev => !!graphAt('branch', branched, rev, builder)), [true, true, true]);
  assert.equal(graphAt('branch', branched, 4, builder), null, 'revision 4 is not part of this branch');
  restore(6);
  const back = readGraph('branch', builder);
  for (const rev of [1, 2, 3, 4, 5, 6]) assert.equal(JSON.stringify(graphAt('branch', back, rev, builder)?.graph.positions), JSON.stringify((JSON.parse((kept.get(rev) as [string, string | null])[0]) as { positions: unknown }).positions), `revision ${rev} reads back`);
  // Restored by one revision only, the last write is kept as well.
  restore(5);
  assert.equal(write('branch'), 8);
  assert.deepEqual(revs('branch'), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(graphAt('branch', readGraph('branch', builder), 5, builder));
  // A write that fails takes back its own receipt and nothing else.
  restore(6);
  commitSteps.after = step => { if (step === 'notes') throw new Error('stopped'); };
  try { assert.throws(() => write('branch'), /stopped/); } finally { delete commitSteps.after; }
  assert.deepEqual(revs('branch'), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('a store with neither a mark nor a guide never gives a number of its later receipts again', () => {
  const graphFile = storePaths('unmarked', builder).graph;
  write('unmarked'); write('unmarked');
  const older = fs.readFileSync(graphFile, 'utf8');
  legacy('unmarked', 4);
  const newest = fs.readFileSync(graphFile, 'utf8');
  fs.writeFileSync(graphFile, older);
  assert.equal(write('unmarked'), 7);
  assert.deepEqual(revs('unmarked'), [1, 2, 3, 4, 5, 6, 7]);
  fs.writeFileSync(graphFile, newest);
  const back = readGraph('unmarked', builder);
  for (const rev of [1, 2, 3, 4, 5, 6]) assert.ok(graphAt('unmarked', back, rev, builder), `revision ${rev} reads back`);
});

test('a receipt cut off while it was written, or without a whole revision, moves no number', () => {
  for (const [id, line] of [['cut-off', '{"rev":2000,"reason":"cut off"}'], ['half', '{"rev":3.5}\n'], ['below', '{"rev":-4}\n']] as const) {
    assert.equal(write(id), 1);
    fs.appendFileSync(storePaths(id, builder).history, line);
    assert.deepEqual([write(id), write(id)], [2, 3], id);
  }
  for (const [i, line] of ['{"rev":1}', '{"rev":-4}\n', '{"rev":1.5}\n'].entries()) {
    const id = `restored-tail-${i}`, { graph, notes, history } = storePaths(id, builder);
    write(id); write(id);
    const older = [graph, notes].filter(file => fs.existsSync(file)).map(file => [file, fs.readFileSync(file, 'utf8')] as const);
    for (let n = 0; n < 4; n++) write(id);
    for (const [file, text] of older) fs.writeFileSync(file, text);
    fs.appendFileSync(history, line);
    assert.equal(write(id), 7, line);
    assert.ok(graphAt(id, readGraph(id, builder), 2, builder), `${line}: revision 2 reads back`);
  }
});

test('a restored store from before the rule is renumbered without its later receipts, which stay in the kept history', () => {
  for (let i = 0; i < 2; i++) write('restored-fork');
  const graphFile = storePaths('restored-fork', builder).graph, older = fs.readFileSync(graphFile, 'utf8');
  legacy('restored-fork', 2);
  fs.writeFileSync(graphFile, older);
  serve('restored-fork', 100);
  assert.equal(write('restored-fork'), 103);
  assert.deepEqual(revs('restored-fork'), [101, 102, 103], 'one series, no number twice');
  assert.deepEqual(readReceipts(`${storePaths('restored-fork', builder).history}.before-103`).map(l => l.receipt?.rev), [1, 2, 3, 4]);
  readsBack('restored-fork');
});

test('a restored plan from before the rule takes no receipt of the shared numbering away', () => {
  const { graph, history } = storePaths('upgraded', builder), read = (): string => fs.readFileSync(graph, 'utf8');
  write('upgraded'); write('upgraded');
  const second = read();
  legacy('upgraded', 4);
  const sixth = read();
  fs.writeFileSync(graph, second);
  assert.equal(write('upgraded'), 7);
  const seventh = read();
  for (const [i, older] of [sixth, second, sixth].entries()) {
    fs.writeFileSync(graph, older);
    assert.equal(write('upgraded'), 8 + i);
    assert.deepEqual(revs('upgraded'), Array.from({ length: 8 + i }, (_, n) => n + 1));
  }
  serve('upgraded', 100);
  fs.writeFileSync(graph, sixth);
  assert.equal(write('upgraded'), 101, 'nor when the project has moved on elsewhere');
  assert.deepEqual(revs('upgraded'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 101]);
  fs.writeFileSync(graph, seventh);
  for (const rev of [1, 2, 7]) assert.ok(graphAt('upgraded', readGraph('upgraded', builder), rev, builder), `revision ${rev} reads back`);
  assert.deepEqual(fs.readdirSync(path.dirname(history)).filter(name => name.includes('upgraded') && name.includes('.before-')), [], 'nothing was renumbered');
});

test('a plan file from before a renumbering, put back, leaves the renumbered receipts where they are', () => {
  write('put-back');
  legacy('put-back', 2);
  const graph = storePaths('put-back', builder).graph, older = fs.readFileSync(graph, 'utf8');
  serve('put-back', 100);
  const first = write('put-back'), kept = revs('put-back'), newest = fs.readFileSync(graph, 'utf8');
  fs.writeFileSync(graph, older);
  const next = write('put-back');
  assert.ok(next > first);
  assert.deepEqual(revs('put-back').slice(0, kept.length), kept);
  fs.writeFileSync(graph, newest);
  for (const rev of kept) assert.ok(graphAt('put-back', readGraph('put-back', builder), Number(rev), builder), `revision ${rev} reads back`);
});
