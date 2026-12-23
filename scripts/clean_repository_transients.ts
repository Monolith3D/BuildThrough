import fs from 'node:fs';
import path from 'node:path';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareCodePoints } from '../server/json_value.ts';
import { OperationError } from '../server/errors.ts';
import { isDir, isFile, resolvePath } from '../server/files.ts';
import { walkTree } from './check_repository.ts';
import { pathSuffix } from './repository_rules.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const CACHE_DIR_NAMES = new Set(['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache']);
export const LEGACY_LOCAL_HOOKS = ['post-checkout', 'post-commit', 'post-merge', 'pre-push'] as const;

export function transientPaths(root: string): string[] {
  const resolved = resolvePath(root), found = new Set<string>();
  for (const e of walkTree(resolved)) {
    const name = e.relative.slice(e.relative.lastIndexOf('/') + 1);
    if (e.isDir && CACHE_DIR_NAMES.has(name)) found.add(e.relative);
    else if (e.isFile && ['.pyc', '.pyo'].includes(pathSuffix(name).toLowerCase())) found.add(e.relative);
  }
  for (const name of LEGACY_LOCAL_HOOKS) if (isFile(path.join(resolved, '.githooks', name))) found.add(`.githooks/${name}`);
  const depth = (rel: string): number => rel.split('/').length;
  return [...found].sort((a, b) => depth(b) - depth(a) || compareCodePoints(b, a));
}

export function clean(root: string, options: { apply: boolean }): string[] {
  const resolved = resolvePath(root);
  if (!isFile(path.join(resolved, '.githooks', 'pre-commit'))) throw new OperationError('refusing to clean a directory without the Builder repository marker');
  const removed: string[] = [];
  for (const relative of transientPaths(resolved)) {
    removed.push(relative);
    if (!options.apply) continue;
    const target = path.join(resolved, ...relative.split('/'));
    if (isDir(target)) fs.rmSync(target, { recursive: true }); else if (fs.existsSync(target)) fs.unlinkSync(target);
  }
  return [...removed].sort(compareCodePoints);
}

export function main(argv: string[]): number {
  const args = new CliParser('clean_repository_transients.ts', 'Remove only deterministic local residue from the Builder repository tree.')
    .option('--root', { default: ROOT }).option('--apply', { action: 'store_true' }).parse(argv);
  const apply = Boolean(args['apply']);
  const removed = clean(String(args['root']), { apply });
  console.log(`repository transients ${apply ? 'removed' : 'found'}: ${removed.length}`);
  for (const item of removed) console.log(`  - ${item}`);
  return 0;
}

runCli(import.meta.url, main);
