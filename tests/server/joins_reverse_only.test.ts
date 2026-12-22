// A guide is authored in reverse, from the assembled machine down, and only that way. Anything no join takes is the
// rest of the machine, implicitly: a join takes off it as {result: 'rest'}. A given that lists parts, or a unit chain
// that never connects to the assembled machine, would start the guide from loose parts, so adopt and write-sequence
// refuse it. A write that adds one is stored and a compile compiles the rest, each answering it as a finding on the join
// it concerns (findings, not refusals). Reads still answer and list what is left, so a forward graph can be migrated over several
// writes, and the implicit rest answers the reads that name it.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_reverse_only.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-reverse-only-'));
process.env.JOINS_STORE_DIR = root;
process.env.MONOLITH_STUDIO_STATE_ROOT = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env.JOINS_SEQUENCE_DIR = path.join(root, 'output');
process.env.JOINS_DEFLECTION_FILE = path.join(root, 'deflections.json');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { handle } = await import('../../server/joins/api.ts');
const { readGraph, storePaths, writeOutput } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface Problem { code: string; join?: string; message: string; warning?: boolean; alternatives?: string[]; subject?: string; sample?: string }
interface Read { id: string; base?: { result?: string } }
interface Finding extends Problem { kind: string; steps: string[]; measured: string; expected: string; verify: string }
interface Answer { ok: boolean; rev?: number; problems?: Problem[]; findings?: Finding[]; proposedGraph?: { joins: Read[] }; walk?: string[]; graph?: { joins: Read[] }; migration?: { complete: boolean; todo: Problem[] } }

const frame = { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] };
const sheet = { id: 'sheet', verb: 'given', parts: [{ name: '*_back_sheet' }] };
// A store seeded below the project's served revision goes above it on its first write (one revision per project), so a
// later write names the revision the one before it answered.
const store = (joins: (Json & { id: string })[], rev = 0, extra: Json = {}) => {
  const paths = storePaths('enclosure');
  fs.rmSync(paths.history, { force: true });
  const steps = joins.some(j => j.id === 'install') ? { install: { title: 'Fit the rear sheet' } } : {};
  writeOutput(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev, presentation: { steps }, positions: {}, joins, ...extra });
  return paths;
};
/** The forward graph: the sheet supplied loose by a given that lists it, then fitted to the frame. */
const forward = () => store([frame, sheet, { id: 'install', verb: 'join', chapter: 'Build', base: { result: 'frame' }, inputs: [{ result: 'sheet', how: { kind: 'place', dir: '-y', distance: 100 } }] }], 3);
const ask = (req: Json): Promise<Answer> => handle({ dataset: 'enclosure', ...req } as never);
/** A write stored with the finding it made, which says what, where, measured against expected and how to verify. */
const found = (answer: Answer, join: string): Finding => {
  assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 400));
  const finding = (answer.findings ?? []).find(p => p.code === 'REVERSE_AUTHORING_REQUIRED' && p.join === join);
  assert.ok(finding, JSON.stringify(answer.findings).slice(0, 600));
  assert.equal(finding.kind, 'forward');
  assert.deepEqual([finding.measured, finding.expected], ['built from loose parts', 'comes off the rest of the machine']);
  assert.match(finding.verify, /migration\.todo/);
  assert.ok(Array.isArray(finding.steps));
  return finding;
};
/** The graph file as it was, and no history: the next write is made against the same revision again. */
const restore = (bytes: Buffer): void => { const paths = storePaths('enclosure'); writeOutput(paths.graph, JSON.parse(bytes.toString('utf8'))); fs.rmSync(paths.history, { force: true }); };
const foundForward = (answer: Answer, join: string): void => {
  const finding = found(answer, join);
  assert.match(finding.message, /starts the guide from loose parts/);
  assert.ok((finding.alternatives ?? []).some(a => a.includes(`drop ${join}`) && a.includes('rest')), JSON.stringify(finding.alternatives));
};

