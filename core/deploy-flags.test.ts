import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEPLOY_FLAGS, LOCAL_PATHS_KEY, LOCAL_PATHS_PARAM, UNWRITTEN_GUIDE_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO, WITHHELD_PATH_NOTE, WITHHELD_PATH_TITLE, deliverablesEnabled, deployFlags, guidedSetupEnabled, isLocalHost, localPathsShown } from './deploy-flags.js';

const DEFAULTS={guidedSetup:false, deliverables:true};

// Defaults: Guided Setup is off by default while Download & prepare is on,
// so the BOM stays reachable across projects while guide flows are gated.
test('defaults: the guide flows are withheld and Download is offered', () => {
  assert.deepEqual(deployFlags(), DEFAULTS, 'the guide flows are withheld; Download & prepare is offered');
  assert.equal(DEFAULT_DEPLOY_FLAGS.guidedSetup, false, 'Guided Setup is off by default');
  assert.equal(DEFAULT_DEPLOY_FLAGS.deliverables, true, 'Download & prepare is on, so the BOM is reachable');
  assert.equal(Object.isFrozen(DEFAULT_DEPLOY_FLAGS), true, 'defaults are immutable');
  assert.equal(guidedSetupEnabled(), false);
  assert.equal(deliverablesEnabled(), true);
});

// Nothing is deleted: one override per flag restores the flow.
test('one override per flag restores the flow', () => {
  globalThis.MONOLITH_DEPLOY_FLAGS={guidedSetup:true, deliverables:true};
  assert.deepEqual(deployFlags(), {guidedSetup:true, deliverables:true}, 'the hosting page can turn every flow back on');
  assert.equal(guidedSetupEnabled(), true);
  assert.equal(deliverablesEnabled(), true);
});

// Only boolean overrides count; anything else leaves the default in place.
test('only boolean overrides count', () => {
  globalThis.MONOLITH_DEPLOY_FLAGS={guidedSetup:'yes'};
  assert.equal(guidedSetupEnabled(), false, 'a non-boolean override is ignored');
  globalThis.MONOLITH_DEPLOY_FLAGS={unknownFlag:true};
  assert.deepEqual(deployFlags(), DEFAULTS, 'unknown keys never leak into the flag set');
  globalThis.MONOLITH_DEPLOY_FLAGS=[true];
  assert.equal(guidedSetupEnabled(), false, 'an array is not an override object');
  globalThis.MONOLITH_DEPLOY_FLAGS=undefined;
  assert.equal(guidedSetupEnabled(), false, 'removing the override restores the default');
});

// The flag is read live, not cached, so a page can decide before boot without a module reload.
test('the flag is read live, not cached', () => {
  globalThis.MONOLITH_DEPLOY_FLAGS={guidedSetup:true};
  assert.equal(guidedSetupEnabled(), true);
  globalThis.MONOLITH_DEPLOY_FLAGS=undefined;
});

// Local review: a page from this computer or the LAN shows the printed and sheet-metal guides with
// nothing to type; `?allpaths=0` withholds them there and is remembered. A public host never does.
test('local review', () => {
  ['localhost','127.0.0.1','192.168.1.20','10.0.0.5','172.20.4.1','builder.local','[::1]'].forEach(host=>
    assert.equal(isLocalHost(host), true, host+' is local'));
  ['','example.com','builder.example.org','8.8.8.8','172.32.0.1','192.169.1.1','11.0.0.1'].forEach(host=>
    assert.equal(isLocalHost(host), false, (host||'(empty)')+' is not local'));
  assert.equal(LOCAL_PATHS_PARAM, 'allpaths');

  const stored=new Map<string,string>();
  globalThis.localStorage=({getItem:(k: string)=>stored.has(k)?stored.get(k):null, setItem:(k: string,v: string)=>stored.set(k,String(v)), removeItem:(k: string)=>stored.delete(k)}) as unknown as Storage;
  const visit=(hostname: string,search: string)=>{ globalThis.location=({hostname, search}) as unknown as Location; };

  visit('192.168.1.20','');
  assert.equal(localPathsShown(), true, 'a local page shows the guides with nothing typed');
  assert.deepEqual(deployFlags(), DEFAULTS, 'local review is separate from application deployment flags');
  assert.equal(stored.size, 0, 'and nothing had to be remembered');
  visit('192.168.1.20','?allpaths=0');
  assert.equal(localPathsShown(), false, 'a local page can read as a visitor reads it');
  assert.equal(stored.get(LOCAL_PATHS_KEY), '0', 'and the browser remembers that');
  visit('192.168.1.20','');
  assert.equal(localPathsShown(), false, 'a later visit without the query stays withheld');
  visit('127.0.0.1','?allpaths=1');
  assert.equal(localPathsShown(), true, '?allpaths=1 restores them');
  assert.equal(stored.has(LOCAL_PATHS_KEY), false, 'and forgets the choice again');

  visit('example.com','');
  assert.equal(localPathsShown(), false, 'a public host keeps the deployed default');
  visit('example.com','?allpaths=1');
  assert.equal(localPathsShown(), false, 'a public host ignores the query');
  stored.set(LOCAL_PATHS_KEY,'0');
  visit('example.com','');
  assert.equal(localPathsShown(), false, 'and ignores a stored choice');
  stored.clear();

  visit('127.0.0.1','');
  globalThis.localStorage=({getItem:()=>{ throw new Error('blocked'); }, setItem:()=>{ throw new Error('blocked'); }, removeItem:()=>{}}) as unknown as Storage;
  assert.equal(localPathsShown(), true, 'blocked storage still shows them locally');
  visit('example.com','');
  assert.equal(localPathsShown(), false, 'blocked storage changes nothing on a public host');
  Reflect.deleteProperty(globalThis,'location');
  Reflect.deleteProperty(globalThis,'localStorage');
  assert.deepEqual(deployFlags(), DEFAULTS, 'no page, no local review');
});

test('withheld-path fallbacks are neutral: no vendor and no promise of a future guide', () => {
  for (const text of [WITHHELD_PATH_TITLE, WITHHELD_PATH_NOTE, UNWRITTEN_GUIDE_INTRO, WITHHELD_PATH_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO]) {
    assert.ok(text.trim().length > 0, 'fallback text is non-empty');
    assert.doesNotMatch(text, /\bLDO\b|printed|sheet[- ]metal/i, 'fallback names no vendor or project option');
    assert.doesNotMatch(text, /coming soon|not written yet/i, 'fallback makes no promise of a future guide');
  }
});
