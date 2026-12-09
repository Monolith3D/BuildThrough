// A join graph keeps its author notes in a local file beside it (server/joins/store.ts), so graph.json
// can be committed. Every note here is synthetic.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { NotesDocument } from '../../server/joins/store.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-notes-'));
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'output');
const store = await import('../../server/joins/store.ts');
const { handle } = await import('../../server/joins/api.ts');
const { boundaryFileHits, LOCAL_NOTES_NAMES } = await import('../../scripts/check_repository.ts');
const { MISSING_NOTE, NOTES_FILE, commitGraph, readGraph, readGraphFile, storePaths } = store;
type Graph = ReturnType<typeof readGraph>;

/** The value, failing the test when it is absent. */
function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new assert.AssertionError({ message: `${what} is missing` });
  return value;
}
const joinOf = (graph: Graph, index = 0) => must(graph.joins[index], `join ${index}`);
const intentOf = (graph: Graph, index = 0) => must(joinOf(graph, index).intent, `intent of join ${index}`);
const cameraOf = (graph: Graph, id: string) => must(graph.presentation.steps?.[id]?.camera, `camera of ${id}`);
const storedGraph = (file: string): { notesWrite: string } => JSON.parse(fs.readFileSync(file, 'utf8')) as { notesWrite: string };
const notesOf = (file: string): NotesDocument => JSON.parse(fs.readFileSync(file, 'utf8')) as NotesDocument;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOTES = {
  reason: 'Synthetic reason: the plate rests flat while its screws go in.',
  notes: 'Synthetic notes: a longer second note on the same join.',
  ground: 'Synthetic ground: the work lies on its back face.',
  protected: 'Synthetic protection: keep this framing until replaced on purpose.',
  chapterProtected: 'Synthetic chapter protection: keep the opening view.',
  chapterReason: 'Synthetic chapter reason: one deliberate view for the whole chapter.',
  stepReason: 'Synthetic step reason: the shipped view of this step.',
  acceptance: 'Synthetic acceptance reason: the plate presses on by design.',
  acceptanceAgain: 'Synthetic second reason for the same finding: the liner gives.',
};

/** A combined graph, as the store wrote it before the notes file, holding a note in every place one can be. */
function combined(dataset: string): Graph {
  return {
    format: 'monolith-join-graph-v2', dataset, rev: 7,
    positions: {},
    joins: [
      { id: 'frame', verb: 'reference', parts: [{ name: 'frame_*' }],
        intent: { reason: NOTES.reason, notes: NOTES.notes, decisions: ['decision-1'], acceptances: [{ code: 'SWEEP_COLLISION', identity: 'a'.repeat(64), decision: 'decision-1' }, { code: 'SWEEP_COLLISION', identity: 'b'.repeat(64), reason: NOTES.acceptance },
          // The same finding accepted twice: each entry keeps its own reason.
          { code: 'SWEEP_COLLISION', identity: 'b'.repeat(64), reason: NOTES.acceptanceAgain }] } },
      { id: 'plate/a~1', verb: 'join', base: { result: 'frame' }, inputs: [{ part: { name: 'plate' }, how: { kind: 'place', dir: '+z', distance: 20 } }], rests: { face: 'BACK', reason: NOTES.ground } },
      { id: 'empty', verb: 'join', base: { result: 'frame' }, inputs: [{ part: { name: 'cap' }, how: { kind: 'place', dir: '+z', distance: 20 } }], intent: { reason: '' } },
    ],
    presentation: {
      title: 'Synthetic guide', home: 'HOME',
      chapters: { 'Rear / ~frame': { camera: { view: 'BACK', protected: NOTES.chapterProtected, reason: NOTES.chapterReason } } },
      steps: { frame: { title: 'Reader copy stays in the graph' }, 'plate/a~1': { camera: { view: 'BACK', protected: NOTES.protected, reason: NOTES.stepReason, cover: { view: 'LEFT' } } } },
    },
  } as unknown as Graph;
}

function seedCombined(dataset: string): ReturnType<typeof storePaths> {
  const paths = storePaths(dataset);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.graph, store.graphText(combined(dataset)));
  return paths;
}

