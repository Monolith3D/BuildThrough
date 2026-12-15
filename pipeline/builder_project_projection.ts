import { isObject } from '../server/json_value.ts';
import { deepCopy } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
export const VERSION = 1;
const PUBLIC_FIELDS = ['geometryRoles', 'geometryMeta', 'geometryAppearances', 'phases'];

export function projectAuthoredDoc(authored: unknown, dataset = ''): Dict {
  const source = isObject(authored) ? authored : {};
  const rev = typeof source._rev === 'number' && Number.isInteger(source._rev) && source._rev >= 0 ? source._rev : 0;
  const document: Dict = { version: VERSION, dataset: String(dataset || ''), sourceRevision: rev };
  for (const field of PUBLIC_FIELDS) document[field] = isObject(source[field]) ? deepCopy(source[field]) : {};
  return document;
}
