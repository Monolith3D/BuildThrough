import crypto from 'node:crypto';
import fs from 'node:fs';
import type { PhysicalIssue } from './geometry.ts';

type History = { stamp: string; hash: crypto.Hash; witnesses: Map<string, PhysicalIssue>; terminated: boolean };
const histories = new Map<string, History>();
const recordOf = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
const witnessKey = (e: PhysicalIssue): string => JSON.stringify([e.identity, e.proofIdentity, e.motionKeys]);

function witness(value: unknown): value is PhysicalIssue {
  return recordOf(value) && (value['code'] === 'SWEEP_COLLISION' || value['code'] === 'FLOATING_PART')
    && [...value['code'] === 'SWEEP_COLLISION' ? ['operationIdentity'] : [], 'identity', 'join', 'sample', 'proofIdentity', 'message'].every(key => typeof value[key] === 'string')
    && strings(value['motionKeys']) && strings(value['parts']);
}

function accepted(record: unknown): unknown[] {
  if (!recordOf(record) || !recordOf(record['physical'])) return [];
  const rows = record['physical']['accepted'];
  return Array.isArray(rows) ? rows : [];
}

function collect(state: History, record: unknown): void {
  for (const row of accepted(record)) {
    if (recordOf(row) && witness(row['acceptanceEvidence'])) {
      const e = row['acceptanceEvidence'];
      state.witnesses.set(witnessKey(e), e);
    }
  }
}

function stamp(file: string): string {
  const s = fs.statSync(file);
  return `${s.dev}|${s.ino}|${s.size}|${s.mtimeMs}|${s.ctimeMs}`;
}

function remember(file: string, state: History): History {
  histories.delete(file);
  histories.set(file, state);
  if (histories.size > 16) {
    const oldest = histories.keys().next();
    if (!oldest.done) histories.delete(oldest.value);
  }
  return state;
}

function read(file: string): History | null {
  try {
    const before = stamp(file), cached = histories.get(file);
    if (cached?.stamp === before) return remember(file, cached);
    const state: History = { stamp: before, hash: crypto.createHash('sha256'), witnesses: new Map(), terminated: true };
    const fd = fs.openSync(file, 'r'), buffer = Buffer.alloc(64 * 1024);
    let pending: Buffer[] = [];
    const line = () => {
      try { collect(state, JSON.parse(Buffer.concat(pending).toString('utf8')) as unknown); }
      catch { /* Malformed and old history records carry no compatibility authority. */ }
      pending = [];
    };
    try {
      let size: number;
      while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        const chunk = Buffer.from(buffer.subarray(0, size));
        state.hash.update(chunk);
        let start = 0;
        for (let i = 0; i < chunk.length; i++) {
          if (chunk[i] !== 10) continue;
          pending.push(chunk.subarray(start, i));
          line();
          start = i + 1;
        }
        if (start < chunk.length) pending.push(chunk.subarray(start));
        state.terminated = chunk[size - 1] === 10;
      }
    } finally { fs.closeSync(fd); }
    if (stamp(file) !== before) throw new Error('history changed while reading');
    return remember(file, state);
  } catch {
    histories.delete(file);
    return null;
  }
}

export function acceptanceWitnesses(file: string): PhysicalIssue[] {
  return [...(read(file)?.witnesses.values() ?? [])];
}

export function acceptanceHistoryDigest(file: string): string {
  return read(file)?.hash.copy().digest('hex') ?? 'missing';
}

export function appendAcceptanceHistory(file: string, record: Record<string, unknown>): void {
  const previous = read(file);
  const seen = new Map(previous?.witnesses);
  const rows = accepted(record).map(row => {
    if (!recordOf(row) || !witness(row['acceptanceEvidence'])) return row;
    const e = row['acceptanceEvidence'], key = witnessKey(e);
    const duplicate = JSON.stringify(seen.get(key)) === JSON.stringify(e);
    seen.set(key, e);
    if (!duplicate) return row;
    const copy = { ...row };
    delete copy['acceptanceEvidence'];
    return copy;
  });
  const physical = record['physical'];
  const next = recordOf(physical) && Array.isArray(physical['accepted'])
    ? { ...record, physical: { ...physical, accepted: rows } } : record;
  const serialized = JSON.stringify(next);
  const bytes = Buffer.from((previous && !previous.terminated ? '!\n' : '') + serialized + '\n');
  try {
    const fd = fs.openSync(file, 'a');
    try { fs.writeSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (previous) {
      previous.hash.update(bytes);
      collect(previous, JSON.parse(serialized) as unknown);
      previous.stamp = stamp(file);
      previous.terminated = true;
      remember(file, previous);
    } else histories.delete(file);
  } catch (error) {
    histories.delete(file);
    throw error;
  }
}
