import fs from 'node:fs';
import path from 'node:path';
import { folderName } from './project_files.ts';

export const CAD_SOURCES_FILE = folderName('cadSources');
export const CAD_SOURCES_SCHEMA = 'studio-cad-sources-v1';

export interface CadSourceFile { name: string; sha256: string }
export interface CadSourcesDoc {
  schema: typeof CAD_SOURCES_SCHEMA;
  files: Record<string, CadSourceFile>;
  occurrences: Record<string, { file: string; path: string; part?: boolean }>;
}

export function configuredCadSourceRoot(): string | null {
  return process.env['JOINS_CAD_SOURCE_ROOT'] || process.env['STUDIO_CAD_SOURCE_ROOT'] || null;
}

export function cadSourceKey(project: string, stepName: string, sha256: string): string {
  const stem = path.basename(stepName).replace(/\.(step|stp)$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_');
  return `${project}/${stem}@${sha256.slice(0, 12)}.step`;
}

export function cadSourcesDoc(
  project: string, parts: readonly { occId: string; path: string }[], exports: readonly CadSourceFile[],
  origins: ReadonlyMap<string, string> | null,
): CadSourcesDoc {
  if (!exports.length) throw new Error('a CAD source map needs at least one STEP export');
  const keys = new Map(exports.map(file => [file.name, cadSourceKey(project, file.name, file.sha256)]));
  const files: Record<string, CadSourceFile> = {};
  for (const file of exports) files[keys.get(file.name) as string] = { name: file.name, sha256: file.sha256 };
  const occurrences: Record<string, { file: string; path: string }> = {};
  for (const part of [...parts].sort((a, b) => (a.occId < b.occId ? -1 : a.occId > b.occId ? 1 : 0))) {
    const origin = origins === null ? exports[0]?.name : origins.get(part.path);
    const key = origin === undefined ? undefined : keys.get(origin);
    if (key === undefined) throw new Error(`${part.path}: no STEP export recorded for it`);
    occurrences[part.occId] = { file: key, path: part.path };
  }
  return { schema: CAD_SOURCES_SCHEMA, files, occurrences };
}

export function readCadSources(projectDir: string): CadSourcesDoc | null {
  const file = path.join(projectDir, CAD_SOURCES_FILE);
  if (!fs.existsSync(file)) return null;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CadSourcesDoc>;
  if (doc.schema !== CAD_SOURCES_SCHEMA || typeof doc.files !== 'object' || typeof doc.occurrences !== 'object' || !doc.files || !doc.occurrences) return null;
  return doc as CadSourcesDoc;
}

export function storeCadSources(doc: CadSourcesDoc, stepsByName: ReadonlyMap<string, string>, root: string): string[] {
  const copied: string[] = [];
  for (const [key, file] of Object.entries(doc.files)) {
    const target = path.join(root, key);
    if (fs.existsSync(target)) continue;
    const source = stepsByName.get(file.name);
    if (source === undefined) throw new Error(`${file.name}: the STEP export is not in this import`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const partial = `${target}.partial`;
    fs.copyFileSync(source, partial);
    fs.renameSync(partial, target);
    copied.push(key);
  }
  return copied;
}
