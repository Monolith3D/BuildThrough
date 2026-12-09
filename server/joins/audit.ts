import fs from 'node:fs';

export interface Receipt {
  rev: number
  reason: string
  graphSha256: string | null
  previousGraphSha256: string | null
  changes: unknown[] | null
  presentation: unknown[] | null
  positions: unknown[] | null
  vars: unknown[] | null
  joinOrder: string[] | null
  covers: { before: unknown; after: unknown } | null
  acceptances: { before: unknown; after: unknown } | null
  previousRev: number | null
  draft: { findings: string[]; invariants: string[]; problems: string[] } | null
  start: number
  end: number
}
export interface ReceiptLine { receipt: Receipt | null; start: number; end: number; malformed: boolean }

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null;
const strings = (value: unknown): string[] | null => Array.isArray(value) && value.every((x): x is string => typeof x === 'string') ? value : null;

export function readReceipts(file: string): ReceiptLine[] {
  if (!fs.existsSync(file)) return [];
  const out: ReceiptLine[] = [];
  const fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(64 * 1024);
  let pending: Buffer[] = [], offset = 0, lineStart = 0;
  const finish = (end: number): void => {
    const text = Buffer.concat(pending).toString('utf8');
    pending = [];
    let value: unknown = null, malformed = false;
    try { value = JSON.parse(text); } catch { malformed = true; }
    const receipt = record(value) && typeof value['rev'] === 'number' ? {
      rev: value['rev'], reason: typeof value['reason'] === 'string' ? value['reason'] : '',
      graphSha256: typeof value['graphSha256'] === 'string' ? value['graphSha256'] : null,
      previousGraphSha256: typeof value['previousGraphSha256'] === 'string' ? value['previousGraphSha256'] : null,
      changes: list(value['changes']), presentation: list(value['presentation']), positions: list(value['positions']),
      vars: list(value['vars']), joinOrder: strings(value['joinOrder']),
      covers: record(value['covers']) && 'before' in value['covers'] ? { before: value['covers']['before'], after: value['covers']['after'] } : null,
      acceptances: record(value['acceptances']) && 'before' in value['acceptances'] ? { before: value['acceptances']['before'], after: value['acceptances']['after'] } : null,
      previousRev: typeof value['previousRev'] === 'number' ? value['previousRev'] : null,
      draft: record(value['draft']) ? { findings: strings(value['draft']['findings']) ?? [], invariants: strings(value['draft']['invariants']) ?? [], problems: strings(value['draft']['problems']) ?? [] } : null,
      start: lineStart, end,
    } : null;
    out.push({ receipt, start: lineStart, end, malformed: malformed || !receipt });
    lineStart = end;
  };
  try {
    let size: number;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      const chunk = Buffer.from(buffer.subarray(0, size));
      let from = 0;
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] !== 10) continue;
        pending.push(chunk.subarray(from, i));
        finish(offset + i + 1);
        from = i + 1;
      }
      if (from < chunk.length) pending.push(chunk.subarray(from));
      offset += size;
    }
    if (pending.length && Buffer.concat(pending).length) finish(offset);
  } finally { fs.closeSync(fd); }
  return out;
}

function lastLine(fd: number, end: number): { start: number; text: string } | null {
  if (end <= 0) return null;
  const chunk = Buffer.alloc(16 * 1024), parts: Buffer[] = [];
  let at = end, stop = end;
  const tail = Buffer.alloc(1);
  fs.readSync(fd, tail, 0, 1, end - 1);
  if (tail[0] === 10) stop = at = end - 1;
  while (at > 0) {
    const size = Math.min(chunk.length, at);
    fs.readSync(fd, chunk, 0, size, at - size);
    const piece = Buffer.from(chunk.subarray(0, size));
    const nl = piece.lastIndexOf(10);
    if (nl >= 0) { parts.unshift(piece.subarray(nl + 1)); return { start: at - size + nl + 1, text: Buffer.concat(parts).toString('utf8') }; }
    parts.unshift(piece);
    at -= size;
  }
  return stop > 0 ? { start: 0, text: Buffer.concat(parts).toString('utf8') } : null;
}

export function receiptRecordAt(file: string, rev: number): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  const fd = fs.openSync(file, 'r');
  try {
    let end = fs.fstatSync(fd).size;
    for (;;) {
      const line = lastLine(fd, end);
      if (!line) return null;
      end = line.start;
      let value: unknown;
      try { value = JSON.parse(line.text); } catch { continue; }
      if (!record(value) || typeof value['rev'] !== 'number') continue;
      if (value['rev'] === rev) return value;
      if (value['rev'] < rev) return null;
    }
  } finally { fs.closeSync(fd); }
}

export function abandonedTail(file: string, storedRev: number): number | null {
  if (!fs.existsSync(file)) return null;
  const fd = fs.openSync(file, 'r');
  try {
    let end = fs.fstatSync(fd).size, at: number | null = null;
    for (;;) {
      const line = lastLine(fd, end);
      if (!line) return at;
      let rev: unknown;
      try { rev = (JSON.parse(line.text) as { rev?: unknown }).rev; } catch { return at; }
      if (typeof rev !== 'number' || rev <= storedRev) return at;
      at = end = line.start;
    }
  } finally { fs.closeSync(fd); }
}
