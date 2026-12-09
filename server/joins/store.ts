import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { datasetDocument, localDatasetIdsOf } from '../dataset_documents.ts';
import path from 'node:path';
import { withFileLock } from '../files.ts';
import { defaultStateRoot } from '../studio_local_state.ts';
import type { Graph } from './model.ts';
import { GRAPH_FORMAT, GRAPH_FORMAT_V1, emptyGraph, Refused, cameraOf, isVarRef } from './model.ts';
import type { Receipt } from './audit.ts';
import { readReceipts } from './audit.ts';
import { BUILDER_ROOT } from './project.ts';
import type { PhysicalIssue } from './geometry.ts';
import { acceptanceWitnesses, appendAcceptanceHistory } from './acceptance_history.ts';
import { LEAN_HISTORY_FORMAT, historyIdentity, leanRecord, readLeanMarker, writeLeanCopy } from './history_format.ts';
import { reportsFile, shiftReportReceipts } from './revision_reports.ts';
import { abandonedTail, receiptRecordAt } from './audit.ts';
import { areaFolder, areaFolderRel, builderFile, projectFolders, projectsRoots } from '../project_files.ts';

interface StorePaths { dir: string; graph: string; notes: string; sequence: string; report: string; lock: string; history: string; cache: string; renumber: string; lean: string }

export function storePaths(dataset: string, root = BUILDER_ROOT): StorePaths {
  if (!/^[A-Za-z0-9_-]+$/.test(dataset)) throw new Error(`dataset ${dataset} is not a dataset id`);
  const override = process.env['JOINS_STORE_DIR'];
  const dir = override ? path.join(override, dataset) : datasetDocument(root, dataset, 'joins');
  const state = override ? path.join(override, '.state') : path.join(defaultStateRoot(root), 'joins');
  return {
    dir, graph: path.join(dir, 'graph.json'), notes: path.join(dir, NOTES_FILE), sequence: path.join(dir, 'sequence.json'), report: path.join(dir, 'compile-report.json'),
    lock: path.join(state, `${dataset}.lock`), history: path.join(state, `${dataset}.history.jsonl`), cache: path.join(state, `${dataset}.geometry-cache.json`),
    renumber: path.join(state, `${dataset}.renumber.json`), lean: path.join(state, `${dataset}.history.lean.json`),
  };
}

export function graphText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

export function readGraph(dataset: string, root = BUILDER_ROOT): Graph {
  return readStored(dataset, root).graph;
}

export function readGraphState(dataset: string, root = BUILDER_ROOT): { graph: Graph; sha256: string | null; missingStore: boolean; splitBrain: boolean; artifacts: string[]; warning?: string } {
  const stored = readStored(dataset, root);
  if (!stored.missingStore) return { graph: stored.graph, sha256: stored.sha256, missingStore: false, splitBrain: false, artifacts: [] };
  const paths = storePaths(dataset, root), artifacts: string[] = [];
  for (const file of [paths.sequence, paths.report, path.join(paths.dir, 'authority.json')]) if (fs.existsSync(file)) artifacts.push(file);
  if (fs.existsSync(paths.history) && fs.statSync(paths.history).size > 0) artifacts.push(paths.history);
  const served = datasetDocument(root, dataset, 'sequence');
  if (readSequenceRevision(served, dataset).revs.some(r => r.field === 'seq.authority.joinGraphRev' || r.field === 'graphRev')) artifacts.push(served);
  return {
    graph: stored.graph, sha256: null, missingStore: true, splitBrain: artifacts.length > 0, artifacts,
    ...(artifacts.length ? { warning: `${paths.graph} is missing, so an empty graph was read while compiled join artifacts already exist (${artifacts.map(f => path.basename(f)).join(', ')})` } : {}),
  };
}

export function withStoreLock<T>(dataset: string, action: (current: Graph, sha256: string | null) => T, root = BUILDER_ROOT): T {
  const paths = storePaths(dataset, root);
  fs.mkdirSync(path.dirname(paths.lock), { recursive: true });
  return withFileLock(paths.lock, () => {
    const stored = readStored(dataset, root, true);
    return action(stored.graph, stored.sha256);
  });
}