test('a write that adds a given listing parts is stored with the finding, a batch too, and its compile finds it', async () => {
  for (const req of [
    { op: 'add', join: sheet },
    { op: 'batch', ops: [{ op: 'add', join: frame }, { op: 'add', join: sheet }] },
  ]) {
    const paths = store([]);
    const written = await ask({ expectedRev: 0, reason: 'Supply the sheet loose.', ...req });
    foundForward(written, 'sheet');
    assert.equal(readGraph('enclosure').rev, written.rev, `${req.op}: the write is stored`);
    assert.ok(readGraph('enclosure').joins.some(j => j.id === 'sheet'));
    assert.equal(fs.existsSync(paths.history), true, `${req.op}: with its receipt`);
    foundForward(await ask({ op: 'compile', write: false, report: 'full' }), 'sheet');
  }
  // Editing a join into a given that lists parts is found the same way.
  store([frame]);
  foundForward(await ask({ op: 'edit', expectedRev: 0, reason: 'Supply the frame loose.', id: 'frame', set: { verb: 'given' } }), 'frame');
  // The rest written out as a given without parts is still accepted, under any id.
  store([]);
  const rest = await ask({ op: 'add', expectedRev: 0, reason: 'The assembled machine.', join: { id: 'machine', verb: 'given' } });
  assert.equal(rest.ok, true, JSON.stringify(rest).slice(0, 400));
  assert.deepEqual(readGraph('enclosure').joins.map(j => j.id), ['machine']);
});

test('a join takes off the implicit rest by its fixed id, and the stored graph never holds the rest', async () => {
  store([]);
  const install = { id: 'install', chapter: 'Build', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] };
  const proposed = await ask({ op: 'check', geometry: false, propose: [{ op: 'add', join: install }] });
  assert.equal(proposed.ok, true, JSON.stringify(proposed).slice(0, 600));
  assert.deepEqual(proposed.proposedGraph?.joins.map(j => [j.id, j.base]), [['install', { result: 'rest' }]]);
  assert.equal((proposed.problems ?? []).some(p => p.code === 'UNKNOWN_RESULT'), false, JSON.stringify(proposed.problems).slice(0, 400));
  // Stored, the graph reads with the rest walked first and holding the frame the sheet comes off.
  store([install]);
  const read = await ask({ op: 'graph' });
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 400));
  assert.deepEqual(read.walk, ['rest', 'install']);
  assert.deepEqual(read.graph?.joins.map(j => j.id), ['install']);
  assert.equal((read.problems ?? []).filter(p => !p.warning && p.code === 'UNKNOWN_RESULT').length, 0, JSON.stringify(read.problems).slice(0, 400));
  // A removal moved right after the rest takes its base from it.
  store([install, { id: 'tape', chapter: 'Build', base: { result: 'install' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }]);
  const moved = await ask({ op: 'check', geometry: false, propose: [{ op: 'move', id: 'tape', after: 'rest' }] });
  assert.equal(moved.ok, true, JSON.stringify(moved).slice(0, 600));
  assert.deepEqual(moved.proposedGraph?.joins.map(j => [j.id, j.base?.result]), [['install', 'tape'], ['tape', 'rest']]);
});

test('a forward graph is found by compile, which writes only the store\'s own guide', async () => {
  const paths = forward();
  foundForward(await ask({ op: 'compile', write: false, report: 'full' }), 'sheet');
  for (const file of [paths.sequence, paths.report]) assert.equal(fs.existsSync(file), false, `compile without write: ${file}`);
  foundForward(await ask({ op: 'compile', report: 'full' }), 'sheet');
  for (const file of [paths.sequence, paths.report]) assert.equal(fs.existsSync(file), true, `compile writes the store's own guide: ${file}`);
  assert.equal(fs.existsSync(path.join(root, 'output', 'enclosure.json')), false, 'a compile serves nothing');
});

test('a forward graph still reads, and can be migrated in one write', async () => {
  forward();
  for (const req of [{ op: 'graph' }, { op: 'report' }, { op: 'invariants' }, { op: 'walk' }, { op: 'uses' }, { op: 'catalog', name: '*_back_sheet' }, { op: 'part', part: 'FI_300_back_sheet' }, { op: 'check', geometry: false }]) {
    const answer = await ask(req);
    assert.equal(answer.ok, true, `${req.op}: ${JSON.stringify(answer).slice(0, 400)}`);
  }
  // The migration the refusals name: drop the given (its sheet stays in the rest), take the sheet off the rest rather
  // than off the frame reference, and drop the reference (the frame stays in the rest too).
  const migrated = await ask({ op: 'batch', expectedRev: 3, timeoutMs: 1, reason: 'Author the guide from the assembled machine down.', ops: [
    { op: 'edit', id: 'install', set: { base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] } },
    { op: 'delete', id: 'sheet' },
    { op: 'delete', id: 'frame' },
  ] });
  assert.equal(migrated.ok, true, JSON.stringify(migrated).slice(0, 600));
  assert.deepEqual(readGraph('enclosure').joins.map(j => j.id), ['install']);
});

