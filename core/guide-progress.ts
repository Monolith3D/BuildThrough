import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { PROJECT_STATE } from './state-project.js';
import { activeForm } from './form.js';
import { isGuideAnswerValue } from './form.js';
import type { GuideAnswers } from './form.js';

export const LSGUIDE_PROGRESS = 'monolith_builder_guide_progress_v1';

interface GuideForm { id?:string; slug?:string; title?:string; _rev?:number|string }
interface GuideProgressEntry { ts:number; answers:GuideAnswers; step:number; phase:'package'|'direction' }
interface StoredGuideProgressEntry { ts?:unknown; answers?:unknown; step?:unknown; phase?:unknown }
interface GuideProgressStore { v:1; scopes:Record<string,GuideProgressEntry|StoredGuideProgressEntry> }

function guideProgressScope(qn:GuideForm|null|undefined=activeForm()){
  if(!qn) return '';
  const project = PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'project';
  const dataset = PROJECT_STATE.dsKey || '';
  const formId = qn.id || qn.slug || qn.title || 'form';
  const rev = Number.isFinite(Number(qn._rev)) ? Number(qn._rev) : 0;
  return [project, dataset, formId, rev].map(v=>String(v).replace(/\|/g,'/')).join('|');
}

function cleanGuideAnswers(answers:unknown):GuideAnswers{
  try{
    const clean = JSON.parse(JSON.stringify(answers || {}));
    if(!clean || typeof clean !== 'object' || Array.isArray(clean)) return {};
    const out:GuideAnswers = {};
    for(const [key, value] of Object.entries(clean)) if(isGuideAnswerValue(value)) out[key] = value;
    return out;
  }catch(_){ return {}; }
}

function readGuideProgressStore():GuideProgressStore{
  try{
    if(typeof localStorage === 'undefined') return {v:1, scopes:{}};
    const raw:unknown = JSON.parse(localStorage.getItem(LSGUIDE_PROGRESS) || 'null');
    if(!raw || typeof raw !== 'object' || !('v' in raw) || raw.v !== 1 || !('scopes' in raw) || !raw.scopes || typeof raw.scopes !== 'object') return {v:1, scopes:{}};
    const scopes:GuideProgressStore['scopes'] = {};
    for(const [scope, entry] of Object.entries(raw.scopes as Record<string,unknown>)) if(entry && typeof entry === 'object') scopes[scope] = entry;
    return {v:1, scopes};
  }catch(_){ return {v:1, scopes:{}}; }
}

function writeGuideProgressStore(store:GuideProgressStore){
  try{
    if(typeof localStorage === 'undefined') return false;
    localStorage.setItem(LSGUIDE_PROGRESS, JSON.stringify(store));
    return true;
  }catch(_){ return false; }
}

export function restoreGuideProgress(){
  const scope = guideProgressScope();
  if(!scope || CONFIGURATION_STATE._guideProgressRestoredScope === scope) return false;
  setConfiguration('_guideProgressRestoredScope', scope);
  const entry = readGuideProgressStore().scopes[scope];
  if(!entry || typeof entry !== 'object') return false;
  const answers = cleanGuideAnswers(entry.answers);
  if(!Object.keys(answers).length) return false;
  setConfiguration('guideAnswers', answers);
  setConfiguration('guideStep', Math.max(0, Math.floor(Number(entry.step) || 0)));
  setConfiguration('guidePhase', entry.phase === 'package' ? 'package' : 'direction');
  return true;
}

export function saveGuideProgress(){
  const scope = guideProgressScope();
  if(!scope) return false;
  const store = readGuideProgressStore();
  const answers = cleanGuideAnswers(CONFIGURATION_STATE.guideAnswers);
  if(!Object.keys(answers).length){
    if(store.scopes && store.scopes[scope]) delete store.scopes[scope];
    return writeGuideProgressStore(store);
  }
  store.scopes = store.scopes && typeof store.scopes === 'object' ? store.scopes : {};
  store.scopes[scope] = {
    ts: Date.now(),
    answers,
    step: Math.max(0, Math.floor(Number(CONFIGURATION_STATE.guideStep) || 0)),
    phase: CONFIGURATION_STATE.guidePhase === 'package' ? 'package' : 'direction'
  };
  const scopes = Object.keys(store.scopes);
  if(scopes.length > 8){
    scopes.sort((a,b)=>(Number(store.scopes[b]?.ts) || 0) - (Number(store.scopes[a]?.ts) || 0))
      .slice(8)
      .forEach(k=>delete store.scopes[k]);
  }
  return writeGuideProgressStore(store);
}

export function resetGuideProgress(){
  const scope = guideProgressScope();
  setConfiguration('guideAnswers', {});
  setConfiguration('guideStep', 0);
  setConfiguration('guidePhase', 'direction');
  setConfiguration('guideRecommendation', null);
  setConfiguration('_guideProgressRestoredScope', scope);
  if(!scope) return false;
  const store = readGuideProgressStore();
  if(store.scopes && store.scopes[scope]) delete store.scopes[scope];
  return writeGuideProgressStore(store);
}
