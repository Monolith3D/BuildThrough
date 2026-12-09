import type { LookDocument, LookLoadStatus } from './appearance.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state-owner.js';

interface LookFields {
  LOOKDOC: LookDocument;
  _lookRecoveryDraft: LookDocument | null;
  _lookLoadStatus: LookLoadStatus;
  _lookGlobalReadDetail: string;
  _lookGlobalReadError: boolean;
  _lookGlobalStorageFallback: boolean;
  _lookRecoveryReadDetail: string;
  _lookRecoveryReadError: boolean;
  _lookStaticFallback: boolean;
  lookLocked: boolean;
  lookLoadError: unknown;
}

const owner = stateOwner<LookFields>();
export const LOOK_STATE: Readonly<LookFields> = owner.state;
export const setLook = owner.set;

const lookLoads = generation();
export function beginLookLoad(): Lease {
  return lookLoads.begin();
}
