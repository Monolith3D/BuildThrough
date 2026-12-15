import { MEMBER_JOIN, MEMBER_LIMIT } from './member-ids.js';
import { DATASETS, type DatasetRow } from './datasets.js';
import { at, must } from './checked.js';
import type { BuildConfig } from './build-lanes.js';
import { selectedOccurrenceIds } from './matrix-selection-domain.js';
import type { MatrixDocument } from './matrix-document.js';
import { childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireRecord, requireString, requireStringArray } from './doc-check.js';

export { MEMBER_JOIN, MEMBER_LIMIT, parseMemberIds } from './member-ids.js';
export const NAMESPACE_JOIN = '::';
export const COMPOSITION_RULES_SCHEMA_VERSION = 1;
export const COMPOSITION_RULES_FILE = 'composition.json';
export const COMPOSITION_RULES_LABEL = 'Project composition rules';

const OCCURRENCE_ACTIONS=['add','replace','reuse','remove','modify'] as const;
const TARGET_MATCH_MODES=['all','active'] as const;
const SEAT_AXES=['x','y','z'] as const;
const SEAT_ANCHORS=['min','center','max'] as const;

export type OccurrenceAction=typeof OCCURRENCE_ACTIONS[number];
export type OccurrenceStatus='active'|'removed'|'replaced'|'modified'|'reused-alias';
export type TargetMatchMode=typeof TARGET_MATCH_MODES[number];
export type SeatAxis=typeof SEAT_AXES[number];
export type SeatAnchor=typeof SEAT_ANCHORS[number];
export type CompositionConflictCode=
  'duplicate-member'|'missing-prerequisite'|'dependency-cycle'|'ambiguous-target'|'missing-target'|
  'competing-replacement'|'incompatible-actions'|'placement-conflict'|'competing-modification'|'duplicate-occurrence';

export interface OccurrenceTarget {
  project?:string;
  occurrenceId:string;
}

export interface CompositionDimensionConstraint {
  min?:number;
  max?:number;
  equals?:number;
}

export interface CompositionPrerequisite {
  project?:string;
  capability?:string;
  config?:Record<string,string[]>;
  dimensions?:Record<string,CompositionDimensionConstraint>;
  reason?:string;
}

export interface CompositionPlacement {
  matrix?:readonly number[];
  delta?:readonly [number,number,number];
  frame?:string;
  location?:string;
}

export interface CompositionInteractionRule {
  id:string;
  sourceProject:string;
  action:OccurrenceAction;
  when?:Record<string,string[]>;
  sourceWhen?:Record<string,string[]>;
  target?:OccurrenceTarget;
  targets?:readonly OccurrenceTarget[];
  match?:TargetMatchMode;
  sourceOccurrences?:readonly string[];
  replacementOccurrences?:readonly string[];
  placement?:CompositionPlacement;
  location?:string;
  installationSlot?:string;
  properties?:Record<string,unknown>;
  reference?:boolean;
  reason?:string;
}

export interface CompositionUnsupportedRule {
  id:string;
  when?:Record<string,string[]>;
  sourceWhen?:Record<string,string[]>;
  dimensions?:Record<string,CompositionDimensionConstraint>;
  reason:string;
}

export interface CompositionBounds {
  min:readonly [number,number,number];
  max:readonly [number,number,number];
}

export interface CompositionSeatGroup {
  anchor:SeatAnchor;
  occurrences?:readonly string[];
  match?:readonly string[];
}

export interface CompositionSeatSpan {
  axis:SeatAxis;
  minLengthMm?:number;
  maxLengthMm?:number;
  groups?:readonly CompositionSeatGroup[];
}

export interface CompositionSeatRule {
  id:string;
  when?:Record<string,string[]>;
  sourceWhen?:Record<string,string[]>;
  target?:OccurrenceTarget;
  targets?:readonly OccurrenceTarget[];
  match?:TargetMatchMode;
  sourceOccurrence?:string;
  referenceBounds?:CompositionBounds;
  toleranceMm?:number;
  span?:CompositionSeatSpan;
  reason?:string;
}

export interface CompositionRulesDocument {
  schemaVersion:number;
  project:string;
  requires?:readonly CompositionPrerequisite[];
  unsupported?:readonly CompositionUnsupportedRule[];
  referenceOccurrences?:readonly string[];
  seats?:readonly CompositionSeatRule[];
  interactions?:readonly CompositionInteractionRule[];
  partCompatibility?:Readonly<Record<string,string>>;
}

export interface CompositionSequenceLike {
  groups?:readonly {id?:string;members?:readonly string[];bomExclude?:boolean}[];
}

export interface CompositionManifestPartLike {
  occId?:string;
  comp?:string;
  name?:string;
  componentId?:string;
  geomId?:string;
  path?:string;
  rel?:readonly string[];
  m?:readonly number[];
  c?:readonly number[];
}

export type CompositionManifestLike=Readonly<Record<string,{parts?:readonly CompositionManifestPartLike[]}>>;

export interface CompositionMemberInput {
  project:string;
  sourceProject?:string;
  role:'owner'|'contributor';
  section?:string;
  config:BuildConfig;
  size?:Readonly<Record<string,number>>|null;
  matrix?:Pick<MatrixDocument,'axes'|'rows'>|null;
  manifest?:CompositionManifestLike|null;
  sequence?:CompositionSequenceLike|null;
  occurrences?:Iterable<string>;
  excludedOccurrences?:Iterable<string>;
  referenceOccurrences?:Iterable<string>;
  rules?:CompositionRulesDocument|null;
  provides?:readonly string[];
  mounts?:readonly string[];
  dependsOn?:readonly string[];
  seat?:{valid:boolean;reason?:string;frame?:string;matrix?:readonly number[]};
}

export interface PhysicalBuildInput {
  owner:string;
  members:readonly CompositionMemberInput[];
  interactions?:readonly CompositionInteractionRule[];
}

export interface OccurrenceProvenance {
  ruleId:string;
  sourceProject:string;
  action:OccurrenceAction;
  reason?:string;
}

export interface ResolvedOccurrence {
  qualifiedId:string;
  occurrenceId:string;
  originProject:string;
  section:string;
  status:OccurrenceStatus;
  action:'keep'|OccurrenceAction;
  location:string;
  installationSlot?:string;
  componentId?:string;
  geomId?:string;
  partName?:string;
  placement?:CompositionPlacement;
  properties:Record<string,unknown>;
  reference:boolean;
  reusedBy:string[];
  replacedBy:string[];
  replaces:string[];
  modifiedBy:string[];
  provenance:OccurrenceProvenance[];
}

export interface CompositionConflict {
  code:CompositionConflictCode;
  message:string;
  target?:string;
  projects:string[];
  ruleIds:string[];
}

export interface CompositionUnsupported {
  id:string;
  project:string;
  reason:string;
}

export interface ResolvedSeat {
  ruleId:string;
  project:string;
  targetProject:string;
  targetOccurrenceId:string;
  targetQualifiedId:string;
  sourceOccurrenceId?:string;
  referenceBounds?:CompositionBounds;
  toleranceMm?:number;
  span?:CompositionSeatSpan;
  reason?:string;
}

export interface ProjectOccurrenceProjection {
  project:string;
  section:string;
  active:Set<string>;
  purchasable:Set<string>;
  excluded:Set<string>;
  reused:Set<string>;
  modified:Map<string,CompositionPlacement>;
  seat?:ResolvedSeat;
}