function refuseV1(file: string, dataset: string): never {
  throw new Refused([{ code: 'GRAPH_V1_RETIRED', message: `${file} holds a ${GRAPH_FORMAT_V1} graph of ${dataset}: v1 graphs are no longer read, since the v1 migration is retired. Re-express it as ${GRAPH_FORMAT} and replace the store deliberately`, alternatives: [`replace ${file} with a ${GRAPH_FORMAT} graph`, 'move the v1 graph out of the store to start from an empty graph'] }]);
}

interface Stored { graph: Graph; split: boolean; write: string | null; notes: NotesDocument | null; sha256: string | null; missingStore?: boolean }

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
  } catch { /* not a dataset folder */ }
  const graph = readGraphParts(resolved, lock, false).graph;
  if (String((graph as { format?: unknown }).format) === GRAPH_FORMAT_V1) refuseV1(resolved, graph.dataset);
  return graph;
}

function readGraphParts(file: string, lock: string | null, locked: boolean): Stored {
  const notesFile = path.join(path.dirname(file), NOTES_FILE);
  for (let attempt = 0; ; attempt++) {
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8');
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const doc = JSON.parse(text) as Graph & { notes?: unknown; notesWrite?: unknown };
    if (doc.notes === undefined) return asRead({ graph: doc, split: false, write: null, notes: null, sha256 });
    if (doc.notes !== NOTES_FILE) throw new Error(`${file} keeps its notes in ${String(doc.notes)}, not ${NOTES_FILE}`);
    const write = typeof doc.notesWrite === 'string' ? doc.notesWrite : null;
    const graph: Graph = withoutNoteMarkers(doc);
    const notes = readNotes(notesFile, graph.dataset);
    if (notes === null) {
      if (locked || fs.readFileSync(file, 'utf8') === text) return asRead({ graph: mergeNotes(graph, null), split: true, write, notes, sha256 });
    } else {
      const own = notesAt(notes, write);
      if (own) return asRead({ graph: mergeNotes(graph, own), split: true, write, notes, sha256 });
      if (locked || (lock === null && attempt >= 20)) return asRead({ graph: mergeNotes(graph, latestNotes(notes)), split: true, write, notes, sha256 });
    }
    if (lock !== null && attempt >= 20) return withFileLock(lock, () => readGraphParts(file, lock, true));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

function asRead(parts: Stored): Stored {
  parts.graph.positions ??= {};
  parts.graph.presentation ??= {};
  return parts;
}

function withoutNoteMarkers(doc: Graph & { notes?: unknown; notesWrite?: unknown }): Graph {
  const graph = { ...doc };
  delete graph.notes;
  delete graph.notesWrite;
  return graph;
}

export const NOTES_FILE = 'graph.notes.json';
const NOTES_FORMAT = 'monolith-join-notes-v2';
export const MISSING_NOTE = 'no note recorded here';

interface NoteEntry { base?: string; next?: string | null }
export interface NotesDocument { format: typeof NOTES_FORMAT; dataset: string; base: string | null; write: string; notes: Record<string, NoteEntry> }

type Holder = Record<string, unknown>;
const keyPart = (id: string): string => id.replaceAll('~', '~0').replaceAll('/', '~1');

function noteSlots(graph: Graph): Array<[string, Holder, string]> {
  const out: Array<[string, Holder, string]> = [];
  const add = (key: string, holder: unknown, field: string): void => {
    if (holder && typeof holder === 'object' && typeof (holder as Holder)[field] === 'string') out.push([key, holder as Holder, field]);
  };
  for (const [name, chapter] of Object.entries(graph.presentation?.chapters ?? {})) {
    add(`presentation/chapters/${keyPart(name)}/camera/protected`, chapter?.camera, 'protected');
    add(`presentation/chapters/${keyPart(name)}/camera/reason`, chapter?.camera, 'reason');
  }
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) {
    add(`presentation/steps/${keyPart(id)}/camera/protected`, step?.camera, 'protected');
    add(`presentation/steps/${keyPart(id)}/camera/reason`, step?.camera, 'reason');
  }
  for (const join of graph.joins ?? []) {
    const base = `joins/${keyPart(join.id)}`;
    add(`${base}/rests/reason`, join.rests, 'reason');
    add(`${base}/intent/reason`, join.intent, 'reason');
    add(`${base}/intent/notes`, join.intent, 'notes');
    const times = new Map<string, number>();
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
  const copy = structuredClone(graph);
  const notes = new Map<string, string>();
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

function latestNotes(notes: NotesDocument): Map<string, string> {
  return notesAt(notes, notes.write) as Map<string, string>;
}

function mergeNotes(graph: Graph, notes: ReadonlyMap<string, string> | null): Graph {
  for (const [key, holder, field] of noteSlots(graph)) {
    if (holder[field] !== '') continue;
    holder[field] = notes?.get(key) ?? MISSING_NOTE;
  }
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

export function physicalAcceptanceEvidence(dataset: string, root = BUILDER_ROOT): PhysicalIssue[] {
  return acceptanceWitnesses(storePaths(dataset, root).history);
}

export class StaleRevision extends Error {
  readonly current: number
  constructor(current: number, expected: number) {
    super(`the graph is at revision ${current}, the write expected ${expected}`);
    this.current = current;
  }
}

function atomicWrite(target: string, text: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const handle = fs.openSync(temp, 'w');
  try {
    fs.writeSync(handle, text);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (error) {
      if (attempt >= 20) { fs.rmSync(temp, { force: true }); throw error; }
      const until = Date.now() + 25;
      while (Date.now() < until) { /* brief retry for a Windows reader holding the file */ }
    }
  }
}

interface RevisionSource { file: string; field: string; rev: number }
interface RevisionFloor { rev: number; sources: RevisionSource[]; ignored: string[] }

const namedRevisions = new Map<string, { stamp: string; revs: Record<string, unknown> }>();
function revisionsIn(file: string, fields: (doc: Record<string, unknown>) => Record<string, unknown>): Record<string, unknown> {
  let stamp: string;
  try { const s = fs.statSync(file); stamp = `${s.ino}|${s.size}|${s.mtimeMs}|${s.ctimeMs}`; } catch { return {}; }
  const cached = namedRevisions.get(file);
  if (cached?.stamp === stamp) return cached.revs;
  let revs: Record<string, unknown> = {};
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) revs = fields(doc as Record<string, unknown>);
  } catch { /* unreadable: it names no revision */ }
  namedRevisions.set(file, { stamp, revs });
  return revs;
}

const REVISION_DIR_ENV = 'MONOLITH_STUDIO_REVISION_DIR';
const MARK_FORMAT = 'monolith-project-revision-v1';

export function revisionMarkDir(root = BUILDER_ROOT): string {
  const configured = String(process.env[REVISION_DIR_ENV] ?? '').trim();
  return configured ? path.resolve(configured) : path.join(path.dirname(defaultStateRoot(root)), 'project-revisions');
}

const markFile = (dataset: string, root: string): string => path.join(revisionMarkDir(root), `${dataset}.json`);

export const MAX_REVISION_JUMP = 1000;

const MACHINE_MARK_DIRS = new Set([os.homedir() ? path.resolve(os.homedir(), '.local', 'state', 'Monolith', 'Studio', 'project-revisions') : '',
  String(process.env['LOCALAPPDATA'] ?? '').trim() ? path.resolve(String(process.env['LOCALAPPDATA']).trim(), 'Monolith', 'Studio', 'project-revisions') : ''].filter(Boolean));

function refuseMachineMarksInTest(file: string): void {
  if (!process.env['NODE_TEST_CONTEXT'] || !MACHINE_MARK_DIRS.has(path.resolve(path.dirname(file)))) return;
  throw new Error(`a test may not write this machine's project revision marks (${file}): set ${REVISION_DIR_ENV} to a directory of its own`);
}

function refuseJump(dataset: string, mark: number, to: number, by: string, source: string, file: string): void {
  if (mark <= 0 || to - mark <= MAX_REVISION_JUMP) return;
  throw new Refused([{ code: 'REVISION_JUMP', message: `${source} (${by}) would move the revision of ${dataset} from ${mark} to ${to}, ${to - mark} past the machine's mark in ${file}: a write moves the revision by its own count, at most ${MAX_REVISION_JUMP} past the mark, so nothing was written. A store copy, fixture, test or trial server runs against a mark of its own (${REVISION_DIR_ENV})`, alternatives: [`run ${source} with ${REVISION_DIR_ENV} set to a directory of its own`, `remove the file or store naming revision ${to} from what this process reads`] }]);
}

export function revisionMark(dataset: string, root = BUILDER_ROOT): number {
  try {
    const doc = JSON.parse(fs.readFileSync(markFile(dataset, root), 'utf8')) as { format?: unknown; dataset?: unknown; rev?: unknown };
    return doc.format === MARK_FORMAT && doc.dataset === dataset && typeof doc.rev === 'number' && Number.isSafeInteger(doc.rev) && doc.rev >= 0 ? doc.rev : 0;
  } catch { return 0; }
}

export function raiseRevisionMark(dataset: string, rev: number, by: string, root = BUILDER_ROOT, source = storePaths(dataset, root).dir): number {
  if (!/^[A-Za-z0-9_-]+$/.test(dataset)) throw new Error(`dataset ${dataset} is not a dataset id`);
  const file = markFile(dataset, root);
  refuseMachineMarksInTest(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const mark = revisionMark(dataset, root);
    if (rev <= mark) return mark;
    refuseJump(dataset, mark, rev, by, source, file);
    atomicWrite(file, graphText({ format: MARK_FORMAT, dataset, rev, by, at: new Date().toISOString() }));
    return rev;
  });
}

function reserveRevisions(dataset: string, above: number, span: number, by: string, root: string): number {
  const file = markFile(dataset, root);
  refuseMachineMarksInTest(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const mark = revisionMark(dataset, root);
    refuseJump(dataset, mark, above, by, storePaths(dataset, root).dir, file);
    const start = Math.max(mark, above);
    atomicWrite(file, graphText({ format: MARK_FORMAT, dataset, rev: start + span, by, at: new Date().toISOString() }));
    return start;
  });
}

