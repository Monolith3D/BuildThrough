import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runCli } from '../server/cli_args.ts';
import { trimText } from '../server/text.ts';
import { OperationError } from '../server/errors.ts';
import { copyWithTimes, isFile, isInside, resolvePath, samePath, WINDOWS } from '../server/files.ts';
import { gitExecutable } from './check_repository.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const REPOSITORY_HOOK = '.githooks/pre-commit';
const CHAIN_MARKER = '# monolith-builder-pre-commit-chain';
const CHAIN_TARGET_PREFIX = '# monolith-builder-pre-commit-target: ';
const CHAINED_HOOK = 'pre-commit.chained';

type ChainedTarget = { kind: 'local' } | { kind: 'repo'; rel: string } | { kind: 'abs'; path: string };

function shQuote(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new OperationError(`unsupported characters in hook path: ${value}`);
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function parseChainedTarget(script: string): ChainedTarget | null {
  const line = script.split('\n').find(row => row.startsWith(CHAIN_TARGET_PREFIX));
  if (!line) return null;
  try {
    const raw = JSON.parse(line.slice(CHAIN_TARGET_PREFIX.length)) as Partial<ChainedTarget>;
    if (raw.kind === 'local') return { kind: 'local' };
    if (raw.kind === 'repo' && typeof raw.rel === 'string' && raw.rel) return { kind: 'repo', rel: raw.rel };
    if (raw.kind === 'abs' && typeof raw.path === 'string' && raw.path) return { kind: 'abs', path: raw.path };
  } catch {
    return null;
  }
  return null;
}

function chainedHookScript(relHook: string, target: ChainedTarget = { kind: 'local' }): string {
  const lines = [
    '#!/bin/sh',
    `${CHAIN_MARKER}: runs the preserved repository hook, then Builder's ${REPOSITORY_HOOK}.`,
    `${CHAIN_TARGET_PREFIX}${JSON.stringify(target)}`,
    'set -eu',
    'top=$(git rev-parse --show-toplevel)',
  ];
  if (target.kind === 'local') {
    lines.push(
      'hooks_dir=$(dirname "$0")',
      `chained_hook="$hooks_dir/${CHAINED_HOOK}"`,
    );
  } else if (target.kind === 'repo') {
    lines.push(`chained_hook="$top/"${shQuote(target.rel)}`);
  } else {
    lines.push(`chained_hook=${shQuote(target.path)}`);
  }
  lines.push(
    'if [ -x "$chained_hook" ]; then',
    '  "$chained_hook" "$@"',
    'fi',
    `builder_hook="$top/"${shQuote(relHook)}`,
    'if [ -f "$builder_hook" ]; then',
    '  sh "$builder_hook" "$@"',
    'fi',
    '',
  );
  return lines.join('\n');
}

export class CalledProcessError extends Error {
  readonly returncode: number;
  readonly stderr: string;
  constructor(command: string[], returncode: number, stderr: string) {
    super(`${command.join(' ')} exited with status ${returncode}`);
    this.returncode = returncode;
    this.stderr = stderr;
  }
}

function git(root: string, args: string[], check = true): { stdout: string; returncode: number } {
  const executable = gitExecutable();
  const result = spawnSync(executable, args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 2 ** 30 });
  if (result.error) throw result.error;
  const returncode = result.status ?? -1;
  const stdout = result.stdout.replace(/\r\n?/g, '\n');
  if (check && returncode !== 0) throw new CalledProcessError([executable, ...args], returncode, result.stderr);
  return { stdout, returncode };
}

