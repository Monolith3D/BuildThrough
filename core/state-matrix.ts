import type { MatrixDocument } from './build-resolve.ts';
import type { ProjectSizes } from './sizing.ts';
import { stateOwner } from './state.ts';

export interface MatrixFields {
  MAT: MatrixDocument | null;
  SIZES: ProjectSizes | null;
}

const owner = stateOwner<MatrixFields>();
export const MATRIX_STATE: Readonly<MatrixFields> = owner.state;
export const setMatrix = owner.set;