function sequenceRevisions(file: string): Record<string, unknown> {
  return revisionsIn(file, doc => ({ '_rev': doc['_rev'], 'graphRev': doc['graphRev'], 'seq.authority.joinGraphRev': (doc['seq'] as { authority?: { joinGraphRev?: unknown } } | undefined)?.authority?.joinGraphRev, 'dataset': doc['dataset'] }));
}

interface SequenceRevision { file: string; exists: boolean; fileRev: unknown; revs: RevisionSource[]; rev: number | null; ignored: string | null }
const warned = new Set<string>();
export function readSequenceRevision(file: string, dataset: string): SequenceRevision {
  const resolved = path.resolve(file);
  const named = sequenceRevisions(resolved);
  const exists = fs.existsSync(resolved);
  const revs: RevisionSource[] = [];
  let ignored: string | null = null;
  if (exists && named['dataset'] !== dataset) {
    ignored = `${resolved} is the sequence of ${typeof named['dataset'] === 'string' ? named['dataset'] : 'no named dataset'}, not of ${dataset}: its revision is not this project's`;
    if (!warned.has(`${resolved}|${ignored}`)) { warned.add(`${resolved}|${ignored}`); process.stderr.write(`WARNING: ${ignored}, ignored\n`); }
  } else {
    for (const field of ['_rev', 'graphRev', 'seq.authority.joinGraphRev']) {
      const value = named[field];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) revs.push({ file: resolved, field, rev: value });
    }
  }
  return { file: resolved, exists, fileRev: named['_rev'], revs, rev: revs.length ? Math.max(...revs.map(r => r.rev)) : null, ignored };
}

