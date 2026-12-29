// The revision series is guarded: no write, seed or served file moves a project's revision more than
// MAX_REVISION_JUMP past the machine's mark, a read-only server writes no mark, and a test never writes the machine's
// marks. A fixture served at _rev 99999 once raised a real project's mark that way, and its next real write was 100000.
// No geometry here: the store is written directly, in a builder root of its own. The home directory is this test's own,
// so the "machine's" mark directory it guards is a temporary one too.
//
// Run from the repository root: node --test tests/server/joins_revision_guard.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeProject } from '../project_folder.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-revision-guard-'));
const builder = path.join(root, 'builder');
const home = path.join(root, 'home');
const machineMarks = path.join(home, '.local', 'state', 'Monolith', 'Studio', 'project-revisions');
const xdg = path.join(home, 'xdg');
process.env['XDG_STATE_HOME'] = xdg;
process.env['USERPROFILE'] = home;
const marks = path.join(root, 'project-revisions');
process.env['HOME'] = home;
delete process.env['LOCALAPPDATA'];
delete process.env['JOINS_STORE_DIR'];
delete process.env['JOINS_SEQUENCE_DIR'];
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = marks;
const { MAX_REVISION_JUMP, commitGraph, raiseRevisionMark, readGraph, revisionMark, seedServedRevisionMarks, storePaths } = await import('../../server/joins/store.ts');
const { Refused } = await import('../../server/joins/model.ts');
const { seedRevisionMarksOnStart } = await import('../../scripts/serve.ts');
const { configureProjects } = await import('../../server/project_files.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** The project's served sequence in a data root, as the Builder serves it. */
function serve(dataRoot: string, dataset: string, rev: number): string {
  const file = path.join(dataRoot, 'variants', '_sequence', `${dataset}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ format: 'buildthrough-guide-v1', rev, dataset, pages: [] }));
  return file;
}
let n = 0;
const write = (dataset: string): number => {
  const graph = readGraph(dataset, builder);
  return commitGraph(dataset, graph.rev, g => ({ ...structuredClone(g), positions: { ...g.positions, [`p${++n}`]: { name: `part_${n}` } } }), { op: 'fixture', reason: 'A write of the revision guard test.' }, builder).rev;
};
const jump = (error: unknown): boolean => error instanceof Refused && error.problems.some(p => p.code === 'REVISION_JUMP');

test('the bound is far above a real write and far below a fixture', () => {
  assert.equal(MAX_REVISION_JUMP, 1000);
});

test('a raise far above the mark is refused, naming what tried it, and the mark stays', () => {
  raiseRevisionMark('raised', 1867, 'write', builder);
  const file = path.join(marks, 'raised.json'), before = fs.readFileSync(file);
  assert.throws(() => raiseRevisionMark('raised', 99999, 'serve /trial', builder, '/trial/variants/_sequence/raised.json'), (error: unknown) => {
    assert.ok(jump(error));
    const message = (error as InstanceType<typeof Refused>).problems[0]?.message ?? '';
    assert.match(message, /\/trial\/variants\/_sequence\/raised\.json \(serve \/trial\) would move the revision of raised from 1867 to 99999/);
    return true;
  });
  assert.deepEqual(fs.readFileSync(file), before);
  // Within the bound it goes up as before, and it never goes down.
  assert.equal(raiseRevisionMark('raised', 1867 + MAX_REVISION_JUMP, 'write', builder), 1867 + MAX_REVISION_JUMP);
  assert.equal(raiseRevisionMark('raised', 5, 'write', builder), 1867 + MAX_REVISION_JUMP);
});

test('a project with no mark yet starts at the revision it serves, however high', () => {
  assert.equal(revisionMark('fresh', builder), 0);
  assert.equal(raiseRevisionMark('fresh', 99999, 'seed', builder), 99999);
});

test('a write whose store reads a fixture far above the mark is refused, naming the store, and nothing is written', () => {
  raiseRevisionMark('guarded', 1867, 'seed', builder);
  assert.equal(write('guarded'), 1868);
  serve(builder, 'guarded', 99999);
  const paths = storePaths('guarded', builder);
  const graph = fs.readFileSync(paths.graph), history = fs.readFileSync(paths.history);
  assert.throws(() => write('guarded'), (error: unknown) => {
    assert.ok(jump(error));
    assert.ok((error as InstanceType<typeof Refused>).problems[0]?.message.includes(paths.dir), 'the store that tried it is named');
    return true;
  });
  assert.deepEqual(fs.readFileSync(paths.graph), graph);
  assert.deepEqual(fs.readFileSync(paths.history), history);
  assert.equal(revisionMark('guarded', builder), 1868);
  // Without the fixture the next write is the next number.
  fs.rmSync(path.join(builder, 'variants', '_sequence', 'guarded.json'));
  assert.equal(write('guarded'), 1869);
});

test('an authoring server skips a served fixture far above the mark, and a read-only one writes no mark', async () => {
  raiseRevisionMark('served', 1867, 'write', builder);
  const data = path.join(root, 'trial'), project = path.join(root, 'project');
  const serveProject = (rev: number): void => configureProjects([writeProject(project, 'served', { 'guide/sequence.json': { format: 'buildthrough-guide-v1', rev, dataset: 'served', pages: [] } })]);
  serveProject(99999);
  const file = path.join(marks, 'served.json'), before = fs.readFileSync(file);
  for (const mode of [{ readonly: true }]) {
    assert.deepEqual(await seedRevisionMarksOnStart(mode, data, builder), [], `${JSON.stringify(mode)} reports nothing`);
    assert.deepEqual(fs.readFileSync(file), before, `${JSON.stringify(mode)} leaves the mark`);
  }
  const lines = await seedRevisionMarksOnStart({ readonly: false }, data, builder);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', /WARNING: skipped .*sequence\.json: .*from 1867 to 99999/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(seedServedRevisionMarks(data, 'serve', builder).skipped.length, 1);
  // A served guide within the bound still raises it, as an authoring server always did.
  serveProject(1900);
  assert.match((await seedRevisionMarksOnStart({ readonly: false }, data, builder))[0] ?? '', /served 1867 -> 1900/);
  configureProjects([]);
});

test("a test never writes the machine's marks, even when it points the mark directory there", () => {
  assert.ok(process.env['NODE_TEST_CONTEXT'], 'node:test runs this file');
  try {
    fs.mkdirSync(xdg, { recursive: true });
    const alias = path.join(root, 'alias');
    fs.symlinkSync(xdg, alias, 'junction');
    for (const dir of [machineMarks, ...[path.join(home, '.local', 'state'), xdg, alias].map(base => path.join(base, 'buildthrough', 'project-revisions'))]) {
      process.env['MONOLITH_STUDIO_REVISION_DIR'] = dir;
      assert.throws(() => raiseRevisionMark('machine', 5, 'test', builder), /a test may not write this machine's project revision marks/);
      assert.throws(() => write('machine'), /a test may not write this machine's project revision marks/);
      assert.equal(fs.existsSync(dir), false, 'nothing was created there');
    }
  } finally {
    process.env['MONOLITH_STUDIO_REVISION_DIR'] = marks;
  }
});
