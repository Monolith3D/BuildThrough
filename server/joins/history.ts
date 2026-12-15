import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXAMPLE_LIMIT, exampleOf } from '../check_output.ts';
import type { PhysicalIssue } from './geometry.ts';
import { atomicWriteFile, countByCode as byCode, forEachLineSync, isRecord } from './util.ts';

type Json = Record<string, unknown>;
const objList = (value: unknown): Json[] => Array.isArray(value) ? value.filter((item): item is Json => item !== null && typeof item === 'object') : [];
const recordOf = (value: unknown): Json => isRecord(value) ? value : {};
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');

export const COMPILE_SUMMARY_FORMAT = 'monolith-join-compile-summary-v1';
export const GATE_SUMMARY_FORMAT = 'monolith-join-gate-summary-v1';
export const REPORT_RECEIPT_FORMAT = 'monolith-join-report-receipt-v1';

const example = (item: Json): Json => Object.fromEntries(Object.entries(exampleOf(item)).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 300) : value]));

function examplesByCode(items: readonly Json[], perCode = 3, limit = EXAMPLE_LIMIT): { items: Json[]; more: number } {
  const seen: Record<string, number> = {}, picked: Json[] = [];
  for (const item of items) {
    const code = typeof item['code'] === 'string' ? item['code'] : 'unknown';
    if ((seen[code] = (seen[code] ?? 0) + 1) <= perCode && picked.length < limit) picked.push(example(item));
  }
  return { items: picked, more: items.length - picked.length };
}

const LINT_EXAMPLES = 5;
const SCOPE_KEYS = ['mode', 'reason', 'impactedJoins', 'totalJoins', 'impactedBuilds', 'totalBuilds'];
const scopeOf = (value: unknown): Json | null => isRecord(value) && typeof value['mode'] === 'string' ? Object.fromEntries(SCOPE_KEYS.filter(k => value[k] !== undefined).map(k => [k, value[k]])) : null;
export function compileSummary(meta: Json): Json {
  const physical = recordOf(meta['physical']);
  const standing = objList(meta['standing']);
  const warnings = objList(meta['warnings']);
  const findings = objList(physical['findings']);
  const accepted = objList(physical['accepted']);
  const found = objList(meta['findings']);
  const examples = examplesByCode([...standing, ...found.filter(f => f['kind'] !== 'graph'), ...findings.filter(f => !accepted.some(a => a['identity'] === f['identity']))]);
  const warned = examplesByCode(warnings);
  const scope = scopeOf(meta['scope']);
  const clean = !standing.length && !found.length && physical['status'] !== 'incomplete';
  const out: Json = {
    format: COMPILE_SUMMARY_FORMAT, dataset: meta['dataset'], graphRev: meta['graphRev'], ...(scope ? { scope } : {}),
    verdict: !clean ? 'fail' : physical['status'] === 'scoped' ? 'scoped' : 'pass',
    steps: Array.isArray(meta['steps']) ? meta['steps'].length : meta['steps'], stats: meta['stats'] ?? null,
    ...(Array.isArray(meta['steps']) ? { checks: byCode(meta['steps'].map(step => ({ code: recordOf(step)['check'] }))) } : {}),
    physical: { status: physical['status'] ?? null, findings: findings.length, accepted: accepted.length, ...(accepted.some(a => a['projectWide']) ? { acceptedProjectWide: accepted.filter(a => a['projectWide']).length } : {}), byCode: byCode(findings) },
    standing: { count: standing.length, byCode: byCode(standing) }, ...(Array.isArray(meta['findings']) ? { findings: { count: found.length, byCode: byCode(found) } } : {}), warnings: { count: warnings.length, byCode: byCode(warnings) },
    examples: examples.items, warningExamples: warned.items,
  };
  const lint = objList(meta['lint']);
  if (Array.isArray(meta['lint'])) {
    const score = (f: Json): number => typeof f['score'] === 'number' ? f['score'] : 0;
    const worst = [...new Set(lint.map(f => String(f['code'])))].sort().flatMap(code => lint.filter(f => f['code'] === code).sort((a, b) => score(b) - score(a)).slice(0, LINT_EXAMPLES))
      .map(f => ({ code: f['code'], join: f['join'], steps: objList(f['steps']).slice(0, 3), sample: f['sample'], message: f['message'], measured: f['measured'], expected: f['expected'], ...(recordOf(f['detail'])['paste'] ? { paste: recordOf(f['detail'])['paste'] } : {}) }));
    out['lint'] = { count: lint.length, byCode: byCode(lint), worst, ...(meta['lintScope'] !== undefined ? { scope: meta['lintScope'] } : {}) };
  }
  if (examples.more) out['moreExamples'] = examples.more;
  if (warned.more) out['moreWarnings'] = warned.more;
  for (const key of ['sequenceSha', 'sequenceFile']) if (meta[key] !== undefined) out[key] = meta[key];
  return out;
}

