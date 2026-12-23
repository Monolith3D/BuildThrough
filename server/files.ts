import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileExistsError, FileNotFoundError, FileSystemError, InputError, IsAFolderError, NotAFolderError, PermissionError } from './errors.ts';
import { decodeUtf8 } from './storage_json.ts';
import { runtime } from './runtime.ts';

export const WINDOWS = process.platform === 'win32';
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [25, 50, 100, 200, 300, 400, 500];
const UV_FS_O_EXLOCK = 0x10000000;

const nodeCode = (error: unknown): string => typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
const wrap = <T>(filename: string, action: () => T, filename2?: string): T => {
  try { return action(); } catch (error) { throw fileSystemError(error, filename, filename2); }
};
const comparable = (value: string): string => {
  const n = path.resolve(value);
  return WINDOWS ? n.toLowerCase() : n;
};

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

export const pathText = (value: string): string => WINDOWS ? value.replace(/\//g, '\\') : value;
export const pathKey = (value: string): string => WINDOWS ? value.replace(/\//g, '\\').toLowerCase() : value;
export const samePath = (a: string, b: string): boolean => comparable(a) === comparable(b);
export const normalizeNewlines = (text: string): string => text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
export const sleepSync = (milliseconds: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
};

export function resolvePath(value: string): string {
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

export function isInside(child: string, parent: string): boolean {
  const c = comparable(child), p = comparable(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

export function slashRelative(child: string, parent: string): string {
  if (!isInside(child, parent)) throw new InputError(`${pathText(child)} is not inside ${pathText(parent)}`);
  const parts = (value: string): string[] => path.resolve(value).split(path.sep).filter(Boolean);
  return parts(child).slice(parts(parent).length).join('/') || '.';
}

export function pathAsPosix(value: string): string {
  const slashed = value.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? '';
  const rest = slashed.slice(drive.length);
  const absolute = rest.startsWith('/');
  const joined = rest.split('/').filter(p => p !== '' && p !== '.').join('/');
  return drive + (absolute ? '/' : '') + (joined || (drive || absolute ? '' : '.'));
}

export function sha256File(target: string): string {
  const hash = crypto.createHash('sha256');
  const handle = fs.openSync(target, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (let read = fs.readSync(handle, buffer, 0, buffer.length, null); read > 0; read = fs.readSync(handle, buffer, 0, buffer.length, null)) hash.update(buffer.subarray(0, read));
  } finally { fs.closeSync(handle); }
  return hash.digest('hex');
}

export function mtimeSeconds(target: string, missingZero = false): number {
  try {
    const s = fs.statSync(target, { bigint: true });
    return Number(s.mtimeNs / 1_000_000_000n) + Number(s.mtimeNs % 1_000_000_000n) * 1e-9;
  }
  catch (error) {
    if (missingZero) return 0.0;
    throw error;
  }
}

export function which(name: string): string | null {
  const extensions = WINDOWS ? [...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean), ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export const isFile = (target: string): boolean => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};
export const isDir = (target: string): boolean => {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
};
export const isSymlink = (target: string): boolean => {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
};
export const readBytes = (target: string): Buffer => wrap(pathText(target), () => fs.readFileSync(target));
export const readText = (target: string): string => normalizeNewlines(decodeUtf8(readBytes(target)));
export function readIfThere(target: string): string | undefined {
  try {
    return fs.readFileSync(target, 'utf8');
  } catch (error) {
    if (nodeCode(error) === 'ENOENT') return undefined;
    throw fileSystemError(error, target);
  }
}
export const statPath = (target: string): fs.Stats => wrap(target, () => fs.statSync(target));
export const makeFolders = (target: string): void => {
  wrap(pathText(target), () => {
    fs.mkdirSync(target, { recursive: true });
  });
};
export const makeFolder = (target: string): void => { wrap(pathText(target), () => { fs.mkdirSync(target); }); };
export const writeBytes = (target: string, data: Uint8Array): void => {
  wrap(pathText(target), () => fs.writeFileSync(target, data));
};
export const writeText = (target: string, text: string): void => writeBytes(target, Buffer.from(text, 'utf8'));
export const appendText = (target: string, text: string): void => {
  wrap(pathText(target), () => {
    fs.appendFileSync(target, text, 'utf8');
  });
};
export const createExclusive = (target: string, data: Uint8Array): void => {
  wrap(pathText(target), () => fs.writeFileSync(target, data, { flag: 'wx' }));
};

export function removeFile(target: string, missingOk = false): void {
  try {
    fs.unlinkSync(target);
  } catch (error) {
    if (missingOk && nodeCode(error) === 'ENOENT') return;
    throw fileSystemError(error, pathText(target));
  }
}

export function renameWithRetry(source: string, destination: string, rename: (from: string, to: string) => void = (f, t) => fs.renameSync(f, t), sleep: (ms: number) => void = sleepSync): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(source, destination);
      return;
    }
    catch (error) {
      if (!RENAME_RETRY_CODES.has(nodeCode(error)) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw error;
      sleep(RENAME_RETRY_DELAYS_MS[attempt] as number);
    }
  }
}

export const replaceFile = (source: string, destination: string): void => wrap(source, () => renameWithRetry(source, destination), destination);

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

function createTemp(directory: string, prefix: string, suffix: string, kind: 'file' | 'folder', make: (candidate: string) => void): string {
  for (let attempt = 0; attempt < 10000; attempt++) {
    const candidate = path.join(directory, prefix + runtime().tempName() + suffix);
    try {
      make(candidate);
      return candidate;
    }
    catch (error) {
      if (nodeCode(error) === 'EEXIST') continue;
      throw fileSystemError(error, pathText(candidate));
    }
  }
  throw new FileExistsError(`No free temporary ${kind} name in ${pathText(directory)}`, 17, 'EEXIST');
}

export const createTempFile = (directory: string, prefix: string, suffix: string): string =>
  createTemp(directory, prefix, suffix, 'file', c => fs.closeSync(fs.openSync(c, 'wx', 0o600)));
export const createTempFolder = (directory: string, prefix: string, suffix = ''): string =>
  createTemp(directory, prefix, suffix, 'folder', c => fs.mkdirSync(c, { mode: 0o700 }));

export function withFileLock<T>(lockPath: string, action: () => T): T {
  makeFolders(path.dirname(lockPath));
  const timedOut = (errno: number, code: string): FileSystemError => new FileSystemError(`Could not lock ${pathText(lockPath)}: another process held it for ten seconds`, errno, code);
  if (WINDOWS) {
    const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK;
    let handle = -1;
    for (let attempt = 0; ; attempt++) {
      try {
        handle = fs.openSync(lockPath, flags);
        break;
      }
      catch (error) {
        const code = nodeCode(error);
        if (!RENAME_RETRY_CODES.has(code) || attempt >= 200) throw timedOut(36, code);
        sleepSync(50);
      }
    }
    try { return action(); } finally { fs.closeSync(handle); }
  }
  if (process.platform === 'linux') {
    const handle = wrap(lockPath, () => fs.openSync(lockPath, 'a+'));
    try {
      const result = spawnSync('flock', ['--exclusive', '--timeout', '10', '--conflict-exit-code', '75', '3'], { stdio: ['ignore', 'pipe', 'pipe', handle], encoding: 'utf8', timeout: 11000 });
      if (result.status === 75) throw timedOut(11, 'EAGAIN');
      if (result.error || result.status !== 0) {
        const reason = result.error?.message || result.stderr.trim() || result.signal || `exit ${result.status}`;
        throw new FileSystemError(`Could not lock ${pathText(lockPath)} with util-linux flock: ${reason}`, 5, nodeCode(result.error) || 'EIO');
      }
      return action();
    } finally { fs.closeSync(handle); }
  }
  const marker = lockPath + '.held';
  for (let attempt = 0; ; attempt++) {
    try {
      fs.closeSync(fs.openSync(marker, 'wx'));
      break;
    }
    catch (error) {
      if (nodeCode(error) !== 'EEXIST' || attempt >= 200) throw timedOut(11, nodeCode(error));
      sleepSync(50);
    }
  }
  try { return action(); } finally { fs.rmSync(marker, { force: true }); }
}

export function commitLock<T>(target: string, action: () => T): T {
  const name = crypto.createHash('sha256').update(Buffer.from(pathKey(resolvePath(target)), 'utf8')).digest('hex') + '.lock';
  return withFileLock(path.join(os.tmpdir(), 'builder-write-locks', name), action);
}
