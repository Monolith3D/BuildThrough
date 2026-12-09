// Material name normalization.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalMaterialKey, normalizedMaterialName, presetKeyForName,
} from '../../pipeline/normalize_materials.ts';

const MAT = ['Aluminum_-_Bead_Blasted_Black', 'Steel_-_Satin'];

test('underscore and spaced steel names collapse', () => {
  assert.equal(canonicalMaterialKey('Steel_-_Satin'), canonicalMaterialKey('Steel - Satin'));
});

test('spaced names resolve to the Builder preset', () => {
  assert.equal(presetKeyForName('Steel - Satin', MAT), 'Steel_-_Satin');
  assert.equal(presetKeyForName('Aluminum - Bead Blasted Black', MAT), 'Aluminum_-_Bead_Blasted_Black');
});

test('a Fusion numeric suffix resolves to the existing preset only', () => {
  assert.equal(presetKeyForName('Steel_-_Satin_1', MAT), 'Steel_-_Satin');
});

test('non-preset names still normalize separator drift for metadata', () => {
  assert.equal(normalizedMaterialName('Stainless_Steel_-_Satin'), 'Stainless Steel - Satin');
});

test('unknown names do not merge into a preset', () => {
  assert.equal(presetKeyForName('Custom Finish', MAT), null);
});
