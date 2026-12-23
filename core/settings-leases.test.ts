// Phase 10 settings owner: every write that lands after an async wait checks its lease, and a
// stale one is dropped while the bookkeeping it owns still settles.
// Run: node --test core/settings-leases.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location = ({ search:'', pathname:'/studio.html' }) as unknown as Location;
const store: Record<string,string> = {};
globalThis.localStorage = ({
  getItem(key:string){ return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
  setItem(key:string, value:unknown){ store[key] = String(value); },
  removeItem(key:string){ delete store[key]; },
}) as unknown as Storage;

// A fetch whose answers the test releases one by one.
interface Held { url:string; body:string; answer(value:unknown, ok?:boolean): void }
let held: Held[] = [];
globalThis.fetch = ((url:string, opts:{body?:string}={}) => new Promise(resolve => {
  held.push({ url:String(url), body:opts.body ?? '', answer:(value, ok=true) => { resolve({ ok, status:ok?200:500, json:async()=>value }); } });
})) as unknown as typeof globalThis.fetch;
const take = (prefix:string): Held => {
  const index = held.findIndex(request => request.url.startsWith(prefix));
  assert.ok(index >= 0, 'a request to '+prefix+' is waiting');
  return must(held.splice(index, 1)[0], 'the held request');
};

const { SETTINGS_STATE } = await import('./state-settings.js');
const { loadBuilderSettings } = await import('./builder-settings.js');
const settingsDoc = (rev:number, project:string) => ({ version:1, _rev:rev, projectAvailability:{[project]:true}, phaseSurfaces:{}, cfgCameraDir:null });

test('a settings load that a newer load superseded installs nothing', async () => {
  held = [];
  const older = loadBuilderSettings();
  const olderRequest = take('/load-settings');
  const newer = loadBuilderSettings();
  take('/load-settings').answer({ ok:true, doc:settingsDoc(9, 'newer') });
  const installed = await newer;
  assert.equal(installed._rev, 9);
  olderRequest.answer({ ok:true, doc:settingsDoc(4, 'older') });
  assert.equal(await older, installed, 'the stale load answers with the document the newer load installed');
  assert.equal(SETTINGS_STATE.BUILDER_SETTINGS, installed, 'the stale document never replaced the newer one');
  assert.equal(SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability.older, undefined);
});

test('a settings load that was superseded asks for nothing more', async () => {
  held = [];
  const older = loadBuilderSettings(), olderRequest = take('/load-settings'), newer = loadBuilderSettings();
  take('/load-settings').answer({ ok:true, doc:settingsDoc(9, 'newer') });
  await newer;
  olderRequest.answer({ ok:false }, false);
  assert.equal((await older)._rev, 9);
  assert.deepEqual(held, []);
});
