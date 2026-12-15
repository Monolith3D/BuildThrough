import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, got } from './checked.ts';
import { InputError, StaleRevError } from './errors.ts';
import { commitLock, copyWithTimes, createTempFile, fileSystemError, makeFolder, pathKey, pathText, readBytes, removeFile, replaceFile, resolvePath, writeText } from './files.ts';
import { integerFrom, isFilled, jsonEquals, storedText } from './json_value.ts';
import { copyObject, dumps, objectKeys, parseBytes, setKey } from './storage_json.ts';

type Dict = Record<string, unknown>;
const sha = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');

export function fingerprint(target: string): string | null {
  try { return sha(fs.readFileSync(target)); }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw fileSystemError(error, pathText(target));
  }
}

export const captureTargets = (paths: Iterable<string>): Map<string, string | null> => new Map([...paths].map(item => [resolvePath(item), fingerprint(item)]));
const isRevision = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const matrixStamp = (doc: Dict): unknown => typeof doc._rev === 'boolean' || Number.isInteger(doc._rev) ? doc._rev : Object.hasOwn(doc, 'version') ? doc.version : null;

export function prepareMatrixDoc(doc: Dict, oldDoc: Dict | null, expectRev: unknown = null): Dict {
  const docRev = Object.hasOwn(doc, '_rev') ? doc._rev : null;
  const oldFilled = oldDoc !== null && objectKeys(oldDoc).length > 0;
  for (const value of [docRev, oldFilled ? matrixStamp(oldDoc) : null, expectRev]) if (value !== null && !isRevision(value)) throw new InputError('matrix revision must be a nonnegative safe integer');
  if (oldDoc !== null) {
    const expected = expectRev !== null ? expectRev : (Object.hasOwn(oldDoc, '_rev') ? docRev : matrixStamp(doc));
    if (!jsonEquals(matrixStamp(oldDoc), expected)) throw new StaleRevError(`on-disk stamp=${storedText(matrixStamp(oldDoc))} != expected ${storedText(expected)}; reload the decision matrix before saving`);
  }
  const saved = copyObject(doc), stamp = oldFilled ? matrixStamp(oldDoc) : null;
  setKey(saved, '_rev', oldFilled ? integerFrom(isFilled(stamp) ? stamp : 0) + 1 : 1);
  if ((saved._rev as number) > Number.MAX_SAFE_INTEGER) throw new InputError('matrix revision exhausted the safe integer range');
  return saved;
}

function matrixContentDigest(raw: Buffer): string {
  const doc = parseBytes(raw) as Dict;
  delete doc._rev;
  return sha(Buffer.from(dumps(doc, { sortKeys: true, separators: [',', ':'], ensureAscii: false }), 'utf8'));
}

export function lockedTargets<T>(paths: Iterable<string>, action: () => T): T {
  const unique = new Map([...paths].map(item => {
    const r = resolvePath(item);
    return [pathKey(r), r] as const;
  }));
  const keys = [...unique.keys()].sort();
  const enter = (i: number): T => (i >= keys.length ? action() : commitLock(got(unique, at(keys, i)), () => enter(i + 1)));
  return enter(0);
}

export function copyReplace(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = createTempFile(path.dirname(target), path.basename(target) + '.', '.tmp');
  try {
    copyWithTimes(source, temp);
    if (fs.existsSync(target)) fs.chmodSync(temp, fs.statSync(target).mode & 0o7777);
    replaceFile(temp, target);
  } finally { removeFile(temp, true); }
}

export const transactionHooks = { copyReplace };
const checkTargets = (expected: Map<string, string | null>): void => {
  for (const [target, digest] of expected) if (fingerprint(target) !== digest) throw new StaleRevError(`transaction target changed while preparing: ${path.basename(target)}; reload and retry`);
};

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
  for (const item of files) if (item.existed && fingerprint(item.backupPath as string) !== item.previousSha256) throw new InputError(`transaction backup missing or changed: ${item.target}`);
  return [...files].reverse().map(item => {
    if (item.existed) transactionHooks.copyReplace(item.backupPath as string, item.targetPath);
    else removeFile(item.targetPath, true);
    return item.target;
  });
}

export const restoreFiles = (files: TransactionFile[]): string[] => lockedTargets(files.map(item => item.targetPath), () => restoreLocked(files));

export interface ApplyOptions {
  expectedTargets: Map<string, string | null>;
  expectedSources?: Map<string, string | null> | null;
  matrixPaths?: Iterable<string>;
  describe?: (target: string) => string;
  verify?: (() => void) | null;
}

