import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { datasetDocument, localDatasetIdsOf } from '../dataset_documents.ts';
import { withFileLock } from '../files.ts';
import { areaFolder, areaFolderRel, builderFile, projectFolders, projectsRoots } from '../project_files.ts';
import { defaultStateRoot } from '../studio_local_state.ts';
import type { PhysicalIssue } from './geometry.ts';
import { type Receipt, abandonedTail, acceptanceWitnesses, appendAcceptanceHistory, readReceipts, receiptRecordAt, reportsFile, shiftReportReceipts } from './history.ts';
import { type Graph, GRAPH_FORMAT, GRAPH_FORMAT_V1, Refused, cameraOf, emptyGraph, isVarRef, refuse } from './model.ts';
import { BUILDER_ROOT, fileStamp } from './project.ts';
import { atomicWriteFile, countByCode, forEachLineSync, isRecord, sha256 } from './util.ts';

export const LEAN_HISTORY_FORMAT = 'monolith-join-history-lean-v1';
export const DERIVED_FINDING_LISTS = ['standing', 'introduced', 'current'] as const;
export interface LeanMarker { format: typeof LEAN_HISTORY_FORMAT; identity: string }

export function leanRecord<T extends Record<string, unknown>>(record: T): T {
  const physical = record['physical'];
  if (!isRecord(physical) || !DERIVED_FINDING_LISTS.some(key => Array.isArray(physical[key]))) return record;
  const lean: Record<string, unknown> = { ...physical };
  for (const key of DERIVED_FINDING_LISTS) {
    const list = physical[key];
    if (Array.isArray(list)) lean[key] = { count: list.length, byCode: countByCode(list) };
  }
  return { ...record, physical: lean };
}

export const historyIdentity = (file: string): string => {
  const s = fs.statSync(file);
  return `${s.dev}|${s.ino}`;
};
export function readLeanMarker(file: string): LeanMarker | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return isRecord(v) && v['format'] === LEAN_HISTORY_FORMAT && typeof v['identity'] === 'string' ? v as unknown as LeanMarker : null;
  } catch {
    return null;
  }
}

export function writeLeanCopy(input: string, output: string): boolean {
  const out = fs.openSync(output, 'w');
  let changed = false;
  try {
    forEachLineSync(input, (line, { terminated }) => {
      let text: Buffer = line;
      if (DERIVED_FINDING_LISTS.some(key => line.includes(`"${key}":[`))) {
        try {
          const value = JSON.parse(line.toString('utf8')) as unknown;
          if (isRecord(value)) {
            const lean = leanRecord(value);
            if (lean !== value) {
              text = Buffer.from(JSON.stringify(lean), 'utf8');
              changed = true;
            }
          }
        } catch {
          text = line;
        }
      }
      fs.writeSync(out, text);
      if (terminated) fs.writeSync(out, '\n');
    }, { chunkSize: 1 << 20 });
    fs.fsyncSync(out);
  } finally { fs.closeSync(out); }
  return changed;
}

interface StorePaths {
  dir: string;
  graph: string;
  notes: string;
  sequence: string;
  report: string;
  lock: string;
  history: string;
  cache: string;
  renumber: string;
  lean: string;
  scope: string;
  patchCache: string
}
const DATASET_ID = /^[A-Za-z0-9_-]+$/;
const isRev = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const atomicWrite = (target: string, text: string): void => atomicWriteFile(target, text, { sync: true });
const differ = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

export function storePaths(dataset: string, root = BUILDER_ROOT): StorePaths {
  if (!DATASET_ID.test(dataset)) throw new Error(`dataset ${dataset} is not a dataset id`);
  const override = process.env['JOINS_STORE_DIR'];
  const dir = override ? path.join(override, dataset) : datasetDocument(root, dataset, 'joins');
  const state = override ? path.join(override, '.state') : path.join(defaultStateRoot(root), 'joins');
  return {
    dir, graph: path.join(dir, 'graph.json'), notes: path.join(dir, NOTES_FILE), sequence: path.join(dir, 'sequence.json'), report: path.join(dir, 'compile-report.json'),
    lock: path.join(state, `${dataset}.lock`), history: path.join(state, `${dataset}.history.jsonl`), cache: path.join(state, `${dataset}.geometry-cache.json`),
    renumber: path.join(state, `${dataset}.renumber.json`), lean: path.join(state, `${dataset}.history.lean.json`), scope: path.join(state, `${dataset}.scope.json`),
    patchCache: path.join(state, `${dataset}.patch-cache.json`),
  };
}

export const graphText = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
export const readGraph = (dataset: string, root = BUILDER_ROOT): Graph => readStored(dataset, root).graph;

export function readGraphState(dataset: string, root = BUILDER_ROOT): { graph: Graph; sha256: string | null; missingStore: boolean; splitBrain: boolean; artifacts: string[]; warning?: string } {
  const stored = readStored(dataset, root);
  if (!stored.missingStore) return { graph: stored.graph, sha256: stored.sha256, missingStore: false, splitBrain: false, artifacts: [] };
  const paths = storePaths(dataset, root);
  const artifacts = [paths.sequence, paths.report, path.join(paths.dir, 'authority.json')].filter(f => fs.existsSync(f));
  if (fs.existsSync(paths.history) && fs.statSync(paths.history).size > 0) artifacts.push(paths.history);
  const served = datasetDocument(root, dataset, 'sequence');
  if (readSequenceRevision(served, dataset).revs.some(r => r.field === 'seq.authority.joinGraphRev' || r.field === 'graphRev')) artifacts.push(served);
  return { graph: stored.graph, sha256: null, missingStore: true, splitBrain: artifacts.length > 0, artifacts, ...(artifacts.length ? { warning: `${paths.graph} is missing, so an empty graph was read while compiled join artifacts already exist (${artifacts.map(f => path.basename(f)).join(', ')})` } : {}) };
}

