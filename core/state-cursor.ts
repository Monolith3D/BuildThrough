import { stateOwner } from './state.ts';

interface CursorFields {
  cur: number;
  t: number;
}

const owner = stateOwner<CursorFields>();
export const CURSOR_STATE: Readonly<CursorFields> = owner.state;
export const setCursor = owner.set;
