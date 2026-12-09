// Shared set-up for the size playback tests (tests/server/joins_sizes*.test.ts): every offered size played from the
// one compiled sequence (server/joins/sizes.ts, core/size-recipe.ts). Each case writes its own scenario's store, so
// the cases are split across files that run side by side: the playback at every size, and the two refusals.
// No SolidCraft is started.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-sizes-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
/** The scenario's graph revision after its last write. */
export let rev = 0;
export function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
export const { isCheckedSample, loadProject, sameSample } = await import('../../server/joins/project.ts');
export const { readGraph } = await import('../../server/joins/store.ts');
export const { buildModel } = await import('../../server/joins/resolve.ts');
export const { compileGraph } = await import('../../server/joins/compile.ts');
export const { readSizeRecipe, recipeSample, referenceSample, sizePlayback } = await import('../../server/joins/sizes.ts');
export const core = await import(pathToFileURL(path.join(ROOT, 'core', 'size-recipe.js')).href) as Record<string, any>;

export type Json = Record<string, any>;
export async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as unknown as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
export const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
export const add = async (join: Json): Promise<void> => { const r = await write({ op: 'add', join }); assert.equal(r.ok, true, why(r)); };
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
