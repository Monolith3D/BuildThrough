import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Json } from './surface.ts';

export const CAP_BYTES = 8192;
const KEPT_MS = 24 * 3600 * 1000;
export interface Problem extends Json { code: string; message: string; path?: string; hint?: string; example?: unknown }
export interface Envelope extends Json { ok: boolean; op: string; engine?: string; root?: string; revision?: number; data?: unknown; problems: Problem[]; truncated?: true; fullPath?: string }
export interface Reply { ok: boolean; text: string }

const stateDir = (): string => {
  const dir = path.join(os.tmpdir(), `bt-${os.userInfo().uid}`, 'replies');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};

export function keepFile(name: string, content: string | Buffer): string {
  const dir = stateDir(), oldest = Date.now() - KEPT_MS;
  for (const entry of fs.readdirSync(dir)) {
    const file = path.join(dir, entry);
    if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? oldest) < oldest) fs.rmSync(file, { force: true });
  }
  const file = path.join(dir, `${crypto.randomBytes(5).toString('hex')}-${name}`);
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

const LINE = 140;
function lines(value: unknown, pad: string): string {
  const flat = JSON.stringify(value) as string | undefined;
  if (flat === undefined || flat.length <= LINE || typeof value !== 'object' || value === null) return flat ?? 'null';
  const inner = `${pad} `, items = Array.isArray(value) ? value.map(item => inner + lines(item, inner)) : Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${lines(item, inner)}`);
  const [open, close] = Array.isArray(value) ? '[]' : '{}';
  return `${open}\n${items.join(',\n')}\n${pad}${close}`;
}
const jsonText = (value: unknown): string => lines(value, '') + '\n';
const bytes = (value: unknown): number => Buffer.byteLength(jsonText(value));

function shortened(value: unknown, items: number, chars: number, depth: number): unknown {
  if (typeof value === 'string') return value.length > chars ? `${value.slice(0, chars)}… (${value.length} characters)` : value;
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    if (depth <= 0 && value.length) return `[${value.length} items]`;
    const kept = value.slice(0, items).map(item => shortened(item, items, chars, depth - 1));
    return value.length > items ? [...kept, `… ${value.length - items} more`] : kept;
  }
  const entries = Object.entries(value);
  if (depth <= 0 && entries.length) return `{${entries.length} fields}`;
  const most = Math.max(items * 2, 6), kept = entries.slice(0, most).map(([key, item]) => [key, shortened(item, items, chars, depth - 1)] as const);
  return Object.fromEntries(entries.length > most ? [...kept, ['…', `${entries.length - most} more`]] : kept);
}

const LEVELS = [[60, 2000, 12], [30, 800, 10], [15, 500, 8], [8, 300, 7], [5, 200, 6], [3, 160, 5], [2, 120, 4], [1, 80, 3], [1, 40, 2]] as const;

export function render(envelope: Envelope, { full = false, out }: { full?: boolean; out?: string | undefined } = {}): Reply {
  const { ok } = envelope;
  if (out !== undefined) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, jsonText(envelope));
  }
  if (full || (out === undefined && bytes(envelope) <= CAP_BYTES)) return { ok, text: jsonText(envelope) };
  const fullPath = out ?? keepFile(`${envelope.op.replace(/[^\w-]/g, '')}.json`, jsonText(envelope));
  if (bytes({ ...envelope, fullPath }) <= CAP_BYTES) return { ok, text: jsonText({ ...envelope, fullPath }) };
  const { data, problems, files, ...rest } = envelope;
  for (const [items, chars, depth] of LEVELS) {
    const small = { ...rest, ...(data === undefined ? {} : { data: shortened(data, items, chars, depth) }), problems: shortened(problems, Math.min(items, 12), Math.max(chars, 160), Math.max(depth, 4)), ...(files === undefined ? {} : { files: shortened(files, items, chars, 3) }), truncated: true, fullPath };
    if (bytes(small) <= CAP_BYTES) return { ok, text: jsonText(small) };
  }
  return { ok, text: jsonText({ ok, op: envelope.op, problems: [], truncated: true, fullPath }) };
}

export const failure = (op: string, code: string, message: string, more: Partial<Problem> = {}): Envelope => ({ ok: false, op, problems: [{ code, message, ...more }] });
