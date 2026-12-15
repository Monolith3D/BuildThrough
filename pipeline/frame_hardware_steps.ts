import path from 'node:path';
import {
  PART_STEP_DIR, catalogueFile, hardwarePackIndex, hardwarePackSteps, type HardwarePackSteps,
} from './standard_components.ts';

export {
  PART_STEP_DIR, STANDARD_COMPONENTS_ENV, catalogueFile, collisionProxyPath, collisionProxyStamp,
  designFromPart, partLibraryStepEntries, readCatalogue, readCollisionProxies, readPartLibraryStep,
  type CataloguePart, type CollisionProxy, type PartLibraryStep,
} from './standard_components.ts';
export const FRAME_HARDWARE_INDEX = PART_STEP_DIR + 'frame-hardware.json';
const BUILDER_ROOT = path.resolve(import.meta.dirname, '..');

export const frameHardwareSteps = (builderRoot = BUILDER_ROOT, packFile?: string): HardwarePackSteps =>
  hardwarePackSteps('frame-hardware', builderRoot, packFile);
export const frameHardwareIndex = hardwarePackIndex;

export function partStepFile(relative: string, builderRoot = BUILDER_ROOT): Buffer | null {
  if (!relative.startsWith(PART_STEP_DIR)) return null;
  const steps = frameHardwareSteps(builderRoot);
  if (relative === FRAME_HARDWARE_INDEX) return Buffer.from(JSON.stringify(frameHardwareIndex(steps)) + '\n', 'utf8');
  const step = steps.parts.find(item => PART_STEP_DIR + item.file === relative);
  return step ? catalogueFile(step.source, builderRoot) : null;
}
