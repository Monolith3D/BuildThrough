// Where the look of the joins tools writes its frames: STUDIO_RENDER_DIR, or a folder in the system temporary directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { renderRoot } from '../../server/joins/render.ts';

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'frames-checkout-paths-')));
after(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

/** Runs body with the named variables set (undefined removes one), then restores them. */
async function withEnv(values: Record<string, string | undefined>, body: () => unknown): Promise<void> {
  const saved = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  const apply = (from: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(from)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  apply(values);
  try { await body(); } finally { apply(saved); }
}

test('frames go to STUDIO_RENDER_DIR, or to monolith-studio/joins-render in the system temporary directory (a folder other tools read, kept)', async () => {
  const fallback = path.join(os.tmpdir(), 'monolith-studio', 'joins-render');
  for (const unset of [undefined, '', '   ']) await withEnv({ STUDIO_RENDER_DIR: unset }, () => assert.equal(renderRoot(), fallback, JSON.stringify(unset)));
  const chosen = path.join(scratch, 'frames-out');
  await withEnv({ STUDIO_RENDER_DIR: chosen }, () => assert.equal(renderRoot(), chosen));
  await withEnv({ STUDIO_RENDER_DIR: `  ${chosen}  ` }, () => assert.equal(renderRoot(), chosen));
  const cwd = process.cwd();
  try {
    process.chdir(scratch);
    await withEnv({ STUDIO_RENDER_DIR: 'relative-out' }, () => assert.equal(renderRoot(), path.join(scratch, 'relative-out')));
  } finally { process.chdir(cwd); }
});
