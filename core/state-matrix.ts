import type { MatrixDocument } from './build-resolve.js';
import { stateOwner } from './state-owner.js';

export interface MatrixFields {
  MAT: MatrixDocument | null;
}

const owner = stateOwner<MatrixFields>();
export const MATRIX_STATE: Readonly<MatrixFields> = owner.state;
export const setMatrix = owner.set;
