// Shared set-up for the camera continuity tests (tests/server/frames_camera_continuity*.test.ts): the checkout and
// data roots, the released guides' sequences (tests/released.support.ts), and two turns. The two cases that boot the
// multi-build rig several times each have a file of their own, so they run beside the rest.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Quat } from '../../server/frames/camera_path.ts';
import { released, releasedFile } from '../released.support.ts';

export const root = resolve(process.env.STUDIO_ROOT_FOR_TESTS || join(import.meta.dirname, '../..'));
export const dataRoot = resolve(process.env.STUDIO_DATA_ROOT || root);
export const { resolveStepFocus } = await import(pathToFileURL(join(root, 'core', 'view-link.js')).href) as { resolveStepFocus: (steps: unknown[], index: number) => string[] };
export const level: Quat = [0, 0, 0, 1];
export const quarter: Quat = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
/** A released guide's sequence file, and why the cases that play it skip here, or false. Its project becomes this process's. */
export function releasedSequence(dataset: string): { file: string; skip: string | false } {
  const skip = released(dataset);
  return { file: skip ? '' : releasedFile(`variants/_sequence/${dataset}.json`), skip };
}
