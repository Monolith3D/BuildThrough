import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, got } from './checked.ts';
import { InputError, StaleRevError } from './errors.ts';
import {
  commitLock, copyWithTimes, createTempFile, fileSystemError, makeFolder, pathKey, pathText, readBytes, replaceFile, resolvePath, removeFile, writeText,
} from './files.ts';
import { integerFrom, isFilled, jsonEquals, storedText } from './json_value.ts';
import { copyObject, dumps, objectKeys, parseBytes, setKey } from './storage_json.ts';

type Dict = Record<string, unknown>;

export function fingerprint(target: string): string | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(target);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw fileSystemError(error, pathText(target));
  }
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function captureTargets(paths: Iterable<string>): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const item of paths) out.set(resolvePath(item), fingerprint(item));
  return out;
}

function isRevision(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function matrixStamp(doc: Dict): unknown {
  if (typeof doc._rev === 'boolean' || Number.isInteger(doc._rev)) return doc._rev;
  return Object.hasOwn(doc, 'version') ? doc.version : null;
}

export function prepareMatrixDoc(doc: Dict, oldDoc: Dict | null, expectRev: unknown = null): Dict {
  const docRev = Object.hasOwn(doc, '_rev') ? doc._rev : null;
  const oldFilled = oldDoc !== null && objectKeys(oldDoc).length > 0;
  for (const value of [docRev, oldFilled ? matrixStamp(oldDoc) : null, expectRev]) {
    if (value !== null && !isRevision(value)) throw new InputError('matrix revision must be a nonnegative safe integer');
  }
  if (oldDoc !== null) {
    const expected = expectRev !== null ? expectRev : (Object.hasOwn(oldDoc, '_rev') ? docRev : matrixStamp(doc));
    if (!jsonEquals(matrixStamp(oldDoc), expected)) {
      throw new StaleRevError(`on-disk stamp=${storedText(matrixStamp(oldDoc))} != expected ${storedText(expected)}; reload the decision matrix before saving`);
    }
  }
  const saved = copyObject(doc);
  const stamp = oldFilled ? matrixStamp(oldDoc) : null;
  setKey(saved, '_rev', oldFilled ? integerFrom(isFilled(stamp) ? stamp : 0) + 1 : 1);
  if ((saved._rev as number) > Number.MAX_SAFE_INTEGER) throw new InputError('matrix revision exhausted the safe integer range');
  return saved;
}

function matrixContentDigest(raw: Buffer): string {
  const document = parseBytes(raw) as Dict;
  delete document._rev;
  return crypto.createHash('sha256').update(Buffer.from(dumps(document, { sortKeys: true, separators: [',', ':'], ensureAscii: false }), 'utf8')).digest('hex');
}

export function lockedTargets<T>(paths: Iterable<string>, action: () => T): T {
  const unique = new Map<string, string>();
  for (const item of paths) {
    const resolved = resolvePath(item);
    unique.set(pathKey(resolved), resolved);
  }
  const keys = [...unique.keys()].sort();
  const enter = (index: number): T => (index >= keys.length ? action() : commitLock(got(unique, at(keys, index)), () => enter(index + 1)));
  return enter(0);
}

export function copyReplace(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = createTempFile(path.dirname(target), path.basename(target) + '.', '.tmp');
  try {
    copyWithTimes(source, temporary);
    if (fs.existsSync(target)) fs.chmodSync(temporary, fs.statSync(target).mode & 0o7777);
    replaceFile(temporary, target);
  } finally {
    removeFile(temporary, true);
  }
}

export const transactionHooks = { copyReplace };

function checkTargets(expected: Map<string, string | null>): void {
  for (const [target, digest] of expected) {
    if (fingerprint(target) !== digest) throw new StaleRevError(`transaction target changed while preparing: ${path.basename(target)}; reload and retry`);
  }
}

export interface TransactionFile {
  source: string | null;
  target: string;
  targetPath: string;
  stagedPath: string | null;
  backup: string | null;
  backupPath: string | null;
  existed: boolean;
  sha256: string | null;
  previousSha256: string | null;
  matrixContentSha256?: string;
}

function restoreLocked(files: TransactionFile[]): string[] {
  checkTargets(new Map(files.map(item => [item.targetPath, item.sha256])));
  for (const item of files) {
    if (item.existed && fingerprint(item.backupPath as string) !== item.previousSha256) throw new InputError(`transaction backup missing or changed: ${item.target}`);
  }
  const restored: string[] = [];
  for (const item of [...files].reverse()) {
    if (item.existed) transactionHooks.copyReplace(item.backupPath as string, item.targetPath);
    else removeFile(item.targetPath, true);
    restored.push(item.target);
  }
  return restored;
}

export function restoreFiles(files: TransactionFile[]): string[] {
  return lockedTargets(files.map(item => item.targetPath), () => restoreLocked(files));
}

export interface ApplyOptions {
  expectedTargets: Map<string, string | null>;
  expectedSources?: Map<string, string | null> | null;
  matrixPaths?: Iterable<string>;
  describe?: (target: string) => string;
  verify?: (() => void) | null;
}

export function applyFiles(pairs: [string | null, string][], transactionDir: string, options: ApplyOptions): TransactionFile[] {
  const describe = options.describe ?? ((target: string) => pathText(target));
  const expected = new Map<string, string | null>();
  for (const [target, value] of options.expectedTargets) expected.set(resolvePath(target), value);
  const matrices = new Set([...(options.matrixPaths ?? [])].map(item => pathKey(resolvePath(item))));
  const targets = pairs.map(([, target]) => resolvePath(target));
  if (new Set(targets.map(pathKey)).size !== targets.length) throw new InputError('transaction repeats a target');
  const expectedKeys = new Set([...expected.keys()].map(pathKey));
  if (targets.some(target => !expectedKeys.has(pathKey(target)))) throw new InputError('transaction target has no preparation snapshot');
  const expectedFor = (target: string): string | null => {
    for (const [key, value] of expected) if (pathKey(key) === pathKey(target)) return value;
    return null;
  };
  const backupDir = path.join(transactionDir, 'backups'), stageDir = path.join(transactionDir, 'staged');
  fs.mkdirSync(transactionDir, { recursive: true });
  makeFolder(backupDir);
  makeFolder(stageDir);
  const prepared: TransactionFile[] = [];
  pairs.forEach(([source, target], index) => {
    const name = `${String(index).padStart(3, '0')}-${path.basename(target)}`;
    const staged = path.join(stageDir, name), backup = path.join(backupDir, name);
    let stagedHash: string | null = null;
    if (source !== null) {
      const sourceHash = options.expectedSources?.get(source) ?? fingerprint(source);
      if (sourceHash === null) throw new InputError(`transaction source missing: ${path.basename(source)}`);
      copyWithTimes(source, staged);
      stagedHash = fingerprint(staged);
      if (stagedHash !== sourceHash) throw new InputError(`transaction source changed after verification: ${path.basename(source)}`);
    }
    const previous = expectedFor(resolvePath(target));
    const record: TransactionFile = {
      source: source !== null ? describe(source) : null, target: describe(target),
      targetPath: resolvePath(target), stagedPath: source !== null ? staged : null,
      backup: previous !== null ? describe(backup) : null,
      backupPath: previous !== null ? backup : null,
      existed: previous !== null, sha256: stagedHash, previousSha256: previous,
    };
    if (matrices.has(pathKey(resolvePath(target))) && source !== null) record.matrixContentSha256 = matrixContentDigest(readBytes(staged));
    prepared.push(record);
  });
  return lockedTargets(expected.keys(), () => {
    checkTargets(expected);
    for (const item of prepared) {
      if (item.existed) {
        copyWithTimes(item.targetPath, item.backupPath as string);
        if (fingerprint(item.backupPath as string) !== item.previousSha256) throw new StaleRevError('transaction target changed during backup');
      }
    }
    const replaced: TransactionFile[] = [];
    try {
      for (const item of prepared) {
        if (item.stagedPath !== null) transactionHooks.copyReplace(item.stagedPath, item.targetPath);
        else removeFile(item.targetPath, true);
        replaced.push(item);
      }
      if (options.verify) options.verify();
    } catch (error) {
      restoreLocked(replaced);
      throw error;
    }
    return prepared;
  });
}

export function rollbackFiles(files: TransactionFile[], transactionDir: string, options: { matrixPaths?: Iterable<string>; describe?: (target: string) => string } = {}): TransactionFile[] {
  const matrices = new Set([...(options.matrixPaths ?? [])].map(item => pathKey(resolvePath(item))));
  const expected = new Map<string, string | null>();
  for (const item of files) expected.set(resolvePath(item.targetPath), item.sha256);
  for (const item of files) {
    const target = resolvePath(item.targetPath);
    if (matrices.has(pathKey(target)) && item.matrixContentSha256 && fs.existsSync(target)) {
      const raw = readBytes(target);
      if (matrixContentDigest(raw) === item.matrixContentSha256) expected.set(target, crypto.createHash('sha256').update(raw).digest('hex'));
    }
  }
  checkTargets(expected);
  const generated = path.join(transactionDir, 'generated');
  fs.mkdirSync(transactionDir, { recursive: true });
  makeFolder(generated);
  const pairs: [string | null, string][] = [];
  const sources = new Map<string, string | null>();
  files.forEach((item, index) => {
    const target = item.targetPath;
    let source: string | null = item.existed ? item.backupPath : null;
    if (source !== null) {
      const digest = fingerprint(source);
      const recorded = 'previousSha256' in item ? item.previousSha256 : digest;
      if (digest === null || digest !== recorded) throw new InputError(`transaction backup missing or changed: ${item.target}`);
      sources.set(source, digest);
      if (matrices.has(pathKey(resolvePath(target)))) {
        const raw = readBytes(source);
        if (crypto.createHash('sha256').update(raw).digest('hex') !== digest) throw new InputError(`transaction backup changed: ${item.target}`);
        const original = parseBytes(raw) as Dict;
        const current = parseBytes(readBytes(target)) as Dict;
        const restored = prepareMatrixDoc(original, current, matrixStamp(current));
        source = path.join(generated, `${String(index).padStart(3, '0')}-${path.basename(target)}`);
        writeText(source, dumps(restored, { indent: 2, ensureAscii: false }) + '\n');
        sources.set(source, fingerprint(source));
      }
    }
    pairs.push([source, target]);
  });
  return applyFiles(pairs, transactionDir, { expectedTargets: expected, expectedSources: sources, matrixPaths: options.matrixPaths ?? [], describe: options.describe ?? pathText });
}
