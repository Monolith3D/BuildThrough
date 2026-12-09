import type { BuilderSavedTree, BuilderStepClipboard, BuilderTreeRename } from './state.js';
import { stateOwner } from './state-owner.js';

interface PanelsFields {
  treeExpanded: Set<string>;
  expandedG: Set<string>;
  expandedOcc: Set<string>;
  _partsBuiltForStep: number;
  renderedSubs: string[];
  secClosed: Set<string>;
  stepGrpCollapsed: Set<string>;
  subClosed: Set<string>;
  timelineExpandedGroups: Set<string>;
  treeOptOpen: Set<string>;
  _collapsePartsOnFirstRender: boolean;
  groupsCollapsed: boolean;
  spreadSaved: boolean;
  stepRenaming: number;
  timelineLabelWidth: number;
  treeOn: boolean;
  _partsTreeByDs: Record<string,BuilderSavedTree>;
  _restoredCur: number | null;
  _restoredStepKey: string | null;
  _stepSelectionByDs: Record<string,{key?:unknown;index?:unknown}>;
  _timelineExpandedByDs: Record<string,string[]>;
  _stepClipboard: BuilderStepClipboard | null;
  occCollapsed: boolean;
  partRowLimits: Map<string,number>;
  pendingDel: string | null;
  phaseSelected?: string;
  renaming: string | null;
  spread: number;
  spreadByDs: Record<string,number>;
  stepGrpRenaming: string | null;
  treeOptRen: BuilderTreeRename | null;
}

const owner = stateOwner<PanelsFields>();
export const PANELS_STATE: Readonly<PanelsFields> = owner.state;
export const setPanels = owner.set;