/** A store holding `graph` split as every write stores it: the graph, and its notes in the file beside it. */
function seedSplit(dataset: string, graph = combined(dataset)): ReturnType<typeof storePaths> {
  const paths = storePaths(dataset);
  fs.mkdirSync(paths.dir, { recursive: true });
  const write = crypto.randomUUID();
  const { stored, notes } = store.splitNotes(graph, write);
  fs.writeFileSync(paths.notes, store.graphText(store.nextNotes(dataset, new Map(), notes, null, write)));
  fs.writeFileSync(paths.graph, store.graphText(stored));
  return paths;
}

const noteTexts = Object.values(NOTES);

test('a split graph is committable, its notes are beside it, and it merges back identically', () => {
  const paths = seedSplit('roundtrip');
  const graphText = fs.readFileSync(paths.graph, 'utf8');
  for (const note of noteTexts) assert.ok(!graphText.includes(note), `graph.json holds no note text: ${note}`);
  for (const kept of ['Reader copy stays in the graph', 'decision-1', 'a'.repeat(64), '"rev": 7', 'plate/a~1']) assert.ok(graphText.includes(kept), `graph.json keeps ${kept}`);
  assert.deepEqual(boundaryFileHits('variants/_joins/roundtrip/graph.json', graphText), [], 'the split graph passes the repository boundary');
  assert.ok(LOCAL_NOTES_NAMES.has(NOTES_FILE), 'the repository check refuses the notes file by the name the store writes');
  const notesText = fs.readFileSync(paths.notes, 'utf8');
  for (const note of noteTexts) assert.ok(notesText.includes(note), `the notes file holds ${note}`);
  assert.equal(JSON.stringify(readGraph('roundtrip')), JSON.stringify(combined('roundtrip')), 'merged back, it reads identically, key order included');
  assert.equal(JSON.stringify(readGraphFile(paths.graph)), JSON.stringify(combined('roundtrip')), 'a graph file read by path merges its notes too');
});

test('without the notes file (a fresh clone) the graph loads and every note reads as not recorded', () => {
  const paths = seedSplit('fresh');
  fs.rmSync(paths.notes);
  const graph = readGraph('fresh');
  const expected = combined('fresh');
  const chapter = must(must(expected.presentation.chapters?.['Rear / ~frame'], 'chapter').camera, 'chapter camera');
  chapter.protected = MISSING_NOTE; chapter.reason = MISSING_NOTE;
  intentOf(expected, 0).reason = MISSING_NOTE; intentOf(expected, 0).notes = MISSING_NOTE;
  for (const a of intentOf(expected, 0).acceptances?.slice(1) ?? []) a.reason = MISSING_NOTE;
  cameraOf(expected, 'plate/a~1').protected = MISSING_NOTE; cameraOf(expected, 'plate/a~1').reason = MISSING_NOTE;
  must(joinOf(expected, 1).rests, 'plate rests').reason = MISSING_NOTE;
  intentOf(expected, 2).reason = MISSING_NOTE;
  assert.equal(JSON.stringify(graph), JSON.stringify(expected));
});

test('a write to a split graph puts its notes in the notes file and the rest in the graph', () => {
  const paths = seedSplit('writes');
  const split = storedGraph(paths.graph).notesWrite;
  const changed = 'Synthetic replacement: the plate now rests on its front face for access.';
  const next = commitGraph('writes', 7, current => {
    const graph = structuredClone(current);
    intentOf(graph).reason = changed;
    return graph;
  }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true });
  assert.equal(next.rev, 8);
  const graphText = fs.readFileSync(paths.graph, 'utf8');
  assert.ok(!graphText.includes(changed), 'the new note is not in graph.json');
  const write = (JSON.parse(graphText) as { notesWrite: string }).notesWrite;
  assert.match(write, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'an opaque write id, not derived from the notes');
  assert.notEqual(write, split);
  const notes = notesOf(paths.notes);
  assert.equal(notes.base, split);
  assert.equal(notes.write, write);
  assert.deepEqual(notes.notes['joins/frame/intent/reason'], { base: NOTES.reason, next: changed });
  assert.deepEqual(notes.notes['joins/frame/intent/notes'], { base: NOTES.notes }, 'an unchanged note has no new text');
  assert.equal(intentOf(readGraph('writes')).reason, changed);
  // A note that went with its join is recorded as gone, then left out by the next write.
  // A join and its own presentation go together.
  commitGraph('writes', 8, current => { const g = structuredClone(current); g.joins = g.joins.filter(j => j.id !== 'plate/a~1'); if (g.presentation.steps) delete g.presentation.steps['plate/a~1']; return g; }, { op: 'delete', reason: 'Synthetic delete reason.', replaceIntent: true });
  assert.deepEqual(notesOf(paths.notes).notes['presentation/steps/plate~1a~01/camera/protected'], { base: NOTES.protected, next: null });
  assert.deepEqual(notesOf(paths.notes).notes['joins/plate~1a~01/rests/reason'], { base: NOTES.ground, next: null });
  commitGraph('writes', 9, current => ({ ...structuredClone(current), presentation: { ...current.presentation, title: 'Synthetic retitle' } }), { op: 'set-presentation', reason: 'Synthetic title reason.' });
  assert.equal(notesOf(paths.notes).notes['presentation/steps/plate~1a~01/camera/protected'], undefined);
  assert.equal(readGraph('writes').presentation.title, 'Synthetic retitle');
});