export function withStoreLock<T>(dataset: string, action: (current: Graph, sha256: string | null) => T, root = BUILDER_ROOT): T {
  const paths = storePaths(dataset, root);
  fs.mkdirSync(path.dirname(paths.lock), { recursive: true });
  return withFileLock(paths.lock, () => {
    const stored = readStored(dataset, root, true);
    return action(stored.graph, stored.sha256);
  });
}

const refuseV1 = (file: string, dataset: string): never => refuse('GRAPH_V1_RETIRED', `${file} holds a ${GRAPH_FORMAT_V1} graph of ${dataset}: v1 graphs are no longer read, since the v1 migration is retired. Re-express it as ${GRAPH_FORMAT} and replace the store deliberately`, { alternatives: [`replace ${file} with a ${GRAPH_FORMAT} graph`, 'move the v1 graph out of the store to start from an empty graph'] });

interface Stored {
  graph: Graph;
  split: boolean;
  write: string | null;
  notes: NotesDocument | null;
  sha256: string | null;
  missingStore?: boolean
}

function readStored(dataset: string, root: string, locked = false): Stored {
  const paths = storePaths(dataset, root);
  if (fs.existsSync(paths.renumber)) {
    if (locked) settleRenumber(dataset, root);
    else withFileLock(paths.lock, () => settleRenumber(dataset, root));
  }
  if (!fs.existsSync(paths.graph)) return { graph: emptyGraph(dataset), split: true, write: null, notes: null, sha256: null, missingStore: true };
  const stored = readGraphParts(paths.graph, paths.lock, locked);
  const format = String((stored.graph as { format?: unknown }).format);
  if (stored.graph.dataset === dataset && format === GRAPH_FORMAT_V1) refuseV1(paths.graph, dataset);
  if (stored.graph.dataset !== dataset || format !== GRAPH_FORMAT) throw new Error(`${paths.graph} is not a ${GRAPH_FORMAT} document of ${dataset}`);
  return stored;
}

export function readGraphFile(file: string): Graph {
  const resolved = path.resolve(file);
  const dataset = path.basename(path.dirname(resolved));
  let lock: string | null = null;
  try {
    const paths = storePaths(dataset, path.resolve(resolved, '..', '..', '..', '..'));
    if (path.resolve(paths.graph) === resolved) lock = paths.lock;
  } catch {}
  const graph = readGraphParts(resolved, lock, false).graph;
  if (String((graph as { format?: unknown }).format) === GRAPH_FORMAT_V1) refuseV1(resolved, graph.dataset);
  return graph;
}

