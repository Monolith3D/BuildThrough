import { PANELS_STATE } from './state-panels.js';
import { MODEL_STATE } from './state-model.js';

function cellSpread(){
  return PANELS_STATE.spread;
}

export function positionCells(){
  const n = MODEL_STATE.cells.length;
  const spread = cellSpread();
  for(let i = 0; i < n; i++){
    const c = MODEL_STATE.cells[i];
    if(c && c.group) c.group.position.x = (i - (n - 1) / 2) * spread;
  }
}