test('a combined graph reads as it is and keeps writing combined, and a new graph is written split', () => {
  const paths = seedCombined('legacy');
  assert.equal(JSON.stringify(readGraph('legacy')), JSON.stringify(combined('legacy')), 'a combined graph reads as it is');
  commitGraph('legacy', 7, current => ({ ...structuredClone(current), presentation: { ...current.presentation, title: 'Synthetic legacy title' } }), { op: 'set-presentation', reason: 'Synthetic title reason.' });
  assert.equal(fs.existsSync(paths.notes), false);
  assert.ok(fs.readFileSync(paths.graph, 'utf8').includes(NOTES.reason), 'a combined graph stays combined');
  const fresh = storePaths('newgraph');
  commitGraph('newgraph', 0, current => ({ ...current, joins: [{ id: 'frame', verb: 'reference', parts: [{ name: 'frame_*' }], intent: { reason: NOTES.reason } }] }), { op: 'add', reason: 'Synthetic add reason.' });
  assert.ok(!fs.readFileSync(fresh.graph, 'utf8').includes(NOTES.reason));
  assert.equal(intentOf(readGraph('newgraph')).reason, NOTES.reason);
});

test('notes written by a write that never reached the graph are not read, and the next write drops them', () => {
  const paths = seedSplit('crash');
  // What a write leaves when it stops after its notes: made from the graph's own write, with a new text.
  const notes = notesOf(paths.notes);
  notes.base = notes.write;
  notes.write = crypto.randomUUID();
  for (const entry of Object.values(notes.notes)) {
    if (typeof entry.next === 'string') entry.base = entry.next;
    delete entry.next;
  }
  must(notes.notes['joins/frame/intent/reason'], 'reason entry').next = 'Synthetic note of a write that stopped before the graph.';
  fs.writeFileSync(paths.notes, store.graphText(notes));
  assert.equal(intentOf(readGraph('crash')).reason, NOTES.reason, 'the graph on disk reads its own notes');
  commitGraph('crash', 7, current => ({ ...structuredClone(current), presentation: { ...current.presentation, title: 'Synthetic title' } }), { op: 'set-presentation', reason: 'Synthetic title reason.' });
  assert.deepEqual(notesOf(paths.notes).notes['joins/frame/intent/reason'], { base: NOTES.reason });
  assert.equal(intentOf(readGraph('crash')).reason, NOTES.reason);
});

test('a failed write restores the graph and its notes together', () => {
  const paths = seedSplit('rollback');
  const graphBefore = fs.readFileSync(paths.graph), notesBefore = fs.readFileSync(paths.notes);
  fs.mkdirSync(paths.history, { recursive: true });   // the history line cannot be appended
  try {
    assert.throws(() => commitGraph('rollback', 7, current => {
      const graph = structuredClone(current);
      intentOf(graph).reason = 'Synthetic reason that never lands.';
      return graph;
    }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true }));
  } finally {
    fs.rmSync(paths.history, { recursive: true, force: true });
  }
  assert.deepEqual(fs.readFileSync(paths.graph), graphBefore);
  assert.deepEqual(fs.readFileSync(paths.notes), notesBefore);
});