function readGraphParts(file: string, lock: string | null, locked: boolean): Stored {
  const notesFile = path.join(path.dirname(file), NOTES_FILE);
  const ready = (parts: Stored): Stored => {
    parts.graph.positions ??= {};
    parts.graph.presentation ??= {};
    return parts;
  };
  for (let attempt = 0; ; attempt++) {
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8');
    const hash = sha256(bytes);
    const doc = JSON.parse(text) as Graph & { notes?: unknown; notesWrite?: unknown };
    if (doc.notes === undefined) return ready({ graph: doc, split: false, write: null, notes: null, sha256: hash });
    if (doc.notes !== NOTES_FILE) throw new Error(`${file} keeps its notes in ${String(doc.notes)}, not ${NOTES_FILE}`);
    const write = typeof doc.notesWrite === 'string' ? doc.notesWrite : null;
    const { notes: _n, notesWrite: _w, ...graph } = doc;
    const notes = readNotes(notesFile, graph.dataset);
    if (notes === null) {
      if (locked || fs.readFileSync(file, 'utf8') === text) return ready({ graph: mergeNotes(graph, null), split: true, write, notes, sha256: hash });
    } else {
      const own = notesAt(notes, write);
      if (own) return ready({ graph: mergeNotes(graph, own), split: true, write, notes, sha256: hash });
      if (locked || (lock === null && attempt >= 20)) return ready({ graph: mergeNotes(graph, latestNotes(notes)), split: true, write, notes, sha256: hash });
    }
    if (lock !== null && attempt >= 20) return withFileLock(lock, () => readGraphParts(file, lock, true));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

export const NOTES_FILE = 'graph.notes.json';
const NOTES_FORMAT = 'monolith-join-notes-v2';
export const MISSING_NOTE = 'no note recorded here';

interface NoteEntry { base?: string; next?: string | null }
export interface NotesDocument {
  format: typeof NOTES_FORMAT;
  dataset: string;
  base: string | null;
  write: string;
  notes: Record<string, NoteEntry>
}

type Holder = Record<string, unknown>;
const keyPart = (id: string): string => id.replaceAll('~', '~0').replaceAll('/', '~1');

function noteSlots(graph: Graph): Array<[string, Holder, string]> {
  const out: Array<[string, Holder, string]> = [];
  const add = (key: string, holder: unknown, field: string): void => {
    if (holder && typeof holder === 'object' && typeof (holder as Holder)[field] === 'string') out.push([key, holder as Holder, field]);
  };
  const cameraGroups: readonly [string, Record<string, { camera?: unknown } | undefined> | undefined][] = [['chapters', graph.presentation?.chapters], ['steps', graph.presentation?.steps]];
  for (const [kind, group] of cameraGroups) for (const [name, entry] of Object.entries(group ?? {})) {
    add(`presentation/${kind}/${keyPart(name)}/camera/protected`, entry?.camera, 'protected');
    add(`presentation/${kind}/${keyPart(name)}/camera/reason`, entry?.camera, 'reason');
  }
  for (const join of graph.joins ?? []) {
    const base = `joins/${keyPart(join.id)}`, times = new Map<string, number>();
    add(`${base}/rests/reason`, join.rests, 'reason');
    add(`${base}/intent/reason`, join.intent, 'reason');
    add(`${base}/intent/notes`, join.intent, 'notes');
    for (const a of join.intent?.acceptances ?? []) {
      const n = (times.get(a.identity) ?? 0) + 1;
      times.set(a.identity, n);
      add(`${base}/intent/acceptances/${a.identity}${n > 1 ? `/${n}` : ''}/reason`, a, 'reason');
    }
  }
  for (const [name, value] of Object.entries(graph.vars ?? {})) add(`vars/${keyPart(name)}/why`, value, 'why');
  for (const wide of graph.acceptances ?? []) add(`acceptances/${keyPart(wide.name)}/reason`, wide, 'reason');
  return out;
}

export function splitNotes(graph: Graph, write: string): { stored: Graph & { notes: string; notesWrite: string }; notes: Map<string, string> } {
  const copy = structuredClone(graph), notes = new Map<string, string>();
  for (const [key, holder, field] of noteSlots(copy)) {
    notes.set(key, holder[field] as string);
    holder[field] = '';
  }
  const { format, dataset, rev, ...rest } = copy;
  return { stored: { format, dataset, rev, notes: NOTES_FILE, notesWrite: write, ...rest }, notes };
}

function notesAt(notes: NotesDocument, write: string | null): Map<string, string> | null {
  if (write === null || (write !== notes.write && write !== notes.base)) return null;
  const out = new Map<string, string>();
  for (const [key, entry] of Object.entries(notes.notes)) {
    const text = write === notes.write && entry.next !== undefined ? entry.next : entry.base;
    if (typeof text === 'string') out.set(key, text);
  }
  return out;
}

const latestNotes = (notes: NotesDocument): Map<string, string> => notesAt(notes, notes.write) as Map<string, string>;

function mergeNotes(graph: Graph, notes: ReadonlyMap<string, string> | null): Graph {
  for (const [key, holder, field] of noteSlots(graph)) if (holder[field] === '') holder[field] = notes?.get(key) ?? MISSING_NOTE;
  return graph;
}

function readNotes(file: string, dataset: string): NotesDocument | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const doc = JSON.parse(text) as NotesDocument;
  if (doc.format !== NOTES_FORMAT || doc.dataset !== dataset || typeof doc.write !== 'string' || !doc.notes || typeof doc.notes !== 'object') throw new Error(`${file} is not a ${NOTES_FORMAT} document of ${dataset}`);
  return doc;
}

export function nextNotes(dataset: string, settled: ReadonlyMap<string, string>, notes: ReadonlyMap<string, string>, base: string | null, write: string): NotesDocument {
  const out: Record<string, NoteEntry> = {};
  for (const key of [...new Set([...settled.keys(), ...notes.keys()])].sort()) {
    const was = settled.get(key) ?? null, now = notes.get(key) ?? null;
    const entry: NoteEntry = was === null ? {} : { base: was };
    if (now !== was && !(now === MISSING_NOTE && was === null)) entry.next = now;
    if (entry.base !== undefined || typeof entry.next === 'string') out[key] = entry;
  }
  return { format: NOTES_FORMAT, dataset, base, write, notes: out };
}

export const physicalAcceptanceEvidence = (dataset: string, root = BUILDER_ROOT): PhysicalIssue[] => acceptanceWitnesses(storePaths(dataset, root).history);

export class StaleRevision extends Error {
  readonly current: number;
  constructor(current: number, expected: number) {
    super(`the graph is at revision ${current}, the write expected ${expected}`);
    this.current = current;
  }
}

interface RevisionSource { file: string; field: string; rev: number }
interface RevisionFloor { rev: number; sources: RevisionSource[]; ignored: string[] }

const namedRevisions = new Map<string, { stamp: string; revs: Record<string, unknown> }>();
function revisionsIn(file: string, fields: (doc: Record<string, unknown>) => Record<string, unknown>): Record<string, unknown> {
  const stamp = fileStamp(file);
  if (stamp === 'missing') return {};
  const cached = namedRevisions.get(file);
  if (cached?.stamp === stamp) return cached.revs;
  let revs: Record<string, unknown> = {};
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (isRecord(doc)) revs = fields(doc);
  } catch {}
  namedRevisions.set(file, { stamp, revs });
  return revs;
}