export interface ResolvedPhysicalBuild {
  owner:string;
  ok:boolean;
  members:string[];
  occurrences:ResolvedOccurrence[];
  activeOccurrences:ResolvedOccurrence[];
  purchasableOccurrences:ResolvedOccurrence[];
  changes:{
    added:ResolvedOccurrence[];
    replaced:ResolvedOccurrence[];
    reused:ResolvedOccurrence[];
    removed:ResolvedOccurrence[];
    modified:ResolvedOccurrence[];
  };
  conflicts:CompositionConflict[];
  unsupported:CompositionUnsupported[];
  byProject:Map<string,ProjectOccurrenceProjection>;
  partCompatibility:Record<string,string>;
}

export const formatMemberIds = (ids: readonly string[]): string => ids.join(MEMBER_JOIN);
export function parseMemberCodes(segment: string, expected: number): string[] | null {
  const raw = String(segment || '').trim();
  if (!raw || !Number.isInteger(expected) || expected < 1) return null;
  const codes = raw.split(MEMBER_JOIN);
  return codes.length === expected && codes.every(Boolean) ? codes : null;
}
export const formatMemberCodes = (codes: readonly string[]): string => codes.join(MEMBER_JOIN);
export const isComposedSegment = (segment: string): boolean => String(segment || '').includes(MEMBER_JOIN);
export const qualifyId = (project: string, id: string, owner: string): string => !project || project === owner ? id : project + NAMESPACE_JOIN + id;
export function splitQualifiedId(id: string, owner = ''): { project: string; id: string } {
  const raw = String(id || ''), i = raw.indexOf(NAMESPACE_JOIN);
  return i <= 0 ? { project: owner, id: raw } : { project: raw.slice(0, i), id: raw.slice(i + NAMESPACE_JOIN.length) };
}

interface CompositionMember {
  id: string;
  ds: DatasetRow;
  role: 'owner' | 'contributor';
  provides: string[];
  mounts: string[]
}
export type CompositionResult = { composition: { id: string; owner: string; members: CompositionMember[] }; refusal?: undefined } | { refusal: string; member: string; composition?: undefined };
interface CompositionAvailability { available?: (id: string) => boolean; reason?: (id: string) => string }

const caps = (row: DatasetRow | undefined, field: 'provides' | 'mounts'): string[] => Array.isArray(row?.compose?.[field]) ? row.compose[field] : [];

export function resolveComposition(ids: readonly string[], datasets: Record<string, DatasetRow> = DATASETS, availability: CompositionAvailability = {}): CompositionResult {
  if (!ids.length) return { refusal: 'names no project', member: '' };
  if (ids.length > MEMBER_LIMIT) return { refusal: `names more than ${MEMBER_LIMIT} projects`, member: '' };
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return { refusal: 'is named twice', member: id };
    seen.add(id);
    if (!datasets[id]) return { refusal: 'is not a project in this build', member: id };
    if (availability.available && !availability.available(id)) return { refusal: availability.reason ? availability.reason(id) : 'is not available', member: id };
  }
  const row = (id: string) => must(datasets[id], 'dataset ' + id);
  if (ids.length === 1) {
    const only = at(ids, 0);
    return { composition: { id: only, owner: only, members: [{ id: only, ds: row(only), role: 'owner', provides: [], mounts: [] }] } };
  }
  for (const id of ids) if (!row(id).compose) return { refusal: 'cannot be composed with other projects', member: id };
  const providers = new Map<string, string[]>();
  ids.forEach(id => caps(row(id), 'provides').forEach(name => providers.set(name, [...(providers.get(name) || []), id])));
  for (const id of ids) for (const name of caps(row(id), 'mounts')) {
    const offering = (providers.get(name) || []).filter(o => o !== id);
    if (!offering.length) return { refusal: `needs ${name}, which nothing in this selection provides`, member: id };
    if (offering.length > 1) return { refusal: `needs ${name}, which both ${offering.join(' and ')} provide`, member: id };
  }
  return { composition: { id: formatMemberIds(ids), owner: at(ids, 0), members: ids.map((id, i) => ({ id, ds: row(id), role: i === 0 ? 'owner' : 'contributor', provides: caps(row(id), 'provides'), mounts: caps(row(id), 'mounts') })) } };
}

export const compositionFallback = (ids: readonly string[], availability: CompositionAvailability = {}): string => {
  const owner = ids[0] || '';
  return !owner || (availability.available && !availability.available(owner)) ? '' : owner;
};

const projectRules=new Map<string,CompositionRulesDocument>();
export function setProjectCompositionRules(project:string,rules:CompositionRulesDocument|null):void{
  const key=String(project||'').trim();
  if(!key) return;
  if(!rules){ projectRules.delete(key); return; }
  const problems=validateCompositionRulesDocument(rules);
  if(problems.length) throw new Error(`Composition rules for ${key} refused: ${problems.slice(0,3).join(', ')}`);
  projectRules.set(key,rules);
}
export function projectCompositionRules(project:string):CompositionRulesDocument|null{
  return projectRules.get(String(project||'').trim())||null;
}
export function clearProjectCompositionRules():void{ projectRules.clear(); }

export function extractMatrixCompositionRules(
  matrix:unknown,
  projectId:string,
  sourceProject?:string
):{rules:CompositionRulesDocument|null;problems:string[]}{
  if(!isRecord(matrix)||matrix.composition===undefined||matrix.composition===null) return {rules:null,problems:[]};
  const problems=validateCompositionRulesDocument(matrix.composition);
  if(problems.length) return {rules:null,problems};
  const doc=matrix.composition as CompositionRulesDocument;
  const expected=String(projectId||'').trim();
  const alias=String(sourceProject||'').trim();
  if(expected&&doc.project!==expected&&(!alias||doc.project!==alias)){
    return {rules:null,problems:[problemAt('project',`composition rules project ${JSON.stringify(doc.project)} does not match ${JSON.stringify(expected)}`)]};
  }
  return {rules:doc,problems:[]};
}

const cleanOccurrenceId=(value:unknown):string=>String(value||'').replace(/^occ\|/,'').trim();

function matchesWhen(when:Readonly<Record<string,string[]>>|undefined,config:Readonly<Record<string,unknown>>):boolean{
  if(!when) return true;
  return Object.entries(when).every(([axis,codes])=>Array.isArray(codes)&&codes.map(String).includes(String(config[axis]??'')));
}

function matchesDimensions(
  constraints:Readonly<Record<string,CompositionDimensionConstraint>>|undefined,
  size:Readonly<Record<string,number>>|null|undefined
):{ok:boolean;failed:string[]}{
  const failed:string[]=[];
  if(!constraints) return {ok:true,failed};
  for(const [dim,bound] of Object.entries(constraints)){
    const raw=size?.[dim];
    if(typeof raw!=='number'||!Number.isFinite(raw)){
      failed.push(`${dim} is missing`);
      continue;
    }
    if(bound.equals!==undefined&&Math.abs(raw-bound.equals)>1e-6) failed.push(`${dim} must be ${bound.equals}, got ${raw}`);
    if(bound.min!==undefined&&raw<bound.min-1e-6) failed.push(`${dim} must be at least ${bound.min}, got ${raw}`);
    if(bound.max!==undefined&&raw>bound.max+1e-6) failed.push(`${dim} must be at most ${bound.max}, got ${raw}`);
  }
  return {ok:failed.length===0,failed};
}

