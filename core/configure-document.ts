import { sequenceSmartObjects, type SmartObjectRecord, type TimelineGroup, type TimelineSequence } from './stage-timeline.js';
import { stepAdmissionInput, type StepAdmissionInput } from './step-admission.js';
import { FRAME_CONTEXT_KIND } from './frame-context.js';
import { isRecord } from './doc-check.js';

const CONFIGURE_SCENE_FORMAT = 'monolith-configure-scene-v1';
interface ConfigureSmartObject { stageId: string; record: SmartObjectRecord; stepOrder: string[] }
interface ConfigureSourceHashes { sequence: string; matrix: string; manifest: string }
export interface ConfigureSceneDocument {
  format: typeof CONFIGURE_SCENE_FORMAT;
  version: 1;
  dataset: string;
  _rev: number;
  sourceHashes: ConfigureSourceHashes;
  stepCount: number;
  groups: TimelineGroup[];
  roleGroup: Record<string, string>;
  objects: ConfigureSmartObject[];
  admission: Record<string, StepAdmissionInput>;
}

export function configureSceneFromSequence(sequence: TimelineSequence, identity: { dataset: string; revision: number; sourceHashes: ConfigureSourceHashes }): ConfigureSceneDocument {
  const objects = sequenceSmartObjects(sequence).filter(({ record }) => record.kind !== FRAME_CONTEXT_KIND).map(({ stageId, record }) => ({
stageId, record,
    stepOrder: (sequence.stageTimelines?.[stageId]?.segments || []).map(s => s.stepKey).filter(key => Object.hasOwn(record.stepStates, key))
}));
  const wanted = new Set(objects.flatMap(object => object.stepOrder));
  const document = {
format: CONFIGURE_SCENE_FORMAT, version: 1, dataset: identity.dataset, _rev: identity.revision,
    sourceHashes: identity.sourceHashes, stepCount: sequence.steps.length, groups: sequence.groups, roleGroup: sequence.roleGroup, objects,
    admission: Object.fromEntries(sequence.steps.filter(step => step.key && wanted.has(step.key)).map((step): [string, StepAdmissionInput] => [step.key as string, stepAdmissionInput(sequence, step)]))
};
  const snapshot: unknown = structuredClone(document);
  if (!configureSceneDocValid(snapshot)) throw new Error('Configure scene projection is invalid');
  return snapshot;
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const fields = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
const nonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

export const isConfigureScene = (source: TimelineSequence | ConfigureSceneDocument): source is ConfigureSceneDocument => 'format' in source && source.format === CONFIGURE_SCENE_FORMAT;

export function configureSceneDocValid(value: unknown): value is ConfigureSceneDocument {
  if (!isRecord(value) || !fields(value, ['format', 'version', 'dataset', '_rev', 'sourceHashes', 'stepCount', 'groups', 'roleGroup', 'objects', 'admission'])) return false;
  if (value.format !== CONFIGURE_SCENE_FORMAT || value.version !== 1 || typeof value.dataset !== 'string' || !value.dataset || !nonNegInt(value._rev) || !nonNegInt(value.stepCount)) return false;
  const hashes = value.sourceHashes;
  if (!isRecord(hashes) || !fields(hashes, ['sequence', 'matrix', 'manifest']) || !['sequence', 'matrix', 'manifest'].every(k => typeof hashes[k] === 'string' && /^[a-f0-9]{64}$/.test(hashes[k]))) return false;
  if (!Array.isArray(value.groups) || !isRecord(value.roleGroup) || !Object.values(value.roleGroup).every(g => typeof g === 'string')) return false;
  const groupIds = new Set<string>();
  for (const group of value.groups) {
    if (!isRecord(group) || typeof group.id !== 'string' || !group.id || groupIds.has(group.id)) return false;
    if ((group.members !== undefined && !strings(group.members)) || (group.parent != null && typeof group.parent !== 'string')
      || (group.cfgExclude !== undefined && typeof group.cfgExclude !== 'boolean') || (group.cfgExcludeTabs !== undefined && !strings(group.cfgExcludeTabs))) return false;
    groupIds.add(group.id);
  }
  if (!Array.isArray(value.objects) || !isRecord(value.admission)) return false;
  const targets = new Set<string>(), steps = new Set<string>();
  for (const row of value.objects) {
    if (!isRecord(row) || !fields(row, ['stageId', 'record', 'stepOrder']) || typeof row.stageId !== 'string' || !row.stageId || !strings(row.stepOrder)) return false;
    const record = row.record;
    if (!isRecord(record) || !fields(record, ['id', 'kind', 'descriptor', 'initialState', 'stepStates', 'represents'])
      || !['id', 'kind', 'descriptor', 'initialState'].every(k => typeof record[k] === 'string' && record[k])
      || (record.represents !== undefined && (!strings(record.represents) || !record.represents.length)) || !isRecord(record.stepStates)) return false;
    for (const state of Object.values(record.stepStates)) {
      if (typeof state === 'string') { if (!state) return false; }
      else if (!isRecord(state) || typeof state.state !== 'string' || !state.state || !fields(state, ['state', 'startMs', 'durationMs'])
        || ['startMs', 'durationMs'].some(k => state[k] !== undefined && (typeof state[k] !== 'number' || !Number.isFinite(state[k]) || Number(state[k]) < 0))) return false;
    }
    const target = (record.kind as string) + '|' + (record.id as string);
    if (targets.has(target) || new Set(row.stepOrder).size !== row.stepOrder.length
      || Object.keys(record.stepStates).length !== row.stepOrder.length
      || row.stepOrder.some(k => !Object.hasOwn(record.stepStates as object, k) || !Object.hasOwn(value.admission as object, k))) return false;
    targets.add(target);
    row.stepOrder.forEach(k => steps.add(k));
  }
  if (steps.size > value.stepCount || steps.size !== Object.keys(value.admission).length) return false;
  for (const input of Object.values(value.admission)) {
    if (!isRecord(input) || !fields(input, ['motionTargets', 'workTargets', 'introductionTargets', 'firstVisible', 'faceHighlights', 'scopedOperations', 'inspectionTargets', 'stateTargets'])
      || !['motionTargets', 'workTargets', 'introductionTargets', 'firstVisible'].every(k => strings(input[k]))
      || (['inspectionTargets', 'stateTargets'].some(k => k in input && !strings(input[k])))
      || !Array.isArray(input.faceHighlights) || !input.faceHighlights.every(isRecord)
      || !Array.isArray(input.scopedOperations) || !input.scopedOperations.every(isRecord)) return false;
  }
  return true;
}
