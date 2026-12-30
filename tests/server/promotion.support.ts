import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach } from 'node:test';
import { parse } from '../../server/storage_json.ts';
import * as builderImport from '../../pipeline/studio_import.ts';
import { CleanRoom, kernelSkip, runGreenImport, writeBoxStep, type ImportJob } from './import_clean_room.support.ts';

export const skip = kernelSkip();
export type Dict<T = unknown> = Record<string, T>;
export const DATASET = 'generic-fixture';
export let room: CleanRoom;
export let job: ImportJob;
export let work: string;

beforeEach(async () => {
  room = new CleanRoom('builder-promotion-geometry-');
  const intake = path.join(builderImport.importConfig.INTAKE_ROOT, DATASET);
  fs.mkdirSync(intake, { recursive: true });
  await writeBoxStep(path.join(intake, 'source.step'));
  job = await runGreenImport(DATASET, room.folder(DATASET));
  work = builderImport.storedPath(job.work_dir);
});

afterEach(async () => {
  await room.close();
});

export function readJson(target: string): Dict {
  return parse(fs.readFileSync(target, 'utf8')) as Dict;
}
