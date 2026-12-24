import * as corePlacement from '../core/placement.js';
import { errorText, InputError } from '../server/errors.ts';
import type { Mat } from '../server/numeric.ts';
import { isObject, numberValueOf } from '../server/json_value.ts';
import { rowsOf } from '../server/joins/vec.ts';
import { isNumber } from '../server/storage_json.ts';

export const VERSION = 1;
export const MATRIX_EPS = 1e-9;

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
