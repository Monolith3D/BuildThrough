import fs from 'node:fs';

export const LEAN_HISTORY_FORMAT = 'monolith-join-history-lean-v1';
export const DERIVED_FINDING_LISTS = ['standing', 'introduced', 'current'] as const;

export interface FindingTally { count: number; byCode: Record<string, number> }

const recordOf = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function tally(list: unknown[]): FindingTally {
  const byCode: Record<string, number> = {};
  for (const item of list) {
    const code = recordOf(item) && typeof item['code'] === 'string' ? item['code'] : 'unknown';
    byCode[code] = (byCode[code] ?? 0) + 1;
  }
  return { count: list.length, byCode };
}

export function leanRecord<T extends Record<string, unknown>>(record: T): T {
  const physical = record['physical'];
  if (!recordOf(physical) || !DERIVED_FINDING_LISTS.some(key => Array.isArray(physical[key]))) return record;
  const lean: Record<string, unknown> = { ...physical };
  for (const key of DERIVED_FINDING_LISTS) {
    const list = physical[key];
    if (Array.isArray(list)) lean[key] = tally(list);
  }
  return { ...record, physical: lean };
}

export function historyIdentity(file: string): string {
  const s = fs.statSync(file);
  return `${s.dev}|${s.ino}`;
}

export interface LeanMarker { format: typeof LEAN_HISTORY_FORMAT; identity: string }

export function readLeanMarker(file: string): LeanMarker | null {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return recordOf(value) && value['format'] === LEAN_HISTORY_FORMAT && typeof value['identity'] === 'string' ? value as unknown as LeanMarker : null;
  } catch { return null; }
}

export function writeLeanCopy(input: string, output: string): boolean {
  const out = fs.openSync(output, 'w');
  let changed = false;
  try {
    const source = fs.openSync(input, 'r'), buffer = Buffer.alloc(1 << 20);
    let pending: Buffer[] = [];
    const emit = (line: Buffer, terminated: boolean): void => {
      let text: Buffer = line;
      if (DERIVED_FINDING_LISTS.some(key => line.includes(`"${key}":[`))) {
        try {
          const value = JSON.parse(line.toString('utf8')) as unknown;
          if (recordOf(value)) {
            const lean = leanRecord(value);
            if (lean !== value) { text = Buffer.from(JSON.stringify(lean), 'utf8'); changed = true; }
          }
        } catch { /* not a receipt: kept as it is */ }
      }
      fs.writeSync(out, text);
      if (terminated) fs.writeSync(out, '\n');
    };
    try {
      let size: number;
      while ((size = fs.readSync(source, buffer, 0, buffer.length, null)) > 0) {
        const chunk = Buffer.from(buffer.subarray(0, size));
        let from = 0;
        for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, from)) {
          pending.push(chunk.subarray(from, i));
          emit(Buffer.concat(pending), true);
          pending = [];
          from = i + 1;
        }
        if (from < chunk.length) pending.push(chunk.subarray(from));
      }
      if (pending.length) emit(Buffer.concat(pending), false);
    } finally { fs.closeSync(source); }
    fs.fsyncSync(out);
  } finally { fs.closeSync(out); }
  return changed;
}