test('a read never pairs a graph with notes written after it', () => {
  const paths = seedSplit('interleave');
  // Two writes land between the reader's graph read and its notes read: the version of the graph it
  // read is gone from the notes by then.
  const read = fs.readFileSync;
  let pending = true;
  const reasons = ['Synthetic reason of revision 8.', 'Synthetic reason of revision 9.'] as const;
  const write = (rev: number, reason: string): void => {
    commitGraph('interleave', rev, current => {
      const graph = structuredClone(current);
      intentOf(graph).reason = reason;
      return graph;
    }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true });
  };
  (fs as { readFileSync: unknown }).readFileSync = (file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (pending && file === paths.notes) {
      pending = false;
      write(7, reasons[0]);
      write(8, reasons[1]);
    }
    return (read as (...args: unknown[]) => unknown)(file, ...rest);
  };
  let graph: Graph;
  try {
    graph = readGraph('interleave');
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = read;
  }
  assert.equal(pending, false, 'the writes ran between the two reads');
  assert.equal(graph.rev, 9);
  assert.equal(intentOf(graph).reason, reasons[1]);
  assert.equal(intentOf(graph).notes, NOTES.notes);
  assert.equal(JSON.stringify(graph).includes(MISSING_NOTE), false, 'no recorded note reads as missing');
});

test('a read never pairs a graph with notes that a rollback and a later write left behind', () => {
  const paths = seedSplit('rollback-reuse');
  const reason = (text: string) => (current: Graph): Graph => {
    const graph = structuredClone(current);
    intentOf(graph).reason = text;
    return graph;
  };
  const record = { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true };
  // Revision 8 with note B, written and then rolled back: the bytes a reader can catch mid-write.
  const before = [fs.readFileSync(paths.graph), fs.readFileSync(paths.notes)] as const;
  commitGraph('rollback-reuse', 7, reason('Synthetic note B, rolled back.'), record);
  const inFlight = [fs.readFileSync(paths.graph), fs.readFileSync(paths.notes)] as const;
  fs.writeFileSync(paths.graph, before[0]); fs.writeFileSync(paths.notes, before[1]);
  const committed = 'Synthetic note C, committed at the same revision.';
  // The reader catches revision 8 with note B. Between its graph read and its notes read the write is
  // rolled back, and before it reads the graph again revision 8 is written once more, with note C: the store restored
  // by hand on a machine that keeps no high-water mark of it (one revision per project never reuses 8 otherwise).
  fs.writeFileSync(paths.graph, inFlight[0]); fs.writeFileSync(paths.notes, inFlight[1]);
  const read = fs.readFileSync;
  let step = 0;
  (fs as { readFileSync: unknown }).readFileSync = (file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    const at = step;
    if (at === 1 && file === paths.notes) {
      step = 2;
      read.call(fs, paths.graph);
      fs.writeFileSync(paths.graph, before[0]); fs.writeFileSync(paths.notes, before[1]);
    } else if (at === 2 && file === paths.graph) {
      step = 3;
      fs.rmSync(path.join(store.revisionMarkDir(), 'rollback-reuse.json'), { force: true });
      commitGraph('rollback-reuse', 7, reason(committed), record);
    } else if (at === 0 && file === paths.graph) step = 1;
    return (read as (...args: unknown[]) => unknown)(file, ...rest);
  };
  let graph: Graph;
  try {
    graph = readGraph('rollback-reuse');
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = read;
  }
  assert.equal(step, 3, 'the rollback and the second write ran between the reads');
  assert.equal(graph.rev, 8);
  assert.equal(intentOf(graph).reason, committed, 'never note A beside revision 8');
});

test('a notes file that does not belong to its graph still loads under the lock, as its latest text', () => {
  const paths = seedSplit('copied');
  const notes = notesOf(paths.notes);
  notes.base = crypto.randomUUID();
  notes.write = crypto.randomUUID();
  must(notes.notes['joins/frame/intent/reason'], 'reason entry').next = 'Synthetic note of another checkout.';
  fs.writeFileSync(paths.notes, store.graphText(notes));
  const graph = readGraph('copied');
  assert.equal(intentOf(graph).reason, 'Synthetic note of another checkout.');
  assert.equal(intentOf(graph).notes, NOTES.notes);
  // The next write pairs the notes with the graph again, from what they read as.
  commitGraph('copied', 7, current => ({ ...structuredClone(current), presentation: { ...current.presentation, title: 'Synthetic title' } }), { op: 'set-presentation', reason: 'Synthetic title reason.' });
  assert.equal(intentOf(readGraph('copied')).reason, 'Synthetic note of another checkout.');
  assert.equal(notesOf(paths.notes).write, storedGraph(paths.graph).notesWrite);
});

