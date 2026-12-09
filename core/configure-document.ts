import { sequenceSmartObjects } from './stage-timeline.js';
import type { SmartObjectRecord, TimelineGroup, TimelineSequence } from './stage-timeline.js';
import { stepAdmissionInput } from './step-admission.js';
import type { StepAdmissionInput } from './step-admission.js';
import { FRAME_CONTEXT_KIND } from './frame-context.js';

const CONFIGURE_SCENE_FORMAT='monolith-configure-scene-v1';
interface ConfigureSmartObject { stageId:string;record:SmartObjectRecord;stepOrder:string[] }
interface ConfigureSourceHashes { sequence:string;matrix:string;manifest:string }
export interface ConfigureSceneDocument {
  format:typeof CONFIGURE_SCENE_FORMAT;
  version:1;
  dataset:string;
  _rev:number;
  sourceHashes:ConfigureSourceHashes;
  stepCount:number;
  groups:TimelineGroup[];
  roleGroup:Record<string,string>;
  objects:ConfigureSmartObject[];
  admission:Record<string,StepAdmissionInput>;
}

export function configureSceneFromSequence(sequence:TimelineSequence,identity:{dataset:string;revision:number;sourceHashes:ConfigureSourceHashes}):ConfigureSceneDocument {
  const objects=sequenceSmartObjects(sequence).filter(({record})=>record.kind!==FRAME_CONTEXT_KIND).map(({stageId,record})=>({stageId,record,
    stepOrder:(sequence.stageTimelines?.[stageId]?.segments||[]).map(segment=>segment.stepKey).filter(key=>Object.hasOwn(record.stepStates,key))}));
  const wanted=new Set(objects.flatMap(object=>object.stepOrder));
  const document={format:CONFIGURE_SCENE_FORMAT,version:1,dataset:identity.dataset,_rev:identity.revision,
    sourceHashes:identity.sourceHashes,stepCount:sequence.steps.length,groups:sequence.groups,roleGroup:sequence.roleGroup,objects,
    admission:Object.fromEntries(sequence.steps.filter(step=>step.key&&wanted.has(step.key)).map((step):[string,StepAdmissionInput]=>[step.key as string,stepAdmissionInput(sequence,step)]))};
  const snapshot:unknown=JSON.parse(JSON.stringify(document));
  if(!configureSceneDocValid(snapshot)) throw new Error('Configure scene projection is invalid');
  return snapshot;
}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const strings=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(item=>typeof item==='string');
const fields=(value:Record<string,unknown>,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));

export function isConfigureScene(source:TimelineSequence|ConfigureSceneDocument):source is ConfigureSceneDocument {
  return 'format' in source&&source.format===CONFIGURE_SCENE_FORMAT;
}

export function configureSceneDocValid(value:unknown):value is ConfigureSceneDocument {
  if(!object(value)||!fields(value,['format','version','dataset','_rev','sourceHashes','stepCount','groups','roleGroup','objects','admission'])) return false;
  if(value.format!==CONFIGURE_SCENE_FORMAT||value.version!==1||typeof value.dataset!=='string'||!value.dataset) return false;
  if(typeof value._rev!=='number'||!Number.isInteger(value._rev)||value._rev<0) return false;
  if(typeof value.stepCount!=='number'||!Number.isInteger(value.stepCount)||value.stepCount<0) return false;
  const hashes=value.sourceHashes;
  if(!object(hashes)||!fields(hashes,['sequence','matrix','manifest'])||!['sequence','matrix','manifest'].every(key=>typeof hashes[key]==='string'&&/^[a-f0-9]{64}$/.test(hashes[key]))) return false;
  if(!Array.isArray(value.groups)||!object(value.roleGroup)||!Object.values(value.roleGroup).every(group=>typeof group==='string')) return false;
  const groupIds=new Set<string>();
  for(const group of value.groups){
    if(!object(group)||typeof group.id!=='string'||!group.id||groupIds.has(group.id)) return false;
    if(group.members!==undefined&&!strings(group.members)) return false;
    if(group.parent!==undefined&&group.parent!==null&&typeof group.parent!=='string') return false;
    if(group.cfgExclude!==undefined&&typeof group.cfgExclude!=='boolean') return false;
    if(group.cfgExcludeTabs!==undefined&&!strings(group.cfgExcludeTabs)) return false;
    groupIds.add(group.id);
  }
  if(!Array.isArray(value.objects)||!object(value.admission)) return false;
  const targets=new Set<string>(),steps=new Set<string>();
  for(const row of value.objects){
    if(!object(row)||!fields(row,['stageId','record','stepOrder'])||typeof row.stageId!=='string'||!row.stageId||!strings(row.stepOrder)) return false;
    const record=row.record;
    if(!object(record)||!fields(record,['id','kind','descriptor','initialState','stepStates','represents'])) return false;
    if(!['id','kind','descriptor','initialState'].every(key=>typeof record[key]==='string'&&record[key])) return false;
    if(record.represents!==undefined&&(!strings(record.represents)||!record.represents.length)) return false;
    if(!object(record.stepStates)) return false;
    for(const state of Object.values(record.stepStates)){
      if(typeof state==='string'){ if(!state) return false; }
      else if(!object(state)||typeof state.state!=='string'||!state.state||!fields(state,['state','startMs','durationMs'])
        ||['startMs','durationMs'].some(key=>state[key]!==undefined&&(typeof state[key]!=='number'||!Number.isFinite(state[key])||Number(state[key])<0))) return false;
    }
    const target=(record.kind as string)+'|'+(record.id as string);
    if(targets.has(target)||new Set(row.stepOrder).size!==row.stepOrder.length) return false;
    if(Object.keys(record.stepStates).length!==row.stepOrder.length||row.stepOrder.some(key=>!Object.hasOwn(record.stepStates as object,key)||!Object.hasOwn(value.admission as object,key))) return false;
    targets.add(target);row.stepOrder.forEach(key=>steps.add(key));
  }
  if(steps.size>value.stepCount||steps.size!==Object.keys(value.admission).length) return false;
  for(const input of Object.values(value.admission)){
    if(!object(input)||!fields(input,['motionTargets','workTargets','introductionTargets','firstVisible','faceHighlights','scopedOperations','inspectionTargets','stateTargets'])) return false;
    if(!['motionTargets','workTargets','introductionTargets','firstVisible'].every(key=>strings(input[key]))) return false;
    if('inspectionTargets' in input&&!strings(input['inspectionTargets'])) return false;
    if('stateTargets' in input&&!strings(input['stateTargets'])) return false;
    if(!Array.isArray(input.faceHighlights)||!input.faceHighlights.every(object)||!Array.isArray(input.scopedOperations)||!input.scopedOperations.every(object)) return false;
  }
  return true;
}
