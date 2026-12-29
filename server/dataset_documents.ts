import fs from 'node:fs';
import path from 'node:path';
import { projectBase } from '../core/dataset-schema.ts';
import { projectAddress, projectFolders, projectSource, readerRow, sourceFile } from './project_files.ts';
import { resolvePath } from './files.ts';

export const registryConfig = { BUILDER_ROOT: resolvePath(path.join(import.meta.dirname, '..')) };

export class DatasetPathError extends Error {}

const WINDOWS = process.platform === 'win32';
type Row = Record<string, unknown>;

export function requireDatasetRow(dataset: string): Row {
  const projects = projectFolders(), project = projects.find(({ id }) => id === dataset);
  if (!project) throw new Error(`no project folder is ${dataset} (known: ${projects.map(({ id }) => id).join(', ')})`);
  return readerRow(project);
}

function isSafeDatasetRel(value: string): boolean {
  if (!value) return false;
  const abs = WINDOWS ? /^[A-Za-z]:[\\/]/.test(value) || /^[\\/]{2}[^\\/]/.test(value) : value.startsWith('/');
  return !abs && !value.split(WINDOWS ? /[\\/]/ : /\//).includes('..');
}

function realPathOrNearest(value: string): string {
  const absolute = path.resolve(value), tail: string[] = [];
  for (let head = absolute; ;) {
    try {
      const real = fs.realpathSync.native(head);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    }
    catch {
      const parent = path.dirname(head);
      if (parent === head) return absolute;
      tail.push(path.basename(head));
      head = parent;
    }
  }
}

function insideRoot(child: string, parent: string): boolean {
  const c = WINDOWS ? path.resolve(child).toLowerCase() : path.resolve(child);
  const p = WINDOWS ? path.resolve(parent).toLowerCase() : path.resolve(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

export function resolveContainedDatasetPath(root: string, rel: string): string {
  if (!isSafeDatasetRel(rel)) throw new DatasetPathError(`unsafe registry path: ${rel}`);
  const own = projectSource(rel.replace(/\\/g, '/'));
  if (own !== null) {
    if (projectAddress(realPathOrNearest(own)) === null) throw new DatasetPathError(`registry path leaves its project folder: ${rel}`);
    return own;
  }
  const resolvedRoot = path.resolve(root);
  const realRoot = realPathOrNearest(resolvedRoot);
  const named = path.resolve(resolvedRoot, rel);
  const realNamed = realPathOrNearest(named);
  if (!insideRoot(named, resolvedRoot) || !insideRoot(realNamed, realRoot)) throw new DatasetPathError(`registry path escapes Builder root: ${rel}`);
  return named;
}

export const projectFolder = (root: string, project: string): string => sourceFile(root, projectBase(project));
