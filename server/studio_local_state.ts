import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InputError } from './errors.ts';
import { commitLock, isDir, isInside, pathKey, replaceFile, resolvePath, samePath } from './files.ts';

export const STATE_ROOT_ENV = 'MONOLITH_STUDIO_STATE_ROOT';

const LEGACY_MARKER_FILE = 'checkout.json';
const LEGACY_STATE_DIRS = ['intake', 'transactions', 'history', 'registry-backups', 'joins', 'knowledge'] as const;

function expandUser(value: string): string {
  return value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? path.join(os.homedir(), value.slice(1)) : value;
}

function checkoutName(root: string): string {
  const parent = path.dirname(root);
  const nested = !fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(parent, '.git'));
  return path.basename(nested ? parent : root);
}

function checkoutHash(root: string): string {
  return crypto.createHash('sha256').update(Buffer.from(pathKey(root), 'utf8')).digest('hex').slice(0, 12);
}

function readLegacyOwner(marker: string): string | null | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(marker, 'utf8');
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT' ? undefined : null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && 'root' in parsed) {
      const value = parsed.root;
      if (typeof value === 'string' && path.isAbsolute(value.trim())) return pathKey(resolvePath(value.trim()));
    }
  } catch {
    return null;
  }
  return null;
}

function writeLegacyOwner(marker: string, root: string): boolean {
  const temp = `${marker}.${String(process.pid)}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ root }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    replaceFile(temp, marker);
    return true;
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch { return false; }
    return false;
  }
}

function hasLegacyState(legacy: string): boolean {
  return LEGACY_STATE_DIRS.some(name => isDir(path.join(legacy, name)));
}

function claimLegacyRoot(legacy: string, root: string): boolean {
  const marker = path.join(legacy, LEGACY_MARKER_FILE);
  const identity = pathKey(root);
  const existing = readLegacyOwner(marker);
  if (existing !== undefined) return existing === identity;
  if (!isDir(root) || !hasLegacyState(legacy)) return false;
  try {
    return commitLock(legacy, () => {
      const locked = readLegacyOwner(marker);
      if (locked !== undefined) return locked === identity;
      if (!hasLegacyState(legacy)) return false;
      return writeLegacyOwner(marker, root);
    });
  } catch {
    return false;
  }
}

function resolveDefaultTarget(base: string, root: string): string {
  const studioDir = path.join(base, 'Monolith', 'Studio');
  const name = checkoutName(root);
  const hashed = resolvePath(path.join(studioDir, `${name || 'checkout'}-${checkoutHash(root)}`));
  if (isDir(hashed)) return hashed;
  if (!name || name === '.' || name === '..' || name.toLowerCase() === 'project-revisions') return hashed;
  const legacy = resolvePath(path.join(studioDir, name));
  if (!isDir(legacy) || samePath(legacy, root) || isInside(legacy, root)) return hashed;
  return claimLegacyRoot(legacy, root) ? legacy : hashed;
}

export function defaultStateRoot(appRoot: string): string {
  const root = resolvePath(appRoot);
  const configured = String(process.env[STATE_ROOT_ENV] ?? '').trim();
  let target: string;
  if (configured) {
    target = resolvePath(expandUser(configured));
  } else {
    const localBase = String(process.env.LOCALAPPDATA ?? '').trim();
    const base = localBase ? expandUser(localBase) : path.join(os.homedir(), '.local', 'state');
    target = resolveDefaultTarget(base, root);
  }
  if (samePath(target, root) || isInside(target, root)) {
    throw new InputError('Builder local state root must be outside the application repository');
  }
  return target;
}

export interface StateLayout {
  root: string;
  intake: string;
  transactions: string;
  history: string;
  registryBackups: string;
}

export function stateLayout(appRoot: string, stateRoot: string | null = null): StateLayout {
  const root = stateRoot !== null ? resolvePath(stateRoot) : defaultStateRoot(appRoot);
  const app = resolvePath(appRoot);
  if (samePath(root, app) || isInside(root, app)) {
    throw new InputError('Builder local state root must be outside the application repository');
  }
  return {
    root,
    intake: path.join(root, 'intake'),
    transactions: path.join(root, 'transactions'),
    history: path.join(root, 'history'),
    registryBackups: path.join(root, 'registry-backups'),
  };
}
