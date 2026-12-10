import { stateOwner } from './state-owner.js';

interface PanelsFields {
  spreadSaved: boolean;
  spread: number;
}

const owner = stateOwner<PanelsFields>();
export const PANELS_STATE: Readonly<PanelsFields> = owner.state;
export const setPanels = owner.set;
