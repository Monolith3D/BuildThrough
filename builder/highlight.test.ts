// Drive the real highlight pass across step boundaries with a clock and browser-boundary doubles. The
// camera tween and the bridge into a step both run while the cursor still rests at the end of the step being
// left, and the next step then lands at its start. A key the next step opens with must stay lit throughout.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';

globalThis.location = ({ search: '', pathname: '/studio.html' } as unknown) as Location;
const { HIGHLIGHT_END_T, activeHighlightUnit, heldHighlightUnit } = await import('../core/playback-units.js');

type Unit = { keys: string[]; win: [number, number] };
type HighlightApi = Pick<typeof import('./app-highlight.js'), 'rebuildUnits' | 'updateMoveHighlight' | 'clearMoveHighlight'>;

// Step 0 ends on a cable route and a clip, step 1 opens on the same route, step 2 starts on other parts,
// and step 2 runs on into its linked step 3 with the same panel. No part belongs to a cart.
const STEPS: Unit[][] = [
  [{ keys: ['occ|bracket'], win: [0, 500] }, { keys: ['route|cable', 'occ|clip'], win: [500, 1000] }],
  [{ keys: ['route|cable'], win: [0, 800] }, { keys: ['occ|tie'], win: [800, 1000] }],
  [{ keys: ['occ|panel'], win: [0, 1000] }],
  [{ keys: ['occ|panel', 'occ|screw'], win: [0, 1000] }],
];
const LINKED: Record<number, number> = { 2: 3 };

let now = 0;
Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
const lit = new Map<string, number>();
const cursor = { cur: 0, t: 0, previewVariant: 0 };
const surfaces = { builderPreview: true };
const player: Record<string, unknown> = {};
const materials = new Map(STEPS.flat().flatMap(unit => unit.keys).map(key => [key, new THREE.MeshStandardMaterial({ name: key })]));
let isRewinding = false;
const doubles: Record<string, unknown> = {
  PLAYER_STATE: player, CURSOR_STATE: cursor, SURFACES_STATE: surfaces,
  SEQUENCE_STATE: { SEQ: { steps: STEPS.map((_, index) => ({ index })) } },
  MODEL_STATE: { registry: new Map([...materials].map(([key, material]) => [key, { meshes: [{ material }] }])) },
  setPlayer: (key: string, value: unknown) => { player[key] = value; },
  stepMotionInvolved: (step: { index: number }) => STEPS[step.index]?.flatMap(unit => unit.keys) ?? [],
  stepHasResolvedFaceHighlights: () => false, consumerStepTiming: () => ({ span: 1000 }),
  playbackSubstepUnits: (index: number) => STEPS[index] ?? [], HIGHLIGHT_END_T, activeHighlightUnit, heldHighlightUnit,
  builderCalloutName: (_seq: unknown, _head: number, keys: string[]) => keys.join(' + '),
  displayedStep: (index: number) => index, chainNext: (index: number) => LINKED[index] ?? null,
  adjacentPreviewStep: (dir: number) => STEPS[cursor.cur + dir] && LINKED[cursor.cur] == null ? cursor.cur + dir : null,
  manualJobsActive: () => false, rewinding: () => isRewinding, $: () => null, selEmissive: () => 1,
  setPartHighlight: (material: THREE.MeshStandardMaterial, iv: number) => { if (iv > 0) lit.set(material.name, iv); else lit.delete(material.name); },
};
// Every module the highlight pass imports, apart from three, answers from the doubles above.
const STUBS: Record<string, string[]> = {
  '../core/state-player.js': ['PLAYER_STATE', 'setPlayer'], '../core/state-cursor.js': ['CURSOR_STATE'],
  '../core/state-surfaces.js': ['SURFACES_STATE'], '../core/state-sequence.js': ['SEQUENCE_STATE'], '../core/state-model.js': ['MODEL_STATE'],
  '../core/checked.js': ['at'], '../core/consumer-player.js': ['consumerStepTiming'],
  '../core/playback-units.js': ['HIGHLIGHT_END_T', 'activeHighlightUnit', 'heldHighlightUnit', 'playbackSubstepUnits'],
  '../core/callout-name.js': ['builderCalloutName', 'manualPartName'], '../core/narration-duplicates.js': ['narrationCalloutRows'],
  '../core/appearance.js': ['selEmissive', 'setPartHighlight'], '../core/sequence.js': ['meshInBuild', 'stepInvolved', 'stepMotionInvolved'],
  '../core/scoped-operations.js': ['stepHasResolvedFaceHighlights'], './app.js': ['$'], './app-frame-loop.js': ['invalidate'],
  './app-tracker.js': ['onTrackerBomArrived', 'trackerAttachContents', 'trackerForgetDecorated', 'trackerIntroducedRows', 'trackerIsAssembly', 'trackerKeysContents', 'trackerRowDecorate'],
  '../core/stage-tracker.js': ['TRACKER_SINGLE_COUNT', 'trackerLegendCopies', 'trackerLegendRows', 'trackerParts'],
  './app-playback.js': ['manualJobsActive', 'rewinding'], './app-stage-nav.js': ['displayedStep', 'chainNext', 'adjacentPreviewStep'],
};
Object.assign(globalThis, { highlightDoubles: doubles });
const stub = (names: string[]) => 'data:text/javascript,' + encodeURIComponent(names.map(name => typeof doubles[name] === 'function' || !(name in doubles)
  ? `export const ${name}=(...a)=>globalThis.highlightDoubles.${name}?.(...a);`
  : `export const ${name}=globalThis.highlightDoubles.${name};`).join('\n'));