/** A unit chain that never connects to the assembled machine is a finding at its last join, saying so. */
const foundLoose = (answer: Answer, join: string): void => {
  const finding = found(answer, join);
  assert.match(finding.message, /built from loose parts that never come off the assembled machine/);
  assert.ok((finding.alternatives ?? []).some(a => a.includes('{"result": "rest"}')), JSON.stringify(finding.alternatives));
};
const install = { id: 'install', chapter: 'Build', base: { result: 'frame' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] };

test('a chain built on a reference, never coming off the assembled machine, is a finding on a write and a compile', async () => {
  // The reviewer's reproduction on an empty store: a frame reference, the rear sheet installed on it, and its title.
  store([]);
  const written = await ask({ op: 'batch', expectedRev: 0, timeoutMs: 1, reason: 'Fit the rear sheet to the frame.', ops: [
    { op: 'add', join: frame }, { op: 'add', join: install }, { op: 'set-text', id: 'install', title: 'Fit the rear sheet' },
  ] });
  foundLoose(written, 'install');
  assert.deepEqual(readGraph('enclosure').joins.map(j => j.id), ['frame', 'install'], 'the write is stored');
  // 286 of its 299 parts would belong to no unit the guide models: its compile says so.
  store([frame, install], 3);
  foundLoose(await ask({ op: 'compile', write: false, report: 'full' }), 'install');
  // A unit built on the bench from a loose part and never installed is found the same way, at its last join.
  store([]);
  const bench = await ask({ op: 'batch', expectedRev: 0, timeoutMs: 1, reason: 'Tape the rear sheet.', ops: [
    { op: 'add', join: { id: 'sheet', chapter: 'Build', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } },
    { op: 'add', join: { id: 'taped', verb: 'inspect', base: { result: 'sheet' }, parts: [{ name: '*_seal_tape_back' }] } },
  ] });
  foundLoose(bench, 'taped');
  assert.equal((bench.findings ?? []).filter(p => p.code === 'REVERSE_AUTHORING_REQUIRED').length, 1, 'one finding per loose chain, at its end');
});

test('a unit built on the bench and installed into a chain off the rest is taken off the machine with it, and compiles', async () => {
  store([]);
  const written = await ask({ op: 'batch', expectedRev: 0, timeoutMs: 1, reason: 'Take the taped rear sheet off the machine.', ops: [
    { op: 'add', join: { id: 'tape', chapter: 'Build', base: { result: 'rest' }, inputs: [{ part: { name: '*_seal_tape_lid' }, how: { kind: 'place', dir: '+z', distance: 20 } }] } },
    { op: 'add', join: { id: 'sheet', chapter: 'Build', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } },
    { op: 'add', join: { id: 'install', chapter: 'Build', base: { result: 'tape' }, inputs: [{ result: 'sheet', how: { kind: 'place', dir: '-y', distance: 100 } }] } },
    { op: 'set-text', id: 'tape', title: 'Tape the top' }, { op: 'set-text', id: 'sheet', title: 'Tape the rear sheet' }, { op: 'set-text', id: 'install', title: 'Fit the rear sheet' },
  ] });
  assert.equal(written.ok, true, JSON.stringify(written).slice(0, 600));
  assert.equal((written.problems ?? []).some(p => p.code === 'REVERSE_AUTHORING_REQUIRED'), false);
  const compiled = await ask({ op: 'compile', write: false });
  assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 600));
});