export function gateSummary(answer: Json): Json {
  const invariants = recordOf(answer['invariants']);
  const copy = recordOf(answer['copy']);
  const gate = recordOf(answer['gate']);
  const compiled = recordOf(answer['compiled']);
  const scope = scopeOf(answer['scope']);
  return {
    format: GATE_SUMMARY_FORMAT, rev: answer['rev'], ...(scope ? { scope } : {}), admitted: answer['admitted'], sequenceSha: answer['sequenceSha'] ?? null, ...(answer['scopedSequenceSha'] ? { scopedSequenceSha: answer['scopedSequenceSha'] } : {}), steps: answer['steps'] ?? null,
    invariants: { ok: invariants['ok'], violations: invariants['violations'] },
    ...(answer['compiled'] !== undefined ? { compiled: { ok: compiled['ok'], ...(compiled['refused'] !== undefined ? { refused: compiled['refused'] } : { findings: compiled['findings'] }) } } : {}),
    ...(answer['copy'] !== undefined ? { copy: { ok: copy['ok'], offences: copy['offences'], byRule: copy['byRule'] } } : {}),
    ...(answer['gate'] !== undefined ? { gate: { ok: gate['ok'], status: gate['status'], failures: gate['failures'], findings: gate['findings'], byRule: gate['byRule'] } } : {}),
  };
}

export const reportsFile = (history: string): string => history.replace(/\.history\.jsonl$/, '.reports.jsonl');
interface ReportReceipt {
  format: string;
  kind: 'compile' | 'gate';
  rev: number;
  graphSha256: string | null;
  at: string;
  summary: Json
}

function receiptsOf(file: string): ReportReceipt[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      const v = JSON.parse(line) as ReportReceipt;
      return v && v.format === REPORT_RECEIPT_FORMAT && typeof v.rev === 'number' ? [v] : [];
    } catch {
      return [];
    }
  });
}

export const reportReceipt = (history: string, kind: 'compile' | 'gate', rev: number, graphSha256: string | null): Json | null =>
  receiptsOf(reportsFile(history)).filter(r => r.kind === kind && r.rev === rev && r.graphSha256 === graphSha256).at(-1)?.summary ?? null;

export const fullReportReceipt = (history: string, kind: 'compile' | 'gate', rev: number, graphSha256: string | null): Json | null =>
  ((summary: Json | null) => summary && isRecord(summary['scope']) && summary['scope']['mode'] === 'full' ? summary : null)(reportReceipt(history, kind, rev, graphSha256));

