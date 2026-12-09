import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileExistsError, FileNotFoundError, FileSystemError, InputError, IsAFolderError, NotAFolderError, PermissionError } from './errors.ts';
import { decodeUtf8 } from './storage_json.ts';
import { runtime } from './runtime.ts';

export const WINDOWS = process.platform === 'win32';

function nodeCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error).code) : '';
}

export function fileSystemError(error: unknown, filename: string, filename2?: string): unknown {
  const code = nodeCode(error);
  if (!code || error instanceof FileSystemError) return error;
  const names = filename2 === undefined ? filename : `${filename} -> ${filename2}`;
  const make = (Kind: typeof FileSystemError, errno: number, reason: string): FileSystemError => new Kind(`${reason}: ${names}`, errno, code);
  switch (code) {
    case 'ENOENT': return make(FileNotFoundError, 2, 'File or folder not found');
    case 'EACCES':
    case 'EPERM': return make(PermissionError, 13, 'Permission denied');
    case 'EBUSY': return make(PermissionError, 13, 'File is in use by another process');
    case 'EEXIST': return make(FileExistsError, 17, 'Already exists');
    case 'EISDIR': return WINDOWS ? make(PermissionError, 13, 'Permission denied, this is a folder') : make(IsAFolderError, 21, 'This is a folder, not a file');
    case 'ENOTDIR': return WINDOWS ? make(FileNotFoundError, 2, 'Not a folder') : make(NotAFolderError, 20, 'Not a folder');
    case 'ENOTEMPTY': return make(FileSystemError, 39, 'Folder is not empty');
    default: return new FileSystemError(`${error instanceof Error ? error.message : String(error)}: ${names}`, 22, code);
  }
}

function wrap<T>(filename: string, action: () => T, filename2?: string): T {
  try {
    return action();
  } catch (error) {
    throw fileSystemError(error, filename, filename2);
  }
}