export function seedRevisionMark(dataset: string, file: string, by: string, root = BUILDER_ROOT): { before: number; mark: number; named: number } {
  const read = readSequenceRevision(file, dataset);
  if (read.ignored) throw new Refused([{ code: 'SEED_DATASET_MISMATCH', message: `${read.ignored}, nothing was raised`, alternatives: [`seed ${dataset} from its own ${areaFolderRel('sequence')}${dataset}.json`] }]);
  const named = read.rev ?? 0;
  const before = revisionMark(dataset, root);
  return { before, mark: raiseRevisionMark(dataset, named, by, root, read.file), named };
}

export function seedServedRevisionMarks(dataRoot: string, by: string, root = BUILDER_ROOT): { raised: Array<{ dataset: string; before: number; mark: number }>; skipped: Array<{ file: string; why: string }> } {
  const raised: Array<{ dataset: string; before: number; mark: number }> = [], skipped: Array<{ file: string; why: string }> = [];
  const local = localDatasetIdsOf(builderFile(dataRoot, 'registry'));
  const dirs = [...new Set([areaFolder(dataRoot, 'sequence'), ...local.map(dataset => path.dirname(datasetDocument(dataRoot, dataset, 'sequence')))])];
  const listed = (dir: string): string[] => { try { return fs.readdirSync(dir).map(name => path.join(dir, name)); } catch { return []; } };
  const files = projectsRoots().length ? projectFolders().map(project => [project.id, datasetDocument(dataRoot, project.id, 'sequence')] as const).filter(([, file]) => fs.existsSync(file))
    : dirs.flatMap(listed).map(file => [path.basename(file).replace(/\.json$/, ''), file] as const).filter(([dataset, file]) => file.endsWith('.json') && /^[A-Za-z0-9_-]+$/.test(dataset));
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
  const add = (file: string, field: string, value: unknown): void => {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) sources.push({ file, field, rev: value });
  };
  const sequences = new Set([path.resolve(datasetDocument(root, dataset, 'sequence'))]);
  const destination = process.env['JOINS_SEQUENCE_DIR'];
  if (destination) sequences.add(path.resolve(destination, `${dataset}.json`));
  const ignored: string[] = [];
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
  let base = graph.rev;
  if (graph.audit?.since !== undefined) base = Math.min(base, graph.audit.since - 1);
  for (const line of readReceipts(history)) {
    const r = line.receipt;
    if (!r) continue;
    base = Math.min(base, r.rev - 1, ...(r.previousRev !== null ? [r.previousRev] : []));
  }
  return Math.max(0, base);
}

