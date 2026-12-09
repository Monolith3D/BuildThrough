import type { BuilderOperationMode, BuilderOperationSelection } from './state.js';
import { stateOwner } from './state-owner.js';

interface SelectionFields {
  timelineTargets: Set<string>;
  SEL: Set<string>;
  inspectVis: Map<string,'show'|'hide'>;
  visGroupOrder: string[];
  visOrder: string[];
  _selStart: number;
  activeScopedOperationId: string;
  facePaintOn: boolean;
  _operationMode: BuilderOperationMode | null;
  _selKey: string | null;
  faceHighlightColor: string;
  hotGroup: string | null;
  lastClick: string | null;
  lastGroupClick: string | null;
  operationSelection: BuilderOperationSelection | null;
}

const owner = stateOwner<SelectionFields>();
export const setSelection = owner.set;