export function install(root: string = ROOT, options: { chain?: boolean } = {}): string {
  const topRaw = trimText(git(root, ['rev-parse', '--show-toplevel']).stdout);
  const resolved = resolvePath(topRaw);
  const nested = !samePath(resolved, resolvePath(root));
  if (nested && !isInside(root, resolved)) {
    throw new OperationError('Git hook installation must run from the Builder repository');
  }
  const hook = path.join(root, ...REPOSITORY_HOOK.split('/'));
  if (!isFile(hook)) throw new OperationError(`missing repository hook: ${REPOSITORY_HOOK}`);
  const resolveHooksDir = (): string => {
    const raw = trimText(git(root, ['rev-parse', '--git-path', 'hooks']).stdout);
    return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
  };
  const configured = trimText(git(root, ['config', '--local', '--get', 'core.hooksPath'], false).stdout);
  const activeHooksDir = resolveHooksDir();
  const activeHook = path.join(activeHooksDir, 'pre-commit');
  const existing = isFile(activeHook) ? fs.readFileSync(activeHook) : null;
  const alreadyChained = existing !== null && existing.toString('utf8').includes(CHAIN_MARKER);
  const differentHook = existing !== null && !existing.equals(fs.readFileSync(hook));
  const shouldChain = alreadyChained || (differentHook && options.chain === true);
  if (nested && differentHook && !shouldChain) {
    throw new OperationError(`another pre-commit hook is installed in ${activeHooksDir}: pass --chain to run ${REPOSITORY_HOOK} alongside it instead of replacing it`);
  }
  const relRoot = path.relative(resolved, resolvePath(root)).split(path.sep).join('/');
  const relHook = relRoot ? `${relRoot}/${REPOSITORY_HOOK}` : REPOSITORY_HOOK;
  if (shouldChain && /[\0\r\n]/.test(relHook)) {
    throw new OperationError(`unsupported characters in hook path: ${relHook}`);
  }
  if (configured) git(root, ['config', '--local', '--unset-all', 'core.hooksPath']);
  const hooksDir = configured ? resolveHooksDir() : activeHooksDir;
  fs.mkdirSync(hooksDir, { recursive: true });
  const installedHook = path.join(hooksDir, 'pre-commit');
  if (shouldChain) {
    const chainedPath = path.join(hooksDir, CHAINED_HOOK);
    const priorChained = path.join(activeHooksDir, CHAINED_HOOK);
    let target: ChainedTarget = { kind: 'local' };
    if (!alreadyChained && existing !== null) {
      if (samePath(activeHooksDir, hooksDir)) {
        copyWithTimes(activeHook, chainedPath);
        if (!WINDOWS) fs.chmodSync(chainedPath, fs.statSync(chainedPath).mode | 0o111);
      } else {
        const logicalTop = path.resolve(topRaw);
        const logicalHook = configured
          ? path.resolve(logicalTop, configured, 'pre-commit')
          : path.resolve(activeHook);
        const relToTop = path.relative(logicalTop, logicalHook);
        target = relToTop && !relToTop.startsWith('..') && !path.isAbsolute(relToTop)
          ? { kind: 'repo', rel: relToTop.split(path.sep).join('/') }
          : { kind: 'abs', path: logicalHook.split(path.sep).join('/') };
      }
    } else if (alreadyChained) {
      target = parseChainedTarget(existing.toString('utf8')) ?? { kind: 'local' };
      if (target.kind === 'local' && !samePath(activeHooksDir, hooksDir) && isFile(priorChained)) {
        copyWithTimes(priorChained, chainedPath);
        if (!WINDOWS) fs.chmodSync(chainedPath, fs.statSync(chainedPath).mode | 0o111);
      }
    }
    fs.writeFileSync(installedHook, chainedHookScript(relHook, target), 'utf8');
    if (!WINDOWS) fs.chmodSync(installedHook, 0o755);
  } else {
    copyWithTimes(hook, installedHook);
    if (!WINDOWS) fs.chmodSync(installedHook, fs.statSync(installedHook).mode | 0o111);
  }
  return hooksDir;
}

export function main(argv: string[] = []): number {
  const chain = argv.includes('--chain');
  const unknown = argv.filter(arg => arg !== '--chain');
  if (unknown.length) throw new OperationError(`unknown argument: ${unknown.join(' ')}`);
  const hooksDir = install(ROOT, { chain });
  console.log(`Git safety hook installed in ${hooksDir}`);
  return 0;
}

runCli(import.meta.url, main);