function numbersEqual(a:readonly number[]|undefined,b:readonly number[]|undefined):boolean{
  if(a===b) return true;
  if(!a||!b||a.length!==b.length) return false;
  return a.every((value,index)=>Math.abs(value-(b[index] as number))<=1e-9);
}

function placementsEqual(a:CompositionPlacement|undefined,b:CompositionPlacement|undefined):boolean{
  if(!a&&!b) return true;
  if(!a||!b) return false;
  return (a.frame||'')===(b.frame||'')
    &&(a.location||'')===(b.location||'')
    &&numbersEqual(a.delta,b.delta)
    &&numbersEqual(a.matrix,b.matrix);
}

function validateDimensionConstraints(constraints:unknown,path:string):string[]{
  const problems=requireRecord(constraints,path);
  if(problems.length) return problems;
  for(const [dim,entry] of Object.entries(constraints as Record<string,unknown>)){
    const p=childPath(path,dim), shape=requireRecord(entry,p);
    if(shape.length){ problems.push(...shape); continue; }
    const rec=entry as Record<string,unknown>;
    for(const f of ['min','max','equals'] as const) if(rec[f]!==undefined) problems.push(...requireFiniteNumber(rec[f],childPath(p,f)));
  }
  return problems;
}

function validateTarget(target:unknown,path:string):string[]{
  const problems=requireRecord(target,path);
  if(problems.length) return problems;
  const rec=target as Record<string,unknown>;
  problems.push(...requireString(rec.occurrenceId,childPath(path,'occurrenceId'),{nonEmpty:true}));
  if(rec.project!==undefined) problems.push(...requireString(rec.project,childPath(path,'project'),{nonEmpty:true}));
  return problems;
}

function validateNumberTuple(value:unknown,path:string,len:number):string[]{
  const shape=requireArray(value,path);
  if(shape.length) return shape;
  const list=value as unknown[];
  if(list.length!==len) return [problemAt(path,`must have ${len} numbers`)];
  const out:string[]=[];
  list.forEach((v,i)=>out.push(...requireFiniteNumber(v,childPath(path,i))));
  return out;
}

function validatePlacement(placement:unknown,path:string):string[]{
  const problems=requireRecord(placement,path);
  if(problems.length) return problems;
  const rec=placement as Record<string,unknown>;
  if(rec.frame!==undefined) problems.push(...requireString(rec.frame,childPath(path,'frame'),{nonEmpty:true}));
  if(rec.location!==undefined) problems.push(...requireString(rec.location,childPath(path,'location'),{nonEmpty:true}));
  if(rec.delta!==undefined) problems.push(...validateNumberTuple(rec.delta,childPath(path,'delta'),3));
  if(rec.matrix!==undefined) problems.push(...validateNumberTuple(rec.matrix,childPath(path,'matrix'),16));
  return problems;
}

function validateBounds(bounds:unknown,path:string):string[]{
  const problems=requireRecord(bounds,path);
  if(problems.length) return problems;
  const r=bounds as Record<string,unknown>;
  const a=validateNumberTuple(r.min,childPath(path,'min'),3), b=validateNumberTuple(r.max,childPath(path,'max'),3);
  problems.push(...a,...b);
  if(!a.length&&!b.length) for(let i=0;i<3;i++) if(((r.min as number[])[i] as number)>((r.max as number[])[i] as number)) problems.push(problemAt(path,`min[${i}] exceeds max[${i}]`));
  return problems;
}

function validateSeatSpan(span:unknown,path:string):string[]{
  const problems=requireRecord(span,path);
  if(problems.length) return problems;
  const r=span as Record<string,unknown>;
  problems.push(...requireEnum(r.axis,childPath(path,'axis'),SEAT_AXES));
  for(const field of ['minLengthMm','maxLengthMm'] as const){
    if(r[field]!==undefined){
      const fp=childPath(path,field), fe=requireFiniteNumber(r[field],fp);
      problems.push(...fe);
      if(!fe.length&&(r[field] as number)<=0) problems.push(problemAt(fp,'must be > 0'));
    }
  }
  if(typeof r.minLengthMm==='number'&&Number.isFinite(r.minLengthMm)&&typeof r.maxLengthMm==='number'&&Number.isFinite(r.maxLengthMm)&&r.minLengthMm>r.maxLengthMm)
    problems.push(problemAt(path,'minLengthMm exceeds maxLengthMm'));
  if(r.groups!==undefined){
    const gp=childPath(path,'groups'), gs=requireArray(r.groups,gp);
    if(gs.length) problems.push(...gs);
    else if(!(r.groups as unknown[]).length) problems.push(problemAt(gp,'must not be empty'));
    else (r.groups as unknown[]).forEach((entry,i)=>{
      const ep=childPath(gp,i), es=requireRecord(entry,ep);
      if(es.length){ problems.push(...es); return; }
      const g=entry as Record<string,unknown>;
      problems.push(...requireEnum(g.anchor,childPath(ep,'anchor'),SEAT_ANCHORS));
      const hasOcc=g.occurrences!==undefined, hasMatch=g.match!==undefined;
      if(hasOcc){
        const op=childPath(ep,'occurrences'), oe=requireStringArray(g.occurrences,op,{nonEmpty:true});
        problems.push(...oe);
        if(!oe.length&&!(g.occurrences as unknown[]).length) problems.push(problemAt(op,'must not be empty'));
      }
      if(hasMatch){
        const mp=childPath(ep,'match'), me=requireStringArray(g.match,mp,{nonEmpty:true});
        problems.push(...me);
        if(!me.length&&!(g.match as unknown[]).length) problems.push(problemAt(mp,'must not be empty'));
      }
      if(!hasOcc&&!hasMatch) problems.push(problemAt(ep,'group requires occurrences or match'));
    });
  }
  return problems;
}

function validateConditionMap(when:unknown,path:string):string[]{
  const problems=requireRecord(when,path);
  if(problems.length) return problems;
  for(const [axis,codes] of Object.entries(when as Record<string,unknown>)) problems.push(...requireStringArray(codes,childPath(path,axis),{nonEmpty:true}));
  return problems;
}

