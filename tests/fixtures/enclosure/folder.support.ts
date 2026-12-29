// The folder of the enclosure project, written by build.ts while the tests run: once for a whole run of
// scripts/run_js_tests.ts, whose shared folder goes when the run ends, and once for a test file that runs by itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function written(): Promise<string> {
  const run = process.env['STUDIO_TEST_SHARED_DIR'], shared = run && path.join(run, 'enclosure');
  if (shared && fs.existsSync(shared)) return shared;
  const own = fs.mkdtempSync(path.join(run || os.tmpdir(), 'enclosure-'));
  if (!run) process.once('exit', () => {
    try {
      fs.rmSync(own, { recursive: true, force: true });
    } catch {}
  });
  (await import('./build.ts')).writeEnclosure(own);
  if (!shared) return own;
  // Files that start together each write one, all alike. The first to give it the shared name serves the later files.
  try {
    fs.renameSync(own, shared);
    return shared;
  } catch {
    return own;
  }
}

export const ENCLOSURE_DIR = await written();
