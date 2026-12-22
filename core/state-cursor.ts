import { stateOwner } from './state.js';

interface CursorFields {
  cur: number;
  t: number;
}

const owner = stateOwner<CursorFields>();
export const CURSOR_STATE: Readonly<CursorFields> = owner.state;
export const setCursor = owner.set;
