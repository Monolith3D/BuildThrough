import type { MatrixDocument } from './build-resolve.js';
import type { ProjectSizes } from './sizing.js';
import { stateOwner } from './state.js';

export interface MatrixFields {
  MAT: MatrixDocument | null;
  SIZES: ProjectSizes | null;
}

const owner = stateOwner<MatrixFields>();
export const MATRIX_STATE: Readonly<MatrixFields> = owner.state;
export const setMatrix = owner.set;