export function validateCompositionRulesDocument(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','composition rules must be an object')];
  const problems:string[]=[...requireFiniteNumber(doc.schemaVersion,'schemaVersion')];
  const optStr=(v:unknown,p:string,nonEmpty=true)=>{ if(v!==undefined) problems.push(...requireString(v,p,{nonEmpty})); };
  const optArr=(v:unknown,p:string)=>{ if(v!==undefined) problems.push(...requireStringArray(v,p,{nonEmpty:true})); };
  const optCond=(v:unknown,p:string)=>{ if(v!==undefined) problems.push(...validateConditionMap(v,p)); };
  const checkTargets=(r:Record<string,unknown>,p:string)=>{
    optCond(r.when,childPath(p,'when'));
    optCond(r.sourceWhen,childPath(p,'sourceWhen'));
    if(r.match!==undefined) problems.push(...requireEnum(r.match,childPath(p,'match'),TARGET_MATCH_MODES));
    if(r.target!==undefined) problems.push(...validateTarget(r.target,childPath(p,'target')));
    if(r.targets!==undefined){
      const tp=childPath(p,'targets'), ts=requireArray(r.targets,tp);
      if(ts.length) problems.push(...ts);
      else (r.targets as unknown[]).forEach((t,ti)=>problems.push(...validateTarget(t,childPath(tp,ti))));
    }
    optStr(r.reason,childPath(p,'reason'),false);
  };
  const checkList=(val:unknown,name:string,each:(r:Record<string,unknown>,p:string)=>void)=>{
    if(val===undefined) return;
    const s=requireArray(val,name);
    if(s.length){ problems.push(...s); return; }
    (val as unknown[]).forEach((entry,i)=>{
      const p=childPath(name,i), es=requireRecord(entry,p);
      if(es.length) problems.push(...es);
      else each(entry as Record<string,unknown>,p);
    });
  };
  const checkId=(r:Record<string,unknown>,p:string,seen:Set<string>,kind:string)=>{
    problems.push(...requireString(r.id,childPath(p,'id'),{nonEmpty:true}));
    if(typeof r.id==='string'&&r.id){ if(seen.has(r.id)) problems.push(problemAt(childPath(p,'id'),`duplicate ${kind} id `+JSON.stringify(r.id))); seen.add(r.id); }
  };
  if(typeof doc.schemaVersion==='number'&&doc.schemaVersion!==COMPOSITION_RULES_SCHEMA_VERSION) problems.push(problemAt('schemaVersion',`unsupported schemaVersion ${doc.schemaVersion}, expected ${COMPOSITION_RULES_SCHEMA_VERSION}`));
  problems.push(...requireString(doc.project,'project',{nonEmpty:true}));
  optArr(doc.referenceOccurrences,'referenceOccurrences');
  if(doc.partCompatibility!==undefined){
    const s=requireRecord(doc.partCompatibility,'partCompatibility');
    if(s.length) problems.push(...s);
    else for(const [k,v] of Object.entries(doc.partCompatibility as Record<string,unknown>)) problems.push(...requireString(v,childPath('partCompatibility',k),{nonEmpty:true}));
  }
  checkList(doc.requires,'requires',(r,p)=>{
    optStr(r.project,childPath(p,'project'));
    optStr(r.capability,childPath(p,'capability'));
    optStr(r.reason,childPath(p,'reason'),false);
    optCond(r.config,childPath(p,'config'));
    if(r.dimensions!==undefined) problems.push(...validateDimensionConstraints(r.dimensions,childPath(p,'dimensions')));
  });
  checkList(doc.unsupported,'unsupported',(r,p)=>{
    problems.push(...requireString(r.id,childPath(p,'id'),{nonEmpty:true}),...requireString(r.reason,childPath(p,'reason'),{nonEmpty:true}));
    optCond(r.when,childPath(p,'when'));
    optCond(r.sourceWhen,childPath(p,'sourceWhen'));
    if(r.dimensions!==undefined) problems.push(...validateDimensionConstraints(r.dimensions,childPath(p,'dimensions')));
  });
  const seenSeats=new Set<string>();
  checkList(doc.seats,'seats',(r,p)=>{
    checkId(r,p,seenSeats,'seat');
    checkTargets(r,p);
    if(r.target===undefined&&(!Array.isArray(r.targets)||!r.targets.length)) problems.push(problemAt(p,'seat requires target or targets'));
    optStr(r.sourceOccurrence,childPath(p,'sourceOccurrence'));
    if(r.referenceBounds!==undefined) problems.push(...validateBounds(r.referenceBounds,childPath(p,'referenceBounds')));
    if(r.sourceOccurrence===undefined&&r.referenceBounds===undefined) problems.push(problemAt(p,'seat requires sourceOccurrence or referenceBounds'));
    if(r.toleranceMm!==undefined){
      const te=requireFiniteNumber(r.toleranceMm,childPath(p,'toleranceMm'));
      problems.push(...te);
      if(!te.length&&(r.toleranceMm as number)<0) problems.push(problemAt(childPath(p,'toleranceMm'),'must be >= 0'));
    }
    if(r.span!==undefined) problems.push(...validateSeatSpan(r.span,childPath(p,'span')));
  });
  const seenRules=new Set<string>();
  checkList(doc.interactions,'interactions',(r,p)=>{
    checkId(r,p,seenRules,'rule');
    problems.push(...requireString(r.sourceProject,childPath(p,'sourceProject'),{nonEmpty:true}),...requireEnum(r.action,childPath(p,'action'),OCCURRENCE_ACTIONS));
    checkTargets(r,p);
    optArr(r.sourceOccurrences,childPath(p,'sourceOccurrences'));
    optArr(r.replacementOccurrences,childPath(p,'replacementOccurrences'));
    if(r.placement!==undefined) problems.push(...validatePlacement(r.placement,childPath(p,'placement')));
    optStr(r.location,childPath(p,'location'));
    optStr(r.installationSlot,childPath(p,'installationSlot'));
    if(r.properties!==undefined) problems.push(...requireRecord(r.properties,childPath(p,'properties')));
    if(r.reference!==undefined) problems.push(...requireBoolean(r.reference,childPath(p,'reference')));
  });
  return problems;
}

function indexMemberManifest(manifest:CompositionManifestLike|null|undefined):Map<string,CompositionManifestPartLike>{
  const map=new Map<string,CompositionManifestPartLike>();
  if(!manifest||typeof manifest!=='object') return map;
  for(const entry of Object.values(manifest)){
    if(!entry||!Array.isArray(entry.parts)) continue;
    for(const raw of entry.parts as readonly CompositionManifestPartLike[]){
      const id=cleanOccurrenceId(raw?.occId);
      if(id&&!map.has(id)) map.set(id,raw);
    }
  }
  return map;
}

function detectDependencyCycles(nodes:readonly string[],edges:ReadonlyMap<string,ReadonlySet<string>>):string[][]{
  const color=new Map<string,number>();
  const stack:string[]=[];
  const seenCycles=new Set<string>();
  const cycles:string[][]=[];
  const sortedNodes=[...nodes].sort();
  const visit=(node:string)=>{
    color.set(node,1);
    stack.push(node);
    const next=[...(edges.get(node)||[])].sort();
    for(const target of next){
      const state=color.get(target)||0;
      if(state===1){
        const start=stack.indexOf(target);
        const loop=stack.slice(start);
        const minNode=loop.reduce((best,item)=>item<best?item:best,loop[0]||'');
        const shift=loop.indexOf(minNode);
        const canonical=[...loop.slice(shift),...loop.slice(0,shift)];
        const key=canonical.join('->');
        if(!seenCycles.has(key)){
          seenCycles.add(key);
          cycles.push([...canonical,canonical[0]||'']);
        }
      } else if(state===0&&color.has(target)===false){
        visit(target);
      }
    }
    stack.pop();
    color.set(node,2);
  };
  for(const node of sortedNodes) if((color.get(node)||0)===0) visit(node);
  return cycles;
}

