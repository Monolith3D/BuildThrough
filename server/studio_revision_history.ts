import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import path from 'node:path';
import { compareCodePoints, isFilled, isObject, storedText } from './json_value.ts';
import { codePointLength, trimText } from './text.ts';
import { InputError } from './errors.ts';
import { metaFields } from './extensions.ts';
import { appendText, makeFolders, resolvePath, slashRelative } from './files.ts';
import { isoformat, runtime, withoutMicroseconds } from './runtime.ts';
import { decodeUtf8, dumps, objectKeys, parse, setKey } from './storage_json.ts';
import type { JsonObject } from './storage_json.ts';
import { builderFile } from './project_files.ts';

export const historyConfig = {
  HERE: resolvePath(path.join(import.meta.dirname, '..')),
  HISTORY_DIR: builderFile(resolvePath(path.join(import.meta.dirname, '..')), 'history'),
};
const DATASET_RE = /^[A-Za-z0-9_-]+$/;

interface RevisionContext {
  actor: string;
  role: string;
  dataset: string;
  docKind: string;
  source: string;
  meta: JsonObject | null;
}

const CONTEXT = new AsyncLocalStorage<RevisionContext | null>();

function safeDataset(dataset: unknown): string {
  const text = (isFilled(dataset) ? storedText(dataset) : '').trim();
  if (!DATASET_RE.test(text)) throw new InputError('invalid history dataset');
  return text;
}

function revFromBytes(data: Buffer | null): number | null {
  if (!data || !data.length) return null;
  let doc: unknown;
  try {
    doc = parse(decodeUtf8(data));
  } catch {
    return null;
  }
  if (isObject(doc)) {
    const rev = Object.hasOwn(doc, '_rev') ? doc._rev : doc.version;
    if (Number.isInteger(rev)) return rev as number;
  }
  return null;
}

const META_ACTOR_LIMIT = 160;

export function validateMeta(meta: unknown): JsonObject {
  if (meta === null || meta === undefined) return {};
  if (!isObject(meta)) throw new InputError('meta must be an object');
  const out: JsonObject = {};
  const rest: JsonObject = {};
  for (const key of objectKeys(meta)) if (key !== 'actor') setKey(rest, key, meta[key]);
  const actor = Object.hasOwn(meta, 'actor') ? meta.actor : null;
  if (actor !== null) {
    if (typeof actor !== 'string' || !trimText(actor) || codePointLength(actor) > META_ACTOR_LIMIT) {
      throw new InputError(`meta.actor must be a non-empty string up to ${META_ACTOR_LIMIT} chars`);
    }
    out.actor = trimText(actor);
  }
  const fields = metaFields();
  if (fields === null) {
    const bad = objectKeys(rest).sort(compareCodePoints);
    if (bad.length) throw new InputError('meta has unsupported fields: ' + bad.join(', '));
    return out;
  }
  const extra = fields(rest);
  for (const key of objectKeys(extra)) setKey(out, key, extra[key]);
  return out;
}

export interface RevisionContextOptions {
  actorId: string;
  role: string;
  dataset: string;
  docKind: string;
  source?: string;
  meta?: JsonObject | null;
}

export function revisionContext<T>(options: RevisionContextOptions, action: () => T): T {
  const context: RevisionContext = {
    actor: String(options.actorId || 'unknown'),
    role: String(options.role || 'unknown'),
    dataset: safeDataset(options.dataset),
    docKind: String(options.docKind || 'unknown'),
    source: String(options.source ?? 'serve.ts') || 'unknown',
    meta: options.meta && objectKeys(options.meta).length ? options.meta : null,
  };
  return CONTEXT.run(context, action);
}

export function recordWrite(target: string, doc: unknown, oldBytes: Buffer | null, newBytes: Buffer | null): void {
  const context = CONTEXT.getStore();
  if (!context) return;
  const bytes = newBytes && newBytes.length ? newBytes : Buffer.alloc(0);
  const dataset = safeDataset(context.dataset);
  let relPath: string;
  try {
    relPath = slashRelative(resolvePath(target), historyConfig.HERE);
  } catch {
    relPath = target;
  }
  const record: JsonObject = {
    schema: 1,
    time: isoformat(withoutMicroseconds(runtime().utcNow())),
    actor: context.actor,
    role: context.role,
    dataset,
    docKind: context.docKind,
    source: context.source,
    path: relPath,
    oldRev: revFromBytes(oldBytes),
    newRev: isObject(doc) ? (Object.hasOwn(doc, '_rev') ? doc._rev : Object.hasOwn(doc, 'version') ? doc.version : null) as JsonObject[string] : null,
    oldSha256: oldBytes !== null ? crypto.createHash('sha256').update(oldBytes).digest('hex') : null,
    newSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
  if (context.meta) record.meta = context.meta;
  makeFolders(historyConfig.HISTORY_DIR);
  appendText(path.join(historyConfig.HISTORY_DIR, `${dataset}.jsonl`), dumps(record, { ensureAscii: false, sortKeys: true }) + '\n');
}
