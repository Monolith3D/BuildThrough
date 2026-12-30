import fs from 'node:fs';
import path from 'node:path';
import { projectStepDir } from '../core/dataset-schema.ts';
import { CAD_SOURCES_FILE, CAD_SOURCES_SCHEMA, configuredCadSourceRoot } from '../server/cad_sources.ts';
import { isObject } from '../server/json_value.ts';
import { isLfsPointer, sha256Buf } from '../server/standard_components.ts';

export {
  LIBRARY_PART_NAMES_ENV, PART_STEP_DIR, STANDARD_COMPONENTS_ENV, catalogueFile, collisionProxyPath, collisionProxyStamp,
  designFromPart, hardwarePackIndex, hardwarePackNames, hardwarePackStepFile, hardwarePackSteps, libraryPartNames,
  readCatalogue, readCollisionProxies, type CataloguePart, type CollisionProxy, type HardwarePackStep, type HardwarePackSteps,
} from '../server/standard_components.ts';

export interface PartLibraryStep { relative: string; key: string; sha256: string }

export function partLibraryStepEntries(projectDir: string, id: string, partLibrary = false): PartLibraryStep[] {
  const file = path.join(projectDir, CAD_SOURCES_FILE);
  if (!fs.existsSync(file)) {
    if (partLibrary) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} missing`);
    return [];
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE}: ${(error as Error).message}`);
  }
  if (!isObject(raw) || raw['schema'] !== CAD_SOURCES_SCHEMA || !isObject(raw['files']) || !isObject(raw['occurrences'])) throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE} schema`);
  const files = raw['files'];
  const occKeys = new Set<string>();
  const partKeys = new Set<string>();
  for (const [occId, occ] of Object.entries(raw['occurrences'])) {
    if (!isObject(occ) || typeof occ['file'] !== 'string' || !occ['file'] || (occ['part'] !== undefined && typeof occ['part'] !== 'boolean')) throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE} occurrence ${occId}`);
    occKeys.add(occ['file']);
    if (occ['part'] === true) partKeys.add(occ['file']);
  }
  if (!partLibrary && !partKeys.size) return [];
  const byRelative = new Map<string, PartLibraryStep>();
  for (const key of [...new Set([...occKeys, ...Object.keys(files)])].sort()) {
    const entry = files[key];
    if (!isObject(entry)) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} references missing file ${key}`);
    const name = typeof entry['name'] === 'string' ? entry['name'] : '';
    const sha256 = typeof entry['sha256'] === 'string' ? entry['sha256'] : '';
    if (!name || name.includes('/') || name.includes('\\') || path.basename(name) !== name || !/\.(step|stp)$/i.test(name)) throw new Error(`${projectDir}: invalid part-library STEP name ${name}`);
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`${projectDir}: invalid part-library STEP sha256 for ${key}`);
    const relative = projectStepDir(id) + name, prev = byRelative.get(relative);
    if (prev && prev.sha256 !== sha256) throw new Error(`${projectDir}: conflicting part-library STEPs for ${relative}`);
    if (!prev) byRelative.set(relative, { relative, key, sha256 });
  }
  if (partLibrary && (!byRelative.size || !occKeys.size)) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} declares no part-library STEPs`);
  return [...byRelative.values()];
}

export function readPartLibraryStep(step: PartLibraryStep, cadSourceRoot = configuredCadSourceRoot()): Buffer {
  if (!cadSourceRoot) throw new Error(`part-library STEP ${step.relative} requires JOINS_CAD_SOURCE_ROOT or STUDIO_CAD_SOURCE_ROOT`);
  const root = path.resolve(cadSourceRoot);
  const full = path.resolve(root, ...step.key.split('/'));
  if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || fs.lstatSync(full).isSymbolicLink() || !fs.statSync(full).isFile()) throw new Error(`part-library STEP missing: ${step.key}`);
  const bytes = fs.readFileSync(full);
  if (isLfsPointer(bytes)) throw new Error(`part-library STEP is an unresolved LFS pointer: ${step.key}`);
  if (sha256Buf(bytes) !== step.sha256) throw new Error(`part-library STEP sha256 mismatch for ${step.key}`);
  return bytes;
}
