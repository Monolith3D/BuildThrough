import * as corePlacement from '../core/placement.ts';
import { errorText, InputError } from './errors.ts';
import type { Mat } from './numeric.ts';
import { isObject, numberValueOf } from './json_value.ts';
import { rowsOf } from './joins/vec.ts';
import { isNumber } from './storage_json.ts';

const unboxMatrix = (v: unknown): unknown => Array.isArray(v) && v.every(i => isNumber(i) || typeof i === 'boolean') ? v.map(numberValueOf) : v;
const unboxPart = (part: Record<string, unknown>): corePlacement.PlacementPart => {
  const copy: Record<string, unknown> = { ...part };
  if (Object.hasOwn(part, 'm')) copy.m = unboxMatrix(part.m);
  if (Object.hasOwn(part, 'meshFrame') && isObject(part.meshFrame)) copy.meshFrame = { ...part.meshFrame, matrixMm: unboxMatrix(part.meshFrame.matrixMm) };
  return copy;
};
const asInput = <T>(fn: () => T): T => { try { return fn(); } catch (e) { throw new InputError(errorText(e)); } };

export const rigidMatrix = (value: unknown): Mat => rowsOf(asInput(() => corePlacement.rigidMatrix(unboxMatrix(value))));
export const meshFrameMatrix = (part: Record<string, unknown>): Mat => rowsOf(asInput(() => corePlacement.meshFrameMatrix(unboxPart(part))));
export const effectiveMatrixMm = (part: Record<string, unknown>): Mat => rowsOf(asInput(() => corePlacement.effectiveMatrixMm(unboxPart(part))));
