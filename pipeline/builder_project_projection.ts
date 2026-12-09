import { isObject } from '../server/json_value.ts';
import { deepCopy } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

export const VERSION = 1;
const PUBLIC_FIELDS = ['geometryRoles', 'geometryMeta', 'geometryAppearances', 'phases'];

function sourceRevision(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function projectAuthoredDoc(authored: unknown, dataset = ''): Dict {
  const source = isObject(authored) ? authored : {};
  const document: Dict = { version: VERSION, dataset: String(dataset || ''), sourceRevision: sourceRevision(source._rev) };
  for (const field of PUBLIC_FIELDS) {
    const value = source[field];
    document[field] = isObject(value) ? deepCopy(value) : {};
  }
  return document;
}
