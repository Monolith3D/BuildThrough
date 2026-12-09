import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WINDOWS, isInside, resolvePath } from '../server/files.ts';
import { compareCodePoints } from '../server/json_value.ts';
import { at } from '../server/checked.ts';

function entries(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function rglob(root: string): string[] {
  const out: string[] = [];
  for (const entry of entries(root)) out.push(path.join(root, entry.name));
  const stack = [root];
  for (;;) {
    const directory = stack.pop();
    if (directory === undefined) break;
    for (const entry of entries(directory)) {
      if (!entry.isDirectory()) continue;
      const full = path.join(directory, entry.name);
      for (const child of entries(full)) out.push(path.join(full, child.name));
      stack.push(full);
    }
  }
  return out;
}

function nameMatchesSuffix(name: string, suffix: string): boolean {
  return WINDOWS ? name.toLowerCase().endsWith(suffix.toLowerCase()) : name.endsWith(suffix);
}

export function rglobSuffix(root: string, suffix: string): string[] {
  return rglob(root).filter(item => nameMatchesSuffix(path.basename(item), suffix));
}

function partsKey(value: string): string[] {
  const text = WINDOWS ? value.replace(/\//g, '\\').toLowerCase() : value;
  return text.split(WINDOWS ? '\\' : '/');
}

function comparePaths(a: string, b: string): number {
  const left = partsKey(a), right = partsKey(b);
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const order = compareCodePoints(at(left, index), at(right, index));
    if (order) return order;
  }
  return left.length - right.length;
}

export function sortedPaths(paths: Iterable<string>): string[] {
  return [...paths].sort(comparePaths);
}

export function posixRelative(target: string, root: string): string {
  return path.relative(root, target).split(path.sep).join('/');
}

export function sha256Bytes(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(target: string): string {
  const hash = crypto.createHash('sha256');
  const handle = fs.openSync(target, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest('hex');
}

interface WalkStep { directory: string; directories: string[]; files: string[] }

export function* walk(root: string): Generator<WalkStep> {
  const pending = [root];
  for (;;) {
    const directory = pending.shift();
    if (directory === undefined) break;
    const directories: string[] = [];
    const files: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) directories.push(entry.name);
      else files.push(entry.name);
    }
    const step: WalkStep = { directory, directories, files };
    yield step;
    pending.unshift(...step.directories.map(name => path.join(directory, name)));
  }
}

export { isSymlink as isLink } from '../server/files.ts';

export function realInside(target: string, root: string): boolean {
  return isInside(resolvePath(target), resolvePath(root));
}
