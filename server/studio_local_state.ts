import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InputError } from './errors.ts';
import { isInside, resolvePath, samePath } from './files.ts';

export const STATE_ROOT_ENV = 'MONOLITH_STUDIO_STATE_ROOT';

function expandUser(value: string): string {
  return value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? path.join(os.homedir(), value.slice(2)) : value;
}

function assertOutsideRepo(target: string, app: string): void {
  if (samePath(target, app) || isInside(target, app)) {
    throw new InputError('Builder local state root must be outside the application repository');
  }
}

function checkoutName(root: string): string {
  const parent = path.dirname(root);
  const nested = !fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(parent, '.git'));
  return path.basename(nested ? parent : root);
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
    target = resolvePath(path.join(base, 'Monolith', 'Studio', checkoutName(root)));
  }
  assertOutsideRepo(target, root);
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
  const trimmed = stateRoot !== null ? stateRoot.trim() : '';
  const root = trimmed ? resolvePath(expandUser(trimmed)) : defaultStateRoot(appRoot);
  assertOutsideRepo(root, resolvePath(appRoot));
  return {
    root,
    intake: path.join(root, 'intake'),
    transactions: path.join(root, 'transactions'),
    history: path.join(root, 'history'),
    registryBackups: path.join(root, 'registry-backups'),
  };
}
