import { descriptorFields } from '../../core/smart-descriptor.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { narrationDuplicateTarget, narrationPatternId, sceneTarget } from '../../core/narration-identity.js';
import { sourceFile } from '../project_files.ts';
import type { Project, Sample } from './project.ts';
import { registryRow, rowFolder } from './project.ts';
import type { Arrival } from './resolve.ts';
import type { Vec3 } from './vec.ts';

export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const into = <K, V>(map: Map<K, V>, key: K, make: () => NoInfer<V>): V => {
  let v = map.get(key);
  if (v === undefined) map.set(key, v = make());
  return v;
};
export const memoWeak = <K extends object, V>(map: WeakMap<K, V>, key: K, make: () => NoInfer<V>): V => {
  if (map.has(key)) return map.get(key) as V;
  const v = make();
  map.set(key, v);
  return v;
};
export const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  into(map, key, () => []).push(value);
};
export const addTo = <K, V>(map: Map<K, Set<V>>, key: K, value: V): void => {
  into(map, key, () => new Set()).add(value);
};
export const sha256 = (data: string | Buffer | Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');
export const errMsg = (error: unknown): string => error instanceof Error ? error.message : String(error);
export const occName = (project: Pick<Project, 'occ'>, id: string): string => project.occ.get(id)?.name ?? id;
export const head = <T>(all: readonly T[], limit: number): { count: number; items: T[]; truncated?: true } => ({ count: all.length, items: all.slice(0, limit), ...(all.length > limit ? { truncated: true as const } : {}) });

export function atomicWriteFile(target: string, text: string, opts?: { encoding?: BufferEncoding; sync?: boolean }): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  if (opts?.sync) {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, text);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, target);
        return;
      } catch (error) {
        if (attempt >= 20) {
          fs.rmSync(tmp, { force: true });
          throw error;
        }
        const until = Date.now() + 25;
        while (Date.now() < until) continue;
      }
    }
  }
  fs.writeFileSync(tmp, text, opts?.encoding ?? 'utf8');
  fs.renameSync(tmp, target);
}

export function forEachLineSync(file: string, onLine: (line: Buffer, info: { start: number; end: number; terminated: boolean }) => void, opts?: { chunkSize?: number; onChunk?: (chunk: Buffer) => void }): { terminated: boolean } {
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(opts?.chunkSize ?? 64 * 1024);
  let pending: Buffer[] = [];
  let offset = 0;
  let lineStart = 0;
  let terminated = true;
  try {
    for (let size: number; (size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      const chunk = Buffer.from(buffer.subarray(0, size));
      opts?.onChunk?.(chunk);
      let from = 0;
      for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, from)) {
        pending.push(chunk.subarray(from, i));
        const end = offset + i + 1;
        onLine(Buffer.concat(pending), { start: lineStart, end, terminated: true });
        pending = [];
        lineStart = end;
        from = i + 1;
      }
      if (from < chunk.length) pending.push(chunk.subarray(from));
      offset += size;
      terminated = chunk[size - 1] === 10;
    }
    if (pending.length) onLine(Buffer.concat(pending), { start: lineStart, end: offset, terminated: false });
  } finally { fs.closeSync(fd); }
  return { terminated };
}

export function countByCode(items: readonly unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const code = isRecord(item) && typeof item['code'] === 'string' ? item['code'] : 'unknown';
    out[code] = (out[code] ?? 0) + 1;
  }
  return out;
}

const SEP = '~';
export const standInId = (realId: string, toolJoin: string): string => `${realId}${SEP}${toolJoin}`;
export const isStandIn = (id: string): boolean => id.includes(SEP);
export const realOf = (id: string): string => {
  const at = id.indexOf(SEP);
  return at < 0 ? id : id.slice(0, at);
};
export const toolOf = (id: string): string | null => {
  const at = id.indexOf(SEP);
  return at < 0 ? null : id.slice(at + 1);
};
export const standInPatternId = (id: string): string => narrationPatternId({ kind: 'tool', source: realOf(id), join: toolOf(id) ?? '' });
export const occurrenceTarget = (id: string): string => isStandIn(id) ? narrationDuplicateTarget(standInPatternId(id)) : sceneTarget('occ', id);

export type FastenerState = 'held' | 'backed-out' | 'driven';
export interface Fastener {
  state?: FastenerState;
  off?: Vec3;
  leftBehind?: true;
  threads?: string[];
  home?: { off: Vec3; until: number };
  declared?: { mate: string; axis: Vec3 };
  short?: Vec3
}
export const fastenerTransition = (a: Pick<Arrival, 'kind' | 'held' | 'screw' | 'short' | 'unit'>): FastenerState | undefined =>
  a.kind === 'unscrew' ? 'backed-out' : a.kind === 'retighten' ? 'driven' : a.held ? 'held' : a.screw && a.kind !== 'unit' && (!a.short || a.unit) ? 'driven' : undefined;
export const looseFastener = (state: FastenerState | undefined): boolean => state === 'held' || state === 'backed-out';
export function threadPartners(project: Project, fastener: string): string[] {
  const partners = new Set<string>();
  for (const c of project.connectionsOf.get(fastener) ?? []) {
    if (c.members.some(m => m.occId === fastener && m.role === 'fastener')) for (const m of c.members) if (m.role === 'threaded-into') partners.add(m.occId);
    if (project.occ.get(fastener)?.fastener?.threadedOnto && c.members.some(m => m.occId === fastener && m.role === 'threaded-into')) for (const m of c.members) if (m.role === 'fastener') partners.add(m.occId);
  }
  return [...partners];
}

interface Descriptor {
  focusTwinOf?: string;
  role?: 'build' | 'narration';
  kind?: string;
  extends?: string;
  states?: Record<string, unknown>
}
const smartCache = new Map<string, Record<string, Descriptor>>();
export function smartDescriptors(project: Pick<Project, 'dataset' | 'root'>): Record<string, Descriptor> {
  const key = `${project.root}|${project.dataset}`, known = smartCache.get(key);
  if (known) return known;
  let out: Record<string, Descriptor> = {};
  try {
    const row = registryRow(project.dataset, project.root) as { manifest?: string; base?: string; smartObjects?: string };
    const file = row.smartObjects ? sourceFile(project.root, row.smartObjects) : path.join(rowFolder(row, project.root), 'smart_objects.json');
    out = (JSON.parse(fs.readFileSync(file, 'utf8')) as { descriptors?: Record<string, Descriptor> }).descriptors ?? {};
  } catch {}
  smartCache.set(key, out);
  return out;
}
export function smartDescriptor(project: Pick<Project, 'dataset' | 'root'>, id: string): Descriptor | null {
  return descriptorFields(smartDescriptors(project), id);
}
export const smartTarget = (kind: string, id: string): string => `${kind}|${id}`;
export function smartExists(project: Pick<Project, 'dataset' | 'root'>, { id, descriptor = '' }: { id: string; descriptor?: string | undefined }, sample: Pick<Sample, 'without'>): boolean {
  const own = smartDescriptor(project, descriptor);
  return !!own && !sample.without?.has(smartTarget(String(own.kind ?? 'smart'), id));
}

const STATES_KEPT = 3;
export const tooOld = (one: { state: number }, state: number): boolean => one.state <= state - STATES_KEPT;
export const keepNew = <T extends { state: number }>(list: T[], one: T, state: number): void => { list.splice(0, list.length, ...list.filter(was => !tooOld(was, state)), one); };
