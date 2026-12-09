import type { ConfigureSceneDocument } from './configure-document.js';
import type { SequenceDocument } from './sequence-storage.js';
import type { SourceRevisions } from './builder-source-freshness.js';
import type { BuilderFreshnessGuard, BuilderSequence, BuilderSequenceLoadStatus } from './state.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state-owner.js';

export interface SequenceFields {
  BUILDER_SOURCE_REVISIONS: SourceRevisions;
  SEQ: BuilderSequence | null;
  CONFIGURE_SCENE?: ConfigureSceneDocument | null;
  seqRev: number;
  _DEF_GIDS: Set<string> | null;
  _DEF_RG: Record<string, string>;
  _seqLoadError: boolean;
  _sequenceRecoveryReadDetail: string;
  _sequenceRecoveryReadError: boolean;
  _sequenceStaticFallback: boolean;
  _builderFreshnessGuard: BuilderFreshnessGuard | null;
  _sequenceLoadStatus: BuilderSequenceLoadStatus;
  _sequenceRecoveryDraft: BuilderSequence | null;
  SEQDOC: SequenceDocument | null;
}

const owner = stateOwner<SequenceFields>();
export const SEQUENCE_STATE: Readonly<SequenceFields> = owner.state;
export const setSequence = owner.set;

export function nextSeqRev(): number {
  return setSequence('seqRev', SEQUENCE_STATE.seqRev + 1);
}

const sequenceLoads = generation();
export function beginSequenceLoad(): Lease {
  return sequenceLoads.begin();
}
