import { spawnSync } from 'node:child_process';
import { PROJECTS_ENV, configureProjects, projectsRoots } from '../server/project_files.ts';

export const TRUNK = 'main';
export const TRUNK_REF = `origin/${TRUNK}`;

interface RunTextOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | undefined;
  timeout?: number | undefined;
  maxBuffer?: number | undefined;
  label?: string | undefined;
  tailLines?: number | undefined;
}

export function runText(command: string, args: readonly string[], options: RunTextOptions = {}): string {
  const { cwd, env, input, timeout, maxBuffer = 1 << 28, label, tailLines } = options;
  const result = spawnSync(command, args, { cwd, env, input, timeout, encoding: 'utf8', windowsHide: true, maxBuffer });
  if (result.status !== 0) {
    const name = label ?? `${command} ${args.join(' ')}`;
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim();
    const shown = tailLines ? detail.split('\n').slice(-tailLines).join('\n') : detail;
    throw new Error(tailLines ? `${name} failed (${String(result.status ?? result.signal)}):\n${shown}` : `${name} failed: ${shown}`);
  }
  return result.stdout;
}

export const gitText = (args: readonly string[], options: RunTextOptions = {}): string => runText('git', args, { label: `git ${args.join(' ')}`, ...options });

function around<T>(restore: () => void, action: () => T): T {
  let pending = false;
  try {
    const result = action();
    if (result instanceof Promise) {
      pending = true;
      return result.finally(restore) as T;
    }
    return result;
  } finally { if (!pending) restore(); }
}

export function withProjects<T>(folders: readonly string[] | null | undefined, action: () => T): T {
  if (!folders) return action();
  const before = projectsRoots();
  configureProjects(folders);
  return around(() => configureProjects(before), action);
}

export function withProjectsEnv<T>(action: () => T, folders?: readonly string[] | null): T {
  const saved = process.env[PROJECTS_ENV];
  if (folders != null) configureProjects(folders);
  return around(() => {
    if (saved === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = saved;
  }, action);
}
