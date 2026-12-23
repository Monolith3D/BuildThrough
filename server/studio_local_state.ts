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
  const configured = (process.env[STATE_ROOT_ENV] ?? '').trim();
  const base = (process.env.LOCALAPPDATA ?? '').trim();
  const target = resolvePath(configured ? expandUser(configured) : path.join(base ? expandUser(base) : path.join(os.homedir(), '.local', 'state'), 'Monolith', 'Studio', checkoutName(root)));
  assertOutsideRepo(target, root);
  return target;
}

export interface StateLayout {
  root: string;
  intake: string;
  transactions: string;
  history: string;
  registryBackups: string;
  guides: string;
}

export function stateLayout(appRoot: string, stateRoot: string | null = null): StateLayout {
  const trimmed = stateRoot?.trim() ?? '';
  const root = trimmed ? resolvePath(expandUser(trimmed)) : defaultStateRoot(appRoot);
  assertOutsideRepo(root, resolvePath(appRoot));
  const at = (name: string): string => path.join(root, name);
  return { root, intake: at('intake'), transactions: at('transactions'), history: at('history'), registryBackups: at('registry-backups'), guides: at('guides') };
}
