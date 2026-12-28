import { createHash } from 'node:crypto';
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

const warned = new Set<string>();

function checkoutState(root: string): string {
  const parent = path.dirname(root);
  const nested = !fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(parent, '.git'));
  const checkout = nested ? parent : root;
  const base = (process.env.LOCALAPPDATA ?? '').trim();
  const home = base ? expandUser(base) : path.join(os.homedir(), '.local', 'state');
  const legacy = path.join(home, 'Monolith', 'Studio', path.basename(checkout));
  const target = legacy + '-' + createHash('sha256').update(checkout).digest('hex').slice(0, 16);
  if (!warned.has(target) && fs.existsSync(legacy)) {
    warned.add(target);
    console.warn(`Earlier Builder state remains at ${legacy}. Other checkouts may share it. Set ${STATE_ROOT_ENV} to that folder to use it, or move this checkout's state to ${target}.`);
  }
  return target;
}

export function defaultStateRoot(appRoot: string): string {
  const root = resolvePath(appRoot);
  const configured = (process.env[STATE_ROOT_ENV] ?? '').trim();
  const target = resolvePath(configured ? expandUser(configured) : checkoutState(root));
  assertOutsideRepo(target, root);
  return target;
}

export interface StateLayout {
  root: string;
  intake: string;
  transactions: string;
  history: string;
  guides: string;
}

export function stateLayout(appRoot: string, stateRoot: string | null = null): StateLayout {
  const trimmed = stateRoot?.trim() ?? '';
  const root = trimmed ? resolvePath(expandUser(trimmed)) : defaultStateRoot(appRoot);
  assertOutsideRepo(root, resolvePath(appRoot));
  const at = (name: string): string => path.join(root, name);
  return { root, intake: at('intake'), transactions: at('transactions'), history: at('history'), guides: at('guides') };
}
