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

function checkedStateRoot(value: string, app: string): string {
  const target = resolvePath(value);
  if (samePath(target, app) || isInside(target, app)) {
    throw new InputError('Builder local state root must be outside the application repository');
  }
  return target;
}

const warned = new Set<string>();

export function machineStateFolders(): { current: string; previous: string; fallback: string; legacy: string } {
  const local = (process.env.LOCALAPPDATA ?? '').trim();
  const xdg = (process.env['XDG_STATE_HOME'] ?? '').trim();
  const home = path.join(os.homedir(), '.local', 'state');
  const legacy = path.join(home, 'Monolith', 'Studio');
  const fallback = path.join(home, 'buildthrough');
  const current = local ? path.join(expandUser(local), 'Monolith', 'Studio')
    : path.isAbsolute(xdg) ? path.join(xdg, 'buildthrough') : fallback;
  return { current, previous: local ? current : legacy, fallback, legacy };
}

export function defaultStateRoot(appRoot: string): string {
  const root = resolvePath(appRoot);
  const configured = (process.env[STATE_ROOT_ENV] ?? '').trim();
  if (configured) return checkedStateRoot(expandUser(configured), root);

  const parent = path.dirname(root);
  const nested = !fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(parent, '.git'));
  const checkout = nested ? parent : root;
  const { current, previous: old, fallback } = machineStateFolders();
  const name = path.basename(checkout);
  const key = name + '-' + createHash('sha256').update(checkout).digest('hex').slice(0, 16);
  const target = checkedStateRoot(path.join(current, key), root);
  if (old !== current && (fs.existsSync(path.join(old, key)) || fs.existsSync(path.join(old, 'project-revisions')))
    && ![current, fallback].some(dir => samePath(resolvePath(old), resolvePath(dir)))) {
    throw new InputError(`Earlier Builder state remains at ${old}. Move it to ${current} before continuing, or set ${STATE_ROOT_ENV} to ${path.join(old, key)}.`);
  }
  const stem = path.join(current, name);
  const legacy = resolvePath(fs.existsSync(stem) ? stem : path.join(old, name));
  if (!warned.has(target) && fs.existsSync(legacy)) {
    warned.add(target);
    console.warn(`Earlier Builder state remains at ${legacy}. Other checkouts may share it. Set ${STATE_ROOT_ENV} to that folder to use it, or move this checkout's state to ${target}.`);
  }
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
  const root = trimmed ? checkedStateRoot(expandUser(trimmed), resolvePath(appRoot)) : defaultStateRoot(appRoot);
  const at = (name: string): string => path.join(root, name);
  return { root, intake: at('intake'), transactions: at('transactions'), history: at('history'), guides: at('guides') };
}