function shiftedHistory(file: string, offset: number): string {
  const temp = `${file}.${process.pid}.${Date.now()}.renumber.tmp`;
  const out = fs.openSync(temp, 'w');
  try {
    const shift = (text: string): string => {
      let value: unknown;
      try { value = JSON.parse(text); } catch { return text; }
      if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as { rev?: unknown }).rev !== 'number') return text;
      const r = value as Record<string, unknown>;
      r['rev'] = (r['rev'] as number) + offset;
      if (typeof r['previousRev'] === 'number') r['previousRev'] = r['previousRev'] + offset;
      const audit = r['audit'] as { since?: unknown } | null | undefined;
      if (audit && typeof audit === 'object' && typeof audit.since === 'number') r['audit'] = { ...audit, since: audit.since + offset };
      return JSON.stringify(r);
    };
    const input = fs.openSync(file, 'r'), buffer = Buffer.alloc(64 * 1024);
    let pending: Buffer[] = [];
    try {
      let size: number;
      while ((size = fs.readSync(input, buffer, 0, buffer.length, null)) > 0) {
        const chunk = Buffer.from(buffer.subarray(0, size));
        let from = 0;
        for (let i = 0; i < chunk.length; i++) {
          if (chunk[i] !== 10) continue;
          pending.push(chunk.subarray(from, i));
          fs.writeSync(out, shift(Buffer.concat(pending).toString('utf8')) + '\n');
          pending = [];
          from = i + 1;
        }
        if (from < chunk.length) pending.push(chunk.subarray(from));
      }
      if (pending.length) fs.writeSync(out, Buffer.concat(pending));
    } finally { fs.closeSync(input); }
    fs.fsyncSync(out);
  } catch (error) {
    fs.closeSync(out);
    fs.rmSync(temp, { force: true });
    throw error;
  }
  fs.closeSync(out);
  return temp;
}

interface RenumberIntent { format: 'monolith-join-renumber-v1'; dataset: string; from: number; next: number; offset: number; kept: string | null; keptReports?: string | null }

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
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    fs.rmSync(paths.renumber, { force: true });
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

