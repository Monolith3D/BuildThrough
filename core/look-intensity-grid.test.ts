// The look INTENSITY grid: every intensity control (exposure, environment strength, colour amount, camera
// strength, floor bounce) moves in 0.1 steps and writes one decimal, so a slider lands on a round number instead of 2.48.
// Angles stay whole degrees and colour temperature keeps a 100 K grid.
// The other half of the contract is just as load-bearing: the grid is a WRITE-side rule, so normalizeLightSettings
// and the load path must leave an existing look byte-identical until a slider is actually moved.
// Run: node core/look-intensity-grid.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {
  LOOK_INTENSITY_STEP, LOOK_TEMPERATURE_STEP,
  roundLookIntensity, formatLookIntensity, roundLookDocIntensities,
  normalizeLightSettings,
} = await import('./environment.js');

const eq = (actual: unknown, expected: unknown, msg: string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

// ── rounding ────────────────────────────────────────────────────────────────
test('rounding', () => {
  eq(LOOK_INTENSITY_STEP, 0.1, 'intensity controls move in 0.1 increments');
  eq(LOOK_TEMPERATURE_STEP, 100, 'colour temperature moves in 100 K increments');
  eq(roundLookIntensity(2.48), 2.5, 'the observed off-grid value (2.48) rounds to one decimal');
  eq(roundLookIntensity(1), 1, 'a round value survives rounding');
  eq(roundLookIntensity(0.18), 0.2, 'colour amount rounds to the 0.1 grid');
  eq(roundLookIntensity(1.04), 1, 'rounding is nearest, not ceiling');
  eq(roundLookIntensity(0.05), 0.1, 'a half step rounds up');
  eq(roundLookIntensity('2.48'), 2.5, 'a typed string value rounds the same way');
  eq(roundLookIntensity('nonsense'), 0, 'an unparseable typed value falls back to 0 rather than NaN');
  eq(formatLookIntensity(2.48), '2.5', 'the displayed value is one decimal');
  eq(formatLookIntensity(1), '1.0', 'a whole value still displays one decimal');
});

// ── the serialized document ─────────────────────────────────────────────────
test('the serialized document', () => {
  const saved=roundLookDocIntensities({
    version:2, _rev:156, exposure:1.04, env:2.48, mats:{},
    light:{ambientR:0.41254261348390375, ambientG:0.18782077230067787, ambientB:0.9734452903984125,
      ambientTint:0.18, cameraStrength:2.48, cameraTemperature:3500, az:325, el:40, shadow:0.3, blur:4, bounce:1.24},
    lightV:10, matV:7,
  });
  eq(saved.exposure, 1, 'saved exposure lands on the grid');
  eq(saved.env, 2.5, 'saved environment strength lands on the grid');
  eq(saved.light.ambientTint, 0.2, 'saved colour amount lands on the grid');
  eq(saved.light.cameraStrength, 2.5, 'saved camera strength lands on the grid');
  eq(saved.light.bounce, 1.2, 'saved floor bounce lands on the grid - it has a panel control now');
  eq(saved.light.cameraTemperature, 3500, 'colour temperature is Kelvin, not an intensity - never rounded to 0.1');
  eq([saved.light.az, saved.light.el], [325, 40], 'rig angles stay whole degrees, untouched by the intensity grid');
  eq(saved.light.ambientR, 0.41254261348390375, 'ambient colour channels are colour, not intensity - untouched');
  eq([saved.light.ambientG, saved.light.ambientB], [0.18782077230067787, 0.9734452903984125], 'the rest of the ambient colour is untouched');
  eq([saved.light.shadow, saved.light.blur], [0.3, 4], 'fields with no panel control (shadow, blur) are not rewritten on save');
  const noBounce=roundLookDocIntensities({version:2, light:{cameraStrength:1}});
  assert.ok(!('bounce' in noBounce.light), 'an absent bounce is not invented on save');
  eq(saved._rev, 156, 'rounding does not disturb the revision');

  const partial=roundLookDocIntensities({version:2, light:{cameraTemperature:4000}});
  assert.ok(!('exposure' in partial), 'an absent exposure is not invented');
  eq(partial.light.cameraTemperature, 4000, 'a light without intensities is left alone');
  // The app types the document as present but guards a null at runtime, so the missing document is one named cast.
  const missingDoc=null as unknown as {exposure?:number};
  eq(roundLookDocIntensities(missingDoc), null, 'a missing document is returned untouched');
});

// ── the LOAD path stays byte-identical ──────────────────────────────────────
test('the load path stays byte-identical', () => {
  const stored={ambientR:0.41254261348390375, ambientG:0.18782077230067787, ambientB:0.9734452903984125,
    ambientTint:0.18, cameraStrength:2.48, cameraTemperature:3450, az:325, el:40, shadow:0.3, blur:4, bounce:0.25};
  const loaded=normalizeLightSettings({...stored});
  eq(loaded.cameraStrength, 2.48, 'loading does NOT quantize camera strength - the look renders what it stores');
  eq(loaded.ambientTint, 0.18, 'loading does NOT quantize the colour amount');
  eq(loaded.bounce, 0.25, 'loading does NOT quantize a hand-authored bounce');
  eq(loaded.cameraTemperature, 3450, 'loading does NOT snap colour temperature to the Kelvin grid');
  eq([loaded.ambientR, loaded.ambientG, loaded.ambientB], [stored.ambientR, stored.ambientG, stored.ambientB], 'loading leaves the ambient colour exact');

  const environmentSource=readFileSync(new URL('./environment.ts', import.meta.url), 'utf-8');
  const normalizeBody=environmentSource.match(/export function normalizeLightSettings[\s\S]*?\n\}/)?.[0]||'';
  assert.ok(normalizeBody.length>0, 'normalizeLightSettings is still locatable in the source');
  assert.ok(!/roundLookIntensity|Math\.round\([^)]*\*\s*10\s*\)/.test(normalizeBody), 'normalizeLightSettings never quantizes - the grid is a write-side rule only');
});
