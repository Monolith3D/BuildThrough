// A failed boot shows the error banner and nothing else. Before this gate, a Builder whose sequence
// failed to load (on desktop and phone) left the shell chrome on screen in its un-booted state: a bar
// offering Repeat / Animate / Play all / Exit and keyboard hints over a scene that had nothing in it.
//
// The shell mounts in one go (builder/shell.ts), so every control exists before the sequence, the matrix
// and the project are in. Three rules keep that true, and this pins them in source because the
// Builder module cannot boot outside a browser (three, a canvas, a GLTF loader); the live behaviour is
// checked in headless Edge.
//
//   1. The chrome is gated on a body state class, hidden until the class is there.
//   2. Exactly one function adds that class, and it runs only on the boot success continuation.
//   3. A failure keeps the chrome hidden, drops the load cover and shows the banner - nothing else.
//   4. A failure also takes the model away. Geometry loads before the sequence, so the first cut left a
//      half-loaded printer standing behind the banner; a failed boot is the dark weave and the banner alone.
//
// Run from the repo root:  node builder/boot-gate-source.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at } from '../core/checked.js';
import { builderAppSource } from './app-source.support.ts';

const app=builderAppSource;
const styles=readFileSync(new URL('../core/studio.css', import.meta.url), 'utf8');
const shell=readFileSync(new URL('./shell.ts', import.meta.url), 'utf8');

// Matches found by one section and read again by a later one, in file order.
let gate: RegExpMatchArray, success: string, failure: string;

// ── 1. the gate itself ─────────────────────────────────────────────────────────────────────────
test('the gate itself', ()=>{
const gateMatch=styles.match(/^\s*body\.bootgate:not\(\.booted\) :is\(([^)]*)\)\{([^}]*)\}/m);
assert.ok(gateMatch, 'core/studio.css carries one boot gate keyed on body.bootgate without .booted');
gate=gateMatch;

// visibility, not display: the chrome keeps its box while it waits, so the boot's own measuring
// (tiles, thumbnails, header centring, the config island) reads real geometry and the reveal under
// the load cover costs no reflow.
assert.match(at(gate,2), /visibility:hidden !important;/, 'the gated chrome is hidden by visibility, so its layout still resolves while it waits');
assert.doesNotMatch(at(gate,2), /display:none/, 'display:none would collapse the boxes the boot measures');

// Every piece of chrome the shell mounts is behind the gate. The render viewport and the backdrop are
// deliberately NOT: the boot needs a live canvas to size and draw into, and the failure half below is
// what takes the model away afterwards.
const gated=at(gate,1).split(',').map(s=>s.trim());
for(const selector of ['.play','#pvTop','#pvCap','#viewCtl','#cfgTop','#cfgBar','#buildPanel','#guidePanel','#delivPanel']){
  assert.ok(gated.includes(selector), 'the boot gate covers '+selector);
}
for(const scene of ['#c','.weave','.weaveGlow']){
  assert.ok(!gated.includes(scene), 'the boot gate leaves '+scene+' alone - a booting canvas must stay live');
}
// Every surface the shell mounts directly under .stage (4-space indent - nested ids ride with their
// panel) is behind the gate, so a new one cannot be added and quietly escape it.
const mounted=[...shell.matchAll(/^ {4}<div id="([A-Za-z]+)"/gm)].map(m=>'#'+m[1]);
assert.ok(mounted.length>=5, 'the shell surfaces were found');
for(const id of mounted){
  assert.ok(gated.includes(id), 'shell surface '+id+' is behind the boot gate');
}
});

// ── 2. one marker, on the success continuation only ────────────────────────────────────────────
test('one marker, on the success continuation only', ()=>{
assert.match(app, /document\.body\.classList\.add\('bootgate'\);/, 'the deployed Builder arms the gate as it mounts the shell');
assert.equal((app.match(/'bootgate'/g)||[]).length, 1, 'the gate is armed in exactly one place');

assert.match(app, /function markBootComplete\(\): void \{\s*bootComplete\s*=\s*true;\s*document\.body\.classList\.add\('booted'\);\s*\}/, 'one function opens the gate');
assert.equal((app.match(/classList\.add\('booted'\)/g)||[]).length, 1, "'booted' is added in exactly one place");
assert.doesNotMatch(app, /classList\.toggle\('booted'|classList\.remove\('booted'/, 'the boot marker is never toggled or taken back');

// It runs after the sequence (loadDataset's loadSequence hook), the project (loadProjectData) and the
// matrix (applyInitialRoute) are all in, and after the surface has applied its own state classes.
assert.match(app, /await applyInitialRoute\(\);\s*\n\s*markBootComplete\(\);/, 'the gate opens only once the route - and with it the matrix - has been applied');
const bootChain=app.match(/\}\)\.then\(async \(\)\s*=>\s*\{[\s\S]*?\n\}\);\s*$/);
assert.ok(bootChain, 'the boot chain is still one then/catch pair at the end of the module');
const halves=bootChain[0].split(/\}\)\.catch\(/);
const catchHalf=halves[1];
assert.ok(catchHalf, 'the boot chain still has its catch');
success=at(halves,0); failure=catchHalf;
assert.match(success, /markBootComplete\(\);/, 'the marker lives on the success continuation');
assert.doesNotMatch(failure, /markBootComplete|booted/, 'the failure path never opens the gate');

// The reveal happens under the load cover, so the normal boot shows no flash of un-booted controls.
assert.match(success, /markBootComplete\(\);[\s\S]*await readerSurfaces\.thumbsSettled\(\);[\s\S]*await hideLoading\(\);/, 'the chrome is revealed behind the cover, which only then fades');
});

