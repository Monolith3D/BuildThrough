import path from 'node:path';
import { FileNotFoundError, OperationError } from '../server/errors.ts';
import { pathText, readText } from '../server/files.ts';
import { isObject } from '../server/json_value.ts';
import { InvalidJsonError, parse } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

export const HERE = path.resolve(import.meta.dirname);
const PROFILE_PATH = path.join(HERE, 'standards_profile.json');

export class StandardsProfileError extends OperationError {}

export function loadProfile(target: string = PROFILE_PATH): Dict {
  let document: unknown;
  try {
    document = parse(readText(target));
  } catch (error) {
    if (error instanceof FileNotFoundError) throw new StandardsProfileError(`standards profile missing: ${pathText(target)}`);
    if (error instanceof InvalidJsonError) {
      throw new StandardsProfileError(`standards profile is not valid JSON: ${pathText(target)}: ${error.message}`);
    }
    throw error;
  }
  if (!isObject(document)) throw new StandardsProfileError('standards profile root must be an object');
  return document;
}
