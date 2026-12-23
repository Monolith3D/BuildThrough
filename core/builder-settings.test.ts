// Headless tests for the global builder settings document.
// Run: node core/builder-settings.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.ts';

globalThis.location = ({ search:'', pathname:'/studio.html' }) as unknown as Location;

const store: Record<string,string> = {};
globalThis.localStorage = ({
  getItem(key:string){ return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
  setItem(key:string, value:unknown){ store[key] = String(value); },
  removeItem(key:string){ delete store[key]; }
}) as unknown as Storage;

// The request options a settings request sends.
interface FetchOptions { body?:string }
const fetchLog:{url:string; opts:FetchOptions}[]=[];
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

const { SETTINGS_STATE } = await import('./state-settings.ts');
const {
  loadBuilderSettings,
  normalizeBuilderSettingsDoc
} = await import('./builder-settings.ts');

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
  eq(at(fetchLog,0).url, '/load-settings?name=builder', 'settings loader asks endpoint first');
});

test('settings the server does not have are read from the file beside the page', async () => {
  globalThis.fetch = (async (url:string) => ({ok:true, json:async()=>String(url).startsWith('/load-settings') ? {ok:true, doc:null} : {version:1, projectAvailability:{gamma:true}}})) as unknown as typeof globalThis.fetch;
  await loadBuilderSettings();
  eq(SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability, {gamma:true}, 'the file counts');
});

test('without settings anywhere the empty document stands, and the console says why', async () => {
  globalThis.fetch = (async () => ({ok:false, status:503, json:async()=>({ok:false})})) as unknown as typeof globalThis.fetch;
  const said: string[]=[], warn=console.warn;
  console.warn=(...args: unknown[])=>{ said.push(args.join(' ')); };
  try{ await loadBuilderSettings(); } finally{ console.warn=warn; }
  eq(SETTINGS_STATE.BUILDER_SETTINGS, {version:1,_rev:0,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null}, 'nothing is switched on or off');
  eq(said, ['[builder] settings: load-settings HTTP 503'], 'the first failure is named');
});
