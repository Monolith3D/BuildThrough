import { PROJECTS } from './projects.js';
import { SETTINGS_STATE } from './state-settings.js';
import { isLocalReview } from './deploy-flags.js';

type ProjectAvailability = Record<string, boolean>;

const LSPROJECTS = 'monolith_builder_project_availability_v1';

export function projectDefaultEnabled(key:string){
  const p=PROJECTS[key];
  return !!(p && p.sets && p.sets.length && p.enabled!==false);
}

function loadProjectAvailability():ProjectAvailability{
  if(SETTINGS_STATE.BUILDER_SETTINGS && SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability && typeof SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability==='object'){
    return SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability;
  }
  try{
    if(typeof localStorage==='undefined') return {};
    const raw=JSON.parse(localStorage.getItem(LSPROJECTS)||'{}');
    if(!raw || typeof raw!=='object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((entry):entry is [string,boolean]=>typeof entry[1]==='boolean'));
  }catch(_){ return {}; }
}

export function isProjectShipped(key:string){
  const saved=loadProjectAvailability();
  if(Object.prototype.hasOwnProperty.call(saved, key)) return !!saved[key];
  return projectDefaultEnabled(key);
}

export function isProjectEnabled(key:string){
  if(isLocalReview()) return projectDefaultEnabled(key);
  return isProjectShipped(key);
}