export function appendReportReceipt(history: string, kind: 'compile' | 'gate', rev: number, graphSha256: string | null, summary: Json): boolean {
  const file = reportsFile(history);
  if (JSON.stringify(reportReceipt(history, kind, rev, graphSha256)) === JSON.stringify(summary)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const torn = fs.existsSync(file) && fs.statSync(file).size > 0 && !fs.readFileSync(file).subarray(-1).equals(Buffer.from('\n'));
  const line: ReportReceipt = { format: REPORT_RECEIPT_FORMAT, kind, rev, graphSha256, at: new Date().toISOString(), summary };
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, (torn ? '\n' : '') + JSON.stringify(line) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

export function shiftReportReceipts(history: string, offset: number): void {
  const file = reportsFile(history);
  if (!fs.existsSync(file)) return;
  const shift = (line: string): string => {
    let value: ReportReceipt;
    try { value = JSON.parse(line) as ReportReceipt; } catch { return line; }
    if (!value || value.format !== REPORT_RECEIPT_FORMAT || typeof value.rev !== 'number') return line;
    const summary = { ...value.summary };
    for (const key of ['rev', 'graphRev']) if (typeof summary[key] === 'number') summary[key] = summary[key] + offset;
    return JSON.stringify({ ...value, rev: value.rev + offset, summary });
  };
  atomicWriteFile(file, fs.readFileSync(file, 'utf8').split('\n').map(line => line ? shift(line) : line).join('\n'), { sync: true });
}

type History = { stamp: string; hash: crypto.Hash; witnesses: Map<string, PhysicalIssue>; terminated: boolean };
const histories = new Map<string, History>();
const witnessKey = (e: PhysicalIssue): string => JSON.stringify([e.identity, e.proofIdentity, e.motionKeys]);
const isWitness = (value: unknown): value is PhysicalIssue =>
  isRecord(value) && (value['code'] === 'SWEEP_COLLISION' || value['code'] === 'FLOATING_PART')
  && [...(value['code'] === 'SWEEP_COLLISION' ? ['operationIdentity'] : []), 'identity', 'join', 'sample', 'proofIdentity', 'message'].every(k => typeof value[k] === 'string')
  && isStrings(value['motionKeys']) && isStrings(value['parts']);
const acceptedRows = (record: unknown): unknown[] => isRecord(record) && isRecord(record['physical']) && Array.isArray(record['physical']['accepted']) ? record['physical']['accepted'] : [];
const collectWitnesses = (state: History, record: unknown): void => {
  for (const row of acceptedRows(record)) if (isRecord(row) && isWitness(row['acceptanceEvidence'])) state.witnesses.set(witnessKey(row['acceptanceEvidence']), row['acceptanceEvidence']);
};
const fileStatStamp = (file: string): string => {
  const s = fs.statSync(file);
  return `${s.dev}|${s.ino}|${s.size}|${s.mtimeMs}|${s.ctimeMs}`;
};
function rememberHistory(file: string, state: History): History {
  histories.delete(file);
  histories.set(file, state);
  if (histories.size > 16) {
    const oldest = histories.keys().next();
    if (!oldest.done) histories.delete(oldest.value);
  }
  return state;
}
function readHistory(file: string): History | null {
  try {
    const before = fileStatStamp(file), cached = histories.get(file);
    if (cached?.stamp === before) return rememberHistory(file, cached);
    const state: History = { stamp: before, hash: crypto.createHash('sha256'), witnesses: new Map(), terminated: true };
    state.terminated = forEachLineSync(file, (buf, info) => {
      if (!info.terminated) return;
      try { collectWitnesses(state, JSON.parse(buf.toString('utf8')) as unknown); } catch {}
    }, { onChunk: chunk => { state.hash.update(chunk); } }).terminated;
    if (fileStatStamp(file) !== before) throw new Error('history changed while reading');
    return rememberHistory(file, state);
  } catch {
    histories.delete(file);
    return null;
  }
}

export const acceptanceWitnesses = (file: string): PhysicalIssue[] => [...(readHistory(file)?.witnesses.values() ?? [])];
export const acceptanceHistoryDigest = (file: string): string => readHistory(file)?.hash.copy().digest('hex') ?? 'missing';

export function appendAcceptanceHistory(file: string, record: Record<string, unknown>): void {
  const previous = readHistory(file), seen = new Map(previous?.witnesses);
  const rows = acceptedRows(record).map(row => {
    if (!isRecord(row) || !isWitness(row['acceptanceEvidence'])) return row;
    const e = row['acceptanceEvidence'];
    const key = witnessKey(e);
    const dup = JSON.stringify(seen.get(key)) === JSON.stringify(e);
    seen.set(key, e);
    if (!dup) return row;
    const { acceptanceEvidence: _, ...copy } = row;
    return copy;
  });
  const physical = record['physical'];
  const next = isRecord(physical) && Array.isArray(physical['accepted']) ? { ...record, physical: { ...physical, accepted: rows } } : record;
  const serialized = JSON.stringify(next);
  const bytes = Buffer.from((previous && !previous.terminated ? '!\n' : '') + serialized + '\n');
  try {
    const fd = fs.openSync(file, 'a');
    try {
      fs.writeSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (previous) {
      previous.hash.update(bytes);
      collectWitnesses(previous, JSON.parse(serialized) as unknown);
      previous.stamp = fileStatStamp(file);
      previous.terminated = true;
      rememberHistory(file, previous);
    } else histories.delete(file);
  } catch (error) {
    histories.delete(file);
    throw error;
  }
}

export interface Receipt {
  rev: number;
  reason: string;
  graphSha256: string | null;
  previousGraphSha256: string | null
  changes: unknown[] | null;
  presentation: unknown[] | null;
  positions: unknown[] | null;
  vars: unknown[] | null;
  joinOrder: string[] | null
  covers: { before: unknown; after: unknown } | null;
  acceptances: { before: unknown; after: unknown } | null
  previousRev: number | null;
  draft: { findings: string[]; invariants: string[]; problems: string[] } | null;
  start: number;
  end: number
}
export interface ReceiptLine {
  receipt: Receipt | null;
  start: number;
  end: number;
  malformed: boolean
}

const arrOrNull = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null;
const stringsOrNull = (value: unknown): string[] | null => isStrings(value) ? value : null;
const beforeAfter = (value: unknown): { before: unknown; after: unknown } | null => isRecord(value) && 'before' in value ? { before: value['before'], after: value['after'] } : null;

export function readReceipts(file: string): ReceiptLine[] {
  if (!fs.existsSync(file)) return [];
  const out: ReceiptLine[] = [];
  forEachLineSync(file, (buf, { start, end }) => {
    let value: unknown = null, malformed = false;
    try { value = JSON.parse(buf.toString('utf8')); } catch { malformed = true; }
    const receipt: Receipt | null = isRecord(value) && typeof value['rev'] === 'number' ? {
      rev: value['rev'], reason: typeof value['reason'] === 'string' ? value['reason'] : '',
      graphSha256: typeof value['graphSha256'] === 'string' ? value['graphSha256'] : null,
      previousGraphSha256: typeof value['previousGraphSha256'] === 'string' ? value['previousGraphSha256'] : null,
      changes: arrOrNull(value['changes']), presentation: arrOrNull(value['presentation']), positions: arrOrNull(value['positions']),
      vars: arrOrNull(value['vars']), joinOrder: stringsOrNull(value['joinOrder']),
      covers: beforeAfter(value['covers']), acceptances: beforeAfter(value['acceptances']),
      previousRev: typeof value['previousRev'] === 'number' ? value['previousRev'] : null,
      draft: isRecord(value['draft']) ? { findings: stringsOrNull(value['draft']['findings']) ?? [], invariants: stringsOrNull(value['draft']['invariants']) ?? [], problems: stringsOrNull(value['draft']['problems']) ?? [] } : null,
      start, end,
    } : null;
    out.push({ receipt, start, end, malformed: malformed || !receipt });
  });
  return out;
}

function lastLine(fd: number, end: number): { start: number; text: string } | null {
  if (end <= 0) return null;
  const chunk = Buffer.alloc(16 * 1024);
  const parts: Buffer[] = [];
  const tail = Buffer.alloc(1);
  let at = end, stop = end;
  fs.readSync(fd, tail, 0, 1, end - 1);
  if (tail[0] === 10) stop = at = end - 1;
  while (at > 0) {
    const size = Math.min(chunk.length, at);
    fs.readSync(fd, chunk, 0, size, at - size);
    const piece = Buffer.from(chunk.subarray(0, size)), nl = piece.lastIndexOf(10);
    if (nl >= 0) {
      parts.unshift(piece.subarray(nl + 1));
      return { start: at - size + nl + 1, text: Buffer.concat(parts).toString('utf8') };
    }
    parts.unshift(piece);
    at -= size;
  }
  return stop > 0 ? { start: 0, text: Buffer.concat(parts).toString('utf8') } : null;
}

function walkTail<T>(file: string, step: (line: { start: number; text: string }) => { done: true; value: T } | { done: false }, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  const fd = fs.openSync(file, 'r');
  try {
    let end = fs.fstatSync(fd).size;
    for (; ;) {
      const line = lastLine(fd, end);
      if (!line) return fallback;
      end = line.start;
      const r = step(line);
      if (r.done) return r.value;
    }
  } finally { fs.closeSync(fd); }
}

export function receiptRecordAt(file: string, rev: number): Record<string, unknown> | null {
  return walkTail<Record<string, unknown> | null>(file, line => {
    let value: unknown;
    try { value = JSON.parse(line.text); } catch { return { done: false }; }
    if (!isRecord(value) || typeof value['rev'] !== 'number') return { done: false };
    if (value['rev'] === rev) return { done: true, value };
    return value['rev'] < rev ? { done: true, value: null } : { done: false };
  }, null);
}

export function abandonedTail(file: string, storedRev: number): number | null {
  let at: number | null = null;
  return walkTail<number | null>(file, line => {
    let rev: unknown;
    try { rev = (JSON.parse(line.text) as { rev?: unknown }).rev; } catch { return { done: true, value: at }; }
    if (typeof rev !== 'number' || rev <= storedRev) return { done: true, value: at };
    at = line.start;
    return { done: false };
  }, null);
}
