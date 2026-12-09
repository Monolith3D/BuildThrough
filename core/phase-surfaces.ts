import { AUTHORED_STATE } from './state-authored.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE } from './state-settings.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { PHASES, isPhaseName } from './primitives.js';
import { setDimensionSurfaceGate } from './dimensions.js';
import type { PhaseName } from './primitives.js';
import { PHASE_SURFACES, phaseSurfaceById, configuredSurfaceEnabled, type PhaseSurface } from './phase-surface-policy.js';
export { PHASE_SURFACES, phaseSurfaceDefaultEnabled } from './phase-surface-policy.js';

const LSPHASE_SURFACES = 'monolith_builder_phase_surface_availability_v1';

export interface PhaseDocument { surfaces:Record<string,string|null>;narration:Record<string,{intro?:string}> }
interface PhaseAuthored { phases?:PhaseDocument }
export interface PhaseRun { g:string|null;start:number;end:number;n:number;phase?:string }
interface PhasePlanItem { phase:PhaseName;surfaces:PhaseSurface[];runs:PhaseRun[] }
type PhaseAvailability=Record<string,Record<string,boolean>>;

function validPhase(value:unknown){
  return isPhaseName(value) ? value : '';
}

function phaseDoc(authored:PhaseAuthored|null|undefined=AUTHORED_STATE.AUTHORED):PhaseDocument{
  const doc=authored&&typeof authored==='object'&&authored.phases&&typeof authored.phases==='object'&&!Array.isArray(authored.phases)?authored.phases:null;
  return {
    surfaces:doc&&doc.surfaces&&typeof doc.surfaces==='object'&&!Array.isArray(doc.surfaces)?doc.surfaces:{},
    narration:doc&&doc.narration&&typeof doc.narration==='object'&&!Array.isArray(doc.narration)?doc.narration:{}
  };
}

export function projectSurfacePhase(surfaceId:string, authored:PhaseAuthored|null|undefined=AUTHORED_STATE.AUTHORED){
  const surface=phaseSurfaceById(surfaceId);
  if(!surface) return '';
  const saved=phaseDoc(authored).surfaces;
  if(Object.prototype.hasOwnProperty.call(saved, surfaceId)) return validPhase(saved[surfaceId]);
  return surface.phase;
}

export function phaseNarration(phase:unknown, authored:PhaseAuthored|null|undefined=AUTHORED_STATE.AUTHORED){
  const key=validPhase(phase);
  const record=key && phaseDoc(authored).narration[key];
  return record && typeof record==='object' && !Array.isArray(record)
    ? {intro:typeof record.intro==='string'?record.intro:''}
    : {intro:''};
}

export function phaseSurfaceAvailability(capabilities:Record<string,boolean>={}){
  const enabled=new Set<string>();
  PHASE_SURFACES.forEach(surface=>{
    if(surface.capability && capabilities[surface.capability]) enabled.add(surface.id);
  });
  return enabled;
}

export function projectPhasePlan({surfaceIds=[], runs=[], authored=AUTHORED_STATE.AUTHORED}:{surfaceIds?:Iterable<string>;runs?:PhaseRun[];authored?:PhaseAuthored|null}={}){
  const available=new Set(surfaceIds||[]);
  const phaseItems=new Map<string,PhasePlanItem>(PHASES.map(phase=>[phase,{phase,surfaces:[],runs:[]}]))
  PHASE_SURFACES.forEach(surface=>{
    if(!available.has(surface.id)) return;
    const phase=projectSurfacePhase(surface.id, authored);
    const item=phaseItems.get(phase);
    if(item) item.surfaces.push(surface);
  });
  (runs||[]).forEach(run=>{
    const phase=validPhase(run&&run.phase);
    const item=phaseItems.get(phase);
    if(item) item.runs.push(run);
  });
  const items=PHASES.map(phase=>phaseItems.get(phase)).filter((item):item is PhasePlanItem=>!!item);
  const used=items.filter(item=>item.surfaces.length||item.runs.length).map(item=>item.phase);
  return {
    items,
    active:[...PHASES],
    used,
    unassignedSurfaces:PHASE_SURFACES.filter(surface=>available.has(surface.id)&&!projectSurfacePhase(surface.id, authored)),
    unassignedRuns:(runs||[]).filter(run=>!validPhase(run&&run.phase)),
    unavailableSurfaces:PHASE_SURFACES.filter(surface=>!available.has(surface.id))
  };
}

