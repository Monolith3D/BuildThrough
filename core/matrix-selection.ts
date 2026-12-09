import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import * as domain from './matrix-selection-domain.js';
import type { MatrixConfig, MatrixRow, MatrixExclusion } from './matrix-selection-domain.js';
export type { MatrixConfig, MatrixRow } from './matrix-selection-domain.js';

export function rowSelected(row:MatrixRow,config:MatrixConfig){
  return MATRIX_STATE.MAT?domain.rowSelected(MATRIX_STATE.MAT.axes,row,config):false;
}
export function selectedMatrixRows(config?:MatrixConfig):MatrixRow[]{
  return domain.selectedMatrixRows(MATRIX_STATE.MAT,config||CONFIGURATION_STATE.treeCfg||{});
}
export function selectedOccurrenceIds(config?:MatrixConfig){
  return domain.selectedOccurrenceIds(MATRIX_STATE.MAT,config||CONFIGURATION_STATE.treeCfg||{});
}
export function matrixExclusion(config?:MatrixConfig):MatrixExclusion{
  return domain.matrixExclusion(MATRIX_STATE.MAT,config||CONFIGURATION_STATE.treeCfg||{});
}
