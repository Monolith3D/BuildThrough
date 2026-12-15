import { stateOwner } from './state.js';

interface CursorFields {
  activeStage: 'start' | 'finish';
  previewVariant: number | null;
  cur: number;
  t: number;
}

const owner = stateOwner<CursorFields>();
export const CURSOR_STATE: Readonly<CursorFields> = owner.state;
export const setCursor = owner.set;