test('the implicit rest of the machine answers brief and uses by its id, whether or not a join takes from it yet', async () => {
  for (const joins of [[], [{ id: 'install', chapter: 'Build', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] }]]) {
    store(joins);
    const brief = await ask({ op: 'brief', join: 'rest', config: 'FI 250x250x250' }) as Answer & { join?: Read; samples?: { exists: boolean; instances?: { members: { count: number } }[] }[] };
    assert.equal(brief.ok, true, `${joins.length}: ${JSON.stringify(brief).slice(0, 400)}`);
    assert.equal(brief.join?.id, 'rest');
    const members = brief.samples?.[0]?.instances?.[0]?.members.count ?? 0;
    assert.ok(brief.samples?.[0]?.exists && members > 200, `${joins.length}: the rest holds every part no join takes (${members})`);
    const uses = await ask({ op: 'uses', join: 'rest' }) as Answer & { join?: string; verb?: string };
    assert.equal(uses.ok, true, `${joins.length}: ${JSON.stringify(uses).slice(0, 400)}`);
    assert.deepEqual([uses.join, uses.verb], ['rest', 'given']);
    assert.deepEqual(readGraph('enclosure').joins.map(j => j.id), joins.map(j => j.id), 'a read never writes the rest');
  }
  // A join that names no join is still unknown.
  const unknown = await ask({ op: 'brief', join: 'nothing' });
  assert.equal(unknown.ok, false);
  assert.ok((unknown.problems ?? []).some(p => p.code === 'UNKNOWN_JOIN'));
});

test('every resolved instance comes off the assembled machine: installing one instance of a grouped join leaves the others found', async () => {
  // Four rear corners prepared in one grouped join (one taught, three shown as its copies), and an install off the
  // rest that takes only the first by origin: the other three would be built from loose parts in every configuration.
  const { checkGraph } = await import('../../server/joins/check.ts');
  const { emptyGraph, normalizeJoin } = await import('../../server/joins/model.ts');
  const { loadProject } = await import('../../server/joins/project.ts');
  const prep = { id: 'prep', verb: 'join', base: { part: { name: '[a]_gusset_x12', in: ['*_Back'] } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 } }] };
  const model = checkGraph(await loadProject('enclosure'), { ...emptyGraph('enclosure'), joins: [normalizeJoin(prep, []) as never] }).model;
  const occ = [...new Set(model.samples.flatMap(s => s.nodes.get('prep')?.instances[0]?.origin ?? []))];
  const first = { id: 'install', verb: 'join', base: { result: 'rest' }, inputs: [{ result: 'prep', origin: { occ }, how: { kind: 'place', dir: '+z', distance: 100 } }] };
  const titles = [{ op: 'set-text', id: 'prep', title: 'Fit the corner insert', copies: 'Fit the other corner inserts' }, { op: 'set-text', id: 'install', title: 'Fit the corners' }];
  const looseOf = (answer: Answer): Problem[] => ((answer.ok ? answer.findings : answer.problems) ?? []).filter(p => p.code === 'REVERSE_AUTHORING_REQUIRED');
  // A write stores the graph and a compile compiles it, each answering the loose instances as findings.
  const assertPartial = (answer: Answer): void => {
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 400));
    const loose = looseOf(answer) as (Problem & { subject?: string; sample?: string })[];
    assert.deepEqual(loose.map(p => [p.join, p.subject]).sort(), [['prep', 'prep#1'], ['prep', 'prep#2'], ['prep', 'prep#3']], JSON.stringify(loose).slice(0, 600));
    for (const p of loose) {
      assert.match(p.message, /built from loose parts that never come off the assembled machine/);
      assert.equal(p.sample?.split(', ').length, 7, 'in every stored configuration');
    }
  };
  store([]);
  assertPartial(await ask({ op: 'batch', expectedRev: 0, timeoutMs: 1, reason: 'Fit the first corner.', ops: [{ op: 'add', join: prep }, { op: 'add', join: first }, ...titles] }));
  assert.deepEqual(readGraph('enclosure').joins.map(j => j.id), ['prep', 'install'], 'the write is stored');
  // Its compile finds them. A later write that leaves it alone carries it as standing, listed as what is left to
  // migrate, and the compile still finds them.
  store([prep, first], 3);
  assertPartial(await ask({ op: 'compile', write: false, report: 'full' }));
  const retitled = await ask({ op: 'set-text', expectedRev: 3, reason: 'Retitle.', id: 'install', title: 'Fit the first corner' });
  assert.equal(retitled.ok, true, JSON.stringify(retitled).slice(0, 600));
  assert.deepEqual(retitled.migration?.todo.map(p => [p.join, p.subject]).sort(), [['prep', 'prep#1'], ['prep', 'prep#2'], ['prep', 'prep#3']]);
  assertPartial(await ask({ op: 'compile', write: false, report: 'full' }));
  // Taking another instance of it by origin leaves the rest as loose as they stood: no worse, so nothing is found.
  const occ2 = [...new Set(model.samples.flatMap(s => s.nodes.get('prep')?.instances[1]?.origin ?? []))];
  const second = await ask({ op: 'add', expectedRev: retitled.rev, timeoutMs: 1, reason: 'Fit the second corner.', join: { id: 'install2', verb: 'join', base: { result: 'install' }, inputs: [{ result: 'prep', origin: { occ: occ2 }, how: { kind: 'place', dir: '+z', distance: 100 } }] } });
  assert.equal(second.ok, true, JSON.stringify(second).slice(0, 600));
  assert.deepEqual(looseOf(second), []);
  assert.deepEqual(second.migration?.todo.map(p => [p.join, p.subject]).sort(), [['prep', 'prep#2'], ['prep', 'prep#3']]);
  // A join that works a standing loose instance grows it, and is found, naming what is new.
  const grown = await ask({ op: 'add', expectedRev: second.rev, timeoutMs: 1, reason: 'Check the loose corners.', join: { id: 'look', verb: 'inspect', base: { result: 'prep', count: 1, in: ['*_Back'] }, parts: [{ name: 'M3_Threaded_Insert', in: ['*_Back'] }] } });
  assert.equal(grown.ok, true, JSON.stringify(grown).slice(0, 600));
  assert.ok((grown.findings ?? []).some(p => p.code === 'REVERSE_AUTHORING_REQUIRED' && /New with this write/.test(p.message)), JSON.stringify(grown.findings).slice(0, 800));
  assert.equal(readGraph('enclosure').rev, grown.rev, 'the write is stored');
  // Installing every instance, the copies included, connects them all.
  store([]);
  const all = { ...first, inputs: [{ result: 'prep', how: { kind: 'place', dir: '+z', distance: 100 } }] };
  const written = await ask({ op: 'batch', expectedRev: 0, timeoutMs: 1, reason: 'Fit the corners.', ops: [{ op: 'add', join: prep }, { op: 'add', join: all }, ...titles] });
  assert.equal(written.ok, true, JSON.stringify(written).slice(0, 600));
  assert.deepEqual(looseOf(written), []);
  const compiled = await ask({ op: 'compile', write: false, report: 'full' }) as Answer & { steps?: { key: string; kind: string }[] };
  assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 600));
  assert.ok(compiled.steps?.some(s => s.key === 'js_prep_copies' && s.kind === 'copies'), 'the other corners are still shown as copies of the taught one');
});