test('notes that never pair while a write is in flight are read again under the lock, after it', () => {
  const paths = seedSplit('held');
  const before = [fs.readFileSync(paths.graph), fs.readFileSync(paths.notes)] as const;
  commitGraph('held', 7, current => ({ ...structuredClone(current), presentation: { ...current.presentation, title: 'Synthetic title B' } }), { op: 'set-presentation', reason: 'Synthetic title reason.' });
  // The reader keeps finding revision 8 beside the notes of revision 7, as a write retried and rolled
  // back again and again would leave them, until it takes the lock. The write that holds the lock commits.
  const inFlight = fs.readFileSync(paths.graph);
  fs.writeFileSync(paths.notes, before[1]);
  const committed = 'Synthetic note C, committed while the reader waited for the lock.';
  const open = fs.openSync;
  let committedFirst = false;
  (fs as { openSync: unknown }).openSync = (file: fs.PathLike, ...rest: unknown[]) => {
    if (!committedFirst && (String(file) === paths.lock || String(file) === `${paths.lock}.held`)) {
      committedFirst = true;
      fs.writeFileSync(paths.graph, before[0]);
      commitGraph('held', 7, current => {
        const graph = structuredClone(current);
        intentOf(graph).reason = committed;
        return graph;
      }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true });
    }
    return (open as (...args: unknown[]) => number)(file, ...rest);
  };
  fs.writeFileSync(paths.graph, inFlight);
  let graph: Graph;
  try {
    graph = readGraph('held');
  } finally {
    (fs as { openSync: unknown }).openSync = open;
  }
  assert.equal(committedFirst, true, 'the reader went to the lock');
  assert.equal(graph.presentation.title, 'Synthetic guide', 'never the rolled-back title B');
  assert.equal(intentOf(graph).reason, committed);
});

test('notes left by a rollback that stopped between its two restores never pair with the graph they dropped', () => {
  const paths = seedSplit('half-rollback');
  const before = fs.readFileSync(paths.graph);
  commitGraph('half-rollback', 7, current => {
    const graph = structuredClone(current);
    graph.presentation.title = 'Synthetic title B';
    intentOf(graph).reason = 'Synthetic note B.';
    return graph;
  }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true });
  const inFlight = fs.readFileSync(paths.graph);
  // The reader holds revision 8 with title B. The rollback restores the graph and stops before the
  // notes, then a write from revision 7 commits title C and note C.
  const read = fs.readFileSync;
  let step = 0;
  (fs as { readFileSync: unknown }).readFileSync = (file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (step === 0 && file === paths.graph) step = 1;
    else if (step === 1 && file === paths.notes) {
      step = 2;
      fs.writeFileSync(paths.graph, before);
      commitGraph('half-rollback', 7, current => {
        const graph = structuredClone(current);
        graph.presentation.title = 'Synthetic title C';
        intentOf(graph).reason = 'Synthetic note C.';
        return graph;
      }, { op: 'edit', reason: 'Synthetic write reason.', replaceIntent: true });
    }
    return (read as (...args: unknown[]) => unknown)(file, ...rest);
  };
  fs.writeFileSync(paths.graph, inFlight);
  let graph: Graph;
  try {
    graph = readGraph('half-rollback');
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = read;
  }
  assert.equal(step, 2);
  assert.equal(graph.presentation.title, 'Synthetic title C');
  assert.equal(intentOf(graph).reason, 'Synthetic note C.', 'never title B beside note C');
});

test('writes to a split graph still require a reason', async () => {
  const paths = seedSplit('enclosure', { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 3, positions: {}, joins: [
    { id: 'p1_corner_insert', verb: 'given', parts: [{ name: '*_back_sheet' }], intent: { reason: NOTES.reason } },
  ], presentation: {} } as unknown as Graph);
  const before = [fs.readFileSync(paths.graph), fs.readFileSync(paths.notes)];
  const answer = await handle({ op: 'set-text', dataset: 'enclosure', expectedRev: 3, id: 'p1_corner_insert', title: 'Synthetic title' });
  assert.equal(answer.ok, false);
  assert.ok((answer['problems'] as { code: string }[]).some(p => p.code === 'WRITE_REASON_REQUIRED'), JSON.stringify(answer));
  assert.deepEqual([fs.readFileSync(paths.graph), fs.readFileSync(paths.notes)], before);
});
