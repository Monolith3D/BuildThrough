// Headless tests for the global builder settings document.
// Run: node core/builder-settings.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

globalThis.location = ({ search:'', pathname:'/studio.html' }) as unknown as Location;

const store: Record<string,string> = {};
globalThis.localStorage = ({
  getItem(key:string){ return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
  setItem(key:string, value:unknown){ store[key] = String(value); },
  removeItem(key:string){ delete store[key]; }
}) as unknown as Storage;
store.monolith_studio_ui_v1 = JSON.stringify({cfgCamDir:[0.1,0.2,0.3]});

// The request options a settings request sends.
interface FetchOptions { body?:string }
let fetchLog:{url:string; opts:FetchOptions}[]=[];
globalThis.fetch = (async (url:string, opts:FetchOptions={})=>{
  fetchLog.push({url:String(url), opts});
  if(String(url).startsWith('/load-settings')){
    return {ok:true, json:async()=>({ok:true, doc:{version:1,_rev:2,projectAvailability:{alpha:false},phaseSurfaces:{beta:{'builder.guide':true}}}})};
  }
  if(String(url).startsWith('/save-settings')){
    return {ok:true, json:async()=>({ok:true, rev:3})};
  }
  return {ok:false, status:404, json:async()=>({ok:false,error:'missing'})};
}) as unknown as typeof globalThis.fetch;

const { SETTINGS_STATE } = await import('./state-settings.js');
const {
  loadBuilderSettings,
  normalizeBuilderSettingsDoc
} = await import('./builder-settings.js');

const eq = (actual:unknown, expected:unknown, msg:string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

test('the normalizer strips invalid settings values', () => {
  const normalized=normalizeBuilderSettingsDoc({
    version:1,
    _rev:4,
    projectAvailability:{alpha:false, bad:'no', 'bad/key':true},
    phaseSurfaces:{beta:{'builder.guide':true, bad:'yes'}, 'bad/key':{'builder.guide':false}},
    cfgCameraDir:[1,2,3]
  });
  eq(normalized, {version:1,_rev:4,projectAvailability:{alpha:false},phaseSurfaces:{beta:{'builder.guide':true}},cfgCameraDir:[1,2,3]}, 'normalizer strips invalid settings values');

  eq(normalizeBuilderSettingsDoc({cfgCameraDir:[1,'bad',3]}).cfgCameraDir, null, 'normalizer rejects invalid camera direction');
});

test('load-settings applies the durable document', async () => {
  await loadBuilderSettings();
  eq(SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability.alpha, false, 'load-settings project availability applied');
  eq(must(SETTINGS_STATE.BUILDER_SETTINGS.phaseSurfaces.beta,'beta phase surfaces')['builder.guide'], true, 'load-settings phase surfaces applied');
  eq(SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir, [0.1,0.2,0.3], 'load-settings migrates legacy configure camera direction when durable doc has none');
  eq(SETTINGS_STATE.cfgCamDir, [0.1,0.2,0.3], 'loaded configure camera direction reaches live state');
  eq(at(fetchLog,0).url, '/load-settings?name=builder', 'settings loader asks endpoint first');
  eq(SETTINGS_STATE._builderSettingsLoadStatus.reason, 'local-migration', 'legacy configure camera migration is visible');
  eq(SETTINGS_STATE._builderSettingsLoadStatus.recoveryAvailable, true, 'legacy configure camera migration remains a durability risk until saved');
});

test('cache fallback when durable settings fail', async () => {
  fetchLog=[];
  delete store.monolith_builder_settings_v1;
  store.monolith_builder_settings_v1 = JSON.stringify({
    version:1,
    _rev:8,
    projectAvailability:{gamma:false},
    phaseSurfaces:{gamma:{assemble:false}},
    cfgCameraDir:[0.7,0.8,0.9]
  });
  globalThis.fetch = (async (url:string, opts:FetchOptions={})=>{
    fetchLog.push({url:String(url), opts});
    if(String(url).startsWith('/load-settings')) return {ok:false, status:503, json:async()=>({ok:false,error:'offline'})};
    if(String(url)==='variants/_settings/builder.json') return {ok:false, status:404, json:async()=>({ok:false})};
    if(String(url).startsWith('/save-settings')) return {ok:true, json:async()=>({ok:true, rev:9})};
    return {ok:false, status:404, json:async()=>({ok:false})};
  }) as unknown as typeof globalThis.fetch;
  await loadBuilderSettings();
  eq(SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability.gamma, false, 'cache fallback applies project availability when durable settings fail');
  eq(must(SETTINGS_STATE.BUILDER_SETTINGS.phaseSurfaces.gamma,'gamma phase surfaces').assemble, false, 'cache fallback applies phase surfaces when durable settings fail');
  eq(SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir, [0.7,0.8,0.9], 'cache fallback applies configure camera direction when durable settings fail');
  eq(SETTINGS_STATE._builderSettingsLoadStatus.recoveryAvailable, true, 'cache fallback records recovery status');
  eq(SETTINGS_STATE._builderSettingsLoadStatus.reason, 'load-error-cache', 'cache fallback records load-error-cache reason');
});
