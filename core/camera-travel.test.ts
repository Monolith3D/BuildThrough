// The way of the camera between two framings that changes the picture evenly: van Wijk and Nuij, Smooth and efficient
// zooming and panning, 2003. With rho at the square root of 2 the widest view on the way is as wide as the two subjects
// are apart, so one of them is always in the frame. Run: node --test core/camera-travel.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { cameraTravel } = await import('./camera-travel.js');
const { REFERENCE_TAN_HALF_V } = await import('./reference-frame.js');
const near = (a: number, b: number): void => { assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} is not ${b}`); };

test('it starts and ends in the framings it goes between, near or far apart', () => {
  for (const [pan, from, to] of [[0, 100, 40], [1e-6, 130, 130], [15, 130, 130], [182, 130, 106], [900, 60, 700]] as const) {
    const { at } = cameraTravel(pan, from, to);
    for (const [share, moved, distance] of [[0, 0, from], [1, 1, to]] as const) { near(at(share).moved, moved); near(at(share).distance, distance); }
    const way = Array.from({ length: 51 }, (_, i) => at(i / 50).moved);
    assert.ok(way.every((moved, i) => i === 0 || moved > (way[i - 1] ?? 0)), 'and never turns back');
  }
});

test('it draws back only as far as the two are apart, and a short way stays close', () => {
  const widest = (pan: number, distance: number): number => Math.max(...Array.from({ length: 101 }, (_, i) => cameraTravel(pan, distance, distance).at(i / 100).distance)) * 2 * REFERENCE_TAN_HALF_V;
  const apart = widest(182, 130);
  assert.ok(apart > 182 && apart < 182 * 1.15, `${apart}`);
  assert.ok(widest(8, 130) < 130 * 2 * REFERENCE_TAN_HALF_V * 1.02);
  assert.ok(Math.abs(cameraTravel(0.0064, 10, 50000).at(1).moved - 1) < 1e-9, 'a short way that ends far out still arrives');
  assert.ok(cameraTravel(182, 130, 130).effort > 4 * cameraTravel(20, 130, 130).effort);
});
