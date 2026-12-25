import path from 'node:path';
import { takeLock } from '../files.ts';

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export class LockBusy extends Error {}

export async function withLock<T>(lockPath: string, action: () => Promise<T> | T, timeoutMs = 3600000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (; ;) {
    const release = takeLock(lockPath);
    if (release) { try { return await action(); } finally { release(); } }
    if (Date.now() >= until) throw new LockBusy(`${path.basename(lockPath)} was held by another process for ${Math.round(timeoutMs / 1000)} s`);
    await sleep(Math.min(200, Math.max(1, until - Date.now())));
  }
}
