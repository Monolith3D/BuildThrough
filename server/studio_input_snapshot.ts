import crypto from 'node:crypto';
import fs from 'node:fs';
import { FileSystemError } from './errors.ts';
import { fileSystemError, pathText, resolvePath } from './files.ts';

export class InputSnapshot {
  readonly data: ReadonlyMap<string, Buffer | null>;
  readonly hashes: ReadonlyMap<string, string | null>;
  readonly signature: string;

  constructor(data: Map<string, Buffer | null>, hashes: Map<string, string | null>, signature: string) {
    this.data = data;
    this.hashes = hashes;
    this.signature = signature;
  }

  signatureFor(paths: readonly string[]): string {
    return JSON.stringify(paths.map(item => [resolvePath(item), this.hashes.get(item) ?? null]));
  }

  bytes(item: string): Buffer | null {
    if (!this.data.has(item)) throw new FileSystemError(`input was not captured: ${pathText(item)}`);
    return this.data.get(item) ?? null;
  }
}

type Stamp = string | null;

function stamp(item: string, optional: ReadonlySet<string>): Stamp {
  try {
    const info = fs.statSync(item, { bigint: true });
    return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') {
      if (optional.has(item)) return null;
    }
    throw fileSystemError(error, pathText(item));
  }
}

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && ((error as { code?: unknown }).code === 'ENOENT'
    || (error instanceof FileSystemError && error.code === 'ENOENT'));
}

export function captureInputs(paths: readonly string[], optional: readonly string[] = []): InputSnapshot {
  const optionalSet = new Set(optional);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = paths.map(item => stamp(item, optionalSet));
    let data: Map<string, Buffer | null>;
    let after: Stamp[];
    try {
      data = new Map();
      paths.forEach((item, index) => {
        data.set(item, before[index] !== null ? readOrMissing(item) : null);
      });
      after = paths.map(item => stamp(item, optionalSet));
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    if (before.every((value, index) => value === after[index])) {
      const hashes = new Map<string, string | null>();
      for (const [item, value] of data) hashes.set(item, value !== null ? crypto.createHash('sha256').update(value).digest('hex') : null);
      const signature = JSON.stringify([...hashes].map(([item, digest]) => [resolvePath(item), digest]));
      const snapshot = new InputSnapshot(data, hashes, signature);
      inputHooks.captured(snapshot);
      return snapshot;
    }
  }
  throw new FileSystemError('dataset inputs changed during capture, retry the evaluation');
}

export const inputHooks = {
  readBytes: (item: string): Buffer => fs.readFileSync(item),
  captured: (_snapshot: InputSnapshot): void => {},
};

function readOrMissing(item: string): Buffer {
  try {
    return inputHooks.readBytes(item);
  } catch (error) {
    throw fileSystemError(error, pathText(item));
  }
}