export function projectJourney(opts:{surfaceIds?:Iterable<string>;runs?:PhaseRun[];authored?:PhaseAuthored|null}={}){
  return projectPhasePlan(opts).active;
}

function loadPhaseSurfaceAvailability():PhaseAvailability{
  if(SETTINGS_STATE.BUILDER_SETTINGS && SETTINGS_STATE.BUILDER_SETTINGS.phaseSurfaces && typeof SETTINGS_STATE.BUILDER_SETTINGS.phaseSurfaces==='object'){
    return SETTINGS_STATE.BUILDER_SETTINGS.phaseSurfaces;
  }
  try{
    if(typeof localStorage==='undefined') return {};
    const raw:unknown=JSON.parse(localStorage.getItem(LSPHASE_SURFACES)||'{}');
    if(!raw || typeof raw!=='object' || Array.isArray(raw)) return {};
    const out:PhaseAvailability={};
    for(const [project,surfaces] of Object.entries(raw as Record<string,unknown>)){
      if(!surfaces || typeof surfaces!=='object' || Array.isArray(surfaces)) continue;
      out[project]=Object.fromEntries(Object.entries(surfaces).filter((entry):entry is [string,boolean]=>typeof entry[1]==='boolean'));
    }
    return out;
  }catch(_){ return {}; }
}

export function isPhaseSurfaceEnabled(surfaceId:string, projectKey=''){
  return configuredSurfaceEnabled(surfaceId,projectKey,loadPhaseSurfaceAvailability());
}

export function isPhaseSurfaceUnlisted(surfaceId:string, projectKey=''){
  if(isLocalReview()) return false;
  const settings=SETTINGS_STATE.BUILDER_SETTINGS;
  const map=settings&&settings.unlistedSurfaces;
  if(!map||typeof map!=='object'||Array.isArray(map)) return false;
  const project=(map as Record<string,unknown>)[projectKey];
  if(!project||typeof project!=='object'||Array.isArray(project)) return false;
  return (project as Record<string,unknown>)[surfaceId]===true;
}

function plainRecord(value:unknown):Record<string,unknown>|null{
  return value&&typeof value==='object'&&!Array.isArray(value) ? value as Record<string,unknown> : null;
}

export function isPhaseSurfaceWithheldForBuild(surfaceId:string, projectKey:string, config:Record<string,unknown>|null|undefined){
  if(localPathsShown()) return false;
  return surfacePathWithheld(SETTINGS_STATE.BUILDER_SETTINGS,surfaceId,projectKey,config);
}

export function surfacePathWithheld(settings:unknown, surfaceId:string, projectKey:string, config:Record<string,unknown>|null|undefined):boolean{
  if(!config||typeof config!=='object') return false;
  const project=plainRecord(plainRecord(plainRecord(settings)?.withheldSurfacePaths)?.[projectKey]);
  const axes=plainRecord(project&&project[surfaceId]);
  if(!axes) return false;
  return Object.keys(axes).some(axisId=>{
    const codes=axes[axisId], code=config[axisId];
    return Array.isArray(codes)&&code!=null&&codes.some(entry=>typeof entry==='string'&&entry===String(code));
  });
}

function currentProjectKey(){
  return String(PROJECT_STATE.projKey||(PROJECT_STATE.DS&&PROJECT_STATE.DS.project)||PROJECT_STATE.dsKey||'');
}

export function isPhaseSurfaceAvailable(surfaceId:string, projectKey=currentProjectKey()){
  if(!phaseSurfaceById(surfaceId)) return false;
  return isLocalReview() || isPhaseSurfaceEnabled(surfaceId, projectKey);
}

export function isPhaseSurfaceOffered(surfaceId:string, projectKey=currentProjectKey()){
  return isPhaseSurfaceAvailable(surfaceId, projectKey) && !isPhaseSurfaceUnlisted(surfaceId, projectKey);
}

setDimensionSurfaceGate({available:id=>isPhaseSurfaceAvailable(id), offered:id=>isPhaseSurfaceOffered(id)});