export function applyFiles(pairs: [string | null, string][], transactionDir: string, options: ApplyOptions): TransactionFile[] {
  const describe = options.describe ?? ((target: string) => pathText(target));
  const expected = new Map([...options.expectedTargets].map(([t, v]) => [resolvePath(t), v] as const));
  const expectedByKey = new Map([...expected].map(([k, v]) => [pathKey(k), v] as const));
  const matrices = new Set([...(options.matrixPaths ?? [])].map(item => pathKey(resolvePath(item))));
  const targets = pairs.map(([, target]) => resolvePath(target));
  if (new Set(targets.map(pathKey)).size !== targets.length) throw new InputError('transaction repeats a target');
  if (targets.some(target => !expectedByKey.has(pathKey(target)))) throw new InputError('transaction target has no preparation snapshot');
  const backupDir = path.join(transactionDir, 'backups');
  const stageDir = path.join(transactionDir, 'staged');
  fs.mkdirSync(transactionDir, { recursive: true });
  makeFolder(backupDir);
  makeFolder(stageDir);
  const prepared: TransactionFile[] = pairs.map(([source, target], index) => {
    const name = `${String(index).padStart(3, '0')}-${path.basename(target)}`;
    const staged = path.join(stageDir, name);
    const backup = path.join(backupDir, name);
    const resolvedTarget = resolvePath(target);
    let stagedHash: string | null = null;
    if (source !== null) {
      const sourceHash = options.expectedSources?.get(source) ?? fingerprint(source);
      if (sourceHash === null) throw new InputError(`transaction source missing: ${path.basename(source)}`);
      copyWithTimes(source, staged);
      stagedHash = fingerprint(staged);
      if (stagedHash !== sourceHash) throw new InputError(`transaction source changed after verification: ${path.basename(source)}`);
    }
    const previous = expectedByKey.get(pathKey(resolvedTarget)) ?? null;
    return {
      source: source !== null ? describe(source) : null, target: describe(target), targetPath: resolvedTarget, stagedPath: source !== null ? staged : null,
      backup: previous !== null ? describe(backup) : null, backupPath: previous !== null ? backup : null, existed: previous !== null, sha256: stagedHash, previousSha256: previous,
      ...(matrices.has(pathKey(resolvedTarget)) && source !== null ? { matrixContentSha256: matrixContentDigest(readBytes(staged)) } : {}),
    };
  });
  return lockedTargets(expected.keys(), () => {
    checkTargets(expected);
    for (const item of prepared) if (item.existed) {
      copyWithTimes(item.targetPath, item.backupPath as string);
      if (fingerprint(item.backupPath as string) !== item.previousSha256) throw new StaleRevError('transaction target changed during backup');
    }
    const replaced: TransactionFile[] = [];
    try {
      for (const item of prepared) {
        if (item.stagedPath !== null) transactionHooks.copyReplace(item.stagedPath, item.targetPath);
        else removeFile(item.targetPath, true);
        replaced.push(item);
      }
      options.verify?.();
    } catch (error) {
      restoreLocked(replaced);
      throw error;
    }
    return prepared;
  });
}

export function rollbackFiles(files: TransactionFile[], transactionDir: string, options: { matrixPaths?: Iterable<string>; describe?: (target: string) => string } = {}): TransactionFile[] {
  const matrices = new Set([...(options.matrixPaths ?? [])].map(item => pathKey(resolvePath(item))));
  const expected = new Map<string, string | null>(files.map(item => [resolvePath(item.targetPath), item.sha256]));
  for (const item of files) {
    const target = resolvePath(item.targetPath);
    if (matrices.has(pathKey(target)) && item.matrixContentSha256 && fs.existsSync(target)) {
      const raw = readBytes(target);
      if (matrixContentDigest(raw) === item.matrixContentSha256) expected.set(target, sha(raw));
    }
  }
  checkTargets(expected);
  const generated = path.join(transactionDir, 'generated');
  fs.mkdirSync(transactionDir, { recursive: true });
  makeFolder(generated);
  const sources = new Map<string, string | null>();
  const pairs: [string | null, string][] = files.map((item, index) => {
    const target = item.targetPath;
    let source: string | null = item.existed ? item.backupPath : null;
    if (source !== null) {
      const digest = fingerprint(source);
      const recorded = 'previousSha256' in item ? item.previousSha256 : digest;
      if (digest === null || digest !== recorded) throw new InputError(`transaction backup missing or changed: ${item.target}`);
      sources.set(source, digest);
      if (matrices.has(pathKey(resolvePath(target)))) {
        const raw = readBytes(source);
        if (sha(raw) !== digest) throw new InputError(`transaction backup changed: ${item.target}`);
        const current = parseBytes(readBytes(target)) as Dict;
        source = path.join(generated, `${String(index).padStart(3, '0')}-${path.basename(target)}`);
        writeText(source, dumps(prepareMatrixDoc(parseBytes(raw) as Dict, current, matrixStamp(current)), { indent: 2, ensureAscii: false }) + '\n');
        sources.set(source, fingerprint(source));
      }
    }
    return [source, target];
  });
  return applyFiles(pairs, transactionDir, { expectedTargets: expected, expectedSources: sources, matrixPaths: options.matrixPaths ?? [], describe: options.describe ?? pathText });
}