interface Renumbered { offset: number; floor: number; from: number; to: number; sources: RevisionSource[]; keptHistory: string | null }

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
    if (baseline && JSON.stringify(next.audit) !== JSON.stringify(baseline)) throw new Refused([{ code: 'AUDIT_BASELINE_FIXED', message: `the audit baseline of ${dataset} is revision ${baseline.since} and never changes` }]);
    const from = legacy ? seriesBase(stored, paths.history) : 0;
    const start = reserveRevisions(dataset, Math.max(floor.rev, stored.rev), legacy ? stored.rev - from + 1 : 1, String(record['op'] ?? 'write'), root);
    const offset = legacy ? start - from : 0;
    const current: Graph = offset ? { ...stored, rev: stored.rev + offset, ...(baseline ? { audit: { ...baseline, since: baseline.since + offset } } : {}) } : stored;
    next.rev = offset ? current.rev + 1 : start + 1;
    next.audit = current.audit?.since !== undefined ? current.audit : { since: next.rev };
    const renumbered: Renumbered | null = offset ? { offset, floor: start, from: stored.rev, to: current.rev, sources: floor.sources.filter(src => src.rev === floor.rev), keptHistory: fs.existsSync(paths.history) ? `${paths.history}.before-${next.rev}` : null } : null;
    commitSteps.after?.('reserved');
    const differ = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
    const changes = [...new Set([...current.joins, ...next.joins].map(j => j.id))].flatMap(id => {
      const before = current.joins.find(j => j.id === id) ?? null, after = next.joins.find(j => j.id === id) ?? null;
      return differ(before, after) ? [{ join: id, before, after }] : [];
    });
    const entries = (g: Graph): Map<string, unknown> => new Map<string, unknown>([
      ['title', g.presentation?.title], ['home', g.presentation?.home],
      ...Object.entries(g.presentation?.chapters ?? {}).map(([k, v]) => [`chapters/${k}`, v] as [string, unknown]),
      ...Object.entries(g.presentation?.steps ?? {}).map(([k, v]) => [`steps/${k}`, v] as [string, unknown]),
    ]);
    const was = entries(current), now = entries(next);
    const presentation = [...new Set([...was.keys(), ...now.keys()])].filter(k => differ(was.get(k), now.get(k))).map(key => ({ key, before: was.get(key) ?? null, after: now.get(key) ?? null }));
    const positions = [...new Set([...Object.keys(current.positions), ...Object.keys(next.positions)])].filter(k => differ(current.positions[k], next.positions[k])).map(name => ({ name, before: current.positions[name] ?? null, after: next.positions[name] ?? null }));
    const vars = [...new Set([...Object.keys(current.vars ?? {}), ...Object.keys(next.vars ?? {})])].filter(k => differ(current.vars?.[k], next.vars?.[k])).map(name => ({ name, before: current.vars?.[name] ?? null, after: next.vars?.[name] ?? null }));
    const joinOrder = differ(current.joins.map(j => j.id), next.joins.map(j => j.id)) ? current.joins.map(j => j.id) : null;
    const previous = fs.existsSync(paths.graph) ? fs.readFileSync(paths.graph) : null;
    const previousNotes = fs.existsSync(paths.notes) ? fs.readFileSync(paths.notes) : null;
    const tail = abandonedTail(paths.history, stored.rev);
    if (tail !== null) fs.truncateSync(paths.history, tail);
    leanHistory(paths);
    const historySize = fs.existsSync(paths.history) ? fs.statSync(paths.history).size : null;
    const write = crypto.randomUUID();
    const split2 = split ? splitNotes(next, write) : null;
    const storedText = graphText(split2 ? split2.stored : next);
    const sha = (bytes: string | Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');
    const step = (name: CommitStep): void => commitSteps.after?.(name);
    try {
      if (renumbered) {
        const shifted = renumbered.keptHistory ? shiftedHistory(paths.history, offset) : null;
        if (renumbered.keptHistory) fs.copyFileSync(paths.history, renumbered.keptHistory);
        const reports = reportsFile(paths.history), keptReports = fs.existsSync(reports) ? `${reports}.before-${next.rev}` : null;
        if (keptReports) fs.copyFileSync(reports, keptReports);
        const intent: RenumberIntent = { format: 'monolith-join-renumber-v1', dataset, from: stored.rev, next: next.rev, offset, kept: renumbered.keptHistory, keptReports };
        atomicWrite(paths.renumber, graphText(intent));
        step('intent');
        if (shifted) fs.renameSync(shifted, paths.history);
        if (keptReports) shiftReportReceipts(paths.history, offset);
        step('history');
      }
      appendAcceptanceHistory(paths.history, leanRecord({ ...record, at: new Date().toISOString(), rev: next.rev, previousRev: current.rev, reserved: true, graphSha256: sha(storedText), previousGraphSha256: previous ? sha(previous) : null,
        ...(renumbered ? { renumbered: { offset, floor: renumbered.floor, from: renumbered.from, to: renumbered.to, sources: renumbered.sources } } : {}),
        changes, presentation, positions, vars, joinOrder, audit: next.audit,
        ...(differ(current.covers, next.covers) ? { covers: { before: current.covers ?? null, after: next.covers ?? null } } : {}),
        ...(differ(current.acceptances, next.acceptances) ? { acceptances: { before: current.acceptances ?? null, after: next.acceptances ?? null } } : {}) }));
      step('receipt');
      if (split2) {
        const settled = previousDoc === null ? new Map<string, string>() : notesAt(previousDoc, base) ?? latestNotes(previousDoc);
        atomicWrite(paths.notes, graphText(nextNotes(dataset, settled, split2.notes, base, write)));
      }
      step('notes');
      atomicWrite(paths.graph, storedText);
      step('graph');
      if (renumbered) {
        fs.rmSync(`${reportsFile(paths.history)}.before-${next.rev}`, { force: true });
        fs.rmSync(paths.renumber, { force: true });
      }
    } catch (error) {
      if (previous) atomicWrite(paths.graph, previous.toString('utf8'));
      else fs.rmSync(paths.graph, { force: true });
      if (previousNotes) atomicWrite(paths.notes, previousNotes.toString('utf8'));
      else fs.rmSync(paths.notes, { force: true });
      const keptReports = `${reportsFile(paths.history)}.before-${next.rev}`;
      if (renumbered && fs.existsSync(keptReports)) fs.renameSync(keptReports, reportsFile(paths.history));
      if (renumbered?.keptHistory && fs.existsSync(renumbered.keptHistory)) fs.renameSync(renumbered.keptHistory, paths.history);
      else if (historySize !== null) fs.truncateSync(paths.history, historySize);
      else fs.rmSync(paths.history, { force: true });
      fs.rmSync(paths.renumber, { force: true });
      throw error;
    }
    return renumbered ? Object.assign(next, { renumbered }) : next;
  });
}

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
    const changes = r.changes as Entry[] | null, positions = r.positions as Entry[] | null, presentation = r.presentation as Entry[] | null, vars = r.vars as Entry[] | null;
    if (!changes || !positions || !presentation || !vars) return null;
    const joins = new Map(at.joins.map(j => [j.id, j]));
    for (const c of changes) { if (c.before === null) joins.delete(String(c.join)); else joins.set(String(c.join), c.before as Graph['joins'][number]); }
    const order = r.joinOrder ?? at.joins.map(j => j.id).filter(id => joins.has(id));
    if (order.length !== joins.size || order.some(id => !joins.has(id))) return null;
    at.joins = order.flatMap(id => { const join = joins.get(id); return join ? [join] : []; });
    for (const p of positions) { if (p.before === null) delete at.positions[String(p.name)]; else at.positions[String(p.name)] = p.before as Graph['positions'][string]; }
    for (const v of vars) { at.vars ??= {}; if (v.before === null) delete at.vars[String(v.name)]; else at.vars[String(v.name)] = v.before as NonNullable<Graph['vars']>[string]; }
    if (r.covers) { if (r.covers.before === null) delete at.covers; else at.covers = r.covers.before as NonNullable<Graph['covers']>; }
    if (r.acceptances) { if (r.acceptances.before === null) delete at.acceptances; else at.acceptances = r.acceptances.before as NonNullable<Graph['acceptances']>; }
    if (at.vars && !Object.keys(at.vars).length) delete at.vars;
    for (const e of presentation) {
      const [kind, id] = String(e.key).split(/\/(.*)/s) as [string, string | undefined];
      const holder = (id === undefined ? at.presentation : ((at.presentation as Record<string, Record<string, unknown>>)[kind] ??= {})) as Record<string, unknown>;
      const field = id ?? kind;
      if (e.before === null) delete holder[field]; else holder[field] = e.before;
    }
    if (at.audit && before < at.audit.since) delete at.audit;
    at.rev = k = before;
  }
  return { graph: at, sha256: sha };
}