// A forward graph is migrated over several writes: a write that adds a forward problem, by identity, answers it as a
// finding naming what is new. Nothing compiles until none is left.
/** Two forward chapters: a rear sheet taped on the bench and never installed, and top tape supplied by a given that lists it. */
const tapeRear = { id: 'tape_rear', chapter: 'Rear', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] };
const topTape = { id: 'top_tape', verb: 'given', parts: [{ name: '*_seal_tape_lid' }] };
const tapeTop = { id: 'tape_top', chapter: 'Top', base: { result: 'rest' }, inputs: [{ result: 'top_tape', how: { kind: 'place', dir: '+z', distance: 20 } }] };
const twoChapters = () => store([tapeRear, topTape, tapeTop], 3);
const forwardOf = (answer: Answer): Problem[] => ((answer.ok ? answer.findings : answer.problems) ?? []).filter(p => p.code === 'REVERSE_AUTHORING_REQUIRED');
/** A write stored with the forward construct it adds as a finding naming it as new. The graph is put back after it. */
const foundNew = async (req: Json, join: string, what: RegExp, rev: number | undefined = 3): Promise<void> => {
  const before = fs.readFileSync(storePaths('enclosure').graph);
  const answer = await ask({ expectedRev: rev, timeoutMs: 1, reason: 'Add to the guide.', ...req });
  const problem = found(answer, join);
  assert.match(problem.message, /New with this write: /);
  assert.match(problem.message, what);
  assert.equal(readGraph('enclosure').rev, answer.rev, 'the write is stored');
  restore(before);
};