function applyPlacementDelta(base:CompositionPlacement|undefined,patch:CompositionPlacement):CompositionPlacement{
  const out:CompositionPlacement={
    ...(base?.frame?{frame:base.frame}:{}),
    ...(base?.location?{location:base.location}:{}),
    ...(base?.matrix?{matrix:[...base.matrix]}:{}),
    ...(base?.delta?{delta:[base.delta[0],base.delta[1],base.delta[2]]}:{})
  };
  if(patch.frame) out.frame=patch.frame;
  if(patch.location) out.location=patch.location;
  if(patch.matrix) out.matrix=[...patch.matrix];
  if(patch.delta){
    out.delta=[patch.delta[0],patch.delta[1],patch.delta[2]];
    if(out.matrix&&out.matrix.length===16){
      const m=[...out.matrix];
      m[3]=(m[3] as number)+patch.delta[0];
      m[7]=(m[7] as number)+patch.delta[1];
      m[11]=(m[11] as number)+patch.delta[2];
      out.matrix=m;
    }
  }
  return out;
}

export function resolvePhysicalBuild(input:PhysicalBuildInput):ResolvedPhysicalBuild{
  const first=resolvePhysicalBuildPass(input,new Set());
  if(first.ok) return first;
  const refused=new Set<string>();
  for(const conflict of first.conflicts) for(const project of conflict.projects) if(project!==input.owner) refused.add(project);
  if(!refused.size) return first;
  let clean=resolvePhysicalBuildPass(input,refused);
  for(let pass=0;pass<input.members.length;pass++){
    const before=refused.size;
    for(const conflict of clean.conflicts) for(const project of conflict.projects) if(project!==input.owner) refused.add(project);
    if(refused.size===before) break;
    clean=resolvePhysicalBuildPass(input,refused);
  }
  return {...clean,ok:false,conflicts:first.conflicts,unsupported:first.unsupported};
}

