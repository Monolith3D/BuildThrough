import type { DatasetRow } from './datasets.js';
import type { Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface ProjectFields {
  DS: DatasetRow;
  LS: string;
  LSAUTH: string;
  _manPath: string;
  dsKey: string | null;
  projKey: string;
}

const owner = stateOwner<ProjectFields>();
export const PROJECT_STATE: Readonly<ProjectFields> = owner.state;
export const setProject = owner.set;
export const currentProjectKey = () => String(PROJECT_STATE.projKey || PROJECT_STATE.DS?.project || PROJECT_STATE.dsKey || '');

export function projectLease(): Lease {
  const ds = PROJECT_STATE.DS;
  return { current: () => ds === PROJECT_STATE.DS };
}