const REVISION_DIR_ENV = 'MONOLITH_STUDIO_REVISION_DIR', MARK_FORMAT = 'monolith-project-revision-v1';
export const MAX_REVISION_JUMP = 1000;
export const revisionMarkDir = (root = BUILDER_ROOT): string => {
  const c = String(process.env[REVISION_DIR_ENV] ?? '').trim();
  return c ? path.resolve(c) : path.join(path.dirname(defaultStateRoot(root)), 'project-revisions');
};
const markFile = (dataset: string, root: string): string => path.join(revisionMarkDir(root), `${dataset}.json`);
const MACHINE_MARK_DIRS = new Set([os.homedir() ? path.resolve(os.homedir(), '.local', 'state', 'Monolith', 'Studio', 'project-revisions') : '',
String(process.env['LOCALAPPDATA'] ?? '').trim() ? path.resolve(String(process.env['LOCALAPPDATA']).trim(), 'Monolith', 'Studio', 'project-revisions') : ''].filter(Boolean));

function refuseJump(dataset: string, mark: number, to: number, by: string, source: string, file: string): void {
  if (mark > 0 && to - mark > MAX_REVISION_JUMP) refuse('REVISION_JUMP', `${source} (${by}) would move the revision of ${dataset} from ${mark} to ${to}, ${to - mark} past the machine's mark in ${file}: a write moves the revision by its own count, at most ${MAX_REVISION_JUMP} past the mark, so nothing was written. A store copy, fixture, test or trial server runs against a mark of its own (${REVISION_DIR_ENV})`, { alternatives: [`run ${source} with ${REVISION_DIR_ENV} set to a directory of its own`, `remove the file or store naming revision ${to} from what this process reads`] });
}

export function revisionMark(dataset: string, root = BUILDER_ROOT): number {
  try {
    const doc = JSON.parse(fs.readFileSync(markFile(dataset, root), 'utf8')) as { format?: unknown; dataset?: unknown; rev?: unknown };
    return doc.format === MARK_FORMAT && doc.dataset === dataset && isRev(doc.rev) ? doc.rev : 0;
  } catch { return 0; }
}

function updateRevisionMark(dataset: string, by: string, root: string, source: string, plan: (mark: number) => { check?: number; write?: number; result: number }): number {
  const file = markFile(dataset, root);
  if (process.env['NODE_TEST_CONTEXT'] && MACHINE_MARK_DIRS.has(path.resolve(path.dirname(file)))) {
    throw new Error(`a test may not write this machine's project revision marks (${file}): set ${REVISION_DIR_ENV} to a directory of its own`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const mark = revisionMark(dataset, root), next = plan(mark);
    if (next.write !== undefined) {
      refuseJump(dataset, mark, next.check ?? next.write, by, source, file);
      atomicWrite(file, graphText({ format: MARK_FORMAT, dataset, rev: next.write, by, at: new Date().toISOString() }));
    }
    return next.result;
  });
}

export function raiseRevisionMark(dataset: string, rev: number, by: string, root = BUILDER_ROOT, source = storePaths(dataset, root).dir): number {
  if (!DATASET_ID.test(dataset)) throw new Error(`dataset ${dataset} is not a dataset id`);
  return updateRevisionMark(dataset, by, root, source, mark => rev <= mark ? { result: mark } : { write: rev, result: rev });
}

const reserveRevisions = (dataset: string, above: number, span: number, by: string, root: string): number =>
  updateRevisionMark(dataset, by, root, storePaths(dataset, root).dir, mark => {
    const start = Math.max(mark, above);
    return { check: above, write: start + span, result: start };
  });

interface SequenceRevision {
  file: string;
  exists: boolean;
  fileRev: unknown;
  revs: RevisionSource[];
  rev: number | null;
  ignored: string | null
}
const warned = new Set<string>();
export function readSequenceRevision(file: string, dataset: string): SequenceRevision {
  const resolved = path.resolve(file), exists = fs.existsSync(resolved);
  const named = revisionsIn(resolved, doc => ({ _rev: doc['_rev'], graphRev: doc['graphRev'], 'seq.authority.joinGraphRev': (doc['seq'] as { authority?: { joinGraphRev?: unknown } } | undefined)?.authority?.joinGraphRev, dataset: doc['dataset'] }));
  const revs: RevisionSource[] = [];
  let ignored: string | null = null;
  if (exists && named['dataset'] !== dataset) {
    ignored = `${resolved} is the sequence of ${typeof named['dataset'] === 'string' ? named['dataset'] : 'no named dataset'}, not of ${dataset}: its revision is not this project's`;
    if (!warned.has(`${resolved}|${ignored}`)) {
      warned.add(`${resolved}|${ignored}`);
      process.stderr.write(`WARNING: ${ignored}, ignored\n`);
    }
  } else {
    for (const field of ['_rev', 'graphRev', 'seq.authority.joinGraphRev']) if (isRev(named[field])) revs.push({ file: resolved, field, rev: named[field] });
  }
  return { file: resolved, exists, fileRev: named['_rev'], revs, rev: revs.length ? Math.max(...revs.map(r => r.rev)) : null, ignored };
}

