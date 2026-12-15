import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../server/errors.ts';
import { isObject } from '../server/json_value.ts';

export const PRIVATE_TERMS_ENV = 'MONOLITH_STUDIO_PRIVATE_TERMS';
export const PRIVATE_TERMS_GIT_KEY = 'studio.privateTerms';
export const PRIVATE_TERMS_SCHEMA = 'studio-private-terms/1';

export type PathRule = (folded: string[]) => boolean;
export interface PrivateTerms {
  source: string | null;
  text: Array<readonly [string, RegExp]>;
  paths: Array<readonly [string, PathRule]>;
  problems: string[]
}
export const NO_PRIVATE_TERMS: PrivateTerms = Object.freeze({ source: null, text: [], paths: [], problems: [] });

type Dict = Record<string, unknown>;
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

const PATH_MATCHERS: readonly [string, (text: string) => PathRule][] = [
  ['part', t => f => f.includes(t)],
  ['partContains', t => f => f.some(p => p.includes(t))],
  ['nameStartsWith', t => f => (f.at(-1) ?? '').startsWith(t)],
  ['firstPart', t => f => f.length > 1 && f[0] === t],
  ['pathEquals', t => f => f.join('/') === t],
  ['pathContains', t => f => f.join('/').includes(t)],
];

function pathRule(entry: Dict): PathRule | null {
  for (const [key, make] of PATH_MATCHERS) if (nonEmpty(entry[key])) return make(entry[key].toLowerCase());
  return null;
}

export function parsePrivateTerms(text: string, source: string): PrivateTerms {
  const terms: PrivateTerms = { source, text: [], paths: [], problems: [] };
  let document: unknown;
  try { document = JSON.parse(text) as unknown; }
  catch (error) {
    terms.problems.push(`private term list ${source} is not JSON: ${errorText(error)}`);
    return terms;
  }
  const record = isObject(document) ? document : {};
  if (record.schema !== PRIVATE_TERMS_SCHEMA) terms.problems.push(`private term list ${source} is not ${PRIVATE_TERMS_SCHEMA}`);
  (Array.isArray(record.text) ? record.text : []).forEach((raw, index) => {
    const entry = isObject(raw) ? raw : {};
    if (!nonEmpty(entry.reason) || !nonEmpty(entry.pattern) || (entry.flags !== undefined && typeof entry.flags !== 'string')) {
      terms.problems.push(`private term list ${source}: text entry ${index} needs a reason and a pattern`);
      return;
    }
    try {
      terms.text.push([entry.reason, new RegExp(entry.pattern, [...new Set(['u', 'g', ...String(entry.flags ?? '')])].join(''))]);
    }
    catch (error) {
      terms.problems.push(`private term list ${source}: text entry ${index} is not a valid pattern: ${errorText(error)}`);
    }
  });
  (Array.isArray(record.paths) ? record.paths : []).forEach((raw, index) => {
    const entry = isObject(raw) ? raw : {}, rule = nonEmpty(entry.reason) ? pathRule(entry) : null;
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
  try { return parsePrivateTerms(fs.readFileSync(file, 'utf8'), file); }
  catch (error) {
    return { source: file, text: [], paths: [], problems: [`private term list ${file} cannot be read: ${errorText(error)}`] };
  }
}

const cache = new Map<string, PrivateTerms>();
let pinned: PrivateTerms | null = null;

export function privateTerms(root: string): PrivateTerms {
  if (pinned !== null) return pinned;
  const key = path.resolve(root) + '\0' + String(process.env[PRIVATE_TERMS_ENV] ?? '');
  let terms = cache.get(key);
  if (terms === undefined) cache.set(key, terms = loadPrivateTerms(root));
  return terms;
}

export function pinPrivateTerms(terms: PrivateTerms | null): void {
  pinned = terms;
  cache.clear();
}
