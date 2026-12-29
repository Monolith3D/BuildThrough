import fs from 'node:fs';
import path from 'node:path';

export const PAIRS_ENV = 'BUILDER_PAIRS';
export const STANDARD_COMPONENTS_ENV = 'BUILDER_STANDARD_COMPONENTS';
export const LIBRARY_PART_NAMES_ENV = 'BUILDER_LIBRARY_PART_NAMES';
export const MATERIALS_ENV = 'BUILDER_MATERIALS';
export const PLUGINS_ENV = 'BUILDER_PLUGINS';
const PROJECT_DOCUMENT = 'project.json';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

function readSiteDoc(file: string): { dir: string; doc: Record<string, unknown> } | null {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  const doc: unknown = JSON.parse(fs.readFileSync(abs, 'utf8'));
  return isRecord(doc) ? { dir: path.dirname(abs), doc } : null;
}

export function profileProjectFolders(file: string): string[] {
  const read = readSiteDoc(file);
  if (!read) return [];
  const projects = Array.isArray(read.doc['projects']) ? read.doc['projects'] as unknown[] : [];
  return projects
    .flatMap(e => isRecord(e) && typeof e['path'] === 'string' ? [path.resolve(read.dir, e['path'])] : [])
    .filter(f => fs.existsSync(path.join(f, PROJECT_DOCUMENT)));
}

export function profilePluginFolders(file: string): string[] {
  const read = readSiteDoc(file);
  if (!read) return [];
  const plugins = Array.isArray(read.doc['plugins']) ? read.doc['plugins'] as unknown[] : [];
  return plugins.filter(nonEmptyStr).map(entry => path.resolve(read.dir, entry));
}

export function siteProfileEnv(file: string, baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const read = readSiteDoc(file);
  if (!read) return {};
  const { dir, doc } = read;
  const env: Record<string, string> = {};
  if (nonEmptyStr(doc['pairs'])) env[PAIRS_ENV] = path.resolve(dir, doc['pairs']);
  if (nonEmptyStr(doc['standardComponents']) && !baseEnv[STANDARD_COMPONENTS_ENV]) {
    env[STANDARD_COMPONENTS_ENV] = path.resolve(dir, doc['standardComponents']);
  }
  if (doc['libraryPartNames'] === true && !baseEnv[LIBRARY_PART_NAMES_ENV]) env[LIBRARY_PART_NAMES_ENV] = '1';
  if (nonEmptyStr(doc['materials']) && !baseEnv[MATERIALS_ENV]) {
    env[MATERIALS_ENV] = path.resolve(dir, doc['materials']);
  }
  const plugins = profilePluginFolders(file);
  if (plugins.length && !baseEnv[PLUGINS_ENV]) env[PLUGINS_ENV] = plugins.join(path.delimiter);
  return env;
}

export function withSiteProfileEnv<T>(site: string | null | undefined, action: () => T): T {
  if (!site) return action();
  const entries = Object.entries(siteProfileEnv(site));
  if (!entries.length) return action();
  const saved = entries.map(([key]) => [key, process.env[key]] as const);
  for (const [key, value] of entries) process.env[key] = value;
  const restore = (): void => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  let pending = false;
  try {
    const result = action();
    if (result instanceof Promise) {
      pending = true;
      return result.finally(restore) as T;
    }
    return result;
  } finally {
    if (!pending) restore();
  }
}
