import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { at } from '../server/checked.ts';
import { resolvePath } from '../server/files.ts';
import { isObject } from '../server/json_value.ts';
import { isoformat, runtime } from '../server/runtime.ts';

export const ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const FILE_NAME = 'builder-version.json';
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}\n?$/;

function gitHead(root: string): [string, string] | null {
  const prefix = spawnSync('git', ['-C', root, 'rev-parse', '--show-prefix'], { encoding: 'utf8', timeout: 10000 });
  const nested = !prefix.error && prefix.status === 0 && prefix.stdout.trim() !== '';
  const result = spawnSync('git', ['-C', root, 'log', '-1', '--format=%cs %h', ...(nested ? ['--', '.'] : [])], { encoding: 'utf8', timeout: 10000 });
  if (result.error || result.status !== 0) return null;
  const parts = result.stdout.trim().split(/\s+/).filter(Boolean);
  return parts.length === 2 ? [at(parts, 0), at(parts, 1)] : null;
}

export function builderVersion(root: string = ROOT, local = false): Record<string, unknown> {
  const head = gitHead(root);
  let date: string, commit: string;
  if (head) {
    [date, commit] = head;
  } else {
    date = isoformat(runtime().utcNow()).slice(0, 10);
    commit = (process.env.CF_PAGES_COMMIT_SHA || '').slice(0, 7);
  }
  const doc: Record<string, unknown> = { version: date.replace(/-/g, '.'), commit };
  if (local) doc.local = true;
  return doc;
}

export function valid(doc: unknown): boolean {
  return isObject(doc) && typeof doc.version === 'string' && VERSION_RE.test(doc.version)
    && typeof (Object.prototype.hasOwnProperty.call(doc, 'commit') ? doc.commit : '') === 'string';
}
