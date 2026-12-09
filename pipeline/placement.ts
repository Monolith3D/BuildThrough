import { InputError } from '../server/errors.ts';
import { det3, identity4, matmul } from '../server/numeric.ts';
import type { Mat } from '../server/numeric.ts';
import { isObject, numberValueOf } from '../server/json_value.ts';
import { isNumber } from '../server/storage_json.ts';
import { numAt } from '../server/checked.ts';

export const VERSION = 1;
export const MATRIX_EPS = 1e-9;
export const DERIVATION = 'rigid-mesh-registration-v1';

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= MATRIX_EPS;
}

export function rigidMatrix(value: unknown): Mat {
  if (!Array.isArray(value) || value.length !== 16 || !value.every(item => isNumber(item) || typeof item === 'boolean') || !value.every(item => Number.isFinite(numberValueOf(item)))) {
    throw new InputError('expected a finite 16-element occurrence matrix');
  }
  const flat = value.map(item => numberValueOf(item));
  const matrix = [0, 1, 2, 3].map(row => flat.slice(row * 4, row * 4 + 4));
  const rotation = matrix.slice(0, 3).map(row => row.slice(0, 3));
  const transpose = [0, 1, 2].map(row => [0, 1, 2].map(column => numAt(flat, column * 4 + row)));
  const product = matmul(rotation, transpose);
  const orthonormal = product.every((row, i) => row.every((cell, j) => close(cell, i === j ? 1 : 0)));
  if (!(close(numAt(flat, 12), 0) && close(numAt(flat, 13), 0) && close(numAt(flat, 14), 0) && close(numAt(flat, 15), 1))
    || !orthonormal || Math.abs(det3(rotation) - 1) > MATRIX_EPS) {
    throw new InputError('occurrence matrix is not a proper rigid transform');
  }
  return matrix;
}

export function meshFrameMatrix(part: Record<string, unknown>): Mat {
  if (!Object.hasOwn(part, 'meshFrame')) return identity4();
  const frame = part.meshFrame;
  if (!isObject(frame) || typeof frame.schemaVersion !== 'number' || !Number.isInteger(frame.schemaVersion) || frame.schemaVersion !== VERSION) {
    throw new InputError('unsupported mesh-frame version');
  }
  if (frame.derivation !== DERIVATION) throw new InputError('unsupported mesh-frame derivation');
  if (!part.geomId || frame.geometryId !== part.geomId) throw new InputError('mesh frame is bound to a different geometry identity');
  for (const key of ['geometryHash', 'referenceHash']) {
    const value = frame[key];
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new InputError('mesh frame requires pinned geometry/reference hashes');
  }
  return rigidMatrix(frame.matrixMm);
}

export function effectiveMatrixMm(part: Record<string, unknown>): Mat {
  const source = rigidMatrix(part.m).map((row, index) => {
    const copy = [...row];
    if (index < 3) copy[3] = numAt(copy, 3) * 10.0;
    return copy;
  });
  return matmul(source, meshFrameMatrix(part));
}
