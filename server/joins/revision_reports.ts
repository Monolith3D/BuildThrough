import fs from 'node:fs';
import path from 'node:path';
import { EXAMPLE_LIMIT, exampleOf } from '../check_output.ts';

export const COMPILE_SUMMARY_FORMAT = 'monolith-join-compile-summary-v1';
export const GATE_SUMMARY_FORMAT = 'monolith-join-gate-summary-v1';
export const REPORT_RECEIPT_FORMAT = 'monolith-join-report-receipt-v1';

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => Array.isArray(value) ? value.filter((item): item is Json => item !== null && typeof item === 'object') : [];
const record = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};

function byCode(items: readonly Json[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) { const code = typeof item['code'] === 'string' ? item['code'] : 'unknown'; out[code] = (out[code] ?? 0) + 1; }
  return out;
}

function example(item: Json): Json {
  return Object.fromEntries(Object.entries(exampleOf(item)).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 300) : value]));
}

function examplesByCode(items: readonly Json[], perCode = 3, limit = EXAMPLE_LIMIT): { items: Json[]; more: number } {
  const seen: Record<string, number> = {}, picked: Json[] = [];
  for (const item of items) {
    const code = typeof item['code'] === 'string' ? item['code'] : 'unknown';
    if ((seen[code] = (seen[code] ?? 0) + 1) <= perCode && picked.length < limit) picked.push(example(item));
  }
  return { items: picked, more: items.length - picked.length };
}

const LINT_EXAMPLES = 5;
export function compileSummary(meta: Json): Json {
  const physical = record(meta['physical']);
  const standing = list(meta['standing']), warnings = list(meta['warnings']), findings = list(physical['findings']), accepted = list(physical['accepted']);
  const found = list(meta['findings']), unstanding = found.filter(f => f['kind'] !== 'graph');
  const examples = examplesByCode([...standing, ...unstanding, ...findings.filter(f => !accepted.some(a => a['identity'] === f['identity']))]), warned = examplesByCode(warnings);
  const out: Json = {
    format: COMPILE_SUMMARY_FORMAT, dataset: meta['dataset'], graphRev: meta['graphRev'],
    verdict: !standing.length && !found.length && physical['status'] !== 'incomplete' ? 'pass' : 'fail',
    steps: Array.isArray(meta['steps']) ? meta['steps'].length : meta['steps'], stats: meta['stats'] ?? null,
    ...(Array.isArray(meta['steps']) ? { checks: byCode(meta['steps'].map(step => ({ code: record(step)['check'] }))) } : {}),
    physical: { status: physical['status'] ?? null, findings: findings.length, accepted: accepted.length, ...(accepted.some(a => a['projectWide']) ? { acceptedProjectWide: accepted.filter(a => a['projectWide']).length } : {}), byCode: byCode(findings) },
    standing: { count: standing.length, byCode: byCode(standing) }, ...(Array.isArray(meta['findings']) ? { findings: { count: found.length, byCode: byCode(found) } } : {}), warnings: { count: warnings.length, byCode: byCode(warnings) },
    examples: examples.items, warningExamples: warned.items,
  };
  const lint = list(meta['lint']);
  if (Array.isArray(meta['lint'])) {
    const score = (f: Json): number => typeof f['score'] === 'number' ? f['score'] : 0;
    const worst = [...new Set(lint.map(f => String(f['code'])))].sort().flatMap(code => lint.filter(f => f['code'] === code).sort((a, b) => score(b) - score(a)).slice(0, LINT_EXAMPLES))
      .map(f => ({ code: f['code'], join: f['join'], steps: list(f['steps']).slice(0, 3), sample: f['sample'], message: f['message'], measured: f['measured'], expected: f['expected'], ...(record(f['detail'])['paste'] ? { paste: record(f['detail'])['paste'] } : {}) }));
    out['lint'] = { count: lint.length, byCode: byCode(lint), worst, ...(meta['lintScope'] !== undefined ? { scope: meta['lintScope'] } : {}) };
  }
  if (examples.more) out['moreExamples'] = examples.more;
  if (warned.more) out['moreWarnings'] = warned.more;
  for (const key of ['sequenceSha', 'sequenceFile']) if (meta[key] !== undefined) out[key] = meta[key];
  return out;
}

export function gateSummary(answer: Json): Json {
  const invariants = record(answer['invariants']), copy = record(answer['copy']), gate = record(answer['gate']), compiled = record(answer['compiled']);
  return {
    format: GATE_SUMMARY_FORMAT, rev: answer['rev'], admitted: answer['admitted'], sequenceSha: answer['sequenceSha'] ?? null, steps: answer['steps'] ?? null,
    invariants: { ok: invariants['ok'], violations: invariants['violations'] },
    ...(answer['compiled'] !== undefined ? { compiled: { ok: compiled['ok'], ...(compiled['refused'] !== undefined ? { refused: compiled['refused'] } : { findings: compiled['findings'] }) } } : {}),
    ...(answer['copy'] !== undefined ? { copy: { ok: copy['ok'], offences: copy['offences'], byRule: copy['byRule'] } } : {}),
    ...(answer['gate'] !== undefined ? { gate: { ok: gate['ok'], status: gate['status'], failures: gate['failures'], findings: gate['findings'], byRule: gate['byRule'] } } : {}),
  };
}

export function reportsFile(history: string): string {
  return history.replace(/\.history\.jsonl$/, '.reports.jsonl');
}

interface ReportReceipt { format: string; kind: 'compile' | 'gate'; rev: number; graphSha256: string | null; at: string; summary: Json }

function receipts(file: string): ReportReceipt[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      const value = JSON.parse(line) as ReportReceipt;
      return value && value.format === REPORT_RECEIPT_FORMAT && typeof value.rev === 'number' ? [value] : [];
    } catch { return []; }
  });
}

export function reportReceipt(history: string, kind: 'compile' | 'gate', rev: number, graphSha256: string | null): Json | null {
  return receipts(reportsFile(history)).filter(r => r.kind === kind && r.rev === rev && r.graphSha256 === graphSha256).at(-1)?.summary ?? null;
}

export function appendReportReceipt(history: string, kind: 'compile' | 'gate', rev: number, graphSha256: string | null, summary: Json): boolean {
  const file = reportsFile(history);
  if (JSON.stringify(reportReceipt(history, kind, rev, graphSha256)) === JSON.stringify(summary)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const torn = fs.existsSync(file) && fs.statSync(file).size > 0 && !fs.readFileSync(file).subarray(-1).equals(Buffer.from('\n'));
  const line: ReportReceipt = { format: REPORT_RECEIPT_FORMAT, kind, rev, graphSha256, at: new Date().toISOString(), summary };
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, (torn ? '\n' : '') + JSON.stringify(line) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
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
  const temp = `${file}.${process.pid}.${Date.now()}.renumber.tmp`;
  const fd = fs.openSync(temp, 'w');
  try { fs.writeSync(fd, fs.readFileSync(file, 'utf8').split('\n').map(line => line ? shift(line) : line).join('\n')); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
}
