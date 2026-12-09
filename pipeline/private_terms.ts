import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const PRIVATE_TERMS_ENV = 'MONOLITH_STUDIO_PRIVATE_TERMS';
export const PRIVATE_TERMS_GIT_KEY = 'studio.privateTerms';
export const PRIVATE_TERMS_SCHEMA = 'studio-private-terms/1';

export type PathRule = (folded: string[]) => boolean;

export interface PrivateTerms {
  source: string | null;
  text: Array<readonly [string, RegExp]>;
  paths: Array<readonly [string, PathRule]>;
  problems: string[];
}

export const NO_PRIVATE_TERMS: PrivateTerms = Object.freeze({ source: null, text: [], paths: [], problems: [] });

type Dict = Record<string, unknown>;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function pathRule(entry: Dict): PathRule | null {
  const lower = (value: string): string => value.toLowerCase();
  if (nonEmpty(entry.part)) { const part = lower(entry.part); return folded => folded.includes(part); }
  if (nonEmpty(entry.partContains)) { const text = lower(entry.partContains); return folded => folded.some(part => part.includes(text)); }
  if (nonEmpty(entry.nameStartsWith)) { const text = lower(entry.nameStartsWith); return folded => (folded.at(-1) ?? '').startsWith(text); }
  if (nonEmpty(entry.firstPart)) { const text = lower(entry.firstPart); return folded => folded.length > 1 && folded[0] === text; }
  if (nonEmpty(entry.pathEquals)) { const text = lower(entry.pathEquals); return folded => folded.join('/') === text; }
  if (nonEmpty(entry.pathContains)) { const text = lower(entry.pathContains); return folded => folded.join('/').includes(text); }
  return null;
}

export function parsePrivateTerms(text: string, source: string): PrivateTerms {
  const terms: PrivateTerms = { source, text: [], paths: [], problems: [] };
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch (error) {
    terms.problems.push(`private term list ${source} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    return terms;
  }
  const record = (document && typeof document === 'object' && !Array.isArray(document) ? document : {}) as Dict;
  if (record.schema !== PRIVATE_TERMS_SCHEMA) terms.problems.push(`private term list ${source} is not ${PRIVATE_TERMS_SCHEMA}`);
  (Array.isArray(record.text) ? record.text as unknown[] : []).forEach((raw, index) => {
    const entry = (raw && typeof raw === 'object' ? raw : {}) as Dict;
    if (!nonEmpty(entry.reason) || !nonEmpty(entry.pattern) || (entry.flags !== undefined && typeof entry.flags !== 'string')) {
      terms.problems.push(`private term list ${source}: text entry ${index} needs a reason and a pattern`);
      return;
    }
    const flags = [...new Set(['u', 'g', ...String(entry.flags ?? '')])].join('');
    try {
      terms.text.push([entry.reason, new RegExp(entry.pattern, flags)]);
    } catch (error) {
      terms.problems.push(`private term list ${source}: text entry ${index} is not a valid pattern: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  (Array.isArray(record.paths) ? record.paths as unknown[] : []).forEach((raw, index) => {
    const entry = (raw && typeof raw === 'object' ? raw : {}) as Dict;
    const rule = nonEmpty(entry.reason) ? pathRule(entry) : null;
    if (rule === null || !nonEmpty(entry.reason)) terms.problems.push(`private term list ${source}: path entry ${index} needs a reason and one rule`);
    else terms.paths.push([entry.reason, rule]);
  });
  return terms;
}

export function privateTermsFile(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = String(env[PRIVATE_TERMS_ENV] ?? '').trim();
  if (configured) return path.resolve(configured);
  const result = spawnSync('git', ['config', '--get', PRIVATE_TERMS_GIT_KEY], { cwd: root, encoding: 'utf8', windowsHide: true });
  const value = result.status === 0 ? String(result.stdout ?? '').trim() : '';
  return value ? path.resolve(root, value) : null;
}

export function loadPrivateTerms(root: string, env: NodeJS.ProcessEnv = process.env): PrivateTerms {
  const file = privateTermsFile(root, env);
  if (file === null) return NO_PRIVATE_TERMS;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { source: file, text: [], paths: [], problems: [`private term list ${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`] };
  }
  return parsePrivateTerms(text, file);
}

const cache = new Map<string, PrivateTerms>();
let pinned: PrivateTerms | null = null;

export function privateTerms(root: string): PrivateTerms {
  if (pinned !== null) return pinned;
  const key = path.resolve(root) + '\0' + String(process.env[PRIVATE_TERMS_ENV] ?? '');
  let terms = cache.get(key);
  if (terms === undefined) {
    terms = loadPrivateTerms(root);
    cache.set(key, terms);
  }
  return terms;
}

export function pinPrivateTerms(terms: PrivateTerms | null): void {
  pinned = terms;
  cache.clear();
}