export function seedRevisionMark(dataset: string, file: string, by: string, root = BUILDER_ROOT): { before: number; mark: number; named: number } {
  const read = readSequenceRevision(file, dataset);
  if (read.ignored) refuse('SEED_DATASET_MISMATCH', `${read.ignored}, nothing was raised`, { alternatives: [`seed ${dataset} from its own ${areaFolderRel('sequence')}${dataset}.json`] });
  const named = read.rev ?? 0, before = revisionMark(dataset, root);
  return { before, mark: raiseRevisionMark(dataset, named, by, root, read.file), named };
}

export function seedServedRevisionMarks(dataRoot: string, by: string, root = BUILDER_ROOT): { raised: Array<{ dataset: string; before: number; mark: number }>; skipped: Array<{ file: string; why: string }> } {
  const raised: Array<{ dataset: string; before: number; mark: number }> = [];
  const skipped: Array<{ file: string; why: string }> = [];
  const local = localDatasetIdsOf(builderFile(dataRoot, 'registry'));
  const dirs = [...new Set([areaFolder(dataRoot, 'sequence'), ...local.map(dataset => path.dirname(datasetDocument(dataRoot, dataset, 'sequence')))])];
  const listed = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir).map(name => path.join(dir, name));
    } catch {
      return [];
    }
  };
  const files = projectsRoots().length ? projectFolders().map(project => [project.id, datasetDocument(dataRoot, project.id, 'sequence')] as const).filter(([, file]) => fs.existsSync(file))
    : dirs.flatMap(listed).map(file => [path.basename(file).replace(/\.json$/, ''), file] as const).filter(([dataset, file]) => file.endsWith('.json') && DATASET_ID.test(dataset));
  for (const [dataset, file] of files) {
    try {
      const { before, mark } = seedRevisionMark(dataset, file, by, root);
      if (mark > before) raised.push({ dataset, before, mark });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      skipped.push({ file, why: error.problems.map(p => p.message).join('; ') });
    }
  }
  return { raised, skipped };
}