test('a stored forward graph is migrated one chapter at a time: each write that only removes forward problems is written, and what is left is listed', async () => {
  twoChapters();
  const report = await ask({ op: 'report' });
  assert.equal(report.ok, true, JSON.stringify(report).slice(0, 400));
  assert.equal(report.migration?.complete, false);
  assert.deepEqual([...new Set(report.migration?.todo.map(p => p.join))].sort(), ['tape_rear', 'top_tape'], JSON.stringify(report.migration).slice(0, 800));
  // Migrate the rear chapter: the taped sheet comes off the machine, once the top tape is off. The top chapter's given
  // still stands.
  const rear = await ask({ op: 'edit', expectedRev: 3, timeoutMs: 1, reason: 'Take the taped rear sheet off the machine.', id: 'tape_rear', set: { base: { result: 'tape_top' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } });
  assert.equal(rear.ok, true, JSON.stringify(rear).slice(0, 600));
  assert.deepEqual(rear.findings, [], 'removing a forward problem finds nothing');
  assert.deepEqual(rear.migration?.todo.map(p => p.join), ['top_tape'], JSON.stringify(rear.migration).slice(0, 600));
  const after = await ask({ op: 'report' });
  assert.deepEqual(after.migration?.todo.map(p => p.join), ['top_tape']);
  // An unrelated write leaves the standing given as it stood.
  const titled = await ask({ op: 'set-text', expectedRev: rear.rev, reason: 'Title the rear step.', id: 'tape_rear', title: 'Tape the rear sheet' });
  assert.equal(titled.ok, true, JSON.stringify(titled).slice(0, 600));
  // Then the top chapter: drop the given, its tape comes off the rest. Nothing is left, and the answer says nothing more.
  const top = await ask({ op: 'batch', expectedRev: titled.rev, timeoutMs: 1, reason: 'Take the top tape off the machine.', ops: [
    { op: 'edit', id: 'tape_top', set: { inputs: [{ part: { name: '*_seal_tape_lid' }, how: { kind: 'place', dir: '+z', distance: 20 } }] } },
    { op: 'delete', id: 'top_tape' },
  ] });
  assert.equal(top.ok, true, JSON.stringify(top).slice(0, 600));
  assert.equal(top.migration, undefined);
  assert.deepEqual((await ask({ op: 'report' })).migration, { complete: true, todo: [] });
});

test('a write that adds a forward construct to a stored forward graph is found', async () => {
  twoChapters();
  // A new given that lists parts.
  await foundNew({ op: 'add', join: { id: 'side', verb: 'given', parts: [{ name: '*_wall_sheet_L' }] } }, 'side', /the given side/);
  // A new entry on a standing given.
  await foundNew({ op: 'edit', id: 'top_tape', set: { parts: [{ name: '*_seal_tape_lid' }, { name: '*_wall_sheet_L' }] } }, 'top_tape', /wall_sheet_L held by top_tape at /);
  // A new chain built on the bench from a loose part and never installed.
  await foundNew({ op: 'add', join: { id: 'side_tape', chapter: 'Side', base: { part: { name: '*_wall_sheet_L' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 } }] } }, 'side_tape', /the join side_tape in a chain that never comes off the assembled machine/);
  // A connected unit taken off its chain: its install deleted, it would be new, loose, in every configuration.
  store([{ ...tapeRear, base: { result: 'tape_top' } }, topTape, tapeTop], 3);
  await foundNew({ op: 'edit', id: 'tape_rear', set: { base: { part: { name: '*_back_sheet' } } } }, 'tape_rear', /the join tape_rear in a chain/);
});

test('a write that extends a standing forward chain with a new join or a new part is found', async () => {
  twoChapters();
  // A join continuing the standing chain, at its end.
  await foundNew({ op: 'add', join: { id: 'tape_rear_check', verb: 'inspect', base: { result: 'tape_rear' }, parts: [{ name: '*_seal_tape_back' }] } }, 'tape_rear_check', /the join tape_rear_check in a chain/);
  // A unit built on the bench and installed into the standing chain: it grows it, so it is new too.
  await foundNew({ op: 'batch', ops: [
    { op: 'add', join: { id: 'side', chapter: 'Rear', base: { part: { name: '*_wall_sheet_L' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 } }] } },
    { op: 'edit', id: 'tape_rear', set: { inputs: [...tapeRear.inputs, { result: 'side', how: { kind: 'place', dir: '-y', distance: 50 } }] } },
  ] }, 'tape_rear', /the join side in a chain/);
  // A new part taken into a standing loose unit, in its own join: its instance holds a part it did not.
  await foundNew({ op: 'edit', id: 'tape_rear', set: { inputs: [...tapeRear.inputs, { part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '-x', distance: 50 } }] } }, 'tape_rear', /in the loose instance tape_rear#0 at /);
});