// ── 3. the failure is banner-only ──────────────────────────────────────────────────────────────
test('the failure is banner-only', ()=>{
assert.match(failure, /hideLoadingNow\(\);/, 'a failed boot drops the load cover');
assert.match(failure, /showError\(e\.message\s*\|\|\s*e\);/, 'a failed boot shows the error banner');

// The window handlers report through the same seam, so an uncaught error during boot also uncovers the
// page it is reporting on instead of leaving the reader staring at the loading bar forever - and takes
// the same failure state with it.
const seam=app.match(/function showError\(msg: unknown\): unknown \{[\s\S]*?\n\}/);
assert.ok(seam, 'every failure still reports through one showError seam');
assert.match(seam[0], /if\s*\(!bootComplete\)\s*\{/, 'the seam separates a boot failure from a later one');
assert.match(seam[0], /hideLoadOverlayNow\(\);/, 'an error before the reveal drops the cover');
assert.match(seam[0], /document\.body\.classList\.add\('bootfailed'\);/, 'an error before the reveal seals the page as a failed boot');
assert.match(app, /window\.addEventListener\('error',\s*e\s*=>\s*reportRuntimeFailure\(/, 'uncaught errors go through the same seam');
assert.match(app, /window\.addEventListener\('unhandledrejection',\s*e\s*=>\s*reportRuntimeFailure\(/, 'rejected promises go through the same seam');
// An error that cannot name itself is not worth a banner once the app is up: WebKit reports a cross-origin
// or internal throw as an empty message or the bare string "Script error.", and a reader on an iPad got that
// banner over a Builder that was working. It goes to the console with its source instead.
assert.match(app, /function unnamedFailure\(text: string\): boolean \{[\s\S]*?t\s*===\s*'script error'[\s\S]*?t\s*===\s*'promise rejection';/,
  'an unnamed failure is recognised by its own predicate');
assert.match(app, /if\s*\(bootComplete\s*&&\s*unnamedFailure\(text\)\)\s*\{[\s\S]*?console\.error\('\[builder\] uncaught'/,
  'after boot an unnamed failure is logged with its source rather than shown');
assert.match(app, /return showError\(text\);/,
  'and anything that names itself still raises the banner, at any time');
});

// ── the failure half: the model goes with the chrome ───────────────────────────────────────────
test('the failure half: the model goes with the chrome', ()=>{
// Geometry loads before the sequence, so without this a failed boot left a half-loaded printer standing
// behind the banner. Only the render viewport is dropped; .weave/.weaveGlow are
// CSS backdrop and stay, so a failed boot is the dark weave and the banner.
const failedRule=styles.match(/^\s*body\.bootfailed ([^{]*)\{([^}]*)\}/m);
assert.ok(failedRule, 'core/studio.css drops the model on a failed boot');
assert.equal(at(failedRule,1).trim(), '#c', 'only the render viewport goes - the weave backdrop stays');
assert.match(at(failedRule,2), /visibility:hidden !important;/, 'the viewport is hidden, not collapsed out of the layout');
assert.doesNotMatch(styles, /body\.bootfailed[^{]*\.weave/, 'the weave backdrop is never part of the failure hide');
assert.equal((styles.match(/body\.bootfailed/g)||[]).length, 1, 'the failure state drives exactly one rule');

// It is a failure-only state: nothing adds it on the way through a normal boot, and nothing takes it back.
assert.equal((app.match(/'bootfailed'/g)||[]).length, 1, "'bootfailed' is set in exactly one place");
assert.doesNotMatch(app, /classList\.remove\('bootfailed'|classList\.toggle\('bootfailed'/, 'the failure state is never taken back');
assert.doesNotMatch(success, /bootfailed/, 'the success continuation never marks a failure');

// A matrix failure on the #project/CODE/stage/step route is a failed boot like any other: it must reach
// the one catch above, not be swallowed into a half-open surface behind a banner.
const route=app.match(/function applyInitialRoute\(\)\s*\{[\s\S]*?\n\}/);
assert.ok(route, 'the initial route is still one function');
assert.doesNotMatch(route[0], /\.catch\(/, 'the route does not swallow a boot data failure');
assert.match(route[0], /return \(MATRIX_STATE\.MAT\s*\?\s*Promise\.resolve\(MATRIX_STATE\.MAT\)\s*:\s*loadMatrix\(\)\)\.then\(\(\)\s*=>\s*\{/, 'the route still loads the matrix for a coded address (unless a carrying sequence already waited for it)');

// The banner's own dismissal is untouched by the gate: it is appended to <body>, outside the gated
// shell, so Dismiss stays clickable with every control hidden.
assert.doesNotMatch(at(gate,1), /err-banner|errBanner/, 'the error banner is never gated');
});