registerHooks({ resolve(specifier, context, next) {
  const names = context.parentURL?.includes('/builder/app-highlight.ts') ? STUBS[specifier] : undefined;
  return names ? { url: stub(names), shortCircuit: true } : next(specifier, context);
} });

let opened = 0;
async function stage() {
  now = 0; isRewinding = false; lit.clear(); Object.assign(cursor, { cur: 0, t: 0 }); surfaces.builderPreview = true;
  Object.assign(player, { hlUnits: [], manualJobs: [], _hlPrev: new Set(), _fade: new Map(), annoSpan: 1000, pvTrans: null, camTween: null });
  const api = await import(new URL(`./app-highlight.ts?stage=${String(++opened)}`, import.meta.url).href) as HighlightApi;
  const frame = (ms = 50) => { now += ms; api.updateMoveHighlight(); };
  const go = (index: number, t = 0) => { cursor.cur = index; cursor.t = t; api.rebuildUnits(); frame(0); };
  const steady = (key: string) => (lit.get(key) ?? 0) >= 0.5 && !(player._fade as Map<string, number>).has(key);
  return { frame, go, steady, api };
}

test('a smart object the next step opens with stays lit through the camera tween and the bridge', async () => {
  const s = await stage();
  s.go(0);
  assert.ok(s.steady('occ|bracket'), 'the first unit lights at the start');
  cursor.t = 0.7; s.frame();
  assert.ok(s.steady('route|cable') && s.steady('occ|clip'), 'the last unit lights while it runs');
  cursor.t = 1;
  const seen: boolean[] = [];
  const watch = () => { seen.push(s.steady('route|cable')); };
  s.frame(); watch();
  player.camTween = {};
  for (let i = 0; i < 4; i++) { s.frame(); watch(); }
  assert.equal(lit.has('occ|clip'), false, 'the clip does not continue and has faded out cleanly');
  player.camTween = null; player.pvTrans = {};
  for (let i = 0; i < 4; i++) { s.frame(); watch(); }
  player.pvTrans = null;
  s.go(1); watch();
  for (let i = 0; i < 4; i++) { cursor.t += 0.1; s.frame(); watch(); }
  assert.deepEqual(seen.filter(on => !on), [], 'the cable never fades at the end of the step, in the tween, in the bridge or on landing');
  assert.equal(lit.has('occ|tie'), false, 'the next step\'s later unit waits for its turn');
});

test('a standalone part stays lit into its linked step, and a part that does not continue fades', async () => {
  const s = await stage();
  s.go(1, 0.9);
  assert.ok(s.steady('occ|tie'), 'the step ends on the tie');
  cursor.t = 1; player.camTween = {};
  for (let i = 0; i < 4; i++) s.frame();
  assert.equal(lit.size, 0, 'nothing of the tie step continues into the panel step, so the tween runs unlit');
  player.camTween = null;
  s.go(2); cursor.t = 1; s.frame();
  assert.ok(s.steady('occ|panel'), 'the panel holds at the end of its step');
  s.go(3);
  assert.ok(s.steady('occ|panel'), 'the linked step opens with the panel still lit');
  assert.equal(lit.has('occ|screw'), true, 'and lights the screw with it');
});

test('leaving the stage or rewinding never leaves a held highlight lit', async () => {
  const s = await stage();
  s.go(0); cursor.t = 1; s.frame();
  assert.ok(s.steady('route|cable'), 'the cable holds at the end of the step');
  s.api.clearMoveHighlight();
  surfaces.builderPreview = false;
  s.frame(); s.frame(200);
  assert.equal(lit.size, 0, 'clearing the highlight on the way out drops the hold');
  surfaces.builderPreview = true;
  s.go(1, 1);
  cursor.t = 0.5; s.frame(); s.frame(200);
  assert.deepEqual([...lit.keys()], ['route|cable'], 'scrubbing back into the step shows only the unit running there');
  isRewinding = true;
  s.frame(); s.frame(200);
  assert.equal(lit.size, 0, 'rewinding drops active highlights cleanly');
});
