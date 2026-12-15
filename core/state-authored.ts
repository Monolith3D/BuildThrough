import type { PhaseDocument } from './phase-surfaces.js';
import type { TimelineStep } from './stage-timeline.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface AuthoredPose { start?: Record<string, number[]>; finish?: Record<string, number[]> }
interface AuthoredStep extends TimelineStep {
  visible?: string[];
  visibleStart?: string[];
  visibleFinish?: string[];
  pose?: AuthoredPose;
}
interface AuthoredGroup {
  name?: string;
  parent?: string | null;
  created?: boolean;
  cfgExclude?: boolean;
  cfgExcludeTabs?: string[];
  bomExclude?: boolean;
  screws?: boolean;
  spread?: number;
}
interface AuthoredInsert { id: string; after?: string | null; payload: TimelineStep }
interface AuthoredGeometryAppearance { slots?: Record<string, string> }
interface AuthoredGeometryMeta { description?: string; note?: string; links?: Array<{ label?: string; url?: string }> }
export interface AuthoredDocument {
  v: number;
  _rev: number;
  steps: Record<string, AuthoredStep>;
  groups: Record<string, AuthoredGroup>;
  geometryRoles: Record<string, Record<string, boolean>>;
  geometryMeta?: Record<string, AuthoredGeometryMeta>;
  geometryAppearances?: Record<string, AuthoredGeometryAppearance>;
  roleGroup: Record<string, string | null>;
  deletedKeys: Record<string, boolean>;
  inserts: AuthoredInsert[];
  _insSeq: number;
  phases?: PhaseDocument;
}
export interface AuthoredLoadStatus {
  reason: string;
  detail: string;
  recoveryAvailable: boolean;
  blocksSave?: boolean
}
interface AuthoredStats {
  steps: number;
  stepPayloads: number;
  groups: number;
  geometryRoles: number;
  geometryMeta: number;
  geometryAppearances: number;
  roleGroup: number;
  roleGroupNull: number;
  inserts: number;
  deletedKeys: number;
}
interface AuthoredApplyReport {
  loaded: AuthoredStats;
  materialized: number;
  skippedEmpty: number;
  applied: number;
  inserted: number;
  refreshedInserts: number;
  repairedInsertDeletes: number;
  repairedInsertStepOverlays: number;
  finalSteps: number;
  orphanedInserts?: number;
  migratedOrientationLinks?: number;
}

export interface AuthoredFields {
  AUTHORED: AuthoredDocument;
  _authoredRecoveryDraft: AuthoredDocument | null;
  _authoredLoadStatus: AuthoredLoadStatus;
  _authoredLoadedStats: AuthoredStats;
  _authoredApplyReport: AuthoredApplyReport;
  _authoredRecoveryReadDetail: string;
  _authoredRecoveryReadError: boolean;
  _authoredStaticFallback: boolean;
}

const owner = stateOwner<AuthoredFields>();
export const AUTHORED_STATE: Readonly<AuthoredFields> = owner.state;
export const setAuthored = owner.set;

const authoredLoads = generation();
export function beginAuthoredLoad(): Lease {
  return authoredLoads.begin();
}
