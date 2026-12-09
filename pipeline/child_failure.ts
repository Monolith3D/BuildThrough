import type { SpawnSyncReturns } from 'node:child_process';

type ChildResult = Pick<SpawnSyncReturns<string>, 'status' | 'stderr'> & { signal?: NodeJS.Signals | null | undefined; error?: Error | undefined };

export function childFailure(result: ChildResult, what: string): string | null {
  const stderr = String(result.stderr ?? '').trim();
  const tail = stderr ? `: ${stderr.slice(-2000)}` : ' (nothing on stderr)';
  if (result.error) return `${what} could not finish (${(result.error as NodeJS.ErrnoException).code ?? result.error.name}: ${result.error.message})${tail}`;
  if (result.signal) return `${what} was killed by ${result.signal}${tail}`;
  if (result.status === null) return `${what} ended without an exit status${tail}`;
  if (result.status !== 0) return `${what} exited with status ${result.status}${tail}`;
  return null;
}
