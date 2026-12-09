import { builderSettingsSkeleton as documentSkeleton, cleanBoolMap, cleanDir, cleanNestedBoolMap, isObj, normalizeBuilderSettingsDoc } from './builder-settings-document.js';
import type { BuilderSettingsDocument } from './builder-settings-document.js';
export { normalizeBuilderSettingsDoc } from './builder-settings-document.js';
export type { BuilderSettingsDocument } from './builder-settings-document.js';
function builderSettingsSkeleton():BuilderSettingsDocument { return documentSkeleton(); }
import { SETTINGS_STATE, beginSettingsLoad, setSettings, unsetSettings } from './state-settings.js';
import { builderPage, staticBundleId, fetchData } from './data-transport.js';

const LSBUILDER_SETTINGS = 'monolith_builder_settings_v1';
const LSPROJECTS_LEGACY = 'monolith_builder_project_availability_v1';
const LSPHASE_SURFACES_LEGACY = 'monolith_builder_phase_surface_availability_v1';
const LSUI_LEGACY = 'monolith_studio_ui_v1';

export interface SettingsLoadStatus { reason:string;detail:string;recoveryAvailable:boolean }

const BUILDER_DEPLOY = builderPage();

function readJsonLocal(key:string):unknown{
  try{
    if(typeof localStorage==='undefined') return null;
    const raw=localStorage.getItem(key);
    return raw?JSON.parse(raw):null;
  }catch(_){ return null; }
}

function legacySettingsDoc(){
  const doc=builderSettingsSkeleton();
  const projects=cleanBoolMap(readJsonLocal(LSPROJECTS_LEGACY));
  const phaseRaw=readJsonLocal(LSPHASE_SURFACES_LEGACY);
  const phases=cleanNestedBoolMap(phaseRaw);
  doc.projectAvailability=projects;
  doc.phaseSurfaces=phases;
  const ui=readJsonLocal(LSUI_LEGACY);
  doc.cfgCameraDir=isObj(ui)?cleanDir(ui.cfgCamDir):null;
  return doc;
}

function localSettingsDoc(){
  const existing=normalizeBuilderSettingsDoc(readJsonLocal(LSBUILDER_SETTINGS));
  const legacy=legacySettingsDoc();
  return normalizeBuilderSettingsDoc(Object.assign(existing, {
    projectAvailability:Object.assign({}, legacy.projectAvailability, existing.projectAvailability),
    phaseSurfaces:Object.assign({}, legacy.phaseSurfaces, existing.phaseSurfaces),
    cfgCameraDir:cleanDir(existing.cfgCameraDir) || cleanDir(legacy.cfgCameraDir)
  }));
}

function localContributesToDurable(durableDoc:unknown, localDoc:unknown){
  const durable=normalizeBuilderSettingsDoc(durableDoc);
  const local=normalizeBuilderSettingsDoc(localDoc);
  for(const key of Object.keys(local.projectAvailability)){
    if(!Object.prototype.hasOwnProperty.call(durable.projectAvailability, key)) return true;
  }
  for(const project of Object.keys(local.phaseSurfaces)){
    const localProject=local.phaseSurfaces[project]||{};
    const durableProject=durable.phaseSurfaces[project]||{};
    for(const surface of Object.keys(localProject)){
      if(!Object.prototype.hasOwnProperty.call(durableProject, surface)) return true;
    }
  }
  return !!(cleanDir(local.cfgCameraDir) && !cleanDir(durable.cfgCameraDir));
}

function installSettingsDoc(doc:unknown, status:SettingsLoadStatus|null|undefined){
  setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc(doc));
  const cameraDir=cleanDir(SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir);
  if(cameraDir){
    setSettings('cfgCamDir', cameraDir.slice());
    setSettings('_cfgCameraDirFromSettings', true);
  } else {
    unsetSettings('cfgCamDir');
    setSettings('_cfgCameraDirFromSettings', false);
  }
  setSettings('_builderSettingsLoadStatus', status||{reason:'loaded', detail:'', recoveryAvailable:false});
  return SETTINGS_STATE.BUILDER_SETTINGS;
}

async function fetchJson(url:string):Promise<unknown>{
  const r=await fetchData(url);
  if(!r.ok) throw new Error(url+' HTTP '+r.status);
  return r.json();
}

export async function loadBuilderSettings(){
  const lease=beginSettingsLoad();
  let doc=null, failure='';
  if(!staticBundleId()) try{
    const j=await fetchJson('/load-settings?name=builder');
    if(isObj(j)&&j.ok) doc=j.doc;
    else failure=(isObj(j)&&typeof j.error==='string'&&j.error)||'load-settings returned not ok';
  }catch(e){ failure=e instanceof Error?e.message:String(e||'load-settings failed'); }
  if(!doc){
    try{
      doc=await fetchJson('variants/_settings/builder.json');
      failure='';
    }catch(e){
      if(!failure) failure=e instanceof Error?e.message:String(e||'settings file missing');
    }
  }
  if(!lease.current()) return SETTINGS_STATE.BUILDER_SETTINGS;
  if(doc){
    let localMigration=false;
    if(!BUILDER_DEPLOY){
      const durable=normalizeBuilderSettingsDoc(doc);
      const local=localSettingsDoc();
      localMigration=localContributesToDurable(durable, local);
      doc=normalizeBuilderSettingsDoc(Object.assign({}, local, durable, {
        projectAvailability:Object.assign({}, local.projectAvailability, durable.projectAvailability||{}),
        phaseSurfaces:Object.assign({}, local.phaseSurfaces, durable.phaseSurfaces||{}),
        cfgCameraDir:cleanDir(durable.cfgCameraDir) || cleanDir(local.cfgCameraDir)
      }));
    }
    return installSettingsDoc(doc, localMigration
      ? {reason:'local-migration', detail:'Legacy browser-only builder settings were merged into the editable settings document. Save builder settings before relying on deployed builder output.', recoveryAvailable:true}
      : {reason:'loaded', detail:'', recoveryAvailable:false});
  }
  const local=!BUILDER_DEPLOY ? localSettingsDoc() : null;
  if(local && (Object.keys(local.projectAvailability).length || Object.keys(local.phaseSurfaces).length || cleanDir(local.cfgCameraDir))){
    return installSettingsDoc(local, {reason:failure?'load-error-cache':'missing-durable-cache', detail:failure, recoveryAvailable:true});
  }
  return installSettingsDoc(builderSettingsSkeleton(), {reason:failure?'load-error':'missing-durable', detail:failure, recoveryAvailable:false});
}
