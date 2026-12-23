// A stored look loads as it was written: the light settings are checked and never rounded.
// Run: node core/look-load-exact.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { normalizeLightSettings } = await import('./environment.ts');

const eq = (actual: unknown, expected: unknown, msg: string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

test('the load path stays byte-identical', () => {
  const stored={ambientR:0.41254261348390375, ambientG:0.18782077230067787, ambientB:0.9734452903984125,
    ambientTint:0.18, cameraStrength:2.48, cameraTemperature:3450, az:325, el:40, shadow:0.3, blur:4, bounce:0.25};
  const loaded=normalizeLightSettings({...stored});
  eq(loaded.cameraStrength, 2.48, 'loading does NOT quantize camera strength - the look renders what it stores');
  eq(loaded.ambientTint, 0.18, 'loading does NOT quantize the colour amount');
  eq(loaded.bounce, 0.25, 'loading does NOT quantize a hand-authored bounce');
  eq(loaded.cameraTemperature, 3450, 'loading does NOT snap colour temperature to the Kelvin grid');
  eq([loaded.ambientR, loaded.ambientG, loaded.ambientB], [stored.ambientR, stored.ambientG, stored.ambientB], 'loading leaves the ambient colour exact');
});
