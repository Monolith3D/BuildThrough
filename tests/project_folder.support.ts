// A project folder on disk for the tests that need one, and its registry row for those that only need the row.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DOCUMENT, PROJECT_FORMAT, newRowPaths } from '../server/project_files.ts';

type Dict = Record<string, unknown>;
const NEW = (id: string): Dict => ({ label: id, derived: { bom: true, provenance: true } });

/** The row of a project with a decision tree and no form, plus what the test adds. */
export const projectRow = (id: string, more: Dict = {}): Dict => ({ ...NEW(id), ...newRowPaths(id), ...more });

/** Writes the project folder with its `files`, named from the folder (`model/manifest.json`): text and bytes as they are, the rest as JSON. */
export function writeProject(folder: string, id: string, files: Dict = {}, registry: Dict = {}, settings: Dict = {}): string {
  for (const [name, value] of Object.entries({ [PROJECT_DOCUMENT]: { format: PROJECT_FORMAT, id, registry: { ...NEW(id), ...registry }, settings }, ...files })) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }
  return folder;
}