test('a partly migrated graph is still found by compile, naming what is left', async () => {
  store([{ ...tapeRear, base: { result: 'tape_top' } }, topTape, tapeTop], 4);
  foundForward(await ask({ op: 'compile', write: false, report: 'full' }), 'top_tape');
});

test('a fully reverse graph is held as before: a forward construct is found as it always was, and its answers carry no migration', async () => {
  const reverse = [{ ...tapeRear, base: { result: 'tape_top' } }, { ...tapeTop, inputs: [{ part: { name: '*_seal_tape_lid' }, how: { kind: 'place', dir: '+z', distance: 20 } }] }];
  store(reverse, 3);
  assert.deepEqual((await ask({ op: 'report' })).migration, { complete: true, todo: [] });
  const before = fs.readFileSync(storePaths('enclosure').graph);
  const given = await ask({ op: 'add', expectedRev: 3, reason: 'Supply the sheet loose.', join: sheet });
  foundForward(given, 'sheet');
  assert.doesNotMatch(forwardOf(given)[0]?.message ?? '', /New with this write/, 'the finding reads as it always did');
  restore(before);
  const bench = await ask({ op: 'add', expectedRev: 3, timeoutMs: 1, reason: 'Tape the side.', join: { id: 'side_tape', chapter: 'Side', base: { part: { name: '*_wall_sheet_L' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 } }] } });
  foundLoose(bench, 'side_tape');
  restore(before);
  const titled = await ask({ op: 'set-text', expectedRev: 3, reason: 'Title the rear step.', id: 'tape_rear', title: 'Tape the rear sheet' });
  assert.equal(titled.ok, true, JSON.stringify(titled).slice(0, 600));
  assert.equal(titled.migration, undefined);
});

// What a standing given holds is its resolved parts in each configuration, however they are selected: a write that
// makes it hold a part it did not, through a position, a selector edit or the configurations covered, is found, and
// one that only drops parts finds nothing. (No selector field takes a var: vars are distances, directions, views and the
// like, so a var never changes which parts anything holds.)
test('a standing given that comes to hold a new part through a position or the configurations covered is found', async () => {
  const held = { id: 'top_tape', verb: 'given', parts: [{ position: 'target' }] };
  store([held, tapeTop], 3, { positions: { target: { name: '*_seal_tape_lid' } } });
  assert.deepEqual((await ask({ op: 'report' })).migration?.todo.map(p => p.join), ['top_tape']);
  // The position retargeted: the given's selector reads the same, the parts it holds do not.
  await foundNew({ op: 'set-position', name: 'target', selector: { name: '*_wall_sheet_L' } }, 'top_tape', /wall_sheet_L held by top_tape at /);
  // Retargeted to what it already holds, or to nothing more, it is no worse.
  const same = await ask({ op: 'set-position', expectedRev: 3, reason: 'Name the top tape by its part.', name: 'target', selector: { name: '*_seal_tape_lid', in: ['*_Lid'] } });
  assert.equal(same.ok, true, JSON.stringify(same).slice(0, 600));
  // A guide covering one family, made to cover another: the given holds parts in configurations it did not.
  store([topTape, tapeTop], 3, { covers: [{ family: 'FI' }] });
  await foundNew({ op: 'set-covers', covers: [{ family: 'FI' }, { family: 'FL' }] }, 'top_tape', /held by top_tape at FL /);
});

test('narrowing a standing given to fewer parts finds nothing, widening it again is found', async () => {
  const inserts = { id: 'inserts', verb: 'given', parts: [{ name: 'M3_Threaded_Insert' }] };
  store([tapeRear, topTape, tapeTop, inserts], 3);
  const narrowed = await ask({ op: 'edit', expectedRev: 3, timeoutMs: 1, reason: 'Only the rear inserts are supplied loose.', id: 'inserts', set: { parts: [{ name: 'M3_Threaded_Insert', in: ['*_Back'] }] } });
  assert.equal(narrowed.ok, true, JSON.stringify(narrowed).slice(0, 600));
  assert.deepEqual(narrowed.findings, []);
  assert.ok(narrowed.migration?.todo.some(p => p.join === 'inserts'), 'it still stands, smaller');
  await foundNew({ op: 'edit', id: 'inserts', set: { parts: [{ name: 'M3_Threaded_Insert' }] } }, 'inserts', /M3_Threaded_Insert held by inserts at /, narrowed.rev);
});
