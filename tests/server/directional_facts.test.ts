// Which end of a round part trails (its wide end: a knurl, a flange), read from its mesh (scripts/directional_facts.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIRECTIONAL_MINIMUM_MM, DIRECTIONAL_RADIUS_RATIO, isDirectionalComponent, leadingRadius, trailingEnd } from '../../server/studio_geometry_meshes.ts';

/** A turned profile about z: [z, radius] stations, each a ring of `segments` vertices. */
function turned(profile: [number, number][], segments: number[] | number = 24): Float64Array {
  const out: number[] = [];
  profile.forEach(([z, r], i) => {
    const n = Array.isArray(segments) ? segments[i] ?? 24 : segments;
    for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; out.push(r * Math.cos(a), r * Math.sin(a), z); }
  });
  return Float64Array.from(out);
}
const axis = [0, 0, 1];

test('a flange or a knurl at one end trails, a pilot or a bare body leads', () => {
  // A flanged bearing: body radius 6.5 over 4 mm, flange 7.5 at +z.
  assert.deepEqual(trailingEnd(turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]), axis), [0, 0, 1]);
  // The same flipped: the flange at -z.
  assert.deepEqual(trailingEnd(turned([[0, 7.5], [1, 7.5], [1, 6.5], [4, 6.5]]), axis), [0, 0, -1]);
  // A heat-set insert: a 2.15 pilot over its first quarter and more at -z, the 2.5 knurl up to +z (the measured M3xD5x4).
  assert.deepEqual(trailingEnd(turned([[0, 2.15], [1.1, 2.15], [1.3, 2.5], [4, 2.5]]), axis), [0, 0, 1]);
});

test('the leading radius is the narrow end\'s, the body a bore surrounds', () => {
  const r = leadingRadius(turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]), axis);
  assert.ok(r !== null && Math.abs(r - 6.5) < 1e-9, String(r));
  const flipped = leadingRadius(turned([[0, 7.5], [1, 7.5], [1, 6.5], [4, 6.5]]), axis);
  assert.ok(flipped !== null && Math.abs(flipped - 6.5) < 1e-9, String(flipped));
});

test('a symmetric part has no side, whatever its chamfers or tessellation', () => {
  assert.equal(trailingEnd(turned([[0, 6.5], [5, 6.5]]), axis), null, 'a plain bearing');
  // Chamfered both ends, coarser at one end than the other.
  assert.equal(trailingEnd(turned([[0, 2.2], [0.3, 2.5], [3.7, 2.5], [4, 2.2]], [12, 12, 48, 48]), axis), null);
});

test('the ends differ by at least the ratio and the least difference in millimetres', () => {
  const r = 5, under = r * (DIRECTIONAL_RADIUS_RATIO - 0.01), over = r * (DIRECTIONAL_RADIUS_RATIO + 0.01);
  assert.equal(trailingEnd(turned([[0, r], [4, r], [4, under], [5, under]]), axis), null, 'below the ratio');
  assert.deepEqual(trailingEnd(turned([[0, r], [4, r], [4, over], [5, over]]), axis), [0, 0, 1], 'above the ratio');
  // A tiny part over the ratio but under the least difference has no side.
  const tiny = 1, wide = tiny * 1.1;
  assert.ok(wide - tiny < DIRECTIONAL_MINIMUM_MM);
  assert.equal(trailingEnd(turned([[0, tiny], [4, tiny], [4, wide], [5, wide]]), axis), null);
});

test('inserts, bearings and bushings are the directional parts by name', () => {
  for (const name of ['M3xD5x4 threaded insert', 'M3 heat set insert', 'F695 flanged bearing', '695 bearing', 'flanged bushing']) assert.ok(isDirectionalComponent(name), name);
  for (const name of ['M3x10 BHCS', 'D6x40 M3 spacer', 'frame']) assert.ok(!isDirectionalComponent(name), name);
});