export function pathText(value: string): string {
  return WINDOWS ? value.replace(/\//g, '\\') : value;
}

export function resolvePath(value: string): string {
  const absolute = path.resolve(value);
  const tail: string[] = [];
  let head = absolute;
  for (;;) {
    try {
      const real = fs.realpathSync.native(head);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return absolute;
      tail.push(path.basename(head));
      head = parent;
    }
  }
}

function comparable(value: string): string {
  const normal = path.resolve(value);
  return WINDOWS ? normal.toLowerCase() : normal;
}

export function isInside(child: string, parent: string): boolean {
  const c = comparable(child), p = comparable(parent);
  if (c === p) return true;
  const withSep = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(withSep);
}

export function samePath(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

export function slashRelative(child: string, parent: string): string {
  if (!isInside(child, parent)) {
    throw new InputError(`${pathText(child)} is not inside ${pathText(parent)}`);
  }
  const parts = (value: string): string[] => path.resolve(value).split(path.sep).filter(Boolean);
  const tail = parts(child).slice(parts(parent).length);
  return tail.length ? tail.join('/') : '.';
}

export function pathKey(value: string): string {
  return WINDOWS ? value.replace(/\//g, '\\').toLowerCase() : value;
}

export function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function isDir(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function isSymlink(target: string): boolean {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

export function readBytes(target: string): Buffer {
  return wrap(pathText(target), () => fs.readFileSync(target));
}

export function readText(target: string): string {
  return normalizeNewlines(decodeUtf8(readBytes(target)));
}

export function normalizeNewlines(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

export function statPath(target: string): fs.Stats {
  return wrap(target, () => fs.statSync(target));
}

export function makeFolders(target: string): void {
  wrap(pathText(target), () => { fs.mkdirSync(target, { recursive: true }); });
}

export function makeFolder(target: string): void {
  wrap(pathText(target), () => { fs.mkdirSync(target); });
}

export function writeBytes(target: string, data: Uint8Array): void {
  wrap(pathText(target), () => fs.writeFileSync(target, data));
}

export function writeText(target: string, text: string): void {
  writeBytes(target, Buffer.from(text, 'utf8'));
}

export function appendText(target: string, text: string): void {
  wrap(pathText(target), () => { fs.appendFileSync(target, text, 'utf8'); });
}

export function createExclusive(target: string, data: Uint8Array): void {
  wrap(pathText(target), () => fs.writeFileSync(target, data, { flag: 'wx' }));
}

export function removeFile(target: string, missingOk = false): void {
  try {
    fs.unlinkSync(target);
  } catch (error) {
    if (missingOk && nodeCode(error) === 'ENOENT') return;
    throw fileSystemError(error, pathText(target));
  }
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [25, 50, 100, 200, 300, 400, 500];

export function renameWithRetry(
  source: string,
  destination: string,
  rename: (from: string, to: string) => void = (from, to) => fs.renameSync(from, to),
  sleep: (ms: number) => void = sleepSync,
): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(source, destination);
      return;
    } catch (error) {
      if (!RENAME_RETRY_CODES.has(nodeCode(error)) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw error;
      sleep(RENAME_RETRY_DELAYS_MS[attempt] as number);
    }
  }
}

export function replaceFile(source: string, destination: string): void {
  wrap(source, () => renameWithRetry(source, destination), destination);
}

export function copyWithTimes(source: string, destination: string): void {
  wrap(pathText(source), () => {
    fs.copyFileSync(source, destination);
    const info = fs.statSync(source);
    fs.utimesSync(destination, info.atime, info.mtime);
  });
}

export function removeTree(target: string, ignoreErrors = false): void {
  try {
    fs.rmSync(target, { recursive: true, force: ignoreErrors });
  } catch (error) {
    if (!ignoreErrors) throw fileSystemError(error, pathText(target));
  }
}

export function createTempFile(directory: string, prefix: string, suffix: string): string {
  for (let attempt = 0; attempt < 10000; attempt++) {
    const candidate = path.join(directory, prefix + runtime().tempName() + suffix);
    try {
      fs.closeSync(fs.openSync(candidate, 'wx', 0o600));
      return candidate;
    } catch (error) {
      if (nodeCode(error) === 'EEXIST') continue;
      throw fileSystemError(error, pathText(candidate));
    }
  }
  throw new FileExistsError(`No free temporary file name in ${pathText(directory)}`, 17, 'EEXIST');
}

export function createTempFolder(directory: string, prefix: string, suffix = ''): string {
  for (let attempt = 0; attempt < 10000; attempt++) {
    const candidate = path.join(directory, prefix + runtime().tempName() + suffix);
    try {
      fs.mkdirSync(candidate, { mode: 0o700 });
      return candidate;
    } catch (error) {
      if (nodeCode(error) === 'EEXIST') continue;
      throw fileSystemError(error, pathText(candidate));
    }
  }
  throw new FileExistsError(`No free temporary folder name in ${pathText(directory)}`, 17, 'EEXIST');
}

export function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// libuv UV_FS_O_EXLOCK (share mode 0, not exported by Node), never unlinked so contenders share one inode
const UV_FS_O_EXLOCK = 0x10000000;

export function withFileLock<T>(lockPath: string, action: () => T): T {
  makeFolders(path.dirname(lockPath));
  if (WINDOWS) {
    const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK;
    let handle = -1;
    for (let attempt = 0; ; attempt++) {
      try {
        handle = fs.openSync(lockPath, flags);
        break;
      } catch (error) {
        const code = nodeCode(error);
        if ((code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') || attempt >= 200) {
          throw new FileSystemError(`Could not lock ${pathText(lockPath)}: another process held it for ten seconds`, 36, code);
        }
        sleepSync(50);
      }
    }
    try {
      return action();
    } finally {
      fs.closeSync(handle);
    }
  }
  if (process.platform === 'linux') {
    const handle = wrap(lockPath, () => fs.openSync(lockPath, 'a+'));
    try {
      // flock locks the inherited open file description, released on close or process death, never unlink
      const result = spawnSync('flock', ['--exclusive', '--timeout', '10', '--conflict-exit-code', '75', '3'], {
        stdio: ['ignore', 'pipe', 'pipe', handle], encoding: 'utf8', timeout: 11000,
      });
      if (result.status === 75) throw new FileSystemError(`Could not lock ${pathText(lockPath)}: another process held it for ten seconds`, 11, 'EAGAIN');
      if (result.error || result.status !== 0) {
        const reason = result.error?.message || result.stderr.trim() || result.signal || `exit ${result.status}`;
        throw new FileSystemError(`Could not lock ${pathText(lockPath)} with util-linux flock: ${reason}`, 5, nodeCode(result.error) || 'EIO');
      }
      return action();
    } finally {
      fs.closeSync(handle);
    }
  }
  const marker = lockPath + '.held';
  for (let attempt = 0; ; attempt++) {
    try {
      fs.closeSync(fs.openSync(marker, 'wx'));
      break;
    } catch (error) {
      if (nodeCode(error) !== 'EEXIST' || attempt >= 200) throw new FileSystemError(`Could not lock ${pathText(lockPath)}: another process held it for ten seconds`, 11, nodeCode(error));
      sleepSync(50);
    }
  }
  try {
    return action();
  } finally {
    fs.rmSync(marker, { force: true });
  }
}

export function commitLock<T>(target: string, action: () => T): T {
  const identity = pathKey(resolvePath(target));
  const lockRoot = path.join(os.tmpdir(), 'monolith-studio-write-locks');
  const name = crypto.createHash('sha256').update(Buffer.from(identity, 'utf8')).digest('hex') + '.lock';
  return withFileLock(path.join(lockRoot, name), action);
}
