import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const UV_FS_O_EXLOCK = 0x10000000;
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const busy = (error: unknown): boolean => ['EBUSY', 'EPERM', 'EACCES', 'EEXIST'].includes(String((error as NodeJS.ErrnoException)?.code));

export class LockBusy extends Error {}

export function tryLock(lockPath: string): (() => void) | null {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (WINDOWS) {
    try {
      const fd = fs.openSync(lockPath, fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK);
      try { fs.ftruncateSync(fd); fs.writeSync(fd, String(process.pid)); } catch { /* the lock is the handle, the pid only informs */ }
      let held = true;
      return () => { if (held) { held = false; try { fs.closeSync(fd); } catch { /* closed */ } } };
    } catch (error) {
      if (busy(error)) return null;
      throw error;
    }
  }
  const owner = `${lockPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(owner, String(process.pid));
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.linkSync(owner, lockPath);
        let held = true;
        return () => { if (held) { held = false; try { fs.unlinkSync(lockPath); } catch { /* gone */ } } };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const holder = Number(fs.readFileSync(lockPath, 'utf8'));
        let alive = false;
        try { if (holder) { process.kill(holder, 0); alive = true; } } catch { alive = false; }
        if (alive) return null;
        const aside = `${lockPath}.stale.${crypto.randomBytes(4).toString('hex')}`;
        try { fs.renameSync(lockPath, aside); } catch { continue; }
        if (Number(fs.readFileSync(aside, 'utf8')) === holder) fs.unlinkSync(aside);
        else try { fs.linkSync(aside, lockPath); fs.unlinkSync(aside); } catch { /* another owner took it */ }
      }
    }
    return null;
  } finally {
    try { fs.unlinkSync(owner); } catch { /* gone */ }
  }
}

export async function withLock<T>(lockPath: string, action: () => Promise<T> | T, timeoutMs = 3600000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const release = tryLock(lockPath);
    if (release) {
      try { return await action(); } finally { release(); }
    }
    if (Date.now() >= until) throw new LockBusy(`${path.basename(lockPath)} was held by another process for ${Math.round(timeoutMs / 1000)} s`);
    await sleep(Math.min(200, Math.max(1, until - Date.now())));
  }
}

export function admit(name: string): (() => void) | null {
  return tryLock(path.join(os.tmpdir(), 'monolith-joins', `${name}.lock`));
}
