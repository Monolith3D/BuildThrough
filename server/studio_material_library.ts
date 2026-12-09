import fs from 'node:fs';
import { storedText } from './json_value.ts';
import { InputError } from './errors.ts';
import { readText } from './files.ts';
import { JsonFloat, copyObject, objectKeys, parse, setKey } from './storage_json.ts';
import type { JsonObject } from './storage_json.ts';

type Dict = Record<string, unknown>;

export const MATERIAL_ID_RE = /^n:[a-z0-9]+(?:-[a-z0-9]+)*$/;

function lookSkeleton(): JsonObject {
  return {
    version: 2,
    _rev: 0,
    exposure: new JsonFloat(1.0),
    env: new JsonFloat(1.0),
    mats: {},
    materialNames: {},
    light: {},
    lightV: 10,
    matV: 7,
  };
}

export function loadLibraryDoc(target: string): Dict {
  const raw = fs.existsSync(target) ? parse(readText(target)) as Dict : lookSkeleton();
  const doc = copyObject(raw);
  const defaults = lookSkeleton();
  for (const key of objectKeys(defaults)) if (!Object.hasOwn(doc, key)) setKey(doc, key, defaults[key]);
  return doc;
}

export function validateBindingTargets(bindings: Dict, materialIds: Iterable<string>): void {
  const available = new Set(materialIds);
  for (const sourceId of objectKeys(bindings)) {
    const target = bindings[sourceId];
    if (!MATERIAL_ID_RE.test(sourceId)) throw new InputError(`invalid imported material id: ${sourceId}`);
    if (typeof target !== 'string' || !available.has(target)) throw new InputError(`unknown Builder material: ${storedText(target)}`);
  }
}