export function projectRevisionFloor(dataset: string, root = BUILDER_ROOT): RevisionFloor {
  const own = path.resolve(storePaths(dataset, root).graph);
  const sources: RevisionSource[] = [];
  const ignored: string[] = [];
  const add = (file: string, field: string, value: unknown): void => {
    if (isRev(value)) sources.push({ file, field, rev: value });
  };
  const sequences = new Set([path.resolve(datasetDocument(root, dataset, 'sequence'))]);
  if (process.env['JOINS_SEQUENCE_DIR']) sequences.add(path.resolve(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.json`));
  for (const file of sequences) {
    const read = readSequenceRevision(file, dataset);
    for (const r of read.revs) add(r.file, r.field, r.rev);
    if (read.ignored) ignored.push(read.ignored);
  }
  const rootGraph = path.resolve(datasetDocument(root, dataset, 'joins'), 'graph.json');
  if (rootGraph !== own) add(rootGraph, 'rev', revisionsIn(rootGraph, doc => ({ rev: doc['rev'] }))['rev']);
  add(markFile(dataset, root), 'rev', revisionMark(dataset, root));
  return { rev: Math.max(0, ...sources.map(s => s.rev)), sources, ignored };
}

function seriesBase(graph: Graph, history: string): number {
  let base = graph.audit?.since !== undefined ? Math.min(graph.rev, graph.audit.since - 1) : graph.rev;
  for (const { receipt: r } of readReceipts(history)) if (r) base = Math.min(base, r.rev - 1, ...(r.previousRev !== null ? [r.previousRev] : []));
  return Math.max(0, base);
}

function shiftedHistory(file: string, offset: number): string {
  const temp = `${file}.${process.pid}.${Date.now()}.renumber.tmp`;
  const out = fs.openSync(temp, 'w');
  const shift = (text: string): string => {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return text; }
    if (!isRecord(value) || typeof value['rev'] !== 'number') return text;
    value['rev'] += offset;
    if (typeof value['previousRev'] === 'number') value['previousRev'] += offset;
    if (isRecord(value['audit']) && typeof value['audit']['since'] === 'number') value['audit'] = { ...value['audit'], since: value['audit']['since'] + offset };
    return JSON.stringify(value);
  };
  try {
    forEachLineSync(file, (line, { terminated }) => {
      if (terminated) fs.writeSync(out, shift(line.toString('utf8')) + '\n');
      else fs.writeSync(out, line);
    });
    fs.fsyncSync(out);
  } catch (error) {
    fs.closeSync(out);
    fs.rmSync(temp, { force: true });
    throw error;
  }
  fs.closeSync(out);
  return temp;
}

interface RenumberIntent {
  format: 'monolith-join-renumber-v1';
  dataset: string;
  from: number;
  next: number;
  offset: number;
  kept: string | null;
  keptReports?: string | null
}

export const leanSteps: { after?: (step: 'copy' | 'renamed') => void } = {};

export function leanHistory(paths: Pick<StorePaths, 'history' | 'lean'>): boolean {
  if (!fs.existsSync(paths.history)) return false;
  const identity = historyIdentity(paths.history);
  if (readLeanMarker(paths.lean)?.identity === identity) return false;
  const dir = path.dirname(paths.history), base = path.basename(paths.history);
  for (const name of fs.readdirSync(dir)) if (name.startsWith(`${base}.`) && name.endsWith('.lean.tmp')) fs.rmSync(path.join(dir, name), { force: true });
  const temp = `${paths.history}.${process.pid}.${Date.now()}.lean.tmp`;
  let changed: boolean;
  try {
    changed = writeLeanCopy(paths.history, temp);
    leanSteps.after?.('copy');
    if (changed) fs.renameSync(temp, paths.history);
  } finally { fs.rmSync(temp, { force: true }); }
  if (changed) leanSteps.after?.('renamed');
  atomicWrite(paths.lean, graphText({ format: LEAN_HISTORY_FORMAT, identity: historyIdentity(paths.history) }));
  return changed;
}

type CommitStep = 'reserved' | 'intent' | 'history' | 'receipt' | 'notes' | 'graph';
export const commitSteps: { after?: (step: CommitStep) => void } = {};

function settleRenumber(dataset: string, root: string): void {
  const paths = storePaths(dataset, root);
  let intent: RenumberIntent;
  try { intent = JSON.parse(fs.readFileSync(paths.renumber, 'utf8')) as RenumberIntent; } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') fs.rmSync(paths.renumber, { force: true });
    return;
  }
  const stored = fs.existsSync(paths.graph) ? (JSON.parse(fs.readFileSync(paths.graph, 'utf8')) as { rev?: unknown }).rev : 0;
  if (stored === intent.next) {
    if (intent.keptReports) fs.rmSync(intent.keptReports, { force: true });
  } else if (stored === intent.from) {
    if (intent.keptReports && fs.existsSync(intent.keptReports)) fs.renameSync(intent.keptReports, reportsFile(paths.history));
    if (intent.kept && fs.existsSync(intent.kept)) {
      const temp = `${paths.history}.${process.pid}.${Date.now()}.undo.tmp`;
      fs.copyFileSync(intent.kept, temp);
      fs.renameSync(temp, paths.history);
      fs.rmSync(intent.kept, { force: true });
    } else if (intent.kept === null) fs.rmSync(paths.history, { force: true });
  } else {
    throw new Error(`${paths.renumber} is a renumber of ${dataset} from revision ${intent.from} to ${intent.next}, and the graph is at ${String(stored)}: settle it by hand`);
  }
  fs.rmSync(paths.renumber, { force: true });
}

interface Renumbered {
  offset: number;
  floor: number;
  from: number;
  to: number;
  sources: RevisionSource[];
  keptHistory: string | null
}

function diffMap(was: ReadonlyMap<string, unknown>, now: ReadonlyMap<string, unknown>, field: string): Record<string, unknown>[] {
  return [...new Set([...was.keys(), ...now.keys()])].filter(k => differ(was.get(k), now.get(k))).map(k => ({ [field]: k, before: was.get(k) ?? null, after: now.get(k) ?? null }));
}
const presentationEntries = (g: Graph): Map<string, unknown> => new Map<string, unknown>([
  ['title', g.presentation?.title], ['home', g.presentation?.home], ['openUnits', g.presentation?.openUnits],
  ...Object.entries(g.presentation?.chapters ?? {}).map(([k, v]) => [`chapters/${k}`, v] as [string, unknown]),
  ...Object.entries(g.presentation?.steps ?? {}).map(([k, v]) => [`steps/${k}`, v] as [string, unknown]),
]);
const restoreFile = (file: string, bytes: Buffer | null): void => {
  if (bytes) atomicWrite(file, bytes.toString('utf8'));
  else fs.rmSync(file, { force: true });
};

export function commitGraph(dataset: string, expected: number, make: (current: Graph) => Graph, record: Record<string, unknown>, root = BUILDER_ROOT, options: { onlyBelowFloor?: boolean } = {}): Graph & { renumbered?: Renumbered } {
  const paths = storePaths(dataset, root);
  fs.mkdirSync(path.dirname(paths.lock), { recursive: true });
  return withFileLock(paths.lock, () => {
    const { graph: stored, split, write: base, notes: previousDoc } = readStored(dataset, root, true);
    if (stored.rev !== expected) throw new StaleRevision(stored.rev, expected);
    const floor = projectRevisionFloor(dataset, root);
    const legacy = fs.existsSync(paths.graph) && stored.rev < floor.rev && receiptRecordAt(paths.history, stored.rev)?.['reserved'] !== true;
    if (options.onlyBelowFloor && stored.rev >= floor.rev) return stored;
    const next = make(stored);
    preserveIntent(stored, next, record['replaceIntent'] === true);
    const baseline = stored.audit?.since !== undefined ? stored.audit : undefined;
    if (baseline && differ(next.audit, baseline)) refuse('AUDIT_BASELINE_FIXED', `the audit baseline of ${dataset} is revision ${baseline.since} and never changes`);
    const from = legacy ? seriesBase(stored, paths.history) : 0;
    const start = reserveRevisions(dataset, Math.max(floor.rev, stored.rev), legacy ? stored.rev - from + 1 : 1, String(record['op'] ?? 'write'), root);
    const offset = legacy ? start - from : 0;
    const current: Graph = offset ? { ...stored, rev: stored.rev + offset, ...(baseline ? { audit: { ...baseline, since: baseline.since + offset } } : {}) } : stored;
    next.rev = offset ? current.rev + 1 : start + 1;
    next.audit = current.audit?.since !== undefined ? current.audit : { since: next.rev };
    const renumbered: Renumbered | null = offset ? { offset, floor: start, from: stored.rev, to: current.rev, sources: floor.sources.filter(src => src.rev === floor.rev), keptHistory: fs.existsSync(paths.history) ? `${paths.history}.before-${next.rev}` : null } : null;
    commitSteps.after?.('reserved');
    const changes = diffMap(new Map(current.joins.map(j => [j.id, j])), new Map(next.joins.map(j => [j.id, j])), 'join');
    const presentation = diffMap(presentationEntries(current), presentationEntries(next), 'key');
    const positions = diffMap(new Map(Object.entries(current.positions)), new Map(Object.entries(next.positions)), 'name');
    const vars = diffMap(new Map(Object.entries(current.vars ?? {})), new Map(Object.entries(next.vars ?? {})), 'name');
    const joinOrder = differ(current.joins.map(j => j.id), next.joins.map(j => j.id)) ? current.joins.map(j => j.id) : null;
    const previous = fs.existsSync(paths.graph) ? fs.readFileSync(paths.graph) : null;
    const previousNotes = fs.existsSync(paths.notes) ? fs.readFileSync(paths.notes) : null;
    const tail = abandonedTail(paths.history, stored.rev);
    if (tail !== null) fs.truncateSync(paths.history, tail);
    leanHistory(paths);
    const historySize = fs.existsSync(paths.history) ? fs.statSync(paths.history).size : null;
    const write = randomUUID(), split2 = split ? splitNotes(next, write) : null;
    const storedText = graphText(split2 ? split2.stored : next);
    const step = (name: CommitStep): void => commitSteps.after?.(name);
    const keptReportsPath = `${reportsFile(paths.history)}.before-${next.rev}`;
    try {
      if (renumbered) {
        const shifted = renumbered.keptHistory ? shiftedHistory(paths.history, offset) : null;
        if (renumbered.keptHistory) fs.copyFileSync(paths.history, renumbered.keptHistory);
        const reports = reportsFile(paths.history);
        const keptReports = fs.existsSync(reports) ? keptReportsPath : null;
        if (keptReports) fs.copyFileSync(reports, keptReports);
        atomicWrite(paths.renumber, graphText({ format: 'monolith-join-renumber-v1', dataset, from: stored.rev, next: next.rev, offset, kept: renumbered.keptHistory, keptReports } satisfies RenumberIntent));
        step('intent');
        if (shifted) fs.renameSync(shifted, paths.history);
        if (keptReports) shiftReportReceipts(paths.history, offset);
        step('history');
      }
      appendAcceptanceHistory(paths.history, leanRecord({
        ...record, at: new Date().toISOString(), rev: next.rev, previousRev: current.rev, reserved: true, graphSha256: sha256(storedText), previousGraphSha256: previous ? sha256(previous) : null,
        ...(renumbered ? { renumbered: { offset, floor: renumbered.floor, from: renumbered.from, to: renumbered.to, sources: renumbered.sources } } : {}),
        changes, presentation, positions, vars, joinOrder, audit: next.audit,
        ...(differ(current.covers, next.covers) ? { covers: { before: current.covers ?? null, after: next.covers ?? null } } : {}),
        ...(differ(current.acceptances, next.acceptances) ? { acceptances: { before: current.acceptances ?? null, after: next.acceptances ?? null } } : {})
      }));
      step('receipt');
      if (split2) {
        const settled = previousDoc === null ? new Map<string, string>() : notesAt(previousDoc, base) ?? latestNotes(previousDoc);
        atomicWrite(paths.notes, graphText(nextNotes(dataset, settled, split2.notes, base, write)));
      }
      step('notes');
      atomicWrite(paths.graph, storedText);
      step('graph');
      if (renumbered) {
        fs.rmSync(keptReportsPath, { force: true });
        fs.rmSync(paths.renumber, { force: true });
      }
    } catch (error) {
      restoreFile(paths.graph, previous);
      restoreFile(paths.notes, previousNotes);
      if (renumbered && fs.existsSync(keptReportsPath)) fs.renameSync(keptReportsPath, reportsFile(paths.history));
      if (renumbered?.keptHistory && fs.existsSync(renumbered.keptHistory)) fs.renameSync(renumbered.keptHistory, paths.history);
      else if (historySize !== null) fs.truncateSync(paths.history, historySize);
      else fs.rmSync(paths.history, { force: true });
      fs.rmSync(paths.renumber, { force: true });
      throw error;
    }
    return renumbered ? Object.assign(next, { renumbered }) : next;
  });
}

const setOrDelete = (holder: Record<string, unknown>, key: string, value: unknown): void => {
  if (value === null) delete holder[key];
  else holder[key] = value;
};

export function graphAt(dataset: string, graph: Graph, rev: number, root = BUILDER_ROOT): { graph: Graph; sha256: string | null } | null {
  let sha = storedGraphSha(dataset, root);
  if (rev === graph.rev) return { graph, sha256: sha };
  const file = storePaths(dataset, root).history;
  if (!Number.isInteger(rev) || rev < 0 || rev > graph.rev || !fs.existsSync(file)) return null;
  type Entry = { name?: string; key?: string; join?: string; before: unknown };
  const receipts = new Map<number, { receipt: Receipt | null; malformed: boolean }>();
  for (const line of readReceipts(file)) if (line.receipt) receipts.set(line.receipt.rev, line);
  const at = structuredClone(graph);
  for (let k = graph.rev; k > rev;) {
    const line = receipts.get(k), r = line?.receipt;
    if (!r || line.malformed || r.graphSha256 !== sha || r.previousRev === null || r.previousRev >= k || r.previousRev < rev) return null;
    const before = r.previousRev;
    sha = r.previousGraphSha256;
    if (sha === null) return before === rev ? { graph: { ...emptyGraph(dataset), rev }, sha256: null } : null;
    const changes = r.changes as Entry[] | null;
    const positions = r.positions as Entry[] | null;
    const presentation = r.presentation as Entry[] | null;
    const vars = r.vars as Entry[] | null;
    if (!changes || !positions || !presentation || !vars) return null;
    const joins = new Map(at.joins.map(j => [j.id, j]));
    for (const c of changes) {
      if (c.before === null) joins.delete(String(c.join));
      else joins.set(String(c.join), c.before as Graph['joins'][number]);
    }
    const order = r.joinOrder ?? at.joins.map(j => j.id).filter(id => joins.has(id));
    if (order.length !== joins.size || order.some(id => !joins.has(id))) return null;
    at.joins = order.flatMap(id => {
      const join = joins.get(id);
      return join ? [join] : [];
    });
    for (const p of positions) setOrDelete(at.positions, String(p.name), p.before);
    for (const v of vars) setOrDelete(at.vars ??= {}, String(v.name), v.before);
    if (r.covers) setOrDelete(at as unknown as Record<string, unknown>, 'covers', r.covers.before);
    if (r.acceptances) setOrDelete(at as unknown as Record<string, unknown>, 'acceptances', r.acceptances.before);
    if (at.vars && !Object.keys(at.vars).length) delete at.vars;
    for (const e of presentation) {
      const [kind, id] = String(e.key).split(/\/(.*)/s) as [string, string | undefined];
      const holder = (id === undefined ? at.presentation : ((at.presentation as Record<string, Record<string, unknown>>)[kind] ??= {})) as Record<string, unknown>;
      setOrDelete(holder, id ?? kind, e.before);
    }
    if (at.audit && before < at.audit.since) delete at.audit;
    at.rev = k = before;
  }
  return { graph: at, sha256: sha };
}

export function storedGraphSha(dataset: string, root = BUILDER_ROOT): string | null {
  const file = storePaths(dataset, root).graph;
  return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
}

const shortened = (was: string, now: string): boolean => {
  const w = was.trim();
  const n = now.trim();
  return !!w && (!n || n.length < w.length / 2);
};

export function preserveIntent(before: Graph, after: Graph, replacement: boolean): void {
  if (replacement) return;
  const afterById = new Map(after.joins.map(j => [j.id, j]));
  const cameraValue = (graph: Graph, j: Graph['joins'][number] | undefined) => {
    const camera = j && cameraOf(graph, j);
    const link = camera?.orientationLink;
    const source = link ? graph.joins.find(s => s.id === link.join) : undefined;
    return { camera, source: source ? cameraOf(graph, source) : undefined, cover: j?.chapter ? graph.presentation?.chapters?.[j.chapter]?.cover : undefined };
  };
  for (const join of before.joins) {
    const next = afterById.get(join.id);
    if (cameraOf(before, join)?.protected && differ(cameraValue(before, join), cameraValue(after, next))) refuse('INTENT_REPLACEMENT_REQUIRED', `${join.id}: replacing a protected camera needs replaceIntent: true and the reason of this scoped write`, { join: join.id });
    const restWhy = (g: Graph, j: typeof join | undefined): string => (j?.rests && isVarRef(j.rests.face) ? g.vars?.[j.rests.face.var]?.why ?? '' : '') || (j?.rests?.reason ?? '');
    const values = (g: Graph, j: typeof join | undefined): Record<string, string> => ({ reason: j?.intent?.reason ?? '', notes: j?.intent?.notes ?? '', rests: restWhy(g, j) });
    const was = values(before, join);
    const now = values(after, next);
    const erased = Object.entries(was).flatMap(([k, v]) => shortened(v, now[k] ?? '') ? [k] : []);
    const key = (a: { code: string; identity: string }): string => `${a.code}|${a.identity}`;
    if ((join.intent?.acceptances ?? []).some(a => !next?.intent?.acceptances?.some(b => key(a) === key(b)))) erased.push('acceptances');
    if (erased.length) refuse('INTENT_REPLACEMENT_REQUIRED', `${join.id}: replacing established ${erased.join(', ')} needs replaceIntent: true and the reason of this scoped write`, { join: join.id });
  }
  for (const [name, value] of Object.entries(before.vars ?? {})) if (shortened(value.why, after.vars?.[name]?.why ?? '')) refuse('INTENT_REPLACEMENT_REQUIRED', `vars.${name}: replacing the established why of a shared value needs replaceIntent: true`);
  for (const wide of before.acceptances ?? []) {
    const now = after.acceptances?.find(a => a.name === wide.name);
    if (differ(now && [now.components, now.reason, now.by, now.on], [wide.components, wide.reason, wide.by, wide.on])) refuse('INTENT_REPLACEMENT_REQUIRED', `acceptances: changing or removing the project-wide acceptance ${wide.name} needs replaceIntent: true and the reason of this scoped write`);
  }
}

export const writeOutput = (target: string, value: unknown): void => atomicWrite(target, graphText(value));