function resolvePhysicalBuildPass(input:PhysicalBuildInput,preRefused:ReadonlySet<string>):ResolvedPhysicalBuild{
  const owner=input.owner;
  const conflicts:CompositionConflict[]=[];
  const unsupported:CompositionUnsupported[]=[];
  const memberMap=new Map<string,CompositionMemberInput>();
  const memberOrder:string[]=[];
  const providers=new Map<string,string[]>();
  const partCompatibility:Record<string,string>={};

  const pushConflict=(code:CompositionConflictCode,message:string,projects:string[],ruleIds:string[]=[],target?:string)=>{
    conflicts.push({code,message,...(target?{target}:{}),projects,ruleIds});
  };
  for(const member of input.members){
    if(memberMap.has(member.project)){ pushConflict('duplicate-member',`Project ${member.project} is included more than once.`,[member.project]); continue; }
    memberMap.set(member.project,member);
    memberOrder.push(member.project);
    for(const capability of member.provides||[]) providers.set(capability,[...(providers.get(capability)||[]),member.project]);
    if(member.rules?.partCompatibility){
      for(const [alias,canonical] of Object.entries(member.rules.partCompatibility)){
        if(partCompatibility[alias]&&partCompatibility[alias]!==canonical) pushConflict('competing-modification',`Competing part compatibility mapping for ${alias}: ${partCompatibility[alias]} vs ${canonical}.`,[member.project],[],alias);
        else partCompatibility[alias]=canonical;
      }
    }
  }

  const ownerMember=memberMap.get(owner), ownerConfig=ownerMember?.config||{}, ownerSize=ownerMember?.size||null, isMultiMember=memberMap.size>1;
  const resolveProjectRef=(projectId:string):{kind:'found';member:CompositionMemberInput}|{kind:'ambiguous';projects:string[]}|{kind:'missing'}=>{
    const direct=memberMap.get(projectId);
    if(direct) return {kind:'found',member:direct};
    const aliases=[...memberMap.values()].filter(m=>m.sourceProject===projectId);
    return aliases.length===1?{kind:'found',member:aliases[0] as CompositionMemberInput}:aliases.length>1?{kind:'ambiguous',projects:aliases.map(m=>m.project).sort()}:{kind:'missing'};
  };
  const failedPrerequisiteMembers=new Set<string>(preRefused), edges=new Map<string,Set<string>>();
  const addEdge=(from:string,to:string)=>{ if(!from||!to||from===to) return; let set=edges.get(from); if(!set){ set=new Set(); edges.set(from,set); } set.add(to); };
  const failMember=(memberId:string,code:CompositionConflictCode,msg:string,projects:string[],ruleIds:string[]=[],target?:string)=>{
    failedPrerequisiteMembers.add(memberId);
    pushConflict(code,msg,projects,ruleIds,target);
  };
  const checkCapability=(memberId:string,cap:string,missingMsg:string,ambigMsg:(offering:string[])=>string)=>{
    const offering=(providers.get(cap)||[]).filter(id=>id!==memberId).sort();
    if(!offering.length) failMember(memberId,'missing-prerequisite',missingMsg,[memberId],[],cap);
    else if(offering.length>1) failMember(memberId,'ambiguous-target',ambigMsg(offering),[memberId,...offering].sort(),[],cap);
    else addEdge(memberId,offering[0] as string);
  };

  for(const member of memberMap.values()){
    if(member.seat&&!member.seat.valid) failMember(member.project,'placement-conflict',member.seat.reason||`Project ${member.project} has an unresolved placement conflict.`,[member.project],[],member.project);
    if(isMultiMember){
      for(const dep of member.dependsOn||[]){
        const match=resolveProjectRef(dep);
        if(match.kind==='missing') failMember(member.project,'missing-prerequisite',`Project ${member.project} requires missing project ${dep}.`,[member.project,dep].sort(),[],dep);
        else if(match.kind==='ambiguous') failMember(member.project,'ambiguous-target',`Project ${member.project} requires project ${dep}, which matches multiple members: ${match.projects.join(', ')}.`,[member.project,...match.projects].sort(),[],dep);
        else addEdge(member.project,match.member.project);
      }
      for(const cap of member.mounts||[]) checkCapability(member.project,cap,`Project ${member.project} mounts ${cap}, which nothing in this build provides.`,o=>`Project ${member.project} mounts ${cap}, which both ${o.join(' and ')} provide.`);
      for(const req of member.rules?.requires||[]){
        let targetMember:CompositionMemberInput|undefined=ownerMember;
        if(req.project){
          const match=resolveProjectRef(req.project);
          if(match.kind==='missing'){ failMember(member.project,'missing-prerequisite',req.reason||`Project ${member.project} requires project ${req.project}.`,[member.project,req.project].sort(),[],req.project); continue; }
          if(match.kind==='ambiguous'){ failMember(member.project,'ambiguous-target',`Project ${member.project} requires project ${req.project}, which matches multiple members: ${match.projects.join(', ')}.`,[member.project,...match.projects].sort(),[],req.project); continue; }
          targetMember=match.member;
          addEdge(member.project,targetMember.project);
        }
        if(req.capability) checkCapability(member.project,req.capability,req.reason||`Project ${member.project} requires capability ${req.capability}.`,o=>`Project ${member.project} requires capability ${req.capability}, provided by multiple projects: ${o.join(', ')}.`);
        const targetLabel=targetMember?.project||req.project||owner;
        if(req.config&&(!targetMember||!matchesWhen(req.config,targetMember.config))) failMember(member.project,'missing-prerequisite',req.reason||`Project ${member.project} requires configuration ${JSON.stringify(req.config)} on ${targetLabel}.`,[member.project,targetLabel].sort(),[],targetLabel);
        if(req.dimensions){
          const check=matchesDimensions(req.dimensions,targetMember?.size??ownerSize);
          if(!check.ok) failMember(member.project,'missing-prerequisite',req.reason||`Project ${member.project} dimension prerequisite failed: ${check.failed.join(', ')}.`,[member.project,targetLabel].sort(),[],targetLabel);
        }
      }
    }
    for(const item of member.rules?.unsupported||[]){
      if(!isMultiMember&&item.when) continue;
      if(matchesWhen(item.when,ownerConfig)&&matchesWhen(item.sourceWhen,member.config)&&matchesDimensions(item.dimensions,member.size??ownerSize).ok) unsupported.push({id:item.id,project:member.project,reason:item.reason});
    }
  }

  const allRules:CompositionInteractionRule[]=[
    ...(input.interactions||[]),
    ...(isMultiMember?[...memberMap.values()].flatMap(member=>member.rules?.interactions||[]):[])
  ].sort((a,b)=>a.sourceProject.localeCompare(b.sourceProject)||a.id.localeCompare(b.id));

  const activeRules=allRules.filter(rule=>{
    const sourceMatch=resolveProjectRef(rule.sourceProject);
    return sourceMatch.kind==='found'&&!preRefused.has(sourceMatch.member.project)&&matchesWhen(rule.when,ownerConfig)&&matchesWhen(rule.sourceWhen,sourceMatch.member.config);
  });

  const addTargetEdges=(from:string,rule:{target?:OccurrenceTarget;targets?:readonly OccurrenceTarget[]})=>{
    for(const target of rule.target?[rule.target]:(rule.targets||[])){
      if(!target.project) continue;
      const tm=resolveProjectRef(target.project);
      if(tm.kind==='found'&&tm.member.project!==from) addEdge(from,tm.member.project);
    }
  };
  for(const rule of activeRules){
    const sm=resolveProjectRef(rule.sourceProject);
    addTargetEdges(sm.kind==='found'?sm.member.project:rule.sourceProject,rule);
  }
  if(isMultiMember){
    for(const member of memberMap.values()){
      for(const rule of member.rules?.seats||[]){
        if(matchesWhen(rule.when,ownerConfig)&&matchesWhen(rule.sourceWhen,member.config)) addTargetEdges(member.project,rule);
      }
    }
  }

  for(const cycle of detectDependencyCycles(memberOrder,edges)){
    pushConflict('dependency-cycle',`Cyclic project dependency detected: ${cycle.join(' -> ')}.`,[...new Set(cycle)].sort(),[],cycle[0]);
  }

  const records=new Map<string,ResolvedOccurrence>();
  const byRawId=new Map<string,string[]>();

  const registerRecord=(record:ResolvedOccurrence)=>{
    records.set(record.qualifiedId,record);
    const list=byRawId.get(record.occurrenceId)||[];
    if(!list.includes(record.qualifiedId)) list.push(record.qualifiedId);
    byRawId.set(record.occurrenceId,list);
  };

  for(const member of memberMap.values()){
    const manifestIndex=indexMemberManifest(member.manifest);
    const excluded=new Set<string>([...(member.excludedOccurrences||[])].map(cleanOccurrenceId));
    const references=new Set<string>([
      ...[...(member.referenceOccurrences||[])].map(cleanOccurrenceId),
      ...(member.rules?.referenceOccurrences||[]).map(cleanOccurrenceId),
      ...(member.sequence?.groups||[]).flatMap(group=>group?.bomExclude?(group.members||[]).map(cleanOccurrenceId):[])
    ]);
    const selectedRaw=member.occurrences!==undefined
      ?[...member.occurrences].map(cleanOccurrenceId).filter(Boolean)
      :member.matrix
        ?[...selectedOccurrenceIds(member.matrix,member.config)].map(cleanOccurrenceId).filter(Boolean)
        :[...manifestIndex.keys()];
    const uniqueSelected=[...new Set(selectedRaw)].filter(id=>!excluded.has(id));
    for(const occId of uniqueSelected){
      const part=manifestIndex.get(occId);
      const qualifiedId=qualifyId(member.project,occId,owner);
      const location=part?.path||(Array.isArray(part?.rel)?part.rel.join('+'):'')||`${member.project}/${occId}`;
      const placement:CompositionPlacement|undefined=part?.m?{matrix:[...part.m],location}:undefined;
      registerRecord({
        qualifiedId,
        occurrenceId:occId,
        originProject:member.project,
        section:member.section||'',
        status:'active',
        action:member.role==='owner'?'keep':'add',
        location,
        ...(part?.componentId?{componentId:part.componentId}:{}),
        ...(part?.geomId?{geomId:part.geomId}:{}),
        ...(part?.name||part?.comp?{partName:String(part.name||part.comp)}:{}),
        ...(placement?{placement}:{}),
        properties:{},
        reference:references.has(occId),
        reusedBy:[],
        replacedBy:[],
        replaces:[],
        modifiedBy:[],
        provenance:[]
      });
    }
  }

  const resolveTargetList=(ruleId:string,sourceProject:string,rawTargets:readonly OccurrenceTarget[],label:string)=>{
    const found:string[]=[], missing:string[]=[];
    let ambiguous=false;
    for(const target of rawTargets){
      const occId=cleanOccurrenceId(target.occurrenceId);
      if(!occId){ missing.push('(empty)'); continue; }
      if(target.project){
        const match=resolveProjectRef(target.project);
        if(match.kind==='ambiguous'){ ambiguous=true; pushConflict('ambiguous-target',`${label} ${ruleId} names project ${target.project}, which matches multiple members: ${match.projects.join(', ')}.`,[sourceProject,...match.projects].sort(),[ruleId],`${target.project}::${occId}`); }
        else if(match.kind==='found'){ const qid=qualifyId(match.member.project,occId,owner); if(records.has(qid)) found.push(qid); else missing.push(qid); }
        else missing.push(qualifyId(target.project,occId,owner));
      } else {
        const matches=(byRawId.get(occId)||[]).sort();
        if(matches.length>1){ ambiguous=true; pushConflict('ambiguous-target',`${label} ${ruleId} names unqualified occurrence ${occId}, which matches multiple projects: ${matches.join(', ')}.`,[sourceProject,...matches.map(id=>records.get(id)?.originProject||'')].filter(Boolean).sort(),[ruleId],occId); }
        else if(matches.length===1) found.push(matches[0] as string);
        else missing.push(occId);
      }
    }
    return {found:[...new Set(found)].sort(),missing,ambiguous};
  };

  const resolvedSeats=new Map<string,ResolvedSeat>();
  if(isMultiMember){
    for(const member of [...memberMap.values()].sort((a,b)=>a.project.localeCompare(b.project))){
      const matching=(member.rules?.seats||[]).filter(r=>matchesWhen(r.when,ownerConfig)&&matchesWhen(r.sourceWhen,member.config));
      if(!matching.length||failedPrerequisiteMembers.has(member.project)) continue;
      if(matching.length>1){ failMember(member.project,'placement-conflict',`Multiple seat rules apply to ${member.project}.`,[member.project],matching.map(r=>r.id).sort(),member.project); continue; }
      const rule=matching[0] as CompositionSeatRule;
      const {found,missing,ambiguous}=resolveTargetList(rule.id,member.project,rule.target?[rule.target]:(rule.targets||[]),'Seat rule');
      if(ambiguous){ failedPrerequisiteMembers.add(member.project); continue; }
      if(!found.length){ failMember(member.project,'placement-conflict',rule.reason||`Seat rule ${rule.id} matched no active target occurrence.`,[member.project],[rule.id],missing[0]); continue; }
      if(found.length>1){ failMember(member.project,'ambiguous-target',`Seat rule ${rule.id} matched multiple active targets: ${found.join(', ')}.`,[...new Set([member.project,...found.map(id=>records.get(id)?.originProject||'')])].filter(Boolean).sort(),[rule.id],found[0]); continue; }
      const targetRec=records.get(found[0] as string);
      if(!targetRec){ failedPrerequisiteMembers.add(member.project); continue; }
      const srcOcc=rule.sourceOccurrence?cleanOccurrenceId(rule.sourceOccurrence):undefined;
      if(srcOcc&&!records.has(qualifyId(member.project,srcOcc,owner))){ failMember(member.project,'placement-conflict',`Seat rule ${rule.id} names missing source occurrence ${srcOcc}.`,[member.project],[rule.id],srcOcc); continue; }
      resolvedSeats.set(member.project,{
        ruleId:rule.id,project:member.project,targetProject:targetRec.originProject,
        targetOccurrenceId:targetRec.occurrenceId,targetQualifiedId:targetRec.qualifiedId,
        ...(srcOcc?{sourceOccurrenceId:srcOcc}:{}),...(rule.referenceBounds?{referenceBounds:rule.referenceBounds}:{}),
        ...(rule.toleranceMm!==undefined?{toleranceMm:rule.toleranceMm}:{}),...(rule.span?{span:rule.span}:{}),
        ...(rule.reason?{reason:rule.reason}:{})
      });
    }
  }

  interface TargetOp { rule:CompositionInteractionRule; qualifiedId:string }
  const addProv=(rec:ResolvedOccurrence,rule:CompositionInteractionRule,action:OccurrenceAction,reason=rule.reason)=>{
    rec.provenance.push({ruleId:rule.id,sourceProject:rule.sourceProject,action,...(reason?{reason}:{})});
  };
  const opsByTarget=new Map<string,TargetOp[]>();
  const addRuleIdsByTarget=new Map<string,string[]>();

  const queueOp=(qualifiedId:string,rule:CompositionInteractionRule)=>{
    let list=opsByTarget.get(qualifiedId);
    if(!list){ list=[]; opsByTarget.set(qualifiedId,list); }
    list.push({rule,qualifiedId});
  };

  for(const rule of activeRules){
    if(rule.action==='add'){
      const ids=[
        ...(rule.sourceOccurrences||[]).map(cleanOccurrenceId),
        ...(rule.target?[cleanOccurrenceId(rule.target.occurrenceId)]:[]),
        ...(rule.targets||[]).map(t=>cleanOccurrenceId(t.occurrenceId))
      ].filter(Boolean);
      const sourceMember=memberMap.get(rule.sourceProject);
      for(const occId of ids){
        const qualifiedId=qualifyId(rule.sourceProject,occId,owner);
        const existingAdd=addRuleIdsByTarget.get(qualifiedId)||[];
        if(existingAdd.length){
          pushConflict('duplicate-occurrence',`Multiple add rules create the same occurrence ${qualifiedId}.`,[rule.sourceProject],[...existingAdd,rule.id].sort(),qualifiedId);
          continue;
        }
        addRuleIdsByTarget.set(qualifiedId,[...existingAdd,rule.id]);
        const current=records.get(qualifiedId);
        if(current){
          current.action='add';
          if(rule.location) current.location=rule.location;
          if(rule.installationSlot) current.installationSlot=rule.installationSlot;
          if(rule.placement) current.placement=applyPlacementDelta(current.placement,rule.placement);
          if(rule.properties) Object.assign(current.properties,rule.properties);
          if(rule.reference!==undefined) current.reference=rule.reference;
          current.provenance.push({ruleId:rule.id,sourceProject:rule.sourceProject,action:'add',...(rule.reason?{reason:rule.reason}:{})});
        } else {
          registerRecord({
            qualifiedId,
            occurrenceId:occId,
            originProject:rule.sourceProject,
            section:sourceMember?.section||'',
            status:'active',
            action:'add',
            location:rule.location||`${rule.sourceProject}/${occId}`,
            ...(rule.installationSlot?{installationSlot:rule.installationSlot}:{}),
            ...(rule.placement?{placement:applyPlacementDelta(undefined,rule.placement)}:{}),
            properties:rule.properties?{...rule.properties}:{},
            reference:!!rule.reference,
            reusedBy:[],
            replacedBy:[],
            replaces:[],
            modifiedBy:[],
            provenance:[{ruleId:rule.id,sourceProject:rule.sourceProject,action:'add',...(rule.reason?{reason:rule.reason}:{})}]
          });
        }
      }
      continue;
    }

    const rawTargets=rule.target?[rule.target]:(rule.targets||[]);
    if(!rawTargets.length){
      pushConflict('missing-target',`Rule ${rule.id} (${rule.action}) specifies no explicit target occurrence.`,[rule.sourceProject],[rule.id]);
      continue;
    }
    const {found:resolvedTargets,missing:missingTargets}=resolveTargetList(rule.id,rule.sourceProject,rawTargets,'Rule');
    if(rule.match==='active'){
      if(!resolvedTargets.length) pushConflict('missing-target',`Rule ${rule.id} (${rule.action}) matched no active target occurrence.`,[rule.sourceProject],[rule.id],missingTargets[0]);
    } else {
      for(const missed of missingTargets) pushConflict('missing-target',`Rule ${rule.id} (${rule.action}) targets missing occurrence ${missed}.`,[rule.sourceProject],[rule.id],missed);
    }
    for(const qualifiedId of resolvedTargets) queueOp(qualifiedId,rule);
  }

  for(const [qualifiedId,ops] of [...opsByTarget.entries()].sort(([a],[b])=>a.localeCompare(b))){
    const record=records.get(qualifiedId);
    if(!record) continue;
    const replaces=ops.filter(op=>op.rule.action==='replace');
    const removes=ops.filter(op=>op.rule.action==='remove');
    const reuses=ops.filter(op=>op.rule.action==='reuse');
    const modifies=ops.filter(op=>op.rule.action==='modify');
    const projects=[...new Set([record.originProject,...ops.map(op=>op.rule.sourceProject)])].sort();

    if(replaces.length>1||(replaces.length>0&&removes.length>0)){
      pushConflict('competing-replacement',`Competing replacement/removal on occurrence ${qualifiedId}.`,projects,[...replaces,...removes].map(op=>op.rule.id).sort(),qualifiedId);
      continue;
    }
    if((replaces.length+removes.length>0)&&(reuses.length+modifies.length>0)){
      pushConflict('incompatible-actions',`Incompatible actions on occurrence ${qualifiedId}: cannot both remove/replace and reuse/modify.`,projects,ops.map(op=>op.rule.id).sort(),qualifiedId);
      continue;
    }

    if(replaces.length===1){
      const rule=(replaces[0] as TargetOp).rule;
      const replacements=(rule.replacementOccurrences||[]).map(raw=>qualifyId(rule.sourceProject,cleanOccurrenceId(raw),owner));
      const missingReplacement=replacements.filter(id=>!records.has(id));
      if(missingReplacement.length){
        pushConflict('missing-target',`Replace rule ${rule.id} names missing replacement occurrence(s): ${missingReplacement.join(', ')}.`,[rule.sourceProject],[rule.id],missingReplacement[0]);
        continue;
      }
      record.status='replaced';
      record.action='replace';
      record.replacedBy=[...new Set([...record.replacedBy,...replacements])].sort();
      addProv(record,rule,'replace');
      for(const repId of replacements){
        const rep=records.get(repId);
        if(rep&&!rep.replaces.includes(qualifiedId)){ rep.replaces.push(qualifiedId); rep.replaces.sort(); }
      }
      continue;
    }
    if(removes.length>0){
      record.status='removed';
      record.action='remove';
      for(const op of removes) addProv(record,op.rule,'remove');
      continue;
    }
    if(reuses.length>0){
      for(const op of reuses){
        if(!record.reusedBy.includes(op.rule.sourceProject)) record.reusedBy.push(op.rule.sourceProject);
        addProv(record,op.rule,'reuse');
        for(const rawAlias of op.rule.sourceOccurrences||[]){
          const alias=records.get(qualifyId(op.rule.sourceProject,cleanOccurrenceId(rawAlias),owner));
          if(alias&&alias.qualifiedId!==qualifiedId){
            alias.status='reused-alias';
            alias.action='reuse';
            alias.reference=true;
            addProv(alias,op.rule,'reuse',`Reuses installed occurrence ${qualifiedId}`);
          }
        }
      }
      record.reusedBy.sort();
      if(!modifies.length) record.action='reuse';
    }
    if(modifies.length>0){
      let placementConflict=false, propConflict=false;
      let chosenPlacement:CompositionPlacement|undefined;
      const propOwners=new Map<string,{value:unknown;ruleId:string}>();
      for(const op of modifies){
        if(op.rule.placement){
          if(chosenPlacement&&!placementsEqual(chosenPlacement,op.rule.placement)) placementConflict=true;
          else chosenPlacement=op.rule.placement;
        }
        for(const [key,value] of Object.entries(op.rule.properties||{})){
          const prev=propOwners.get(key);
          if(prev&&JSON.stringify(prev.value)!==JSON.stringify(value)) propConflict=true;
          else propOwners.set(key,{value,ruleId:op.rule.id});
        }
      }
      const modRuleIds=modifies.map(op=>op.rule.id).sort();
      if(placementConflict) pushConflict('placement-conflict',`Conflicting placement modifications on occurrence ${qualifiedId}.`,projects,modRuleIds,qualifiedId);
      if(propConflict) pushConflict('competing-modification',`Competing property modifications on occurrence ${qualifiedId}.`,projects,modRuleIds,qualifiedId);
      if(!placementConflict&&!propConflict){
        record.status='modified';
        record.action='modify';
        if(chosenPlacement) record.placement=applyPlacementDelta(record.placement,chosenPlacement);
        for(const [key,{value}] of propOwners.entries()) record.properties[key]=value;
        for(const op of modifies){
          if(op.rule.location) record.location=op.rule.location;
          if(op.rule.installationSlot) record.installationSlot=op.rule.installationSlot;
          if(!record.modifiedBy.includes(op.rule.sourceProject)) record.modifiedBy.push(op.rule.sourceProject);
          addProv(record,op.rule,'modify');
        }
        record.modifiedBy.sort();
      }
    }
  }

  const slotOwners=new Map<string,ResolvedOccurrence[]>();
  const allOccurrences=[...records.values()].sort((a,b)=>a.qualifiedId.localeCompare(b.qualifiedId));
  for(const record of allOccurrences){
    record.provenance.sort((a,b)=>a.sourceProject.localeCompare(b.sourceProject)||a.ruleId.localeCompare(b.ruleId)||a.action.localeCompare(b.action));
    if((record.status==='active'||record.status==='modified')&&!record.reference&&record.installationSlot){
      const list=slotOwners.get(record.installationSlot)||[];
      list.push(record);
      slotOwners.set(record.installationSlot,list);
    }
  }
  for(const [slot,holders] of [...slotOwners.entries()].sort(([a],[b])=>a.localeCompare(b))){
    if(holders.length>1) pushConflict('duplicate-occurrence',`Installation slot ${slot} is claimed by multiple occurrences: ${holders.map(h=>h.qualifiedId).join(', ')}.`,[...new Set(holders.map(h=>h.originProject))].sort(),[...new Set(holders.flatMap(h=>h.provenance.map(p=>p.ruleId)))].sort(),slot);
  }

  conflicts.sort((a,b)=>a.code.localeCompare(b.code)||String(a.target||'').localeCompare(String(b.target||''))||a.ruleIds.join(',').localeCompare(b.ruleIds.join(','))||a.message.localeCompare(b.message));
  unsupported.sort((a,b)=>a.project.localeCompare(b.project)||a.id.localeCompare(b.id));

  const refusedMembers=new Set<string>(failedPrerequisiteMembers);
  for(const conflict of conflicts) for(const project of conflict.projects) if(project!==owner) refusedMembers.add(project);

  const activeOccurrences=allOccurrences.filter(o=>o.status==='active'||o.status==='modified');
  const purchasableOccurrences=activeOccurrences.filter(o=>!o.reference);
  const byProject=new Map<string,ProjectOccurrenceProjection>();
  for(const member of memberMap.values()){
    const seat=!refusedMembers.has(member.project)?resolvedSeats.get(member.project):undefined;
    byProject.set(member.project,{
      project:member.project,
      section:member.section||'',
      active:new Set(),
      purchasable:new Set(),
      excluded:new Set(),
      reused:new Set(),
      modified:new Map(),
      ...(seat?{seat}:{})
    });
  }
  for(const occ of allOccurrences){
    const proj=byProject.get(occ.originProject);
    if(!proj) continue;
    if(refusedMembers.has(occ.originProject)){
      proj.excluded.add(occ.occurrenceId);
      continue;
    }
    const onlyRefused=occ.provenance.length>0&&occ.provenance.every(entry=>refusedMembers.has(entry.sourceProject));
    if(onlyRefused&&(occ.status==='replaced'||occ.status==='removed'||occ.status==='modified')){
      proj.active.add(occ.occurrenceId);
      if(!occ.reference) proj.purchasable.add(occ.occurrenceId);
      continue;
    }
    if(occ.status==='active'||occ.status==='modified'){
      proj.active.add(occ.occurrenceId);
      if(!occ.reference) proj.purchasable.add(occ.occurrenceId);
      if(occ.reusedBy.some(project=>!refusedMembers.has(project))) proj.reused.add(occ.occurrenceId);
      if(occ.status==='modified'&&occ.placement) proj.modified.set(occ.occurrenceId,occ.placement);
    } else {
      proj.excluded.add(occ.occurrenceId);
    }
  }

  return {
    owner,
    ok:conflicts.length===0,
    members:memberOrder,
    occurrences:allOccurrences,
    activeOccurrences,
    purchasableOccurrences,
    changes:{
      added:activeOccurrences.filter(o=>o.action==='add'||(o.originProject!==owner&&o.status==='active')),
      replaced:allOccurrences.filter(o=>o.status==='replaced'),
      reused:activeOccurrences.filter(o=>o.reusedBy.length>0),
      removed:allOccurrences.filter(o=>o.status==='removed'),
      modified:allOccurrences.filter(o=>o.status==='modified')
    },
    conflicts,
    unsupported,
    byProject,
    partCompatibility
  };
}