export function storedGraphSha(dataset: string, root = BUILDER_ROOT): string | null {
  const file = storePaths(dataset, root).graph;
  return fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
}

export function preserveIntent(before: Graph, after: Graph, replacement: boolean): void {
  if (replacement) return;
  const cameraValue = (graph: Graph, j: Graph['joins'][number] | undefined) => {
    const camera = j && cameraOf(graph, j);
    const link = camera?.orientationLink, source = link ? graph.joins.find(s => s.id === link.join) : undefined;
    return { camera, source: source ? cameraOf(graph, source) : undefined, cover: j?.chapter ? graph.presentation?.chapters?.[j.chapter]?.cover : undefined };
  };
  for (const join of before.joins) {
    const next = after.joins.find(j => j.id === join.id);
    if (cameraOf(before, join)?.protected && JSON.stringify(cameraValue(before, join)) !== JSON.stringify(cameraValue(after, next))) throw new Refused([{ code: 'INTENT_REPLACEMENT_REQUIRED', join: join.id, message: `${join.id}: replacing a protected camera needs replaceIntent: true and the reason of this scoped write` }]);
    const restWhy = (g: Graph, j: typeof join | undefined): string => (j?.rests && isVarRef(j.rests.face) ? g.vars?.[j.rests.face.var]?.why ?? '' : '') || (j?.rests?.reason ?? '');
    const values = (g: Graph, j: typeof join | undefined): Record<string, string> => ({
      reason: j?.intent?.reason ?? '', notes: j?.intent?.notes ?? '', rests: restWhy(g, j),
    });
    const was = values(before, join), now = values(after, next);
    const erased: string[] = Object.entries(was).flatMap(([k, v]) => { const w = v.trim(), n = (now[k] ?? '').trim(); return w && (!n || n.length < w.length / 2) ? [k] : []; });
    const key = (a: { code: string; identity: string }): string => `${a.code}|${a.identity}`;
    if ((join.intent?.acceptances ?? []).some(a => !next?.intent?.acceptances?.some(b => key(a) === key(b)))) erased.push('acceptances');
    if (erased.length) throw new Refused([{ code: 'INTENT_REPLACEMENT_REQUIRED', join: join.id, message: `${join.id}: replacing established ${erased.join(', ')} needs replaceIntent: true and the reason of this scoped write` }]);
  }
  for (const [name, value] of Object.entries(before.vars ?? {})) {
    const now = after.vars?.[name]?.why.trim() ?? '';
    if (value.why.trim() && (!now || now.length < value.why.trim().length / 2)) throw new Refused([{ code: 'INTENT_REPLACEMENT_REQUIRED', message: `vars.${name}: replacing the established why of a shared value needs replaceIntent: true` }]);
  }
  for (const wide of before.acceptances ?? []) {
    const now = after.acceptances?.find(a => a.name === wide.name);
    if (JSON.stringify(now && [now.components, now.reason, now.by, now.on]) !== JSON.stringify([wide.components, wide.reason, wide.by, wide.on])) throw new Refused([{ code: 'INTENT_REPLACEMENT_REQUIRED', message: `acceptances: changing or removing the project-wide acceptance ${wide.name} needs replaceIntent: true and the reason of this scoped write` }]);
  }
}

export function writeOutput(target: string, value: unknown): void {
  atomicWrite(target, graphText(value));
}
